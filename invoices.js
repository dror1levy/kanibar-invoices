// What an invoice is: the business itself, the supplier key, the category, the checks, the list the page shows, and the product lines.
import { CATEGORIES, LANDLORDS, OTHER, SHARED_DOMAINS, START, UNITS, VAT_RATE } from './const.js?v=1';
import { CONFIG } from './config.js?v=3';
import { addDays, fmtDate, fromName, has, norm } from './dom.js?v=1';
import { data, ui } from './state.js?v=1';
import { savedAt } from './store.js?v=1';

// The business an invoice must be addressed to: its name, the owner's name, or the tax id.
// The owner enters them on the page; they are kept only in the owner's data in Drive, never in this
// (public) code.
export const ourNames = () => ['קניבר', 'kanibar', ...(data.business?.names ?? [])];
export const ourIds = () => data.business?.ids ?? [];
/** 'ok' when addressed to us, 'other' when to someone else, 'unknown' when the reading found no customer. */
// A name as printed, without what a receipt splits or spells loosely: spaces, alef, quotes, dots and dashes.
export const squash = (x) => String(x ?? '').toLowerCase().replace(/[\sא"'״׳.\-–]/g, '');
export function buyerStatus(inv) {
  const named = (x) => ourNames().some((n) => squash(n) && squash(x).includes(squash(n)));
  if (ourIds().some((id) => inv.buyerTaxId?.includes(id)) || named(inv.buyerName) || named(inv.notes)) return 'ok';
  if (inv.buyerTaxId == null && inv.buyerName == null) return 'unknown';
  return 'other';
}
// The sender of an email names its supplier; the sender of a WhatsApp message is whoever forwarded the photo (kept
// in inv.from, shown in its panel), never the supplier.
export const senderName = (inv) => (inv.source === 'whatsapp' ? '' : fromName(inv.from));
export const landlordOf = (inv) => LANDLORDS.find(([name]) => has(` ${inv.supplier ?? ''} ${senderName(inv)} `, name));

export const domainOf = (inv) => (/@([^>\s]+)/.exec(inv.from ?? '')?.[1] ?? '').toLowerCase().replace(/^(mail|notifications?|noreply|info|dpd)\./, '');
/** A tax id worth grouping by. An Israeli company or person number has at most 9 digits: a longer run of digits is
 *  something else the reading took for it (a phone number, 05x-xxxxxxx). */
export const realId = (t) => (t && !/^\d{10,}$/.test(String(t).replace(/[\s-]/g, '')) ? t : null);
/** A supplier's name without the company suffix, to match the same supplier written with or without it. */
export const baseName = (s) => norm(s).replace(/(^|\s)(בע\s?מ|בעמ|ltd|inc)(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
/** Sender domain → the one tax id its documents carry (not ours, not a shared sender), and the same by the supplier's
 *  name; rebuilt whenever the data is saved or replaced. */
export let keyCache = { list: null, n: 0, at: -1, domains: new Map(), names: new Map() };
export function keyMaps() {
  if (keyCache.list === data.invoices && keyCache.n === data.invoices.length && keyCache.at === savedAt) return keyCache;
  const byDomain = new Map(), byName = new Map();
  const add = (m, k, id) => { if (k) (m.get(k) ?? m.set(k, new Set()).get(k)).add(id); };
  for (const i of data.invoices) {
    const id = realId(i.taxId);
    if (!id || ourIds().some((x) => String(id).includes(x))) continue;
    const d = domainOf(i);
    if (d && !SHARED_DOMAINS.includes(d)) add(byDomain, d, id);
    add(byName, baseName(i.supplier), id);
  }
  const one = (m) => new Map([...m].filter(([, ids]) => ids.size === 1).map(([k, ids]) => [k, [...ids][0]]));
  keyCache = { list: data.invoices, n: data.invoices.length, at: savedAt, domains: one(byDomain), names: one(byName) };
  return keyCache;
}
/** The supplier key an invoice is grouped by: its tax id, else the tax id its sender's other documents carry, else the
 *  one carried by the documents of the same name, else its normalized name. */
export const supplierKey = (inv) => {
  const own = realId(inv.taxId);
  if (own) return 'id:' + own;
  const m = keyMaps();
  const id = m.domains.get(domainOf(inv)) ?? m.names.get(baseName(inv.supplier));
  return id ? 'id:' + id : 'n:' + norm(inv.supplier || senderName(inv) || '?');
};
/** A name the reading got right: only Hebrew, Latin, digits and punctuation (no stray letters of other scripts). */
export const cleanName = (s) => /^[֐-׿a-zA-Z0-9\s"'״׳.,()\-–&+/]+$/.test(s ?? '');

// A keyword counts only at the start of a word, after at most one Hebrew prefix letter (ו, ה, ב...):
// "מים" is in "המים" but not in "תשלומים".
export const wordRe = new Map();
export const hasWord = (text, w) => {
  if (!wordRe.has(w)) wordRe.set(w, new RegExp(`(^|[^\\p{L}\\p{N}])[והבלמשכ]?${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu'));
  return wordRe.get(w).test(text);
};
export function guessCategory(inv) {
  const text = ` ${inv.supplier ?? ''} ${inv.from ?? ''} ${inv.description ?? ''} `;
  // A landlord's name decides only when nothing else in the name does ("משה ירקות" is produce).
  return CATEGORIES.find(([, words]) => words.some((w) => hasWord(text, w)))?.[0] ?? (landlordOf(inv) ? 'שכירות' : OTHER);
}
export const categoryOf = (inv) => inv.category || data.supplierCategory[supplierKey(inv)] || guessCategory(inv);
/** The invoice's place: set on it, set for its supplier, or a landlord's place for rent; else null. */
export const locationOf = (inv, category) => inv.location || data.supplierLocation?.[supplierKey(inv)] || (category === 'שכירות' ? landlordOf(inv)?.[1] : null) || null;

/**
 * The details an invoice must carry to count by itself (must), and one worth knowing (the VAT of a tax invoice):
 * { id, name, ok, must, why }. The owner can approve an invoice whatever they say.
 */
export function invoiceChecks(inv, buyer) {
  const tax = /tax_invoice|credit_note/.test(inv.docType ?? 'tax_invoice');
  const bad = inv.taxId && !realId(inv.taxId);
  return [
    { id: 'supplier', name: 'ספק', ok: !!inv.supplier?.trim(), must: true },
    { id: 'taxId', name: 'ח.פ של הספק', ok: !!realId(inv.taxId), must: true, why: bad ? `נקרא "${inv.taxId}": יותר מ-9 ספרות, כנראה מספר טלפון` : 'לא נקרא מספר עוסק של הספק' },
    { id: 'number', name: 'מספר מסמך', ok: !!String(inv.number ?? '').trim(), must: true },
    { id: 'date', name: 'תאריך', ok: !!inv.date, must: true },
    { id: 'total', name: 'סכום', ok: inv.total != null, must: true },
    { id: 'buyer', name: 'על שם העסק', ok: buyer === 'ok', must: true, why: buyer === 'unknown' ? 'לא כתוב שם לקוח' : 'שם הלקוח לא נמצא בפרטי העסק שבהגדרות' },
    { id: 'vat', name: 'מע"מ', ok: !tax || inv.vat != null, must: false, why: 'לא נקרא סכום מע"מ (לא חובה, אבל בלעדיו אי אפשר לקזז)' },
  ];
}

/** Invoices with their derived fields; duplicates (same supplier and number) are marked. */
export function view() {
  const seen = new Map();
  const same = new Map();
  // Each supplier's name: the one read most often among the clean ones, preferring documents that carry the tax id.
  const counts = new Map();
  for (const inv of data.invoices) {
    if (!inv.supplier) continue;
    const c = counts.get(supplierKey(inv)) ?? new Map();
    c.set(inv.supplier, (c.get(inv.supplier) ?? 0) + (cleanName(inv.supplier) ? 100 : 0) + (inv.taxId ? 10 : 0) + 1);
    counts.set(supplierKey(inv), c);
  }
  const names = new Map([...counts].map(([k, c]) => [k, [...c].sort((a, b) => b[1] - a[1])[0][0]]));
  // A receipt for a payment of a tax invoice that is already here is not a second expense: it is
  // "covered" when the same supplier has a tax invoice of the same total within 120 days before it.
  const taxInvoices = data.invoices.filter((i) => i.docType === 'tax_invoice' && i.total != null && i.date && !i.excluded && i.status === 'ok');
  const coveredBy = (r) => taxInvoices.find((t) => supplierKey(t) === supplierKey(r) && Math.abs(t.total - r.total) < 1 &&
    Date.parse(r.date) - Date.parse(t.date) >= -7 * 864e5 && Date.parse(r.date) - Date.parse(t.date) <= 120 * 864e5);
  return [...data.invoices].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.added - b.added).map((inv) => {
    // Not an expense: a sales invoice the business issued itself (to Wolt, HAAT...), or a delivery platform's
    // payout summary (Wolt's netting / sales report), which only adds up invoices that are already here.
    const notExpense = inv.keepAsInvoice || inv.status !== 'ok' ? null
      : ourIds().some((id) => inv.taxId?.includes(id)) || ourNames().some((n) => norm(inv.supplier) === norm(n)) ? 'מסמך מכירה של העסק (הכנסה)'
      : /^(netting|sales)_report/i.test(inv.fileName ?? '') ? 'דוח סיכום תשלומים של וולט' : null;
    const key = supplierKey(inv);
    // Only expense invoices are compared for duplicates: a sales invoice and Wolt's sales report carry the same
    // number, and neither is an expense, so neither is a duplicate (nor makes another one a duplicate).
    const compared = inv.status === 'ok' && !notExpense;
    const dupKey = compared && inv.number ? key + '|' + (inv.docType ?? '') + '|' + String(inv.number).replace(/\D/g, '') : null;
    // Also a duplicate: the same supplier name, day and total as another document (two emails about one payment,
    // where the reading got the tax id differently each time).
    const sameKey = compared && inv.supplier && inv.date && inv.total != null ? `${norm(inv.supplier)}|${inv.docType ?? ''}|${inv.date}|${Math.round(inv.total * 100)}` : null;
    const dup = !!inv.manualDup || (!inv.keep && ((dupKey && seen.has(dupKey)) || (sameKey && same.has(sameKey))));
    // The document it repeats: the first one with the same number, or the same name, day and total.
    const dupOf = dup ? (dupKey && seen.get(dupKey)) || (sameKey && same.get(sameKey)) || null : null;
    if (dupKey && !seen.has(dupKey)) seen.set(dupKey, inv.id);
    if (sameKey && !same.has(sameKey)) same.set(sameKey, inv.id);
    const covered = inv.docType === 'receipt' && !inv.keep && inv.total != null && inv.date ? coveredBy(inv) : null;
    const early = !!inv.date && inv.date < START;
    // Addressed to the business? Added by hand or approved by the owner counts as yes.
    const buyer = inv.source === 'manual' || inv.approved ? 'ok' : buyerStatus(inv);
    // The details it must carry to count by itself; one that lacks any waits for the owner, who can approve it anyway.
    // One added by hand was filled in by the owner.
    const checks = invoiceChecks(inv, inv.source === 'manual' ? 'ok' : buyerStatus(inv));
    const missing = inv.status === 'ok' && !notExpense && inv.source !== 'manual' && !inv.approved ? checks.filter((c) => c.must && !c.ok) : [];
    const waiting = missing.length > 0;
    // Needs completing: an invoice still counted that lacks something; not one marked as not an invoice.
    const needsCheck = !inv.excluded && !dup && !covered && !early && !waiting && !notExpense && inv.status !== 'not' && (inv.status !== 'ok' || inv.total == null || !inv.date);
    const category = categoryOf(inv);
    // The name shown is the owner's short name for the supplier (kept in Drive); the CSV keeps the legal one.
    const legalName = names.get(key) ?? (inv.supplier || senderName(inv) || 'ספק לא זוהה');
    const counted = !inv.excluded && !dup && !covered && !early && !waiting && !notExpense && inv.status !== 'not' && !inv.recheck;
    // A red flag: a receipt that is counted as an expense, with no tax invoice for it here, so no VAT or tax to claim.
    // Municipal tax (ארנונה) never comes with a tax invoice; the owner can mark any other one as fine too.
    const noTaxInvoice = counted && inv.docType === 'receipt' && !inv.receiptOk && category !== 'ארנונה';
    return { ...inv, key, legalName, supplierName: data.supplierAlias?.[key] || legalName, category, location: locationOf(inv, category), dup, dupOf, needsCheck, early,
      covered: covered ? covered.number ?? fmtDate(covered.date) : null, buyer, checks, missing, waiting, notExpense, counted, noTaxInvoice };
  });
}
export const signed = (inv) => (inv.total == null ? null : inv.docType === 'credit_note' ? -Math.abs(inv.total) : inv.total);
// The list filters: each a set of values picked (empty: all of them; '-' alone: none); ui.f[key].
export const picked = (k) => ui.f?.[k] ?? [];
export const pass = (k, v) => !picked(k).length || picked(k).includes(v);
export const inPeriod = (inv) => pass('year', inv.date?.slice(0, 4)) && pass('month', inv.date?.slice(5, 7));

export function unitOf(u) {
  const s = String(u ?? '').trim().replace(/[״”“]/g, '"').replace(/[׳’`]/g, "'").replace(/''/g, '"').replace(/\s+/g, '');
  // No unit, or a number where the unit should be: counted by the unit.
  if (!s || /^[\d.,]+$/.test(s)) return ["יח'", 1];
  for (const [re, name, f] of UNITS) if (re.test(s)) return [name, f];
  return [s, 1];
}
/** A product as read, for one supplier: its name in lower case without punctuation. The owner's name for it and
 *  "not a product" are kept by this key (data.productAlias, data.productHidden), apart from what was read. */
export const productRaw = (supKey, desc) => supKey + '|' + norm(desc);
/** The product lines of these invoices: quantity in the product's unit and amounts before VAT, negative for a credit
 *  note or a returned item; each with its product's name (the owner's, else the description read most often). */
export function productLines(invs) {
  const out = [], names = new Map();
  for (const i of invs) {
    if (!i.items?.length || !i.date) continue;
    const credit = i.docType === 'credit_note' ? -1 : 1;
    // Shown with VAT, as paid: line prices written before VAT get it added when the invoice charges VAT (produce has
    // none, and stays as is). A delivery note says nothing of VAT; its supplier's invoice charges it.
    const charges = (i.vat ?? 0) !== 0 || (i.docType === 'delivery_note' && i.vat == null);
    const vat = i.itemsVat || !charges ? 1 : 1 / VAT_RATE;
    for (const l of i.items) {
      // A mark beside the name ("טחון בקר קפוא *") is not part of it.
      const desc = String(l.desc ?? '').replace(/[*#]+/g, ' ').replace(/\s+/g, ' ').trim();
      if ((l.kind ?? 'product') !== 'product' || !desc) continue;
      const raw = productRaw(i.key, desc);
      const c = names.get(raw) ?? names.set(raw, new Map()).get(raw);
      c.set(desc, (c.get(desc) ?? 0) + 1);
      if (data.productHidden?.[raw]) continue;
      const [unit, f] = unitOf(l.unit);
      const sign = credit < 0 ? -1 : (l.total ?? l.qty ?? 0) < 0 ? -1 : 1;
      const qty = l.qty != null ? Math.abs(l.qty) * f * sign : null;
      const amount = l.total != null ? Math.abs(l.total) : l.qty != null && l.price != null ? Math.abs(l.qty * l.price) : null;
      const total = amount == null ? null : (amount / vat) * sign;
      const price = qty && total != null ? total / qty : l.price != null ? Math.abs(l.price) / vat / f : null;
      out.push({ inv: i, raw, desc, unit, qty, total, price, date: i.date });
    }
  }
  const read = new Map([...names].map(([k, c]) => [k, [...c].sort((a, b) => b[1] - a[1])[0][0]]));
  for (const l of out) { l.name = data.productAlias?.[l.raw] || read.get(l.raw); l.id = l.name + '|' + l.unit; }
  return { lines: out, read, names };
}

/**
 * The invoice a credit note credits: the one chosen by hand; else the one whose number is printed on it; else the
 * supplier's invoice up to 60 days before it with the most of its products, in at least the credited quantity (the
 * latest of them). Two as good on the same day: none, it is not guessed. how says which way it was found.
 */
export function linkCredit(c, all) {
  const digits = (x) => String(x ?? '').replace(/\D/g, '');
  const mine = (i) => i.key === c.key && i.id !== c.id && i.docType !== 'credit_note' && !i.excluded;
  if (c.creditFor === 'none') return { target: null, how: 'none' };
  if (c.creditFor) { const t = all.find((i) => i.id === c.creditFor); if (t) return { target: t, how: 'manual' }; }
  if (c.refNumber && digits(c.refNumber)) { const t = all.find((i) => mine(i) && digits(i.number) === digits(c.refNumber)); if (t) return { target: t, how: 'number' }; }
  if (!c.items?.length || !c.date) return { target: null, how: null };
  const cl = productLines([c]).lines;
  if (!cl.length) return { target: null, how: null };
  const lo = addDays(c.date, -60);
  const scored = all.filter((i) => mine(i) && i.items?.length && i.date && i.date <= c.date && i.date >= lo).map((i) => {
    const ls = productLines([i]).lines;
    return { i, n: cl.filter((x) => ls.some((l) => l.raw === x.raw && Math.abs(l.qty ?? 0) >= Math.abs(x.qty ?? 0))).length };
  }).filter((x) => x.n).sort((a, b) => b.n - a.n || b.i.date.localeCompare(a.i.date));
  if (!scored.length) return { target: null, how: null };
  if (scored[1] && scored[1].n === scored[0].n && scored[1].i.date === scored[0].i.date) return { target: null, how: 'ambiguous' };
  return { target: scored[0].i, how: 'match' };
}
export const CREDIT_HOW = { manual: 'נבחרה ידנית', number: 'לפי מספר החשבונית שכתוב בזיכוי', match: 'לפי אותו מוצר וכמות בחשבונית קודמת של הספק' };

// authuser picks the restaurant account, or asks to sign in to it; /u/<email>/ gave a 404 when that account was not signed in.
export const emailUrl = (inv) => `https://mail.google.com/mail/?authuser=${encodeURIComponent(ui.email || CONFIG.expectedEmail || 0)}#all/${inv.emailId}`;

