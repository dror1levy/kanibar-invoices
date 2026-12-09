// The small shared controls: a field edited in place, the supplier box, a chip list, the agreement card, the filter lists.
import { data, render, ui } from './state.js?v=1';
import { emailUrl, view } from './invoices.js?v=1';
import { fmtDate, h } from './dom.js?v=1';
import { save } from './store.js?v=1';

// An open filter list closes on a click outside it.
/** One filter list open at a time: opening one closes the others. */
export function openOnly(el, key) {
  ui.multiOpen = key;
  document.querySelectorAll('details.multi[open]').forEach((d) => { if (d !== el) d.open = false; });
}
// A click anywhere outside the open list closes it.
document.addEventListener('click', (e) => {
  if (e.target.closest('.multi')) return;
  const open = document.querySelectorAll('details.multi[open]');
  open.forEach((d) => { d.open = false; });
  if (ui.multiOpen) { ui.multiOpen = null; if (!open.length) render(); }
});

/**
 * One list of the business's details (its names, or its numbers): each one a chip with ×, removed after a
 * confirmation, and one empty box to add another (Enter or the button).
 */
export function chipList(label, field, placeholder, clean, inputmode) {
  const items = data.business?.[field] ?? [];
  const put = (list) => { data.business = { ...(data.business ?? {}), [field]: list }; save(); render(); };
  const add = (input) => { const v = clean(input.value); if (!v) return; if (!items.includes(v)) put([...items, v]); else input.value = ''; };
  const box = h('input', { type: 'text', placeholder, inputmode, onkeydown: (e) => { if (e.key === 'Enter') add(e.target); } });
  return h('div', { class: 'chip-field' },
    h('div', { class: 'chip-label' }, label),
    h('div', { class: 'chips' },
      field === 'names' ? h('span', { class: 'chip fixed', title: 'תמיד נבדק' }, 'קניבר') : null,
      items.map((v) => h('span', { class: 'chip' }, v,
        h('button', { class: 'x', title: 'הסר', onclick: () => { if (confirm(`להסיר את "${v}" מהרשימה?`)) put(items.filter((x) => x !== v)); } }, '×'))),
      h('span', { class: 'chip-add' }, box, h('button', { class: 'small', onclick: () => add(box) }, 'הוסף'))));
}
/** A short name for each supplier, shown everywhere in the app; the legal name stays in the data and the CSV. */
/**
 * A supplier's agreement, as kept in Drive (data.supplierTerms[key]): what was signed, when, and its main terms.
 * Shown in the file panel of its invoices, beside its platform income, and all together in the settings.
 */
export function termsCard(key, name) {
  const t = data.supplierTerms?.[key];
  if (!t) return null;
  return h('div', { class: 'terms' },
    h('div', { class: 'terms-head' }, h('strong', {}, t.title || 'הסכם'), name ? ' · ' + name : null,
      t.signed ? h('span', { class: 'muted small' }, ' · נחתם ' + fmtDate(t.signed)) : null,
      t.emailId ? h('a', { class: 'link small', href: emailUrl({ emailId: t.emailId }), target: '_blank' }, 'ההסכם במייל') : null),
    h('dl', {}, (t.terms ?? []).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    t.notes?.length ? h('ul', { class: 'terms-notes' }, t.notes.map((n) => h('li', {}, n))) : null);
}
/**
 * The supplier box of the edit form, completing from the suppliers there are (shown by their short name too). One
 * picked fills its tax id when the form has none, so the invoice joins that supplier.
 */
export function supplierOptions() {
  const sups = new Map();
  const taxOf = new Map(); // a supplier's tax id, from any of its invoices that has one
  for (const i of view()) if (i.taxId && !taxOf.has(i.key)) taxOf.set(i.key, i.taxId);
  for (const i of view()) if (i.legalName && i.legalName !== 'ספק לא זוהה' && !sups.has(i.legalName)) sups.set(i.legalName, { name: i.legalName, alias: data.supplierAlias?.[i.key], taxId: i.taxId ?? taxOf.get(i.key) });
  const list = h('datalist', { id: 'supplier-names' }, [...sups.values()].sort((a, b) => (a.alias ?? a.name).localeCompare(b.alias ?? b.name, 'he'))
    .map((x) => h('option', { value: x.name }, x.alias && x.alias !== x.name ? x.alias : null)));
  return { sups, list };
}
export function supplierField(f) {
  const { sups, list } = supplierOptions();
  const pick = (v) => {
    f.supplier = v;
    const s = sups.get(v.trim());
    if (s?.taxId && !f.taxId) { f.taxId = s.taxId; render(); }
  };
  return h('label', {}, 'ספק', h('input', { type: 'text', value: f.supplier, list: 'supplier-names', autocomplete: 'off', oninput: (e) => { f.supplier = e.target.value; }, onchange: (e) => pick(e.target.value) }), list);
}
/**
 * A value of the open invoice edited in place: the pencil opens a box, the small ✓ keeps it (Enter too), × or Esc
 * leaves it as it was.
 */
export function inlineEdit(id, shown, value, save, opts = {}) {
  const v = ui.viewer;
  if (v.editing !== id) return h('span', { class: 'inline-edit' }, shown,
    h('button', { class: 'edit-name', title: opts.title ?? 'עריכה מהירה', onclick: (e) => { e.stopPropagation(); v.editing = id; render(); const el = document.getElementById('ie-' + id); el?.focus(); el?.select(); } }, '✎'));
  const box = h('input', { type: 'text', id: 'ie-' + id, value: value ?? '', list: opts.list, autocomplete: 'off', placeholder: opts.placeholder,
    onkeydown: (e) => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') cancel(); } });
  const ok = () => { v.editing = null; save(box.value.trim()); };
  const cancel = () => { v.editing = null; render(); };
  return h('span', { class: 'inline-edit editing', onclick: (e) => e.stopPropagation() }, box,
    h('button', { class: 'ie-ok', title: 'שמור', onclick: ok }, '✓'), h('button', { class: 'ie-cancel', title: 'ביטול', onclick: cancel }, '×'), opts.extra ?? null);
}
