// Safe HTML templating: html`<b>${userText}</b>` escapes every value; nest html`` or raw() for markup.

export class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = s => new Raw(String(s ?? ''));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = v =>
  v == null || v === false ? '' : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(esc).join('') : String(v).replace(/[&<>"']/g, c => ESC[c]);

export const html = (strings, ...vals) => raw(strings.reduce((out, s, i) => out + esc(vals[i - 1]) + s));

/** Delegated events that survive re-renders inside root: on(el, 'click', '[data-act=save]', (e, target) => …) */
export function on(root, type, selector, fn) {
  root.addEventListener(type, e => {
    const t = e.target.closest?.(selector);
    if (t && root.contains(t)) fn(e, t);
  });
}

/** Renders into el and returns el (for chaining). */
export const mount = (el, content) => { el.innerHTML = esc(content); return el; };
