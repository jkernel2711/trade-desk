// Desk adapter for time-travel markets: lessons (scripted) and replays (real NSE minutes).
import * as broker from '../core/broker.js';
import { BarSession } from '../core/session.js';

export class SessionMarket {
  constructor(data, { kind, title, cash = 1000000, pauseOnNews = true }) {
    this.kind = kind; // lesson | replay
    this.title = title;
    this.data = data;
    this.account = broker.newAccount(cash, kind);
    this.session = new BarSession(data, this.account);
    this.mkt = this.session.mkt;
    this.tfs = ['1m', '5m', '15m', '1h', 'D'];
    this.listeners = new Set();
    this.speed = 5;
    this.playing = false;
    this.pauseOnNews = pauseOnNews;
    this.status = 'ok';
    this.log = [];
  }
  get acct() { return this.account; }
  get indexSymbols() { return this.data.indexSymbol ? [this.data.indexSymbol] : []; }
  list() {
    return Object.values(this.data.symbols).filter((s) => !s.meta.index).map((s) => ({ symbol: s.meta.symbol, name: s.meta.name, sector: s.meta.sector }));
  }
  info(sym) { const s = this.data.symbols[sym]; return s && s.meta; }
  quote(sym) { return this.session.quote(sym); }
  isOpen() { return this.session.phase === 'open'; }
  get done() { return this.session.phase === 'done'; }
  sessionLabel() {
    const c = this.session.clockLabel();
    const map = { pre: 'Pre-open', open: 'Open', closed: 'Closed', done: 'Finished' };
    return { text: 'Day ' + c.day + '/' + c.days + ' · ' + map[c.phase], cls: c.phase === 'open' ? 'open' : c.phase === 'pre' ? 'pre' : 'closed', time: c.time };
  }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { this.listeners.forEach((fn) => fn(ev)); }

  start() { /* clock is user-driven */ }
  stop() { this.pause(); }

  play() {
    if (this.done || this.playing) return;
    this.playing = true;
    let last = performance.now();
    let acc = 0;
    const frame = (now) => {
      if (!this.playing) return;
      acc += ((now - last) / 1000) * this.speed;
      last = now;
      const n = Math.min(Math.floor(acc), 30);
      if (n > 0) { acc -= n; this.advance(n); }
      if (this.playing) this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
    this.emit({ type: 'state' });
  }
  pause() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.emit({ type: 'state' });
  }
  toggle() { this.playing ? this.pause() : this.play(); }
  setSpeed(n) { this.speed = n; this.emit({ type: 'state' }); }

  advance(n, stopAt) {
    const events = [];
    for (let i = 0; i < n && !this.done; i++) {
      const ev = this.session.step();
      events.push(...ev);
      const news = ev.find((e) => e.kind === 'news');
      if (news && this.pauseOnNews && this.playing) { this.pause(); break; }
      if (ev.some((e) => e.kind === 'close') && this.playing) { this.pause(); break; }
      if (stopAt && stopAt(ev)) break;
    }
    this.log.push(...events);
    if (this.done) this.playing = false;
    this.emit({ type: 'quotes', events });
    return events;
  }
  stepOnce() { this.advance(1); }
  jumpNextNews() {
    const next = this.session.nextNews();
    if (!next) return false;
    this.advance(5000, () => this.session.now() >= next.t);
    return true;
  }
  jumpToClose() {
    if (this.session.phase === 'closed') return this.advance(1);
    this.advance(5000, (ev) => ev.some((e) => e.kind === 'close'));
  }
  async refreshNow() {}
  async loadBars(sym, tf) { return this.session.chartBars(sym, tf); }
  barsSync(sym, tf) { return this.session.chartBars(sym, tf); }
  sparkFor(sym) {
    const bars = this.session.dayBars(sym).slice(0, this.session.ptr[sym] + 1);
    if (bars.length < 2) { const d = this.data.symbols[sym].daily.slice(-30); return d.map((b) => b.c); }
    const step = Math.max(1, Math.floor(bars.length / 60));
    return bars.filter((_, i) => i % step === 0).map((b) => b.c);
  }
  news() { return this.session.visibleNews(); }
}
