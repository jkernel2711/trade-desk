// Persistent state in localStorage. Everything stays in this browser.
import { newAccount } from './core/broker.js';

const KEY = 'trade.v2';

export const NIFTY = [
  ['RELIANCE', 'Reliance Industries', 'Energy'], ['HDFCBANK', 'HDFC Bank', 'Banks'], ['ICICIBANK', 'ICICI Bank', 'Banks'],
  ['TCS', 'Tata Consultancy Services', 'IT'], ['INFY', 'Infosys', 'IT'], ['BHARTIARTL', 'Bharti Airtel', 'Telecom'],
  ['SBIN', 'State Bank of India', 'Banks'], ['ITC', 'ITC', 'FMCG'], ['LT', 'Larsen & Toubro', 'Infra'],
  ['HINDUNILVR', 'Hindustan Unilever', 'FMCG'], ['KOTAKBANK', 'Kotak Mahindra Bank', 'Banks'], ['AXISBANK', 'Axis Bank', 'Banks'],
  ['BAJFINANCE', 'Bajaj Finance', 'NBFC'], ['MARUTI', 'Maruti Suzuki', 'Auto'], ['SUNPHARMA', 'Sun Pharma', 'Pharma'],
  ['HCLTECH', 'HCL Technologies', 'IT'], ['M&M', 'Mahindra & Mahindra', 'Auto'], ['TITAN', 'Titan Company', 'Consumer'],
  ['ULTRACEMCO', 'UltraTech Cement', 'Cement'], ['NTPC', 'NTPC', 'Power'], ['ASIANPAINT', 'Asian Paints', 'Consumer'],
  ['POWERGRID', 'Power Grid Corp', 'Power'], ['TATASTEEL', 'Tata Steel', 'Metals'], ['WIPRO', 'Wipro', 'IT'],
  ['NESTLEIND', 'Nestle India', 'FMCG'], ['ONGC', 'ONGC', 'Energy'], ['ADANIENT', 'Adani Enterprises', 'Conglomerate'],
  ['ADANIPORTS', 'Adani Ports', 'Infra'], ['JSWSTEEL', 'JSW Steel', 'Metals'], ['COALINDIA', 'Coal India', 'Energy'],
  ['BAJAJFINSV', 'Bajaj Finserv', 'NBFC'], ['TECHM', 'Tech Mahindra', 'IT'], ['GRASIM', 'Grasim Industries', 'Cement'],
  ['HINDALCO', 'Hindalco', 'Metals'], ['DRREDDY', "Dr. Reddy's Labs", 'Pharma'], ['CIPLA', 'Cipla', 'Pharma'],
  ['TATACONSUM', 'Tata Consumer', 'FMCG'], ['EICHERMOT', 'Eicher Motors', 'Auto'], ['BRITANNIA', 'Britannia', 'FMCG'],
  ['APOLLOHOSP', 'Apollo Hospitals', 'Healthcare'], ['HEROMOTOCO', 'Hero MotoCorp', 'Auto'], ['SBILIFE', 'SBI Life', 'Insurance'],
  ['HDFCLIFE', 'HDFC Life', 'Insurance'], ['BAJAJ-AUTO', 'Bajaj Auto', 'Auto'], ['INDUSINDBK', 'IndusInd Bank', 'Banks'],
  ['SHRIRAMFIN', 'Shriram Finance', 'NBFC'], ['TRENT', 'Trent', 'Retail'], ['BEL', 'Bharat Electronics', 'Defence'],
  ['TMPV', 'Tata Motors Passenger Vehicles', 'Auto'], ['ETERNAL', 'Eternal (Zomato)', 'Consumer'],
  ['NIFTYBEES', 'Nippon Nifty 50 ETF', 'ETF'], ['BANKBEES', 'Nippon Bank ETF', 'ETF'], ['GOLDBEES', 'Nippon Gold ETF', 'ETF'],
].map(([symbol, name, sector]) => ({ symbol, name, sector }));

export const INDICES = [
  { symbol: '^NSEI', name: 'NIFTY 50', short: 'NIFTY' },
  { symbol: '^NSEBANK', name: 'NIFTY BANK', short: 'BANKNIFTY' },
  { symbol: '^BSESN', name: 'SENSEX', short: 'SENSEX' },
  { symbol: '^INDIAVIX', name: 'INDIA VIX', short: 'VIX' },
];

const DEFAULT_LISTS = [
  { name: 'Favourites', symbols: ['RELIANCE', 'HDFCBANK', 'TCS', 'INFY', 'ICICIBANK', 'SBIN', 'ITC', 'BHARTIARTL', 'LT', 'TATASTEEL', 'TMPV', 'NIFTYBEES'] },
  { name: 'Banks', symbols: ['HDFCBANK', 'ICICIBANK', 'SBIN', 'KOTAKBANK', 'AXISBANK', 'INDUSINDBK', 'BANKBEES'] },
  { name: 'Nifty 50', symbols: NIFTY.filter((n) => n.sector !== 'ETF').map((n) => n.symbol) },
];

function defaults() {
  return {
    v: 2,
    live: newAccount(1000000, 'live'),
    watchlists: structuredClone(DEFAULT_LISTS),
    activeList: 0,
    names: {}, // symbol -> {name, sector} learnt from search
    journal: [], // closed rows from replays and lessons
    notes: {}, // journal row id -> note
    lessons: {}, // id -> { attempts, best, passed, last }
    replays: [], // summaries
    settings: { theme: 'auto', pauseOnNews: true, confirmOrders: true, tf: '5m', tfSession: '1m', indicators: { vol: true, ema9: false, ema21: true, sma50: false, vwap: true, bb: false, rsi: false }, riskPct: 1, onboarded: false, sound: false },
    lastSymbol: 'RELIANCE',
  };
}

let state = null;
let saveTimer = null;
const listeners = new Set();

export function load() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
  const d = defaults();
  if (!raw || raw.v !== 2) { state = d; return state; }
  state = { ...d, ...raw, settings: { ...d.settings, ...(raw.settings || {}), indicators: { ...d.settings.indicators, ...((raw.settings || {}).indicators || {}) } } };
  if (!state.live || state.live.v !== 2) state.live = d.live;
  if (!state.watchlists || !state.watchlists.length) state.watchlists = d.watchlists;
  return state;
}

export const get = () => state || load();

export function save(now = false) {
  clearTimeout(saveTimer);
  const write = () => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { console.warn('save failed', e); }
    listeners.forEach((fn) => fn(state));
  };
  if (now) write(); else saveTimer = setTimeout(write, 400);
}
export const onSave = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function nameOf(sym) {
  const s = get();
  const n = NIFTY.find((x) => x.symbol === sym) || INDICES.find((x) => x.symbol === sym);
  return (s.names[sym] && s.names[sym].name) || (n && n.name) || sym;
}
export function sectorOf(sym) {
  const s = get();
  const n = NIFTY.find((x) => x.symbol === sym);
  return (s.names[sym] && s.names[sym].sector) || (n && n.sector) || '';
}

export function resetLive(cash) {
  state.live = newAccount(cash, 'live');
  save(true);
}

export function allJournal() {
  const s = get();
  const live = s.live.closed.map((r) => ({ ...r, id: 'live-' + r.id, mode: 'live' }));
  return [...live, ...s.journal].map((r) => ({ ...r, note: s.notes[r.id] || '' })).sort((a, b) => b.closedAt - a.closedAt);
}

export function exportBackup() {
  return JSON.stringify({ app: 'trade', exportedAt: new Date().toISOString(), state: get() }, null, 1);
}
export function importBackup(text) {
  const obj = JSON.parse(text);
  const st = obj && obj.state;
  if (!st || st.v !== 2 || !st.live) throw new Error('This file is not a Trade backup.');
  localStorage.setItem(KEY, JSON.stringify(st));
  load();
}
