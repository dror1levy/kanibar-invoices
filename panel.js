// The file panel: one invoice with its file, its details and its product lines, and the compare view.
import { CATEGORY_NAMES, TYPES, UNCOUNTED_TYPES, VAT_RATE, typeName } from './const.js?v=1';
import { CREDIT_HOW, emailUrl, linkCredit, productLines, productRaw, signed, supplierKey, view } from './invoices.js?v=1';
import { addDays, fmtDate, fmtQty, h, money } from './dom.js?v=1';
import { data, note, render, ui } from './state.js?v=1';
import { inlineEdit, supplierOptions, termsCard } from './widgets.js?v=1';
import { invoiceFile, readItems, reread } from './read.js?v=1';
import { mimeType } from './gmail.js?v=3';
import { save } from './store.js?v=1';
import { withToken } from './auth.js?v=1';

/** Shows the invoice's file in the side panel. */
export async function openFile(inv, actions = null, ids = null) {
  if (ui.viewer?.url) URL.revokeObjectURL(ui.viewer.url);
  // The list it was opened from, in its order on screen, so the panel can step to the next and the previous one.
  if (!ids) {
    const el = document.querySelector(`[data-file][data-id="${CSS.escape(String(inv.id))}"]`);
    ids = el ? [...el.parentElement.children].filter((c) => c.dataset.file && c.dataset.id).map((c) => c.dataset.id) : [];
  }
  ui.viewer = { inv, actions, ids, title: `${inv.supplierName ?? inv.supplier ?? ''} · ${fmtDate(inv.date)}`, loading: true, big: false };
  if (!inv.fileName && !inv.driveId && !inv.link) { Object.assign(ui.viewer, { loading: false, error: 'אין קובץ למסמך הזה.' }); return render(); }
  render();
  try {
    const { bytes, type } = await withToken(() => invoiceFile(inv));
    if (ui.viewer?.inv !== inv) return;
    Object.assign(ui.viewer, { loading: false, type, url: URL.createObjectURL(new Blob([bytes], { type })) });
  } catch (e) { if (ui.viewer?.inv === inv) Object.assign(ui.viewer, { loading: false, error: e.message }); }
  render();
  // The file of a link that had not downloaded is now in Drive: read it, so the invoice gets its details.
  const stored = data.invoices.find((x) => x.id === inv.id);
  if (stored?.status === 'link' && stored.driveId) {
    note('הקובץ ירד ונשמר. קורא את החשבונית...', 'ok');
    withToken(() => reread(stored)).then(() => note('הקובץ ירד, נשמר ב-Drive ונקרא.', 'ok')).catch((err) => note('הקובץ נשמר, אבל הקריאה נכשלה: ' + err.message));
  }
}
/** A duplicate and the document it repeats, side by side, each with what was read from it. */
export async function openCompare(dupe, originalId) {
  const original = view().find((x) => x.id === originalId);
  if (!original) return note('החשבונית המקורית כבר לא ברשימה.');
  closeCompare();
  ui.compare = { panes: [{ inv: dupe, label: 'הכפילות', loading: true }, { inv: original, label: 'המקורית', loading: true }] };
  render();
  await Promise.all(ui.compare.panes.map(async (p) => {
    try {
      if (!p.inv.fileName && !p.inv.driveId && !p.inv.link) throw new Error('אין קובץ למסמך הזה.');
      const { bytes, type } = await withToken(() => invoiceFile(p.inv));
      Object.assign(p, { loading: false, type, url: URL.createObjectURL(new Blob([bytes], { type })) });
    } catch (e) { Object.assign(p, { loading: false, error: e.message }); }
    render();
  }));
}
export function closeCompare() {
  ui.compare?.panes.forEach((p) => p.url && URL.revokeObjectURL(p.url));
  ui.compare = null;
  render();
}
export function compareView() {
  const [a, b] = ui.compare.panes;
  const now = (p) => view().find((x) => x.id === p.inv.id) ?? p.inv;
  // The details that tell two documents apart; the ones that differ are marked.
  const rows = [['ספק', (i) => i.legalName], ['ח.פ / ע.מ', (i) => i.taxId], ['סוג', (i) => typeName(i.docType)], ['מספר', (i) => i.number],
    ['תאריך', (i) => fmtDate(i.date)], ['סה"כ', (i) => (i.total != null ? money(signed(i)) : '—')], ['קובץ', (i) => i.fileName], ['מקור', (i) => sourceName(i)]];
  const [ca, cb] = [now(a), now(b)];
  const pane = (p, cur) => h('div', { class: 'cmp-pane' },
    h('div', { class: 'cmp-head' }, h('strong', {}, p.label), ' · ', cur.supplierName,
      cur.emailId ? h('a', { class: 'link', href: emailUrl(cur), target: '_blank' }, 'מייל') : null,
      p.url ? h('a', { class: 'link', href: p.url, target: '_blank' }, 'פתח בלשונית') : null),
    p.loading ? h('p', { class: 'muted center' }, 'טוען…')
      : p.error ? h('p', { class: 'warn-text center' }, p.error)
      : p.type?.startsWith('image/') ? h('img', { src: p.url }) : h('iframe', { src: p.url + '#navpanes=0&view=FitH' }));
  return h('div', { class: 'compare', onclick: (e) => { if (e.target.classList.contains('compare')) closeCompare(); } },
    h('div', { class: 'cmp-box' },
      h('div', { class: 'cmp-bar' }, h('strong', {}, 'השוואת כפילות'),
        h('span', {},
          h('button', { onclick: () => { Object.assign(data.invoices.find((x) => x.id === ca.id), { keep: true, manualDup: false }); save(); closeCompare(); } }, 'זו לא כפילות'),
          h('button', { class: 'primary', onclick: closeCompare }, 'זו כפילות, סגור'),
          h('button', { class: 'x', onclick: closeCompare }, '×'))),
      h('table', { class: 'cmp-table' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, a.label), h('th', {}, b.label))),
        h('tbody', {}, rows.map(([name, get]) => {
          const [x, y] = [get(ca) ?? '—', get(cb) ?? '—'];
          return h('tr', { class: String(x) !== String(y) ? 'diff' : '' }, h('th', {}, name), h('td', {}, x), h('td', {}, y));
        }))),
      h('div', { class: 'cmp-files' }, pane(a, ca), pane(b, cb))));
}
/** A credit note's invoice: which one it credits and how that was found, to change by hand. */
export function creditLinkLine(cur, stored) {
  const all = view();
  const link = linkCredit(cur, all);
  const lo = cur.date ? addDays(cur.date, -120) : '', hi = cur.date ? addDays(cur.date, 30) : '9';
  const options = all.filter((i) => i.key === cur.key && i.id !== cur.id && i.docType !== 'credit_note' && i.status === 'ok' && (!cur.date || (i.date && i.date >= lo && i.date <= hi)))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  if (link.target && !options.includes(link.target)) options.unshift(link.target);
  const set = (v) => { if (v) stored.creditFor = v; else delete stored.creditFor; save(); render(); };
  const reading = h('button', { class: 'link small', disabled: !!ui.busy || !ui.token, title: 'קורא שוב את הזיכוי, כדי למצוא את מספר החשבונית שהוא מזכה',
    onclick: async () => { ui.busy = { text: 'קורא את הזיכוי' }; render(); try { await withToken(() => readItems(stored)); save(true); } catch (e) { note(e.message); } ui.busy = null; render(); } }, 'קרא את מספר החשבונית');
  return h('div', { class: 'vi-line credit-link' },
    h('span', { class: 'muted' }, 'זיכוי על: '),
    h('select', { onchange: (e) => set(e.target.value) },
      h('option', { value: '', selected: !stored.creditFor }, link.how && link.how !== 'manual' && link.target ? `אוטומטי: ${link.target.number ?? '—'} · ${fmtDate(link.target.date)}` : 'אוטומטי: לא נמצאה'),
      options.map((i) => h('option', { value: i.id, selected: stored.creditFor === i.id }, `${i.number ?? '—'} · ${fmtDate(i.date)} · ${money(signed(i))}`)),
      h('option', { value: 'none', selected: stored.creditFor === 'none' }, 'לא שייך לחשבונית מסוימת')),
    h('span', { class: 'muted small' }, ' ', link.target ? CREDIT_HOW[link.how] : link.how === 'ambiguous' ? 'שתי חשבוניות מתאימות באותה מידה: בחר' : link.how === 'none' ? '' : 'לא נמצאה חשבונית מתאימה: הכמות יורדת בתאריך הזיכוי'),
    cur.refNumber ? h('span', { class: 'muted small' }, ` · כתוב בזיכוי: ${cur.refNumber}`) : !stored.refRead && (stored.fileName || stored.driveId) ? [' · ', reading] : null);
}
/** The product lines read from this invoice, with the owner's product names; prices including VAT. */
export function itemsCard(stored, supKey) {
  const items = stored.items;
  const readBtn = (label) => h('button', { class: 'link small', disabled: !!ui.busy || !ui.token,
    onclick: async () => { ui.busy = { text: 'קורא את פירוט המוצרים' }; render();
      try { await withToken(() => readItems(stored)); save(true); } catch (e) { note(e.message); } ui.busy = null; render(); } }, label);
  const head = (n) => h('summary', {}, 'פירוט מוצרים', n != null ? h('span', { class: 'muted small' }, ` · ${n} שורות`) : null);
  const box = (n, ...body) => h('details', { class: 'vi-items', open: ui.open?.viItems ?? true, ontoggle: (e) => { (ui.open ??= {}).viItems = e.target.open; } }, head(n), ...body);
  if (!Array.isArray(items)) return stored.fileId || stored.fileName ? box(null, h('div', { class: 'muted small' }, 'הפירוט עוד לא נקרא. ', readBtn('קרא פירוט'))) : null;
  if (!items.length) return box(0, h('div', { class: 'muted small' }, 'אין שורות מוצרים במסמך הזה. ', readBtn('קרא שוב')));
  const charges = (stored.vat ?? 0) !== 0 || (stored.docType === 'delivery_note' && stored.vat == null);
  const f = stored.itemsVat || !charges ? 1 : VAT_RATE;
  const KIND = { shipping: 'משלוח', fee: 'עמלה', discount: 'הנחה', deposit: 'פיקדון', other: 'אחר' };
  const num = (n) => n == null ? '—' : (n * f).toLocaleString('he-IL', { maximumFractionDigits: 2 });
  const sum = items.reduce((t, l) => t + (l.total ?? 0), 0) * f;
  // The owner's name for a product, as on the products page: kept for this supplier's product, on every invoice;
  // the same name as another product merges them. The name as read (the most common writing) needs none.
  let read = null;
  const setName = (raw, v) => {
    read ??= productLines(view().filter((i) => i.key === supKey)).read;
    data.productAlias ??= {}; v = v.trim();
    if (v && v !== (read.get(raw) ?? raw.slice(supKey.length + 1))) data.productAlias[raw] = v; else delete data.productAlias[raw];
    save(); render();
  };
  return box(items.length,
    h('table', { class: 'items-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'מוצר'), h('th', {}, 'כמות'), h('th', {}, 'מחיר יח׳'), h('th', {}, 'סה״כ'))),
      h('tbody', {}, items.map((l) => {
        const desc = String(l.desc ?? '').replace(/[*#]+/g, ' ').replace(/\s+/g, ' ').trim();
        const raw = productRaw(supKey, desc), alias = data.productAlias?.[raw];
        return h('tr', { class: l.kind && l.kind !== 'product' ? 'other' : '' },
          h('td', {}, !desc ? '—' : (l.kind ?? 'product') !== 'product' ? desc
            : [h('input', { class: 'item-name', type: 'text', value: alias || desc, title: 'השם שלך למוצר: יוצג בכל החשבוניות של הספק ובדף המוצרים. שם זהה למוצר אחר מאחד אותם.',
                onchange: (e) => setName(raw, e.target.value) }),
              alias && alias !== desc ? h('div', { class: 'muted small' }, 'בחשבונית: ' + desc) : null],
            l.kind && l.kind !== 'product' ? h('span', { class: 'chip small' }, KIND[l.kind] ?? l.kind) : null,
            l.sku ? h('span', { class: 'muted small' }, ` · ${l.sku}`) : null),
          h('td', {}, l.qty == null ? '—' : `${fmtQty(l.qty)} ${l.unit ?? ''}`),
          h('td', {}, num(l.price)), h('td', {}, num(l.total)));
      })),
      h('tfoot', {}, h('tr', {}, h('td', { colspan: 3 }, 'סה״כ שורות'), h('td', {}, money(Math.round(sum * 100) / 100))))),
    h('div', { class: 'muted small' }, f === 1 && charges ? 'המחירים כפי שנקראו, כולל מע״מ.' : charges ? 'המחירים כולל מע״מ (חושב מהמחיר שבחשבונית).' : 'אין מע״מ במסמך.', ' ', readBtn('קרא שוב')));
}

export function viewer() {
  const v = ui.viewer;
  const close = closeViewer;
  const toggle = () => { v.big = !v.big; render(); };
  // The image's turn, kept with the invoice (and in Drive), so it opens turned the next time too.
  const rotate = (d) => { stored.rotate = ((stored.rotate ?? 0) + d + 360) % 360; if (!stored.rotate) delete stored.rotate; v.zoom = 1; v.pan = [0, 0]; save(); render(); };
  const image = v.type?.startsWith('image/');
  // Above the file: what can be done with it (the actions of the list it was opened from, edit, the email),
  // and what the reading found in it. Always the invoice as it is now, after any change.
  const cur = view().find((x) => x.id === v.inv.id) ?? v.inv;
  const extra = [v.actions?.()].flat(Infinity).filter(Boolean);
  const tags = extra.filter((n) => n.tagName === 'SPAN');
  // Quick decisions, one click each, for any invoice; the list's own buttons that do the same are left out.
  const stored = data.invoices.find((x) => x.id === cur.id);
  const set = (p) => { Object.assign(stored, p); save(); render(); };
  // Switches only for the decisions about counting it, each with a fixed name and a clear on / off state. Whose name
  // it carries is not a switch: it follows from the customer read and the business's names (the "על שם" row).
  const quick = [
    ['הוצאה של המסעדה', !cur.excluded && !cur.notExpense, (on) => set(on && cur.notExpense ? { keepAsInvoice: true, excluded: false } : { excluded: !on })],
    ['כפילות', !!cur.dup, (on) => set(on ? { manualDup: true } : { manualDup: false, keep: true })],
    cur.docType === 'receipt' && cur.counted && cur.category !== 'ארנונה' ? ['קבלה בלי חשבונית מס, וזה תקין', !!stored.receiptOk, (on) => set({ receiptOk: on }), 'למשל ספק פטור ממע"מ. אחרת: בקש מהספק חשבונית מס.'] : null,
    cur.covered || (stored.keep && stored.docType === 'receipt') ? ['קבלה על חשבונית קיימת', !!cur.covered, (on) => set({ keep: !on })] : null,
  ].filter(Boolean);
  // Set aside to look at again (a question for the supplier, a total to check): not counted until marked as handled.
  const recheck = () => {
    if (stored.recheck) return set({ recheck: false, recheckWhy: null });
    const why = prompt('למה להחזיר לבדיקה? (לא חובה)', stored.recheckWhy ?? '');
    if (why !== null) set({ recheck: true, recheckWhy: why.trim() || null });
  };
  const rereadButton = stored.fileName || stored.driveId ? h('button', { title: 'קורא את הקובץ שוב עם Gemini ומעדכן את מה שלא נערך ידנית', onclick: (e) => { e.target.textContent = 'קורא...'; withToken(() => reread(stored)).then(() => note('נקרא שוב.', 'ok')).catch((err) => note(err.message)); } }, 'קרא שוב') : null;
  const same = ['אשר', 'לא לספור', 'לא הוצאה של המסעדה', 'זו לא כפילות', 'לספור בכל זאת', 'זו כן חשבונית', 'קרא שוב', 'טופל / לא רלוונטי', 'פתח קישור'];
  // The list's approve buttons: the "על שם" row has its own.
  const buttons = extra.filter((n) => n.tagName !== 'SPAN' && !same.includes(n.textContent) && !n.textContent.startsWith('אשר'));
  // The select sets this invoice only; the button beside it sets the supplier's default, which never overrides an invoice's own.
  const setCategory = (c) => { stored.category = c; save(); render(); };
  const supplierCount = data.invoices.filter((x) => supplierKey(x) === cur.key).length;
  const setSupplierCategory = () => {
    if (!confirm(`לקבוע "${cur.category}" כקטגוריה של כל החשבוניות של ${cur.supplierName}?\nחשבוניות של הספק שקבעת להן קטגוריה בנפרד לא ישתנו.`)) return;
    data.supplierCategory[cur.key] = cur.category; stored.category = null; save(); note(`הקטגוריה של ${cur.supplierName} היא עכשיו ${cur.category}.`, 'ok');
  };
  // Where each value or decision came from: [text, by hand?]. Shown on hover, by a small mark beside it.
  const field = (...keys) => {
    const at = Math.max(0, ...keys.map((k) => stored.edited?.[k] ?? 0));
    return stored.source === 'manual' ? ['הוזן ידנית כשהחשבונית נוספה', true]
      : at ? [`נערך ידנית (${new Date(at).toLocaleDateString('he-IL')})`, true] : ['נקרא אוטומטית מהקובץ', false];
  };
  const from = {
    supplier: data.supplierAlias?.[cur.key] ? [`שם שקבעת בהגדרות. השם בחשבונית: ${cur.legalName}`, true] : field('supplier'),
    total: field('total', 'vat'), type: field('docType'), date: field('date'), buyer: field('buyerName', 'buyerTaxId'), period: field('periodStart', 'periodEnd'),
    category: stored.category ? ['נקבעה ידנית לחשבונית הזאת', true] : data.supplierCategory[cur.key] ? ['נקבעה ידנית לכל החשבוניות של הספק', true]
      : ['זיהוי אוטומטי לפי מה שכתוב בחשבונית', false],
    location: stored.location ? ['נקבע ידנית לחשבונית הזאת', true] : data.supplierLocation?.[cur.key] ? ['נקבע ידנית לכל החשבוניות של הספק', true]
      : ['אוטומטי', false],
    'סוג': stored.edited?.status || stored.edited?.docType ? ['נבחר ידנית', true] : stored.keepAsInvoice ? ['סומן ידנית כחשבונית', true] : stored.source === 'manual' ? ['הוזן ידנית כשהחשבונית נוספה', true]
      : cur.notExpense ? [`זיהוי אוטומטי: ${cur.notExpense}`, false] : ['זיהוי אוטומטי מהקריאה', false],
    'הוצאה של המסעדה': stored.excluded ? ['סומן ידנית כלא הוצאה של המסעדה', true] : cur.notExpense ? [`זיהוי אוטומטי: ${cur.notExpense}`, false] : ['ברירת מחדל: כל חשבונית היא הוצאה של המסעדה', false],
    'על שם העסק': stored.approved ? ['אושר ידנית', true] : stored.source === 'manual' ? ['נוספה ידנית, ולכן נחשבת על שם העסק', true]
      : cur.buyer === 'ok' ? ['זיהוי אוטומטי: שם או מספר של העסק נמצא בחשבונית', false] : ['זיהוי אוטומטי: לא נמצא בחשבונית שם או מספר של העסק', false],
    'כפילות': stored.manualDup ? ['סומן ידנית ככפילות', true] : stored.keep && !cur.dup ? ['סומן ידנית כלא כפילות', true]
      : cur.dup ? ['זיהוי אוטומטי: אותו מספר, או אותו ספק, תאריך וסכום, כמו מסמך אחר', false] : ['זיהוי אוטומטי: לא נמצא מסמך זהה', false],
    'קבלה על חשבונית קיימת': stored.keep ? ['סומן ידנית לספור בכל זאת', true] : ['זיהוי אוטומטי: חשבונית מס של אותו ספק ובאותו סכום', false],
  };
  const src = (what) => from[what] ? h('span', { class: 'src' + (from[what][1] ? ' manual' : ''), 'data-tip': from[what][0], onclick: (e) => e.preventDefault() }, from[what][1] ? '✎' : 'i') : null;
  // The document's kind, one list: the tax document types, a delivery note, or not an invoice at all.
  // A delivery note, a payment request and "not an invoice" are not counted.
  const kind = cur.status === 'not' && !UNCOUNTED_TYPES.includes(cur.docType) ? 'not' : cur.docType ?? 'tax_invoice';
  const setKind = (k) => {
    const edited = { ...stored.edited, docType: Date.now(), status: Date.now() };
    if (k === 'not') set({ status: 'not', keepAsInvoice: false, edited });
    else if (UNCOUNTED_TYPES.includes(k)) set({ docType: k, status: 'not', keepAsInvoice: false, edited });
    else set({ docType: k, status: 'ok', keepAsInvoice: stored.keepAsInvoice || stored.status === 'not', edited });
  };
  const kindSelect = h('select', { onchange: (e) => setKind(e.target.value) },
    [...Object.entries(TYPES), ['not', 'לא חשבונית']].map(([k, n]) => h('option', { value: k, selected: k === kind }, n)));
  const buyer = [cur.buyerName, cur.buyerTaxId].filter(Boolean).join(' · ');
  const period = cur.periodStart || cur.periodEnd ? `${fmtDate(cur.periodStart)} – ${fmtDate(cur.periodEnd)}` : null;
  // Whose name it carries: the customer read (edited in place), and when it is not the business, a way to say the
  // name is one of the business's (kept in the settings, for every invoice).
  const addOurs = () => {
    const name = cur.buyerName?.trim(), id = cur.buyerTaxId?.replace(/\D/g, '');
    const b = data.business ?? {};
    data.business = name ? { ...b, names: [...new Set([...(b.names ?? []), name])] } : { ...b, ids: [...new Set([...(b.ids ?? []), id])] };
    save(); render(); note(`"${name || id}" נוסף לפרטי העסק בהגדרות. כל החשבוניות עליו נחשבות עכשיו על שם העסק.`, 'ok');
  };
  // The checks of the details it must carry: a mark beside each one in the table, and all of them together with the
  // approval above it. The marks are a help to decide: the owner approves an invoice whatever they say.
  const checked = cur.status === 'ok' && !cur.notExpense && stored.source !== 'manual';
  const check = (id) => cur.checks?.find((c) => c.id === id);
  const mark = (id) => {
    const c = check(id);
    if (!checked || !c) return null;
    return h('span', { class: 'ck ' + (c.ok ? 'ok' : c.must ? 'bad' : 'soft'), title: c.ok ? 'תקין' : c.why ?? 'חסר' }, c.ok ? '✓' : c.must ? '✗' : '!');
  };
  const editField = (id, value, shown, clean, title) => inlineEdit(id, shown ?? (value ? String(value) : h('span', { class: 'warn-text' }, 'חסר')), value, (val) => {
    const v = clean(val);
    if ((v ?? '') === String(stored[id] ?? '')) return render();
    set({ [id]: v || null, edited: { ...stored.edited, [id]: Date.now() } });
  }, { title });
  const buyerRow = h('div', { class: 'vi-buyer' },
    inlineEdit('buyerName', buyer || h('span', { class: 'muted' }, 'לא כתוב בחשבונית'), stored.buyerName, (val) => {
      if (val === (stored.buyerName ?? '')) return render();
      set({ buyerName: val || null, edited: { ...stored.edited, buyerName: Date.now() } });
    }, { title: 'תיקון שם הלקוח בחשבונית', placeholder: 'השם שכתוב כלקוח' }), mark('buyer'),
    checked && !check('buyer')?.ok && buyer ? h('button', { class: 'mini', title: 'מוסיף אותו לפרטי העסק בהגדרות, וכל חשבונית שכתוב בה ייחשב על שם העסק', onclick: addOurs },
      `"${cur.buyerName || cur.buyerTaxId}" הוא של העסק`) : null);
  const musts = (cur.checks ?? []).filter((c) => c.must);
  const failed = musts.filter((c) => !c.ok);
  const checkCard = checked ? h('div', { class: 'vi-check' + (stored.approved ? ' approved' : failed.length ? ' open' : ' ok') },
    h('div', { class: 'vi-check-head' },
      stored.approved ? [h('b', {}, '✓ אושרה ידנית'), failed.length ? h('span', { class: 'muted small' }, ` (חסר: ${failed.map((c) => c.name).join(', ')})`) : null,
        h('button', { class: 'link small', onclick: () => set({ approved: false }) }, 'בטל אישור')]
      : failed.length ? [h('b', {}, `חסרים ${failed.length} פרטי חובה`), h('span', { class: 'muted small' }, ' · לא נספרת עד שתשלים או תאשר'),
        h('button', { class: 'mini primary', title: 'החשבונית הזאת בלבד: היא של המסעדה ונכונה, גם אם חסר בה פרט. היא תיספר בדוח.', onclick: () => set({ approved: true }) }, 'אשר בכל זאת')]
      : h('b', {}, '✓ כל פרטי החובה תקינים')),
    h('div', { class: 'vi-check-list' }, (cur.checks ?? []).map((c) => h('span', { class: 'ck-chip ' + (c.ok ? 'ok' : c.must ? 'bad' : 'soft'), title: c.ok ? 'תקין' : c.why ?? 'חסר' },
      c.ok ? '✓ ' : c.must ? '✗ ' : '! ', c.name)))) : null;
  const row = (label, ...value) => [h('dt', {}, label), h('dd', {}, ...value)];
  const grid = h('dl', { class: 'vi-grid' },
    row('סוג', kindSelect, src('סוג')),
    row('מספר', editField('number', stored.number, null, (v) => v.trim(), 'תיקון מספר המסמך'), mark('number')),
    row('ח.פ ספק', editField('taxId', stored.taxId, null, (v) => v.replace(/\D/g, ''), 'תיקון מספר העוסק של הספק'), mark('taxId')),
    row('תאריך', cur.date ? fmtDate(cur.date) : h('span', { class: 'warn-text' }, 'חסר'), mark('date'), src('date')),
    period ? row('תקופה', period, src('period')) : null,
    row('מע"מ', cur.vat != null ? money(cur.vat) : h('span', { class: 'muted' }, 'לא נקרא'), mark('vat')),
    row('קטגוריה', h('select', { title: 'הקטגוריה של החשבונית הזאת', onchange: (e) => setCategory(e.target.value) },
      CATEGORY_NAMES.map((c) => h('option', { value: c, selected: c === cur.category }, c))), src('category'),
      supplierCount > 1 && data.supplierCategory[cur.key] !== cur.category
        ? h('button', { class: 'link small', onclick: setSupplierCategory }, `לכל החשבוניות של הספק (${supplierCount})`) : null),
    cur.location ? row('מקום', cur.location, src('location')) : null,
    row('על שם', buyerRow),
    cur.source === 'whatsapp' && cur.from ? row('נשלח בווטסאפ', cur.from) : null);
  // The state at a glance; what is missing and the approval have their own card.
  const aboutBuyer = (t) => t.startsWith('על שם') || t === 'לא כתוב שם לקוח' || t === 'ממתין לאישור' || t.startsWith('חסר:') || t === 'אושרה ידנית ✓';
  const status = labels(cur).filter(([t]) => !aboutBuyer(t));
  const info = h('div', { class: 'viewer-info' },
    h('div', { class: 'vi-head' },
      h('div', {}, h('div', { class: 'vi-supplier' }, inlineEdit('supplier', cur.supplierName, stored.supplier ?? cur.legalName, (val) => {
          if (!val || val === stored.supplier) return render();
          // A supplier there is: its tax id comes with it (the invoice joins it); a new name: the tax id read goes, so
          // the invoice is that supplier's and not the one the number belongs to.
          const known = supplierOptions().sups.get(val);
          const stamp = Date.now();
          set({ supplier: val, taxId: known ? known.taxId ?? null : null, edited: { ...stored.edited, supplier: stamp, taxId: stamp } });
        }, { list: 'supplier-names', title: 'תיקון שם הספק', extra: ui.viewer.editing === 'supplier' ? supplierOptions().list : null }), src('supplier')),
        cur.supplierName !== cur.legalName ? h('div', { class: 'muted small' }, cur.legalName) : null),
      h('div', { class: 'vi-total' }, cur.total != null ? money(signed(cur)) : '—', src('total'))),
    h('div', { class: 'vi-status' }, status.map(([t, tone]) => h('span', { class: `badge ${tone}` }, t)),
      tags.filter((n) => !aboutBuyer(n.textContent) && !status.some(([t]) => t === n.textContent))),
    stored.recheck ? h('div', { class: 'banner' }, h('div', {}, h('b', {}, 'הוחזרה לבדיקה'), stored.recheckWhy ? ': ' + stored.recheckWhy : '', '. לא נספרת עד שתסמן שטופלה.'),
      h('button', { class: 'primary', onclick: recheck }, 'טופל, לספור')) : null,
    checkCard,
    grid,
    cur.description || cur.notes ? h('div', { class: 'vi-note' }, [cur.description, cur.notes].filter(Boolean).join(' · ')) : null,
    cur.docType === 'credit_note' ? creditLinkLine(cur, stored) : null,
    data.supplierTerms?.[cur.key] ? h('details', { class: 'vi-terms', open: !!ui.open?.viTerms, ontoggle: (e) => { (ui.open ??= {}).viTerms = e.target.open; } }, h('summary', {}, 'תנאי ההסכם עם הספק'), termsCard(cur.key)) : null,
    h('div', { class: 'quick vi-switches' },
      quick.map(([label, on, fn, locked]) => h('label', { class: 'switch' + (on ? ' on' : '') + (locked ? ' locked' : ''), title: locked ?? (on ? 'פועל: לחץ לכיבוי' : 'כבוי: לחץ להפעלה') },
        h('input', { type: 'checkbox', checked: on, disabled: !!locked, onchange: (e) => fn(e.target.checked) }),
        h('span', { class: 'knob' }), label, h('b', {}, on ? 'כן' : 'לא'), src(label)))),
    h('div', { class: 'viewer-actions' },
      h('button', { class: 'primary', onclick: () => { ui.dialog = { inv: data.invoices.find((x) => x.id === cur.id) }; render(); } }, 'עריכה'),
      buttons,
      cur.dupOf ? h('button', { onclick: () => openCompare(cur, cur.dupOf) }, 'השווה למקורית') : null,
      cur.dupOf ? h('button', { onclick: () => goToInvoice(cur.dupOf) }, 'לחשבונית המקורית') : null,
      rereadButton,
      stored.recheck ? null : h('button', { title: 'לשים בצד כדי לבדוק שוב (שאלה לספק, סכום לבדוק). לא נספרת עד שתסמן שטופלה', onclick: recheck }, 'החזר לבדיקה'),
      cur.emailId ? h('a', { href: emailUrl(cur), target: '_blank' }, 'מייל') : null,
      cur.link ? h('a', { href: cur.link, target: '_blank', rel: 'noopener' }, 'הקישור מהמייל') : null),
    itemsCard(stored, cur.key));
  // Next and previous in the list the panel was opened from (the order it had then, even if a row has left it since).
  const at = v.ids?.indexOf(String(cur.id)) ?? -1;
  const navBtn = (step, label, title) => {
    const id = at < 0 ? null : v.ids[at + step];
    const to = id == null ? null : view().find((x) => String(x.id) === id) ?? data.invoices.find((x) => String(x.id) === id);
    return h('button', { class: 'link nav', title, disabled: !to, onclick: () => to && openFile(to, v.actions, v.ids) }, label);
  };
  return h('aside', { class: 'viewer' + (v.big ? ' big' : '') },
    h('div', { class: 'viewer-bar' },
      h('span', { class: 'vi-nav' }, navBtn(-1, '→', 'החשבונית הקודמת ברשימה'),
        v.ids?.length > 1 ? h('span', { class: 'muted small' }, `${v.ids.indexOf(String(cur.id)) + 1}/${v.ids.length}`) : null,
        navBtn(1, '←', 'החשבונית הבאה ברשימה'),
        h('span', { class: 'strong' }, `${cur.supplierName ?? ''} · ${fmtDate(cur.date)}`)),
      h('span', {},
        image && v.url ? [h('button', { class: 'link rot', title: 'סובב שמאלה (נשמר לפעם הבאה)', onclick: () => rotate(-90) }, '⟲'),
          h('button', { class: 'link rot', title: 'סובב ימינה (נשמר לפעם הבאה)', onclick: () => rotate(90) }, '⟳')] : null,
        v.url ? h('button', { class: 'link', onclick: toggle }, v.big ? 'הקטן' : 'הגדל') : null,
        v.url ? h('a', { class: 'link', href: v.url, target: '_blank' }, 'פתח בלשונית') : null,
        h('button', { class: 'x', onclick: close }, '×'))),
    v.big ? null : info,
    v.loading ? h('p', { class: 'muted center' }, 'טוען…')
      : v.error ? h('div', { class: 'viewer-error' }, h('p', { class: 'warn-text' }, v.error),
        h('button', { onclick: () => openFile(v.inv) }, 'נסה להוריד שוב'),
        v.inv.link ? h('a', { class: 'link', href: v.inv.link, target: '_blank', rel: 'noopener' }, 'פתח את הקישור מהמייל') : null,
        v.inv.emailId ? h('a', { class: 'link', href: emailUrl(v.inv), target: '_blank' }, 'פתח את המייל') : null)
      : image ? imageStage(v, stored, toggle)
      : h('iframe', { src: v.url + '#navpanes=0&view=FitH' }));
}
/**
 * An invoice image in the panel: turned as saved, the wheel zooms in and out around the pointer, a drag moves a
 * zoomed image, and a click (not a drag) makes the panel bigger or smaller.
 */
export function imageStage(v, stored, toggle) {
  const rot = stored.rotate ?? 0;
  v.zoom ??= 1; v.pan ??= [0, 0];
  const img = h('img', { src: v.url, draggable: 'false', class: rot % 180 ? 'turned' : '' });
  const place = () => {
    img.style.transform = `translate(-50%, -50%) translate(${v.pan[0]}px, ${v.pan[1]}px) rotate(${rot}deg) scale(${v.zoom})`;
    img.style.cursor = v.zoom > 1 ? 'grab' : v.big ? 'zoom-out' : 'zoom-in';
  };
  const stage = h('div', { class: 'img-stage', title: 'גלגלת: זום · גרירה: הזזה · לחיצה: הגדלת החלון',
    onwheel: (e) => {
      e.preventDefault();
      const z = Math.min(8, Math.max(1, v.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      const b = stage.getBoundingClientRect();
      const c = [e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2];
      // The point under the pointer stays under it.
      v.pan = z === 1 ? [0, 0] : v.pan.map((p, i) => c[i] - (c[i] - p) * (z / v.zoom));
      v.zoom = z;
      place();
    },
    onmousedown: (e) => {
      if (e.button) return;
      const start = [e.clientX, e.clientY], from = [...v.pan];
      let moved = false;
      const move = (m) => {
        const d = [m.clientX - start[0], m.clientY - start[1]];
        if (Math.abs(d[0]) + Math.abs(d[1]) > 4) moved = true;
        if (moved && v.zoom > 1) { v.pan = [from[0] + d[0], from[1] + d[1]]; place(); }
      };
      const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); if (!moved) toggle(); };
      addEventListener('mousemove', move);
      addEventListener('mouseup', up);
    } }, img);
  place();
  return stage;
}
/** What matters about an invoice at a glance: [text, tone] pairs, its state first. */
export function labels(i) {
  const state = i.excluded ? ['לא הוצאה של המסעדה', 'muted'] : i.dup ? ['כפילות', 'muted'] : i.covered ? ['קבלה על חשבונית קיימת', 'muted']
    : i.notExpense ? [i.notExpense, 'muted'] : i.status === 'not' ? ['לא חשבונית', 'muted'] : i.early ? ['לפני תחילת הפעילות', 'muted']
    : i.recheck ? ['הוחזרה לבדיקה', 'warn'] : i.waiting ? ['ממתין לאישור', 'warn'] : i.needsCheck ? ['צריך השלמה', 'warn'] : i.counted ? ['נספר בדוח', 'ok'] : ['לבדיקה', 'warn'];
  const short = (s) => (s.length > 28 ? s.slice(0, 27) + '…' : s);
  return [state,
    i.noTaxInvoice ? ['🚩 קבלה בלי חשבונית מס', 'warn'] : null,
    i.approved ? ['אושרה ידנית ✓', 'ok'] : null,
    i.waiting && i.missing.some((c) => c.id !== 'buyer') ? ['חסר: ' + i.missing.filter((c) => c.id !== 'buyer').map((c) => c.name).join(', '), 'warn'] : null,
    i.waiting && i.buyer === 'unknown' ? ['לא כתוב שם לקוח', 'warn'] : null,
    i.waiting && i.buyer === 'other' ? ['על שם: ' + short(i.buyerName || i.buyerTaxId || ''), 'warn'] : null,
    { error: ['הקריאה נכשלה', 'warn'], link: ['קישור שלא הצלחתי להוריד', 'warn'], nofile: ['אין קובץ ואין קישור', 'warn'], locked: ['קובץ מוגן בסיסמה', 'warn'] }[i.status] ?? null,
    i.status === 'ok' && !i.excluded && !i.notExpense && i.total == null ? ['חסר סכום', 'warn'] : null,
    i.status === 'ok' && !i.excluded && !i.notExpense && !i.date ? ['חסר תאריך', 'warn'] : null,
    i.keepAsInvoice ? ['סומן ידנית כחשבונית', 'muted'] : null,
  ].filter(Boolean);
}
/** The labels as badges, plus a list's own tags that say something else. */
export const badges = (i, tags = []) => {
  const list = labels(i);
  return [list.map(([t, tone]) => h('span', { class: `badge ${tone}` }, t)), tags.filter((n) => !list.some(([t]) => t === n.textContent || (t.startsWith('על שם:') && n.textContent.startsWith('על שם:'))))];
};
/** The row whose file is open in the side panel. */
export const isOpen = (i) => !!ui.viewer && ui.viewer.inv?.id === i.id;
// After the panel closes, its row stays marked and fades out over a few seconds, so you see where you were.
export const FADE = 5000;
export function closeViewer() {
  if (!ui.viewer) return;
  if (ui.viewer.url) URL.revokeObjectURL(ui.viewer.url);
  ui.lastOpen = { id: ui.viewer.inv?.id, at: Date.now() };
  ui.viewer = null;
  render();
  setTimeout(render, FADE + 100);
}
/**
 * Shows an invoice's row in "all invoices", with every filter cleared, scrolled to and marked (the mark fades).
 * One that is not counted is shown too: the list's "show what is not counted" is turned on.
 */
export function goToInvoice(id) {
  const target = view().find((x) => x.id === id);
  if (!target) return note('החשבונית המקורית כבר לא ברשימה.');
  if (ui.viewer?.url) URL.revokeObjectURL(ui.viewer.url);
  ui.viewer = null;
  // One that is not counted is shown too, among the other documents that are not counted, with why on its row.
  if (!target.counted) { ui.showAll = true; note(`החשבונית המקורית לא נספרת בדוח (${labels(target)[0][0]}). הדלקתי "הצג גם מה שלא נספר" כדי שתראה אותה ב"כל החשבוניות".`, 'ok'); }
  Object.assign(ui, { tab: 'list', year: 'all', month: 'all', category: 'all', type: 'all', location: 'all', search: '', hiddenSuppliers: [] });
  ui.lastOpen = { id, at: Date.now() };
  render();
  document.querySelector(`tr[data-id="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  setTimeout(render, FADE + 100);
}
/** The marking of a row: 'active' while its file is open, 'fade' (with the time already gone) right after. */
export const mark = (i) => {
  if (isOpen(i)) return { class: 'active' };
  const gone = ui.lastOpen?.id === i.id ? Date.now() - ui.lastOpen.at : Infinity;
  return gone < FADE ? { class: 'fade', style: `animation-delay:-${gone}ms` } : { class: '' };
};
// Where an invoice came from, shown beside it: the email scan, a link in an email, WhatsApp (an exported chat), a file
// shared to the app from the phone, or added by hand (a photo or typed in).
export const sourceName = (i) => i.source === 'whatsapp' ? 'ווטסאפ' + (i.chat ? ` · ${i.chat}` : '') : i.shared ? 'שיתוף מהטלפון'
  : i.source === 'manual' ? (/^image\//.test(mimeType(i.fileName ?? '')) ? 'תמונה' : 'ידני') : i.link ? 'קישור במייל' : 'מייל';
export const sourceKind = (i) => (i.source === 'whatsapp' ? 'wa' : i.shared ? 'share' : i.source === 'manual' ? 'manual' : i.link ? 'link' : 'mail');
export const SOURCES = [['mail', 'מייל'], ['link', 'קישור במייל'], ['wa', 'ווטסאפ'], ['share', 'שיתוף מהטלפון'], ['manual', 'ידני / תמונה']];
export const sourceTag = (i) => h('span', { class: 'tag src src-' + sourceKind(i), title: 'מקור החשבונית' }, sourceName(i));
