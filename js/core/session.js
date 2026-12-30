// A minute-by-minute market clock over prepared bars. Drives lessons (scripted)
// and replays (real NSE 1-minute data). The broker sees it exactly like live.

import * as broker from './broker.js';
import { IST_OFFSET, istParts, istDateKey, roundTick, OPEN_MIN } from './util.js';
import { aggregate } from './indicators.js';

export class BarSession {
  constructor(data, acct) {
    this.data = data;
    this.acct = acct;
    this.day = 0;
    this.minute = -1; // -1 = pre-open, N = closed
    this.phase = 'pre'; // pre | open | closed | done
    this.ptr = {};
    this.flags = { heldUnprotected: {} };
    this.eventLog = [];
    const self = this;
    this.mkt = {
      get now() { return self.now(); },
      get isOpen() { return self.phase === 'open'; },
      slipTicks: data.spread || 1,
      quote: (s) => self.quote(s),
    };
    this.resetPointers();
  }

  get symbols() { return Object.keys(this.data.symbols); }
  meta(sym) { return this.data.symbols[sym] && this.data.symbols[sym].meta; }
  get times() { return this.data.timeline[this.day]; }

  now() {
    const t = this.times;
    if (this.phase === 'pre') return t[0] - 15 * 60;
    if (this.phase === 'open') return t[this.minute];
    return t[t.length - 1] + 60;
  }

  resetPointers() {
    for (const s of this.symbols) this.ptr[s] = -1;
  }

  dayBars(sym, d = this.day) {
    const s = this.data.symbols[sym];
    return (s && s.days[d]) || [];
  }

  prevClose(sym, d = this.day) {
    const s = this.data.symbols[sym];
    if (!s) return 0;
    if (d > 0) { const pb = s.days[d - 1]; if (pb && pb.length) return pb[pb.length - 1].c; }
    if (s.prevClose) return s.prevClose;
    const daily = s.daily;
    return daily.length ? daily[daily.length - 1].c : 0;
  }

  // Latest bar index with t <= now, for the current day.
  current(sym) {
    const i = this.ptr[sym];
    return i >= 0 ? this.dayBars(sym)[i] : null;
  }

  quote(sym) {
    const s = this.data.symbols[sym];
    if (!s) return null;
    const meta = s.meta;
    const prev = this.prevClose(sym);
    const bars = this.dayBars(sym);
    const i = this.ptr[sym];
    const upto = i >= 0 ? bars.slice(0, i + 1) : [];
    const last = upto[upto.length - 1];
    const ltp = last ? last.c : prev;
    let lower = null, upper = null, locked = null;
    if (meta.circuit && !meta.index) {
      lower = roundTick(prev * (1 - meta.circuit / 100), meta.tick);
      upper = roundTick(prev * (1 + meta.circuit / 100), meta.tick);
      if (last && last.h === last.l && ltp <= lower) locked = 'lower';
      if (last && last.h === last.l && ltp >= upper) locked = 'upper';
    }
    let high = -Infinity, low = Infinity, vol = 0;
    for (const b of upto) { high = Math.max(high, b.h); low = Math.min(low, b.l); vol += b.v || 0; }
    return {
      symbol: sym, name: meta.name, sector: meta.sector, index: !!meta.index,
      ltp, prev, change: ltp - prev, changePct: prev ? ((ltp - prev) / prev) * 100 : 0,
      open: upto.length ? upto[0].o : null, high: upto.length ? high : null, low: upto.length ? low : null,
      volume: vol, tick: meta.tick || 0.05, lower, upper, locked, time: last ? last.t : this.now(),
    };
  }

  // Advance one minute. Returns list of events for the UI.
  step() {
    const events = [];
    if (this.phase === 'done') return events;
    const n = this.times.length;
    if (this.phase === 'pre') { this.phase = 'open'; this.minute = 0; }
    else if (this.phase === 'open' && this.minute < n - 1) this.minute++;
    else if (this.phase === 'open') {
      this.phase = 'closed';
      events.push(...broker.endOfDay(this.acct, this.mkt).map((e) => ({ ...e, t: this.now() })));
      events.push({ kind: 'close', day: this.day });
      broker.markEquity(this.acct, this.mkt);
      if (this.day >= this.data.timeline.length - 1) { this.phase = 'done'; events.push({ kind: 'done' }); }
      return events;
    } else if (this.phase === 'closed') {
      this.day++; this.minute = -1; this.phase = 'pre';
      this.resetPointers();
      broker.onClock(this.acct, this.mkt);
      events.push({ kind: 'day', day: this.day });
      return events;
    }
    const t = this.now();
    for (const sym of this.symbols) {
      const bars = this.dayBars(sym);
      let i = this.ptr[sym];
      let moved = false;
      while (i + 1 < bars.length && bars[i + 1].t <= t) { i++; moved = true; }
      this.ptr[sym] = i;
      if (moved && !this.meta(sym).index) {
        const b = bars[i];
        const q = this.quote(sym);
        broker.onBar(this.acct, sym, { o: b.o, h: b.h, l: b.l, c: b.c, locked: q.locked }, this.mkt);
      }
    }
    events.push(...broker.onClock(this.acct, this.mkt).map((e) => ({ ...e, t })));
    for (const c of this.data.checks || []) {
      if (c.day === this.day && c.minute === this.minute) {
        const h = this.acct.holdings[c.symbol];
        const p = this.acct.positions[c.symbol];
        const longQty = (h ? h.qty : 0) + (p && p.qty > 0 ? p.qty : 0);
        const hasStop = this.acct.orders.some((o) => broker.isOpenOrder(o) && o.symbol === c.symbol && o.side === 'SELL' && (o.type === 'SL' || o.type === 'SL-M'));
        if (longQty > 0 && !hasStop) this.flags.heldUnprotected[c.symbol] = true;
      }
    }
    for (const n of this.data.news || []) if (n.t === t) events.push({ kind: 'news', news: n });
    return events;
  }

  // Run until a predicate or the end of the day/session.
  stepUntil(pred, max = 4000) {
    const all = [];
    for (let k = 0; k < max && this.phase !== 'done'; k++) {
      const ev = this.step();
      all.push(...ev);
      if (pred(ev, this)) break;
    }
    return all;
  }

  visibleNews() {
    const now = this.now();
    return (this.data.news || []).filter((n) => n.t <= now);
  }
  nextNews() {
    const now = this.now();
    return (this.data.news || []).find((n) => n.t > now) || null;
  }

  clockLabel() {
    const p = istParts(this.now());
    const hm = String(p.h).padStart(2, '0') + ':' + String(p.m).padStart(2, '0');
    return { day: this.day + 1, days: this.data.timeline.length, time: hm, phase: this.phase };
  }

  progress() {
    const total = this.data.timeline.reduce((a, t) => a + t.length, 0);
    let done = 0;
    for (let d = 0; d < this.day; d++) done += this.data.timeline[d].length;
    if (this.phase === 'open') done += this.minute + 1;
    if (this.phase === 'closed' || this.phase === 'done') done += this.times.length;
    return total ? done / total : 0;
  }

  // Bars for the chart in lightweight-charts format (IST-shifted).
  chartBars(sym, tf) {
    const s = this.data.symbols[sym];
    if (!s) return [];
    const toLw = (b) => ({ time: b.t + IST_OFFSET, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v || 0 });
    if (tf === 'D') {
      const out = s.daily.map(toLw);
      for (let d = 0; d <= this.day; d++) {
        const bars = d < this.day ? s.days[d] : this.dayBars(sym).slice(0, this.ptr[sym] + 1);
        if (!bars || !bars.length) continue;
        const dayT = Math.floor((bars[0].t + IST_OFFSET) / 86400) * 86400;
        if (out.length && out[out.length - 1].time >= dayT) continue;
        out.push({ time: dayT, open: bars[0].o, high: Math.max(...bars.map((b) => b.h)), low: Math.min(...bars.map((b) => b.l)), close: bars[bars.length - 1].c, volume: bars.reduce((a, b) => a + (b.v || 0), 0) });
      }
      // Daily bars use date-only time so they don't collide with intraday stamps.
      return out.map((b) => ({ ...b, time: Math.floor(b.time / 86400) * 86400 }));
    }
    const mins = { '1m': 1, '5m': 5, '15m': 15, '1h': 60 }[tf] || 1;
    const out = (s.pre || []).map(toLw);
    for (let d = 0; d < this.day; d++) out.push(...(s.days[d] || []).map(toLw));
    if (this.phase !== 'pre' || this.day > 0) out.push(...this.dayBars(sym).slice(0, this.ptr[sym] + 1).map(toLw));
    return aggregate(out, mins);
  }
}

// ---------- replay of real NSE days ----------
// oneMin: bars from /api/chart?tf=replay ; daily: bars from /api/chart?tf=D
export function groupByDay(bars) {
  const map = new Map();
  for (const b of bars) {
    const mod = istParts(b.t).minuteOfDay;
    if (mod < OPEN_MIN || mod >= 15 * 60 + 30) continue;
    const k = istDateKey(b.t);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(b);
  }
  return [...map.entries()].map(([date, list]) => ({ date, bars: list }));
}

export function buildReplay({ symbol, name, oneMin, daily, index, startDate }) {
  const days = groupByDay(oneMin).filter((d) => d.date >= startDate);
  if (!days.length) throw new Error('No intraday data for that day.');
  const firstT = days[0].bars[0].t;
  const timeline = days.map((d) => d.bars.map((b) => b.t));
  const mk = (sym, meta, minuteBars, dailyBars) => {
    const byDay = groupByDay(minuteBars);
    const dayLists = days.map((d) => (byDay.find((x) => x.date === d.date) || { bars: [] }).bars);
    const hist = (dailyBars || []).filter((b) => istDateKey(b.t) < days[0].date).slice(-250);
    const before = groupByDay(minuteBars).filter((x) => x.date < days[0].date);
    const prevClose = before.length ? before[before.length - 1].bars.slice(-1)[0].c : hist.length ? hist[hist.length - 1].c : dayLists[0][0] && dayLists[0][0].o;
    const pre = before.slice(-2).flatMap((x) => x.bars);
    return { meta, daily: hist, days: dayLists, prevClose, pre };
  };
  const symbols = {};
  if (index) symbols[index.symbol] = mk(index.symbol, { symbol: index.symbol, name: index.name, sector: 'Index', tick: 0.05, index: true }, index.oneMin, index.daily);
  symbols[symbol] = mk(symbol, { symbol, name: name || symbol, sector: '', tick: guessTick(days[0].bars[0].c) }, oneMin, daily);
  return { kind: 'replay', id: symbol + '@' + startDate, title: 'Replay ' + symbol, days: days.length, timeline, symbols, indexSymbol: index ? index.symbol : null, spread: 1, news: [], checks: [], startT: firstT, dates: days.map((d) => d.date) };
}

function guessTick(px) {
  // NSE equity tick is ₹0.05 for most stocks; >₹ few thousand some use 0.10. 0.05 is safe for matching.
  return px > 0 ? 0.05 : 0.05;
}

// Report for the debrief and the journal.
export function sessionReport(session) {
  const acct = session.acct;
  const eq = broker.markEquity(acct, session.mkt);
  const ordersById = Object.fromEntries(acct.orders.map((o) => [o.id, o]));
  const dayOf = (t) => {
    const tl = session.data.timeline;
    for (let d = tl.length - 1; d >= 0; d--) if (t >= tl[d][0]) return { day: d, minute: Math.round((t - tl[d][0]) / 60) };
    return { day: 0, minute: -1 };
  };
  const fills = acct.trades.map((tr) => ({ ...tr, type: (ordersById[tr.orderId] || {}).type, ...dayOf(tr.time) }));
  return {
    equity: eq, net: eq - acct.startCash, netPct: ((eq - acct.startCash) / acct.startCash) * 100,
    closed: acct.closed, fills, orders: acct.orders.filter((o) => !o.parentId || o.status === 'COMPLETE'), stats: acct.stats,
    charges: acct.stats.chargesPaid, heldUnprotected: session.flags.heldUnprotected,
    wins: acct.closed.filter((c) => c.net > 0).length, losses: acct.closed.filter((c) => c.net <= 0).length,
  };
}
