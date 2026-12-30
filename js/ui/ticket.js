// Order ticket: a side drawer with a live risk preview.
import * as broker from '../core/broker.js';
import { roundTick, money, fmt, istParts } from '../core/util.js';
import { html, set, toast, confirmBox, esc } from './dom.js';
import * as store from '../store.js';

let current = null;
export const ticketOpen = () => !!current;
export function closeTicket() { if (current) current.close(); }

export function openTicket({ market, symbol, side = 'BUY', product, type, qty, price, trigger, modify, onDone }) {
  closeTicket();
  const st = store.get();
  const q0 = market.quote(symbol);
  if (!q0) { toast('No price for ' + symbol + ' yet.', 'warn'); return; }
  if (q0.index) { toast('Indices cannot be traded directly. Try NIFTYBEES (an ETF) instead.', 'warn'); return; }
  const tick = q0.tick || 0.05;
  const held = market.acct.holdings[symbol];
  const pos = market.acct.positions[symbol];
  const s = {
    side: modify ? modify.side : side,
    product: modify ? modify.product : product || (side === 'SELL' && !held ? 'MIS' : side === 'SELL' && held ? 'CNC' : (market.kind === 'live' ? 'CNC' : 'MIS')),
    type: modify ? modify.type : type || 'LIMIT',
    qty: modify ? modify.qty : qty || (side === 'SELL' && held ? held.qty : side === 'SELL' && pos ? Math.abs(pos.qty) : 1),
    price: modify ? modify.price : price || roundTick(q0.ltp, tick),
    trigger: modify ? modify.trigger : trigger || null,
    validity: modify ? modify.validity : 'DAY',
    useSl: false, sl: null, useTg: false, tg: null,
  };
  if ((s.type === 'SL' || s.type === 'SL-M') && !s.trigger) s.trigger = roundTick(q0.ltp * (s.side === 'BUY' ? 1.01 : 0.99), tick);

  const el = document.createElement('aside');
  el.className = 'ticket';
  el.setAttribute('role', 'dialog');
  el.innerHTML = `
    <header class="t-head"><div><div class="t-sym"></div><div class="t-ltp"></div></div>
      <div class="seg side-seg"><button data-side="BUY">Buy</button><button data-side="SELL">Sell</button></div>
      <button class="icon-btn t-x" aria-label="Close">✕</button></header>
    <div class="t-body">
      <div class="seg full prod-seg"><button data-prod="CNC" title="Delivery: pay in full, keep after close">CNC · Longterm</button><button data-prod="MIS" title="Intraday: 5× leverage, auto-closed 15:20">MIS · Intraday</button></div>
      <div class="seg full type-seg"><button data-type="MARKET">Market</button><button data-type="LIMIT">Limit</button><button data-type="SL">SL</button><button data-type="SL-M">SL-M</button></div>
      <div class="t-grid">
        <label>Qty<div class="stepper"><button type="button" data-q="-1">−</button><input name="qty" inputmode="numeric" autocomplete="off"><button type="button" data-q="1">+</button></div></label>
        <label class="f-price">Price<input name="price" inputmode="decimal" autocomplete="off"></label>
        <label class="f-trigger">Trigger<input name="trigger" inputmode="decimal" autocomplete="off"></label>
        <label class="f-validity">Validity<select name="validity"><option value="DAY">Day</option><option value="GTT">GTT (till triggered)</option></select></label>
      </div>
      <div class="t-protect">
        <label class="chk"><input type="checkbox" name="useSl"> Stop-loss</label><input name="sl" inputmode="decimal" placeholder="price" autocomplete="off">
        <div class="pct-chips" data-for="sl"><button type="button" data-p="0.5">0.5%</button><button type="button" data-p="1">1%</button><button type="button" data-p="2">2%</button></div>
        <label class="chk"><input type="checkbox" name="useTg"> Target</label><input name="tg" inputmode="decimal" placeholder="price" autocomplete="off">
        <div class="pct-chips" data-for="tg"><button type="button" data-r="1.5">1.5R</button><button type="button" data-r="2">2R</button><button type="button" data-r="3">3R</button></div>
      </div>
      <button type="button" class="link size-risk"></button>
      <div class="t-sum"></div>
      <ul class="t-warn"></ul>
    </div>
    <footer class="t-foot"><button class="btn ghost t-cancel">Cancel <kbd>Esc</kbd></button><button class="btn t-go"></button></footer>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  const $ = (sel) => el.querySelector(sel);
  const inp = (n) => el.querySelector(`[name="${n}"]`);
  if (modify) { el.querySelector('.side-seg').classList.add('locked'); el.querySelector('.prod-seg').classList.add('locked'); el.querySelector('.t-protect').hidden = true; }

  const write = () => {
    inp('qty').value = s.qty;
    inp('price').value = s.price ?? '';
    inp('trigger').value = s.trigger ?? '';
    inp('validity').value = s.validity;
    inp('useSl').checked = s.useSl; inp('sl').value = s.sl ?? ''; inp('sl').disabled = !s.useSl;
    inp('useTg').checked = s.useTg; inp('tg').value = s.tg ?? ''; inp('tg').disabled = !s.useTg;
  };
  const read = () => {
    s.qty = Math.max(0, parseInt(inp('qty').value, 10) || 0);
    s.price = parseFloat(inp('price').value) || null;
    s.trigger = parseFloat(inp('trigger').value) || null;
    s.validity = inp('validity').value;
    s.useSl = inp('useSl').checked; s.sl = parseFloat(inp('sl').value) || null;
    s.useTg = inp('useTg').checked; s.tg = parseFloat(inp('tg').value) || null;
  };
  const entryRef = (q) => (s.type === 'MARKET' ? q.ltp : s.type === 'SL-M' ? s.trigger || q.ltp : s.price || q.ltp);
  const req = () => ({
    symbol, side: s.side, product: s.product, type: s.type, qty: s.qty,
    price: s.type === 'LIMIT' || s.type === 'SL' ? s.price : null,
    trigger: s.type === 'SL' || s.type === 'SL-M' ? s.trigger : null,
    validity: s.product === 'CNC' && s.type !== 'MARKET' ? s.validity : 'DAY',
    stoploss: s.useSl ? s.sl : null, target: s.useTg ? s.tg : null,
  });

  function paint() {
    const q = market.quote(symbol) || q0;
    const buy = s.side === 'BUY';
    el.classList.toggle('sell', !buy);
    set($('.t-sym'), html`<b>${symbol}</b> <span class="muted">${q.name && q.name !== symbol ? q.name : ''}</span>`);
    set($('.t-ltp'), html`<span class="num">${fmt(q.ltp)}</span> <span class="${q.change >= 0 ? 'up' : 'down'} num">${q.change >= 0 ? '+' : ''}${fmt(q.change)} (${q.changePct.toFixed(2)}%)</span> ${market.isOpen() ? '' : html`<span class="pill closed">AMO · fills at next open</span>`}`);
    el.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === s.side));
    el.querySelectorAll('[data-prod]').forEach((b) => b.classList.toggle('on', b.dataset.prod === s.product));
    el.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('on', b.dataset.type === s.type));
    $('.f-price').hidden = !(s.type === 'LIMIT' || s.type === 'SL');
    $('.f-trigger').hidden = !(s.type === 'SL' || s.type === 'SL-M');
    $('.f-validity').hidden = !(s.product === 'CNC' && s.type !== 'MARKET');
    const r = req();
    const e = broker.estimate(market.acct, r, market.mkt);
    $('.size-risk').hidden = !(s.useSl && s.sl);
    $('.size-risk').textContent = 'Size for ' + st.settings.riskPct + '% risk of capital →';
    const rows = [
      ['Order value', money(e.qty * e.price)],
      [s.product === 'MIS' ? 'Margin (20%)' : 'Required', money(e.margin)],
      ['Available', money(e.available)],
      ['Charges (round trip est.)', money(e.roundTripCharges)],
      ['Size vs capital', e.exposurePct.toFixed(1) + '%'],
    ];
    if (e.risk != null) rows.push(['Risk if stopped', money(e.risk) + ' · ' + e.riskPct.toFixed(2) + '%']);
    if (e.reward != null) rows.push(['Reward at target', money(e.reward)]);
    if (e.rr != null) rows.push(['Reward : risk', e.rr.toFixed(2) + ' : 1']);
    rows.push(['Break-even move', '₹' + fmt(e.breakevenMove) + ' / share']);
    set($('.t-sum'), html`<dl>${rows.map(([k, v]) => html`<dt>${k}</dt><dd class="num">${v}</dd>`)}</dl>`);

    const warns = [];
    if (e.qty && e.margin > e.available) warns.push(['bad', 'Not enough funds for this size.']);
    if (e.exposurePct > 40) warns.push(['bad', 'This one position is ' + e.exposurePct.toFixed(0) + '% of your capital. Most pros keep a single trade far smaller.']);
    else if (e.exposurePct > 20) warns.push(['warn', 'Large position: ' + e.exposurePct.toFixed(0) + '% of capital.']);
    if (e.riskPct != null && e.riskPct > 2) warns.push(['warn', 'You would risk ' + e.riskPct.toFixed(1) + '% of capital. Many traders cap risk at 1–2% per trade.']);
    if (!modify && s.product === 'MIS' && !s.useSl && !isExit()) warns.push(['warn', 'Intraday without a stop-loss. Tick “Stop-loss” to attach one automatically.']);
    if (e.rr != null && e.rr < 1) warns.push(['warn', 'Reward is smaller than risk.']);
    if (s.type === 'MARKET' && market.isOpen()) {
      const m = istParts(market.mkt.now).minuteOfDay;
      if (m < 9 * 60 + 20) warns.push(['info', 'Market orders in the first 5 minutes often fill at the excitement price.']);
    }
    if (s.type === 'SL') warns.push(['info', 'SL becomes a limit order once triggered. If price gaps past your limit it may not fill. SL-M always fills.']);
    if (s.product === 'MIS') warns.push(['info', 'MIS positions are squared off automatically at 15:20.']);
    if (e.qty && e.breakevenMove > 0 && e.risk == null && e.price > 0 && (e.breakevenMove / e.price) * 100 > 0.25) warns.push(['info', 'Charges alone need a ' + ((e.breakevenMove / e.price) * 100).toFixed(2) + '% move to break even.']);
    set($('.t-warn'), html`${warns.map(([k, t]) => html`<li class="${k}">${t}</li>`)}`);
    const verb = modify ? 'Modify' : s.side === 'BUY' ? 'Buy' : 'Sell';
    $('.t-go').className = 'btn t-go ' + (s.side === 'BUY' ? 'buy' : 'sell');
    $('.t-go').innerHTML = esc(verb + ' ' + (s.qty || 0) + ' ' + symbol) + ' <kbd>Enter</kbd>';
    current.warns = warns;
  }
  const isExit = () => {
    const h = market.acct.holdings[symbol], p = market.acct.positions[symbol];
    if (s.side === 'SELL' && s.product === 'CNC' && h) return true;
    if (p && ((p.qty > 0 && s.side === 'SELL') || (p.qty < 0 && s.side === 'BUY'))) return true;
    return false;
  };

  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const q = market.quote(symbol) || q0;
    if (b.dataset.side && !modify) { s.side = b.dataset.side; if (s.useSl) s.sl = null; if (s.useTg) s.tg = null; defaultsForProtect(q); }
    else if (b.dataset.prod && !modify) s.product = b.dataset.prod;
    else if (b.dataset.type) {
      read(); s.type = b.dataset.type;
      if ((s.type === 'SL' || s.type === 'SL-M') && !s.trigger) s.trigger = roundTick(q.ltp * (s.side === 'BUY' ? 1.005 : 0.995), tick);
      if (s.type === 'SL') s.price = s.trigger;
      if (s.type === 'LIMIT' && !s.price) s.price = roundTick(q.ltp, tick);
    } else if (b.dataset.q) { read(); s.qty = Math.max(1, s.qty + +b.dataset.q); }
    else if (b.dataset.p) { read(); const ref = entryRef(q); s.useSl = true; s.sl = roundTick(ref * (1 - (s.side === 'BUY' ? 1 : -1) * b.dataset.p / 100), tick); }
    else if (b.dataset.r) { read(); const ref = entryRef(q); if (!s.sl) { s.useSl = true; s.sl = roundTick(ref * (s.side === 'BUY' ? 0.99 : 1.01), tick); } s.useTg = true; s.tg = roundTick(ref + (ref - s.sl) * +b.dataset.r, tick); }
    else if (b.classList.contains('size-risk')) { read(); const n = broker.sizeForRisk(market.acct, market.mkt, entryRef(q), s.sl, st.settings.riskPct, s.product); if (n > 0) s.qty = n; else toast('Stop is too close or funds too low to size.', 'warn'); }
    else if (b.classList.contains('t-x') || b.classList.contains('t-cancel')) return close();
    else if (b.classList.contains('t-go')) return submit();
    else return;
    write(); paint();
  });
  function defaultsForProtect() { /* keep user values blank after side flip */ }
  el.addEventListener('input', (ev) => {
    read();
    if (ev.target.name === 'useSl' && s.useSl && !s.sl) { const q = market.quote(symbol) || q0; s.sl = roundTick(entryRef(q) * (s.side === 'BUY' ? 0.99 : 1.01), tick); }
    if (ev.target.name === 'useTg' && s.useTg && !s.tg) { const q = market.quote(symbol) || q0; s.tg = roundTick(entryRef(q) * (s.side === 'BUY' ? 1.02 : 0.98), tick); }
    if (ev.target.type === 'checkbox' || ev.target.tagName === 'SELECT') write();
    else { inp('sl').disabled = !s.useSl; inp('tg').disabled = !s.useTg; }
    paint();
  });
  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
    else if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); submit(); }
  };
  el.addEventListener('keydown', onKey);
  const unsub = market.subscribe(() => paint());

  async function submit() {
    read();
    const bad = (current.warns || []).filter((w) => w[0] === 'bad' && !/funds/.test(w[1]));
    if (bad.length && st.settings.confirmOrders) {
      const ok = await confirmBox('Place this order anyway?', bad.map((b) => b[1]).join(' '), 'Place order', s.side === 'BUY' ? 'buy' : 'sell');
      if (!ok) return;
    }
    const r = req();
    const res = modify ? broker.modifyOrder(market.acct, modify.id, { qty: r.qty, price: r.price, trigger: r.trigger, type: r.type }, market.mkt) : broker.placeOrder(market.acct, r, market.mkt);
    if (!res.ok) { toast(res.error, 'bad', 6000); return; }
    const o = res.order;
    const msg = o.status === 'COMPLETE' ? `${o.side === 'BUY' ? 'Bought' : 'Sold'} ${o.qty} ${o.symbol} @ ${fmt(o.fillPrice)}` : modify ? 'Order modified' : `${o.side} ${o.qty} ${o.symbol} placed · ${o.amo ? 'AMO, waits for the open' : o.status === 'TRIGGER_PENDING' ? 'waiting for trigger ' + fmt(o.trigger) : 'open at ' + fmt(o.price)}`;
    toast(msg, o.status === 'COMPLETE' ? 'good' : 'info');
    if (market.kind === 'live') store.save();
    close();
    onDone && onDone(o);
  }
  function close() {
    unsub();
    el.classList.remove('in');
    setTimeout(() => el.remove(), 200);
    current = null;
  }
  current = { close, el, setPrice: (p) => { read(); const v = roundTick(p, tick); if (s.type === 'MARKET') s.type = 'LIMIT'; if (s.type === 'SL-M') s.trigger = v; else s.price = v; write(); paint(); } };
  write(); paint();
  setTimeout(() => { const f = inp('qty'); f.focus(); f.select(); }, 60);
  return current;
}

export function ticketSetPrice(p) { if (current) current.setPrice(p); }
