// Journal statistics over closed round trips.

export function stats(rows) {
  const n = rows.length;
  const wins = rows.filter((r) => r.net > 0);
  const losses = rows.filter((r) => r.net <= 0);
  const sum = (a, k = 'net') => a.reduce((s, r) => s + r[k], 0);
  const grossWin = sum(wins);
  const grossLoss = -sum(losses);
  let peak = 0, cum = 0, maxDD = 0, streak = 0, worstStreak = 0;
  const curve = [];
  const sorted = [...rows].sort((a, b) => a.closedAt - b.closedAt);
  for (const r of sorted) {
    cum += r.net;
    peak = Math.max(peak, cum);
    maxDD = Math.max(maxDD, peak - cum);
    streak = r.net <= 0 ? streak + 1 : 0;
    worstStreak = Math.max(worstStreak, streak);
    curve.push({ t: r.closedAt, v: cum });
  }
  const holdMins = rows.map((r) => (r.closedAt - r.openedAt) / 60).filter((x) => x >= 0);
  return {
    n, wins: wins.length, losses: losses.length,
    winRate: n ? (wins.length / n) * 100 : 0,
    net: sum(rows), gross: sum(rows, 'gross'), charges: sum(rows, 'charges'),
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? -grossLoss / losses.length : 0,
    best: n ? Math.max(...rows.map((r) => r.net)) : 0,
    worst: n ? Math.min(...rows.map((r) => r.net)) : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : wins.length ? Infinity : 0,
    expectancy: n ? sum(rows) / n : 0,
    maxDrawdown: maxDD, worstStreak,
    protectedPct: n ? (rows.filter((r) => r.protected).length / n) * 100 : 0,
    avgHoldMin: holdMins.length ? holdMins.reduce((a, b) => a + b, 0) / holdMins.length : 0,
    chargesShareOfGross: grossWin > 0 ? (sum(rows, 'charges') / grossWin) * 100 : 0,
    curve,
  };
}

export function bySymbol(rows) {
  const map = {};
  for (const r of rows) {
    const m = (map[r.symbol] = map[r.symbol] || { symbol: r.symbol, n: 0, net: 0, wins: 0 });
    m.n++; m.net += r.net; if (r.net > 0) m.wins++;
  }
  return Object.values(map).sort((a, b) => b.net - a.net);
}

// Plain-language observations a coach would make.
export function insights(rows, s = stats(rows)) {
  const out = [];
  if (!rows.length) return out;
  if (s.n >= 5 && s.avgLoss && Math.abs(s.avgLoss) > s.avgWin * 1.5) out.push({ tone: 'bad', text: 'Your average loss (' + Math.abs(s.avgLoss).toFixed(0) + ') is much bigger than your average win (' + s.avgWin.toFixed(0) + '). Cutting losers sooner matters more than finding better entries.' });
  if (s.n >= 5 && s.protectedPct < 50) out.push({ tone: 'bad', text: 'Only ' + s.protectedPct.toFixed(0) + '% of your trades had a stop-loss order. Add one when you enter (the ticket can attach it for you).' });
  if (s.chargesShareOfGross > 25) out.push({ tone: 'warn', text: 'Charges ate ' + s.chargesShareOfGross.toFixed(0) + '% of your gross profits. Fewer, larger-conviction trades keep more of it.' });
  if (s.worstStreak >= 4) out.push({ tone: 'warn', text: 'You had ' + s.worstStreak + ' losses in a row. A daily loss limit (stop trading after 2–3) protects you from revenge trades.' });
  if (s.n >= 5 && s.winRate >= 55 && s.net > 0) out.push({ tone: 'good', text: 'Win rate ' + s.winRate.toFixed(0) + '% with a positive total. Keep sizes consistent so one loss cannot erase a week.' });
  if (s.n >= 5 && s.profitFactor > 1.5 && isFinite(s.profitFactor)) out.push({ tone: 'good', text: 'Profit factor ' + s.profitFactor.toFixed(2) + ': winners pay for losers comfortably.' });
  if (s.n < 5) out.push({ tone: 'info', text: 'Close a few more trades to get meaningful statistics. Five is a start, thirty is a sample.' });
  return out;
}

export function toCsv(rows) {
  const head = ['closed_at', 'opened_at', 'mode', 'symbol', 'product', 'direction', 'qty', 'entry', 'exit', 'gross', 'charges', 'net', 'had_stop', 'note'];
  const iso = (t) => new Date(t * 1000).toISOString();
  const esc = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : v);
  return [head.join(',')].concat(rows.map((r) => [iso(r.closedAt), iso(r.openedAt), r.mode, r.symbol, r.product, r.dir, r.qty, r.entry, r.exit, r.gross, r.charges, r.net, r.protected ? 'yes' : 'no', r.note || ''].map(esc).join(','))).join('\n');
}
