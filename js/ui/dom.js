// Tiny DOM helpers.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Tagged template that escapes interpolations unless wrapped with raw().
const RAW = Symbol('raw');
export const raw = (s) => ({ [RAW]: true, s: String(s) });
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((str, i) => {
    out += str;
    if (i < vals.length) out += render(vals[i]);
  });
  return raw(out);
}
function render(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(render).join('');
  if (v && v[RAW]) return v.s;
  return esc(v);
}
export function set(el, content) {
  if (!el) return;
  const s = content && content[RAW] ? content.s : esc(content);
  if (el.__last !== s) { el.innerHTML = s; el.__last = s; }
}

// ---- toast ----
let toastHost;
export function toast(msg, kind = 'info', ms = 3800) {
  if (!toastHost) { toastHost = document.createElement('div'); toastHost.className = 'toasts'; document.body.appendChild(toastHost); }
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = msg && msg[RAW] ? msg.s : esc(msg);
  toastHost.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, ms);
}

// ---- modal ----
export function modal({ title, body, actions = [], wide = false, onClose, dismissable = true }) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <header><h2></h2>${dismissable ? '<button class="icon-btn x" aria-label="Close">✕</button>' : ''}</header>
    <div class="modal-body"></div><footer></footer></div>`;
  wrap.querySelector('h2').textContent = title || '';
  const bodyEl = wrap.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body && body[RAW]) bodyEl.innerHTML = body.s; else if (body) bodyEl.appendChild(body);
  const foot = wrap.querySelector('footer');
  const close = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey, true); onClose && onClose(v); };
  actions.forEach((a) => {
    const b = document.createElement('button');
    b.className = 'btn ' + (a.kind || '');
    b.textContent = a.label;
    b.onclick = () => { const r = a.onClick ? a.onClick(wrap) : undefined; if (r !== false) close(a.value); };
    foot.appendChild(b);
  });
  if (!actions.length) foot.remove();
  const onKey = (e) => { if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  if (dismissable) {
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('.x').onclick = () => close();
  }
  document.body.appendChild(wrap);
  return { el: wrap, close };
}

export function confirmBox(title, text, okLabel = 'OK', kind = 'primary') {
  return new Promise((resolve) => {
    modal({ title, body: html`<p>${text}</p>`, actions: [{ label: 'Cancel', value: false }, { label: okLabel, kind, value: true }], onClose: (v) => resolve(!!v) });
  });
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function rafThrottle(fn) {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fn(); });
  };
}

// Little inline SVG sparkline for watchlists and cards.
export function sparkline(values, w = 64, h = 20) {
  if (!values || values.length < 2) return '';
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => ((i / (values.length - 1)) * w).toFixed(1) + ',' + (h - ((v - lo) / span) * (h - 2) - 1).toFixed(1)).join(' ');
  const cls = values[values.length - 1] >= values[0] ? 'up' : 'down';
  return `<svg class="spark ${cls}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`;
}
