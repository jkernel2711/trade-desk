// The trading desk. One view for every market: live NSE, lessons and real-day replays.
import * as broker from '../core/broker.js';
import { sessionReport } from '../core/session.js';
import { PriceChart } from '../ui/chart.js';
import { openTicket, closeTicket, ticketOpen, ticketSetPrice } from '../ui/ticket.js';
import { $, $$, html, raw, set, toast, confirmBox, debounce, rafThrottle, sparkline } from '../ui/dom.js';
import { fmt, money, signed, pct, compact, tone, istTime, istDateLabel, IST_OFFSET } from '../core/util.js';
import * as store from '../store.js';

const IND = [['vol', 'Volume'], ['ema9', 'EMA 9'], ['ema21', 'EMA 21'], ['sma50', 'SMA 50'], ['vwap', 'VWAP'], ['bb', 'Bands'], ['rsi', 'RSI']];
const SPEEDS = [1, 5, 15, 60];
const TF_LABEL = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', D: '1D', W: '1W' };
const tradeNum = (t) => parseInt(String(t.id).slice(1), 10) || 0;
const maxTrade = (acct) => acct.trades.reduce((m, t) => Math.max(m, tradeNum(t)), 0);
const typing = (el) => el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

export class Desk {
  constructor(host, market, opts = {}) {
    this.host = host;
    this.market = market;
    this.opts = opts;
    this.isSession = market.kind !== 'live';
    const st = store.get();
    this.tf = this.isSession ? st.settings.tfSession : st.settings.tf;
    if (!market.tfs.includes(this.tf)) this.tf = market.tfs[0];
    const list = market.list();
    const want = opts.symbol;
    if (this.isSession) this.symbol = want && list.some((x) => x.symbol === want) ? want : (opts.defaultSymbol || list[0].symbol);
    else this.symbol = want || st.lastSymbol || 'RELIANCE';
    this.dockTab = opts.dockTab || 'positions';
    this.lastTrade = maxTrade(market.acct);
    this.prevLtp = {};
    this.goalsAt = 0;
    this.build();
    this.bind();
    this.paint = rafThrottle(() => this.paintAll());
    this.unsub = market.subscribe((ev) => this.onMarket(ev));
    this.select(this.symbol, true);
    this.paintAll();
    if (this.isSession && market.done) setTimeout(() => this.finish(), 50);
    if (!this.isSession) this.prefetchSparks();
  }

  focusSymbol() { return this.symbol; }

  // ---------- layout ----------
  build() {
    this.host.innerHTML = `
      <div class="desk ${this.isSession ? 'is-session' : 'is-live'}" data-pane="chart">
        ${this.isSession ? '<div class="sbar"></div>' : ''}
        <aside class="wl panel">
          <div class="wl-head"></div>
          <div class="wl-search"><input type="search" placeholder="${this.isSession ? 'Filter names' : 'Search NSE & add'}  ( / )" autocomplete="off" spellcheck="false"><div class="wl-results" hidden></div></div>
          <div class="wl-list" role="listbox"></div>
        </aside>
        <section class="center">
          <div class="sym-head panel"></div>
          <div class="chart-panel panel">
            <div class="chart-tools"><div class="seg tf-seg"></div><div class="inds"></div></div>
            <div class="chart-box"><div class="chart-host"></div><div class="flash" hidden></div></div>
          </div>
          <div class="dock panel">
            <div class="dock-resize" title="Drag to resize"></div>
            <div class="dock-tabs"></div>
            <div class="dock-body"></div>
          </div>
        </section>
        <aside class="side"></aside>
        <nav class="dnav">
          <button data-pane="watch">Watchlist</button><button data-pane="chart" class="on">Chart</button><button data-pane="dock">Orders</button><button data-pane="side">${this.isSession ? 'Lesson' : 'Account'}</button>
        </nav>
      </div>`;
    const q = (s) => $(s, this.host);
    this.el = {
      desk: q('.desk'), sbar: q('.sbar'), wlHead: q('.wl-head'), search: q('.wl-search input'), results: q('.wl-results'),
      wl: q('.wl-list'), head: q('.sym-head'), tfs: q('.tf-seg'), inds: q('.inds'), chartHost: q('.chart-host'),
      flash: q('.flash'), dock: q('.dock'), dockTabs: q('.dock-tabs'), dockBody: q('.dock-body'), side: q('.side'), center: q('.center'),
    };
    this.chart = new PriceChart(this.el.chartHost, { onClickPrice: (p) => { if (ticketOpen()) ticketSetPrice(p); } });
    this.chart.setIndicators(store.get().settings.indicators);
    this.paintTools();
    let h = 0;
    try { h = parseInt(localStorage.getItem('trade.dockH'), 10) || 0; } catch (e) { /* storage blocked */ }
    if (h) this.el.center.style.setProperty('--dock-h', h + 'px');
    if (this.isSession) this.paintSbarStatic();
  }

  bind() {
    const el = this.el;
    // Watchlist interactions
    el.wl.addEventListener('click', (e) => {
      const row = e.target.closest('[data-sym]');
      if (!row) return;
      const sym = row.dataset.sym;
      const act = e.target.closest('[data-act]');
      if (act) {
        e.stopPropagation();
        if (act.dataset.act === 'buy') return this.trade('BUY', sym);
        if (act.dataset.act === 'sell') return this.trade('SELL', sym);
        if (act.dataset.act === 'rm') return this.removeFromList(sym);
      }
      this.select(sym);
      if (window.matchMedia('(max-width: 900px)').matches) this.setPane('chart');
    });
    el.wlHead.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const st = store.get();
      if (b.dataset.list != null) { st.activeList = +b.dataset.list; store.save(); this.paintWatch(true); if (!this.isSession) this.prefetchSparks(); }
      else if (b.dataset.act === 'newlist') this.newList();
      else if (b.dataset.act === 'dellist') this.deleteList();
    });
    const runSearch = debounce(() => this.search(), 220);
    el.search.addEventListener('input', () => { if (this.isSession) this.paintWatch(true); else runSearch(); });
    el.search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); const first = $('[data-pick]', el.results); if (first) first.click(); else if (this.isSession) { const r = $('[data-sym]', el.wl); if (r) { this.select(r.dataset.sym); el.search.blur(); } } }
      if (e.key === 'Escape') { el.search.value = ''; el.results.hidden = true; el.search.blur(); this.paintWatch(true); }
    });
    el.search.addEventListener('blur', () => setTimeout(() => { el.results.hidden = true; }, 180));
    el.results.addEventListener('click', (e) => {
      const r = e.target.closest('[data-pick]');
      if (!r) return;
      this.addToList(r.dataset.pick, r.dataset.name, r.dataset.sector);
      el.search.value = ''; el.results.hidden = true;
    });
    // Header + tools
    el.head.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'buy') this.trade('BUY');
      if (b.dataset.act === 'sell') this.trade('SELL');
      if (b.dataset.act === 'about') { this.aboutOpen = !this.aboutOpen; this.paintHead(); }
    });
    el.tfs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tf]');
      if (!b) return;
      this.tf = b.dataset.tf;
      const st = store.get();
      if (this.isSession) st.settings.tfSession = this.tf; else st.settings.tf = this.tf;
      store.save();
      this.paintTools();
      this.loadChart(true);
    });
    el.inds.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ind]');
      if (!b) return;
      const st = store.get();
      st.settings.indicators[b.dataset.ind] = !st.settings.indicators[b.dataset.ind];
      store.save();
      this.chart.setIndicators(st.settings.indicators);
      this.paintTools();
    });
    el.flash.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      el.flash.hidden = true;
      if (b.dataset.act === 'go') this.market.play();
    });
    // Dock
    el.dockTabs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) { this.dockTab = b.dataset.tab; this.paintDock(); return; }
      const a = e.target.closest('[data-act]');
      if (a) this.dockAction(a.dataset.act);
    });
    el.dockBody.addEventListener('click', (e) => {
      const a = e.target.closest('[data-act]');
      if (a) { e.stopPropagation(); return this.dockAction(a.dataset.act, a.dataset); }
      const row = e.target.closest('[data-sym]');
      if (row) this.select(row.dataset.sym);
    });
    this.bindResize();
    // Side
    el.side.addEventListener('click', (e) => {
      const a = e.target.closest('[data-act]');
      if (a && a.dataset.act === 'debrief') return this.finish(true);
      const row = e.target.closest('[data-sym]');
      if (row) this.select(row.dataset.sym);
    });
    // Session bar
    if (el.sbar) el.sbar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      this.sessionAction(b.dataset.act, b.dataset);
    });
    // Mobile panes
    $('.dnav', this.host).addEventListener('click', (e) => {
      const b = e.target.closest('[data-pane]');
      if (b) this.setPane(b.dataset.pane);
    });
    // Keyboard
    this.onKey = (e) => this.key(e);
    document.addEventListener('keydown', this.onKey);
  }

  setPane(p) {
    this.el.desk.dataset.pane = p;
    $$('.dnav button', this.host).forEach((b) => b.classList.toggle('on', b.dataset.pane === p));
  }

  bindResize() {
    const handle = $('.dock-resize', this.host);
    let startY = 0, startH = 0;
    const move = (e) => {
      const h = Math.max(120, Math.min(window.innerHeight * 0.7, startH + (startY - e.clientY)));
      this.el.center.style.setProperty('--dock-h', h + 'px');
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      try { localStorage.setItem('trade.dockH', String(Math.round(this.el.dock.getBoundingClientRect().height))); } catch (e) { /* ignore */ }
    };
    handle.addEventListener('pointerdown', (e) => {
      startY = e.clientY;
      startH = this.el.dock.getBoundingClientRect().height;
      document.body.classList.add('resizing');
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
  }

  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('.modal-wrap')) return;
    if (typing(e.target)) return;
    const k = e.key;
    if (k === '/') { e.preventDefault(); this.setPane('watch'); this.el.search.focus(); return; }
    if (ticketOpen()) { if (k === 'Escape') closeTicket(); return; }
    if (k === 'b' || k === 'B') { e.preventDefault(); this.trade('BUY'); }
    else if (k === 's' || k === 'S') { e.preventDefault(); this.trade('SELL'); }
    else if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      const rows = $$('[data-sym]', this.el.wl).map((r) => r.dataset.sym);
      const i = rows.indexOf(this.symbol);
      const next = rows[Math.max(0, Math.min(rows.length - 1, i + (k === 'ArrowDown' ? 1 : -1)))];
      if (next) this.select(next);
    } else if (this.isSession) {
      if (k === ' ') { e.preventDefault(); this.el.flash.hidden = true; this.market.toggle(); }
      else if (k === '.') this.sessionAction('step');
      else if (k === 'n' || k === 'N') this.sessionAction('news');
      else if (k === 'c' || k === 'C') this.sessionAction('close');
      else if (/^[1-4]$/.test(k)) this.sessionAction('speed', { speed: SPEEDS[+k - 1] });
    }
  }

  // ---------- data flow ----------
  onMarket(ev) {
    if (ev.type === 'quotes') {
      this.handleEvents(ev.events || []);
      this.announceFills();
      this.pushChart();
    }
    this.paint();
  }

  handleEvents(events) {
    for (const e of events) {
      if (e.kind === 'squareoff') toast(html`MIS <b>${e.symbol}</b> squared off · ${e.qty} @ ${fmt(e.price)}`, 'warn');
      else if (e.kind === 'expired') toast(e.count + ' day order' + (e.count > 1 ? 's' : '') + ' expired at the close.', 'info');
      else if (e.kind === 'news') this.showFlash(e.news);
      else if (e.kind === 'close' && this.isSession && !this.market.done) toast('Day ' + (e.day + 1) + ' closed. Press Play for the next session.', 'info');
      else if (e.kind === 'done') setTimeout(() => this.finish(), 250);
    }
  }

  announceFills() {
    const acct = this.market.acct;
    const fresh = acct.trades.filter((t) => tradeNum(t) > this.lastTrade);
    if (!fresh.length) return;
    this.lastTrade = maxTrade(acct);
    for (const t of fresh.slice(-4)) {
      if (t.tag === 'squareoff') continue;
      const verb = t.side === 'BUY' ? 'Bought' : 'Sold';
      const why = t.tag === 'exit' ? ' · exit leg' : '';
      toast(html`<b>${verb}</b> ${t.qty} ${t.symbol} @ ${fmt(t.price)}${why}`, t.side === 'BUY' ? 'good' : 'sell');
    }
  }

  ticketDone() { this.lastTrade = maxTrade(this.market.acct); this.paint(); }

  select(sym, first) {
    if (!sym) return;
    if (!this.isSession) {
      sym = sym.toUpperCase();
      store.get().lastSymbol = sym;
      store.save();
      if (!this.market.quotes[sym] && !first) this.market.refreshNow();
      if (location.hash.startsWith('#/desk')) history.replaceState(null, '', '#/desk/' + encodeURIComponent(sym));
    }
    const changed = sym !== this.symbol || first;
    this.symbol = sym;
    this.aboutOpen = false;
    if (changed) this.loadChart(true);
    this.paintAll();
  }

  async loadChart(fit) {
    const token = (this.chartToken = (this.chartToken || 0) + 1);
    const sym = this.symbol, tf = this.tf;
    this.chart.setIntraday(!['D', 'W'].includes(tf));
    this.chart.emptyMsg = 'Loading ' + sym + '…';
    if (fit) this.chart.setEmpty(this.chart.emptyMsg);
    try {
      const bars = await this.market.loadBars(sym, tf);
      if (token !== this.chartToken) return;
      this.chart.emptyMsg = this.isSession ? 'The chart starts at the first print. Press Play ( Space ).' : 'No bars for this timeframe.';
      this.chart.setData(bars.slice(), { fit: !!fit });
      this.paintChartMarks();
    } catch (e) {
      if (token !== this.chartToken) return;
      this.chart.setData([], {});
      this.chart.setEmpty('Chart unavailable: ' + e.message);
    }
  }

  pushChart() {
    const bars = this.market.barsSync(this.symbol, this.tf);
    if (bars) { this.chart.update(bars.slice()); this.paintChartMarks(); }
  }

  paintChartMarks() {
    const acct = this.market.acct, sym = this.symbol, c = this.chart.colors || {};
    const lines = [];
    const h = acct.holdings[sym], p = acct.positions[sym];
    if (h) lines.push({ price: h.avg, color: c.accent, title: 'Avg ' + h.qty, dashed: true });
    if (p) lines.push({ price: p.avg, color: c.accent, title: (p.qty > 0 ? 'Long ' : 'Short ') + Math.abs(p.qty), dashed: true });
    for (const o of acct.orders) {
      if (o.symbol !== sym || !broker.isOpenOrder(o)) continue;
      const col = o.side === 'BUY' ? c.up : c.down;
      const px = o.type === 'SL-M' || (o.type === 'SL' && !o.triggered) ? o.trigger : o.price;
      if (px) lines.push({ price: px, color: col, title: o.side[0] + ' ' + o.qty + ' ' + (o.tag === 'exit' ? (o.type === 'LIMIT' ? 'TGT' : 'SL') : o.type), dashed: o.type !== 'LIMIT' });
    }
    const q = this.market.quote(sym);
    if (this.isSession && q && q.lower && q.upper) {
      lines.push({ price: q.lower, color: c.muted, title: 'Lower circuit', dashed: true });
      lines.push({ price: q.upper, color: c.muted, title: 'Upper circuit', dashed: true });
    }
    this.chart.setLines(lines);
    const daily = this.tf === 'D' || this.tf === 'W';
    const marks = acct.trades.filter((t) => t.symbol === sym).slice(-120).map((t) => {
      let time = t.time + IST_OFFSET;
      if (daily) time = Math.floor(time / 86400) * 86400;
      const buy = t.side === 'BUY';
      return { time, position: buy ? 'belowBar' : 'aboveBar', color: buy ? c.up : c.down, shape: buy ? 'arrowUp' : 'arrowDown', text: (buy ? 'B ' : 'S ') + t.qty };
    });
    this.chart.setMarkers(marks);
  }

  // ---------- trading ----------
  trade(side, sym = this.symbol, extra = {}) {
    if (sym !== this.symbol) this.select(sym);
    openTicket({ market: this.market, symbol: sym, side, ...extra, onDone: () => this.ticketDone() });
  }

  async exitLot(sym, product) {
    const acct = this.market.acct;
    const lot = product === 'CNC' ? acct.holdings[sym] : acct.positions[sym];
    if (!lot) return;
    const side = product === 'CNC' || lot.qty > 0 ? 'SELL' : 'BUY';
    const qty = Math.abs(lot.qty);
    if (store.get().settings.confirmOrders && !(await confirmBox('Exit ' + sym + '?', `${side === 'SELL' ? 'Sell' : 'Buy back'} ${qty} ${sym} (${product}) at market. Pending exit orders for it are cancelled first.`, 'Exit at market', side === 'SELL' ? 'sell' : 'buy'))) return;
    for (const o of acct.orders) if (broker.isOpenOrder(o) && o.symbol === sym && o.product === product && o.side === side) broker.cancelOrder(acct, o.id);
    const r = broker.placeOrder(acct, { symbol: sym, side, product, type: 'MARKET', qty, tag: 'exit' }, this.market.mkt);
    if (!r.ok) toast(r.error, 'bad', 6000);
    else if (r.order.status === 'COMPLETE') toast(html`Exited <b>${sym}</b> · ${qty} @ ${fmt(r.order.fillPrice)}`, 'good');
    else toast('Exit placed. It fills at the next open.', 'info');
    this.afterAction();
  }

  async exitAll() {
    const acct = this.market.acct;
    const n = Object.keys(acct.positions).length;
    if (!n) return;
    if (!(await confirmBox('Exit all intraday positions?', `Close ${n} MIS position${n > 1 ? 's' : ''} at market and cancel their pending orders.`, 'Exit all', 'sell'))) return;
    const ev = broker.squareOffMis(acct, this.market.mkt, 'Exited by you');
    toast('Closed ' + ev.length + ' position' + (ev.length === 1 ? '' : 's') + '.', 'info');
    this.afterAction();
  }

  afterAction() {
    this.lastTrade = maxTrade(this.market.acct);
    if (!this.isSession) store.save();
    this.paintChartMarks();
    this.paint();
  }

  dockAction(act, d = {}) {
    const acct = this.market.acct;
    if (act === 'exit') return this.exitLot(d.sym, d.prod);
    if (act === 'exitall') return this.exitAll();
    if (act === 'stop') {
      const lot = d.prod === 'CNC' ? acct.holdings[d.sym] : acct.positions[d.sym];
      if (!lot) return;
      const side = d.prod === 'CNC' || lot.qty > 0 ? 'SELL' : 'BUY';
      return this.trade(side, d.sym, { product: d.prod, type: 'SL-M', qty: Math.abs(lot.qty) });
    }
    if (act === 'sell') return this.trade('SELL', d.sym, { product: 'CNC' });
    if (act === 'add') return this.trade(d.side || 'BUY', d.sym, { product: d.prod });
    if (act === 'cancel') { broker.cancelOrder(acct, d.id); toast('Order cancelled.', 'info'); return this.afterAction(); }
    if (act === 'cancelall') {
      let n = 0;
      for (const o of acct.orders) if (broker.isOpenOrder(o)) { broker.cancelOrder(acct, o.id); n++; }
      toast(n + ' order' + (n === 1 ? '' : 's') + ' cancelled.', 'info');
      return this.afterAction();
    }
    if (act === 'modify') {
      const o = acct.orders.find((x) => x.id === d.id);
      if (o) { this.select(o.symbol); openTicket({ market: this.market, symbol: o.symbol, modify: o, onDone: () => this.ticketDone() }); }
      return;
    }
    if (act === 'reset') return this.resetLive();
    if (act === 'history') { this.showHistory = !this.showHistory; return this.paintDock(); }
  }

  async resetLive() {
    if (!(await confirmBox('Reset the practice account?', 'Holdings, positions, open orders and trade history on the NSE desk go back to a fresh ₹10,00,000. Your journal of closed trades from lessons stays.', 'Reset', 'sell'))) return;
    store.resetLive(1000000);
    this.lastTrade = 0;
    toast('Fresh ₹10,00,000 book. Good luck.', 'good');
    this.paintAll();
    this.paintChartMarks();
  }

  // ---------- watchlist ----------
  async search() {
    const q = this.el.search.value.trim();
    const box = this.el.results;
    if (q.length < 1) { box.hidden = true; return; }
    box.hidden = false;
    set(box, html`<div class="muted pad">Searching…</div>`);
    const res = await this.market.search(q);
    if (this.el.search.value.trim() !== q) return;
    const list = store.get().watchlists[store.get().activeList];
    set(box, res.length ? html`${res.map((r) => html`<button type="button" class="res" data-pick="${r.symbol}" data-name="${r.name}" data-sector="${r.sector || ''}">
      <b>${r.symbol.replace(/^\^/, '')}</b><span>${r.name}</span><em>${list.symbols.includes(r.symbol) ? 'In list' : r.symbol.startsWith('^') ? 'Index' : '+ Add'}</em></button>`)}` : html`<div class="muted pad">No NSE match for “${q}”.</div>`);
  }

  addToList(sym, name, sector) {
    const st = store.get();
    sym = sym.toUpperCase();
    if (name && !st.names[sym]) st.names[sym] = { name, sector: sector || '' };
    const list = st.watchlists[st.activeList];
    if (!list.symbols.includes(sym) && !sym.startsWith('^')) {
      if (list.symbols.length >= 60) { toast('A list holds 60 names. Make a new list with +.', 'warn'); }
      else { list.symbols.unshift(sym); toast(html`<b>${sym}</b> added to ${list.name}.`, 'info', 2200); }
    }
    store.save();
    this.select(sym);
    this.market.refreshNow();
    this.prefetchSparks();
  }

  removeFromList(sym) {
    const st = store.get();
    const list = st.watchlists[st.activeList];
    list.symbols = list.symbols.filter((s) => s !== sym);
    store.save();
    this.paintWatch(true);
  }

  newList() {
    const st = store.get();
    if (st.watchlists.length >= 7) return toast('Seven lists is the limit.', 'warn');
    const name = 'List ' + (st.watchlists.length + 1);
    st.watchlists.push({ name, symbols: [] });
    st.activeList = st.watchlists.length - 1;
    store.save();
    this.paintWatch(true);
    this.el.search.focus();
    toast(name + ' created. Search to add names.', 'info');
  }

  async deleteList() {
    const st = store.get();
    if (st.watchlists.length <= 1) return;
    const l = st.watchlists[st.activeList];
    if (!(await confirmBox('Delete “' + l.name + '”?', 'The names are removed from this list only. Holdings are not touched.', 'Delete', 'sell'))) return;
    st.watchlists.splice(st.activeList, 1);
    st.activeList = 0;
    store.save();
    this.paintWatch(true);
  }

  async prefetchSparks() {
    if (this.isSession) return;
    const syms = this.market.list().map((x) => x.symbol).filter((s) => !this.market.barsSync(s, '5m'));
    const token = (this.sparkToken = (this.sparkToken || 0) + 1);
    let i = 0;
    const worker = async () => {
      while (i < syms.length && token === this.sparkToken && !this.dead) {
        const s = syms[i++];
        try { await this.market.loadBars(s, '5m'); } catch (e) { /* ignore */ }
        this.paint();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  // ---------- painting ----------
  paintAll() {
    if (this.dead) return;
    this.paintWatch();
    this.paintHead();
    this.paintDock();
    this.paintSide();
    if (this.isSession) this.paintSbar();
  }

  rows() {
    const m = this.market;
    let list = m.list();
    if (this.isSession) {
      const f = this.el.search.value.trim().toLowerCase();
      if (f) list = list.filter((x) => x.symbol.toLowerCase().includes(f) || x.name.toLowerCase().includes(f) || (x.sector || '').toLowerCase().includes(f));
    }
    return list;
  }

  paintWatch(force) {
    const m = this.market, st = store.get(), acct = m.acct;
    if (!this.isSession) {
      set(this.el.wlHead, html`<div class="tabs">${st.watchlists.map((l, i) => html`<button type="button" data-list="${i}" class="${i === st.activeList ? 'on' : ''}">${l.name}<small>${l.symbols.length}</small></button>`)}<button type="button" data-act="newlist" title="New list">+</button>${st.watchlists.length > 1 ? html`<button type="button" data-act="dellist" title="Delete this list" class="del">✕</button>` : ''}</div>`);
    } else {
      const idx = m.indexSymbols[0];
      const iq = idx && m.quote(idx);
      set(this.el.wlHead, html`<div class="wl-title"><span>${m.kind === 'lesson' ? 'NEX · lesson exchange' : 'Replay · real NSE minutes'}</span>${iq ? html`<span class="num ${tone(iq.change)}">${iq.name} ${fmt(iq.ltp)} <small>${pct(iq.changePct)}</small></span>` : ''}</div>`);
    }
    const rows = this.rows();
    if (!rows.length) {
      set(this.el.wl, html`<div class="empty-note">${this.isSession ? 'No names match.' : html`This list is empty.<br>Search above to add an NSE name.`}</div>`);
      return;
    }
    const out = rows.map((r) => {
      const q = m.quote(r.symbol);
      const ltp = q ? q.ltp : null;
      const prev = this.prevLtp[r.symbol];
      const flash = prev != null && ltp != null && ltp !== prev ? (ltp > prev ? 'tick-up' : 'tick-down') : '';
      if (ltp != null) this.prevLtp[r.symbol] = ltp;
      const held = acct.holdings[r.symbol] || acct.positions[r.symbol];
      const sp = m.sparkFor(r.symbol);
      return html`<div class="wl-row ${r.symbol === this.symbol ? 'sel' : ''} ${flash}" data-sym="${r.symbol}" role="option">
        <div class="wl-l"><b>${r.symbol}${held ? html`<i class="dot" title="You hold this"></i>` : ''}</b><small>${r.name}</small></div>
        <div class="wl-spark">${raw(sparkline(sp, 54, 18))}</div>
        <div class="wl-r"><span class="num">${ltp != null ? fmt(ltp) : '—'}</span><small class="num ${q ? tone(q.change) : ''}">${q ? pct(q.changePct) : ''}</small></div>
        <div class="wl-act"><button type="button" data-act="buy" class="b" title="Buy (B)">B</button><button type="button" data-act="sell" class="s" title="Sell (S)">S</button>${this.isSession ? '' : html`<button type="button" data-act="rm" title="Remove from list">✕</button>`}</div>
      </div>`;
    });
    set(this.el.wl, html`${out}`);
    if (force) { const sel = $('.wl-row.sel', this.el.wl); if (sel) sel.scrollIntoView({ block: 'nearest' }); }
  }

  paintHead() {
    const m = this.market, sym = this.symbol, q = m.quote(sym), acct = m.acct;
    if (!q) {
      set(this.el.head, html`<div class="h-main"><div class="h-id"><h1>${sym}</h1><span class="muted">${m.status === 'offline' ? 'Price feed offline · ' + (m.error || '') : 'Waiting for the first quote…'}</span></div></div>`);
      return;
    }
    const info = this.isSession ? m.info(sym) : null;
    const sector = (info && info.sector) || store.sectorOf(sym);
    const lo = q.low, hi = q.high;
    const rangePos = lo != null && hi != null && hi > lo ? ((q.ltp - lo) / (hi - lo)) * 100 : 50;
    const h = acct.holdings[sym], p = acct.positions[sym];
    const chips = [];
    if (h) chips.push(html`<span class="chip"><b>${h.qty}</b> held @ ${fmt(h.avg)} <span class="num ${tone(q.ltp - h.avg)}">${signed((q.ltp - h.avg) * h.qty)}</span></span>`);
    if (p) chips.push(html`<span class="chip"><b>${p.qty > 0 ? 'Long' : 'Short'} ${Math.abs(p.qty)}</b> MIS @ ${fmt(p.avg)} <span class="num ${tone((q.ltp - p.avg) * p.qty)}">${signed((q.ltp - p.avg) * p.qty)}</span></span>`);
    if (q.locked) chips.push(html`<span class="chip bad">Locked at ${q.locked} circuit · ${q.locked === 'lower' ? 'no buyers' : 'no sellers'}</span>`);
    if (q.stale) chips.push(html`<span class="chip warn">Last known price</span>`);
    const stats = [
      ['Open', fmt(q.open)], ['High', fmt(q.high)], ['Low', fmt(q.low)], ['Prev', fmt(q.prev)],
      ['Volume', compact(q.volume)],
    ];
    if (q.high52) stats.push(['52W', fmt(q.low52, 0) + ' – ' + fmt(q.high52, 0)]);
    if (q.lower && this.isSession) stats.push(['Band', fmt(q.lower) + ' – ' + fmt(q.upper)]);
    set(this.el.head, html`
      <div class="h-main">
        <div class="h-id">
          <h1>${sym.replace(/^\^/, '')}</h1>
          <span class="muted">${q.name && q.name !== sym ? q.name : ''}${sector ? html` · <span class="sector">${sector}</span>` : ''}</span>
          ${info && info.what ? html`<button type="button" class="link" data-act="about">${this.aboutOpen ? 'Hide' : 'About this company'}</button>` : ''}
        </div>
        <div class="h-px"><span class="ltp num ${tone(q.change)}">${fmt(q.ltp)}</span><span class="num ${tone(q.change)}">${signed(q.change)} (${pct(q.changePct)})</span></div>
        <div class="h-btns">${q.index ? html`<span class="muted small">Indices can’t be traded. Try NIFTYBEES.</span>` : html`<button type="button" class="btn buy" data-act="buy">Buy <kbd>B</kbd></button><button type="button" class="btn sell" data-act="sell">Sell <kbd>S</kbd></button>`}</div>
      </div>
      <div class="h-stats">
        ${stats.map(([k, v]) => html`<div><dt>${k}</dt><dd class="num">${v}</dd></div>`)}
        ${lo != null && hi != null ? html`<div class="range"><dt>Day range</dt><dd><span class="bar"><i style="left:${Math.max(0, Math.min(100, rangePos)).toFixed(1)}%"></i></span></dd></div>` : ''}
      </div>
      ${chips.length ? html`<div class="h-chips">${chips}</div>` : ''}
      ${this.aboutOpen && info ? html`<div class="about"><p><b>What it is.</b> ${info.what}</p><p><b>How it earns.</b> ${info.earns}</p><p><b>What hurts it.</b> ${info.risk}</p><p class="muted small">Invented company. Tick ₹${info.tick} · circuit ${info.circuit}% · beta ${info.beta}</p></div>` : ''}
    `);
  }

  paintTools() {
    const st = store.get();
    set(this.el.tfs, html`${this.market.tfs.map((t) => html`<button type="button" data-tf="${t}" class="${t === this.tf ? 'on' : ''}">${TF_LABEL[t] || t}</button>`)}`);
    set(this.el.inds, html`${IND.map(([k, label]) => html`<button type="button" data-ind="${k}" class="${st.settings.indicators[k] ? 'on' : ''}">${label}</button>`)}`);
  }

  // ---------- dock ----------
  paintDock() {
    const acct = this.market.acct, m = this.market;
    const pos = Object.entries(acct.positions), hold = Object.entries(acct.holdings);
    const open = acct.orders.filter(broker.isOpenOrder);
    const tabs = [['positions', 'Positions', pos.length], ['holdings', 'Holdings', hold.length], ['orders', 'Orders', open.length], ['trades', 'Trades', acct.trades.length], ['funds', 'Funds', null]];
    let tools = '';
    if (this.dockTab === 'positions' && pos.length) tools = html`<button type="button" class="btn tiny ghost" data-act="exitall">Exit all</button>`;
    if (this.dockTab === 'orders') tools = html`${open.length ? html`<button type="button" class="btn tiny ghost" data-act="cancelall">Cancel all</button>` : ''}<button type="button" class="btn tiny ghost" data-act="history">${this.showHistory ? 'Hide' : 'Show'} history</button>`;
    set(this.el.dockTabs, html`<div class="tabs">${tabs.map(([k, l, n]) => html`<button type="button" data-tab="${k}" class="${k === this.dockTab ? 'on' : ''}">${l}${n ? html`<small>${n}</small>` : ''}</button>`)}</div><div class="dock-tools">${tools}</div>`);
    const b = this.el.dockBody;
    const px = (s) => broker.priceOf(acct, m.mkt, s);
    if (this.dockTab === 'positions') {
      if (!pos.length) return set(b, html`<div class="empty-note">No intraday (MIS) positions. MIS lets you short and uses 5× margin. It is squared off at 15:20.</div>`);
      let tot = 0;
      const rows = pos.map(([s, p]) => {
        const ltp = px(s), pnl = (ltp - p.avg) * p.qty;
        tot += pnl + (p.realized || 0);
        return html`<tr data-sym="${s}" class="${s === this.symbol ? 'sel' : ''}"><td><b>${s}</b> <span class="tag ${p.qty > 0 ? 'up' : 'down'}">${p.qty > 0 ? 'LONG' : 'SHORT'}</span>${p.protected ? '' : html` <span class="tag warn" title="No stop-loss order">no stop</span>`}</td>
          <td class="num">${p.qty}</td><td class="num">${fmt(p.avg)}</td><td class="num">${fmt(ltp)}</td>
          <td class="num ${tone(pnl)}">${signed(pnl)}</td><td class="num ${tone(ltp - p.avg)}">${pct(((ltp - p.avg) / p.avg) * 100 * Math.sign(p.qty))}</td>
          <td class="acts"><button type="button" class="btn tiny ghost" data-act="add" data-sym="${s}" data-prod="MIS" data-side="${p.qty > 0 ? 'BUY' : 'SELL'}">Add</button><button type="button" class="btn tiny ghost" data-act="stop" data-sym="${s}" data-prod="MIS">Stop</button><button type="button" class="btn tiny sell" data-act="exit" data-sym="${s}" data-prod="MIS">Exit</button></td></tr>`;
      });
      return set(b, html`<table class="grid"><thead><tr><th>Instrument</th><th>Qty</th><th>Avg</th><th>LTP</th><th>P&amp;L</th><th>Chg</th><th></th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="4">Total (incl. booked today)</td><td class="num ${tone(tot)}">${signed(tot)}</td><td colspan="2"></td></tr></tfoot></table>`);
    }
    if (this.dockTab === 'holdings') {
      if (!hold.length) return set(b, html`<div class="empty-note">No holdings yet. A CNC buy is paid in full and stays after the close.</div>`);
      let inv = 0, cur = 0, day = 0;
      const rows = hold.map(([s, h]) => {
        const q = m.quote(s), ltp = px(s);
        const d = q && q.prev ? (ltp - q.prev) * h.qty : 0;
        inv += h.qty * h.avg; cur += h.qty * ltp; day += d;
        return html`<tr data-sym="${s}" class="${s === this.symbol ? 'sel' : ''}"><td><b>${s}</b>${h.protected ? '' : html` <span class="tag warn">no stop</span>`}</td><td class="num">${h.qty}</td><td class="num">${fmt(h.avg)}</td><td class="num">${fmt(ltp)}</td>
          <td class="num">${fmt(h.qty * ltp)}</td><td class="num ${tone(ltp - h.avg)}">${signed((ltp - h.avg) * h.qty)}</td><td class="num ${tone(ltp - h.avg)}">${pct(((ltp - h.avg) / h.avg) * 100)}</td><td class="num ${tone(d)}">${signed(d)}</td>
          <td class="acts"><button type="button" class="btn tiny ghost" data-act="add" data-sym="${s}" data-prod="CNC">Add</button><button type="button" class="btn tiny ghost" data-act="stop" data-sym="${s}" data-prod="CNC">Stop</button><button type="button" class="btn tiny sell" data-act="sell" data-sym="${s}">Sell</button></td></tr>`;
      });
      return set(b, html`<table class="grid"><thead><tr><th>Instrument</th><th>Qty</th><th>Avg</th><th>LTP</th><th>Value</th><th>P&amp;L</th><th>Net</th><th>Day</th><th></th></tr></thead><tbody>${rows}</tbody>
        <tfoot><tr><td colspan="4">Invested ${money(inv, 0)}</td><td class="num">${money(cur, 0)}</td><td class="num ${tone(cur - inv)}">${signed(cur - inv)}</td><td class="num ${tone(cur - inv)}">${inv ? pct(((cur - inv) / inv) * 100) : ''}</td><td class="num ${tone(day)}">${signed(day)}</td><td></td></tr></tfoot></table>`);
    }
    if (this.dockTab === 'orders') {
      const done = this.showHistory ? acct.orders.filter((o) => !broker.isOpenOrder(o)).slice(-60).reverse() : [];
      if (!open.length && !done.length) return set(b, html`<div class="empty-note">No open orders. Limit and stop orders wait here until they trigger or expire at the close (GTT ones survive).</div>`);
      const row = (o, live) => {
        const priceTxt = o.type === 'MARKET' ? 'MKT' : o.type === 'SL-M' ? 'MKT' : fmt(o.price);
        return html`<tr data-sym="${o.symbol}"><td class="muted num">${istTime(o.placedAt)}</td><td><span class="tag ${o.side === 'BUY' ? 'up' : 'down'}">${o.side}</span> <b>${o.symbol}</b>${o.tag === 'exit' ? html` <span class="tag">${o.group ? 'bracket' : 'exit'}</span>` : ''}${o.tag === 'squareoff' ? html` <span class="tag">auto</span>` : ''}</td>
          <td>${o.type}${o.amo ? ' · AMO' : ''}</td><td>${o.product}${o.validity === 'GTT' ? ' · GTT' : ''}</td><td class="num">${o.qty}</td><td class="num">${o.status === 'COMPLETE' ? fmt(o.fillPrice) : priceTxt}</td><td class="num">${o.trigger ? fmt(o.trigger) : ''}</td>
          <td><span class="st st-${o.status.toLowerCase()}" title="${o.reason || ''}">${o.status.replace('_', ' ')}</span>${o.reason && !live && o.status !== 'COMPLETE' ? html`<div class="muted small">${o.reason}</div>` : ''}</td>
          <td class="acts">${live ? html`<button type="button" class="btn tiny ghost" data-act="modify" data-id="${o.id}">Modify</button><button type="button" class="btn tiny ghost" data-act="cancel" data-id="${o.id}">Cancel</button>` : ''}</td></tr>`;
      };
      return set(b, html`<table class="grid"><thead><tr><th>Time</th><th>Instrument</th><th>Type</th><th>Product</th><th>Qty</th><th>Price</th><th>Trigger</th><th>Status</th><th></th></tr></thead>
        <tbody>${open.slice().reverse().map((o) => row(o, true))}${done.length ? html`<tr class="sep"><td colspan="9">History</td></tr>${done.map((o) => row(o, false))}` : ''}</tbody></table>`);
    }
    if (this.dockTab === 'trades') {
      if (!acct.trades.length) return set(b, html`<div class="empty-note">Fills appear here, with the charges each one paid.</div>`);
      const rows = acct.trades.slice(-150).reverse().map((t) => html`<tr data-sym="${t.symbol}"><td class="muted num">${istTime(t.time, true)}</td><td><span class="tag ${t.side === 'BUY' ? 'up' : 'down'}">${t.side}</span> <b>${t.symbol}</b>${t.tag ? html` <span class="tag">${t.tag}</span>` : ''}</td><td>${t.product}</td><td class="num">${t.qty}</td><td class="num">${fmt(t.price)}</td><td class="num">${fmt(t.qty * t.price)}</td><td class="num muted">${fmt(t.charges)}</td></tr>`);
      const closed = acct.closed.slice(-1)[0];
      return set(b, html`<table class="grid"><thead><tr><th>Time</th><th>Instrument</th><th>Product</th><th>Qty</th><th>Price</th><th>Value</th><th>Charges</th></tr></thead><tbody>${rows}</tbody></table>
        ${closed ? html`<p class="muted small pad">Last closed: ${closed.symbol} ${closed.dir.toLowerCase()} ${closed.qty} · gross ${signed(closed.gross)} · charges ${fmt(closed.charges)} · <b class="${tone(closed.net)}">net ${signed(closed.net)}</b></p>` : ''}`);
    }
    // funds
    const eq = broker.equity(acct, m.mkt), avail = broker.available(acct, m.mkt);
    const margin = broker.misMarginUsed(acct), blocked = broker.blockedByOrders(acct, m.mkt);
    const hv = broker.holdingsValue(acct, m.mkt), hc = broker.holdingsCost(acct), mu = broker.misUnrealized(acct, m.mkt);
    const rows = [
      ['Available to trade', money(avail)], ['Cash ledger', money(acct.cash)], ['MIS margin in use', money(margin)], ['Blocked by open orders', money(blocked)],
      ['Holdings at cost', money(hc)], ['Holdings now', money(hv)], ['Open MIS P&L', signed(mu)], ['Charges paid so far', money(acct.stats.chargesPaid)],
      ['Starting capital', money(acct.startCash)], ['Account value', money(eq)],
    ];
    set(b, html`<div class="funds"><dl class="kv">${rows.map(([k, v]) => html`<dt>${k}</dt><dd class="num">${v}</dd>`)}</dl>
      <div class="funds-side"><div class="big num ${tone(eq - acct.startCash)}">${signed(eq - acct.startCash)}</div><div class="muted">${pct(((eq - acct.startCash) / acct.startCash) * 100)} since the start</div>
      ${this.isSession ? html`<p class="muted small">This lesson has its own sealed ₹10,00,000 book. Your NSE desk is untouched.</p>` : html`<button type="button" class="btn ghost" data-act="reset">Reset to ₹10,00,000</button><p class="muted small">Practice money. Nothing is sent to a broker.</p>`}</div></div>`);
  }

  // ---------- side panel ----------
  paintSide() {
    const m = this.market, acct = m.acct;
    const eq = broker.equity(acct, m.mkt);
    const pnl = eq - acct.startCash;
    const open = broker.misUnrealized(acct, m.mkt) + broker.holdingsValue(acct, m.mkt) - broker.holdingsCost(acct);
    const curve = acct.curve.map((c) => c.eq);
    const account = html`<section class="card acct">
      <header><h3>${this.market.kind === 'lesson' ? 'Lesson book' : this.market.kind === 'replay' ? 'Replay book' : 'Practice account'}</h3><span class="muted small">${acct.closed.length} closed</span></header>
      <div class="eq num">${money(eq, 0)}</div>
      <div class="num ${tone(pnl)}">${signed(pnl)} <small>(${pct((pnl / acct.startCash) * 100)})</small></div>
      ${curve.length > 2 ? raw('<div class="eq-spark">' + sparkline(curve, 260, 40) + '</div>') : ''}
      <dl class="kv tight"><dt>Available</dt><dd class="num">${money(broker.available(acct, m.mkt), 0)}</dd><dt>Open P&amp;L</dt><dd class="num ${tone(open)}">${signed(open)}</dd><dt>Charges</dt><dd class="num">${money(acct.stats.chargesPaid)}</dd><dt>Max drawdown</dt><dd class="num">${acct.stats.maxDrawdown.toFixed(2)}%</dd></dl>
    </section>`;
    if (!this.isSession) {
      const qs = m.list().map((x) => m.quote(x.symbol)).filter((q) => q && !q.stale && q.ltp);
      const sorted = qs.slice().sort((a, b) => b.changePct - a.changePct);
      const up = sorted.slice(0, 4), down = sorted.slice(-4).reverse().filter((q) => !up.includes(q));
      const mv = (q) => html`<div class="mv" data-sym="${q.symbol}"><b>${q.symbol}</b><span class="num">${fmt(q.ltp)}</span><span class="num ${tone(q.change)}">${pct(q.changePct)}</span></div>`;
      const breadthUp = qs.filter((q) => q.change > 0).length;
      set(this.el.side, html`${account}
        <section class="card">
          <header><h3>Movers in this list</h3><span class="muted small">${qs.length ? breadthUp + ' up · ' + (qs.length - breadthUp) + ' down' : ''}</span></header>
          ${qs.length ? html`${qs.length ? html`<div class="breadth"><i style="width:${((breadthUp / qs.length) * 100).toFixed(0)}%"></i></div>` : ''}<div class="movers">${up.map(mv)}${down.length ? html`<hr>${down.map(mv)}` : ''}</div>` : html`<p class="muted small">Waiting for quotes…</p>`}
        </section>
        <section class="card tips"><header><h3>Keys</h3></header>
          <p><kbd>B</kbd> buy · <kbd>S</kbd> sell · <kbd>/</kbd> search · <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Esc</kbd> close</p>
          <p class="muted small">Click the chart while the ticket is open to set the price. Live prices refresh every 3s while NSE is open; orders placed after hours wait as AMO and fill at the next open.</p>
        </section>`);
      return;
    }
    // session
    const def = m.def;
    const now = Date.now();
    if (m.kind === 'lesson' && def && (now - this.goalsAt > 600 || m.done || !this.goals)) {
      this.goalsAt = now;
      const rep = sessionReport(m.session);
      this.goals = def.goals.map((g) => ({ text: g.text, ok: !!g.test(rep) }));
    }
    const news = m.news().slice().reverse();
    const tl = m.data.timeline;
    const when = (n) => { let d = 0; for (let i = tl.length - 1; i >= 0; i--) if (n.t >= tl[i][0]) { d = i; break; } return (tl.length > 1 ? 'Day ' + (d + 1) + ' · ' : '') + istTime(n.t); };
    const next = m.session.nextNews();
    set(this.el.side, html`
      ${m.kind === 'lesson' && def ? html`<section class="card coach"><header><h3>${def.title}</h3><span class="tag">${def.level}</span></header><p>${def.coach}</p>
        <ul class="goals">${(this.goals || []).map((g) => html`<li class="${g.ok ? 'ok' : m.done ? 'no' : ''}"><i></i>${g.text}</li>`)}</ul>
        ${m.done ? html`<button type="button" class="btn primary wide" data-act="debrief">See the debrief</button>` : html`<p class="muted small">Goals update as you trade. Some only settle at the final close.</p>`}</section>` : ''}
      ${m.kind === 'replay' ? html`<section class="card coach"><header><h3>${m.title}</h3><span class="tag">Replay</span></header><p>Real NSE one-minute bars for ${m.data.dates.join(', ')}. The future is hidden. Trade it as if it were live, then compare with what actually happened.</p>${m.done ? html`<button type="button" class="btn primary wide" data-act="debrief">See the summary</button>` : ''}</section>` : ''}
      ${account}
      ${m.kind === 'lesson' ? html`<section class="card news"><header><h3>Wire</h3><span class="muted small">${next ? 'next at ' + when(next) : 'no more prints'}</span></header>
        ${news.length ? news.map((n, i) => html`<article class="${i === 0 ? 'latest' : ''}"><time>${when(n)}</time><p>${n.text}</p>${n.why ? html`<p class="why">${n.why}</p>` : ''}</article>`) : html`<p class="muted small">Headlines land here. The clock pauses when one prints, so you can decide before the price does.</p>`}</section>` : ''}
    `);
  }

  showFlash(n) {
    if (!n) return;
    set(this.el.flash, html`<div class="flash-card"><span class="tag">Breaking · ${istTime(n.t)}</span><p class="hl">${n.text}</p>${n.why ? html`<p class="why">${n.why}</p>` : ''}<div class="row"><button type="button" class="btn ghost" data-act="close">Trade it first</button><button type="button" class="btn primary" data-act="go">Continue ▶ <kbd>Space</kbd></button></div></div>`);
    this.el.flash.hidden = false;
    if (window.matchMedia('(max-width: 900px)').matches) this.setPane('chart');
  }

  // ---------- session bar ----------
  paintSbarStatic() {
    const m = this.market;
    this.el.sbar.innerHTML = `
      <div class="s-id"><span class="tag">${m.kind === 'lesson' ? 'Lesson' : 'Replay'}</span><b></b></div>
      <div class="s-clock"><span class="s-day"></span><span class="s-time num"></span><span class="s-phase"></span></div>
      <div class="s-prog"><i></i></div>
      <div class="s-ctrl">
        <button type="button" class="btn play" data-act="play"></button>
        <div class="seg speeds">${SPEEDS.map((s, i) => `<button type="button" data-act="speed" data-speed="${s}" title="Key ${i + 1}">${s}×</button>`).join('')}</div>
        <button type="button" class="btn ghost" data-act="step" title="One minute ( . )">+1m</button>
        ${m.kind === 'lesson' ? '<button type="button" class="btn ghost" data-act="news" title="Jump to the next headline (N)">Next print</button>' : ''}
        <button type="button" class="btn ghost" data-act="close" title="Run to the close (C)">To close</button>
      </div>
      <div class="s-end"><button type="button" class="btn ghost" data-act="restart" title="Same prices, fresh book">Restart</button><button type="button" class="btn ghost" data-act="exit">Exit</button></div>`;
    $('.s-id b', this.el.sbar).textContent = m.title;
  }

  paintSbar() {
    const m = this.market, sb = this.el.sbar;
    const c = m.session.clockLabel();
    const label = { pre: 'Pre-open', open: 'Market open', closed: 'Closed', done: 'Finished' }[c.phase];
    $('.s-day', sb).textContent = c.days > 1 ? 'Day ' + c.day + ' of ' + c.days : m.data.dates ? istDateLabel(m.data.timeline[0][0]) : 'One session';
    $('.s-time', sb).textContent = c.time;
    const ph = $('.s-phase', sb);
    ph.textContent = label;
    ph.className = 's-phase ' + c.phase;
    $('.s-prog i', sb).style.width = (m.session.progress() * 100).toFixed(2) + '%';
    const play = $('.play', sb);
    play.innerHTML = m.done ? 'Finished' : m.playing ? '❚❚ Pause <kbd>Space</kbd>' : (c.phase === 'closed' ? '▶ Next day' : '▶ Play') + ' <kbd>Space</kbd>';
    play.disabled = m.done;
    play.classList.toggle('on', m.playing);
    $$('[data-speed]', sb).forEach((b) => b.classList.toggle('on', +b.dataset.speed === m.speed));
    $$('[data-act="step"],[data-act="news"],[data-act="close"]', sb).forEach((b) => { b.disabled = m.done; });
  }

  async sessionAction(act, d = {}) {
    const m = this.market;
    if (act === 'play') { this.el.flash.hidden = true; m.toggle(); }
    else if (act === 'speed') m.setSpeed(+d.speed);
    else if (act === 'step') { m.pause(); m.stepOnce(); }
    else if (act === 'news') { this.el.flash.hidden = true; m.pause(); if (!m.jumpNextNews()) toast('No more headlines in this lesson.', 'info'); }
    else if (act === 'close') { this.el.flash.hidden = true; m.pause(); m.jumpToClose(); }
    else if (act === 'restart') { if (await confirmBox('Restart with the same prices?', 'Your lesson book goes back to ₹10,00,000 and the clock to the first open.', 'Restart')) this.opts.onRestart && this.opts.onRestart(); }
    else if (act === 'exit') {
      const busy = m.acct.trades.length && !m.done;
      if (busy && !(await confirmBox('Leave this ' + m.kind + '?', 'It stays paused. Come back from the ' + (m.kind === 'lesson' ? 'Lessons' : 'Replay') + ' page to continue, or start fresh.', 'Leave'))) return;
      m.pause();
      this.opts.onExit && this.opts.onExit();
    }
    this.paint();
  }

  finish(force) {
    const m = this.market;
    if (!this.isSession || !m.done) return;
    if (this.debriefShown && !force) return;
    this.debriefShown = true;
    this.opts.onFinish && this.opts.onFinish(m, this);
  }

  onTheme() { this.chart.applyTheme(); this.paintChartMarks(); }

  destroy() {
    this.dead = true;
    this.sparkToken = -1;
    this.unsub && this.unsub();
    document.removeEventListener('keydown', this.onKey);
    closeTicket();
    if (this.isSession) this.market.pause();
    try { this.chart.destroy(); } catch (e) { /* ignore */ }
  }
}

