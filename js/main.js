// App shell: router, top bar, lesson/replay lifecycle, debrief, settings.
import * as store from './store.js';
import { LiveMarket, api } from './data/feed.js';
import { SessionMarket } from './data/sessionMarket.js';
import { buildLesson, scenarioById } from './core/sim.js';
import { buildReplay, sessionReport, groupByDay } from './core/session.js';
import { Desk } from './views/desk.js';
import * as pages from './views/pages.js';
import { $, $$, html, raw, set, toast, modal, confirmBox, sparkline } from './ui/dom.js';
import { fmt, signed, pct, tone, money, downloadText, hashStr, istDateKey } from './core/util.js';

store.load();
const live = new LiveMarket();
const app = { live, session: null, view: null };
window.__trade = app; // handy in devtools

// ---------- theme ----------
const mq = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = store.get().settings.theme;
  const dark = t === 'dark' || (t === 'auto' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#0d1117' : '#f6f7f9';
  if (app.view && app.view.onTheme) requestAnimationFrame(() => app.view.onTheme());
}
mq.addEventListener('change', applyTheme);
applyTheme();

// ---------- top bar ----------
function paintTop() {
  const tiles = store.INDICES.slice(0, 3).map((i) => {
    const q = live.quote(i.symbol);
    return html`<a class="tk" href="#/desk/${encodeURIComponent(i.symbol)}"><span>${i.short}</span><b class="num">${q ? fmt(q.ltp) : '—'}</b><small class="num ${q ? tone(q.change) : ''}">${q ? pct(q.changePct) : ''}</small></a>`;
  });
  set($('#tickers'), html`${tiles}`);
  const lbl = live.sessionLabel();
  const off = live.status === 'offline';
  set($('#mstatus'), html`<span class="pill ${off ? 'offline' : lbl.cls}" title="${off ? live.error || '' : ''}"><i></i>${off ? 'Feed offline' : lbl.text}</span>`);
}
live.subscribe(paintTop);
paintTop();

$('#themeBtn').addEventListener('click', () => {
  const s = store.get().settings;
  const cur = document.documentElement.dataset.theme;
  s.theme = cur === 'dark' ? 'light' : 'dark';
  store.save();
  applyTheme();
});
$('#settingsBtn').addEventListener('click', openSettings);
$('#menuBtn').addEventListener('click', () => document.body.classList.toggle('menu-open'));
$('.nav').addEventListener('click', () => document.body.classList.remove('menu-open'));

// ---------- sessions ----------
function startLesson(id, seed) {
  const def = scenarioById(id);
  if (!def) throw new Error('There is no lesson called “' + id + '”.');
  const data = buildLesson(id, seed || hashStr(id));
  const m = new SessionMarket(data, { kind: 'lesson', title: def.title, pauseOnNews: store.get().settings.pauseOnNews });
  Object.assign(m, { def, lessonId: id, seed: data.seed });
  return m;
}

const replayCache = new Map();
async function loadReplayData(sym, date) {
  const key = sym + '@' + date;
  if (replayCache.has(key)) return replayCache.get(key);
  const [s1, sD, i1, iD] = await Promise.all([api.chart(sym, 'replay'), api.chart(sym, 'D').catch(() => ({ bars: [] })), api.chart('^NSEI', 'replay').catch(() => null), api.chart('^NSEI', 'D').catch(() => ({ bars: [] }))]);
  const cut = (bars) => (bars || []).filter((b) => istDateKey(b.t) <= date);
  const name = (s1.quote && s1.quote.name) || store.nameOf(sym);
  const data = buildReplay({
    symbol: sym, name, oneMin: cut(s1.bars), daily: sD.bars || [], startDate: date,
    index: i1 && i1.bars && i1.bars.length ? { symbol: '^NSEI', name: 'NIFTY 50', oneMin: cut(i1.bars), daily: iD.bars || [] } : null,
  });
  if (data.dates[0] !== date) throw new Error('No minute bars for ' + sym + ' on ' + date + '. Yahoo keeps about five sessions of 1-minute data.');
  const out = { data, name };
  replayCache.set(key, out);
  return out;
}
function startReplay(sym, date, payload) {
  const m = new SessionMarket(payload.data, { kind: 'replay', title: sym + ' · ' + date, pauseOnNews: false });
  Object.assign(m, { replaySymbol: sym, replayDate: date });
  return m;
}

function recordResult(m) {
  if (m.recorded) return;
  m.recorded = true;
  const st = store.get();
  const rep = sessionReport(m.session);
  const stamp = Date.now().toString(36);
  const src = m.kind === 'lesson' ? m.title : m.replaySymbol + ' ' + m.replayDate;
  const rows = rep.closed.map((r) => ({ ...r, id: m.kind + '-' + stamp + '-' + r.id, mode: m.kind, src }));
  st.journal.push(...rows);
  if (st.journal.length > 4000) st.journal.splice(0, st.journal.length - 4000);
  if (m.kind === 'lesson') {
    const goals = m.def.goals.map((g) => ({ text: g.text, ok: !!g.test(rep) }));
    const passed = goals.every((g) => g.ok);
    const p = st.lessons[m.lessonId] || { attempts: 0, best: null, passed: false };
    p.attempts++;
    p.best = p.best == null ? rep.netPct : Math.max(p.best, rep.netPct);
    p.passed = p.passed || passed;
    p.lastGoals = Object.fromEntries(goals.map((g) => [g.text, g.ok]));
    p.last = { netPct: rep.netPct, at: Date.now(), passed };
    st.lessons[m.lessonId] = p;
    m.result = { rep, goals, passed };
  } else {
    const s = m.data.symbols[m.replaySymbol];
    const day = s.days[0];
    const move = day.length ? ((day[day.length - 1].c - s.prevClose) / s.prevClose) * 100 : 0;
    st.replays = st.replays || [];
    st.replays.push({ symbol: m.replaySymbol, date: m.replayDate, net: rep.net, trades: rep.fills.length, move, at: Date.now() });
    if (st.replays.length > 100) st.replays.shift();
    m.result = { rep, move };
  }
  store.save(true);
}

function debrief(m) {
  recordResult(m);
  const { rep } = m.result;
  const curve = m.acct.curve.map((c) => c.eq);
  const idx = m.data.indexSymbol && m.data.symbols[m.data.indexSymbol];
  const idxMove = idx ? (() => { const f = idx.days[0][0], ld = idx.days[idx.days.length - 1]; return f && ld.length ? ((ld[ld.length - 1].c - (idx.prevClose || f.o)) / (idx.prevClose || f.o)) * 100 : 0; })() : null;
  const movers = Object.values(m.data.symbols).filter((s) => !s.meta.index).map((s) => {
    const ld = s.days[s.days.length - 1];
    const base = s.prevClose || (s.daily.length ? s.daily[s.daily.length - 1].c : s.days[0][0].o);
    return { sym: s.meta.symbol, move: ld.length ? ((ld[ld.length - 1].c - base) / base) * 100 : 0 };
  }).sort((a, b) => b.move - a.move);
  const top = movers.length > 4 ? [...movers.slice(0, 2), ...movers.slice(-2)] : movers;
  const statLine = html`<div class="db-stats">
    <div><span class="muted small">Result</span><b class="num ${tone(rep.net)}">${signed(rep.net)}</b><small class="num ${tone(rep.net)}">${pct(rep.netPct)}</small></div>
    <div><span class="muted small">Closed trades</span><b class="num">${rep.closed.length}</b><small>${rep.wins} won · ${rep.losses} lost</small></div>
    <div><span class="muted small">Charges</span><b class="num">${money(rep.charges)}</b><small>${rep.fills.length} fills</small></div>
    <div><span class="muted small">Max drawdown</span><b class="num">${rep.stats.maxDrawdown.toFixed(2)}%</b><small>largest position ${rep.stats.maxPositionPct.toFixed(0)}%</small></div></div>`;
  const behaviour = [];
  if (rep.stats.averagedDown) behaviour.push(['bad', 'You averaged down ' + rep.stats.averagedDown + ' time' + (rep.stats.averagedDown > 1 ? 's' : '') + '.']);
  if (rep.stats.autoSquareOffs) behaviour.push(['warn', rep.stats.autoSquareOffs + ' MIS position' + (rep.stats.autoSquareOffs > 1 ? 's were' : ' was') + ' closed by the 15:20 square-off, not by you.']);
  if (rep.closed.length && rep.stats.unprotectedEntries >= rep.closed.length) behaviour.push(['warn', 'None of your closed trades had a stop-loss order working.']);
  if (rep.stats.maxPositionPct > 40) behaviour.push(['bad', 'One position reached ' + rep.stats.maxPositionPct.toFixed(0) + '% of the book.']);
  if (!rep.fills.length) behaviour.push(['info', 'You did not trade. Sometimes that is the right call, but the lesson only teaches if you press the buttons.']);

  let body, actions;
  if (m.kind === 'lesson') {
    const { goals, passed } = m.result;
    body = html`<div class="debrief">
      <div class="db-verdict ${passed ? 'pass' : 'fail'}"><b>${passed ? 'Lesson passed' : goals.filter((g) => g.ok).length + ' of ' + goals.length + ' goals'}</b><span>${passed ? 'Every goal met. Try it with new prices to be sure it was not luck.' : 'Read the playbook, then try again with the same prices.'}</span></div>
      ${statLine}
      <ul class="goals">${goals.map((g) => html`<li class="${g.ok ? 'ok' : 'no'}"><i></i>${g.text}</li>`)}</ul>
      ${curve.length > 2 ? raw('<div class="db-curve">' + sparkline(curve, 560, 60) + '</div>') : ''}
      ${behaviour.length ? html`<ul class="insights">${behaviour.map(([c, t]) => html`<li class="${c}">${t}</li>`)}</ul>` : ''}
      <h4>What the lesson was about</h4><p>${m.def.lesson}</p>
      <h4>The playbook</h4><ul class="playbook">${m.def.playbook.map((p) => html`<li>${p}</li>`)}</ul>
      <h4>How the board finished</h4><p class="small">${idxMove != null ? html`NEX 50 <b class="num ${tone(idxMove)}">${pct(idxMove)}</b> · ` : ''}${top.map((t) => html`${t.sym} <b class="num ${tone(t.move)}">${pct(t.move)}</b> · `)}</p>
    </div>`;
    actions = [
      { label: 'All lessons', kind: 'ghost', onClick: () => { app.session = null; location.hash = '#/lessons'; } },
      { label: 'New prices', kind: 'ghost', onClick: () => { go('#/lesson/' + m.lessonId + '?fresh=1&seed=' + Math.floor(Math.random() * 1e9)); } },
      { label: 'Try again', kind: 'primary', onClick: () => { go('#/lesson/' + m.lessonId + '?fresh=1&seed=' + m.seed); } },
    ];
  } else {
    const { move } = m.result;
    body = html`<div class="debrief">
      <div class="db-verdict ${rep.net >= 0 ? 'pass' : 'fail'}"><b>${m.replaySymbol} on ${m.replayDate}</b><span>The stock finished <b class="num ${tone(move)}">${pct(move)}</b> on the day${idxMove != null ? html`, Nifty <b class="num ${tone(idxMove)}">${pct(idxMove)}</b>` : ''}.</span></div>
      ${statLine}
      ${curve.length > 2 ? raw('<div class="db-curve">' + sparkline(curve, 560, 60) + '</div>') : ''}
      ${behaviour.length ? html`<ul class="insights">${behaviour.map(([c, t]) => html`<li class="${c}">${t}</li>`)}</ul>` : ''}
      <p class="muted small">Your closed trades are in the journal. Scroll the chart back to see your arrows against the whole day.</p></div>`;
    actions = [
      { label: 'Pick another day', kind: 'ghost', onClick: () => { app.session = null; location.hash = '#/replay'; } },
      { label: 'Journal', kind: 'ghost', onClick: () => { app.session = null; location.hash = '#/journal'; } },
      { label: 'Replay again', kind: 'primary', onClick: () => { go('#/replay/' + encodeURIComponent(m.replaySymbol) + '/' + m.replayDate + '?fresh=1'); } },
    ];
  }
  modal({ title: m.kind === 'lesson' ? 'Debrief · ' + m.title : 'Replay summary', body, actions, wide: true });
}

function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}

// ---------- router ----------
const LEGACY = { home: '#/', learn: '#/learn', scenarios: '#/lessons', news: '#/lessons', market: '#/desk' };

function parse() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  return { parts: path.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch (e) { return p; } }), params: new URLSearchParams(qs || '') };
}

let routeToken = 0;
async function route() {
  const rawHash = location.hash.slice(1);
  if (LEGACY[rawHash]) return location.replace(LEGACY[rawHash]);
  if (rawHash.startsWith('news-')) return location.replace('#/lessons');
  const token = ++routeToken;
  const { parts, params } = parse();
  const name = parts[0] || 'home';
  if (app.view) { try { app.view.destroy(); } catch (e) { console.error(e); } app.view = null; }
  const host = $('#view');
  host.innerHTML = '';
  host.className = 'view view-' + name;
  document.body.dataset.route = name;
  const navKey = { lesson: 'lessons' }[name] || name;
  $$('.nav a').forEach((a) => a.classList.toggle('on', a.dataset.route === navKey));
  const ctx = { live, session: () => app.session };
  const deskOpts = (m) => ({
    onExit: () => { location.hash = m.kind === 'lesson' ? '#/lessons' : '#/replay'; },
    onFinish: (mm) => debrief(mm),
    onRestart: () => go(m.kind === 'lesson' ? '#/lesson/' + m.lessonId + '?fresh=1&seed=' + m.seed : '#/replay/' + encodeURIComponent(m.replaySymbol) + '/' + m.replayDate + '?fresh=1'),
  });
  try {
    if (name === 'home') app.view = pages.home(host, ctx);
    else if (name === 'desk') app.view = new Desk(host, live, { symbol: parts[1] ? parts[1].toUpperCase() : store.get().lastSymbol });
    else if (name === 'lessons') app.view = pages.lessons(host, ctx);
    else if (name === 'learn') app.view = pages.learn(host, ctx);
    else if (name === 'journal') app.view = pages.journal(host, ctx);
    else if (name === 'lesson') {
      const id = parts[1] || 'first';
      const seed = parseInt(params.get('seed'), 10) || 0;
      let m = app.session;
      const fresh = params.has('fresh');
      if (fresh || !m || m.kind !== 'lesson' || m.lessonId !== id || (seed && m.seed !== seed)) { if (m) m.pause(); m = app.session = startLesson(id, seed); }
      if (fresh || seed) history.replaceState(null, '', '#/lesson/' + id + (m.seed !== hashStr(id) ? '?seed=' + m.seed : ''));
      app.view = new Desk(host, m, { ...deskOpts(m), defaultSymbol: lessonFocus(m.def) });
      if (!store.get().settings.onboarded) onboard();
    } else if (name === 'replay') {
      if (parts[1] && parts[2]) {
        const sym = parts[1].toUpperCase(), date = parts[2];
        let m = app.session;
        if (params.has('fresh') || !m || m.kind !== 'replay' || m.replaySymbol !== sym || m.replayDate !== date) {
          host.innerHTML = '<div class="loading"><div class="spin"></div><p>Loading ' + sym.replace(/[<>&]/g, '') + ' minute bars for ' + date.replace(/[<>&]/g, '') + '…</p></div>';
          const payload = await loadReplayData(sym, date);
          if (token !== routeToken) return;
          if (m) m.pause();
          m = app.session = startReplay(sym, date, payload);
          if (params.has('fresh')) history.replaceState(null, '', '#/replay/' + encodeURIComponent(sym) + '/' + date);
        }
        host.innerHTML = '';
        host.className = 'view view-session';
        app.view = new Desk(host, m, { ...deskOpts(m), symbol: sym });
      } else app.view = pages.replay(host, ctx);
    } else {
      host.innerHTML = '<section class="page-head"><h1>Nothing here.</h1><p><a href="#/">Go home</a></p></section>';
    }
  } catch (e) {
    console.error(e);
    if (token !== routeToken) return;
    host.innerHTML = '';
    set(host, html`<section class="page-head"><p class="kicker">Something went wrong</p><h1>${e.message}</h1><p><a class="btn ghost" href="#/">Home</a> <a class="btn ghost" href="#/lessons">Lessons</a> <a class="btn ghost" href="#/replay">Replay</a></p></section>`);
  }
  if (!['desk', 'lesson'].includes(name) && !(name === 'replay' && parts[2])) window.scrollTo(0, 0);
}

function lessonFocus(def) {
  if (!def) return null;
  const order = { first: 'YAMI', trap: 'ANUSHKA', results: 'SALMAN', policy: 'KANAK', pocket: 'TARA', bleed: 'KANAK' };
  return order[def.id] || null;
}

function onboard() {
  modal({
    title: 'How a lesson works',
    body: html`<ol class="steps">
      <li><b>The clock is yours.</b> Press <kbd>Space</kbd> to play or pause. Pick a speed (1× is one market minute per second).</li>
      <li><b>Headlines pause the clock.</b> Read the print, decide, place the order, then continue.</li>
      <li><b>Trade with the keys.</b> <kbd>B</kbd> buys and <kbd>S</kbd> sells the selected name. The ticket shows margin, charges and your risk before you send.</li>
      <li><b>Goals sit in the side panel</b> (the Lesson tab on a phone). The debrief at the end checks them and shows what the board did.</li></ol>
      <p class="muted small">Each lesson has its own ₹10,00,000 book. Nothing here touches your NSE desk.</p>`,
    actions: [{ label: 'Got it', kind: 'primary' }],
    onClose: () => { store.get().settings.onboarded = true; store.save(); },
  });
}

// ---------- settings ----------
function openSettings() {
  const st = store.get();
  const s = st.settings;
  const m = modal({
    title: 'Settings',
    body: html`<form class="settings">
      <label>Theme<select name="theme"><option value="auto">Match system</option><option value="dark">Dark</option><option value="light">Light</option></select></label>
      <label>Risk per trade, for the ticket’s sizing button<select name="riskPct">${[0.25, 0.5, 1, 1.5, 2].map((v) => html`<option value="${v}">${v}% of capital</option>`)}</select></label>
      <label class="chk"><input type="checkbox" name="confirmOrders"> Ask before oversized orders and market exits</label>
      <label class="chk"><input type="checkbox" name="pauseOnNews"> Pause lessons when a headline prints</label>
      <hr>
      <h4>Your data</h4>
      <p class="muted small">Everything lives in this browser. Back it up to move to another device.</p>
      <div class="row wrap"><button type="button" class="btn ghost" data-act="export">Download backup</button><label class="btn ghost file">Restore backup<input type="file" accept=".json,application/json" hidden></label><button type="button" class="btn ghost" data-act="resetlive">Reset NSE book</button><button type="button" class="btn ghost danger" data-act="wipe">Erase everything</button></div>
    </form>`,
    actions: [{ label: 'Done', kind: 'primary' }],
  });
  const f = $('form', m.el);
  f.theme.value = s.theme; f.riskPct.value = String(s.riskPct); f.confirmOrders.checked = s.confirmOrders; f.pauseOnNews.checked = s.pauseOnNews;
  f.addEventListener('change', (e) => {
    if (e.target.type === 'file') return;
    s.theme = f.theme.value; s.riskPct = +f.riskPct.value; s.confirmOrders = f.confirmOrders.checked; s.pauseOnNews = f.pauseOnNews.checked;
    if (app.session) app.session.pauseOnNews = s.pauseOnNews;
    store.save(); applyTheme();
  });
  f.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'export') downloadText('trade-backup-' + new Date().toISOString().slice(0, 10) + '.json', store.exportBackup(), 'application/json');
    if (b.dataset.act === 'resetlive' && (await confirmBox('Reset the NSE book?', 'Holdings, positions and orders on the live desk go back to ₹10,00,000. Lessons and journal stay.', 'Reset', 'sell'))) { store.resetLive(1000000); m.close(); route(); toast('Fresh ₹10,00,000 book.', 'good'); }
    if (b.dataset.act === 'wipe' && (await confirmBox('Erase everything?', 'Your NSE book, journal, notes, lesson progress and watchlists are deleted from this browser. Download a backup first if you might want them.', 'Erase', 'sell'))) {
      try { localStorage.removeItem('trade.v2'); } catch (err) { /* ignore */ }
      location.hash = '#/'; location.reload();
    }
  });
  $('input[type=file]', m.el).addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try { store.importBackup(await file.text()); toast('Backup restored.', 'good'); m.close(); applyTheme(); route(); }
    catch (err) { toast(err.message || 'That file could not be read.', 'bad', 6000); }
  });
}

// ---------- global keys ----------
document.addEventListener('keydown', (e) => {
  if (e.key !== '?' || e.ctrlKey || e.metaKey) return;
  const t = e.target;
  if (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
  if (document.querySelector('.modal-wrap')) return;
  modal({
    title: 'Keyboard',
    body: html`<dl class="keys"><dt><kbd>B</kbd> / <kbd>S</kbd></dt><dd>Buy / sell the selected name</dd><dt><kbd>/</kbd></dt><dd>Search or filter names</dd><dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Move through the watchlist</dd>
      <dt><kbd>Enter</kbd> / <kbd>Esc</kbd></dt><dd>Send / close the order ticket</dd><dt><kbd>Space</kbd></dt><dd>Play or pause a lesson or replay</dd><dt><kbd>1</kbd>–<kbd>4</kbd></dt><dd>Clock speed 1× 5× 15× 60×</dd>
      <dt><kbd>.</kbd></dt><dd>Advance one minute</dd><dt><kbd>N</kbd> / <kbd>C</kbd></dt><dd>Jump to the next headline / the close</dd><dt><kbd>?</kbd></dt><dd>This list</dd></dl>`,
  });
});

// ---------- boot ----------
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', () => store.save(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) store.save(true); });
live.start(() => (app.view && app.view.focusSymbol ? app.view.focusSymbol() : null));
route();

