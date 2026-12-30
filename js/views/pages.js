// Non-desk pages: home, lessons, replay picker, journal, learn.
import * as store from '../store.js';
import * as broker from '../core/broker.js';
import { SCENARIOS, buildLesson } from '../core/sim.js';
import { groupByDay } from '../core/session.js';
import { stats, bySymbol, insights, toCsv } from '../core/analytics.js';
import { roundTrip, MIS_LEVERAGE } from '../core/charges.js';
import { api } from '../data/feed.js';
import { $, $$, html, raw, set, toast, sparkline, debounce } from '../ui/dom.js';
import { fmt, money, signed, pct, tone, istTime, istDateLabel, downloadText } from '../core/util.js';

const noop = { destroy() {} };

// ---------------- home ----------------
export function home(host, ctx) {
  const st = store.get();
  const live = ctx.live;
  const lessonsDone = SCENARIOS.filter((s) => st.lessons[s.id] && st.lessons[s.id].passed).length;
  host.innerHTML = `
    <section class="hero">
      <div class="hero-copy">
        <p class="kicker">Practice market · NSE</p>
        <h1>Read in between the lines.</h1>
        <p class="lede">A trading desk for someone starting out. Real NSE prices with ₹10,00,000 of practice money, scripted lessons where a headline lands and the board moves, and replays of real market days with the future hidden. Every fill pays realistic Indian charges. Nothing is sent to a broker.</p>
        <div class="actions">
          <a class="btn buy big" href="#/desk">Open the NSE desk</a>
          <a class="btn ghost big" href="#/lesson/first">Start the free first lesson</a>
        </div>
        <p class="muted small">Trading is much easier than driving a car in Hyderabad traffic. Mostly.</p>
      </div>
      <div class="hero-side">
        <div class="tape" id="homeTape"></div>
        <div class="card resume" id="homeResume"></div>
      </div>
    </section>
    <section class="features">
      <a class="card feat" href="#/desk"><span class="kicker">Live desk</span><h3>Trade real NSE names</h3><p>Nifty 50 and anything you search. Market, limit, SL and SL-M orders, CNC and MIS, brackets with a stop and a target, GTT stops that survive the close.</p><span class="go">Open desk →</span></a>
      <a class="card feat" href="#/lessons"><span class="kicker">Lessons · ${lessonsDone}/${SCENARIOS.length} passed</span><h3>A headline, then a result</h3><p>Six stories on an invented exchange: the gap-and-trap, a results gap, a rate decision, a circuit air pocket. Each one has goals and a debrief.</p><span class="go">See lessons →</span></a>
      <a class="card feat" href="#/replay"><span class="kicker">Replay</span><h3>Relive a real day</h3><p>Pick a stock and one of the last few sessions. Minute by minute, at your speed, with the rest of the day hidden until it happens.</p><span class="go">Pick a day →</span></a>
      <a class="card feat" href="#/journal"><span class="kicker">Journal</span><h3>See what you actually do</h3><p>Win rate, profit factor, drawdown, how often you used a stop, how much charges ate. Notes on every trade and a CSV export.</p><span class="go">Open journal →</span></a>
    </section>
    <footer class="foot">Orders stay in this browser. Quotes come from a public feed, can lag, and stop when the market is shut. Lesson companies are invented. Charges are a teaching estimate. This is practice, not a recommendation to buy or sell anything.</footer>`;
  const paint = () => {
    const tiles = store.INDICES.map((i) => {
      const q = live.quote(i.symbol);
      const sp = live.sparkFor(i.symbol);
      return html`<a class="tile" href="#/desk/${encodeURIComponent(i.symbol)}"><span class="muted small">${i.name}</span><b class="num">${q ? fmt(q.ltp) : '—'}</b><span class="num ${q ? tone(q.change) : ''}">${q ? signed(q.change) + ' (' + pct(q.changePct) + ')' : 'loading'}</span>${raw(sparkline(sp, 120, 26))}</a>`;
    });
    const lbl = live.sessionLabel();
    set($('#homeTape', host), html`<div class="tape-head"><span class="pill ${lbl.cls}">${lbl.text}</span>${live.status === 'offline' ? html`<span class="muted small">Price feed offline. Run python server.py and open http://127.0.0.1:5213/</span>` : ''}</div><div class="tiles">${tiles}</div>`);
    const acct = st.live;
    const eq = broker.equity(acct, live.mkt);
    const sess = ctx.session();
    set($('#homeResume', host), html`
      <header><h3>Your practice book</h3><a class="small" href="#/journal">Journal →</a></header>
      <div class="eq num">${money(eq, 0)}</div><div class="num ${tone(eq - acct.startCash)}">${signed(eq - acct.startCash)} since the start</div>
      <dl class="kv tight"><dt>Holdings</dt><dd>${Object.keys(acct.holdings).length}</dd><dt>Intraday positions</dt><dd>${Object.keys(acct.positions).length}</dd><dt>Open orders</dt><dd>${acct.orders.filter(broker.isOpenOrder).length}</dd></dl>
      ${sess && !sess.done ? html`<a class="btn primary wide" href="${sess.kind === 'lesson' ? '#/lesson/' + sess.lessonId : '#/replay/' + encodeURIComponent(sess.replaySymbol) + '/' + sess.replayDate}">Resume: ${sess.title}</a>` : ''}`);
  };
  paint();
  const unsub = live.subscribe(paint);
  store.INDICES.forEach((i) => live.loadBars(i.symbol, '5m').then(paint).catch(() => {}));
  return { destroy: unsub };
}

// ---------------- lessons ----------------
let lessonPreview = null;
function previews() {
  if (lessonPreview) return lessonPreview;
  lessonPreview = {};
  for (const sc of SCENARIOS) {
    try {
      const d = buildLesson(sc.id);
      let best = null;
      for (const [sym, s] of Object.entries(d.symbols)) {
        if (s.meta.index) continue;
        const first = s.days[0][0].o, lastDay = s.days[s.days.length - 1];
        const move = (lastDay[lastDay.length - 1].c - first) / first;
        if (!best || Math.abs(move) > Math.abs(best.move)) best = { sym, move, closes: s.days.flat().filter((_, i) => i % 5 === 0).map((b) => b.c) };
      }
      const idx = d.symbols[d.indexSymbol];
      const f = idx.days[0][0].o, ld = idx.days[idx.days.length - 1];
      lessonPreview[sc.id] = { star: best, index: (ld[ld.length - 1].c - f) / f };
    } catch (e) { lessonPreview[sc.id] = null; }
  }
  return lessonPreview;
}

export function lessons(host, ctx) {
  const st = store.get();
  const pv = previews();
  const sess = ctx.session();
  const cards = SCENARIOS.map((sc, i) => {
    const p = st.lessons[sc.id] || {};
    const prev = pv[sc.id];
    const active = sess && sess.kind === 'lesson' && sess.lessonId === sc.id && !sess.done;
    return html`<article class="card lesson ${p.passed ? 'passed' : ''}">
      <header><span class="num-badge">${i + 1}</span><div><h3>${sc.title}</h3><span class="muted small">${sc.level} · ${sc.days} session${sc.days > 1 ? 's' : ''}${sc.spread > 1 ? ' · wide spreads' : ''}</span></div>${p.passed ? html`<span class="tag up">Passed</span>` : p.attempts ? html`<span class="tag">Tried ${p.attempts}×</span>` : ''}</header>
      <p class="feel">${sc.feel}</p>
      ${prev && prev.star ? html`<div class="lpv"><div>${raw(sparkline(prev.star.closes, 220, 44))}</div><div class="small"><b>${prev.star.sym}</b> <span class="num ${tone(prev.star.move)}">${pct(prev.star.move * 100)}</span><br><span class="muted">NEX 50 <span class="num ${tone(prev.index)}">${pct(prev.index * 100)}</span></span></div></div>` : ''}
      <ul class="goals small">${sc.goals.map((g) => html`<li class="${p.lastGoals && p.lastGoals[g.text] ? 'ok' : ''}"><i></i>${g.text}</li>`)}</ul>
      <details><summary>The headlines (spoilers)</summary>${sc.news.map((n) => html`<p class="small"><b class="muted">${sc.days > 1 ? 'Day ' + (n.day + 1) + ' · ' : ''}${minuteLabel(n.minute)}</b> ${n.text}</p>`)}<p class="small muted">${sc.lesson}</p></details>
      <footer>${p.best != null ? html`<span class="muted small">Best <b class="num ${tone(p.best)}">${pct(p.best)}</b></span>` : html`<span></span>`}
        <div class="row">${active ? html`<a class="btn primary" href="#/lesson/${sc.id}">Resume</a>` : html`<a class="btn ${p.attempts ? 'ghost' : 'primary'}" href="#/lesson/${sc.id}?fresh=1">${p.attempts ? 'Try again' : 'Start'}</a>`}${p.attempts ? html`<a class="btn ghost" href="#/lesson/${sc.id}?fresh=1&seed=${Math.floor(Math.random() * 1e9)}" title="Same story, new random prices">New prices</a>` : ''}</div></footer>
    </article>`;
  });
  host.innerHTML = `<section class="page-head"><p class="kicker">Lessons</p><h1>Each one tells you what is coming. Then you trade it.</h1>
    <p class="lede">The companies and the exchange are invented, so the story can be exact. The clock runs a minute at a time, pauses when a headline prints, and every lesson ends with goals and a debrief. Each lesson has its own sealed ₹10,00,000 book; your NSE desk is never touched.</p></section>
    <section class="lesson-grid"></section>`;
  set($('.lesson-grid', host), html`${cards}`);
  return noop;
}
function minuteLabel(m) {
  const t = 9 * 60 + 15 + m;
  return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
}

// ---------------- replay picker ----------------
export function replay(host, ctx) {
  const st = store.get();
  host.innerHTML = `<section class="page-head"><p class="kicker">Replay</p><h1>Trade a real day again, without knowing how it ends.</h1>
    <p class="lede">Pick an NSE stock and one of its last few sessions. You get the real one-minute bars from 09:15, released at the speed you choose, with Nifty alongside. Your orders fill against what actually printed.</p></section>
    <section class="card picker">
      <form class="pick-form"><label>Stock<input name="sym" list="niftyList" placeholder="RELIANCE" autocomplete="off" spellcheck="false" required></label><button class="btn primary">Find sessions</button></form>
      <datalist id="niftyList">${store.NIFTY.map((n) => `<option value="${n.symbol}">${n.name}</option>`).join('')}</datalist>
      <div class="quick">${['RELIANCE', 'HDFCBANK', 'TCS', 'SBIN', 'TATASTEEL', 'TMPV', 'ADANIENT', 'INFY'].map((s) => `<button type="button" class="chip" data-s="${s}">${s}</button>`).join('')}</div>
      <div class="days"></div>
    </section>
    <section class="past"></section>`;
  const days = $('.days', host);
  const form = $('.pick-form', host);
  const load = async (sym) => {
    sym = sym.trim().toUpperCase();
    if (!sym) return;
    form.sym.value = sym;
    set(days, html`<p class="muted">Loading ${sym} minute bars…</p>`);
    try {
      const res = await api.chart(sym, 'replay');
      const groups = groupByDay(res.bars || []).filter((g) => g.bars.length > 30);
      if (!groups.length) throw new Error('No intraday history returned for ' + sym + '.');
      const cards = groups.slice().reverse().map((g, i, arr) => {
        const o = g.bars[0].o, c = g.bars[g.bars.length - 1].c;
        const prevG = arr[i + 1];
        const pc = prevG ? prevG.bars[prevG.bars.length - 1].c : o;
        const hi = Math.max(...g.bars.map((b) => b.h)), lo = Math.min(...g.bars.map((b) => b.l));
        return html`<a class="card day" href="#/replay/${encodeURIComponent(sym)}/${g.date}">
          <header><b>${istDateLabel(g.bars[0].t)}</b>${i === 0 ? html`<span class="tag">latest</span>` : ''}</header>
          <span class="muted small">Hidden until you play it</span>
          <dl class="kv tight"><dt>Gap at open</dt><dd class="num ${tone(o - pc)}">${prevG ? pct(((o - pc) / pc) * 100) : '—'}</dd><dt>Range</dt><dd class="num">${pct(((hi - lo) / lo) * 100)}</dd><dt>Minutes</dt><dd class="num">${g.bars.length}</dd></dl>
          <span class="go">Replay this day →</span></a>`;
      });
      set(days, html`<p class="muted small">${res.quote && res.quote.name ? res.quote.name + ' · ' : ''}Close and direction are hidden on purpose. The gap and range tell you what kind of day it was, not how it ended.</p><div class="day-grid">${cards}</div>`);
    } catch (e) {
      set(days, html`<p class="bad">${e.message}</p><p class="muted small">Replay needs the price server (OPEN.command locally, or the deployed site).</p>`);
    }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); load(form.sym.value); });
  $('.quick', host).addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (b) load(b.dataset.s); });
  const past = (st.replays || []).slice(-12).reverse();
  set($('.past', host), past.length ? html`<h2>Your replays</h2><table class="grid"><thead><tr><th>When</th><th>Stock</th><th>Day</th><th>Trades</th><th>Net</th><th>Stock moved</th></tr></thead><tbody>${past.map((r) => html`<tr><td class="muted">${new Date(r.at).toLocaleDateString('en-IN')}</td><td><b>${r.symbol}</b></td><td>${r.date}</td><td class="num">${r.trades}</td><td class="num ${tone(r.net)}">${signed(r.net)}</td><td class="num ${tone(r.move)}">${pct(r.move)}</td></tr>`)}</tbody></table>` : '');
  const last = st.lastSymbol && !st.lastSymbol.startsWith('^') ? st.lastSymbol : 'RELIANCE';
  form.sym.value = last;
  void ctx;
  return noop;
}

// ---------------- journal ----------------
export function journal(host, ctx) {
  let filter = 'all';
  host.innerHTML = `<section class="page-head row-between"><div><p class="kicker">Journal</p><h1>What you actually did.</h1><p class="lede">Every closed round trip from the desk, lessons and replays. Statistics are only honest after a few dozen trades, so treat early numbers as a mirror, not a grade.</p></div>
    <div class="row"><div class="seg jf"><button data-f="all" class="on">All</button><button data-f="live">NSE desk</button><button data-f="lesson">Lessons</button><button data-f="replay">Replays</button></div><button class="btn ghost" data-act="csv">Export CSV</button></div></section>
    <section class="j-body"></section>`;
  const body = $('.j-body', host);
  const paint = () => {
    const all = store.allJournal();
    const rows = filter === 'all' ? all : all.filter((r) => r.mode === filter);
    $$('.jf button', host).forEach((b) => b.classList.toggle('on', b.dataset.f === filter));
    if (!rows.length) {
      set(body, html`<div class="card empty-big"><h3>No closed trades ${filter === 'all' ? 'yet' : 'here'}.</h3><p class="muted">A trade lands here when it is closed: bought and sold, or shorted and covered.</p><div class="row"><a class="btn primary" href="#/lesson/first">Do the first lesson</a><a class="btn ghost" href="#/desk">Open the desk</a></div></div>`);
      return;
    }
    const s = stats(rows);
    const tiles = [
      ['Net P&L', signed(s.net), tone(s.net)], ['Trades', s.n, ''], ['Win rate', s.winRate.toFixed(0) + '%', ''],
      ['Profit factor', isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞', s.profitFactor >= 1 ? 'up' : 'down'],
      ['Avg win', signed(s.avgWin), 'up'], ['Avg loss', signed(s.avgLoss), 'down'], ['Expectancy / trade', signed(s.expectancy), tone(s.expectancy)],
      ['Max drawdown', money(s.maxDrawdown, 0), ''], ['With a stop', s.protectedPct.toFixed(0) + '%', s.protectedPct >= 50 ? 'up' : 'down'], ['Charges paid', money(s.charges), ''],
      ['Worst losing streak', s.worstStreak, ''], ['Avg hold', s.avgHoldMin < 60 ? s.avgHoldMin.toFixed(0) + ' min' : (s.avgHoldMin / 60).toFixed(1) + ' h', ''],
    ];
    const ins = insights(rows, s);
    const sym = bySymbol(rows).slice(0, 10);
    set(body, html`
      <div class="tiles-grid">${tiles.map(([k, v, c]) => html`<div class="card stat"><span class="muted small">${k}</span><b class="num ${c}">${v}</b></div>`)}</div>
      <div class="j-grid">
        <section class="card"><header><h3>Cumulative net P&amp;L</h3><span class="muted small">by close time</span></header>${raw(curveSvg(s.curve.map((p) => p.v)))}</section>
        <section class="card"><header><h3>Coach notes</h3></header>${ins.length ? html`<ul class="insights">${ins.map((i) => html`<li class="${i.tone}">${i.text}</li>`)}</ul>` : html`<p class="muted">Nothing stands out. Keep going.</p>`}
          <h4>By name</h4><table class="grid compact"><tbody>${sym.map((x) => html`<tr><td><b>${x.symbol}</b></td><td class="num muted">${x.n} trades · ${x.wins} won</td><td class="num ${tone(x.net)}">${signed(x.net)}</td></tr>`)}</tbody></table></section>
      </div>
      <section class="card"><header><h3>Round trips</h3><span class="muted small">${rows.length} rows · newest first · notes save as you type</span></header>
        <div class="scroll-x"><table class="grid j-table"><thead><tr><th>Closed</th><th>Where</th><th>Instrument</th><th>Side</th><th>Qty</th><th>Entry</th><th>Exit</th><th>Gross</th><th>Charges</th><th>Net</th><th>Stop?</th><th>Note</th></tr></thead><tbody>
        ${rows.slice(0, 400).map((r) => html`<tr><td class="muted num">${r.mode === 'live' ? new Date(r.closedAt * 1000).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : istTime(r.closedAt)}</td>
          <td><span class="tag">${r.mode === 'live' ? 'NSE' : r.mode}</span>${r.src ? html` <span class="muted small">${r.src}</span>` : ''}</td><td><b>${r.symbol}</b> <span class="muted small">${r.product}</span></td><td><span class="tag ${r.dir === 'LONG' ? 'up' : 'down'}">${r.dir}</span></td>
          <td class="num">${r.qty}</td><td class="num">${fmt(r.entry)}</td><td class="num">${fmt(r.exit)}</td><td class="num ${tone(r.gross)}">${signed(r.gross)}</td><td class="num muted">${fmt(r.charges)}</td><td class="num ${tone(r.net)}"><b>${signed(r.net)}</b></td>
          <td>${r.protected ? '✓' : html`<span class="muted">—</span>`}</td><td><input class="note" data-id="${r.id}" value="${r.note || ''}" placeholder="why?" maxlength="200"></td></tr>`)}
        </tbody></table></div></section>`);
  };
  host.addEventListener('click', (e) => {
    const f = e.target.closest('[data-f]');
    if (f) { filter = f.dataset.f; paint(); }
    if (e.target.closest('[data-act="csv"]')) {
      const all = store.allJournal();
      downloadText('trade-journal-' + new Date().toISOString().slice(0, 10) + '.csv', toCsv(filter === 'all' ? all : all.filter((r) => r.mode === filter)), 'text/csv');
    }
  });
  const saveNote = debounce((id, v) => { const s = store.get(); if (v) s.notes[id] = v; else delete s.notes[id]; store.save(); }, 400);
  host.addEventListener('input', (e) => { if (e.target.classList.contains('note')) saveNote(e.target.dataset.id, e.target.value.trim()); });
  paint();
  void ctx;
  return noop;
}

export function curveSvg(vals, w = 640, h = 180) {
  if (!vals || vals.length < 1) return '<p class="muted">Not enough data.</p>';
  const v = [0, ...vals];
  const lo = Math.min(0, ...v), hi = Math.max(0, ...v);
  const span = hi - lo || 1;
  const x = (i) => (i / (v.length - 1)) * (w - 8) + 4;
  const y = (n) => h - 14 - ((n - lo) / span) * (h - 28);
  const pts = v.map((n, i) => x(i).toFixed(1) + ',' + y(n).toFixed(1)).join(' ');
  const last = v[v.length - 1];
  const cls = last >= 0 ? 'up' : 'down';
  return `<svg class="curve ${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Cumulative P&L">
    <line x1="0" x2="${w}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="zero"/>
    <polygon points="${x(0).toFixed(1)},${y(0).toFixed(1)} ${pts} ${x(v.length - 1).toFixed(1)},${y(0).toFixed(1)}" class="area"/>
    <polyline points="${pts}" fill="none" class="line"/>
    <text x="${w - 6}" y="12" text-anchor="end" class="lbl">${last >= 0 ? '+' : '-'}₹${fmt(Math.abs(last), 0)}</text></svg>`;
}

// ---------------- learn ----------------
export function learn(host) {
  host.innerHTML = `<section class="page-head"><p class="kicker">Learn</p><h1>Learn the order before you learn a tip.</h1>
    <p class="lede">A first week of trading is mostly buttons, size, and a headline you were not ready for. This page is the map. The desk is where you press the buttons.</p></section>
    <div class="learn">
      <section class="card"><h2>Do this once</h2><ol class="steps">
        <li>Open the <a href="#/desk/RELIANCE">NSE desk</a> and pick Reliance.</li>
        <li>Press <kbd>B</kbd>. Choose CNC, Limit, quantity 1, a price a little under the last trade.</li>
        <li>The order waits under Orders. When the price trades there it moves to Holdings.</li>
        <li>Press <kbd>S</kbd> and sell it back. Cash returns, minus charges. Check the Trades tab.</li>
        <li>Then do the <a href="#/lesson/first">first lesson</a>, where the clock is yours to speed up.</li></ol></section>
      <section class="card"><h2>Investing and trading are different promises</h2><div class="two">
        <div><h3>CNC · delivery</h3><p>You pay the full amount and still own the shares after the close. Zero brokerage here, but STT of 0.1% on both sides and a DP charge on each sell day. A real delivery trade settles T+1, through a broker.</p></div>
        <div><h3>MIS · intraday</h3><p>You block about a fifth of the value (${MIS_LEVERAGE}× leverage), so a 2% move against you is 10% of that margin. You can short. The desk closes anything still open at 15:20. It is a one-day rental of the price, not an investment if it goes wrong.</p></div></div></section>
      <section class="card"><h2>Four ways to send an order</h2><table class="grid"><thead><tr><th>Order</th><th>What it does</th><th>When it hurts</th></tr></thead><tbody>
        <tr><td><b>Market</b></td><td>Takes the price that is there now, plus a tick of slippage.</td><td>At 9:16 that price is the excitement.</td></tr>
        <tr><td><b>Limit</b></td><td>Waits in the book for your price or better.</td><td>The price never comes back, so you own nothing.</td></tr>
        <tr><td><b>SL</b></td><td>A stop that becomes a limit once the trigger prints.</td><td>A gap jumps through the limit. It triggers and still does not sell.</td></tr>
        <tr><td><b>SL-M</b></td><td>A stop that becomes a market order.</td><td>You get out, at the worse price. That is the point.</td></tr></tbody></table>
        <p class="muted small">Tick “Stop-loss” and “Target” in the ticket to send a bracket: the two exits are placed when the entry fills, and one cancels the other. With CNC, pick GTT validity so a stop lives past today’s close.</p></section>

      <section class="card calc" id="calcCharges"><h2>What does a round trip cost?</h2>
        <form class="cform"><label>Product<select name="p"><option>CNC</option><option>MIS</option></select></label><label>Qty<input name="q" value="100" inputmode="numeric"></label><label>Buy at<input name="b" value="1000" inputmode="decimal"></label><label>Sell at<input name="s" value="1010" inputmode="decimal"></label></form>
        <div class="cout"></div></section>

      <section class="card calc" id="calcSize"><h2>How many shares should I buy?</h2>
        <form class="cform"><label>Capital ₹<input name="c" value="1000000" inputmode="numeric"></label><label>Risk per trade %<input name="r" value="1" inputmode="decimal"></label><label>Entry<input name="e" value="1000" inputmode="decimal"></label><label>Stop<input name="x" value="980" inputmode="decimal"></label></form>
        <div class="cout"></div></section>

      <section class="card"><h2>What a headline does</h2><div class="three">
        <div><h3>One sentence, two prices</h3><p>A higher rate can lift a bank that holds cheap deposits and hit a lender that has to borrow. The index looks quiet while both moves are large.</p><a href="#/lesson/policy">Policy Thursday →</a></div>
        <div><h3>The gap is the trade</h3><p>Results do not ease into the price. A stop you did not keep overnight is already dead, and a limit stop can miss the fill.</p><a href="#/lesson/results">Results morning →</a></div>
        <div><h3>No bid, no exit</h3><p>In a fast drop the clever entry does not matter. At the lower circuit a sell stop is a wish. Size is the decision you still control.</p><a href="#/lesson/pocket">Air pocket →</a></div></div></section>

      <section class="card"><h2>Words you will see</h2><dl class="gloss">
        <dt>LTP</dt><dd>Last traded price.</dd><dt>AMO</dt><dd>After-market order: placed while closed, it waits for the next open.</dd>
        <dt>Circuit</dt><dd>The daily price band. At the edge the book is one-sided: no buyers at the lower circuit, no sellers at the upper.</dd>
        <dt>STT</dt><dd>Securities transaction tax. 0.1% on delivery buys and sells, 0.025% on intraday sells.</dd>
        <dt>R</dt><dd>Your risk on a trade: entry minus stop, times quantity. A 2R target makes twice what the stop would lose.</dd>
        <dt>Averaging down</dt><dd>Buying more of a loser to lower the average. The desk counts it, because it is how a bad trade becomes a big one.</dd></dl></section>
    </div>
    <footer class="foot">B buys, S sells, Esc closes the ticket, Space plays a lesson. This page is a way to read the desk. It is not advice, and it is not a broker.</footer>`;
  const charges = $('#calcCharges', host);
  const size = $('#calcSize', host);
  const n = (f, k) => parseFloat(f[k].value) || 0;
  const paintCharges = () => {
    const f = $('form', charges);
    const qty = Math.max(0, Math.floor(n(f, 'q')));
    const rt = roundTrip(f.p.value, qty, n(f, 'b'), n(f, 's'));
    const keys = [['brokerage', 'Brokerage'], ['stt', 'STT'], ['exchange', 'Exchange txn'], ['sebi', 'SEBI fee'], ['stamp', 'Stamp duty'], ['gst', 'GST'], ['dp', 'DP charge']];
    set($('.cout', charges), html`<table class="grid compact"><thead><tr><th></th><th>Buy</th><th>Sell</th></tr></thead><tbody>${keys.map(([k, l]) => html`<tr><td>${l}</td><td class="num">${fmt(rt.buy[k])}</td><td class="num">${fmt(rt.sell[k])}</td></tr>`)}</tbody></table>
      <dl class="kv"><dt>Gross P&amp;L</dt><dd class="num ${tone(rt.gross)}">${signed(rt.gross)}</dd><dt>Total charges</dt><dd class="num">${money(rt.total)}</dd><dt>Net P&amp;L</dt><dd class="num ${tone(rt.net)}"><b>${signed(rt.net)}</b></dd><dt>Break-even move</dt><dd class="num">₹${fmt(rt.breakeven)} per share</dd></dl>`);
  };
  const paintSize = () => {
    const f = $('form', size);
    const cap = n(f, 'c'), r = n(f, 'r'), e = n(f, 'e'), x = n(f, 'x');
    const per = Math.abs(e - x);
    const qty = per > 0 ? Math.floor((cap * r) / 100 / per) : 0;
    const val = qty * e;
    set($('.cout', size), per > 0 ? html`<div class="big num">${qty.toLocaleString('en-IN')} shares</div>
      <dl class="kv"><dt>You risk</dt><dd class="num">${money(qty * per, 0)} (${r}% of capital)</dd><dt>Position value</dt><dd class="num">${money(val, 0)} · ${cap ? ((val / cap) * 100).toFixed(1) : 0}% of capital</dd><dt>As MIS margin</dt><dd class="num">${money(val / MIS_LEVERAGE, 0)}</dd></dl>
      ${cap && val > cap ? html`<p class="bad small">That needs more than your capital as delivery. The stop is too tight for this risk, or the risk % is too high.</p>` : html`<p class="muted small">The stop decides the size, not the other way around. The desk’s ticket has this built in: tick Stop-loss, then “Size for 1% risk”.</p>`}` : html`<p class="muted">Entry and stop must differ.</p>`);
  };
  charges.addEventListener('input', paintCharges);
  size.addEventListener('input', paintSize);
  paintCharges(); paintSize();
  return noop;
}
