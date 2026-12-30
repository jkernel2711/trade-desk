// Wrapper around TradingView lightweight-charts v4 (vendored, global LightweightCharts).
import { ema, sma, vwap, bollinger, rsi } from '../core/indicators.js';

const LW = () => window.LightweightCharts;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class PriceChart {
  constructor(host, { onClickPrice } = {}) {
    this.host = host;
    host.classList.add('pc');
    host.innerHTML = '<div class="pc-main"></div><div class="pc-rsi" hidden></div><div class="pc-legend"></div><div class="pc-empty" hidden></div>';
    this.mainEl = host.querySelector('.pc-main');
    this.rsiEl = host.querySelector('.pc-rsi');
    this.legend = host.querySelector('.pc-legend');
    this.emptyEl = host.querySelector('.pc-empty');
    this.lines = [];
    this.ind = {};
    this.overlays = {};
    this.bars = [];
    this.intraday = true;
    const { createChart, CrosshairMode } = LW();
    this.chart = createChart(this.mainEl, { autoSize: true, crosshair: { mode: CrosshairMode.Normal }, rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false, rightOffset: 6 }, handleScale: { axisPressedMouseMove: true } });
    this.candles = this.chart.addCandlestickSeries({ priceLineVisible: true });
    this.volume = this.chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    this.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
    this.rsiChart = createChart(this.rsiEl, { autoSize: true, rightPriceScale: { borderVisible: false }, timeScale: { visible: false }, handleScroll: false, handleScale: false });
    this.rsiSeries = this.rsiChart.addLineSeries({ lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r && !this.rsiEl.hidden) this.rsiChart.timeScale().setVisibleLogicalRange(r); });
    this.chart.subscribeCrosshairMove((p) => this.renderLegend(p));
    if (onClickPrice) {
      this.chart.subscribeClick((p) => {
        if (!p.point) return;
        const price = this.candles.coordinateToPrice(p.point.y);
        if (price != null) onClickPrice(price);
      });
    }
    this.applyTheme();
  }

  applyTheme() {
    const text = css('--muted'), grid = css('--grid'), bg = css('--panel');
    const up = css('--up'), down = css('--down');
    const base = { layout: { background: { color: bg }, textColor: text, fontFamily: css('--font') || 'system-ui', fontSize: 11 }, grid: { vertLines: { color: grid }, horzLines: { color: grid } } };
    this.chart.applyOptions(base);
    this.rsiChart.applyOptions(base);
    this.candles.applyOptions({ upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down });
    this.colors = { up, down, accent: css('--accent'), a2: css('--accent-2'), a3: css('--accent-3'), muted: text };
    this.rsiSeries.applyOptions({ color: css('--accent-2') });
    if (this.bars.length) this.setData(this.bars, { keepRange: true });
  }

  setIntraday(on) {
    this.intraday = on;
    this.chart.applyOptions({ timeScale: { timeVisible: on, secondsVisible: false } });
  }

  setEmpty(msg) {
    this.emptyEl.hidden = !msg;
    this.emptyEl.textContent = msg || '';
  }

  setData(bars, { fit = false, keepRange = false } = {}) {
    this.bars = bars;
    const range = keepRange ? this.chart.timeScale().getVisibleLogicalRange() : null;
    this.candles.setData(bars);
    this.volume.setData(bars.map((b) => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? this.colors.up + '55' : this.colors.down + '55' })));
    this.recalc();
    if (range) this.chart.timeScale().setVisibleLogicalRange(range);
    else if (fit) {
      const n = bars.length;
      if (n > 150) this.chart.timeScale().setVisibleLogicalRange({ from: n - 150, to: n + 5 });
      else this.chart.timeScale().fitContent();
    }
    this.setEmpty(bars.length ? '' : this.emptyMsg || 'No bars yet');
    this.renderLegend();
  }

  // Cheap path for a live tick: update/append the last bar.
  update(bars) {
    const prev = this.bars;
    if (!prev.length || bars.length < prev.length || bars.length > prev.length + 1 || (bars.length && prev.length && bars[0].time !== prev[0].time)) {
      return this.setData(bars, { fit: !prev.length });
    }
    this.bars = bars;
    const last = bars[bars.length - 1];
    if (!last) return;
    this.candles.update(last);
    this.volume.update({ time: last.time, value: last.volume || 0, color: last.close >= last.open ? this.colors.up + '55' : this.colors.down + '55' });
    if (bars.length !== prev.length || !this._lastRecalc || Date.now() - this._lastRecalc > 1000) this.recalc();
    this.setEmpty('');
    this.renderLegend();
  }

  setIndicators(cfg) {
    this.ind = { ...cfg };
    this.volume.applyOptions({ visible: !!cfg.vol });
    this.rsiEl.hidden = !cfg.rsi;
    this.recalc();
  }

  overlay(key, color, width = 1.5, style = 0) {
    if (!this.overlays[key]) this.overlays[key] = this.chart.addLineSeries({ color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    return this.overlays[key];
  }
  clearOverlay(key) {
    if (this.overlays[key]) { this.chart.removeSeries(this.overlays[key]); delete this.overlays[key]; }
  }

  recalc() {
    this._lastRecalc = Date.now();
    const b = this.bars, c = this.colors, on = this.ind;
    const pairs = [
      ['ema9', () => ema(b, 9), c.a3, 1.2],
      ['ema21', () => ema(b, 21), c.accent, 1.5],
      ['sma50', () => sma(b, 50), c.a2, 1.5],
      ['vwap', () => (this.intraday ? vwap(b) : []), '#b26bff', 1.5, 2],
    ];
    for (const [k, fn, color, w, style] of pairs) {
      if (on[k]) this.overlay(k, color, w, style || 0).setData(fn()); else this.clearOverlay(k);
    }
    if (on.bb) {
      const bb = bollinger(b, 20, 2);
      this.overlay('bbu', c.muted, 1, 2).setData(bb.up);
      this.overlay('bbl', c.muted, 1, 2).setData(bb.lo);
      this.overlay('bbm', c.muted, 1, 1).setData(bb.mid);
    } else ['bbu', 'bbl', 'bbm'].forEach((k) => this.clearOverlay(k));
    if (on.rsi) {
      this.rsiSeries.setData(rsi(b, 14));
      if (!this.rsiLines) {
        this.rsiLines = [70, 30].map((p) => this.rsiSeries.createPriceLine({ price: p, color: c.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: false }));
      }
      const r = this.chart.timeScale().getVisibleLogicalRange();
      if (r) this.rsiChart.timeScale().setVisibleLogicalRange(r);
    }
  }

  // [{price, color, title, dashed}]
  setLines(list) {
    const key = JSON.stringify(list);
    if (key === this._linesKey) return;
    this._linesKey = key;
    this.lines.forEach((l) => this.candles.removePriceLine(l));
    this.lines = list.map((l) => this.candles.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.dashed ? 2 : 0, axisLabelVisible: true, title: l.title }));
  }

  setMarkers(list) {
    const key = JSON.stringify(list);
    if (key === this._mkKey) return;
    this._mkKey = key;
    // Markers must be sorted and snapped onto existing bar times.
    const times = this.bars.map((b) => b.time);
    const snap = (t) => { let lo = 0, hi = times.length - 1, ans = times[0]; while (lo <= hi) { const m = (lo + hi) >> 1; if (times[m] <= t) { ans = times[m]; lo = m + 1; } else hi = m - 1; } return ans; };
    const ms = times.length ? list.filter((m) => m.time >= times[0]).map((m) => ({ ...m, time: snap(m.time) })).sort((a, b) => a.time - b.time) : [];
    this.candles.setMarkers(ms);
  }

  renderLegend(p) {
    const b = p && p.seriesData ? p.seriesData.get(this.candles) : this.bars[this.bars.length - 1];
    if (!b) { this.legend.innerHTML = ''; return; }
    const ch = b.close - b.open;
    const f = (n) => (n == null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    this.legend.innerHTML = `<span>O <b>${f(b.open)}</b></span><span>H <b>${f(b.high)}</b></span><span>L <b>${f(b.low)}</b></span><span>C <b class="${ch >= 0 ? 'up' : 'down'}">${f(b.close)}</b></span>`;
  }

  resize() { /* autoSize handles it */ }
  destroy() { this.chart.remove(); this.rsiChart.remove(); }
}
