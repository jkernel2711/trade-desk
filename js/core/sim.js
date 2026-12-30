// Scripted lesson markets on a fictional exchange (NEX). Companies are invented.
// Each lesson is a story: a plan per day (open/close drift + shocks) and news prints.
// Same lesson + same seed => identical prices, so a replay is a fair second attempt.

import { mulberry32, gaussian, hashStr, roundTick, istToEpoch, OPEN_MIN } from './util.js';

export const MINUTES = 375; // 09:15 .. 15:29

export const UNIVERSE = [
  { symbol: 'YAMI', name: 'Yami Bank', sector: 'Banks', price: 642.35, tick: 0.05, circuit: 10, beta: 0.95, vol: 0.013, what: 'A large private bank. The tape treats it as the price of Indian credit.', earns: 'The gap between what it pays depositors and what it charges borrowers, plus fees.', risk: 'A bad credit year. Quality banks still fall.' },
  { symbol: 'KAVERI', name: 'Kaveri Bank', sector: 'Banks', price: 1188.1, tick: 0.05, circuit: 10, beta: 1.05, vol: 0.014, what: 'The other big private bank. Similar business, a different crowd of holders.', earns: 'Loans, cards and a treasury book.', risk: 'Same cycle as Yami, with a sharper swing.' },
  { symbol: 'SALMAN', name: 'Salman Systems', sector: 'IT', price: 3214.0, tick: 0.05, circuit: 10, beta: 0.82, vol: 0.012, what: 'Exports software services. Clients pay in dollars; most costs are salaries here.', earns: 'Multi-year contracts billed by the team.', risk: 'A slow US quarter or a guidance cut. The gap happens at the open.' },
  { symbol: 'LOOM', name: 'Loom Software', sector: 'IT', price: 864.7, tick: 0.05, circuit: 10, beta: 0.92, vol: 0.015, what: 'Smaller IT services firm. Same weather as Salman, more mood.', earns: 'Project work and a few large accounts.', risk: 'One client leaving is visible in the price.' },
  { symbol: 'MEETHA', name: 'Meetha Foods', sector: 'FMCG', price: 548.25, tick: 0.05, circuit: 5, beta: 0.42, vol: 0.008, what: 'Packaged food. People buy it in a slow month and a good one.', earns: 'Repeat household spend, and pricing power when input costs fall.', risk: 'A dull stock. The 5% circuit is the excitement.' },
  { symbol: 'GHAR', name: 'Ghar Consumer', sector: 'FMCG', price: 2460.0, tick: 0.1, circuit: 5, beta: 0.48, vol: 0.008, what: 'Home and personal care. A defensive name people hide in.', earns: 'Branded staples at a steady margin.', risk: 'You can overpay for safety and then sit for two years.' },
  { symbol: 'RATH', name: 'Rath Motors', sector: 'Auto', price: 8740.0, tick: 0.5, circuit: 10, beta: 1.02, vol: 0.015, what: 'Cars. Volumes follow EMIs and hiring.', earns: 'Vehicle sales and a service network.', risk: 'A rate surprise shows up here within a week.' },
  { symbol: 'CHAYA', name: 'Chaya Paints', sector: 'Consumer', price: 2688.0, tick: 0.1, circuit: 10, beta: 0.78, vol: 0.013, what: 'Paint and a housing-cycle story. Expensive when everyone is calm.', earns: 'Decorative paint sold through dealers.', risk: 'The multiple. A fine business can still de-rate.' },
  { symbol: 'KANAK', name: 'Kanak Finance', sector: 'NBFC', price: 5925.0, tick: 0.5, circuit: 10, beta: 1.45, vol: 0.02, what: 'A lender without a cheap deposit base. It borrows to lend.', earns: 'The spread after its own funding cost.', risk: 'When money gets tight, this one is sold first.' },
  { symbol: 'DHARA', name: 'Dhara Energy', sector: 'Energy', price: 1044.6, tick: 0.05, circuit: 10, beta: 1.04, vol: 0.014, what: 'Refining plus a retail arm. A wide company, not a pure oil bet.', earns: 'Fuel margins, and newer consumer businesses the market argues about.', risk: 'Crude, policy, and a price that already knows the story.' },
  { symbol: 'PATRA', name: 'Patra Projects', sector: 'Infra', price: 2875.0, tick: 0.1, circuit: 10, beta: 1.12, vol: 0.016, what: 'Builds roads, plants and public works.', earns: 'Order-book execution. Cash arrives late.', risk: 'A bull market loves the order book. A tight one remembers the debt.' },
  { symbol: 'NEEL', name: 'Neel Labs', sector: 'Pharma', price: 912.4, tick: 0.05, circuit: 10, beta: 0.7, vol: 0.014, what: 'Generic drugs, home and export.', earns: 'A portfolio of molecules, not one product.', risk: 'A plant notice or a price cut in one large market.' },
  { symbol: 'GARUDA', name: 'Garuda Aero', sector: 'Defence', price: 4388.0, tick: 0.5, circuit: 10, beta: 1.18, vol: 0.02, what: 'Defence manufacturing. Orders are lumpy and public.', earns: 'Long contracts with the government.', risk: 'The stock runs ahead of the deliveries. Headlines are not revenue.' },
  { symbol: 'TARA', name: 'Tara Steel', sector: 'Metals', price: 688.15, tick: 0.05, circuit: 10, beta: 1.38, vol: 0.022, what: 'Steel. A price-taker when the world slows.', earns: 'Spreads between ore, coal and the steel it ships.', risk: 'It hits circuits. Size it like a trade unless you truly want the cycle.' },
  { symbol: 'JAL', name: 'Jal Telecom', sector: 'Telecom', price: 1516.0, tick: 0.05, circuit: 10, beta: 0.8, vol: 0.012, what: 'Mobile networks. The story is tariffs and data use.', earns: 'Monthly bills, plus enterprise links.', risk: 'A price war, or a spectrum bill the dividend cannot cover.' },
  { symbol: 'ANUSHKA', name: 'Anushka Industries', sector: 'Conglomerate', price: 1964.0, tick: 0.1, circuit: 10, beta: 1.62, vol: 0.024, what: 'A high-beta group. Many businesses, one nervous shareholder list.', earns: 'Infrastructure, energy and newer bets.', risk: 'When the index sneezes, Anushka is already on the floor.' },
];
export const INDEX = { symbol: 'NEX50', name: 'NEX 50', sector: 'Index', price: 22140.0, tick: 0.05, circuit: 100, beta: 1, vol: 0.006, index: true };

// Helpers for goals. `r` is the lesson report built in lessonReport().
const traded = (r, sym) => r.closed.some((c) => c.symbol === sym) || r.fills.some((f) => f.symbol === sym);

export const SCENARIOS = [
  {
    id: 'first', title: 'First session', level: 'Beginner', days: 1,
    feel: 'A quiet up day. Nothing is hunting you.',
    coach: 'Select YAMI. Press B. Choose CNC, Limit, a price a little below the last trade, quantity 1. Then press Play. When it fills it moves to Holdings. Sell it back with S.',
    lesson: 'A limit order waits for your price. A market order pays the spread now. CNC means you paid in full and you still own it after the close. The point of this session is one complete round trip, not a profit.',
    playbook: ['Use a limit so you see an order rest in the book.', 'Sell it back from Holdings to see cash return, minus charges.', 'MIS is for later. It is squared off for you at 15:20.'],
    plan: [{ shape: 'trend', index: { open: 0.001, close: 0.004 } }],
    news: [{ day: 0, minute: 0, text: 'A dull open. Spreads are one tick. A good day to learn the buttons.', why: 'Nothing is hunting you. A limit order can sit in the book and fill when the price trades there.' }],
    goals: [
      { text: 'Get a LIMIT order filled', test: (r) => r.fills.some((f) => f.type === 'LIMIT') },
      { text: 'Complete one round trip (buy and sell)', test: (r) => r.closed.length >= 1 },
      { text: 'Notice the charges: they are in your P&L', test: (r) => r.charges > 0 },
    ],
  },
  {
    id: 'trap', title: 'Gap and trap', level: 'Beginner', days: 1,
    feel: 'The open looks like a gift. It is the high.',
    coach: 'Anushka and Kanak will gap up and give it back. Write down the price you would still want at 3 pm before you buy the open.',
    lesson: 'A gap is not a trend. Buying the first print because it is green is how a one-day trap becomes a loss. The names that gap the most often give back the most.',
    playbook: ['If you buy, buy a pullback with a size you can hold, not the spike.', 'A market buy at 9:16 pays the excitement tax.', 'Meetha looks boring. Boring was the better long.', 'Shorting the failed high (MIS sell) was the trade, with a stop above the open.'],
    plan: [{ shape: 'trap', index: { open: 0.028, close: -0.006 }, stocks: { ANUSHKA: { open: 0.055, close: -0.012 }, KANAK: { open: 0.04, close: -0.009 }, MEETHA: { open: 0.004, close: 0.003 }, GHAR: { open: 0.003, close: 0.002 } } }],
    news: [
      { day: 0, minute: 0, text: 'NEX 50 opens well bid. Anushka is the loudest name on the board. Nobody is asking why.', why: 'The open is the headline. The name that gaps the most is the one that usually gives it back.' },
      { day: 0, minute: 160, text: 'The opening drive has stalled. New highs are failing in the high-beta names.', why: 'A green first hour is not a trend. Anushka is off the open though no company announced anything.' },
      { day: 0, minute: 360, text: 'Anushka is back through the open. The gift was the exit, not the entry.', why: 'Buying the first print because it was green is how this loss starts. Meetha, the boring one, held up.' },
    ],
    goals: [
      { text: 'Do not buy Anushka or Kanak in the first 15 minutes', test: (r) => !r.fills.some((f) => f.side === 'BUY' && f.tag !== 'exit' && f.tag !== 'squareoff' && ['ANUSHKA', 'KANAK'].includes(f.symbol) && f.minute < 15) },
      { text: 'Finish the day without losing more than 0.5%', test: (r) => r.netPct > -0.5 },
      { text: 'Make at least one trade', test: (r) => r.fills.length > 0 },
    ],
  },
  {
    id: 'results', title: 'Results morning', level: 'Intermediate', days: 2,
    feel: 'Day one is calm. Day two breaks one price.',
    coach: 'Salman reports on day two around 10:55. A DAY stop dies at the close. Use GTT validity (CNC) if you want a stop to live overnight, and prefer SL-M if you must get out even on a gap.',
    lesson: 'A stop-loss limit (SL) can trigger and still not sell, because the next trade is already past your limit. SL-M gets you out, at the worse price. That difference is the whole lesson.',
    playbook: ['Day one: a small CNC position and a stop you understand.', 'If the stop is a limit and the price gaps through it, the order sits unfilled.', 'Meetha’s good print is the other side of the same morning.'],
    plan: [
      { shape: 'trend', index: { open: 0.001, close: 0.003 } },
      { shape: 'trend', index: { open: 0.0, close: -0.008 }, shock: { at: 100, stocks: { SALMAN: -0.08, LOOM: -0.035, MEETHA: 0.035, GHAR: 0.012 } } },
    ],
    news: [
      { day: 0, minute: 20, text: 'Salman reports tomorrow morning. The street expects a steady quarter. The stock is not pricing a miss.', why: 'The price is calm because the bad number is not in it yet. Decide the stop now, not after the gap.' },
      { day: 1, minute: 90, text: 'Ten minutes to the Salman print. GTT stops are live. Day stops from yesterday are already dead.', why: 'A stop without GTT validity died at yesterday’s close. It cannot save you from this.' },
      { day: 1, minute: 100, text: 'Salman drops hard on a guidance cut. Meetha is green on its own numbers. The index hides both.', why: 'Salman gaps through a limit. An SL can trigger and still not sell. An SL-M sells at the worse price. Meetha rose on its own print.' },
    ],
    goals: [
      { text: 'Lose less than 1% of capital', test: (r) => r.netPct > -1 },
      { text: 'Use an SL-M stop at least once', test: (r) => r.orders.some((o) => o.type === 'SL-M') },
      { text: 'Do not hold Salman unprotected through the print', test: (r) => !r.heldUnprotected.SALMAN },
    ],
    checks: [{ day: 1, minute: 99, symbol: 'SALMAN' }],
  },
  {
    id: 'policy', title: 'Policy Thursday', level: 'Intermediate', days: 2,
    feel: 'One headline, two opposite tapes.',
    coach: 'The rate decision lands just after 9:45 on day two. Watch Yami against Kanak. They will not move together.',
    lesson: '“The market” is a lazy word. A higher rate can help a bank with cheap deposits and hurt a lender that has to borrow. One index number will lie to you.',
    playbook: ['Do not hedge Kanak by buying whatever is “also financial”.', 'Chaya and Rath are rate-sensitive. They do not get a vote in the bank trade.', 'Decide the sector before the clock hits the print.'],
    plan: [
      { shape: 'trend', index: { open: 0.0, close: 0.002 } },
      { shape: 'trend', index: { open: -0.002, close: -0.01 }, shock: { at: 30, stocks: { YAMI: 0.014, KAVERI: 0.008, KANAK: -0.05, CHAYA: -0.032, RATH: -0.022, ANUSHKA: -0.03 } } },
    ],
    news: [
      { day: 0, minute: 40, text: 'Policy is tomorrow. The board is pretending to be asleep.', why: 'The headline has not arrived. The work is to know which business a higher rate hurts before it hits.' },
      { day: 1, minute: 30, text: 'Rates are up. Yami is green. Kanak is not. That is the trade, and it is already moving.', why: 'Yami funds itself with deposits, so a higher rate can help. Kanak borrows to lend, so the same headline sells it.' },
      { day: 1, minute: 180, text: 'The index looks like a small down day. Inside it, lenders and banks had different years.', why: 'One index number lies. Chaya and Rath are rate-sensitive too.' },
    ],
    goals: [
      { text: 'Profit from the split: long Yami or short Kanak', test: (r) => r.closed.some((c) => (c.symbol === 'YAMI' && c.dir === 'LONG' && c.net > 0) || (c.symbol === 'KANAK' && c.dir === 'SHORT' && c.net > 0)) },
      { text: 'Do not lose money on Kanak longs', test: (r) => !r.closed.some((c) => c.symbol === 'KANAK' && c.dir === 'LONG' && c.net < 0) },
      { text: 'Finish the lesson in profit', test: (r) => r.netPct > 0 },
    ],
  },
  {
    id: 'pocket', title: 'Air pocket', level: 'Advanced', days: 3, spread: 3,
    feel: 'Bids disappear. Circuits are not a metaphor.',
    coach: 'Three sessions. Tara and Anushka can lock at the lower circuit. Cut size before you learn that a stop is a wish when there is no bid.',
    lesson: 'In a real air pocket the clever entry does not matter. The quantity does. Cash is a position. Averaging down a falling intraday book is how a bad day becomes a blown account.',
    playbook: ['Half the size you wanted. Then half again.', 'At the lower circuit you may not be filled at all.', 'Day three’s bounce is not a trophy for the person who bought day one.'],
    plan: [
      { shape: 'bounce-fail', index: { open: -0.02, close: -0.04 }, stocks: { ANUSHKA: { open: -0.04, close: -0.115 }, TARA: { open: -0.035, close: -0.125 }, KANAK: { open: -0.03, close: -0.07 }, MEETHA: { open: -0.008, close: -0.012 } } },
      { shape: 'bounce-fail', index: { open: -0.015, close: -0.028 }, stocks: { ANUSHKA: { open: -0.02, close: -0.06 }, TARA: { open: -0.02, close: -0.05 } } },
      { shape: 'grind', index: { open: 0.004, close: 0.012 } },
    ],
    news: [
      { day: 0, minute: 0, text: 'Overnight stress elsewhere. The open is offered. High-beta names are the exit door.', why: 'Quantity matters more than entry. Cash is a position. Tara and Anushka can lock.' },
      { day: 0, minute: 340, text: 'Tara is at the lower circuit. A sell stop is not a promise if the book is empty.', why: 'At a circuit there may be no bid at all. Averaging a falling book is how a bad day becomes a blown account.' },
      { day: 1, minute: 10, text: 'A bounce is being sold. This is not the all-clear.', why: 'Day two’s bounce is an exit for people who could not sell yesterday.' },
      { day: 2, minute: 30, text: 'A green morning. It does not refund yesterday.', why: 'The bounce is not a trophy for whoever bought the first red day.' },
    ],
    goals: [
      { text: 'Lose less than 2% of capital', test: (r) => r.netPct > -2 },
      { text: 'Never average down', test: (r) => r.stats.averagedDown === 0 },
      { text: 'Keep every position under 25% of capital', test: (r) => r.stats.maxPositionPct <= 25 },
    ],
  },
  {
    id: 'bleed', title: 'Slow bleed', level: 'Advanced', days: 5,
    feel: 'No crash. A little red, every single day.',
    coach: 'Five sessions, each a small loss. Adding to a losing position will feel reasonable. It is not a SIP.',
    lesson: 'A SIP is a plan you wrote when you were calm, funded with money you do not need. A trade you average because it is red is a new decision, usually a worse one. Nothing here will scare you. That is how the loss grows.',
    playbook: ['If an MIS position is wrong, close it. Do not “improve the average”.', 'CNC you meant to hold is a different promise. Do not rename a trade into an investment at 2 pm.', 'Kanak will look cheap every afternoon. Cheap can continue.'],
    plan: [0, 1, 2, 3, 4].map(() => ({ shape: 'grind', index: { open: -0.001, close: -0.004 }, stocks: { KANAK: { open: -0.002, close: -0.008 }, ANUSHKA: { open: -0.002, close: -0.007 }, MEETHA: { open: 0.0, close: -0.001 } } })),
    news: [
      { day: 0, minute: 30, text: 'Nothing on the wires. The board is just heavy.', why: 'There will be no crash to scare you. A little red every day is how the loss grows if you keep adding.' },
      { day: 2, minute: 200, text: 'Third soft close in a row. No headline to blame.', why: 'Adding to a losing intraday position feels reasonable. It is not a SIP.' },
      { day: 4, minute: 300, text: 'The week never crashed. The account still knows.', why: 'Close a wrong MIS position. Kanak will look cheap every afternoon.' },
    ],
    goals: [
      { text: 'Never average down', test: (r) => r.stats.averagedDown === 0 },
      { text: 'Finish within 1% of where you started (or better)', test: (r) => r.netPct > -1 },
      { text: 'Trade at least twice', test: (r) => r.fills.filter((f) => f.tag !== 'squareoff').length >= 2 },
    ],
  },
];
export const scenarioById = (id) => SCENARIOS.find((s) => s.id === id);

// ---------- price generation ----------
function band(spec, prev) {
  const c = spec.circuit / 100;
  return [roundTick(prev * (1 - c), spec.tick), roundTick(prev * (1 + c), spec.tick)];
}
function clampBand(spec, prev, px) {
  const [lo, hi] = band(spec, prev);
  return roundTick(Math.min(hi, Math.max(lo, px)), spec.tick);
}
function pathRet(openR, closeR, p, shape, noise) {
  if (shape === 'trap') {
    if (p < 0.08) return openR + (p / 0.08) * 0.006 + noise * 0.3;
    const t = (p - 0.08) / 0.92;
    return openR + 0.006 + (closeR - openR - 0.006) * Math.sqrt(t) + noise;
  }
  if (shape === 'bounce-fail') {
    const base = openR + (closeR - openR) * p;
    return base + Math.sin(p * Math.PI * 2) * 0.006 * (1 - p) + noise;
  }
  if (shape === 'grind') return openR + (closeR - openR) * p + noise;
  const ease = p * p * (3 - 2 * p);
  return openR + (closeR - openR) * ease + noise;
}
function stockPlan(dayPlan, spec) {
  if (spec.index) return dayPlan.index;
  const over = dayPlan.stocks && dayPlan.stocks[spec.symbol];
  if (over) return over;
  const k = 0.35 + 0.65 * spec.beta;
  return { open: dayPlan.index.open * k * 0.85, close: dayPlan.index.close * k };
}

function buildDay(spec, prevClose, plan, shape, rng, times) {
  const bars = [];
  const openPx = clampBand(spec, prevClose, prevClose * (1 + plan.open));
  let px = openPx;
  // Random walk component that fades to keep the scripted close honest.
  let drift = 0;
  for (let m = 0; m < MINUTES; m++) {
    const p = m / (MINUTES - 1);
    drift = drift * 0.97 + gaussian(rng) * spec.vol * 0.012;
    const target = clampBand(spec, prevClose, prevClose * (1 + pathRet(plan.open, plan.close, p, shape, drift)));
    const o = m === 0 ? openPx : px;
    const c = m === 0 ? openPx : target;
    const w = Math.abs(gaussian(rng)) * spec.vol * prevClose * 0.012;
    let h = clampBand(spec, prevClose, Math.max(o, c) + (m === 0 ? 0 : w * rng()));
    let l = clampBand(spec, prevClose, Math.min(o, c) - (m === 0 ? 0 : w * rng()));
    h = Math.max(h, o, c); l = Math.min(l, o, c);
    const vBase = spec.index ? 0 : 900 + 9000 * (Math.exp(-m / 30) + Math.exp(-(MINUTES - m) / 25));
    const bar = { t: times[m], o, h, l, c, v: spec.index ? 0 : Math.round(vBase * (0.5 + rng()) + Math.abs(c - o) / prevClose * 4e6) };
    if (!spec.index) lockIfPinned(spec, prevClose, bar);
    bars.push(bar);
    px = c;
  }
  return bars;
}

function applyShock(bars, spec, prevClose, at, move, rng) {
  const level = (at > 0 ? bars[at - 1].c : prevClose) * (1 + move);
  let n = 0;
  for (let m = at; m < bars.length; m++) {
    const p = (m - at) / Math.max(1, bars.length - at);
    n = n * 0.95 + gaussian(rng) * spec.vol * 0.004;
    const c = clampBand(spec, prevClose, level * (1 + move * 0.15 * p + n));
    const o = m === at ? clampBand(spec, prevClose, level) : bars[m - 1].c;
    const w = Math.abs(gaussian(rng)) * spec.vol * prevClose * 0.006;
    const b = { t: bars[m].t, o, h: clampBand(spec, prevClose, Math.max(o, c) + w * rng()), l: clampBand(spec, prevClose, Math.min(o, c) - w * rng()), c, v: Math.round((m === at ? 60000 : 8000) * (0.5 + rng())) };
    b.h = Math.max(b.h, o, c); b.l = Math.min(b.l, o, c);
    lockIfPinned(spec, prevClose, b);
    bars[m] = b;
  }
}

// At a circuit the book is one-sided: the bar collapses to a single price.
function lockIfPinned(spec, prevClose, b) {
  const [lo, hi] = band(spec, prevClose);
  if (b.o === b.c && (b.c === lo || b.c === hi)) { b.h = b.c; b.l = b.c; b.v = Math.round(b.v * 0.15); }
}

function history(spec, rng, days, endPrice, dates) {
  const rev = [];
  let px = endPrice;
  for (let i = 0; i < days; i++) {
    const prev = Math.max(spec.tick, roundTick(px / (1 + gaussian(rng) * spec.vol * 0.9 + 0.0004), spec.tick));
    const o = roundTick(prev * (1 + gaussian(rng) * spec.vol * 0.3), spec.tick);
    const c = px;
    const w = Math.abs(gaussian(rng)) * spec.vol * px * 0.5;
    rev.push({ t: dates[dates.length - 1 - i], o, c, h: roundTick(Math.max(o, c) + w, spec.tick), l: roundTick(Math.min(o, c) - w, spec.tick), v: spec.index ? 0 : Math.round(3e5 + rng() * 9e5) });
    px = prev;
  }
  return rev.reverse();
}

// Consecutive weekday IST dates. Returns epoch of 09:15 for each.
function weekdays(startY, startMo, startD, count, back) {
  const out = [];
  let d = new Date(Date.UTC(startY, startMo, startD));
  const step = back ? -1 : 1;
  while (out.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(istToEpoch(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), OPEN_MIN));
    d = new Date(d.getTime() + step * 86400000);
  }
  return back ? out.reverse() : out;
}

// Builds the full data set for a lesson. Shape is shared with replay (see session.js).
export function buildLesson(id, seed) {
  const def = scenarioById(id);
  if (!def) throw new Error('Unknown lesson ' + id);
  seed = seed >>> 0 || hashStr(id);
  const rng = mulberry32(seed);
  const dayStarts = weekdays(2026, 0, 5, def.days, false); // a fictional January
  const histDates = weekdays(2026, 0, 2, 60, true);
  const timeline = dayStarts.map((s) => Array.from({ length: MINUTES }, (_, m) => s + m * 60));
  const symbols = {};
  for (const spec of [INDEX, ...UNIVERSE]) {
    const daily = history(spec, rng, 60, spec.price, histDates);
    let prev = spec.price;
    const days = [];
    def.plan.forEach((dayPlan, di) => {
      const plan = stockPlan(dayPlan, spec);
      const bars = buildDay(spec, prev, plan, dayPlan.shape, rng, timeline[di]);
      if (dayPlan.shock) {
        const move = spec.index ? avgShock(dayPlan.shock.stocks) : dayPlan.shock.stocks[spec.symbol];
        if (move) applyShock(bars, spec, prev, dayPlan.shock.at, move, rng);
      }
      days.push(bars);
      prev = bars[bars.length - 1].c;
    });
    symbols[spec.symbol] = { meta: { ...spec }, daily, days };
  }
  return {
    kind: 'lesson', id, seed, title: def.title, days: def.days, timeline,
    symbols, indexSymbol: INDEX.symbol, spread: def.spread || 1,
    news: def.news.map((n) => ({ ...n, t: timeline[n.day][n.minute] })),
    checks: def.checks || [],
  };
}
function avgShock(stocks) {
  const vals = Object.values(stocks);
  return vals.reduce((a, b) => a + b, 0) / vals.length / 3;
}
