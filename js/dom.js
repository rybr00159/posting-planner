// Tiny DOM helpers. Data never goes through innerHTML: elements and textContent only.
const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('div', {class:'x', onclick: fn, aria:{label:'..'}, dataset:{}}, ...children) */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'aria') for (const [a, av] of Object.entries(v)) el.setAttribute('aria-' + a, String(av));
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function replace(el, ...children) { clear(el); append(el, children); return el; }

const ICONS = {
  close: 'M6 6l12 12M18 6L6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  check: 'M5 12.5l4.5 4.5L19 7',
  cross: 'M6 6l12 12M18 6L6 18',
  play: 'M8 5v14l11-7z',
  dot: 'M12 12h.01',
};
/** Small inline stroke icon. */
export function icon(name, size = 20) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
  s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'icon');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', ICONS[name] || ICONS.dot);
  p.setAttribute('fill', name === 'play' ? 'currentColor' : 'none');
  p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '2');
  p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
  s.append(p);
  return s;
}

/** Only https links from data are followed. */
export function safeHttps(url) { return typeof url === 'string' && /^https:\/\//i.test(url) ? url : null; }

/** An external link element (or plain text when the URL is not https). */
export function link(url, label, cls) {
  const u = safeHttps(url);
  if (!u) return h('span', { class: cls }, label);
  return h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', class: cls }, label);
}

/** Elements that can take focus inside a container (for focus traps). */
export function focusables(root) {
  return [...root.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select,textarea,summary,[tabindex]:not([tabindex="-1"])')]
    .filter((e) => e.offsetParent !== null || e === document.activeElement);
}

/** Trap Tab inside root while it is open. Returns a function that removes the trap. */
export function trapFocus(root) {
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const f = focusables(root);
    if (!f.length) return;
    const first = f[0]; const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  root.addEventListener('keydown', onKey);
  return () => root.removeEventListener('keydown', onKey);
}

/** Copy text at once, inside a click. Unlike navigator.clipboard it finishes before the page
 * loses focus, so it can be combined with a link that opens another tab. Returns success. */
export function copyNow(text) {
  const back = document.activeElement;
  const t = h('textarea', { class: 'offscreen', readonly: true, 'aria-hidden': 'true', tabindex: '-1' });
  t.value = text;
  document.body.append(t);
  t.select(); t.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* reported to the caller */ }
  t.remove();
  back?.focus?.({ preventScroll: true });
  return ok;
}
