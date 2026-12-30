// Pure helpers. No DOM here, so the core can run under node for tests.

export const IST_OFFSET = 19800; // seconds, +05:30

export const r2 = (n) => Math.round((+n || 0) * 100) / 100;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const roundTick = (px, tick = 0.05) => r2(Math.round(px / tick) * tick);
export const isOnTick = (px, tick = 0.05) => Math.abs(px / tick - Math.round(px / tick)) < 1e-6;

const inr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

export function fmt(n, dp = 2) {
  if (n == null || !isFinite(n)) return '—';
  return dp === 0 ? inr0.format(n) : inr2.format(n);
}
export function money(n, dp = 2) {
  if (n == null || !isFinite(n)) return '—';
  return (n < 0 ? '-₹' : '₹') + fmt(Math.abs(n), dp);
}
export function signed(n, dp = 2) {
  if (n == null || !isFinite(n)) return '—';
  return (n > 0 ? '+' : n < 0 ? '-' : '') + fmt(Math.abs(n), dp);
}
export function pct(n, dp = 2) {
  if (n == null || !isFinite(n)) return '—';
  return (n > 0 ? '+' : '') + n.toFixed(dp) + '%';
}
export function compact(n) {
  if (n == null || !isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e7) return (n / 1e7).toFixed(2) + ' Cr';
  if (a >= 1e5) return (n / 1e5).toFixed(2) + ' L';
  if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(Math.round(n));
}
export const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');

// Seeded randomness so a lesson replays identically.
export function mulberry32(a) {
  let s = a >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function gaussian(rng) {
  const u = Math.max(rng(), 1e-9);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
export function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ---- IST time ----
// All epoch values are UTC seconds. "IST parts" are computed by shifting.
export function istParts(sec) {
  const d = new Date((sec + IST_OFFSET) * 1000);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(),
    h: d.getUTCHours(), m: d.getUTCMinutes(), s: d.getUTCSeconds(),
    minuteOfDay: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}
export function istDateKey(sec) {
  const p = istParts(sec);
  return p.y + '-' + String(p.mo + 1).padStart(2, '0') + '-' + String(p.d).padStart(2, '0');
}
export function istTime(sec, withSec = false) {
  const p = istParts(sec);
  const hm = String(p.h).padStart(2, '0') + ':' + String(p.m).padStart(2, '0');
  return withSec ? hm + ':' + String(p.s).padStart(2, '0') : hm;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function istDateLabel(sec) {
  const p = istParts(sec);
  return DAYS[p.wd] + ' ' + p.d + ' ' + MONTHS[p.mo];
}
// UTC seconds for a given IST calendar date + minute-of-day.
export function istToEpoch(y, mo, d, minuteOfDay) {
  return Date.UTC(y, mo, d, 0, 0, 0) / 1000 - IST_OFFSET + minuteOfDay * 60;
}

export const OPEN_MIN = 9 * 60 + 15; // 09:15
export const SQUAREOFF_MIN = 15 * 60 + 20; // 15:20 MIS auto square-off
export const CLOSE_MIN = 15 * 60 + 30; // 15:30

export function nseSessionState(sec) {
  const p = istParts(sec);
  if (p.wd === 0 || p.wd === 6) return 'weekend';
  if (p.minuteOfDay < 9 * 60) return 'closed';
  if (p.minuteOfDay < OPEN_MIN) return 'preopen';
  if (p.minuteOfDay < CLOSE_MIN) return 'open';
  return 'closed';
}

export function uid(prefix = '') {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function downloadText(name, text, type = 'text/plain') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
