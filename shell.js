// The page itself: the header, the filters, the progress bar, and which tab is drawn.
import { CATEGORY_NAMES, LOCATIONS, MONTHS, TYPES, typeName } from './const.js?v=1';
import { CONFIG } from './config.js?v=3';
import { SESSION, afterSignIn, data, note, render, tokenFresh, ui } from './state.js?v=1';
import { SOURCES, compareView, sourceKind, sourceName, viewer } from './panel.js?v=1';
import { check, fixed, grid, settings, summary, table } from './tabs.js?v=1';
import { dialog, importZip, newInvoice } from './dialog.js?v=1';
import { fmtDate, h, norm } from './dom.js?v=1';
import { inPeriod, pass, picked, signed, view } from './invoices.js?v=1';
import { income } from './income.js?v=1';
import { loadDrive } from './store.js?v=1';
import { openOnly } from './widgets.js?v=1';
import { productsTab, suppliers } from './suppliers.js?v=1';
import { renew, signIn } from './auth.js?v=1';
import { scan } from './read.js?v=1';

// ------------------------------------------------------------------------------------------------
// Export

export function exportCsv(rows) {
  const cols = ['תאריך', 'ספק', 'ח.פ/ע.מ', 'מספר חשבונית', 'סוג', 'קטגוריה', 'מקום', 'לפני מע"מ', 'מע"מ', 'סה"כ', 'מקור', 'נושא המייל'];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map((i) => [fmtDate(i.date), i.legalName, i.taxId, i.number, typeName(i.docType), i.category, i.location ?? '', i.beforeVat, i.vat, signed(i),
    sourceName(i), i.subject].map(cell).join(','));
  const blob = new Blob(['﻿' + [cols.map(cell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `קניבר-חשבוניות-${picked('year').filter((y) => y !== '-').join('+') || 'הכל'}.csv` });
  a.click();
}

// ------------------------------------------------------------------------------------------------
// Rendering

export const root = document.getElementById('app');
export function drawPage() {
  const all = view();
  const rows = all.filter(inPeriod);
  const searching = document.activeElement?.id === 'search';
  root.replaceChildren(...[
    header(all),
    ui.message ? h('div', { class: `msg ${ui.message.kind}` }, ui.message.text, h('button', { class: 'x', onclick: () => { ui.message = null; render(); } }, '×')) : null,
    ui.busy ? progress() : null,
    elsewhere(),
    !ui.token ? signInCard() : null,
    ...(data.invoices.length ? [['list', 'check', 'skipped', 'suppliers', 'grid'].includes(ui.tab) ? subTabs(all) : null, ['suppliers', 'products', 'settings', 'skipped'].includes(ui.tab) ? null : filters(all), body(rows, all)] : [ui.token && !ui.busy ? h('div', { class: 'card center' }, h('p', {}, 'עדיין אין חשבוניות. לחץ "סרוק את המייל" כדי למצוא את כל החשבוניות במייל.')) : null]),
    ui.dialog ? dialog() : null,
    ui.viewer ? viewer() : null,
    ui.compare ? compareView() : null,
  ].filter(Boolean));
  document.body.classList.toggle('viewing', !!ui.viewer);
  document.body.classList.toggle('viewing-big', !!ui.viewer?.big);
  if (searching) { const s = document.getElementById('search'); s?.focus(); s?.setSelectionRange(s.value.length, s.value.length); }
}

/** When the data was last read from Drive (where the phone's imports arrive), and a refresh. An old sign-in can't
 *  read Drive until it is renewed, which the click on it does. */
export function syncState() {
  const min = ui.synced ? Math.floor((Date.now() - ui.synced) / 60000) : null;
  const stale = ui.stale || !tokenFresh();
  const text = stale ? 'לא מתעדכן: לחץ לרענון' : min == null ? 'רענן' : min < 1 ? 'עודכן עכשיו' : `עודכן לפני ${min} דק'`;
  return h('button', { class: 'sync' + (stale ? ' stale' : ''), disabled: !!ui.busy, title: 'קורא שוב את הנתונים מ-Drive (כולל מה שנוסף בטלפון)',
    onclick: async () => { try { if (stale) await renew(); await loadDrive(); render(); } catch (e) { note(e.message); } } }, '⟳ ', text);
}
export function header(all) {
  const check = all.filter((i) => i.needsCheck || i.noTaxInvoice || (i.recheck && !i.excluded) || (i.waiting && !i.excluded && !i.dup && !i.early)).length;
  return h('header', {},
    h('div', { class: 'title' }, h('h1', {}, 'ניהול קניבר'), ui.email ? h('span', { class: 'muted' }, ui.email) : null, ui.token ? syncState() : null),
    // Adding invoices, one menu: the email scan, one invoice by hand, a WhatsApp chat export.
    ui.token ? h('details', { class: 'add-menu' },
      h('summary', { class: 'primary' }, '＋ הוספת חשבוניות'),
      h('div', { class: 'add-menu-list' },
        h('button', { disabled: !!ui.busy, onclick: (e) => { e.target.closest('details').open = false; scan(); } }, h('b', {}, data.lastScan ? 'סרוק מיילים חדשים' : 'סרוק את המייל'),
          h('span', { class: 'muted small' }, data.lastScan ? 'נסרק לאחרונה ' + new Date(data.lastScan).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'חשבוניות וקבלות מהמייל')),
        h('button', { onclick: (e) => { e.target.closest('details').open = false; ui.dialog = { inv: newInvoice() }; render(); } }, h('b', {}, 'הוספה ידנית'), h('span', { class: 'muted small' }, 'קובץ או צילום של חשבונית אחת')),
        h('label', { class: 'menu-item' }, h('b', {}, "ייבוא צ'אט מווטסאפ"), h('span', { class: 'muted small' }, 'קובץ zip שיוצא מווטסאפ עם המדיה. קבצים שכבר יובאו מדלגים עליהם'),
          h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: (e) => { e.target.closest('details').open = false; importZip([...e.target.files]); } })))) : null,
    data.invoices.length ? h('nav', {},
      [['summary', 'סיכום לפי קטגוריה'], ['fixed', 'הוצאות קבועות'], ['list', ['חשבוניות', check ? h('span', { class: 'tab-badge', title: 'חשבוניות לבדיקה' }, check) : null]], ['income', 'פלטפורמות'], ['suppliers', 'ספקים'], ['products', 'מוצרים'], ['settings', '⚙ הגדרות']]
        .map(([id, label]) => h('button', { class: ui.tab === id || (id === 'list' && ['check', 'skipped'].includes(ui.tab)) || (id === 'suppliers' && ui.tab === 'grid') ? 'tab on' : 'tab', onclick: () => { if (ui.tab !== id) Object.assign(ui, { supProduct: null, supPick: null, supMeasure: null, supSel: null }); ui.tab = id; render(); } }, label))) : null,
  );
}

export function signInCard() {
  return h('div', { class: 'card center' },
    h('p', {}, `התחבר עם חשבון Google של המסעדה (${CONFIG.expectedEmail}).`),
    h('p', { class: 'muted' }, 'האתר רק קורא מיילים (לא שולח ולא מוחק), ושומר את הסיכום בתיקייה "קניבר - חשבוניות" ב-Drive.'),
    h('button', { class: 'primary', onclick: () => signIn().then(() => { ui.stale = false; return afterSignIn(); }).catch((e) => note(e.message)) }, 'התחברות עם Google'));
}

export const fmtAgo = (min) => min < 60 ? `לפני ${min} דק'` : min < 1440 ? `לפני ${Math.round(min / 60)} שעות` : `לפני ${Math.round(min / 1440)} ימים`;
/** An import running on another device (the phone, with a WhatsApp export): its progress, from the data in Drive. */
export function elsewhere() {
  const m = data.importing;
  if (!m || m.by === SESSION || ui.busy || Date.now() - m.at > 7 * 86400000) return null;
  const pct = m.total ? Math.round((m.done / m.total) * 100) : 0, ago = Math.round((Date.now() - m.at) / 60000);
  // No word from it for a few minutes (a file takes seconds, a slow-down wait a minute): the app there was closed.
  if (ago >= 4) return h('div', { class: 'card elsewhere' },
    h('div', {}, `⏸ הייבוא מווטסאפ ${m.device}${m.chat ? ` (${m.chat})` : ''} נעצר אחרי ${m.done} מתוך ${m.total}`),
    m.total ? h('div', { class: 'bar' }, h('div', { style: `width:${pct}%` })) : null,
    h('div', { class: 'muted small' }, `כנראה האפליקציה שם נסגרה (${fmtAgo(ago)}). הקבצים שנשארו מחכים שם, והייבוא ימשיך כשתפתח אותה שוב.`));
  return h('div', { class: 'card elsewhere' },
    h('div', {}, `📱 מייבא מווטסאפ ${m.device}${m.chat ? ` (${m.chat})` : ''} — ${m.done} מתוך ${m.total}`),
    m.total ? h('div', { class: 'bar' }, h('div', { style: `width:${pct}%` })) : null,
    h('div', { class: 'muted small' }, (ago < 1 ? 'עודכן עכשיו' : `עודכן לפני ${ago} דק'`) + ' · החשבוניות מופיעות כאן תוך דקה מרגע שנקראו'));
}
// The steps of a WhatsApp import, from sharing the file to the data in Drive.
export const WA_STEPS = ['קבלת הקובץ ששיתפת', 'פתיחת הזיפ', 'מציאת התמונות וקבצי ה-PDF שאפשר שיהיו חשבוניות', 'כל קובץ בתורו: קריאה, שמירה ב-Drive והוספה לרשימה', 'סיום'];
export function progress() {
  const b = ui.busy;
  if (b.steps) {
    const pct = b.total ? Math.round((b.done / b.total) * 100) : 0;
    return h('div', { class: 'card import-steps' },
      h('div', { class: 'strong' }, b.text),
      h('ol', { class: 'steps' }, WA_STEPS.map((t, n) => {
        const state = n < b.steps.at ? 'done' : n === b.steps.at ? 'active' : 'todo';
        const detail = n === 3 && b.steps.at === 3 && b.total ? [`קובץ ${Math.min(b.done + 1, b.total)} מתוך ${b.total}${b.phase ? ': ' + b.phase : ''}`, b.last ? `הקודם: ${b.last}` : ''].filter(Boolean).join(' · ') : b.steps.notes?.[n] ?? '';
        return h('li', { class: state }, h('span', { class: 'step-mark' }, state === 'done' ? '✓' : String(n + 1)),
          h('div', {}, h('div', { class: 'step-title' }, t), detail ? h('div', { class: 'muted small' }, detail) : null,
            n === 3 && state === 'active' && b.total ? h('div', { class: 'bar' }, h('div', { style: `width:${pct}%` })) : null));
      })),
      h('div', { class: 'muted small' }, b.hint ?? ''));
  }
  const pct = b.total ? Math.round((b.done / b.total) * 100) : 0;
  return h('div', { class: 'card' },
    h('div', {}, b.text, b.total ? ` — ${b.done} מתוך ${b.total}` : ''),
    b.total ? h('div', { class: 'bar' }, h('div', { style: `width:${pct}%` })) : null,
    b.wait ? h('div', { class: 'muted' }, `Gmail ביקש להאט, ממתין ${b.wait} שניות...`) : null,
    h('div', { class: 'muted' }, b.hint ?? 'אפשר להשאיר את הדף פתוח. אם נסגר, הסריקה תמשיך מאיפה שעצרה.'));
}

export function filters(all) {
  const years = [...new Set(all.map((i) => i.date?.slice(0, 4)).filter(Boolean))].sort().reverse();
  const list = ui.tab === 'list', dated = !['suppliers', 'products'].includes(ui.tab); // the suppliers pages have their own dates
  const on = (dated && (picked('year').length || picked('month').length)) || (list && (['category', 'location', 'type', 'source'].some((k) => picked(k).length) || ui.hiddenSuppliers?.length || ui.search || ui.showAll));
  const clear = () => { ui.f = {}; ui.hiddenSuppliers = []; ui.search = ''; ui.showAll = false; render(); };
  return h('div', { class: 'filters' },
    dated ? multiFilter('year', 'כל השנים', 'שנים', years.map((y) => [y, y])) : null,
    dated ? multiFilter('month', 'כל החודשים', 'חודשים', MONTHS.map((m, i) => [String(i + 1).padStart(2, '0'), m])) : null,
    list ? multiFilter('category', 'כל הקטגוריות', 'קטגוריות', CATEGORY_NAMES.map((c) => [c, c])) : null,
    list ? multiFilter('location', 'כל המקומות', 'מקומות', [...LOCATIONS.map((l) => [l, l]), ['none', 'ללא מקום']]) : null,
    list ? multiFilter('type', 'כל סוגי המסמכים', 'סוגים', Object.entries(TYPES)) : null,
    list ? multiFilter('source', 'כל המקורות', 'מקורות', SOURCES) : null,
    list ? supplierFilter(all) : null,
    list ? h('input', { id: 'search', type: 'search', class: ui.search ? 'on' : null, placeholder: 'חיפוש ספק / מספר', value: ui.search, oninput: (e) => { ui.search = e.target.value; clearTimeout(filters.t); filters.t = setTimeout(render, 300); } }) : null,
    list ? h('label', { class: 'check show-all' + (ui.showAll ? ' on' : '') }, h('input', { type: 'checkbox', checked: !!ui.showAll, onchange: (e) => { ui.showAll = e.target.checked; render(); } }), 'הצג גם מה שלא נספר') : null,
    on ? h('button', { class: 'clear-filters', onclick: clear, title: 'מבטל את כל הסינונים' }, '✕ נקה סינון') : null,
    h('button', { onclick: () => exportCsv(all.filter((i) => i.counted && inPeriod(i))) }, 'ייצוא לאקסל (CSV)'));
}

/** A filter of many choices: a list with a checkbox each, all ticked at first (no filter). Picked values are kept in
 *  ui.f[key]; a filter that leaves anything out is colored, so it is clear it is on. */
export function multiFilter(key, allLabel, noun, options) {
  const sel = picked(key);
  const eff = new Set(sel.length ? sel : options.map(([v]) => v));
  const set = (vals) => { ui.f = { ...ui.f, [key]: vals.length === options.length ? [] : vals.length ? vals : ['-'] }; render(); };
  const toggle = (v, ticked) => { if (ticked) eff.add(v); else eff.delete(v); set(options.map(([o]) => o).filter((o) => eff.has(o))); };
  const shown = options.filter(([v]) => eff.has(v));
  const label = !sel.length ? allLabel : !shown.length ? 'אף אחד' : shown.length === 1 ? shown[0][1] : shown.length <= 2 ? shown.map((o) => o[1]).join(', ') : `${shown.length} ${noun} מתוך ${options.length}`;
  return h('details', { class: 'multi' + (sel.length ? ' on' : ''), open: ui.multiOpen === key, ontoggle: (e) => { if (e.target.open) openOnly(e.target, key); else if (ui.multiOpen === key) ui.multiOpen = null; } },
    h('summary', {}, label),
    h('div', { class: 'multi-list' },
      h('div', { class: 'multi-tools' },
        h('button', { class: 'link', onclick: () => set(options.map(([v]) => v)) }, 'בחר הכל'),
        h('button', { class: 'link', onclick: () => set([]) }, 'נקה')),
      options.map(([v, l]) => h('label', {}, h('input', { type: 'checkbox', checked: eff.has(v), onchange: (e) => toggle(v, e.target.checked) }), l))));
}

/** A dropdown of the suppliers with a checkbox each, all ticked at first: untick to hide a supplier. */
export function supplierFilter(all) {
  const hidden = new Set(ui.hiddenSuppliers ?? []);
  const list = new Map();
  for (const i of all) if (i.counted && !list.has(i.key)) list.set(i.key, i.supplierName);
  const sorted = [...list].sort((a, b) => a[1].localeCompare(b[1], 'he'));
  const set = (keys) => { ui.hiddenSuppliers = [...keys]; render(); };
  const toggle = (k, on) => { if (on) hidden.delete(k); else hidden.add(k); set(hidden); };
  const shown = sorted.filter(([k]) => !hidden.has(k));
  const label = shown.length === sorted.length ? 'כל הספקים' : !shown.length ? 'אף ספק' : shown.length === 1 ? shown[0][1] : `${shown.length} מתוך ${sorted.length} ספקים`;
  return h('details', { class: 'multi' + (hidden.size ? ' on' : ''), open: ui.multiOpen === 'supplier', ontoggle: (e) => { if (e.target.open) openOnly(e.target, 'supplier'); else if (ui.multiOpen === 'supplier') ui.multiOpen = null; } },
    h('summary', {}, label),
    h('div', { class: 'multi-list' },
      h('div', { class: 'multi-tools' },
        h('button', { class: 'link', onclick: () => set([]) }, 'בחר הכל'),
        h('button', { class: 'link', onclick: () => set(sorted.map(([k]) => k)) }, 'נקה')),
      sorted.map(([k, name]) => h('label', {}, h('input', { type: 'checkbox', checked: !hidden.has(k), onchange: (e) => toggle(k, e.target.checked) }), name))));
}
// All the invoices: the ones done (first, the default) and the ones to check, two tabs inside it.
export function subTabs(all) {
  const n = all.filter((i) => i.needsCheck || i.noTaxInvoice || (i.recheck && !i.excluded) || (i.waiting && !i.excluded && !i.dup && !i.early)).length;
  const skipped = all.filter((i) => i.excluded || (i.dup || i.covered || (i.early && i.status !== 'not') || i.notExpense || (i.status === 'not' && !i.deliveryNote))).length;
  const tab = (id, label, ...more) => h('button', { class: ui.tab === id ? 'on' : '', onclick: () => { ui.tab = id; render(); } }, label, ...more);
  // The suppliers: each supplier's page (first, the default) and the table of suppliers by month.
  if (['suppliers', 'grid'].includes(ui.tab)) return h('div', { class: 'sub-tabs', role: 'tablist' }, tab('suppliers', 'ספקים'), tab('grid', 'ספקים לפי חודש'));
  return h('div', { class: 'sub-tabs', role: 'tablist' },
    h('button', { class: 'st-done' + (ui.tab === 'list' ? ' on' : ''), title: 'חשבוניות שנספרות בדוח', onclick: () => { ui.tab = 'list'; render(); } }, h('span', { class: 'st-ico' }, '✓'), 'טופלו'),
    h('button', { class: 'st-check' + (ui.tab === 'check' ? ' on' : ''), title: 'מחכות לפעולה שלך', onclick: () => { ui.tab = 'check'; render(); } }, h('span', { class: 'st-ico' }, '!'), 'לבדיקה', n ? h('span', { class: 'tab-badge' }, n) : null),
    h('button', { class: 'st-skip' + (ui.tab === 'skipped' ? ' on' : ''), title: 'כפילויות, קבלות על חשבוניות קיימות, מסמכים שאינם חשבונית הוצאה ומסמכי מכירה', onclick: () => { ui.tab = 'skipped'; render(); } }, h('span', { class: 'st-ico' }, '–'), 'לא נספרו', h('span', { class: 'tab-count' }, skipped)));
}
export function body(rows, all) {
  if (ui.tab === 'summary') return summary(rows);
  if (ui.tab === 'grid') return grid(rows);
  if (ui.tab === 'fixed') return fixed(all);
  if (ui.tab === 'check') return check(all, 'check');
  if (ui.tab === 'skipped') return check(all, 'skipped');
  if (ui.tab === 'settings') return settings(all);
  if (ui.tab === 'income') return income(rows);
  if (ui.tab === 'suppliers') return suppliers(all);
  if (ui.tab === 'products') return productsTab(all);
  const q = norm(ui.search);
  return table(rows.filter((i) => (i.counted || ui.showAll) && pass('category', i.category) && pass('type', i.docType ?? 'tax_invoice') &&
    pass('location', i.location ?? 'none') && pass('source', sourceKind(i)) && !(ui.hiddenSuppliers ?? []).includes(i.key) &&
    (!q || norm(i.supplierName).includes(q) || norm(i.legalName).includes(q) || norm(i.number).includes(q) || norm(i.subject).includes(q))));
}

