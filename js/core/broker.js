// Paper broker. One engine for every mode: live NSE, real-day replay and lessons.
// State is plain JSON so it can be saved to localStorage as-is.
//
// A `mkt` context is passed in by the caller:
//   { now: epochSec, isOpen: bool, slipTicks: number,
//     quote(symbol) -> { ltp, tick, lower, upper, locked } | null }

import { charges, marginFor, MIS_LEVERAGE } from './charges.js';
import { r2, roundTick, isOnTick, istDateKey, istParts, SQUAREOFF_MIN } from './util.js';

export const TYPES = ['MARKET', 'LIMIT', 'SL', 'SL-M'];

export function newAccount(cash = 1000000, mode = 'live') {
  return {
    v: 2, mode, startCash: cash, cash,
    holdings: {}, positions: {},
    orders: [], trades: [], closed: [],
    nextId: 1, tradingDate: null, lastPrice: {},
    curve: [],
    stats: { averagedDown: 0, autoSquareOffs: 0, chargesPaid: 0, peakEquity: cash, maxDrawdown: 0, maxPositionPct: 0, ordersPlaced: 0, rejections: 0, unprotectedEntries: 0, entries: 0 },
  };
}

const OPEN_STATES = new Set(['OPEN', 'TRIGGER_PENDING']);
export const isOpenOrder = (o) => OPEN_STATES.has(o.status);
const sign = (n) => (n > 0 ? 1 : n < 0 ? -1 : 0);

// ---------- valuation ----------
export function priceOf(acct, mkt, symbol) {
  const q = mkt && mkt.quote(symbol);
  return (q && q.ltp) || acct.lastPrice[symbol] || 0;
}

export function misMarginUsed(acct) {
  let m = 0;
  for (const p of Object.values(acct.positions)) m += (Math.abs(p.qty) * p.avg) / MIS_LEVERAGE;
  return m;
}
export function misUnrealized(acct, mkt) {
  let u = 0;
  for (const [s, p] of Object.entries(acct.positions)) if (p.qty) u += (priceOf(acct, mkt, s) - p.avg) * p.qty;
  return u;
}
export function holdingsValue(acct, mkt) {
  let v = 0;
  for (const [s, h] of Object.entries(acct.holdings)) v += h.qty * priceOf(acct, mkt, s);
  return v;
}
export function holdingsCost(acct) {
  let v = 0;
  for (const h of Object.values(acct.holdings)) v += h.qty * h.avg;
  return v;
}
export function equity(acct, mkt) {
  return acct.cash + holdingsValue(acct, mkt) + misUnrealized(acct, mkt);
}

function orderRefPrice(o, mkt, acct) {
  if (o.type === 'LIMIT' || o.type === 'SL') return o.price;
  if (o.type === 'SL-M') return o.trigger;
  return priceOf(acct, mkt, o.symbol);
}

// Funds blocked by orders that would add exposure if they filled.
function reserveFor(acct, o, mkt) {
  if (o.product === 'CNC') {
    if (o.side === 'SELL') return 0;
    const px = orderRefPrice(o, mkt, acct);
    return o.qty * px + charges('BUY', 'CNC', o.qty, px).total;
  }
  const pos = acct.positions[o.symbol];
  const dir = o.side === 'BUY' ? 1 : -1;
  let adds = o.qty;
  if (pos && sign(pos.qty) === -dir) adds = Math.max(0, o.qty - Math.abs(pos.qty));
  return marginFor('MIS', adds, orderRefPrice(o, mkt, acct));
}
export function blockedByOrders(acct, mkt, skipId) {
  let b = 0;
  const groups = new Set();
  for (const o of acct.orders) {
    if (!isOpenOrder(o) || o.id === skipId) continue;
    if (o.group) { if (groups.has(o.group)) continue; groups.add(o.group); }
    b += reserveFor(acct, o, mkt);
  }
  return b;
}
export function available(acct, mkt, skipId) {
  return acct.cash - misMarginUsed(acct) - blockedByOrders(acct, mkt, skipId) + Math.min(0, misUnrealized(acct, mkt));
}

function pendingCncSellQty(acct, symbol, skipId) {
  let q = 0;
  const groups = new Set();
  for (const o of acct.orders) {
    if (!isOpenOrder(o) || o.id === skipId || o.symbol !== symbol || o.product !== 'CNC' || o.side !== 'SELL') continue;
    if (o.group) { if (groups.has(o.group)) continue; groups.add(o.group); }
    q += o.qty;
  }
  return q;
}

// ---------- validation ----------
function validate(acct, req, mkt, skipId) {
  const q = mkt.quote(req.symbol);
  if (!q || !q.ltp) return 'No price for ' + req.symbol + ' yet. Wait for a quote.';
  if (q.index) return 'An index cannot be bought directly. Trade a stock (or an index ETF like NIFTYBEES).';
  const tick = q.tick || 0.05;
  if (!['BUY', 'SELL'].includes(req.side)) return 'Choose buy or sell.';
  if (!['CNC', 'MIS'].includes(req.product)) return 'Choose CNC or MIS.';
  if (!TYPES.includes(req.type)) return 'Unknown order type.';
  if (!Number.isInteger(req.qty) || req.qty < 1) return 'Quantity must be a whole number, at least 1.';
  if (req.qty > 1e6) return 'Quantity is too large.';
  const needPrice = req.type === 'LIMIT' || req.type === 'SL';
  const needTrig = req.type === 'SL' || req.type === 'SL-M';
  if (needPrice && !(req.price > 0)) return 'Enter a price.';
  if (needTrig && !(req.trigger > 0)) return 'Enter a trigger price.';
  if (needPrice && !isOnTick(req.price, tick)) return 'Price must be a multiple of the tick size ₹' + tick + '.';
  if (needTrig && !isOnTick(req.trigger, tick)) return 'Trigger must be a multiple of the tick size ₹' + tick + '.';
  const inBand = (px) => (!q.lower || px >= q.lower - 1e-9) && (!q.upper || px <= q.upper + 1e-9);
  if (needPrice && !inBand(req.price)) return 'Price is outside today’s circuit band (' + q.lower + ' – ' + q.upper + ').';
  if (needTrig && !inBand(req.trigger)) return 'Trigger is outside today’s circuit band.';
  if (needTrig) {
    if (req.side === 'BUY' && req.trigger <= q.ltp) return 'A stop-loss BUY triggers above the market: trigger must be higher than LTP ' + q.ltp + '.';
    if (req.side === 'SELL' && req.trigger >= q.ltp) return 'A stop-loss SELL triggers below the market: trigger must be lower than LTP ' + q.ltp + '.';
  }
  if (req.type === 'SL') {
    if (req.side === 'BUY' && req.price < req.trigger) return 'For an SL buy, the limit price must be at or above the trigger.';
    if (req.side === 'SELL' && req.price > req.trigger) return 'For an SL sell, the limit price must be at or below the trigger.';
  }
  if (req.validity === 'GTT' && req.product !== 'CNC') return 'Good-till-triggered is for CNC (delivery) orders only.';
  if (req.product === 'CNC' && req.side === 'SELL') {
    const h = acct.holdings[req.symbol];
    const free = (h ? h.qty : 0) - pendingCncSellQty(acct, req.symbol, skipId);
    if (!req.group && free < req.qty) {
      return h ? 'You can sell ' + Math.max(0, free) + ' (others are in pending sell orders).' : 'You do not hold ' + req.symbol + '. Short selling is intraday only: use MIS.';
    }
  }
  const ref = req.type === 'MARKET' ? q.ltp : req.type === 'SL-M' ? req.trigger : req.price;
  if (req.stoploss != null || req.target != null) {
    if (req.stoploss != null && !isOnTick(req.stoploss, tick)) return 'Stop-loss must be on tick ₹' + tick + '.';
    if (req.target != null && !isOnTick(req.target, tick)) return 'Target must be on tick ₹' + tick + '.';
    const d = req.side === 'BUY' ? 1 : -1;
    if (req.stoploss != null && (req.stoploss - ref) * d >= 0) return 'Stop-loss must be ' + (d > 0 ? 'below' : 'above') + ' the entry price.';
    if (req.target != null && (req.target - ref) * d <= 0) return 'Target must be ' + (d > 0 ? 'above' : 'below') + ' the entry price.';
  }
  const need = reserveFor(acct, { ...req, price: req.price, trigger: req.trigger }, mkt);
  const have = available(acct, mkt, skipId);
  if (need > have + 0.005) return 'Insufficient funds: this order needs ' + fmtR(need) + ', available ' + fmtR(Math.max(0, have)) + '.';
  return null;
}
const fmtR = (n) => '₹' + r2(n).toLocaleString('en-IN');

// ---------- matching ----------
function slip(q, side, ticks) {
  const t = (q && q.tick) || 0.05;
  return (side === 'BUY' ? 1 : -1) * t * (ticks == null ? 1 : ticks);
}

// Returns a fill price, or null. May flip `o.triggered`.
export function matchPrice(o, bar, q, slipTicks) {
  const { o: open, h, l } = bar;
  const buy = o.side === 'BUY';
  if (bar.locked === 'lower' && !buy) return null; // no bids
  if (bar.locked === 'upper' && buy) return null; // no offers
  let px = null;
  if (o.type === 'MARKET') px = open + slip(q, o.side, slipTicks);
  else if (o.type === 'LIMIT') {
    if (buy && l <= o.price) px = Math.min(o.price, open);
    if (!buy && h >= o.price) px = Math.max(o.price, open);
  } else {
    let trigPx = null;
    if (!o.triggered) {
      if (buy && h >= o.trigger) trigPx = Math.max(o.trigger, open);
      if (!buy && l <= o.trigger) trigPx = Math.min(o.trigger, open);
      if (trigPx == null) return null;
      o.triggered = true;
      o.status = 'OPEN';
    }
    if (o.type === 'SL-M') px = (trigPx ?? open) + slip(q, o.side, slipTicks);
    else if (trigPx != null) {
      if (buy ? trigPx <= o.price : trigPx >= o.price) px = trigPx;
      else return null; // gapped through the limit: sits unfilled
    } else {
      if (buy && l <= o.price) px = Math.min(o.price, open);
      if (!buy && h >= o.price) px = Math.max(o.price, open);
    }
  }
  if (px == null) return null;
  if (q) {
    if (q.upper) px = Math.min(px, q.upper);
    if (q.lower) px = Math.max(px, q.lower);
  }
  return roundTick(px, (q && q.tick) || 0.05);
}

// ---------- order lifecycle ----------
export function placeOrder(acct, raw, mkt) {
  const req = {
    symbol: String(raw.symbol || '').toUpperCase(),
    side: raw.side, product: raw.product || 'CNC', type: raw.type || 'MARKET',
    qty: Math.floor(+raw.qty), price: raw.price != null && raw.price !== '' ? r2(+raw.price) : null,
    trigger: raw.trigger != null && raw.trigger !== '' ? r2(+raw.trigger) : null,
    validity: raw.product === 'MIS' ? 'DAY' : raw.validity || 'DAY',
    stoploss: raw.stoploss != null && raw.stoploss !== '' ? r2(+raw.stoploss) : null,
    target: raw.target != null && raw.target !== '' ? r2(+raw.target) : null,
    tag: raw.tag || null, group: raw.group || null, parentId: raw.parentId || null,
  };
  if (req.type === 'MARKET' || req.type === 'SL-M') req.price = null;
  if (req.type === 'MARKET' || req.type === 'LIMIT') req.trigger = null;
  const err = validate(acct, req, mkt);
  const order = {
    ...req, id: 'O' + acct.nextId++, placedAt: mkt.now,
    status: err ? 'REJECTED' : req.trigger ? 'TRIGGER_PENDING' : 'OPEN',
    amo: !err && !mkt.isOpen, triggered: false, reason: err || null,
  };
  acct.orders.push(order);
  if (acct.orders.length > 800) acct.orders.splice(0, acct.orders.length - 800);
  if (err) { acct.stats.rejections++; return { ok: false, order, error: err }; }
  if (!req.parentId) acct.stats.ordersPlaced++;
  if (mkt.isOpen) tryFill(acct, order, mkt);
  refreshProtection(acct, req.symbol, req.product);
  return { ok: true, order };
}

export function cancelOrder(acct, id) {
  const o = acct.orders.find((x) => x.id === id);
  if (!o || !isOpenOrder(o)) return false;
  o.status = 'CANCELLED';
  o.reason = o.reason || 'Cancelled by you';
  return true;
}

export function modifyOrder(acct, id, changes, mkt) {
  const o = acct.orders.find((x) => x.id === id);
  if (!o || !isOpenOrder(o)) return { ok: false, error: 'Order is no longer open.' };
  const next = { ...o, ...changes };
  next.qty = Math.floor(+next.qty);
  if (next.price != null) next.price = r2(+next.price);
  if (next.trigger != null) next.trigger = r2(+next.trigger);
  const err = validate(acct, { ...next, stoploss: null, target: null }, mkt, o.id);
  if (err) return { ok: false, error: err };
  Object.assign(o, { qty: next.qty, price: next.price, trigger: next.trigger, type: next.type });
  if (mkt.isOpen) tryFill(acct, o, mkt);
  refreshProtection(acct, o.symbol, o.product);
  return { ok: true, order: o };
}

function tryFill(acct, o, mkt) {
  const q = mkt.quote(o.symbol);
  if (!q || !q.ltp) return false;
  const bar = { o: q.ltp, h: q.ltp, l: q.ltp, c: q.ltp, locked: q.locked };
  const px = matchPrice(o, bar, q, mkt.slipTicks);
  if (px == null) return false;
  fill(acct, o, px, mkt);
  return true;
}

// Feed one bar (sim/replay) or one tick (live: o=h=l=c=ltp) for a symbol.
export function onBar(acct, symbol, bar, mkt) {
  if (bar.c) acct.lastPrice[symbol] = bar.c;
  const q = mkt.quote(symbol);
  let filled = 0;
  for (const o of acct.orders) {
    if (o.symbol !== symbol || !isOpenOrder(o)) continue;
    const px = matchPrice(o, bar, q, mkt.slipTicks);
    if (px != null && isOpenOrder(o)) { fill(acct, o, px, mkt); filled++; }
  }
  return filled;
}

function fill(acct, o, px, mkt, force = false) {
  // Re-check funds/holdings at fill time for orders that rested.
  if (!force && o.product === 'CNC' && o.side === 'SELL') {
    const h = acct.holdings[o.symbol];
    if (!h || h.qty < o.qty) {
      if (h && h.qty > 0 && o.tag === 'exit') o.qty = h.qty;
      else { o.status = 'CANCELLED'; o.reason = 'Holding no longer available'; return; }
    }
  }
  const ch = charges(o.side, o.product, o.qty, px);
  const t = mkt.now;
  acct.stats.chargesPaid += ch.total;
  if (o.product === 'CNC') fillCnc(acct, o, px, ch.total, t, mkt);
  else fillMis(acct, o, px, ch.total, t, mkt);
  o.status = 'COMPLETE';
  o.fillPrice = px;
  o.filledAt = t;
  o.charges = ch.total;
  acct.lastPrice[o.symbol] = acct.lastPrice[o.symbol] || px;
  acct.trades.push({ id: 'T' + acct.nextId++, orderId: o.id, symbol: o.symbol, side: o.side, product: o.product, qty: o.qty, price: px, time: t, charges: ch.total, tag: o.tag });
  if (acct.trades.length > 2000) acct.trades.splice(0, acct.trades.length - 2000);

  // Bracket: attach stop-loss and target exits once the entry fills.
  if ((o.stoploss != null || o.target != null) && !o.parentId) {
    const exitSide = o.side === 'BUY' ? 'SELL' : 'BUY';
    const group = 'G' + o.id;
    const base = { symbol: o.symbol, side: exitSide, product: o.product, qty: o.qty, tag: 'exit', group, parentId: o.id, validity: o.product === 'CNC' ? 'GTT' : 'DAY' };
    if (o.stoploss != null) mkChild(acct, { ...base, type: 'SL-M', trigger: o.stoploss }, mkt);
    if (o.target != null) mkChild(acct, { ...base, type: 'LIMIT', price: o.target }, mkt);
  }
  // One-cancels-other between bracket legs.
  if (o.group) {
    for (const x of acct.orders) if (x.group === o.group && x.id !== o.id && isOpenOrder(x)) { x.status = 'CANCELLED'; x.reason = 'Other leg filled'; }
  }
  // Orphan exits: position is flat, so its exits make no sense.
  const flat = o.product === 'CNC' ? !acct.holdings[o.symbol] : !acct.positions[o.symbol];
  if (flat) {
    for (const x of acct.orders) if (x.symbol === o.symbol && x.product === o.product && x.tag === 'exit' && isOpenOrder(x)) { x.status = 'CANCELLED'; x.reason = 'Position closed'; }
  }
  refreshProtection(acct, o.symbol, o.product);
  trackSize(acct, mkt, o.symbol);
}

// Child orders are created without validation side-effects on stats.
function mkChild(acct, req, mkt) {
  const order = { price: null, trigger: null, stoploss: null, target: null, ...req, id: 'O' + acct.nextId++, placedAt: mkt.now, status: req.trigger ? 'TRIGGER_PENDING' : 'OPEN', triggered: false, amo: false, reason: null };
  acct.orders.push(order);
  return order;
}

function fillCnc(acct, o, px, ch, t, mkt) {
  const h = acct.holdings[o.symbol];
  if (o.side === 'BUY') {
    acct.cash -= o.qty * px + ch;
    if (h) {
      if (priceOf(acct, mkt, o.symbol) < h.avg) acct.stats.averagedDown++;
      h.avg = (h.qty * h.avg + o.qty * px) / (h.qty + o.qty);
      h.qty += o.qty;
      h.entryCharges += ch;
    } else {
      acct.holdings[o.symbol] = { qty: o.qty, avg: px, openedAt: t, entryCharges: ch, protected: false };
      acct.stats.entries++;
    }
  } else {
    acct.cash += o.qty * px - ch;
    const share = o.qty / h.qty;
    const entryCh = h.entryCharges * share;
    closeLot(acct, { symbol: o.symbol, product: 'CNC', dir: 'LONG', qty: o.qty, entry: h.avg, exit: px, openedAt: h.openedAt, closedAt: t, charges: entryCh + ch, protected: h.protected, how: o.tag || o.type });
    h.qty -= o.qty;
    h.entryCharges -= entryCh;
    if (h.qty <= 0) delete acct.holdings[o.symbol];
  }
}

function fillMis(acct, o, px, ch, t, mkt) {
  const d = o.side === 'BUY' ? 1 : -1;
  let p = acct.positions[o.symbol];
  acct.cash -= ch;
  if (!p || p.qty === 0 || sign(p.qty) === d) {
    if (p && p.qty) {
      const ltp = priceOf(acct, mkt, o.symbol);
      if ((ltp - p.avg) * sign(p.qty) < 0) acct.stats.averagedDown++;
      p.avg = (Math.abs(p.qty) * p.avg + o.qty * px) / (Math.abs(p.qty) + o.qty);
      p.qty += d * o.qty;
      p.entryCharges += ch;
    } else {
      acct.positions[o.symbol] = { qty: d * o.qty, avg: px, openedAt: t, entryCharges: ch, protected: false, realized: (p && p.realized) || 0 };
      acct.stats.entries++;
    }
    return;
  }
  const closing = Math.min(o.qty, Math.abs(p.qty));
  const gross = (px - p.avg) * closing * sign(p.qty);
  acct.cash += gross;
  const share = closing / Math.abs(p.qty);
  const entryCh = p.entryCharges * share;
  const exitCh = (ch * closing) / o.qty;
  closeLot(acct, { symbol: o.symbol, product: 'MIS', dir: p.qty > 0 ? 'LONG' : 'SHORT', qty: closing, entry: p.avg, exit: px, openedAt: p.openedAt, closedAt: t, charges: entryCh + exitCh, protected: p.protected, how: o.tag || o.type });
  p.realized = (p.realized || 0) + gross;
  p.entryCharges -= entryCh;
  p.qty += d * closing;
  const rest = o.qty - closing;
  if (rest > 0) {
    acct.positions[o.symbol] = { qty: d * rest, avg: px, openedAt: t, entryCharges: ch - exitCh, protected: false, realized: p.realized };
    acct.stats.entries++;
  } else if (p.qty === 0) {
    delete acct.positions[o.symbol];
  }
}

function closeLot(acct, lot) {
  const gross = (lot.exit - lot.entry) * lot.qty * (lot.dir === 'LONG' ? 1 : -1);
  const row = { id: 'R' + acct.nextId++, mode: acct.mode, ...lot, entry: r2(lot.entry), gross: r2(gross), charges: r2(lot.charges), net: r2(gross - lot.charges) };
  acct.closed.push(row);
  if (!lot.protected) acct.stats.unprotectedEntries++;
}

function refreshProtection(acct, symbol, product) {
  const lot = product === 'CNC' ? acct.holdings[symbol] : acct.positions[symbol];
  if (!lot) return;
  const exitSide = product === 'CNC' || lot.qty > 0 ? 'SELL' : 'BUY';
  const has = acct.orders.some((o) => isOpenOrder(o) && o.symbol === symbol && o.product === product && o.side === exitSide && (o.type === 'SL' || o.type === 'SL-M'));
  if (has) lot.protected = true;
}

function trackSize(acct, mkt, symbol) {
  const eq = equity(acct, mkt);
  if (eq <= 0) return;
  const px = priceOf(acct, mkt, symbol);
  const h = acct.holdings[symbol];
  const p = acct.positions[symbol];
  const exposure = ((h ? h.qty : 0) + (p ? Math.abs(p.qty) : 0)) * px;
  acct.stats.maxPositionPct = Math.max(acct.stats.maxPositionPct, (exposure / eq) * 100);
}

// ---------- clock events ----------
// Call on every clock advance. Handles 15:20 MIS square-off and the day roll.
export function onClock(acct, mkt) {
  const events = [];
  const day = istDateKey(mkt.now);
  if (acct.tradingDate && acct.tradingDate !== day) events.push(...endOfDay(acct, mkt));
  acct.tradingDate = day;
  const mod = istParts(mkt.now).minuteOfDay;
  if (mkt.isOpen && mod >= SQUAREOFF_MIN && Object.keys(acct.positions).length) events.push(...squareOffMis(acct, mkt, 'Auto square-off at 15:20'));
  markEquity(acct, mkt);
  return events;
}

export function squareOffMis(acct, mkt, reason = 'Squared off') {
  const events = [];
  for (const o of acct.orders) if (isOpenOrder(o) && o.product === 'MIS') { o.status = 'CANCELLED'; o.reason = reason; }
  for (const [sym, p] of Object.entries(acct.positions)) {
    if (!p.qty) { delete acct.positions[sym]; continue; }
    const px = roundTick(priceOf(acct, mkt, sym) || p.avg, (mkt.quote(sym) || {}).tick || 0.05);
    const o = { id: 'O' + acct.nextId++, symbol: sym, side: p.qty > 0 ? 'SELL' : 'BUY', product: 'MIS', type: 'MARKET', qty: Math.abs(p.qty), price: null, trigger: null, validity: 'DAY', tag: 'squareoff', placedAt: mkt.now, status: 'OPEN', reason };
    acct.orders.push(o);
    fill(acct, o, px, mkt, true);
    acct.stats.autoSquareOffs += reason.startsWith('Auto') ? 1 : 0;
    events.push({ kind: 'squareoff', symbol: sym, qty: o.qty, price: px });
  }
  return events;
}

export function endOfDay(acct, mkt) {
  const events = squareOffMis(acct, mkt, 'Auto square-off at close');
  let expired = 0;
  for (const o of acct.orders) {
    if (isOpenOrder(o) && o.validity !== 'GTT') { o.status = 'CANCELLED'; o.reason = 'Day order expired at close'; expired++; }
  }
  if (expired) events.push({ kind: 'expired', count: expired });
  return events;
}

export function markEquity(acct, mkt) {
  const eq = equity(acct, mkt);
  const s = acct.stats;
  s.peakEquity = Math.max(s.peakEquity, eq);
  if (s.peakEquity > 0) s.maxDrawdown = Math.max(s.maxDrawdown, ((s.peakEquity - eq) / s.peakEquity) * 100);
  const last = acct.curve[acct.curve.length - 1];
  if (!last || mkt.now - last.t >= (acct.mode === 'live' ? 900 : 300)) {
    acct.curve.push({ t: mkt.now, eq: r2(eq) });
    if (acct.curve.length > 3000) acct.curve.splice(0, acct.curve.length - 3000);
  } else last.eq = r2(eq);
  return eq;
}

// ---------- ticket preview ----------
export function estimate(acct, req, mkt) {
  const q = mkt.quote(req.symbol);
  const ltp = q ? q.ltp : 0;
  const px = req.type === 'MARKET' ? ltp : req.type === 'SL-M' ? +req.trigger || ltp : +req.price || ltp;
  const qty = Math.max(0, Math.floor(+req.qty || 0));
  const margin = req.product === 'MIS' ? marginFor('MIS', qty, px) : qty * px;
  const ch = charges(req.side, req.product, qty, px);
  const avail = available(acct, mkt);
  const eq = equity(acct, mkt);
  const d = req.side === 'BUY' ? 1 : -1;
  const sl = req.stoploss ? +req.stoploss : null;
  const tg = req.target ? +req.target : null;
  const risk = sl ? Math.max(0, (px - sl) * d * qty) : null;
  const reward = tg ? Math.max(0, (tg - px) * d * qty) : null;
  const rtCh = qty ? charges(req.side === 'BUY' ? 'SELL' : 'BUY', req.product, qty, px).total + ch.total : 0;
  return {
    price: px, qty, margin, charges: ch, roundTripCharges: rtCh, available: avail, equity: eq,
    exposurePct: eq > 0 ? ((qty * px) / eq) * 100 : 0,
    risk, riskPct: risk != null && eq > 0 ? (risk / eq) * 100 : null,
    reward, rr: risk && reward ? reward / risk : null,
    breakevenMove: qty ? rtCh / qty : 0,
  };
}

// Largest quantity that risks `riskPct` of equity between entry and stop.
export function sizeForRisk(acct, mkt, entry, stop, riskPct, product) {
  const eq = equity(acct, mkt);
  const per = Math.abs(entry - stop);
  if (!(per > 0) || !(entry > 0)) return 0;
  let qty = Math.floor((eq * riskPct) / 100 / per);
  const cap = Math.floor(available(acct, mkt) / (product === 'MIS' ? entry / MIS_LEVERAGE : entry * 1.002));
  return Math.max(0, Math.min(qty, cap));
}
