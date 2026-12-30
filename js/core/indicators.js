// Indicators over bars [{time, open, high, low, close, volume}]. Output: [{time, value}].

export function sma(bars, n) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= n) sum -= bars[i - n].close;
    if (i >= n - 1) out.push({ time: bars[i].time, value: sum / n });
  }
  return out;
}

export function ema(bars, n) {
  const out = [];
  const k = 2 / (n + 1);
  let prev = null;
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].close;
    prev = prev == null ? c : c * k + prev * (1 - k);
    if (i >= n - 1) out.push({ time: bars[i].time, value: prev });
  }
  return out;
}

// VWAP that resets each IST trading day (bar.time is already IST-shifted seconds).
export function vwap(bars) {
  const out = [];
  let day = null, pv = 0, vol = 0;
  for (const b of bars) {
    const d = Math.floor(b.time / 86400);
    if (d !== day) { day = d; pv = 0; vol = 0; }
    const tp = (b.high + b.low + b.close) / 3;
    const v = b.volume || 1;
    pv += tp * v; vol += v;
    out.push({ time: b.time, value: pv / vol });
  }
  return out;
}

export function bollinger(bars, n = 20, k = 2) {
  const mid = [], up = [], lo = [];
  for (let i = n - 1; i < bars.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += bars[j].close;
    const m = s / n;
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (bars[j].close - m) ** 2;
    const sd = Math.sqrt(v / n);
    const t = bars[i].time;
    mid.push({ time: t, value: m }); up.push({ time: t, value: m + k * sd }); lo.push({ time: t, value: m - k * sd });
  }
  return { mid, up, lo };
}

export function rsi(bars, n = 14) {
  const out = [];
  let gain = 0, loss = 0;
  for (let i = 1; i < bars.length; i++) {
    const ch = bars[i].close - bars[i - 1].close;
    const g = Math.max(0, ch), l = Math.max(0, -ch);
    if (i <= n) {
      gain += g / n; loss += l / n;
      if (i === n) out.push({ time: bars[i].time, value: loss === 0 ? 100 : 100 - 100 / (1 + gain / loss) });
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out.push({ time: bars[i].time, value: loss === 0 ? 100 : 100 - 100 / (1 + gain / loss) });
    }
  }
  return out;
}

// Aggregate 1-minute bars into n-minute bars (bucketed by IST-shifted time).
export function aggregate(bars, minutes) {
  if (minutes <= 1) return bars;
  const out = [];
  const span = minutes * 60;
  let cur = null;
  for (const b of bars) {
    const bucket = Math.floor(b.time / span) * span;
    if (!cur || cur.time !== bucket) {
      cur = { time: bucket, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0 };
      out.push(cur);
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume || 0;
    }
  }
  return out;
}
