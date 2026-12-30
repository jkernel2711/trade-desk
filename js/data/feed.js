// API client and the live NSE market adapter used by the desk.
import * as broker from '../core/broker.js';
import { IST_OFFSET, nseSessionState, roundTick } from '../core/util.js';
import * as store from '../store.js';
import { INDICES } from '../store.js';

// Same-origin when served by server.py; otherwise (VS Code Live Server, file://)
// talk to server.py directly on its port.
const LOCAL_API = 'http://127.0.0.1:5213/api/';
const SAME_API = 'api/';
let API = location.protocol === 'file:' ? LOCAL_API : SAME_API;

async function fetchJSON(base, path, timeout) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(base + path, { signal: ctl.signal, cache: 'no-store' });
    const isJSON = (res.headers.get('content-type') || '').includes('json');
    const body = isJSON ? await res.json().catch(() => ({})) : null;
    if (!body) { const e = new Error('no API at ' + base); e.noApi = true; throw e; }
    if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
    return body;
  } catch (e) {
    if (e.name === 'TypeError') e.noApi = true; // network error / server down
    throw e;
  } finally { clearTimeout(t); }
}

async function getJSON(path, timeout = 30000) {
  try {
    return await fetchJSON(API, path, timeout);
  } catch (e) {
    if (!e.noApi) throw e;
    const other = API === SAME_API ? LOCAL_API : SAME_API;
    if (other === SAME_API && location.protocol === 'file:') throw e;
    const body = await fetchJSON(other, path, timeout);
    API = other; // remember the base that works
    return body;
  }
}

export const api = {
  health: () => getJSON('health', 4000),
  quotes: (symbols) => getJSON('quotes?symbols=' + symbols.map(encodeURIComponent).join(',')),
  chart: (symbol, tf) => getJSON('chart?symbol=' + encodeURIComponent(symbol) + '&tf=' + tf),
  search: (q) => getJSON('search?q=' + encodeURIComponent(q)),
};

export function toLw(bars, daily) {
  const out = [];
  for (const b of bars) {
    let time = b.t + IST_OFFSET;
    if (daily) time = Math.floor(time / 86400) * 86400;
    if (out.length && out[out.length - 1].time >= time) { // de-dupe the live daily row
      const last = out[out.length - 1];
      if (last.time === time) Object.assign(last, { high: Math.max(last.high, b.h), low: Math.min(last.low, b.l), close: b.c, volume: b.v || last.volume });
      continue;
    }
    out.push({ time, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v || 0 });
  }
  return out;
}

const TF_SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, D: 86400, W: 604800 };

// ---------- Live adapter ----------
export class LiveMarket {
  constructor() {
    this.kind = 'live';
    this.title = 'NSE · paper trading';
    this.quotes = {};
    this.listeners = new Set();
    this.charts = {}; // key sym|tf -> {at, bars}
    this.status = 'connecting'; // connecting | ok | offline
    this.error = null;
    this.timer = null;
    this.lastFetch = 0;
    this.tfs = ['1m', '5m', '15m', '1h', 'D', 'W'];
    const self = this;
    this.mkt = {
      get now() { return Math.floor(Date.now() / 1000); },
      get isOpen() { return self.isOpen(); },
      slipTicks: 1,
      quote: (s) => self.quote(s),
    };
  }
  get acct() { return store.get().live; }
  get indexSymbols() { return INDICES.map((i) => i.symbol); }

  list() {
    const s = store.get();
    const wl = s.watchlists[s.activeList] || s.watchlists[0];
    return wl.symbols.map((symbol) => ({ symbol, name: store.nameOf(symbol), sector: store.sectorOf(symbol) }));
  }

  // Symbols we need prices for: watchlist + anything held or with open orders + indices + chart symbol.
  wanted(extra) {
    const set = new Set(this.indexSymbols);
    this.list().forEach((x) => set.add(x.symbol));
    const a = this.acct;
    Object.keys(a.holdings).forEach((x) => set.add(x));
    Object.keys(a.positions).forEach((x) => set.add(x));
    a.orders.filter(broker.isOpenOrder).forEach((o) => set.add(o.symbol));
    (extra || []).forEach((x) => x && set.add(x));
    return [...set].slice(0, 60);
  }

  isOpen() {
    const now = Math.floor(Date.now() / 1000);
    if (nseSessionState(now) !== 'open') return false;
    const n = this.quotes['^NSEI'];
    if (!n || !n.time) return true; // optimistic until first quote
    return now - n.time < 20 * 60; // stale feed in hours => holiday
  }

  sessionLabel() {
    const st = nseSessionState(Math.floor(Date.now() / 1000));
    if (this.isOpen()) return { text: 'Market open', cls: 'open' };
    if (st === 'open') return { text: 'Closed (holiday)', cls: 'closed' };
    if (st === 'preopen') return { text: 'Pre-open', cls: 'pre' };
    if (st === 'weekend') return { text: 'Weekend · closed', cls: 'closed' };
    return { text: 'Market closed', cls: 'closed' };
  }

  quote(sym) {
    const q = this.quotes[sym];
    if (!q || q.price == null) {
      const last = this.acct.lastPrice[sym];
      return last ? { symbol: sym, ltp: last, prev: last, change: 0, changePct: 0, tick: 0.05, stale: true, name: store.nameOf(sym) } : null;
    }
    const prev = q.prev || q.price;
    return {
      symbol: sym, name: q.name || store.nameOf(sym), index: sym.startsWith('^'),
      ltp: q.price, prev, change: q.price - prev, changePct: prev ? ((q.price - prev) / prev) * 100 : 0,
      open: q.open, high: q.high, low: q.low, volume: q.volume, time: q.time,
      high52: q.high52, low52: q.low52, tick: 0.05,
      lower: roundTick(prev * 0.8, 0.05), upper: roundTick(prev * 1.2, 0.05), locked: null,
    };
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { this.listeners.forEach((fn) => fn(ev)); }

  start(focusFn) {
    this.focusFn = focusFn;
    this.stop();
    const loop = async () => {
      await this.poll();
      const delay = this.isOpen() ? 3000 : 30000;
      this.timer = setTimeout(loop, document.hidden ? Math.max(delay, 15000) : delay);
    };
    loop();
    this.vis = () => { if (!document.hidden && Date.now() - this.lastFetch > 4000) { clearTimeout(this.timer); loop(); } };
    document.addEventListener('visibilitychange', this.vis);
  }
  stop() {
    clearTimeout(this.timer);
    if (this.vis) document.removeEventListener('visibilitychange', this.vis);
  }

  async poll() {
    this.lastFetch = Date.now();
    const syms = this.wanted(this.focusFn ? [this.focusFn()] : []);
    try {
      const res = await api.quotes(syms);
      const events = [];
      const open = this.isOpen();
      for (const q of res.quotes || []) {
        if (q.error || q.price == null) continue;
        const prev = this.quotes[q.symbol];
        this.quotes[q.symbol] = q;
        if (q.name && !q.symbol.startsWith('^')) {
          const names = store.get().names;
          if (!names[q.symbol]) names[q.symbol] = { name: q.name, sector: store.sectorOf(q.symbol) };
        }
        this.mergeIntoCharts(q);
        if (!q.symbol.startsWith('^') && (open || !prev)) {
          const p = q.price;
          if (open) broker.onBar(this.acct, q.symbol, { o: p, h: p, l: p, c: p }, this.mkt);
          else this.acct.lastPrice[q.symbol] = p;
        }
      }
      // Evaluate open orders even when the price hasn't changed.
      events.push(...broker.onClock(this.acct, this.mkt));
      this.status = 'ok';
      this.error = null;
      this.fails = 0;
      store.save();
      this.emit({ type: 'quotes', events });
    } catch (e) {
      // One slow or failed poll is not an outage: go offline only after 3 in a row.
      this.fails = (this.fails || 0) + 1;
      if (this.fails < 3 && this.status === 'ok') return;
      this.status = 'offline';
      this.error = e.message;
      this.emit({ type: 'error', error: e.message });
    }
  }

  async refreshNow() { clearTimeout(this.timer); await this.poll(); }

  mergeIntoCharts(q) {
    for (const [key, c] of Object.entries(this.charts)) {
      const [sym, tf] = key.split('|');
      if (sym !== q.symbol || !c.bars.length || !q.time) continue;
      const span = TF_SEC[tf];
      let t = q.time + IST_OFFSET;
      t = tf === 'D' ? Math.floor(t / 86400) * 86400 : tf === 'W' ? null : Math.floor(t / span) * span;
      const last = c.bars[c.bars.length - 1];
      if (t == null) { last.close = q.price; last.high = Math.max(last.high, q.price); last.low = Math.min(last.low, q.price); continue; }
      if (t === last.time) { last.close = q.price; last.high = Math.max(last.high, q.price); last.low = Math.min(last.low, q.price); }
      else if (t > last.time && this.isOpen()) c.bars.push({ time: t, open: q.price, high: q.price, low: q.price, close: q.price, volume: 0 });
    }
  }

  async loadBars(sym, tf) {
    const key = sym + '|' + tf;
    const hit = this.charts[key];
    const maxAge = tf === 'D' || tf === 'W' ? 300000 : 60000;
    if (hit && Date.now() - hit.at < maxAge) return hit.bars;
    const res = await api.chart(sym, tf);
    const bars = toLw(res.bars || [], tf === 'D' || tf === 'W');
    this.charts[key] = { at: Date.now(), bars };
    if (res.quote && res.quote.price != null && !this.quotes[sym]) this.quotes[sym] = res.quote;
    return bars;
  }
  barsSync(sym, tf) { const c = this.charts[sym + '|' + tf]; return c ? c.bars : null; }

  sparkFor(sym) {
    const c = this.charts[sym + '|5m'] || this.charts[sym + '|1m'];
    return c ? c.bars.slice(-60).map((b) => b.close) : null;
  }

  async search(q) {
    const local = store.NIFTY.filter((n) => n.symbol.includes(q.toUpperCase()) || n.name.toLowerCase().includes(q.toLowerCase())).slice(0, 6);
    let remote = [];
    try { remote = (await api.search(q)).results || []; } catch (e) { /* offline: local only */ }
    const seen = new Set();
    return [...local, ...remote].filter((r) => (seen.has(r.symbol) ? false : seen.add(r.symbol))).slice(0, 12);
  }
}
