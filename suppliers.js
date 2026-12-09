// The suppliers and products tabs: what was bought from each supplier, product by product, over time.
import { addDays, fmtDate, fmtQty, fold, fromName, h, money, norm, perUnit, svg } from './dom.js?v=1';
import { data, note, render, ui } from './state.js?v=1';
import { fetchNotes, readItemsAll } from './read.js?v=1';
import { linkCredit, productLines, signed, view } from './invoices.js?v=1';
import { openFile } from './panel.js?v=1';
import { openOnly } from './widgets.js?v=1';
import { save } from './store.js?v=1';
import { typeName } from './const.js?v=1';

// ------------------------------------------------------------------------------------------------
// Suppliers: what was bought from each supplier, product by product, from the invoices' line items.

export const GOODS = ['ירקות ופירות', 'בשר ודגים', 'משקאות ואלכוהול', 'מזון וחומרי גלם', 'חד-פעמי ואריזות', 'ניקיון והדברה'];
/**
 * One box for a date range: the first click picks the start, the second the end (either order). The days between
 * are marked, following the pointer before the second click, with how many days the range holds.
 */
export function rangePicker(from, to, onPick) {
  const st = (ui.rp ??= {});
  const todayIso = new Date().toISOString().slice(0, 10);
  const count = (a, b) => Math.round(Math.abs(Date.parse(b) - Date.parse(a)) / 864e5) + 1;
  const daysText = (a, b) => { const n = count(a, b); return n === 1 ? 'יום אחד' : `${n} ימים`; };
  const label = from && to ? `${fmtDate(from)} – ${fmtDate(to)} · ${daysText(from, to)}` : from ? `מ־${fmtDate(from)}` : 'בחר תאריכים';
  const pill = h('button', { class: 'rp-pill' + (st.open ? ' on' : ''), onclick: () => { st.open = !st.open; st.a = null; render(); } }, '📅 ', label);
  if (!st.open) return h('div', { class: 'rp' }, pill);
  st.month ??= (to || from || todayIso).slice(0, 7);
  const shift = (ym, n) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const first = shift(st.month, -1); // two months: the one before and the chosen one
  let foot;
  const paint = (a, b) => {
    const [x, y] = a <= b ? [a, b] : [b, a];
    box.querySelectorAll('[data-d]').forEach((c) => {
      const d = c.dataset.d;
      c.classList.toggle('in', !!x && d >= x && d <= y);
      c.classList.toggle('edge-s', d === x);
      c.classList.toggle('edge-e', d === y);
    });
    foot.textContent = x ? `${fmtDate(x)} – ${fmtDate(y)} · ${daysText(x, y)}` + (st.a ? ' · בחר תאריך סיום' : '') : 'בחר תאריך התחלה';
  };
  const pick = (d) => {
    if (!st.a) { st.a = d; paint(d, d); return; }
    const [x, y] = st.a <= d ? [st.a, d] : [d, st.a];
    st.a = null; st.open = false;
    onPick(x, y);
  };
  const month = (ym) => {
    const [Y, M] = ym.split('-').map(Number);
    const lead = new Date(Date.UTC(Y, M - 1, 1)).getUTCDay(); // Sunday first
    const n = new Date(Date.UTC(Y, M, 0)).getUTCDate();
    return h('div', { class: 'rp-month' },
      h('div', { class: 'rp-title' }, `${MONTHS_FULL[M - 1]} ${Y}`),
      h('div', { class: 'rp-grid' },
        ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'].map((w) => h('span', { class: 'rp-wd' }, w)),
        Array.from({ length: lead }, () => h('span', {})),
        Array.from({ length: n }, (_, i) => {
          const d = `${ym}-${String(i + 1).padStart(2, '0')}`;
          return h('button', { class: 'rp-day' + (d === todayIso ? ' today' : ''), 'data-d': d, onclick: (e) => { e.stopPropagation(); pick(d); },
            onmouseenter: () => { if (st.a) paint(st.a, d); } }, String(i + 1));
        })));
  };
  const nav = (n) => h('button', { class: 'rp-nav', onclick: () => { st.month = shift(st.month, n); render(); } }, n < 0 ? '›' : '‹');
  foot = h('span', { class: 'rp-count' });
  const box = h('div', { class: 'rp-pop' },
    h('div', { class: 'rp-head' }, nav(-1), h('span', {}), nav(1)),
    h('div', { class: 'rp-months' }, month(first), month(st.month)),
    h('div', { class: 'rp-foot' }, foot,
      h('button', { class: 'link small', onclick: () => { st.a = null; st.open = false; onPick(null, null); } }, 'נקה')));
  if (st.a) paint(st.a, st.a); else if (from) paint(from, to || todayIso); else paint(null, null);
  return h('div', { class: 'rp' }, pill, box);
}
export const MONTHS_FULL = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
// The date box closes on a click outside it.
document.addEventListener('click', (e) => { if (ui.rp?.open && !e.target.closest?.('.rp, .range-ctl')) { ui.rp.open = false; ui.rp.a = null; render(); } });
/** The counted suppliers with their invoices; the ones with products read; the names of products at every supplier. */
export function supplierList(all) {
  const sups = new Map();
  for (const i of all) if ((i.counted && i.status === 'ok') || (i.docType === 'delivery_note' && !i.excluded && !i.error)) (sups.get(i.key) ?? sups.set(i.key, { key: i.key, name: i.supplierName, category: i.category, invs: [] }).get(i.key)).invs.push(i);
  const list = [...sups.values()].map((s) => ({ ...s, spent: s.invs.reduce((t, i) => t + (signed(i) ?? 0), 0), lined: s.invs.some((i) => i.items?.length) }));
  const lined = list.filter((s) => s.lined);
  // The product names in use at every supplier: offered when naming a product, so one product gets one name everywhere.
  const { lines: everyLine } = productLines(lined.flatMap((s) => s.invs));
  return { list, lined, ctx: { known: [...new Set(everyLine.map((l) => l.name))], supName: new Map(list.map((s) => [s.key, s.name])) } };
}

export function suppliers(all) {
  const { list, ctx } = supplierList(all);
  // The suppliers of goods (and any whose products were read) get a button; the rest are in a list beside them.
  const main = list.filter((s) => s.lined || GOODS.includes(s.category)).sort((a, b) => b.spent - a.spent);
  const rest = list.filter((s) => !main.includes(s)).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const cur = list.find((s) => s.key === ui.supplier) ?? main[0] ?? null;
  const pick = (key) => { ui.supplier = key; ui.supProduct = null; ui.supMeasure = null; ui.supPick = null; ui.supSel = null; render(); scrollTo(0, 0); };
  const nav = h('div', { class: 'subtabs' },
    main.map((s) => h('button', { class: 'subtab' + (cur === s ? ' on' : ''), onclick: () => pick(s.key) }, s.name)),
    rest.length ? h('select', { class: 'subtab-more' + (rest.includes(cur) ? ' on' : ''), onchange: (e) => e.target.value && pick(e.target.value) },
      h('option', { value: '' }, 'ספק אחר...'), rest.map((s) => h('option', { value: s.key, selected: cur === s }, s.name))) : null);
  if (!cur) return h('div', {}, nav, h('div', { class: 'card center muted' }, 'אין עדיין ספקים.'));
  return h('div', {}, nav, supplierPage(cur, ctx));
}

/** Every supplier together: a product bought from two suppliers under the same name (and unit) is one product here,
 *  with its price at each of them side by side. */
export function productsTab(all) {
  const { lined, ctx } = supplierList(all);
  if (!lined.length) return h('div', { class: 'card center muted' }, 'עוד לא נקרא פירוט מוצרים מאף ספק. אפשר לקרוא אותו בלשונית "ספקים".');
  const together = { key: '*', all: true, name: 'כל המוצרים', category: `מ-${lined.length} ספקים: ${lined.map((s) => s.name).join(', ')}`,
    invs: lined.flatMap((s) => s.invs).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')) };
  return supplierPage(together, ctx);
}

export function supplierPage(s, { known: knownAll = [], supName = new Map() } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  // A tax invoice that a credit note of the same total cancels, and that credit note, are left out of everything here.
  // Any other credit note is set against the invoice it credits (see below), not counted as a purchase of its own.
  const cancelled = new Set();
  for (const c of s.invs.filter((i) => i.docType === 'credit_note' && i.total != null)) {
    const t = s.invs.find((i) => i.key === c.key && i.docType !== 'credit_note' && !cancelled.has(i.id) && i.total != null && Math.abs(Math.abs(i.total) - Math.abs(c.total)) < 1 && (i.date ?? '') <= (c.date ?? '9'));
    if (t) { cancelled.add(t.id); cancelled.add(c.id); }
  }
  // All suppliers together: only the invoices with products (a platform's fee invoice is not a purchase of goods).
  const sInvs = s.invs.filter((i) => !cancelled.has(i.id) && (!s.all || i.items?.some((l) => (l.kind ?? 'product') === 'product')));
  // Delivery notes: one for each order, with its lines (the same note twice, by its number, once). A tax invoice that
  // sums a month of them (the notes dated in its period, or in its month up to its date) gives its products through
  // them: its own lines would count them twice.
  const seenNote = new Set();
  const notes = sInvs.filter((i) => i.docType === 'delivery_note' && i.date && !seenNote.has(i.key + '|' + (i.number ?? i.id)) && seenNote.add(i.key + '|' + (i.number ?? i.id)));
  const coveredBy = new Map();
  for (const t of sInvs.filter((i) => i.docType !== 'delivery_note' && i.docType !== 'credit_note' && i.date)) {
    const start = t.periodStart || t.date.slice(0, 8) + '01', end = t.periodEnd && t.periodEnd > t.date ? t.periodEnd : t.date;
    const ns = notes.filter((n) => n.key === t.key && n.date >= start && n.date <= end);
    if (ns.length) coveredBy.set(t.id, ns);
  }
  const lineInvs = sInvs.filter((i) => i.docType !== 'credit_note' && !coveredBy.has(i.id) && (i.docType !== 'delivery_note' || notes.includes(i)));
  const dates = sInvs.map((i) => i.date).filter(Boolean).sort();
  // The dates: chosen on the page (kept when moving between suppliers), else from the first invoice to today.
  const from = ui.supFrom || dates[0] || today, to = ui.supTo || (dates.at(-1) > today ? dates.at(-1) : today);
  const inRange = (d) => !!d && d >= from && d <= to;
  const invs = sInvs.filter((i) => inRange(i.date));
  const creditInvs = sInvs.filter((i) => i.docType === 'credit_note' && i.items?.length);
  const { lines: everyLine, read, names } = productLines([...lineInvs, ...creditInvs]);
  const allLines = everyLine.filter((l) => l.inv.docType !== 'credit_note'), creditLines = everyLine.filter((l) => l.inv.docType === 'credit_note');
  // A delivery note with no prices takes each product's price from the invoice that bills it, else the latest invoice.
  const billLines = productLines([...coveredBy.keys()].map((id) => sInvs.find((i) => i.id === id))).lines.filter((l) => l.price != null);
  for (const l of allLines) {
    if (l.price != null || l.inv.docType !== 'delivery_note' || l.qty == null) continue;
    const by = [...coveredBy].find(([, ns]) => ns.includes(l.inv))?.[0];
    const same = billLines.filter((b) => b.id === l.id);
    const b = same.find((x) => x.inv.id === by) ?? same.sort((x, y) => y.date.localeCompare(x.date))[0];
    if (b) Object.assign(l, { price: b.price, total: b.price * l.qty, estimated: true });
  }
  // A credit for part of an invoice: each credited product comes off that invoice's line (or off the delivery note
  // the monthly invoice sums), at the purchase's date: a missing or returned item lowers the quantity and the amount,
  // a price difference only the amount (so the price paid). Not found there: a minus of its own, at the invoice's date
  // (or the credit's, when it credits no known invoice), never a price.
  const creditOf = new Map();
  for (const c of creditInvs) {
    const link = linkCredit(c, s.invs);
    creditOf.set(c.id, link);
    const pool = link.target ? coveredBy.get(link.target.id) ?? [link.target] : [];
    for (const cl of creditLines.filter((l) => l.inv === c)) {
      const tl = allLines.filter((l) => pool.includes(l.inv) && l.raw === cl.raw && (l.qty ?? 0) > 0 && l.date <= c.date).sort((a, b) => b.date.localeCompare(a.date))[0];
      const priceDiff = /הפרש|תיקון מחיר|הנחה|discount/i.test(cl.desc) || (tl?.price && cl.price != null && cl.price < tl.price * 0.6);
      if (tl) {
        if (!priceDiff) tl.qty = Math.max(0, tl.qty + cl.qty);
        tl.total = (tl.total ?? 0) + (cl.total ?? 0);
        if (tl.qty > 0) tl.price = tl.total / tl.qty;
        (tl.credits ??= []).push({ inv: c, qty: priceDiff ? 0 : cl.qty, total: cl.total, priceDiff });
      } else {
        allLines.push({ ...cl, date: link.target?.date ?? cl.date, qty: priceDiff ? 0 : cl.qty, price: null, creditLine: true, linked: link.target });
      }
    }
  }
  const lines = allLines.filter((l) => inRange(l.date));
  const tile = (label, value, hint) => h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), hint ? h('div', { class: 'muted small' }, hint) : null);

  // Products: one for each name and unit (a product bought both by the kg and by the unit is two rows).
  const prods = new Map();
  for (const l of lines) (prods.get(l.id) ?? prods.set(l.id, { id: l.id, name: l.name, unit: l.unit, lines: [] }).get(l.id)).lines.push(l);
  const products = [...prods.values()].map((p) => {
    const priced = p.lines.filter((l) => l.price != null && l.qty > 0).sort((a, b) => a.date.localeCompare(b.date));
    const qp = priced.reduce((t, l) => t + l.qty, 0);
    const prices = priced.map((l) => l.price);
    return { ...p, qty: p.lines.reduce((t, l) => t + (l.qty ?? 0), 0), total: p.lines.reduce((t, l) => t + (l.total ?? 0), 0),
      // Deliveries of it: the invoices it was bought on (a return is a minus in the quantity, not a lost delivery).
      deliveries: new Set(p.lines.filter((l) => l.qty > 0).map((l) => l.inv.id)).size, priced, avg: qp ? priced.reduce((t, l) => t + l.price * l.qty, 0) / qp : null,
      first: priced[0], last: priced.at(-1), min: prices.length ? Math.min(...prices) : null, max: prices.length ? Math.max(...prices) : null };
  }).filter((p) => Math.abs(p.qty) > 0.001 || Math.abs(p.total) >= 1).sort((a, b) => b.total - a.total); // a product credited in full is gone
  products.forEach((p, n) => { p.color = n < 9 ? 'g' + (n + 1) : 'g0'; });

  // The dates: quick ranges in one control; "dates..." opens from and to.
  const setRange = (f, t) => { ui.supFrom = f; ui.supTo = t; render(); };
  const ago = (days) => addDays(today, -days);
  const presets = [['30 יום', ago(30)], ['3 חודשים', ago(91)], ['6 חודשים', ago(182)], ['השנה', today.slice(0, 4) + '-01-01'], ['הכל', null]];
  const preset = !ui.supTo && presets.find(([, f]) => (ui.supFrom ?? null) === f);
  const custom = ui.supCustom || !preset;
  const range = h('div', { class: 'range-ctl' },
    h('div', { class: 'seg-ctl' },
      presets.map(([l, f]) => h('button', { class: preset && preset[1] === f && !ui.supCustom ? 'on' : '', onclick: () => { ui.supCustom = false; setRange(f, null); } }, l)),
      h('button', { class: custom ? 'on' : '', onclick: () => { ui.supCustom = !custom; if (ui.supCustom) (ui.rp ??= {}).open = true; render(); } }, 'תאריכים…')),
    custom ? rangePicker(ui.supFrom ?? null, ui.supTo ?? null, setRange) : null);

  // The summary on top.
  // Purchases: every invoice but the service ones (lines read, all fees or delivery: a platform's commission), shown apart.
  const service = (i) => i.items?.length > 0 && !i.items.some((l) => (l.kind ?? 'product') === 'product');
  // A delivery note is not an expense (its tax invoice is); the notes no invoice sums yet are shown beside the total.
  const spent = invs.filter((i) => !service(i) && i.docType !== 'delivery_note').reduce((t, i) => t + (signed(i) ?? 0), 0);
  const billed = new Set([...coveredBy.values()].flat());
  const unbilled = notes.filter((n) => inRange(n.date) && !billed.has(n));
  // A note with no prices counts at the invoice prices (before VAT, so with VAT added back here).
  const noteWorth = (n) => allLines.filter((l) => l.inv === n).reduce((a, l) => a + (l.total ?? 0), 0);
  const unbilledSum = unbilled.reduce((t, n) => t + (n.total ?? noteWorth(n)), 0);
  const serviceSum = invs.filter(service).reduce((t, i) => t + (signed(i) ?? 0), 0);
  const kg = products.filter((p) => p.unit === 'ק"ג').reduce((t, p) => t + p.qty, 0);
  // Deliveries: the invoices with products (or not read yet: a fee invoice is not a delivery); the cancelled ones are
  // already out, and a credit for part of a delivery (a return) leaves it a delivery.
  const goods = (i) => !Array.isArray(i.items) || i.items.some((l) => (l.kind ?? 'product') === 'product');
  const credits = invs.filter((i) => i.docType === 'credit_note').length;
  // A monthly invoice that sums delivery notes is not a delivery of its own: each note is.
  const delivered = invs.filter((i) => i.docType !== 'credit_note' && goods(i) && !coveredBy.has(i.id) && (i.docType !== 'delivery_note' || notes.includes(i)));
  const deliveries = delivered.length;
  const voided = s.invs.filter((i) => cancelled.has(i.id) && inRange(i.date) && i.docType !== 'credit_note').length;
  const productSum = products.reduce((t, p) => t + p.total, 0);
  const days = delivered.length > 1 ? (Date.parse(delivered.at(-1).date) - Date.parse(delivered[0].date)) / 864e5 / (delivered.length - 1) : null;
  const lastDate = invs.at(-1)?.date;
  // The numbers: the value and one short line; the rest of what is known about it on hover.
  const kpi = (label, value, hint, tip) => h('div', { class: 'kpi', 'data-tip': tip || null }, h('div', { class: 'kpi-label' }, label), h('div', { class: 'kpi-value' }, value), hint ? h('div', { class: 'kpi-hint' }, hint) : null);
  const head = h('div', { class: 'card page-head' },
    h('div', { class: 'page-title' }, h('h2', {}, s.name), h('div', { class: 'muted small' }, s.category)),
    range,
    h('div', { class: 'kpis' },
      kpi('קניות בתקופה', money(Math.round(spent)), 'כולל מע"מ' + (serviceSum ? ', בלי עמלות' : ''),
        ['לפי החשבוניות, כולל מע"מ', productSum ? `מזה מוצרים ${money(Math.round(productSum))}` : '', serviceSum ? `עמלות ושירותים (${money(Math.round(serviceSum))}) לא כלולים` : ''].filter(Boolean).join('\n')),
      unbilled.length ? kpi('עוד לא חויב', '≈ ' + money(Math.round(unbilledSum)), `${unbilled.length} תעודות משלוח`, 'תעודות משלוח שעוד אין עליהן חשבונית, לפי מחירי החשבונית האחרונה') : null,
      kpi('אספקות', String(deliveries), days ? `בערך כל ${Math.round(days)} ימים` : null, [credits ? `${credits} זיכויים על חלק` : '', voided ? `${voided} בוטלו בזיכוי ולא נספרו` : ''].filter(Boolean).join('\n')),
      deliveries ? kpi('ממוצע לאספקה', money(Math.round(delivered.reduce((t, i) => t + (signed(i) ?? noteWorth(i)), 0) / deliveries)), 'כולל מע"מ') : null,
      kg ? kpi('ק"ג שנקנו', fmtQty(Math.round(kg * 10) / 10), `${products.filter((p) => p.unit === 'ק"ג').length} מוצרים במשקל`) : null,
      lastDate ? kpi('אספקה אחרונה', fmtDate(lastDate), ((n) => (n < 1 ? 'היום' : n === 1 ? 'אתמול' : `לפני ${n} ימים`))(Math.round((Date.parse(today) - Date.parse(lastDate)) / 864e5))) : null));

  // Invoices whose products were not read yet: read them here, one at a time.
  const unread = s.invs.filter((i) => !i.items && (i.fileName || i.driveId || i.link));
  const readCard = unread.length && !s.all ? h('div', { class: 'banner' },
    h('span', {}, `${unread.length} מתוך ${s.invs.length} החשבוניות עוד לא נקראו לפירוט מוצרים, אז הן לא בנתונים.`),
    h('button', { class: 'primary', disabled: !!ui.busy || !ui.token, title: 'חשבונית אחת בכל פעם, כדי להישאר במכסה החינמית של Gemini', onclick: () => readItemsAll(unread) }, `קרא אותן (${unread.length})`)) : null;

  // Credit notes read before the invoice number they credit was asked for: read again, for that number only.
  const creditsUnread = s.invs.filter((i) => i.docType === 'credit_note' && !i.refRead && !i.refNumber && !i.creditFor && (i.fileName || i.driveId));
  const creditCard = creditsUnread.length ? h('div', { class: 'banner' },
    h('span', {}, `${creditsUnread.length} חשבוניות זיכוי נקראו לפני שהאפליקציה חיפשה בהן את מספר החשבונית שהן מזכות. קריאה שלהן תשייך כל זיכוי לחשבונית שלו בבטחה.`),
    h('button', { disabled: !!ui.busy || !ui.token, onclick: () => readItemsAll(creditsUnread) }, `קרא אותן (${creditsUnread.length})`)) : null;

  // Delivery notes: fetched from the mail here; each monthly invoice beside the notes it sums, to see they agree.
  const fromMail = !s.all && s.invs.some((i) => i.source === 'gmail' && i.from) && (notes.length || GOODS.includes(s.category) || s.lined);
  const close = (a, b) => b != null && Math.abs(a - Math.abs(b)) <= Math.max(1, Math.abs(b) * 0.01);
  // Notes with no prices (Alfran's list only quantities) are checked by units instead of shekels.
  const unitsIn = (i) => (i.items ?? []).filter((x) => (x.kind ?? 'product') === 'product').reduce((a, x) => a + (+x.qty || 0), 0);
  const recon = [...coveredBy].map(([id, ns]) => {
    const t = sInvs.find((i) => i.id === id), priced = ns.some((n) => n.total != null);
    return { t, ns, priced, sum: priced ? ns.reduce((a, n) => a + (n.total ?? 0), 0) : ns.reduce((a, n) => a + unitsIn(n), 0), want: priced ? null : unitsIn(t) };
  }).filter((r) => inRange(r.t.date));
  const following = data.noteSenders?.some((n) => s.invs.some((i) => fromName(i.from) === n));
  const gaps = recon.filter((r) => r.priced ? !close(r.sum, r.t.total) && !close(r.sum, r.t.beforeVat) : Math.abs(r.want - r.sum) >= 0.01).length;
  const notesCard = fromMail ? fold('notes', h('span', {}, `תעודות משלוח (${notes.length})`, gaps ? h('span', { class: 'badge warn small-badge' }, `${gaps} פערים`) : recon.length ? h('span', { class: 'badge ok small-badge' }, 'תואם לחשבוניות') : null),
    h('div', { class: 'quick' },
      h('span', {}, notes.length ? `${notes.length} תעודות משלוח` + (following ? ' · כל סריקה מביאה גם את החדשות' : '') : 'ספק שמחייב פעם בחודש? בתעודות המשלוח שלו רואים כל הזמנה.'),
      h('button', { disabled: !!ui.busy || !ui.token, onclick: () => fetchNotes(s) }, notes.length ? 'חפש תעודות חדשות במייל' : 'הבא את תעודות המשלוח מהמייל')),
    recon.length ? h('table', { class: 'mini' },
      h('thead', {}, h('tr', {}, ['חשבונית', 'בחשבונית', 'תעודות משלוח', 'בתעודות', ''].map((x, n) => h('th', { class: n && n < 4 ? 'num' : '' }, x)))),
      h('tbody', {}, recon.map(({ t, ns, sum, priced, want }) => !priced ? h('tr', {},
        h('td', {}, h('a', { class: 'link', href: '#', onclick: (e) => { e.preventDefault(); openFile(t); } }, `${t.number ?? ''} · ${fmtDate(t.date)}`)),
        h('td', { class: 'num' }, `${fmtQty(want)} יח'`), h('td', { class: 'num' }, String(ns.length)), h('td', { class: 'num' }, `${fmtQty(sum)} יח'`),
        h('td', {}, Math.abs(want - sum) < 0.01 ? h('span', { class: 'badge ok' }, 'אותה כמות') : h('span', { class: 'badge warn', 'data-tip': ns.map((n) => `${fmtDate(n.date)} · ${n.number ?? ''} · ${fmtQty(unitsIn(n))} יח'`).join('\n') }, `פער ${fmtQty(want - sum)} יח'`)))
        : h('tr', {},
        h('td', {}, h('a', { class: 'link', href: '#', onclick: (e) => { e.preventDefault(); openFile(t); } }, `${t.number ?? ''} · ${fmtDate(t.date)}`)),
        h('td', { class: 'num' }, money(t.total)), h('td', { class: 'num' }, String(ns.length)), h('td', { class: 'num' }, money(Math.round(sum * 100) / 100)),
        h('td', {}, close(sum, t.total) ? h('span', { class: 'badge ok' }, 'תואם') : close(sum, t.beforeVat) ? h('span', { class: 'badge ok' }, 'תואם (התעודות לפני מע"מ)')
          : h('span', { class: 'badge warn', 'data-tip': ns.map((n) => `${fmtDate(n.date)} · ${n.number ?? ''} · ${money(n.total)}`).join('\n') }, `פער ${money(Math.round((t.total - sum) * 100) / 100)}`)))))) : null,
    recon.length ? h('p', { class: 'muted small' }, 'המוצרים של חשבונית חודשית נספרים מתעודות המשלוח שלה, לא פעמיים. בתעודות בלי מחירים משווים כמויות, והמחיר ליחידה נלקח מהחשבונית. "פער" יכול להיות תעודה שחסרה במייל או תעודה שלא חויבה.') : null) : null;

  // Every order in the range: the delivery note or invoice, what was in it, and its amount.
  const orders = [...delivered].sort((a, b) => b.date.localeCompare(a.date));
  const ordersCard = !s.all && orders.length ? fold('orders', `ההזמנות (${orders.length})`, h('div', { class: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, ['תאריך', 'מסמך', 'מה הגיע', 'סכום'].map((x, n) => h('th', { class: n === 3 ? 'num' : '' }, x)))),
    h('tbody', {}, orders.map((i) => {
      const ls = allLines.filter((l) => l.inv.id === i.id);
      return h('tr', { class: 'clickable', 'data-file': '1', 'data-id': i.id, title: 'לחץ לפתיחה', onclick: () => openFile(i) },
        h('td', {}, fmtDate(i.date)), h('td', {}, h('span', { class: 'type t-' + (i.docType ?? 'tax_invoice') }, typeName(i.docType)), ' ', i.number ?? ''),
        h('td', { class: 'small' }, ls.length ? ls.map((l) => `${fmtQty(l.qty)} ${l.unit === "יח'" ? '' : l.unit + ' '}${l.name}`).join(' · ') : h('span', { class: 'muted' }, Array.isArray(i.items) ? 'אין שורות' : 'לא נקרא')),
        h('td', { class: 'num' }, i.total != null ? money(signed(i)) : ls.some((l) => l.estimated) ? h('span', { 'data-tip': 'לפי המחירים בחשבונית, כולל מע"מ' }, '≈ ' + money(Math.round(ls.reduce((a, l) => a + (l.total ?? 0), 0)))) : '—'));
    }))))) : null;

  // The comparison: the products picked (the four bought most, at first), as colored chips that are also the legend,
  // and two charts side by side, as on a product's page: how much was bought, and the price per unit.
  const units = [...new Set(products.map((p) => p.unit))];
  const picked = (ui.supPick ? ui.supPick.map((id) => products.find((p) => p.id === id)).filter(Boolean) : products.slice(0, 4))
    .map((p, n) => ({ ...p, color: n < 9 ? 'g' + (n + 1) : 'g0' }));
  const colorOf = new Map(picked.map((p) => [p.id, p.color]));
  const setPick = (ids) => { ui.supPick = ids; render(); };
  const togglePick = (id, on) => { const cur = picked.map((p) => p.id).filter((x) => x !== id); setPick(on ? [...cur, id] : cur); };
  // How much: in one unit at a time (kg and units do not add up), or in shekels; the units of the products picked first.
  const pickedUnits = [...new Set(picked.map((p) => p.unit))];
  const qtyBy = [...units, '₪'].includes(ui.supMeasure) ? ui.supMeasure : pickedUnits.includes('ק"ג') ? 'ק"ג' : pickedUnits[0] ?? units[0] ?? '₪';
  const qtyShown = picked.filter((p) => qtyBy === '₪' || p.unit === qtyBy);
  const valOf = (l) => (qtyBy === '₪' ? l.total ?? 0 : l.qty ?? 0);
  const fmtVal = (x) => (qtyBy === '₪' ? money(Math.round(x)) : `${fmtQty(x)} ${qtyBy}`);
  // The days a product was bought: the amount that day (several deliveries on one day add up); days with nothing are no point.
  const daily = (p, val) => {
    const by = new Map();
    for (const l of p.lines) { const c = by.get(l.date) ?? by.set(l.date, { v: 0, q: 0, t: 0 }).get(l.date); c.v += val(l); c.q += l.qty ?? 0; c.t += l.total ?? 0; }
    return [...by].filter(([, c]) => c.v > 0).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([d, c]) => ({ d, v: c.v, tip: `${fmtDate(d)} · ${p.name}\n${fmtQty(c.q)} ${p.unit}` + (c.t ? ` · ${money(Math.round(c.t))} כולל מע"מ` : '') }));
  };
  // A click on a product (a chip, a point, a row) shows it alone, in the same place: its charts, its numbers and its
  // purchases; another chip moves to that one, and the same chip (or "compare all") goes back to all of them.
  const selectProduct = (id, scroll = false) => {
    if (ui.supProduct === id && !scroll) { ui.supProduct = null; return render(); }
    ui.supProduct = id;
    if (!picked.some((p) => p.id === id)) ui.supPick = [...picked.map((p) => p.id), id];
    render();
    if (scroll) setTimeout(() => document.getElementById('compare')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  const measureName = (m) => (m === "יח'" ? 'יחידות' : m);
  // Adding a product: a dropdown with a search box over all of them (filtered in place, so typing keeps its focus).
  const adder = h('details', { class: 'multi picker adder', open: ui.multiOpen === 'pick', ontoggle: (e) => { if (e.target.open) { openOnly(e.target, 'pick'); e.target.querySelector('input[type=search]')?.focus(); } else if (ui.multiOpen === 'pick') ui.multiOpen = null; } },
    h('summary', {}, '+ הוסף מוצר'),
    h('div', { class: 'multi-list' },
      h('input', { type: 'search', placeholder: 'חפש מוצר...', class: 'pick-search', oninput: (e) => {
        const q = norm(e.target.value);
        e.target.closest('.multi-list').querySelectorAll('label').forEach((l) => { l.style.display = !q || norm(l.dataset.name).includes(q) ? '' : 'none'; });
      } }),
      h('div', { class: 'multi-tools' },
        h('button', { class: 'link', onclick: () => setPick(null) }, '4 המובילים'),
        h('button', { class: 'link', onclick: () => setPick([]) }, 'נקה הכל')),
      products.map((p) => h('label', { 'data-name': p.name }, h('input', { type: 'checkbox', checked: colorOf.has(p.id), onchange: (e) => togglePick(p.id, e.target.checked) }),
        h('span', {}, p.name), h('span', { class: 'muted small pick-sum' }, `${fmtQty(p.qty)} ${p.unit}`)))));
  const chips = () => h('div', { class: 'pick-chips' },
    picked.map((p) => h('span', { class: 'pick-chip' + (cp?.id === p.id ? ' focus' : cp ? ' dimmed' : '') },
      h('i', { class: 'sw ' + p.color }),
      h('button', { class: 'chip-name', title: cp?.id === p.id ? 'חזרה להשוואה' : 'הצג רק אותו', onclick: () => selectProduct(p.id) }, p.name),
      h('button', { class: 'chip-x', title: 'הסר מהגרפים', 'aria-label': 'הסר', onclick: () => { if (cp?.id === p.id) ui.supProduct = null; togglePick(p.id, false); } }, '×'))),
    adder,
    cp ? h('button', { class: 'link compare-all', onclick: () => { ui.supProduct = null; render(); } }, 'השווה את כולם') : null);
  // The charts: of all the products picked, or of the one in focus (its price with a line for each supplier).
  const qtyBox = () => {
    const by = cp && qtyBy !== '₪' ? cp.unit : qtyBy, list = cp ? [cp] : qtyShown;
    const val = (l) => (by === '₪' ? l.total ?? 0 : l.qty ?? 0), fmt = (x) => (by === '₪' ? money(Math.round(x)) : `${fmtQty(x)} ${by}`);
    return h('div', { class: 'chart-box' },
      h('div', { class: 'box-head' }, h('h3', {}, by === '₪' ? 'כמה שולם' : `כמה ${measureName(by)} נקנו`),
        h('div', { class: 'seg-ctl small' }, (cp ? [cp.unit, '₪'] : [...units, '₪']).map((m) => h('button', { class: m === by ? 'on' : '', onclick: () => { ui.supMeasure = m; render(); } }, measureName(m))))),
      list.length ? lineChart(list.map((p) => ({ p, pts: daily(p, val) })), cp ? pFrom : from, to, fmt, cp ? null : selectProduct)
        : h('p', { class: 'muted center chart-empty' }, `אף מוצר שבחרת לא נמכר ב${measureName(by)}.`));
  };
  const priceBox = () => {
    const ps = cp ? (cp.priced.length ? bySup ?? [cp] : []) : picked.filter((p) => p.priced.length);
    return h('div', { class: 'chart-box' },
      h('div', { class: 'box-head' }, h('h3', {}, cp ? `מחיר ${perUnit(cp.unit)}` + (bySup?.length > 1 ? ', קו לכל ספק' : '') : 'מחיר ליחידה'), h('span', { class: 'muted small' }, 'כולל מע"מ')),
      ps.length ? priceChart(ps, cp ? pFrom : from, to) : h('p', { class: 'muted center chart-empty' }, 'אין מחירים.'));
  };
  const chart = () => !lines.length ? null : h('div', { class: 'card', id: 'compare' },
    h('div', { class: 'chart-head' }, h('h3', {}, cp ? cp.name : 'השוואת מוצרים'),
      h('span', { class: 'muted small' }, cp ? 'לחיצה על מוצר אחר עוברת אליו' : 'נקודה לכל רכישה · לחיצה על מוצר מציגה רק אותו')),
    chips(),
    picked.length ? h('div', { class: 'charts-grid' }, qtyBox(), priceBox()) : h('p', { class: 'muted center chart-empty' }, 'הוסף מוצרים כדי להשוות ביניהם.'),
    cp ? [h('div', { class: 'kpis focus-kpis' },
      kpi('כמות', `${fmtQty(cp.qty)} ${cp.unit}`, cp.deliveries ? `${cp.deliveries} אספקות · ~${fmtQty(Math.round(cp.qty / cp.deliveries * 10) / 10)} בכל אחת` : 'זוכה במלואו'),
      kpi('סכום', money(Math.round(cp.total)), 'כולל מע"מ'),
      cp.avg != null ? kpi('מחיר ממוצע', money(cp.avg), perUnit(cp.unit)) : null,
      cp.last ? kpi('מחיר אחרון', money(cp.last.price), fmtDate(cp.last.date)) : null,
      cp.min != null && cp.max !== cp.min ? kpi('הזול / היקר', `${money(cp.min)} עד ${money(cp.max)}`) : null),
    compareCard ? h('div', { class: 'section' }, h('h3', {}, 'אצל כל ספק'), compareCard) : null] : null);

  // Every product: how much, for how much, how often, and its price per unit over the range.
  const change = (p) => (p.first && p.last && p.first !== p.last && p.first.price ? (p.last.price - p.first.price) / p.first.price : null);
  const changeBadge = (x) => (x == null ? h('span', { class: 'muted' }, '—') : h('span', { class: 'badge ' + (x > 0.03 ? 'warn' : x < -0.03 ? 'ok' : 'muted') }, '‎' +(Math.round(x * 1000) > 0 ? '+' : '') + Math.round(x * 1000) / 10 + '%'));
  // Merging: tick products and give them one name. Every name read for them, at every supplier and on every date, gets it
  // (the owner's name, kept apart from what was read); a name that is the one read is no alias.
  const sel = (ui.supSel ?? []).filter((id) => products.some((p) => p.id === id));
  const toggleSel = (id, on) => { const set = new Set(sel); if (on) set.add(id); else set.delete(id); ui.supSel = [...set]; render(); };
  const rawsOf = (ids) => [...new Set(allLines.filter((l) => ids.includes(l.id)).map((l) => l.raw))];
  const nameAll = (raws, v) => {
    data.productAlias ??= {};
    for (const raw of raws) { if (v === read.get(raw)) delete data.productAlias[raw]; else data.productAlias[raw] = v; }
    save();
  };
  const selP = products.filter((p) => sel.includes(p.id));
  const selUnits = [...new Set(selP.map((p) => p.unit))];
  const doMerge = () => {
    const v = document.getElementById('merge-name')?.value.trim();
    if (!v) return;
    nameAll(rawsOf(sel), v);
    ui.supSel = []; ui.supPick = null; ui.supProduct = selUnits.length === 1 ? v + '|' + selUnits[0] : null;
    note(`${selP.length > 1 ? 'אוחדו' : 'נקרא'} תחת השם "${v}".`, 'ok');
  };
  const mergeBar = selP.length ? h('div', { class: 'merge-bar' },
    h('div', {}, h('strong', {}, selP.length > 1 ? `${selP.length} מוצרים נבחרו: ` : 'מוצר נבחר: '), selP.map((p) => p.name).join(' + ')),
    selUnits.length > 1 ? h('div', { class: 'warn-text small' }, `שים לב: יחידות שונות (${selUnits.join(', ')}). אחרי האיחוד הם יופיעו באותו שם, שורה לכל יחידה.`) : null,
    h('div', { class: 'quick' }, h('span', { class: 'muted small' }, selP.length > 1 ? 'השם המשותף:' : 'השם החדש:'),
      h('input', { type: 'text', id: 'merge-name', list: 'product-names', value: [...selP].sort((a, b) => a.name.length - b.name.length)[0].name, onkeydown: (e) => { if (e.key === 'Enter') doMerge(); } }),
      h('button', { class: 'on', onclick: doMerge }, selP.length > 1 ? 'אחד' : 'שנה שם'),
      h('button', { class: 'link', onclick: () => { ui.supSel = []; render(); } }, 'ביטול'))) : null;
  const tableTip = 'המחירים כולל מע"מ (ירקות ופירות בלי), ליחידה שבה המוצר נמכר.\n"שינוי": המחיר האחרון מול הראשון בתקופה.\nלחיצה על מוצר פותחת את הדף שלו.\nלאיחוד מוצרים עם שמות שונים: סמן אותם בתיבה ותן להם שם אחד.';
  // New products: none of their names read was seen and approved yet. They stand apart on top of the list, to check
  // their name (rename, or give an existing product's name to merge them) and approve; then they join the list.
  // The products there were when this began count as approved.
  if (!data.productOk) { data.productOk = {}; for (const l of productLines(view()).lines) data.productOk[l.raw] = true; save(); }
  const isNewP = (p) => rawsOf([p.id]).every((raw) => !data.productOk[raw]);
  const approveP = (ps) => { for (const p of ps) for (const raw of rawsOf([p.id])) data.productOk[raw] = true; save(); render(); };
  const newP = products.filter(isNewP), oldP = products.filter((p) => !newP.includes(p));
  // A product's name edited in its row: Enter or leaving the box keeps it, Escape leaves it as it was. The name of
  // another product merges them.
  const renameInput = (p) => {
    let done = false;
    const keep = (v) => { if (done) return; done = true; ui.editProduct = null; v = v.trim(); if (v && v !== p.name) nameAll(rawsOf([p.id]), v); render(); };
    return h('input', { type: 'text', id: 'rename-' + p.id, list: 'product-names', value: p.name, title: 'Enter לשמירה, Esc לביטול. שם של מוצר קיים מאחד אותם',
      onkeydown: (e) => { if (e.key === 'Enter') keep(e.target.value); if (e.key === 'Escape') { done = true; ui.editProduct = null; render(); } },
      onblur: (e) => keep(e.target.value) });
  };
  const productRow = (p, isNew) => h('tr', { class: 'clickable' + (isNew ? ' new-row' : '') + (ui.supProduct === p.id ? ' active' : '') + (sel.includes(p.id) ? ' picked' : ''), title: 'לחץ לדף המוצר', onclick: () => selectProduct(p.id, true) },
      h('td', { class: 'sel', title: 'סמן כדי לאחד עם מוצרים אחרים', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', checked: sel.includes(p.id), onchange: (e) => toggleSel(p.id, e.target.checked) })),
      h('td', {}, h('button', { class: 'chart-dot' + (colorOf.has(p.id) ? ' on' : ''), title: colorOf.has(p.id) ? 'בהשוואה: לחץ להסרה' : 'הוסף להשוואה', onclick: (e) => { e.stopPropagation(); togglePick(p.id, !colorOf.has(p.id)); } }, h('i', { class: 'sw ' + (colorOf.get(p.id) ?? 'none') })),
        isNew ? h('span', { class: 'new-name', onclick: (e) => e.stopPropagation() },
          h('input', { type: 'text', list: 'product-names', value: p.name, title: 'השם שלך למוצר. שם של מוצר קיים מאחד אותם', onchange: (e) => { const v = e.target.value.trim(); if (v && v !== p.name) { nameAll(rawsOf([p.id]), v); render(); } } }),
          h('button', { class: 'small primary', onclick: () => approveP([p]) }, 'אשר'))
        : ui.editProduct === p.id ? h('span', { class: 'new-name', onclick: (e) => e.stopPropagation() }, renameInput(p))
        : h('span', { class: 'p-name' }, h('strong', {}, p.name),
          h('button', { class: 'edit-name', title: 'ערוך את שם המוצר', onclick: (e) => { e.stopPropagation(); ui.editProduct = p.id; render(); const el = document.getElementById('rename-' + p.id); el?.focus(); el?.select(); } }, '✎')), s.all ? h('div', { class: 'muted small' }, [...new Set(p.lines.map((l) => supName.get(l.inv.key) ?? ''))].join(' · ')) : null),
      h('td', { class: 'num' }, `${fmtQty(p.qty)} ${p.unit}`),
      h('td', { class: 'num' }, money(Math.round(p.total))),
      h('td', { class: 'num' }, String(p.deliveries)),
      h('td', { class: 'num' }, p.avg != null ? `${money(p.avg)} ${perUnit(p.unit)}` : '—'),
      h('td', { class: 'num' }, p.last ? money(p.last.price) : '—', p.last ? h('div', { class: 'muted small' }, fmtDate(p.last.date)) : null),
      h('td', { class: 'num' }, changeBadge(change(p))),
      h('td', {}, priceChart({ ...p, color: colorOf.get(p.id) ?? 'g0' }, from, to, true)));
  const productTable = products.length ? h('div', { class: 'card flush' },
    h('div', { class: 'card-head' }, h('h3', {}, `המוצרים (${products.length})`), h('span', { class: 'info', 'data-tip': tableTip }, 'ⓘ')),
    mergeBar,
    h('div', { class: 'scroll' }, h('table', { class: 'products' },
    h('thead', {}, h('tr', {}, h('th', { class: 'sel', title: 'סמן כדי לאחד' }, '⧉'), ['מוצר', 'כמות', 'סכום', 'אספקות', 'מחיר ממוצע', 'מחיר אחרון', 'שינוי', 'מגמה'].map((t, n) => h('th', { class: n && n < 7 ? 'num' : '' }, t)))),
    newP.length ? h('tbody', { class: 'new-products' },
      h('tr', { class: 'new-head' }, h('td', { colspan: 9 },
        h('div', { class: 'new-head-row' },
          h('span', {}, h('b', {}, `🆕 מוצרים חדשים (${newP.length})`), h('span', { class: 'muted small' }, ' · בדוק את השם: תקן אותו, או תן שם של מוצר קיים כדי לאחד, ואשר. אחרי האישור הם עוברים לרשימה.')),
          newP.length > 1 ? h('button', { class: 'link small', onclick: () => approveP(newP) }, `אשר את כולם (${newP.length})`) : null))),
      newP.map((p) => productRow(p, true))) : null,
    h('tbody', {}, oldP.map((p) => productRow(p, false))),
    h('tfoot', {}, h('tr', { class: 'strong' }, h('td', {}), h('td', {}, 'סה"כ מוצרים'), h('td', {}), h('td', { class: 'num' }, money(Math.round(products.reduce((t, p) => t + p.total, 0)))), h('td', { colspan: 5 })))))) : null;

  // One product: its numbers, its price over time, how much was bought each period, and each delivery.
  const cp = products.find((p) => p.id === ui.supProduct);
  // All suppliers together: the product at each supplier, side by side (a line for each in the price chart).
  const bySup = cp && s.all ? [...new Set(cp.lines.map((l) => l.inv.key))].map((k, n) => {
    const ls = cp.lines.filter((l) => l.inv.key === k), priced = cp.priced.filter((l) => l.inv.key === k), qp = priced.reduce((t, l) => t + l.qty, 0);
    return { key: k, name: supName.get(k) ?? '?', unit: cp.unit, color: n < 9 ? 'g' + (n + 1) : 'g0', priced, qty: ls.reduce((t, l) => t + (l.qty ?? 0), 0), total: ls.reduce((t, l) => t + (l.total ?? 0), 0),
      deliveries: new Set(ls.filter((l) => l.qty > 0).map((l) => l.inv.id)).size, avg: qp ? priced.reduce((t, l) => t + l.price * l.qty, 0) / qp : null, last: priced.at(-1) };
  }).sort((a, b) => b.qty - a.qty) : null;
  const cheapest = bySup?.length > 1 ? bySup.filter((x) => x.avg != null).sort((a, b) => a.avg - b.avg)[0] : null;
  const compareCard = bySup ? h('table', { class: 'mini' },
    h('thead', {}, h('tr', {}, ['ספק', 'כמות', 'אספקות', 'מחיר ממוצע', 'מחיר אחרון'].map((t, n) => h('th', { class: n ? 'num' : '' }, t)))),
    h('tbody', {}, bySup.map((x) => h('tr', {},
      h('td', {}, h('i', { class: 'sw ' + x.color }), ' ', x.name, x === cheapest ? h('span', { class: 'badge ok small-badge' }, 'הכי זול') : null),
      h('td', { class: 'num' }, `${fmtQty(x.qty)} ${x.unit}`), h('td', { class: 'num' }, String(x.deliveries)),
      h('td', { class: 'num' }, x.avg != null ? `${money(x.avg)} ${perUnit(x.unit)}` : '—',
        cheapest && x !== cheapest && x.avg != null ? h('div', { class: 'muted small' }, `+${Math.round((x.avg / cheapest.avg - 1) * 100)}% מ${cheapest.name}`) : null),
      h('td', { class: 'num' }, x.last ? money(x.last.price) : '—', x.last ? h('div', { class: 'muted small' }, fmtDate(x.last.date)) : null))))) : null;
  // The names read that make up this product, each one can be taken out again; and the product's name, to rename it.
  const members = cp ? rawsOf([cp.id]).map((raw) => ({ raw, desc: read.get(raw), sup: supName.get(raw.slice(0, raw.indexOf('|'))) ?? '', aliased: !!data.productAlias?.[raw] })) : [];
  const membersCard = cp ? h('div', { class: 'members' },
    h('div', { class: 'quick' }, h('span', { class: 'muted small' }, 'שם המוצר:'),
      h('input', { type: 'text', list: 'product-names', value: cp.name, title: 'שינוי השם חל על כל השמות שמתחת', onchange: (e) => {
        const v = e.target.value.trim();
        if (!v || v === cp.name) return;
        nameAll(members.map((m) => m.raw), v); ui.supProduct = v + '|' + cp.unit; render();
      } })),
    h('div', { class: 'muted small' }, members.length > 1 ? `מאחד ${members.length} שמות מהחשבוניות:` : 'השם בחשבוניות:'),
    h('ul', { class: 'members-list' }, members.map((m) => h('li', {},
      s.all ? h('span', { class: 'chip' }, m.sup) : null, ' ', m.desc,
      m.aliased && members.length > 1 ? h('button', { class: 'link small', title: 'להוציא את השם הזה מהאיחוד', onclick: () => { delete data.productAlias[m.raw]; save(); render(); } }, 'הפרד') : null)))) : null;
  // The product in focus: shown in the comparison card above (its charts and numbers); here its names and purchases.
  const keep = picked.find((p) => p.id === cp?.id);
  if (cp) cp.color = keep?.color ?? 'g1';
  // Its charts start a little before its first purchase, not at the page's first invoice.
  const pFrom = cp ? (() => { const d = cp.lines.map((l) => l.date).sort()[0]; return d > from ? addDays(d, -Math.max(3, Math.round((Date.parse(to) - Date.parse(d)) / 864e5 * 0.05))) : from; })() : from;
  const productCard = cp ? h('div', { id: 'product-page' },
    fold('product-names', `שם המוצר והשמות שהוא מאחד (${members.length})`, membersCard),
    h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h3', {}, `כל הרכישות (${cp.lines.length})`)), h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['תאריך', ...(s.all ? ['ספק'] : []), 'חשבונית', 'כפי שנכתב', 'כמות', 'מחיר ' + perUnit(cp.unit), 'סכום'].map((t, n, a) => h('th', { class: n >= a.length - 3 ? 'num' : '' }, t)))),
      h('tbody', {}, [...cp.lines].sort((a, b) => b.date.localeCompare(a.date)).map((l) => h('tr', { class: 'clickable', 'data-file': '1', 'data-id': l.inv.id, title: 'לחץ לפתיחת החשבונית', onclick: () => openFile(l.inv) },
        h('td', {}, fmtDate(l.date)), s.all ? h('td', {}, supName.get(l.inv.key) ?? '') : null, h('td', {}, l.inv.number ?? '—'), h('td', { class: 'muted small' }, l.desc),
        h('td', { class: 'num' }, `${fmtQty(l.qty)} ${l.unit}`,
          l.credits ? l.credits.map((c) => h('div', { class: 'credit-note small' }, c.priceDiff ? `זיכוי הפרש מחיר ${money(c.total)}` : `זוכו ${fmtQty(-c.qty)} ${l.unit}`)) : null,
          l.creditLine ? h('div', { class: 'credit-note small' }, l.linked ? `זיכוי על חשבונית ${l.linked.number ?? ''}` : 'זיכוי לא משויך') : null),
        h('td', { class: 'num' }, l.price != null ? money(l.price) : '—'), h('td', { class: 'num' }, money(l.total))))))))) : null;

  // Invoices in the range where the reading found no lines at all (it may have missed them). An invoice whose lines are
  // all fees or delivery (a platform's commission invoice) is a service, not a missed reading; a receipt lists none.
  const bare = invs.filter((i) => Array.isArray(i.items) && !i.items.length && i.docType !== 'receipt');
  const bareCard = bare.length ? h('div', {}, h('p', { class: 'muted small' }, 'אולי הקריאה פספסה אותן; אפשר לפתוח ולקרוא שוב:'),
    h('ul', { class: 'terms-notes' }, bare.map((i) => h('li', {}, h('a', { class: 'link', href: '#', onclick: (e) => { e.preventDefault(); openFile(i); } }, `${fmtDate(i.date)} · ${i.number ?? ''} · ${money(signed(i))}`))))) : null;

  // The owner's names for the products: the same name merges products; "not a product" leaves a line out.
  const raws = [...names].map(([raw, c]) => ({ raw, descs: [...c].sort((a, b) => b[1] - a[1]).map((x) => x[0]), n: [...c.values()].reduce((a, b) => a + b, 0) })).sort((a, b) => b.n - a.n);
  const setName = (raw, v) => { data.productAlias ??= {}; v = v.trim(); if (v && v !== read.get(raw)) data.productAlias[raw] = v; else delete data.productAlias[raw]; save(); render(); };
  const setHidden = (raw, on) => { data.productHidden ??= {}; if (on) data.productHidden[raw] = 1; else delete data.productHidden[raw]; save(); render(); };
  const known = [...new Set([...knownAll, ...raws.map((r) => data.productAlias?.[r.raw] || read.get(r.raw))])].sort((a, b) => a.localeCompare(b, 'he'));
  const files = s.invs.filter((i) => i.fileName || i.driveId || i.link);
  // A name used elsewhere that this one contains, or that contains it ("חזה עוף" and "חזה עוף שלם קפוא"): offered with a click.
  const similar = (name) => { const a = norm(name); return known.filter((n) => n !== name && norm(n).length >= 3 && (a.includes(norm(n)) || norm(n).includes(a))).slice(0, 3); };
  const supOf = (raw) => supName.get(raw.slice(0, raw.indexOf('|'))) ?? '';
  if (s.all) raws.sort((a, b) => (data.productAlias?.[a.raw] || read.get(a.raw)).localeCompare(data.productAlias?.[b.raw] || read.get(b.raw), 'he'));
  const namesCard = raws.length ? fold('products', s.all ? `שמות המוצרים מכל הספקים (${raws.length})` : `שמות המוצרים של ${s.name} (${raws.length})`,
    h('p', { class: 'muted' }, 'השם כפי שנקרא מהחשבונית, ומשמאל שם שלך. מוצרים עם אותו שם (ואותה יחידה) מתאחדים לשורה אחת, גם אצל אותו ספק (למשל "חזה עוף טרי" ו"חזה עוף") וגם בין ספקים, בלשונית "מוצרים". שמות שכבר נתת מוצעים בהקלדה, ושם דומה מספק אחר מוצע בלחיצה. "לא מוצר" מוציא שורה מהחשבון (פיקדון, הובלה...). מה שנקרא נשמר כמו שהוא.'),
    h('datalist', { id: 'product-names' }, known.map((n) => h('option', { value: n }))),
    raws.map((r) => { const cur = data.productAlias?.[r.raw] || read.get(r.raw); return h('div', { class: 'item' + (data.productHidden?.[r.raw] ? ' hidden-product' : '') },
      h('div', {}, s.all ? h('span', { class: 'chip' }, supOf(r.raw)) : null, ' ', r.descs[0], r.descs.length > 1 ? h('span', { class: 'muted small' }, ' · גם: ' + r.descs.slice(1, 4).join(', ')) : null, h('span', { class: 'muted small' }, ` · ${r.n} שורות`),
        s.all && data.productAlias?.[r.raw] ? h('div', { class: 'small' }, '← ', h('strong', {}, cur)) : null),
      h('div', { class: 'pname' },
        similar(cur).map((n) => h('button', { class: 'link small', title: 'לתת לו את השם הזה', onclick: () => setName(r.raw, n) }, '← ' + n)),
        h('input', { type: 'text', list: 'product-names', value: data.productAlias?.[r.raw] ?? '', placeholder: read.get(r.raw), onchange: (e) => setName(r.raw, e.target.value) }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!data.productHidden?.[r.raw], onchange: (e) => setHidden(r.raw, e.target.checked) }), 'לא מוצר'))); }),
    s.all ? null : h('div', { class: 'toolbar' }, h('button', { disabled: !!ui.busy || !ui.token, onclick: () => { if (confirm(`לקרוא שוב את פירוט המוצרים של ${files.length} חשבוניות? השמות שנתת נשמרים.`)) readItemsAll(files); } }, `קרא שוב את כל הפירוט (${files.length})`))) : null;

  const empty = !lines.length ? h('div', { class: 'card center muted' }, unread.length ? 'קרא את פירוט המוצרים כדי לראות כמויות ומחירים.' : 'אין שורות מוצרים בתקופה הזאת.') : null;
  // One thing at a time: the overview (the chart, then the products), or one product's page; what is kept for checking
  // (orders, delivery notes, invoices with no lines, names) folded below.
  const more = [ordersCard, notesCard, bareCard ? fold('bare', `חשבוניות בלי שורות מוצרים (${bare.length})`, bareCard) : null, namesCard].filter(Boolean);
  return h('div', { class: 'sup-page' }, head, readCard, creditCard,
    [chart(), productCard, empty, productTable],
    more.length ? [h('h3', { class: 'group-title' }, 'עוד'), more] : null);
}

/** Prices per unit over the range, a line for each product: one product small in the products table, or one or more
 *  with axes. Time runs right to left, as the page reads; each point is a delivery (its details on hover). */
/** Quantity (or shekels) over time: a point on every day something was bought, placed by its date, joined by a line;
 *  a line for every product. Time runs right to left, as the page reads. */
export function lineChart(series, from, to, fmtVal, onPick, wide = false) {
  series = series.filter((s) => s.pts.length);
  if (!series.length) return h('p', { class: 'muted' }, 'אין רכישות בתקופה.');
  const W = wide ? 900 : 560, H = wide ? 260 : 230, padL = 10, padR = 64, padT = 12, padB = 26;
  const t0 = Date.parse(from), t1 = Math.max(Date.parse(to), t0 + 864e5);
  const hi = Math.max(...series.flatMap((s) => s.pts.map((p) => p.v))) * 1.1 || 1;
  const x = (d) => W - padR - ((Date.parse(d) - t0) / (t1 - t0)) * (W - padL - padR);
  const y = (v) => padT + (1 - v / hi) * (H - padT - padB);
  const kids = [];
  for (const v of [0, hi / 2, hi]) kids.push(svg('line', { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: 'grid-line' }), svg('text', { x: W - padR + 6, y: y(v) + 4, class: 'axis' }, fmtVal(v < 10 ? Math.round(v * 10) / 10 : Math.round(v))));
  for (const [f, anchor] of [[0, 'end'], [1 / 3, 'middle'], [2 / 3, 'middle'], [1, 'start']]) {
    const d = new Date(t0 + f * (t1 - t0)).toISOString().slice(0, 10);
    kids.push(svg('text', { x: x(d), y: H - 6, class: 'axis', 'text-anchor': anchor }, fmtDate(d)));
  }
  for (const { p, pts } of series) {
    kids.push(svg('polyline', { points: pts.map((q) => `${x(q.d)},${y(q.v)}`).join(' '), class: 'price-line ' + p.color }));
    for (const q of pts) kids.push(svg('circle', { cx: x(q.d), cy: y(q.v), r: 4.5, class: 'price-dot ' + p.color + (onPick ? ' go' : ''), 'data-tip': q.tip, onclick: onPick ? () => onPick(p.id) : null }));
  }
  return svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'price-chart', direction: 'ltr' }, kids);
}

export function priceChart(ps, from, to, small = false, wide = false) {
  ps = (Array.isArray(ps) ? ps : [ps]).filter((p) => p.priced.length);
  if (!ps.length) return small ? h('span', { class: 'muted' }, '—') : null;
  const all = ps.flatMap((p) => p.priced);
  const W = small ? 120 : wide ? 900 : 560, H = small ? 28 : wide ? 260 : 230, padL = small ? 4 : 10, padR = small ? 4 : 64, padT = small ? 4 : 12, padB = small ? 4 : 26;
  const t0 = Date.parse(from), t1 = Math.max(Date.parse(to), t0 + 864e5);
  let lo = Math.min(...all.map((l) => l.price)), hi = Math.max(...all.map((l) => l.price));
  // At least 10% of the price above and below: a few agorot of rounding is not a slope.
  const pad = Math.max((hi - lo) * 0.15, hi * 0.1) || 1;
  lo = Math.max(0, lo - pad); hi += pad;
  const x = (d) => W - padR - ((Date.parse(d) - t0) / (t1 - t0)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
  const tip = (p, l) => (ps.length > 1 ? p.name + '\n' : '') + `${fmtDate(l.date)} · ${money(l.price)} ${perUnit(p.unit)}\n${fmtQty(l.qty)} ${p.unit} · ${money(l.total)}` + (l.inv.number ? ` · חשבונית ${l.inv.number}` : '');
  const kids = [];
  if (!small) {
    for (const v of [lo, (lo + hi) / 2, hi]) kids.push(svg('line', { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: 'grid-line' }), svg('text', { x: W - padR + 6, y: y(v) + 4, class: 'axis' }, money(Math.round(v * 10) / 10)));
    if (ps.length === 1 && ps[0].avg != null) kids.push(svg('line', { x1: padL, x2: W - padR, y1: y(ps[0].avg), y2: y(ps[0].avg), class: 'avg-line' }, svg('title', {}, 'ממוצע ' + money(ps[0].avg))));
    // Dates under the line: the ends and two between them.
    for (const [f, anchor] of [[0, 'end'], [1 / 3, 'middle'], [2 / 3, 'middle'], [1, 'start']]) {
      const d = new Date(t0 + f * (t1 - t0)).toISOString().slice(0, 10);
      kids.push(svg('text', { x: x(d), y: H - 6, class: 'axis', 'text-anchor': anchor }, fmtDate(d)));
    }
  }
  for (const p of ps) {
    kids.push(svg('polyline', { points: p.priced.map((l) => `${x(l.date)},${y(l.price)}`).join(' '), class: 'price-line ' + p.color }));
    for (const l of p.priced) kids.push(svg('circle', { cx: x(l.date), cy: y(l.price), r: small ? 2.2 : 4.5, class: 'price-dot ' + p.color, 'data-tip': tip(p, l) }));
  }
  return svg('svg', { viewBox: `0 0 ${W} ${H}`, class: small ? 'spark' : 'price-chart', direction: 'ltr' }, kids);
}

