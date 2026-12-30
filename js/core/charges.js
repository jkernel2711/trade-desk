// Indian equity charges, modelled on a typical discount broker (NSE, 2025–26 rates).
// These are a realistic teaching estimate, not a contract note.

export const RATES = {
  CNC: { brokeragePct: 0, brokerageCap: 0, sttBuy: 0.001, sttSell: 0.001, stampBuy: 0.00015 },
  MIS: { brokeragePct: 0.0003, brokerageCap: 20, sttBuy: 0, sttSell: 0.00025, stampBuy: 0.00003 },
  exchange: 0.0000297, // NSE transaction charge
  sebi: 0.000001, // ₹10 per crore
  gst: 0.18, // on brokerage + exchange + SEBI
  dp: 15.93, // per scrip, per day, on delivery sells (incl. GST)
};

export const MIS_LEVERAGE = 5; // 20% margin

export function charges(side, product, qty, price, opts = {}) {
  const r = RATES[product] || RATES.CNC;
  const turnover = qty * price;
  const brokerage = Math.min(r.brokerageCap || Infinity, turnover * r.brokeragePct) || 0;
  const stt = turnover * (side === 'BUY' ? r.sttBuy : r.sttSell);
  const exchange = turnover * RATES.exchange;
  const sebi = turnover * RATES.sebi;
  const stamp = side === 'BUY' ? turnover * r.stampBuy : 0;
  const gst = RATES.gst * (brokerage + exchange + sebi);
  const dp = product === 'CNC' && side === 'SELL' && !opts.skipDp ? RATES.dp : 0;
  const total = brokerage + stt + exchange + sebi + stamp + gst + dp;
  const rd = (n) => Math.round(n * 100) / 100;
  return {
    turnover: rd(turnover), brokerage: rd(brokerage), stt: rd(stt), exchange: rd(exchange),
    sebi: rd(sebi), stamp: rd(stamp), gst: rd(gst), dp: rd(dp), total: rd(total),
  };
}

// Round-trip estimate used by the ticket and the Learn calculator.
export function roundTrip(product, qty, buy, sell) {
  const b = charges('BUY', product, qty, buy);
  const s = charges('SELL', product, qty, sell);
  const gross = (sell - buy) * qty;
  const total = b.total + s.total;
  // Price the stock must move (per share) just to pay the charges.
  const breakeven = qty > 0 ? total / qty : 0;
  return { buy: b, sell: s, gross, total, net: gross - total, breakeven };
}

export function marginFor(product, qty, price) {
  return product === 'MIS' ? (qty * price) / MIS_LEVERAGE : qty * price;
}
