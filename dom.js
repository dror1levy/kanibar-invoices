// Making elements, formatting numbers and dates, and the small shared bits of layout.
import { MONTH_SHORT } from './const.js?v=1';
import { ui } from './state.js?v=1';

// ------------------------------------------------------------------------------------------------
// Helpers

export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
};
export const money = (n) => (n == null ? '—' : '₪' + n.toLocaleString('he-IL', { minimumFractionDigits: 0, maximumFractionDigits: 2 }));
export const fmtDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
export const norm = (s) => String(s ?? '').toLowerCase().replace(/["'״׳.,()\-–]/g, ' ').replace(/\b(בע\s*מ|ltd|inc)\b/g, '').replace(/\s+/g, ' ').trim();
export const has = (s, w) => String(s ?? '').toLowerCase().includes(w.toLowerCase());
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const fromName = (from) => (/^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? from ?? '').trim();

export function base64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export async function sha256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
// A negative number keeps its minus on the left in the right-to-left page (the mark before it).
export const fmtQty = (n) => (n == null ? '—' : (n < 0 ? '‎' : '') + n.toLocaleString('he-IL', { maximumFractionDigits: Math.abs(n) < 10 ? 2 : 1 }));
export const perUnit = (unit) => (unit === "יח'" ? 'ליחידה' : 'ל' + unit);
export const monthLabel = (m) => `${MONTH_SHORT[+m.slice(5) - 1]} ${m.slice(2, 4)}`;
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) { if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v); }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
};

/** A part of the check page that opens and closes; all closed at first, and each stays as you left it. */
export const fold = (key, title, ...body) => h('details', { class: 'card fold' + (['business', 'names', 'terms'].includes(key) ? ' settings' : ''), open: !!ui.open?.[key], ontoggle: (e) => { (ui.open ??= {})[key] = e.target.open; } },
  h('summary', {}, h('h2', {}, title)), ...body);
export const section = (title, hint, items, fn) => fold(title, `${title} (${items.length})`, h('p', { class: 'muted' }, hint),
  items.length ? items.map((i) => { building = () => fn(i).extra; const el = fn(i); building = null; return el; }) : h('p', { class: 'muted' }, 'אין.'));
/** While a list row is built: how to build its actions again, for the panel. */
export let building = null;

