// The tabs over the whole list: the summary, the invoices, the fixed expenses, the checks and the settings.
import { FIXED, LOCATIONS, MONTHS, START, TYPES, typeName } from './const.js?v=1';
import { badges, goToInvoice, labels, mark, openCompare, openFile, sourceTag } from './panel.js?v=1';
import { building, fmtDate, fold, h, money, section } from './dom.js?v=1';
import { chipList, termsCard } from './widgets.js?v=1';
import { data, note, render, ui } from './state.js?v=1';
import { picked, signed, supplierKey } from './invoices.js?v=1';
import { reread, rereadAll } from './read.js?v=1';
import { save } from './store.js?v=1';
import { withToken } from './auth.js?v=1';

export function summary(rows) {
  const counted = rows.filter((i) => i.counted);
  const total = counted.reduce((s, i) => s + (signed(i) ?? 0), 0);
  const vat = counted.reduce((s, i) => s + (i.docType === 'credit_note' ? -1 : 1) * Math.abs(i.vat ?? 0), 0);
  const by = new Map();
  for (const i of counted) {
    const c = by.get(i.category) ?? { sum: 0, count: 0, suppliers: new Set() };
    c.sum += signed(i) ?? 0; c.count++; c.suppliers.add(i.key);
    by.set(i.category, c);
  }
  const missing = rows.filter((i) => i.needsCheck || (i.waiting && !i.excluded && !i.dup && !i.early)).length;
  const types = Object.keys(TYPES).map((t) => [t, counted.filter((i) => (i.docType ?? 'tax_invoice') === t)]).filter(([, l]) => l.length);
  const coveredCount = rows.filter((i) => i.covered && !i.excluded).length;
  const noTax = counted.filter((i) => i.noTaxInvoice);
  return h('div', {},
    h('div', { class: 'stats' },
      stat('סה"כ הוצאות', money(total)), stat('מתוכן מע"מ', money(vat)), stat('מסמכים שנספרו', counted.length),
      stat('לבדיקה', missing, missing ? 'warn' : '', () => { ui.tab = 'check'; render(); }),
      noTax.length ? stat('🚩 קבלות בלי חשבונית מס', `${noTax.length} · ${money(noTax.reduce((a, i) => a + (signed(i) ?? 0), 0))}`, 'warn', () => { ui.tab = 'check'; render(); }) : null),
    h('div', { class: 'card types' },
      types.map(([t, l]) => h('button', { class: 'link', onclick: () => { ui.tab = 'list'; ui.f = { ...ui.f, type: [t], category: [] }; render(); } },
        h('span', { class: `type t-${t}` }, typeName(t)), ` ${l.length} · ${money(l.reduce((s, i) => s + (signed(i) ?? 0), 0))}`)),
      coveredCount ? h('span', { class: 'muted small' }, `· ${coveredCount} קבלות על חשבוניות שכבר קיימות לא נספרו (פירוט ב"חשבוניות" › "לא נספרו")`) : null),
    h('div', { class: 'cats' }, [...by].sort((a, b) => b[1].sum - a[1].sum).map(([name, c]) =>
      h('button', { class: 'cat', onclick: () => { ui.tab = 'list'; ui.f = { ...ui.f, category: [name] }; render(); } },
        h('div', { class: 'cat-name' }, name), h('div', { class: 'cat-sum' }, money(c.sum)),
        h('div', { class: 'muted' }, `${c.count} חשבוניות · ${c.suppliers.size} ספקים`),
        h('div', { class: 'share' }, h('div', { style: `width:${total ? Math.max(1, (c.sum / total) * 100) : 0}%` }))))));
}
export const stat = (label, value, cls = '', onclick) => h(onclick ? 'button' : 'div', { class: `stat ${cls}`, onclick }, h('div', { class: 'muted' }, label), h('div', { class: 'stat-v' }, value));

export function table(rows) {
  if (!rows.length) return h('div', { class: 'card center muted' }, 'אין חשבוניות בסינון הזה.');
  // Only what is counted adds up; documents shown beside them ("show what is not counted") do not.
  const counted = rows.filter((i) => i.counted);
  const sum = counted.reduce((s, i) => s + (signed(i) ?? 0), 0);
  // Click a column's title to sort by it; again to turn the order around.
  const SORTS = { date: (i) => i.date ?? '', supplier: (i) => i.supplierName ?? '', type: (i) => typeName(i.docType), category: (i) => i.category ?? '', total: (i) => signed(i) ?? 0 };
  const s = ui.sort ?? { by: 'date', dir: 1 };
  const get = SORTS[s.by];
  const sorted = [...rows].sort((a, b) => { const x = get(a), y = get(b); return s.dir * (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'he')); });
  const head = (title, by) => !by ? h('th', {}, title) : h('th', { class: 'sortable' + (s.by === by ? ' sorted' : ''), title: 'מיון',
    onclick: () => { ui.sort = { by, dir: s.by === by ? -s.dir : by === 'total' || by === 'date' ? -1 : 1 }; render(); } },
    title, h('span', { class: 'arrow' }, s.by === by ? (s.dir > 0 ? ' ▲' : ' ▼') : ' ↕'));
  return h('div', { class: 'card flush scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, head('תאריך', 'date'), head('ספק', 'supplier'), head('סוג', 'type'), head('על שם'), head('ח.פ / ע.מ'), head('קטגוריה', 'category'), head('סה"כ', 'total'))),
    h('tbody', {}, sorted.map(row)),
    h('tfoot', {}, h('tr', {}, h('td', { colspan: 6 }, `${counted.length} מסמכים` + (rows.length > counted.length ? ` · ועוד ${rows.length - counted.length} שלא נספרים` : '')), h('td', { class: 'num' }, money(sum))))));
}
export function row(i) {
  const m = mark(i);
  // A click on the row opens its file and details in the side panel (the links in it keep their own job).
  return h('tr', { class: ['clickable', !i.counted ? 'dim' : '', m.class].join(' ').trim(), style: m.style, 'data-file': '1', 'data-id': i.id, title: 'לחץ לפתיחה',
    onclick: (e) => { if (!e.target.closest('a, button')) openFile(i); } },
    h('td', { class: 'nowrap' }, fmtDate(i.date)),
    h('td', {}, i.supplierName, sourceTag(i),
      labels(i).filter(([t]) => t !== 'נספר בדוח').map(([t, tone]) => h('span', { class: `badge ${tone} small-badge` }, t))),
    h('td', { class: 'nowrap' }, h('span', { class: `type t-${i.docType ?? 'tax_invoice'}` }, typeName(i.docType))),
    h('td', {}, i.buyerName ?? '—'),
    h('td', { class: 'nowrap' }, i.buyerTaxId ?? '—'),
    h('td', {}, i.category, i.location ? h('span', { class: 'tag' }, i.location) : null),
    h('td', { class: 'num' }, money(signed(i))));
}

export function grid(rows) {
  const counted = rows.filter((i) => i.counted && i.date);
  const year = picked('year').filter((y) => y !== '-').sort().pop() ?? counted.map((i) => i.date.slice(0, 4)).sort().pop();
  const inYear = counted.filter((i) => i.date.startsWith(year));
  const suppliers = new Map();
  for (const i of inYear) {
    const s = suppliers.get(i.key) ?? { name: i.supplierName, category: i.category, months: Array(12).fill(null).map(() => ({ sum: 0, n: 0 })) };
    const m = s.months[+i.date.slice(5, 7) - 1];
    m.sum += signed(i) ?? 0; m.n++;
    suppliers.set(i.key, s);
  }
  const lastMonth = year === String(new Date().getFullYear()) ? new Date().getMonth() : 11;
  const firstMonth = year === START.slice(0, 4) ? +START.slice(5, 7) - 1 : 0;
  const list = [...suppliers.values()].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return h('div', {},
    h('p', { class: 'muted' }, `שנת ${year}. ספק שמגיש חשבונית ברוב החודשים ובחודש מסוים אין לו — מסומן באדום ("חסר?"). כדאי לבדוק אם החשבונית נמצאת במקום אחר ולהוסיף אותה ידנית.`),
    h('div', { class: 'card flush scroll' }, h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, 'ספק'), MONTHS.map((m, n) => h('th', { title: m }, n + 1)), h('th', {}, 'סה"כ'))),
      h('tbody', {}, list.map((s) => {
        const active = s.months.filter((m) => m.n).length;
        const regular = active >= Math.max(3, Math.ceil((lastMonth - firstMonth + 1) * 0.6));
        return h('tr', {},
          h('td', {}, h('div', {}, s.name), h('div', { class: 'muted small' }, s.category)),
          s.months.map((m, idx) => h('td', { class: m.n ? 'num' : regular && idx <= lastMonth && idx >= firstMonth ? 'miss' : 'num muted' },
            m.n ? money(Math.round(m.sum)) : regular && idx <= lastMonth && idx >= firstMonth ? 'חסר?' : '')),
          h('td', { class: 'num strong' }, money(Math.round(s.months.reduce((t, m) => t + m.sum, 0)))));
      })))));
}

/** Months from the start of the activity until this month: ['2026-06', ...]. */
export function activeMonths() {
  const out = [];
  const now = new Date().toISOString().slice(0, 7);
  for (let [y, m] = START.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= now; m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`);
  return out;
}

export function fixed(all) {
  const months = activeMonths();
  const counted = all.filter((i) => i.counted && i.date);
  const unassigned = counted.filter((i) => !i.location && ['שכירות', 'חשמל', 'מים', 'ארנונה'].includes(i.category));
  const monthsOf = (i) => {
    // A bill covers the months of its billing period; otherwise the month of its date.
    if (i.periodStart && i.periodEnd && i.periodStart <= i.periodEnd) return months.filter((m) => m >= i.periodStart.slice(0, 7) && m <= i.periodEnd.slice(0, 7));
    return [i.date.slice(0, 7)];
  };
  const label = (m) => `${MONTHS[+m.slice(5) - 1]} ${m.slice(2, 4)}`;
  const cell = (loc, item, m) => {
    const mine = counted.filter((i) => (loc == null || i.location === loc) && i.category === item);
    const dated = mine.filter((i) => i.date.slice(0, 7) === m);
    if (dated.length) return h('td', { class: 'num ok-cell', title: dated.map((i) => `${i.supplierName} ${i.number ?? ''}`).join('\n') }, money(Math.round(dated.reduce((s, i) => s + (signed(i) ?? 0), 0))));
    const coveredBy = mine.find((i) => monthsOf(i).includes(m));
    if (coveredBy) return h('td', { class: 'center muted small' }, `✓ בחשבון ${label(coveredBy.date.slice(0, 7))}`);
    // Before the first bill of this expense (the business was still being built): not missing yet.
    const first = mine.flatMap(monthsOf).sort()[0];
    if (!first || m < first) return h('td', { class: 'center muted small' }, 'עוד לא');
    return h('td', { class: 'miss' }, 'חסר');
  };
  const setLocation = (i, loc) => { Object.assign(data.invoices.find((x) => x.id === i.id), { location: loc || null }); save(); render(); };
  return h('div', {},
    h('p', { class: 'muted' }, `מאז תחילת הפעילות (${fmtDate(START)}). חשבון דו-חודשי (חשמל, מים, ארנונה) מסמן גם את החודש שהוא מכסה, לפי תקופת החיוב שבחשבון. "עוד לא" = לפני החשבון הראשון של אותה הוצאה (בתקופת השיפוץ, לפני שהחשבון עבר לשם העסק). "חסר" = אחרי שכבר התחילו להגיע חשבונות.`),
    h('div', { class: 'card flush scroll' }, h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, 'מקום'), h('th', {}, 'הוצאה'), months.map((m) => h('th', {}, label(m))))),
      h('tbody', {}, FIXED.flatMap(([loc, items]) => items.map((item, idx) =>
        h('tr', { class: idx === 0 ? 'group' : '' }, h('td', { class: 'strong' }, idx === 0 ? loc ?? 'כללי' : ''), h('td', {}, item), months.map((m) => cell(loc, item, m)))))))),
    h('div', { class: 'card' },
      h('h2', {}, `הוצאות קבועות בלי מקום (${unassigned.length})`),
      h('p', { class: 'muted' }, 'חשמל, מים וארנונה מגיעים מאותו ספק לשני המקומות, אז צריך לבחור לכל חשבון לאיזה מקום הוא שייך (בדרך כלל כתובת או מספר חוזה בחשבון). שכירות משויכת לבד לפי בעל הנכס: גילה - מחסן, אופיר - מטבח הכנות, משה - מסעדה.'),
      unassigned.length ? unassigned.map((i) => h('div', { class: 'item ' + mark(i).class, style: mark(i).style },
        h('div', {}, h('strong', {}, i.supplierName), ' · ', i.category, ' · ', fmtDate(i.date), ' · ', money(signed(i)),
          i.description ? h('div', { class: 'muted small' }, i.description) : null),
        h('div', { class: 'item-actions' },
          h('select', { onchange: (e) => setLocation(i, e.target.value) }, h('option', { value: '' }, 'בחר מקום'), LOCATIONS.map((l) => h('option', { value: l }, l))),
          i.fileName || i.driveId || i.link ? h('button', { class: 'link', 'data-file': '1', onclick: () => openFile(i) }, 'קובץ') : null))) : h('p', { class: 'muted' }, 'הכל משויך.')));
}

export function check(all, part) {
  const reasons = { link: 'קישור שלא הצלחתי להוריד', nofile: 'אין קובץ ואין קישור', locked: 'קובץ מוגן בסיסמה', error: 'הקריאה נכשלה' };
  const linkish = all.filter((i) => ['link', 'nofile'].includes(i.status) && !i.excluded);
  const need = all.filter((i) => i.needsCheck && !['link', 'nofile'].includes(i.status));
  const waiting = all.filter((i) => i.waiting && !i.excluded && !i.dup && !i.early);
  const errors = need.filter((i) => i.status === 'error' && i.fileName);
  const dups = all.filter((i) => i.dup && !i.excluded);
  const notInv = all.filter((i) => i.status === 'not' && !i.notExpense && !i.excluded && !i.deliveryNote);
  const sales = all.filter((i) => i.notExpense && !i.excluded);
  const noTax = all.filter((i) => i.noTaxInvoice);
  const reason = (i) => reasons[i.status] ?? (i.total == null ? 'חסר סכום' : !i.date ? 'חסר תאריך' : '');
  // One row: what it is, why it is here, and one button that opens the panel with the file, its details and
  // every action of this list (they are built again there, from the same list's code).
  const item = (i, extra) => {
    const rebuild = building;
    const el = h('div', { class: 'item clickable ' + mark(i).class, style: mark(i).style, 'data-file': '1', 'data-id': i.id, title: 'לחץ לפתיחה', onclick: () => openFile(i, rebuild) },
      h('div', {}, h('strong', {}, i.supplierName), ' · ', fmtDate(i.date), ' · ', money(signed(i)), sourceTag(i), h('div', { class: 'muted small' }, i.subject ?? i.fileName ?? '')),
      h('div', { class: 'item-actions' }, badges(i, [extra].flat(Infinity).filter((n) => n?.tagName === 'SPAN')),
        i.dupOf ? h('button', { class: 'link', onclick: (e) => { e.stopPropagation(); openCompare(i, i.dupOf); } }, 'השווה') : null,
        i.dupOf ? h('button', { class: 'link', onclick: (e) => { e.stopPropagation(); goToInvoice(i.dupOf); } }, 'לחשבונית המקורית ←') : null));
    el.extra = extra;
    return el;
  };
  const patch = (i, p) => { Object.assign(data.invoices.find((x) => x.id === i.id), p); save(); render(); };
  const approveSupplier = (i) => {
    const list = data.invoices.filter((x) => supplierKey(x) === i.key);
    list.forEach((x) => { x.approved = true; }); save();
    note(`${list.length} החשבוניות של ${i.supplierName} סומנו "על שם העסק" ויצאו מ"ממתינות לאישורך".`, 'ok');
  };
  if (part === 'skipped') return h('div', {},
    h('p', { class: 'muted' }, 'מסמכים שנמצאו אבל לא נספרים בהוצאות, כל אחד מהסיבה שכתובה בו. אם משהו כאן כן צריך להיספר, פתח אותו ושנה.'),
    section('כפילויות', 'אותו ספק, אותו סוג מסמך ואותו מספר כמו מסמך אחר, או שסימנת ידנית ככפילות. לא נספרות בסיכום.', dups, (i) => item(i,
      h('button', { class: 'link', onclick: () => patch(i, { keep: true, manualDup: false }) }, 'זו לא כפילות'))),
    section('קבלות על חשבוניות קיימות', 'קבלה על תשלום של חשבונית מס שכבר ברשימה (אותו ספק ואותו סכום). כדי לא לספור את ההוצאה פעמיים, הקבלה לא נספרת.',
      all.filter((i) => i.covered && !i.excluded), (i) => item(i, [h('span', { class: 'tag' }, 'על חשבונית ' + i.covered),
        h('button', { class: 'link', onclick: () => patch(i, { keep: true }) }, 'לספור בכל זאת')])),
    section('לפני תחילת הפעילות', `מסמכים מתאריך שלפני ${fmtDate(START)}. לא נספרים. אם התאריך נקרא לא נכון, תקן אותו בעריכה.`,
      all.filter((i) => i.early && !i.excluded && i.status !== 'not'), (i) => item(i, null)),
    section('סוננו כ"לא חשבונית"', 'קבצים שאינם חשבונית הוצאה: הצעת מחיר, תעודת משלוח, חשבונית שהעסק עצמו הוציא (הכנסה), או דוח סיכום של וולט. לא נספרים.', notInv, (i) => item(i, [
      i.notExpense ? h('span', { class: 'tag' }, i.notExpense) : null,
      i.fileName ? h('button', { class: 'link', onclick: (e) => { e.target.textContent = 'קורא...'; withToken(() => reread(i)).then(() => note('נקרא שוב.', 'ok')).catch((err) => note(err.message)); } }, 'קרא שוב') : null,
      h('button', { class: 'link', onclick: () => patch(i, { status: 'ok', keepAsInvoice: true }) }, 'זו כן חשבונית')])),
    h('div', { class: 'group-title' }, 'לידיעה, אין מה לעשות'),
    section('לא הוצאה של המסעדה', 'מסמכים שסימנת כלא שייכים למסעדה (פרטי, לא קשור לעסק). לא נספרים.', all.filter((i) => i.excluded), (i) => item(i, [
      h('button', { class: 'link', onclick: () => patch(i, { excluded: false }) }, 'כן של המסעדה')])),
    section('מסמכי מכירה של העסק (הכנסות)', 'חשבוניות שהעסק הוציא לפלטפורמות, ודוחות סיכום של וולט. הם לא הוצאה ולכן לא נספרים בהוצאות, ומשמשים בלשונית "הכנסות מפלטפורמות". מופיעים כאן רק כדי שאפשר יהיה לתקן מסמך שסווג כך בטעות.', sales, (i) => item(i, [
      h('span', { class: 'tag' }, i.notExpense),
      h('button', { class: 'link', onclick: () => patch(i, { keepAsInvoice: true }) }, 'זו בעצם הוצאה')])));
  // Only what still waits for you: a list with nothing in it is not shown.
  const todo = [
    section('הוחזרו לבדיקה', 'חשבוניות שהחזרת לבדיקה. הן לא נספרות עד שתסמן שטופלו.', all.filter((i) => i.recheck && !i.excluded), (i) => item(i, [
      h('span', { class: 'tag warn' }, i.recheckWhy || 'הוחזרה לבדיקה'),
      h('button', { class: 'link', onclick: () => patch(i, { recheck: false, recheckWhy: null }) }, 'טופל, לספור')])),
    section('🚩 קבלות בלי חשבונית מס', 'קבלות שנספרות בהוצאות, אבל אין כאן חשבונית מס עליהן: אי אפשר לקזז מהן מע"מ או להכיר בהן במס. בקש מהספק חשבונית מס ותוסיף אותה (הקבלה תצא לבד מהספירה). ארנונה לא מגיעה עם חשבונית מס, אז היא לא כאן.', noTax, (i) => item(i, [
      h('span', { class: 'tag warn' }, 'אין חשבונית מס'),
      h('button', { class: 'link', onclick: () => patch(i, { receiptOk: true }) }, 'תקין בלי חשבונית (ספק פטור)')])),
    section('ממתינות לאישורך', 'חשבוניות שחסר בהן פרט חובה: ספק, ח.פ של הספק, מספר, תאריך, סכום, או שם העסק כלקוח. לא נספרות עד שתשלים או תאשר.', waiting, (i) => item(i, [
      i.buyer !== 'ok' ? h('span', { class: 'tag warn' }, i.buyer === 'unknown' ? 'לא כתוב שם לקוח' : 'על שם: ' + [i.buyerName, i.buyerTaxId].filter(Boolean).join(' ')) : null,
      i.missing.some((c) => c.id !== 'buyer') ? h('span', { class: 'tag warn' }, 'חסר: ' + i.missing.filter((c) => c.id !== 'buyer').map((c) => c.name).join(', ')) : null,
      h('button', { class: 'link', 'data-tip': 'החשבונית הזאת בלבד: היא של המסעדה ונכונה, גם אם חסר בה פרט. היא תיספר בדוח.', onclick: () => patch(i, { approved: true }) }, 'אשר'),
      i.buyer === 'ok' ? null : h('button', { class: 'link', 'data-tip': `כל החשבוניות שכבר יש כאן מהספק הזה (${i.supplierName}) מאושרות כשל המסעדה ונספרות בדוח, גם אם לא כתוב בהן שם העסק. חשבונית חדשה ממנו בעתיד תצטרך אישור משלה.`, onclick: () => approveSupplier(i) }, 'אשר את כל הספק'),
      h('button', { class: 'link', onclick: () => patch(i, { excluded: true }) }, 'לא הוצאה של המסעדה')])),
    section('קישורים שלא ירדו ומיילים חשודים', 'מיילים שמדברים על חשבונית, אבל הקישור לא הוריד קובץ או שאין בהם קובץ בכלל. פתח את הקישור או את המייל, הורד את החשבונית והוסף אותה ידנית (+ הוסף חשבונית), ואז סמן "לא לספור" על השורה הזו.',
      linkish, (i) => item(i, [h('span', { class: 'tag warn' }, reasons[i.status]),
        i.link ? h('a', { class: 'link', href: i.link, target: '_blank', rel: 'noopener' }, 'פתח קישור') : null,
        h('button', { class: 'link', onclick: () => patch(i, { excluded: true }) }, 'טופל / לא רלוונטי')])),
    errors.length ? h('div', { class: 'toolbar' }, h('button', { class: 'primary', disabled: !!ui.busy, onclick: () => rereadAll(errors) }, `קרא שוב את כל מה שנכשל (${errors.length})`)) : null,
    section('צריך השלמה', 'חשבוניות שחסר בהן סכום או תאריך. פתח את הקובץ, ותקן בעריכה.', need, (i) => item(i, [
      h('span', { class: 'tag warn' }, reason(i)),
      i.status === 'error' && i.fileName ? h('button', { class: 'link', onclick: () => reread(i).then(render).catch((e) => note(e.message)) }, 'קרא שוב') : null]))].filter((el) => el && !(el.tagName === 'DETAILS' && !el.querySelector('.item')));
  // At the bottom, folded: the suppliers still shown by their legal name, to give each a short one.
  const sups = new Map();
  for (const i of all.filter(activeSupplierDoc)) if (!data.supplierAlias?.[i.key] && !sups.has(i.key)) sups.set(i.key, { key: i.key, legal: i.legalName, n: all.filter((x) => x.key === i.key).length, docs: all.filter((x) => x.key === i.key) });
  const setAlias = (key, v) => { data.supplierAlias ??= {}; if (v.trim()) data.supplierAlias[key] = v.trim(); else delete data.supplierAlias[key]; save(); render(); };
  const unnamed = sups.size ? fold('unnamedSuppliers', `ספקים שמחכים לשם קצר (${sups.size})`,
    h('p', { class: 'muted' }, 'ספקים שמוצגים עדיין בשם הרשמי מהחשבונית. שם קצר יוצג במקומו בכל האפליקציה (הרשימה המלאה בהגדרות).'),
    [...sups.values()].sort((a, b) => b.n - a.n).map((x) => h('div', { class: 'item' },
      h('div', {}, x.legal, h('span', { class: 'muted small' }, ` · ${x.n} מסמכים`), docLink(x.docs)),
      h('input', { type: 'text', placeholder: 'שם קצר', onchange: (e) => setAlias(x.key, e.target.value) })))) : null;
  return h('div', {}, todo.length ? todo : h('div', { class: 'card center' }, h('p', {}, '✓ אין חשבוניות לבדיקה, הכול טופל.')), unnamed);
}
/** The settings: whose name the invoices must carry, the suppliers' short names, the agreements. */
export function settings(all) {
  const b = data.business ?? {};
  const list = (s) => s.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
  return h('div', {},
    fold('business', 'על שם מי החשבוניות צריכות להיות',
      h('p', { class: 'muted' }, 'חשבונית נחשבת על שם העסק אם כתוב בה כלקוח "קניבר", אחד השמות כאן, או אחד המספרים כאן. הפרטים נשמרים רק אצלך ב-Drive, לא בקוד של האתר.'),
      chipList('שמות', 'names', 'שם או צורת כתיבה נוספת, למשל: קני בר', (v) => v.trim()),
      chipList('ח.פ / ע.מ', 'ids', 'מספר, ספרות בלבד', (v) => v.replace(/\D/g, ''), 'numeric')),
    supplierNames(all),
    agreements());
}
export function agreements() {
  const list = Object.keys(data.supplierTerms ?? {});
  return fold('terms', `הסכמים עם ספקים (${list.length})`,
    h('p', { class: 'muted' }, 'התנאים העיקריים מההסכמים החתומים שנמצאו במייל. העמלות לפני מע"מ, אלא אם כתוב אחרת.'),
    list.length ? list.map((k) => termsCard(k, data.supplierAlias?.[k])) : h('p', { class: 'muted' }, 'אין.'));
}
// A supplier worth a short name: one with a document that counts, or waits for the owner (to approve, complete or
// check), or a delivery note. One whose only documents are not counted (a duplicate, not an expense, not an invoice)
// is not asked about.
export const activeSupplierDoc = (i) => !i.excluded && !i.dup && (i.counted || i.waiting || i.needsCheck || i.noTaxInvoice || i.recheck || (i.docType === 'delivery_note' && !i.error));
/** A link to a supplier's document (the latest one that counts or waits, else the latest), opening it in the panel. */
export function docLink(docs) {
  const d = [...docs].sort((a, b) => activeSupplierDoc(b) - activeSupplierDoc(a) || (b.date ?? '').localeCompare(a.date ?? ''))[0];
  if (!d) return null;
  return h('button', { class: 'link small doc-link', 'data-file': '1', title: 'פתח את החשבונית', onclick: () => openFile(d) },
    `📄 ${typeName(d.docType)}${d.date ? ' · ' + fmtDate(d.date) : ''}${d.total != null ? ' · ' + money(signed(d)) : ''}`);
}
export function supplierNames(all) {
  const list = new Map();
  const active = new Set(all.filter(activeSupplierDoc).map((i) => i.key));
  for (const i of all) {
    if (!active.has(i.key) && !data.supplierAlias?.[i.key]) continue;
    if (!list.has(i.key)) list.set(i.key, { key: i.key, legal: i.legalName, n: 0, first: 0, docs: [] });
    const s = list.get(i.key);
    s.n++;
    s.docs.push(i);
    if (i.added) s.first = s.first ? Math.min(s.first, i.added) : i.added;
  }
  // The suppliers seen and put away: the ones with a short name when this list began; a new one stays out, marked
  // new, until put away by hand. A supplier with no short name stays out always.
  if (!data.supplierSeen) { data.supplierSeen = {}; for (const k of Object.keys(data.supplierAlias ?? {})) data.supplierSeen[k] = true; save(); }
  const isNew = (s) => !data.supplierSeen[s.key];
  const set = (key, v) => { data.supplierAlias ??= {}; if (v.trim()) data.supplierAlias[key] = v.trim(); else delete data.supplierAlias[key]; save(); render(); };
  const putAway = (keys) => { for (const k of keys) data.supplierSeen[k] = true; save(); render(); };
  const row = (s, top) => h('div', { class: 'item' + (top && isNew(s) ? ' new-sup' : '') },
    h('div', {}, top && isNew(s) ? h('span', { class: 'tag new' }, 'חדש') : null, s.legal, h('span', { class: 'muted small' }, ` · ${s.n} מסמכים`),
      top ? docLink(s.docs) : null),
    h('div', { class: 'item-actions' },
      h('input', { type: 'text', value: data.supplierAlias?.[s.key] ?? '', placeholder: 'שם קצר', onchange: (e) => set(s.key, e.target.value) }),
      top && data.supplierAlias?.[s.key] ? h('button', { class: 'link small', title: 'להעביר לרשימה הממוזערת', onclick: () => putAway([s.key]) }, 'מזער') : null));
  const all_ = [...list.values()];
  const top = all_.filter((s) => isNew(s) || !data.supplierAlias?.[s.key])
    .sort((a, b) => isNew(b) - isNew(a) || (isNew(a) ? b.first - a.first : a.legal.localeCompare(b.legal, 'he')));
  const rest = all_.filter((s) => !top.includes(s)).sort((a, b) => a.legal.localeCompare(b.legal, 'he'));
  const ready = top.filter((s) => data.supplierAlias?.[s.key]).map((s) => s.key);
  const det = (key, open, cls, title, ...body) => h('details', { class: 'fold ' + cls, open: ui.open?.[key] ?? open, ontoggle: (e) => { (ui.open ??= {})[key] = e.target.open; } }, h('summary', {}, title), ...body);
  // One section, folded, with two folded inside it: the suppliers with a short name, and the new ones and the ones
  // with no short name yet.
  return det('names', false, 'card names-box', h('h2', {}, `שמות הספקים באפליקציה (${list.size})`),
    h('p', { class: 'muted' }, 'שם קצר שיוצג במקום השם הרשמי. השם הרשמי נשמר, ובייצוא לאקסל מופיע השם הרשמי.'),
    det('namesNamed', false, 'names-sub', h('h3', {}, `ספקים עם שם באפליקציה (${rest.length})`), rest.map((s) => row(s, false))),
    det('namesTop', false, 'names-sub', h('h3', {}, `ספקים חדשים ובלי שם קצר (${top.length})`),
      h('div', { class: 'names-tools' }, h('span', { class: 'muted small' }, 'ספק חדש נשאר כאן, מודגש, עד שתמזער אותו. ספק בלי שם קצר נשאר כאן תמיד.'),
        ready.length > 1 ? h('button', { class: 'link small', onclick: () => putAway(ready) }, `מזער את כל מי שקיבל שם (${ready.length})`) : null),
      top.length ? top.map((s) => row(s, true)) : h('p', { class: 'muted small' }, 'אין.')));
}
