// Kanibar management (ניהול קניבר): the restaurant's invoices, suppliers and products in one page.
// Finds invoice emails in Gmail (and delivery notes, WhatsApp exports and files shared to the
// installed app), reads each one with Gemini (supplier, date, amounts, product lines), sorts them
// into categories, and shows expenses, platform income, suppliers and products over time.
// Everything is saved as one JSON file in the restaurant's Drive. APP below stays 'kanibar-invoices':
// it is how the saved data is found in Drive.

import { CONFIG } from './config.js?v=3';
import { client as gmailClient, candidates, isEncrypted, mimeType } from './gmail.js?v=3';
import { PLAT_V, cleanLines, needsPlatRead, platTables, CATS } from './platlines.js?v=1';
import { readInvoice } from './reader.js?v=14';
import { unzip, chatName, chatIndex, nameDate, isCandidate, isZip, isText } from './whatsapp.js?v=2';
import { MEAT_V, KINDS, BUNS, dishKey, readReport, meatSold, bunsSold, bunGuess, bunsPerPack, xlsxRows } from './meat.js?v=2';

const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/cloud-platform';
const APP = 'kanibar-invoices';
const LOCAL = 'kanibar-state';
// The copy Drive last had, kept to tell, when the phone and the computer both worked, which side changed what.
const BASE = 'kanibar-base';
const AUTH = 'kanibar-auth';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
// From two weeks before the activity started: a June bill or rent may be emailed a little early.
const QUERY = '{חשבונית invoice קבלה receipt "חשבון תקופתי" filename:pdf "הדוח החודשי" "דוח חודשי" "monthly report" "הודעת תשלום"} after:2026/05/15 -in:sent -in:drafts -in:chats';
const SKIP_WORDS = ['תעודת משלוח', 'delivery note', 'הצעת מחיר', 'quote', 'order confirmation', 'אישור הזמנה'];
const TAX_WORDS = ['חשבונית', 'invoice', 'קבלה', 'receipt'];
// A delivery platform's monthly report: its file (or the link to it) tells the orders and the cash part.
const REPORT_WORDS = ['הדוח החודשי', 'דוח חודשי', 'monthly report'];
const MAX_BYTES = 15 * 1024 * 1024;
const MONTHS = ['ינו', 'פבר', 'מרץ', 'אפר', 'מאי', 'יונ', 'יול', 'אוג', 'ספט', 'אוק', 'נוב', 'דצמ'];
const OTHER = 'אחר';
/** The restaurant's activity started on this day: earlier invoices are not counted. */
const START = '2026-06-01';
const LOCATIONS = ['מסעדה', 'מטבח הכנות', 'מחסן'];
// The landlords: a rent invoice from one of them belongs to its place.
const LANDLORDS = [['גילה', 'מחסן'], ['אופיר', 'מטבח הכנות'], ['משה', 'מסעדה']];
// The fixed expenses expected every month at each place.
// The fixed expenses expected every month: per place by category, and the general ones by category alone.
const FIXED = [['מסעדה', ['שכירות', 'חשמל', 'ארנונה', 'מים']], ['מטבח הכנות', ['שכירות', 'חשמל', 'ארנונה', 'מים']], ['מחסן', ['שכירות']], [null, ['בזק', 'קופה (ביקום)', 'גז']]];
// The business an invoice must be addressed to: its name, the owner's name, or the tax id.
// The owner enters them on the page; they are kept only in the owner's data in Drive, never in this
// (public) code.
const ourNames = () => ['קניבר', 'kanibar', ...(data.business?.names ?? [])];
const ourIds = () => data.business?.ids ?? [];
/** 'ok' when addressed to us, 'other' when to someone else, 'unknown' when the reading found no customer. */
// A name as printed, without what a receipt splits or spells loosely: spaces, alef, quotes, dots and dashes.
const squash = (x) => String(x ?? '').toLowerCase().replace(/[\sא"'״׳.\-–]/g, '');
function buyerStatus(inv) {
  const named = (x) => ourNames().some((n) => squash(n) && squash(x).includes(squash(n)));
  if (ourIds().some((id) => inv.buyerTaxId?.includes(id)) || named(inv.buyerName) || named(inv.notes)) return 'ok';
  if (inv.buyerTaxId == null && inv.buyerName == null) return 'unknown';
  return 'other';
}
// The sender of an email names its supplier; the sender of a WhatsApp message is whoever forwarded the photo (kept
// in inv.from, shown in its panel), never the supplier.
const senderName = (inv) => (inv.source === 'whatsapp' ? '' : fromName(inv.from));
const landlordOf = (inv) => LANDLORDS.find(([name]) => has(` ${inv.supplier ?? ''} ${senderName(inv)} `, name));

// Categories, and words in a supplier's name (or email) that suggest one. The first match wins.
const CATEGORIES = [
  ['ירקות ופירות', ['ירקות', 'פירות', 'ירק ', 'פרי ']],
  ['בשר ודגים', ['בשר', 'עוף', 'עופות', 'דגים', 'אטליז', 'קצב', 'meat', 'fish']],
  ['משקאות ואלכוהול', ['משקאות', 'יין', 'יקב', 'בירה', 'קוקה', 'טמפו', 'החברה המרכזית', 'אלכוהול', 'ספיריט', 'קפה', 'coffee', 'wine', 'beer', 'drinks']],
  ['מזון וחומרי גלם', ['מזון', 'תנובה', 'שטראוס', 'אסם', 'מאפ', 'לחם', 'חלב', 'מחלב', 'טרה', 'סנפרוסט', 'ויליפוד', 'שופרסל', 'רמי לוי', 'מעדנ', 'תבלינ', 'food']],
  ['חד-פעמי ואריזות', ['אריז', 'חד פעמי', 'חד-פעמי', 'פלסטיק', 'נייר', 'pack']],
  ['ניקיון והדברה', ['ניקיון', 'ניקוי', 'כימיקל', 'הדברה', 'clean']],
  ['חשמל', ['חברת החשמל', 'חברת חשמל', 'חשמל לישראל', 'electric', 'אלקטרה פאוור', 'סלקום אנרג', 'אמישראגז חשמל', 'פזגז חשמל']],
  ['מים', ['תאגיד', 'מים', 'מקורות', 'water']],
  ['ארנונה', ['עירייה', 'עיריית', 'ארנונה', 'מועצה', 'municipality']],
  ['גז', ['סופרגז', 'אמישראגז', 'פזגז', 'דור גז', 'גז ']],
  ['שכירות', ['שכירות', 'שכ"ד', 'דמי שימוש', 'נכסים']],
  ['בזק', ['בזק', 'bezeq']],
  ['קופה (ביקום)', ['ביקום', 'beecomm', 'bcomm', 'בי-קום', 'בי קום']],
  ['תקשורת ותוכנה', ['סלקום', 'פרטנר', 'הוט', 'גולן טלקום', 'טאביט', 'tabit', 'google', 'microsoft', 'apple', 'wix', 'canva', 'meta', 'facebook', 'תוכנה', 'תקשורת', 'אינטרנט', 'cellcom', 'partner']],
  ['משלוחים ועמלות סליקה', ['וולט', 'wolt', 'תן ביס', '10bis', 'סיבוס', 'cibus', 'משלוח', 'קארדקום', 'cardcom', 'טרנזילה', 'tranzila', 'ישראכרט', 'כאל', 'עמלה', 'paypal', 'סליקה', 'שופיפיי']],
  ['שיפוץ והקמה', ['שיפוץ', 'בניה', 'בנייה', 'קבלן', 'אלומיניום', 'נגרי', 'ריצוף', 'צבע', 'חומרי בני', 'גבס', 'זגג', 'מסגרי', 'שלטים', 'אדריכל', 'עיצוב פנים']],
  ['ציוד ותחזוקה', ['ציוד', 'תיקון', 'מיזוג', 'אינסטלצ', 'חשמלאי', 'מטבח', 'הום סנטר', 'ace', 'ikea', 'איקאה', 'כלי בית', 'שירות טכני']],
  ['שירותים מקצועיים וביטוח', ['רואה חשבון', 'רו"ח', 'עו"ד', 'הנהלת חשבונות', 'ביטוח', 'הראל', 'מגדל', 'הפניקס', 'מנורה', 'פרסום', 'שיווק', 'יעוץ', 'ייעוץ']],
  ['רכב ודלק', ['דלק', 'סונול', 'דור אלון', 'פז ', 'yellow', 'חניה', 'פנגו', 'סלופארק', 'ליסינג', 'רכב']],
];
const CATEGORY_NAMES = [...CATEGORIES.map((c) => c[0]), OTHER];
const TYPES = { tax_invoice: 'חשבונית מס', tax_invoice_receipt: 'חשבונית מס/קבלה', receipt: 'קבלה', credit_note: 'חשבונית זיכוי', delivery_note: 'תעודת משלוח', payment_request: 'שובר / דרישת תשלום', other: 'חשבון / אחר' };
const typeName = (t) => TYPES[t] ?? TYPES.tax_invoice;
/** Kinds that are never counted: they only say what is to come (goods, a payment), the invoice or receipt does the counting. */
const UNCOUNTED_TYPES = ['delivery_note', 'payment_request'];

// ------------------------------------------------------------------------------------------------
// State

const empty = () => ({ version: 1, invoices: [], scanned: {}, supplierCategory: {}, supplierLocation: {}, lastScan: 0 });
let data = load();
const ui = { tab: 'summary', f: {}, search: '', token: null, email: '', busy: null, message: null, dialog: null };
let driveFileId = null, folderId = null, saveTimer = null;

function load() {
  try { return { ...empty(), ...JSON.parse(localStorage.getItem(LOCAL) || '{}') }; } catch { return empty(); }
}
// What Drive held at the last sync. Everything that changed here since is what this computer has to say;
// the rest Drive may have changed meanwhile (the phone), and that comes along.
let base = (() => { try { return JSON.parse(localStorage.getItem(BASE) || 'null'); } catch { return null; } })();
function setBase(d) { base = d; try { localStorage.setItem(BASE, JSON.stringify(d)); } catch { /* no room: the next sync keeps whichever copy is fuller */ } }
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// The same two states written the same way, so that a merge which only reordered the keys does not look like a change.
const stable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
/** An invoice without the stamp that only says when it last changed. */
const invBody = (i) => { if (!i) return null; const { touched: _t, ...rest } = i; return rest; };
/** The invoices that are not in the deleted list. A deleted one keeps its place in data.invoices (with `deleted`, the
 *  time it was deleted) so it can be restored, and so the scans still know its email and file and never bring it back. */
const live = () => data.invoices.filter((i) => !i.deleted);
/** Deletes an invoice into the deleted list, or brings it back from there. */
function setDeleted(id, on) {
  const stored = data.invoices.find((x) => x.id === id);
  if (!stored) return;
  if (on) stored.deleted = Date.now(); else delete stored.deleted;
  save();
}
/** Marks every invoice that changed here since the last sync, so a merge can tell whose edit is the newer one. */
function stampTouched() {
  if (!base) return;
  const was = new Map((base.invoices ?? []).map((i) => [i.id, invBody(i)]));
  const now = Date.now();
  for (const i of data.invoices) if (!same(invBody(i), was.get(i.id))) i.touched = now;
}
let pendingSave = false, lastLocalSave = 0;
let savedAt = 0; // bumped on every save, so what is derived from the invoices is worked out again
function save(toDrive = true) {
  savedAt++;
  if (toDrive) { lastLocalSave = Date.now(); stampTouched(); }
  localStorage.setItem(LOCAL, JSON.stringify(data));
  if (!toDrive || !ui.token) return;
  // The token ran out: the copy here is kept, and Drive gets it right after the next click renews the token.
  if (ui.stale || !tokenFresh()) { pendingSave = true; return; }
  clearTimeout(saveTimer); saveTimer = setTimeout(() => saveDrive().then(() => { saveFails = 0; }).catch(saveFailed), 1500);
}
// A failed save (no network for a moment, the phone's screen off) is tried again quietly; only a lasting failure is said.
let saveFails = 0;
function saveFailed(e) {
  saveFails++;
  if (saveFails >= 4) note('השמירה ב-Drive נכשלה כמה פעמים: ' + e.message + '. השינויים שמורים כאן וישמרו כשהחיבור יחזור.');
  clearTimeout(saveTimer); saveTimer = setTimeout(() => save(), Math.min(60000, 5000 * saveFails));
}
window.addEventListener('online', () => { if (saveFails) save(); });

// ------------------------------------------------------------------------------------------------
// Helpers

const h = (tag, attrs = {}, ...kids) => {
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
const money = (n) => (n == null ? '—' : '₪' + n.toLocaleString('he-IL', { minimumFractionDigits: 0, maximumFractionDigits: 2 }));
const fmtDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
const norm = (s) => String(s ?? '').toLowerCase().replace(/["'״׳.,()\-–]/g, ' ').replace(/\b(בע\s*מ|ltd|inc)\b/g, '').replace(/\s+/g, ' ').trim();
const has = (s, w) => String(s ?? '').toLowerCase().includes(w.toLowerCase());
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const note = (text, kind = 'error') => { ui.message = { text, kind }; render(); };
const fromName = (from) => (/^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? from ?? '').trim();

function base64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function sha256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Senders that send for many businesses (invoicing services, free mail): their domain says nothing about the supplier.
const SHARED_DOMAINS = ['gmail.com', 'walla.co.il', 'walla.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'ezcount.co.il', 'invoice-one.com',
  'powerdoc.co.il', 'metronic.co.il', 'invoice-maven.co.il', 'greeninvoice.co.il', 'morning.co', 'icount.co.il', 'rivhit.co.il', 'cardcom.co.il', 'tranzila.com', 'sumit.co.il'];
const domainOf = (inv) => (/@([^>\s]+)/.exec(inv.from ?? '')?.[1] ?? '').toLowerCase().replace(/^(mail|notifications?|noreply|info|dpd)\./, '');
/** A tax id worth grouping by. An Israeli company or person number has at most 9 digits: a longer run of digits is
 *  something else the reading took for it (a phone number, 05x-xxxxxxx). */
const realId = (t) => (t && !/^\d{10,}$/.test(String(t).replace(/[\s-]/g, '')) ? t : null);
/** A supplier's name without the company suffix, to match the same supplier written with or without it. */
const baseName = (s) => norm(s).replace(/(^|\s)(בע\s?מ|בעמ|ltd|inc)(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
/** Sender domain → the one tax id its documents carry (not ours, not a shared sender), and the same by the supplier's
 *  name; rebuilt whenever the data is saved or replaced. */
let keyCache = { list: null, n: 0, at: -1, domains: new Map(), names: new Map() };
function keyMaps() {
  if (keyCache.list === data.invoices && keyCache.n === data.invoices.length && keyCache.at === savedAt) return keyCache;
  const byDomain = new Map(), byName = new Map();
  const add = (m, k, id) => { if (k) (m.get(k) ?? m.set(k, new Set()).get(k)).add(id); };
  for (const i of live()) {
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
const supplierKey = (inv) => {
  const own = realId(inv.taxId);
  if (own) return 'id:' + own;
  const m = keyMaps();
  const id = m.domains.get(domainOf(inv)) ?? m.names.get(baseName(inv.supplier));
  return id ? 'id:' + id : 'n:' + norm(inv.supplier || senderName(inv) || '?');
};
/** A name the reading got right: only Hebrew, Latin, digits and punctuation (no stray letters of other scripts). */
const cleanName = (s) => /^[֐-׿a-zA-Z0-9\s"'״׳.,()\-–&+/]+$/.test(s ?? '');

// A keyword counts only at the start of a word, after at most one Hebrew prefix letter (ו, ה, ב...):
// "מים" is in "המים" but not in "תשלומים".
const wordRe = new Map();
const hasWord = (text, w) => {
  if (!wordRe.has(w)) wordRe.set(w, new RegExp(`(^|[^\\p{L}\\p{N}])[והבלמשכ]?${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu'));
  return wordRe.get(w).test(text);
};
function guessCategory(inv) {
  const text = ` ${inv.supplier ?? ''} ${inv.from ?? ''} ${inv.description ?? ''} `;
  // A landlord's name decides only when nothing else in the name does ("משה ירקות" is produce).
  return CATEGORIES.find(([, words]) => words.some((w) => hasWord(text, w)))?.[0] ?? (landlordOf(inv) ? 'שכירות' : OTHER);
}
const categoryOf = (inv) => inv.category || data.supplierCategory[supplierKey(inv)] || guessCategory(inv);
/** The invoice's place: set on it, set for its supplier, or a landlord's place for rent; else null. */
const locationOf = (inv, category) => inv.location || data.supplierLocation?.[supplierKey(inv)] || (category === 'שכירות' ? landlordOf(inv)?.[1] : null) || null;

/**
 * The details an invoice must carry to count by itself (must), and one worth knowing (the VAT of a tax invoice):
 * { id, name, ok, must, why }. The owner can approve an invoice whatever they say.
 */
function invoiceChecks(inv, buyer) {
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
function view(list = live()) {
  const seen = new Map();
  const same = new Map();
  // Each supplier's name: the one read most often among the clean ones, preferring documents that carry the tax id.
  const counts = new Map();
  for (const inv of list) {
    if (!inv.supplier) continue;
    const c = counts.get(supplierKey(inv)) ?? new Map();
    // A name the owner typed in himself is the supplier's name, whatever the reading made of the others.
    c.set(inv.supplier, (c.get(inv.supplier) ?? 0) + (inv.edited?.supplier ? 1000 : 0) + (cleanName(inv.supplier) ? 100 : 0) + (inv.taxId ? 10 : 0) + 1);
    counts.set(supplierKey(inv), c);
  }
  const names = new Map([...counts].map(([k, c]) => [k, [...c].sort((a, b) => b[1] - a[1])[0][0]]));
  // A receipt for a payment of a tax invoice that is already here is not a second expense: it is
  // "covered" when the same supplier has a tax invoice of the same total within 120 days before it.
  const taxInvoices = list.filter((i) => i.docType === 'tax_invoice' && i.total != null && i.date && !i.excluded && i.status === 'ok');
  const coveredBy = (r) => taxInvoices.find((t) => supplierKey(t) === supplierKey(r) && Math.abs(t.total - r.total) < 1 &&
    Date.parse(r.date) - Date.parse(t.date) >= -7 * 864e5 && Date.parse(r.date) - Date.parse(t.date) <= 120 * 864e5);
  return [...list].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.added - b.added).map((inv) => {
    // Not an expense: a sales invoice the business issued itself (to Wolt, HAAT...), or a delivery platform's
    // payout summary (Wolt's netting / sales report), which only adds up invoices that are already here.
    // The report is told by its file name first: its issuer is often read as the business itself.
    const ours = ourIds().some((id) => inv.taxId?.includes(id)) || ourNames().some((n) => norm(inv.supplier) === norm(n));
    const report = /^(netting|sales)_report/i.test(inv.fileName ?? '');
    const notExpense = inv.keepAsInvoice || inv.status !== 'ok' ? null
      : report ? 'דוח סיכום תשלומים של וולט' : ours ? 'מסמך מכירה של העסק (הכנסה)' : null;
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
    // On the business's own sales invoice (a platform issues it in the business's name) the one to show is the customer.
    const customer = notExpense && ours && !report ? data.supplierAlias?.['id:' + inv.buyerTaxId] || inv.buyerName : null;
    const saleTo = customer ? 'מכירה ל-' + customer : null;
    const supplierName = saleTo ?? (notExpense && ours && report ? 'WOLT' : data.supplierAlias?.[key] || legalName);
    return { ...inv, key, legalName, supplierName, saleTo, category, location: locationOf(inv, category), dup, dupOf, needsCheck, early,
      covered: covered ? covered.number ?? fmtDate(covered.date) : null, buyer, checks, missing, waiting, notExpense, counted, noTaxInvoice };
  });
}
const signed = (inv) => (inv.total == null ? null : inv.docType === 'credit_note' ? -Math.abs(inv.total) : inv.total);
// The list filters: each a set of values picked (empty: all of them; '-' alone: none); ui.f[key].
const picked = (k) => ui.f?.[k] ?? [];
const pass = (k, v) => !picked(k).length || picked(k).includes(v);
// The platforms tab has its own period (ui.inc: a month, a year, a range or all), judged by the period a document
// covers (its end), else its date; every other tab uses the year and month filters.
const dateOk = (d) => {
  d = d || '';
  const c = ui.tab === 'income' && ui.inc;
  if (!c) return pass('year', d.slice(0, 4)) && pass('month', d.slice(5, 7));
  if (c.mode === 'all') return true;
  if (c.mode === 'month') return d.slice(0, 7) === c.month;
  if (c.mode === 'year') return d.slice(0, 4) === c.year;
  return (!c.from || d.slice(0, 10) >= c.from) && (!c.to || d.slice(0, 10) <= c.to);
};
// The report to the accountant goes every two months: Jan-Feb, Mar-Apr ... Nov-Dec, each named by its first month
// ('2026-11'). An invoice belongs to the report of the two months it was added in (inv.added: uploaded, scanned or
// imported), unless the owner put it in another one by hand (inv.report, kept with the invoice in Drive); one with no
// time of adding goes by its date. Nothing was reported before FIRST_REPORT, so what was added earlier goes into it.
// The date itself never changes; one outside its report's two months is marked (outsideReport).
const FIRST_REPORT = '2026-11';
const bimonth = (d) => d.slice(0, 5) + String(Math.floor((+d.slice(5, 7) - 1) / 2) * 2 + 1).padStart(2, '0');
const localMonth = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const autoReport = (inv) => {
  const at = inv.added ? localMonth(inv.added) : /^\d{4}-\d\d/.test(inv.date ?? '') ? inv.date : null;
  if (!at) return null;
  const r = bimonth(at);
  return r < FIRST_REPORT ? FIRST_REPORT : r;
};
const reportOf = (inv) => inv.report || autoReport(inv);
const outsideReport = (inv) => { const r = reportOf(inv); return !!r && /^\d{4}-\d\d/.test(inv.date ?? '') && bimonth(inv.date) !== r; };
/** After invoices were added: a sentence on those dated outside the report they went into, or ''. */
function outsideNote(since) {
  const out = view().filter((i) => (i.added ?? 0) >= since && !i.excluded && !i.dup && i.status !== 'not' && outsideReport(i));
  if (!out.length) return '';
  if (out.length === 1) return `התאריך על החשבונית (${fmtDate(out[0].date)}) מחוץ לתקופת הדיווח שהיא נכנסה אליו (${reportName(reportOf(out[0]))}). אפשר להעביר אותה לדיווח אחר בפאנל שלה, בשורת "דיווח".`;
  return `${out.length} מהחשבוניות שנוספו מתוארכות מחוץ לתקופת הדיווח שהן נכנסו אליו. הן מסומנות "מחוץ לתקופה" ברשימה, ואפשר להעביר כל אחת לדיווח אחר בפאנל שלה.`;
}
const shiftReport = (r, n) => { const d = new Date(+r.slice(0, 4), +r.slice(5, 7) - 1 + 2 * n, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const reportName = (r) => `${MONTHS_FULL[+r.slice(5, 7) - 1]}-${MONTHS_FULL[+r.slice(5, 7)]} ${r.slice(0, 4)}`;
// The report being prepared: the one two weeks ago was in, so in the first half of the month after a report ends
// (when it is filed) it is still that one.
const currentReport = () => { const r = bimonth(new Date(Date.now() - 15 * 864e5).toISOString()); return r < FIRST_REPORT ? FIRST_REPORT : r; };
// The invoices tab and the summary go by report (ui.rep: a report, or 'all'); the other tabs by year and month.
const REPORT_TABS = ['list', 'summary'];
const shownReport = () => ui.rep ?? currentReport();
const inPeriod = (inv) => REPORT_TABS.includes(ui.tab) ? shownReport() === 'all' || reportOf(inv) === shownReport()
  : dateOk(ui.tab === 'income' ? inv.periodEnd || inv.date : inv.date);
// The newest month any platform document belongs to: the default of the platforms tab (the last report).
function ensureInc(all) {
  if (ui.inc) return;
  const months = all.filter((i) => (i.notExpense === 'מסמך מכירה של העסק (הכנסה)' && i.buyerTaxId) || i.payout || i.orderReport || (i.category === FEES && familyOf(i.supplier, i.from)))
    .map((i) => (i.periodEnd || i.date || '').slice(0, 7)).filter((m) => /^\d{4}-\d\d$/.test(m)).sort();
  ui.inc = { mode: 'month', month: months.at(-1) || new Date().toISOString().slice(0, 7) };
}

// ------------------------------------------------------------------------------------------------
// Google sign-in

let tokenClient = null;
// This device's own id, kept in the browser, to tell its own import (one it will go on with) apart from another device's.
const SESSION = localStorage.getItem('kanibar-device') || (() => { const id = Math.random().toString(36).slice(2); localStorage.setItem('kanibar-device', id); return id; })();
function signIn(silent = false) {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) return reject(new Error('Google עדיין לא נטען, נסה שוב בעוד רגע'));
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CONFIG.clientId, scope: SCOPES,
      // Always the restaurant's account, so Google does not ask which account each time.
      login_hint: CONFIG.expectedEmail || ui.email || undefined,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...SCOPES.split(' '))) return reject(new Error('צריך לאשר גם קריאת מיילים וגם Drive'));
        ui.token = r.access_token;
        localStorage.setItem(AUTH, JSON.stringify({ token: r.access_token, scopes: SCOPES, until: Date.now() + (+r.expires_in || 3600) * 1000 - 60000 }));
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new Error(e.message || e.type || 'ההתחברות בוטלה')),
    });
    tokenClient.requestAccessToken(silent ? { prompt: '' } : {});
  });
}
// The Google token lasts an hour. Renew it quietly when it ran out, or when Google says 401 anyway.
const tokenFresh = () => { try { const a = JSON.parse(localStorage.getItem(AUTH) || 'null'); return !!a && a.token === ui.token && a.until > Date.now(); } catch { return false; } };
let renewing = null;
function renew() {
  renewing ??= signIn(true).catch(() => { throw new Error('פג תוקף ההתחברות ל-Google. התחבר שוב.'); }).then(async (t) => {
    // Opened with an old token: now the data in Drive, and what was shared to the app, as on a fresh sign-in.
    if (ui.stale) { ui.stale = false; await afterSignIn(); }
    if (pendingSave) { pendingSave = false; save(); }
    return t;
  }).finally(() => { renewing = null; });
  return renewing;
}
// Signed in before, the page stays signed in (as on the other site): Google's token lasts an hour, and the next click
// after it renews it quietly (Google's window only flashes; a popup needs a click, so it never opens by itself).
document.addEventListener('click', () => { if (ui.token && (ui.stale || pendingSave) && !tokenFresh() && !renewing) renew().then(render).catch(() => {}); }, true);
async function withToken(fn) {
  if (!tokenFresh()) await renew();
  try { return await fn(); }
  catch (e) { if (!/\b401\b|פג תוקף/.test(e.message)) throw e; await renew(); return fn(); }
}
async function afterSignIn() {
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: 'Bearer ' + ui.token } });
  if (r.status === 401) { ui.stale = true; return render(); }
  ui.email = (await r.json()).emailAddress ?? '';
  if (CONFIG.expectedEmail && ui.email.toLowerCase() !== CONFIG.expectedEmail) note(`מחובר כ-${ui.email}, לא כ-${CONFIG.expectedEmail}. מומלץ להתנתק ולהתחבר עם המייל של המסעדה.`);
  await loadDrive();
  render();
  takeShared().catch((e) => note(e.message));
}

// ------------------------------------------------------------------------------------------------
// Drive: one folder with the state file and the files added by hand

async function drive(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: 'Bearer ' + ui.token, ...(init.headers ?? {}) } });
  if (r.status === 401) { ui.stale = true; throw new Error('פג תוקף ההתחברות, התחבר שוב'); }
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  return r.status === 204 ? null : r.json();
}
async function folder() {
  if (folderId) return folderId;
  const q = `mimeType='application/vnd.google-apps.folder' and appProperties has { key='app' and value='${APP}' } and trashed=false`;
  folderId = (await drive(`${DRIVE}?q=${encodeURIComponent(q)}&fields=files(id)`)).files?.[0]?.id;
  folderId ??= (await drive(`${DRIVE}?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'קניבר - חשבוניות', mimeType: 'application/vnd.google-apps.folder', appProperties: { app: APP } }) })).id;
  return folderId;
}
async function uploadFile(name, type, bytes, props) {
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name, parents: [await folder()], appProperties: { app: APP, ...props } })], { type: 'application/json' }));
  form.append('file', new Blob([bytes], { type }));
  return (await drive(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', body: form })).id;
}
async function loadDrive() {
  const q = `appProperties has { key='app' and value='${APP}' } and appProperties has { key='role' and value='state' } and trashed=false`;
  const f = (await drive(`${DRIVE}?q=${encodeURIComponent(q)}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc`)).files?.[0];
  if (!f) return;
  driveFileId = f.id;
  const remote = await drive(`${DRIVE}/${f.id}?alt=media`);
  const merged = mergeState(remote);
  const mine = stable(merged);
  if (mine !== stable(data)) { data = merged; save(false); }
  setBase(JSON.parse(JSON.stringify(merged)));
  ui.synced = Date.now();
  // What this computer had and Drive did not now goes up, so the phone sees it too.
  if (mine !== stable(remote) && ui.token && !ui.stale && tokenFresh()) saveDrive().catch(() => {});
}
/**
 * The copy here and the copy in Drive, brought together against the one Drive last had: an invoice or a
 * setting that changed on one side only takes that side's value, so the phone's import and an edit here no
 * longer wipe each other. Changed on both: for an invoice the newer edit wins, elsewhere this computer does.
 */
function mergeState(remote) {
  // Nothing to compare against (first sign-in here, or the base was lost): keep whichever copy has more work in it.
  if (!base) {
    const size = (d) => (d.invoices?.length ?? 0) + Object.keys(d.scanned ?? {}).length;
    return size(remote) >= size(data) ? { ...empty(), ...remote } : data;
  }
  const out = { ...empty(), ...merge3(base, data, remote) };
  out.invoices = mergeInvoices(base.invoices ?? [], data.invoices ?? [], remote.invoices ?? []);
  out.lastScan = Math.max(data.lastScan ?? 0, remote.lastScan ?? 0);
  return out;
}
/** One invoice per id: the side that changed it decides, and if both did, the one edited later. */
function mergeInvoices(b, l, r) {
  const [mb, ml, mr] = [b, l, r].map((list) => new Map(list.map((i) => [i.id, i])));
  const out = [];
  for (const id of new Set([...mr.keys(), ...ml.keys()])) {
    const [was, here, there] = [mb.get(id), ml.get(id), mr.get(id)];
    const changedHere = !same(invBody(here), invBody(was)), changedThere = !same(invBody(there), invBody(was));
    // Gone on one side is a deletion that side made, and it stands unless the other side changed the invoice.
    // Moved to the deleted list on one side while the other only edited it: the deletion stands, whichever was later,
    // so an edit made elsewhere before that device heard of the deletion does not bring the invoice back.
    const binned = (x) => !was?.deleted && !!x?.deleted;
    const pick = !changedHere ? there : !changedThere ? here : binned(here) !== binned(there) ? (binned(here) ? here : there)
      : (here?.touched ?? 0) >= (there?.touched ?? 0) ? here : there;
    if (pick) out.push(pick);
  }
  return out;
}
/** The settings, key by key: what changed here wins over what did not, and what Drive changed comes along. */
function merge3(was, here, there) {
  if (same(here, there)) return here;
  if (same(here, was)) return there;
  if (same(there, was)) return here;
  const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!isMap(here) || !isMap(there)) return here;
  const out = {};
  for (const k of new Set([...Object.keys(here), ...Object.keys(there)])) {
    const v = merge3(isMap(was) ? was[k] : undefined, here[k], there[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
// Back in front: the data in Drive again at once (what the phone added meanwhile), when the sign-in allows it.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !ui.token || ui.stale || !tokenFresh() || ui.busy || ui.dialog || ui.viewer?.editing || pendingSave) return;
  if (Date.now() - (ui.synced ?? 0) > 20000) loadDrive().then(render).catch(() => {});
});
async function saveDrive() {
  const text = JSON.stringify(data);
  const blob = new Blob([text], { type: 'application/json' });
  if (driveFileId) {
    await drive(`${UPLOAD}/${driveFileId}?uploadType=media&fields=id`, { method: 'PATCH', body: blob });
  } else {
    driveFileId = await uploadFile('kanibar-invoices.json', 'application/json', blob, { role: 'state' });
  }
  // Drive now holds exactly this: it is what the next merge compares both copies against.
  setBase(JSON.parse(text));
}

// ------------------------------------------------------------------------------------------------
// Reading an invoice file with the server (Gemini)

async function readFile(name, type, bytes) {
  try {
    return await readInvoice(ui.token, type, bytes);
  } catch (e) {
    if (e.auth) ui.stale = true;
    throw e;
  }
}
function fromExtraction(e) {
  if (!e) return {};
  return {
    // A platform's report prints the business's own number beside its name: that is not the platform's number.
    status: e.is_invoice === false ? 'not' : 'ok', docType: e.doc_type, supplier: e.supplier_name ?? null,
    taxId: e.supplier_tax_id && !(e.platform_orders_total > 0 && ourIds().some((id) => String(e.supplier_tax_id).includes(id))) ? e.supplier_tax_id : null,
    number: e.invoice_number ?? null, date: /^\d{4}-\d{2}-\d{2}$/.test(e.invoice_date ?? '') ? e.invoice_date : null,
    beforeVat: e.amount_before_vat, vat: e.vat_amount, total: e.total, currency: e.currency || 'ILS', description: e.description ?? null, notes: e.notes ?? null,
    periodStart: /^\d{4}-\d{2}-\d{2}$/.test(e.billing_period_start ?? '') ? e.billing_period_start : null,
    periodEnd: /^\d{4}-\d{2}-\d{2}$/.test(e.billing_period_end ?? '') ? e.billing_period_end : null,
    buyerName: e.buyer_name ?? null, buyerTaxId: e.buyer_tax_id ? String(e.buyer_tax_id).replace(/\D/g, '') : null,
    // A delivery platform's report or fee invoice that states the restaurant's orders for the period and the cash part.
    orderReport: e.platform_orders_total > 0 ? { total: e.platform_orders_total, cash: e.platform_cash_total ?? null } : null,
    // The exact net amount a platform's report or payment notice says it pays into the bank (negative: it is owed).
    payout: e.payout_amount != null ? { amount: e.payout_amount, date: /^\d{4}-\d{2}-\d{2}$/.test(e.payout_date ?? '') ? e.payout_date : null } : null,
    // The products bought, as read (the suppliers page names and merges them; the owner's names are kept apart).
    items: Array.isArray(e.lines) ? e.lines.map((l) => ({ desc: l.description ?? '', sku: l.sku ?? null, qty: l.quantity ?? null, unit: l.unit ?? null,
      price: l.unit_price ?? null, total: l.line_total ?? null, kind: l.kind ?? 'product' })) : null,
    itemsVat: e.line_prices_include_vat ?? null,
    refNumber: e.refers_to_invoice ? String(e.refers_to_invoice) : null,
    // A delivery platform's document as a few short labelled lines (the platforms tab's tables); platV says which shape.
    platLines: cleanLines(e.platform_lines) ?? [], platV: PLAT_V,
  };
}

// ------------------------------------------------------------------------------------------------
// Scanning Gmail

async function scan() {
  if (ui.busy) return;
  const since = Date.now();
  if (!tokenFresh()) try { await renew(); } catch (e) { return note(e.message); }
  const gmail = gmailClient(ui.token, (s) => { ui.busy.wait = s; render(); });
  ui.busy = { text: 'מחפש מיילים עם חשבוניות...', done: 0, total: 0 };
  ui.message = null;
  render();
  let stop = null;
  try {
    const ids = await gmail.search(QUERY, 20000);
    const todo = ids.filter((id) => !data.scanned[id]);
    const knownHashes = new Set(data.invoices.map((i) => i.sha256).filter(Boolean));
    ui.busy = { text: `נמצאו ${ids.length} מיילים, ${todo.length} חדשים לבדיקה`, done: 0, total: todo.length };
    render();
    const work = async (id) => {
      const m = await gmail.message(id);
      const base = { emailId: id, received: m.receivedAt, subject: m.subject, from: m.from, source: 'gmail' };
      const subjectHasTax = TAX_WORDS.some((w) => has(m.subject, w)) || REPORT_WORDS.some((w) => has(m.subject, w));
      const skip = (text) => SKIP_WORDS.some((w) => has(text, w)) && !TAX_WORDS.some((w) => has(text, w));
      const files = m.attachments.filter((a) => {
        // A payment notice can be a PDF whose name has no extension: the file type says it is one.
        if (!/\.[a-z0-9]{2,5}$/i.test(a.fileName) && a.mimeType === 'application/pdf') a.fileName = (a.fileName || 'document') + '.pdf';
        const pdf = /\.pdf$/i.test(a.fileName);
        const image = /\.(jpe?g|png|webp|heic)$/i.test(a.fileName) && subjectHasTax && a.size >= 20 * 1024;
        return (pdf || image) && a.size <= MAX_BYTES && !skip(a.fileName + ' ' + m.subject);
      });
      const found = [];
      for (const a of files) found.push({ fileName: a.fileName, type: mimeType(a.fileName), bytes: await gmail.download(a) });
      if (!found.length && subjectHasTax && !skip(m.subject)) {
        const links = candidates(m.body);
        if (links.length) {
          const file = await fetchLink(links.map((l) => l.url)).catch(() => null);
          if (file) found.push({ fileName: file.name, type: file.mimeType, bytes: Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)), link: file.link });
          else data.invoices.push({ ...base, id: uid(), added: Date.now(), status: 'link', link: links[0].url, supplier: fromName(m.from), date: new Date(m.receivedAt).toISOString().slice(0, 10) });
        } else {
          // Speaks of an invoice but has no file and no link that looks like one: worth a look.
          data.invoices.push({ ...base, id: uid(), added: Date.now(), status: 'nofile', supplier: fromName(m.from), date: new Date(m.receivedAt).toISOString().slice(0, 10) });
        }
      }
      for (const f of found) {
        const hash = await sha256(f.bytes);
        if (knownHashes.has(hash)) continue; // the same file in another email
        knownHashes.add(hash);
        const inv = { ...base, id: uid(), added: Date.now(), fileName: f.fileName, sha256: hash, link: f.link ?? null };
        // A file from a link is not in the email: keep it in Drive so it can be shown and read again.
        if (f.link) inv.driveId = await uploadFile(f.fileName, f.type, f.bytes, { role: 'file' }).catch(() => null);
        // A PDF with /Encrypt is usually only protected against editing and reads fine: try anyway.
        try {
          data.invoices.push({ ...inv, ...fromExtraction(await readFile(f.fileName, f.type, f.bytes)) });
        } catch (e) {
          if (e.fatal) throw e;
          data.invoices.push({ ...inv, status: 'error', error: e.message, supplier: fromName(m.from), date: new Date(m.receivedAt).toISOString().slice(0, 10) });
        }
      }
      data.scanned[id] = 1;
      ui.busy.done++;
      save(ui.busy.done % 10 === 0);
      render();
    };
    const queue = [...todo];
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length && !stop) {
        const id = queue.shift();
        try { await work(id); } catch (e) { stop = e; }
      }
    }));
    // The delivery notes of the suppliers whose notes were fetched once (their page): the new ones.
    if (!stop && data.noteSenders?.length) {
      ui.busy.text = 'מחפש תעודות משלוח חדשות...';
      render();
      const have = new Set(data.invoices.map((i) => i.emailId));
      await importNotes((await gmail.search(noteQuery(data.noteSenders) + ' after:2026/05/15', 2000)).filter((id) => !have.has(id)), gmail);
    }
    data.lastScan = Date.now();
  } catch (e) {
    stop = e;
  }
  save();
  ui.busy = null;
  if (stop) note('הסריקה נעצרה: ' + stop.message + ' — אפשר ללחוץ שוב "סרוק", היא תמשיך מאיפה שעצרה.');
  else note(['הסריקה הסתיימה.', outsideNote(since)].filter(Boolean).join(' '), 'ok');
}

/** Invoice sites the page can download from itself (they allow it): InvoiceOne's viewer (תן ביס, BeeComm...). */
async function fetchInBrowser(link) {
  const doc = /invoice-one\.com\/viewernew\/pages\/(?:y_)?greeviewer_document\/([a-z0-9]+)/i.exec(link ?? '')?.[1];
  if (!doc) return null;
  const r = await fetch(`https://invoice-one.com/viewernew/api/GreeViewer/Document/GetPDF?DocumentID=${encodeURIComponent(doc)}`).catch(() => null);
  const e = r?.ok ? (await r.json().catch(() => null))?.Entity : null;
  return e?.ArrData ? { name: e.FileName || `invoice-${doc}.pdf`, mimeType: 'application/pdf', data: e.ArrData } : null;
}
async function fetchLink(links) {
  for (const l of links) { const f = await fetchInBrowser(l); if (f) return f; }
  const r = await fetch(CONFIG.linkFetcher, { method: 'POST', headers: { Authorization: 'Bearer ' + ui.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ links }) });
  if (!r.ok) return null;
  const b = await r.json();
  return b?.data ? b : null;
}

/** Reads again an invoice whose reading failed. */
async function reread(inv) {
  const bytes = await invoiceBytes(inv);
  const fresh = fromExtraction(await readFile(inv.fileName, mimeType(inv.fileName), bytes));
  // Fields read again come from the reading, not from an earlier edit.
  const stored = data.invoices.find((i) => i.id === inv.id);
  Object.assign(stored, fresh, { error: null, edited: Object.fromEntries(Object.entries(stored.edited ?? {}).filter(([k]) => !(k in fresh))) });
  save();
}

/** Reads again every invoice whose reading failed, a few at a time. */
async function rereadAll(list) {
  if (!tokenFresh()) try { await renew(); } catch (e) { return note(e.message); }
  ui.busy = { text: 'קורא שוב חשבוניות שנכשלו', done: 0, total: list.length };
  render();
  const queue = [...list];
  let stop = null, failed = 0, why = "";
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (queue.length && !stop) {
      const inv = queue.shift();
      try { await reread(inv); } catch (e) { if (e.fatal) stop = e; else { failed++; why ||= e.message; } }
      ui.busy.done++; render();
    }
  }));
  ui.busy = null;
  note(stop ? stop.message : failed ? `נקראו ${list.length - failed}, נכשלו ${failed}. הסיבה: ${why.slice(0, 300)}` : 'כל החשבוניות נקראו.', stop || failed ? 'error' : 'ok');
}

/** Reads an invoice again for its products only: nothing else on it changes. */
async function readItems(inv) {
  const file = await invoiceFile(inv);
  const { items, itemsVat, refNumber, platLines, platV } = fromExtraction(await readFile(inv.fileName, file.type, file.bytes));
  Object.assign(data.invoices.find((i) => i.id === inv.id), { items: items ?? [], itemsVat, platLines, platV }, inv.docType === 'credit_note' ? { refNumber, refRead: true } : {});
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** Reads the products of these invoices one at a time, slowly (Gemini's free tier allows a few readings a minute). */
async function readItemsAll(list, what = 'פירוט המוצרים') {
  if (ui.busy) return;
  if (!tokenFresh()) try { await renew(); } catch (e) { return note(e.message); }
  const text = `קורא את ${what}, חשבונית אחת בכל פעם`;
  ui.busy = { text, done: 0, total: list.length };
  ui.message = null;
  render();
  let stop = null, failed = 0, why = '';
  for (const inv of list) {
    for (let attempt = 0; ; attempt++) {
      try { await withToken(() => readItems(inv)); break; } catch (e) {
        if (e.fatal) { stop = e; break; }
        // Over the free quota: wait a minute and try again, twice.
        if (/\b429\b|RESOURCE_EXHAUSTED/.test(e.message) && attempt < 2) { ui.busy.text = text + ' — גוגל ביקשה להאט, ממתין דקה...'; render(); await sleep(60000); ui.busy.text = text; continue; }
        failed++; why ||= e.message; break;
      }
    }
    if (stop) break;
    ui.busy.done++;
    save(ui.busy.done % 3 === 0);
    render();
    await sleep(3000);
  }
  save();
  ui.busy = null;
  note(stop ? stop.message : failed ? `נקראו ${list.length - failed}, נכשלו ${failed}. הסיבה: ${why.slice(0, 300)}` : `${what} נקרא.`, stop || failed ? 'error' : 'ok');
}

/** A reading, slowly enough for Gemini's free tier: over the quota, waits a minute and tries again, twice. */
async function readWithRetry(name, type, bytes) {
  for (let attempt = 0; ; attempt++) {
    try { return await readFile(name, type, bytes); } catch (e) {
      if (e.fatal || !/\b429\b|RESOURCE_EXHAUSTED/.test(e.message) || attempt >= 2) throw e;
      const was = ui.busy?.text;
      if (ui.busy) { ui.busy.text = was + ' — גוגל ביקשה להאט, ממתין דקה...'; render(); }
      await sleep(60000);
      if (ui.busy) ui.busy.text = was;
    }
  }
}

// Delivery notes (תעודות משלוח): a supplier that bills once a month sends one with each order. They are not expenses
// (the monthly tax invoice is), but their lines show each order; the suppliers page uses them in place of the monthly
// invoice's lines. A supplier's notes are fetched once from its page, and every scan after that brings the new ones.
const noteQuery = (names) => `{"תעודת משלוח" "תעודות משלוח" "delivery note"} {${names.map((n) => `from:"${n.replace(/"/g, '')}"`).join(' ')}} -in:sent -in:drafts`;

/** Reads these emails' delivery notes (attached, or a link in the email) and adds them, one at a time. */
async function importNotes(ids, gmail) {
  const known = new Set(data.invoices.map((i) => i.sha256).filter(Boolean));
  const stats = { added: 0, failed: 0, nofile: 0 };
  ui.busy.total += ids.length;
  for (const id of ids) {
    const m = await gmail.message(id);
    const base = { emailId: id, received: m.receivedAt, subject: m.subject, from: m.from, source: 'gmail', deliveryNote: true };
    const found = [];
    for (const a of m.attachments.filter((a) => /\.(pdf|jpe?g|png)$/i.test(a.fileName) && a.size <= MAX_BYTES)) found.push({ fileName: a.fileName, type: mimeType(a.fileName), bytes: await gmail.download(a) });
    if (!found.length) {
      const links = candidates(m.body);
      const file = links.length ? await fetchLink(links.map((l) => l.url)).catch(() => null) : null;
      if (file) found.push({ fileName: file.name, type: file.mimeType, bytes: Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)), link: file.link });
    }
    if (!found.length) stats.nofile++;
    for (const f of found) {
      const hash = await sha256(f.bytes);
      if (known.has(hash)) continue;
      known.add(hash);
      const inv = { ...base, id: uid(), added: Date.now(), fileName: f.fileName, sha256: hash, link: f.link ?? null };
      if (f.link) inv.driveId = await uploadFile(f.fileName, f.type, f.bytes, { role: 'file' }).catch(() => null);
      const day = new Date(m.receivedAt).toISOString().slice(0, 10);
      try {
        const x = fromExtraction(await readWithRetry(f.fileName, f.type, f.bytes));
        // A delivery note, whatever the reading called it: not an expense, kept for its lines.
        data.invoices.push({ ...inv, ...x, docType: 'delivery_note', status: 'not', date: x.date ?? day });
        stats.added++;
      } catch (e) {
        if (e.fatal) throw e;
        data.invoices.push({ ...inv, docType: 'delivery_note', status: 'not', error: e.message, supplier: fromName(m.from), date: day });
        stats.failed++;
      }
      await sleep(3000);
    }
    data.scanned[id] = 1;
    ui.busy.done++;
    save(ui.busy.done % 3 === 0);
    render();
  }
  return stats;
}

/** Fetches a supplier's delivery notes from the mail: the emails from the senders of its invoices that say "תעודת משלוח". */
async function fetchNotes(s) {
  if (ui.busy) return;
  if (!tokenFresh()) try { await renew(); } catch (e) { return note(e.message); }
  const names = [...new Set(s.invs.filter((i) => i.source === 'gmail' && i.from).map((i) => fromName(i.from)).filter(Boolean))];
  if (!names.length) return note('לספק הזה אין חשבוניות מהמייל, אז אין לפי מה לחפש תעודות משלוח.');
  data.noteSenders = [...new Set([...(data.noteSenders ?? []), ...names])];
  save();
  const gmail = gmailClient(ui.token, (sec) => { if (ui.busy) { ui.busy.wait = sec; render(); } });
  ui.busy = { text: `מחפש ומוריד את תעודות המשלוח של ${s.name}, אחת בכל פעם`, done: 0, total: 0 };
  ui.message = null;
  render();
  try {
    const have = new Set(data.invoices.map((i) => i.emailId));
    const todo = (await gmail.search(noteQuery(names), 500)).filter((id) => !have.has(id));
    const st = await importNotes(todo, gmail);
    save();
    ui.busy = null;
    note(todo.length ? `נוספו ${st.added} תעודות משלוח` + (st.failed ? `, ${st.failed} לא נקראו` : '') + (st.nofile ? `, ב-${st.nofile} מיילים לא נמצא קובץ` : '') + '. מעכשיו כל סריקה תביא גם את החדשות.' : 'לא נמצאו תעודות משלוח חדשות במייל.', st.failed || st.nofile ? 'error' : 'ok');
  } catch (e) { save(); ui.busy = null; note('ההורדה נעצרה: ' + e.message + ' — אפשר ללחוץ שוב, היא תמשיך מאיפה שעצרה.'); }
}

/** Gmail search for the email an invoice came from, by what is stored about it (the id may be missing or of another kind). */
function mailQuery(inv) {
  const id = String(inv.emailId ?? '').replace(/^<|>$/g, '');
  if (id.includes('@')) return [`rfc822msgid:${id}`];
  const addr = /<([^>]+)>/.exec(inv.from ?? '')?.[1] ?? (/[^\s<>"]+@[^\s<>"]+/.exec(inv.from ?? '')?.[0] ?? '');
  const q = [];
  if (inv.fileName) q.push(`filename:"${inv.fileName.replace(/"/g, '')}"`);
  if (addr) q.push(`from:${addr}`);
  if (inv.received) q.push(`after:${Math.floor(inv.received / 1000) - 86400}`, `before:${Math.floor(inv.received / 1000) + 86400}`);
  if (!inv.fileName) return [];
  // Only the file name would match another supplier's file of the same name: it needs the sender or the date beside it.
  if (!addr && !inv.received) return [];
  return addr ? [q.join(' '), q.filter((x) => !/^(after|before):/.test(x)).join(' ')] : [q.join(' ')];
}
async function findInMail(inv, gmail) {
  for (const q of mailQuery(inv)) {
    for (const id of (await gmail.search(q, 10))) {
      const a = (await gmail.message(id)).attachments.find((x) => x.fileName === inv.fileName || x.fileName + '.pdf' === inv.fileName);
      if (a) return { id, bytes: await gmail.download(a) };
    }
  }
  return null;
}
/** The invoice's file: from its email, or from Drive when it was added by hand. */
async function invoiceBytes(inv) {
  return (await invoiceFile(inv)).bytes;
}
async function invoiceFile(inv) {
  const named = inv.fileName ? mimeType(inv.fileName) : 'application/octet-stream';
  if (inv.driveId) {
    const r = await fetch(`${DRIVE}/${inv.driveId}?alt=media`, { headers: { Authorization: 'Bearer ' + ui.token } });
    if (!r.ok) throw new Error(`Drive ${r.status}`);
    const type = named !== 'application/octet-stream' ? named : (r.headers.get('Content-Type') || named).split(';')[0];
    return { bytes: new Uint8Array(await r.arrayBuffer()), type };
  }
  if (inv.fileName) {
    const gmail = gmailClient(ui.token);
    // Only a real Gmail message id may go to Gmail; anything else (empty, a Message-ID header, a made-up key) is "Invalid id value".
    if (/^[0-9a-f]{10,}$/i.test(String(inv.emailId ?? ''))) {
      try {
        const a = (await gmail.message(inv.emailId)).attachments.find((x) => x.fileName === inv.fileName || x.fileName + '.pdf' === inv.fileName);
        if (a) return { bytes: await gmail.download(a), type: named };
      } catch (e) { if (!/Gmail 40[04]/.test(e.message)) throw e; }
    }
    // Not found by its id: look the email up by what is stored about it, and keep the file in Drive from now on.
    const found = await findInMail(inv, gmail);
    if (found) {
      const stored = data.invoices.find((x) => x.id === inv.id);
      if (stored) {
        stored.emailId = found.id;
        stored.driveId = await uploadFile(inv.fileName, named, found.bytes, { role: 'file' }).catch(() => null) ?? undefined;
        save();
      }
      return { bytes: found.bytes, type: named };
    }
  }
  // Came from a link in the email: download it again and keep it in Drive from now on.
  if (inv.link) {
    const file = await fetchLink([inv.link]).catch(() => null);
    if (!file) throw new Error('הקישור במייל לא הוריד קובץ');
    const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
    const stored = data.invoices.find((x) => x.id === inv.id);
    stored.driveId = await uploadFile(inv.fileName || file.name, file.mimeType, bytes, { role: 'file' });
    stored.fileName ||= file.name;
    save();
    return { bytes, type: file.mimeType || named };
  }
  // An import (WhatsApp, or files picked here) whose Drive save failed keeps the file in this device's cache: save it now.
  if (['whatsapp', 'files'].includes(inv.source) && inv.sha256 && 'caches' in window) {
    const hit = await (await caches.open('kanibar-share')).match('wa/' + inv.sha256);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      const stored = data.invoices.find((x) => x.id === inv.id);
      if (stored) { stored.driveId = await uploadFile(inv.fileName, named, bytes, { role: 'file' }); save(); await (await caches.open('kanibar-share')).delete('wa/' + inv.sha256); }
      return { bytes, type: named };
    }
  }
  // Nothing to fetch again: a retry would only repeat this.
  throw Object.assign(new Error(inv.source === 'whatsapp' ? 'המסמך הגיע בווטסאפ והקובץ לא נשמר באפליקציה (השמירה ל-Drive נכשלה בזמן הייבוא). אפשר לצרף אותו מחדש בעריכת החשבונית.' : inv.source === 'files' ? 'הקובץ של המסמך הזה לא נשמר ב-Drive (השמירה נכשלה בזמן הייבוא). אפשר לצרף אותו מחדש בעריכת החשבונית.' : 'הקובץ של המסמך הזה לא נשמר, ואי אפשר להביא אותו מהמייל. אפשר לצרף אותו מחדש בעריכת החשבונית.'), { final: true });
}
/** Shows the invoice's file in the side panel. */
async function openFile(inv, actions = null, ids = null) {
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
  } catch (e) { if (ui.viewer?.inv === inv) Object.assign(ui.viewer, { loading: false, error: e.message, final: e.final }); }
  render();
  // The file of a link that had not downloaded is now in Drive: read it, so the invoice gets its details.
  const stored = data.invoices.find((x) => x.id === inv.id);
  if (stored?.status === 'link' && stored.driveId) {
    note('הקובץ ירד ונשמר. קורא את החשבונית...', 'ok');
    withToken(() => reread(stored)).then(() => note('הקובץ ירד, נשמר ב-Drive ונקרא.', 'ok')).catch((err) => note('הקובץ נשמר, אבל הקריאה נכשלה: ' + err.message));
  }
}
/** A duplicate and the document it repeats, side by side, each with what was read from it. */
async function openCompare(dupe, originalId) {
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
function closeCompare() {
  ui.compare?.panes.forEach((p) => p.url && URL.revokeObjectURL(p.url));
  ui.compare = null;
  render();
}
function compareView() {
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
      : p.type?.startsWith('image/') ? h('img', { src: p.url }) : pdfFrame(p.url));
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
function creditLinkLine(cur, stored) {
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
function itemsCard(stored, supKey) {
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
    const before = data.productAlias[raw];
    if (v && v !== (read.get(raw) ?? raw.slice(supKey.length + 1))) data.productAlias[raw] = v; else delete data.productAlias[raw];
    if (data.productAlias[raw] === before) return;   // the same name as before: nothing to save, nothing to render
    save(); render();
  };
  return box(items.length,
    h('table', { class: 'items-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'מוצר'), h('th', {}, 'כמות'), h('th', {}, 'מחיר יח׳'), h('th', {}, 'סה״כ'))),
      h('tbody', {}, items.map((l, n) => {
        const desc = String(l.desc ?? '').replace(/[*#]+/g, ' ').replace(/\s+/g, ' ').trim();
        const raw = productRaw(supKey, desc), alias = data.productAlias?.[raw];
        return h('tr', { class: l.kind && l.kind !== 'product' ? 'other' : '' },
          h('td', {}, !desc ? '—' : (l.kind ?? 'product') !== 'product' ? desc
            : [nameInput('vi-item-' + n, { class: 'item-name', value: alias || desc, title: 'השם שלך למוצר: יוצג בכל החשבוניות של הספק ובדף המוצרים. שם זהה למוצר אחר מאחד אותם. Enter שומר ועובר לשורה הבאה.',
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

function viewer() {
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
  const setCategory = (c) => {
    stored.category = c;
    const first = !data.supplierCategory[cur.key]; // a supplier's first hand-set category becomes its default
    if (first) data.supplierCategory[cur.key] = c;
    save();
    if (first) note(`${c} נקבעה גם כקטגוריה הקבועה של ${cur.supplierName}.`, 'ok'); else render();
  };
  const supplierCount = live().filter((x) => supplierKey(x) === cur.key).length;
  const setSupplierCategory = () => {
    if (!confirm(`לקבוע "${cur.category}" כקטגוריה של כל החשבוניות של ${cur.supplierName}?\nחשבוניות של הספק שקבעת להן קטגוריה בנפרד לא ישתנו.`)) return;
    data.supplierCategory[cur.key] = cur.category; stored.category = null; save(); note(`הקטגוריה של ${cur.supplierName} היא עכשיו ${cur.category}.`, 'ok');
  };
  // What was already chosen for this supplier comes first: its default, then the categories the owner set by hand on its
  // other documents (most used first). Not the derived ones: those are guesses, not something that was used.
  const categoryOptions = () => {
    const used = new Map();
    if (data.supplierCategory[cur.key]) used.set(data.supplierCategory[cur.key], Infinity);
    for (const x of live()) if (x !== stored && x.category && supplierKey(x) === cur.key) used.set(x.category, (used.get(x.category) ?? 0) + 1);
    const past = [...used].filter(([c]) => CATEGORY_NAMES.includes(c)).sort((a, b) => b[1] - a[1]).map(([c]) => c);
    const opt = (c) => h('option', { value: c, selected: c === cur.category }, c);
    const rest = CATEGORY_NAMES.filter((c) => !past.includes(c));
    if (!past.length) return rest.map(opt);
    return [h('optgroup', { label: 'נבחרו בעבר לספק הזה', class: 'past-cats' }, ...past.map(opt)),
      ...(rest.length ? [h('optgroup', { label: 'שאר הקטגוריות' }, ...rest.map(opt))] : [])];
  };
  // Where each value or decision came from: [text, by hand?]. Shown on hover, by a small mark beside it.
  const field = (...keys) => {
    const at = Math.max(0, ...keys.map((k) => stored.edited?.[k] ?? 0));
    return stored.source === 'manual' ? ['הוזן ידנית כשהחשבונית נוספה', true]
      : at ? [`נערך ידנית (${new Date(at).toLocaleDateString('he-IL')})`, true] : ['נקרא אוטומטית מהקובץ', false];
  };
  const from = {
    supplier: data.supplierAlias?.[cur.key] ? [`השם שקבעת לספק. השם בחשבונית: ${cur.legalName}`, true] : field('supplier'),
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
  // The two-month report the invoice goes in: the one it was added in, or another one the owner picks. Its date stays.
  const auto = autoReport(stored), how = stored.added ? 'לפי זמן ההעלאה' : 'לפי התאריך';
  const reportSelect = h('select', { title: 'באיזה דיווח דו-חודשי לרואה החשבון החשבונית נכללת. התאריך שלה לא משתנה.',
    onchange: (e) => { if (e.target.value) stored.report = e.target.value; else delete stored.report; save(); render(); } },
    h('option', { value: '', selected: !stored.report }, auto ? `${how} (${reportName(auto)})` : how),
    reportList(live()).map((r) => h('option', { value: r, selected: stored.report === r }, reportName(r))));
  const grid = h('dl', { class: 'vi-grid' },
    row('סוג', kindSelect, src('סוג')),
    row('מספר', editField('number', stored.number, null, (v) => v.trim(), 'תיקון מספר המסמך'), mark('number')),
    row('ח.פ ספק', editField('taxId', stored.taxId, null, (v) => v.replace(/\D/g, ''), 'תיקון מספר העוסק של הספק'), mark('taxId')),
    row('תאריך', cur.date ? fmtDate(cur.date) : h('span', { class: 'warn-text' }, 'חסר'), mark('date'), src('date')),
    period ? row('תקופה', period, src('period')) : null,
    row('דיווח', reportSelect, h('span', { class: 'muted small' }, stored.report ? ' נקבע ידנית' : ' ' + how),
      outsideReport(stored) ? h('div', { class: 'warn-text small' }, 'התאריך על החשבונית מחוץ לתקופת הדיווח הזה') : null),
    row('מע"מ', cur.vat != null ? money(cur.vat) : h('span', { class: 'muted' }, 'לא נקרא'), mark('vat')),
    row('קטגוריה', h('select', { title: 'הקטגוריה של החשבונית הזאת', onchange: (e) => setCategory(e.target.value) }, ...categoryOptions()), src('category'),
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
      h('div', {}, h('div', { class: 'vi-supplier' }, cur.saleTo ? cur.saleTo : inlineEdit('supplier', cur.supplierName, cur.supplierName, (val) => {
          if (!val || val === cur.supplierName) return render();
          // Another supplier there is, under either of its names: the invoice joins it, and its tax id comes along.
          const known = supplierOptions().sups.get(val);
          if (known && known.key !== cur.key) {
            const stamp = Date.now();
            return set({ supplier: known.name, taxId: known.taxId ?? null, edited: { ...stored.edited, supplier: stamp, taxId: stamp } });
          }
          nameSupplier(cur, val);
        }, { list: 'supplier-names', title: 'השם של הספק באפליקציה', extra: ui.viewer.editing === 'supplier' ? supplierOptions().list : null }), src('supplier')),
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
      cur.link ? h('a', { href: cur.link, target: '_blank', rel: 'noopener' }, 'הקישור מהמייל') : null,
      stored.deleted ? h('button', { onclick: () => { setDeleted(cur.id, false); note('החשבונית שוחזרה.', 'ok'); } }, 'שחזר חשבונית')
        : h('button', { class: 'danger', onclick: () => {
          if (!confirm('למחוק את החשבונית?\nהיא תעבור ל"נמחקו" ברשימת החשבוניות, ומשם אפשר לשחזר אותה.')) return;
          setDeleted(cur.id, true); closeViewer(); note('החשבונית נמחקה ועברה ל"נמחקו".', 'ok');
        } }, 'מחק חשבונית')),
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
        v.final ? null : h('button', { onclick: () => openFile(v.inv) }, 'נסה להוריד שוב'),
        v.inv.link ? h('a', { class: 'link', href: v.inv.link, target: '_blank', rel: 'noopener' }, 'פתח את הקישור מהמייל') : null,
        v.inv.emailId ? h('a', { class: 'link', href: emailUrl(v.inv), target: '_blank' }, 'פתח את המייל') : null)
      : image ? imageStage(v, stored, toggle)
      : pdfFrame(v.url));
}
/** A PDF in the panel. Where the browser cannot show a PDF in a frame (Chrome on Android), its pages are drawn with pdf.js. */
function pdfFrame(url) {
  if (navigator.pdfViewerEnabled !== false) return h('iframe', { src: url + '#navpanes=0&view=FitH' });
  const box = h('div', { class: 'pdf-pages' }, h('p', { class: 'muted center' }, 'טוען…'));
  (async () => {
    const lib = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
    const pdfjs = await import(lib + 'pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = lib + 'pdf.worker.min.mjs';
    // Chrome on Android drops letters, dots and slashes from a PDF's embedded fonts when they are loaded as web fonts:
    // pdf.js draws every glyph as a path instead (disableFontFace). The character maps and standard fonts are for
    // PDFs that name a font without carrying it.
    const doc = await pdfjs.getDocument({ url, cMapUrl: lib.replace('build/', 'cmaps/'), cMapPacked: true,
      standardFontDataUrl: lib.replace('build/', 'standard_fonts/'), disableFontFace: true }).promise;
    await new Promise((r) => requestAnimationFrame(r));
    const width = (box.clientWidth || innerWidth) * (devicePixelRatio || 1);
    box.textContent = '';
    for (let n = 1; n <= doc.numPages; n++) {
      if (!box.isConnected) return;
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      const canvas = h('canvas', { width: Math.round(vp.width), height: Math.round(vp.height) });
      box.append(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    }
  })().catch((e) => { box.textContent = ''; box.append(h('p', { class: 'warn-text' }, 'לא הצלחתי להציג את ה-PDF: ' + e.message)); });
  return box;
}
/**
 * An invoice image in the panel: turned as saved, the wheel zooms in and out around the pointer, a drag moves a
 * zoomed image, and a click (not a drag) makes the panel bigger or smaller.
 */
function imageStage(v, stored, toggle) {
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
function labels(i) {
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
const badges = (i, tags = []) => {
  const list = labels(i);
  return [list.map(([t, tone]) => h('span', { class: `badge ${tone}` }, t)), tags.filter((n) => !list.some(([t]) => t === n.textContent || (t.startsWith('על שם:') && n.textContent.startsWith('על שם:'))))];
};
/** The row whose file is open in the side panel. */
const isOpen = (i) => !!ui.viewer && ui.viewer.inv?.id === i.id;
// After the panel closes, its row stays marked and fades out over a few seconds, so you see where you were.
const FADE = 5000;
function closeViewer() {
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
function goToInvoice(id) {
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
const mark = (i) => {
  if (isOpen(i)) return { class: 'active' };
  const gone = ui.lastOpen?.id === i.id ? Date.now() - ui.lastOpen.at : Infinity;
  return gone < FADE ? { class: 'fade', style: `animation-delay:-${gone}ms` } : { class: '' };
};
// Where an invoice came from, shown beside it: the email scan, a link in an email, WhatsApp (an exported chat), a file
// shared to the app from the phone, or added by hand (a photo or typed in).
const sourceName = (i) => i.source === 'whatsapp' ? 'ווטסאפ' + (i.chat ? ` · ${i.chat}` : '') : i.shared ? 'שיתוף מהטלפון' : i.source === 'files' ? 'קובץ'
  : i.source === 'manual' ? (/^image\//.test(mimeType(i.fileName ?? '')) ? 'תמונה' : 'ידני') : i.link ? 'קישור במייל' : 'מייל';
const sourceKind = (i) => (i.source === 'whatsapp' ? 'wa' : i.shared ? 'share' : i.source === 'manual' || i.source === 'files' ? 'manual' : i.link ? 'link' : 'mail');
// Line icons, one place. Fixed strings (no user input), so innerHTML is safe; size and colour come from CSS (.ic).
const ICONS = {
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7"/></svg>',
};
const icon = (name) => { const el = document.createElement('span'); el.className = 'ic'; el.setAttribute('aria-hidden', 'true'); el.innerHTML = ICONS[name]; return el; };
const sourceIcon = (i) => icon(i.source === 'whatsapp' ? 'chat' : i.shared ? 'phone' : i.source === 'files' ? 'clip'
  : i.source === 'manual' ? (/^image\//.test(mimeType(i.fileName ?? '')) ? 'camera' : 'pencil') : i.link ? 'link' : 'mail');
const SOURCES = [['mail', 'מייל'], ['link', 'קישור במייל'], ['wa', 'ווטסאפ'], ['share', 'שיתוף מהטלפון'], ['manual', 'ידני / תמונה / קובץ']];
const sourceTag = (i) => h('span', { class: 'tag srctag src-' + sourceKind(i), title: 'מקור החשבונית' }, sourceIcon(i), sourceName(i));
// authuser picks the restaurant account, or asks to sign in to it; /u/<email>/ gave a 404 when that account was not signed in.
const emailUrl = (inv) => `https://mail.google.com/mail/?authuser=${encodeURIComponent(ui.email || CONFIG.expectedEmail || 0)}#all/${inv.emailId}`;

// ------------------------------------------------------------------------------------------------
// Export

/** The CSV text (with a BOM, so Excel reads the Hebrew): the export's columns, then any extra [name, fn] columns. */
function csvText(rows, extra = []) {
  const cols = ['תאריך', 'דיווח', 'ספק', 'ח.פ/ע.מ', 'מספר חשבונית', 'סוג', 'קטגוריה', 'מקום', 'לפני מע"מ', 'מע"מ', 'סה"כ', 'מקור', 'נושא המייל', ...extra.map((x) => x[0])];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map((i) => [fmtDate(i.date), reportOf(i) ? reportName(reportOf(i)) : '', i.legalName, i.taxId, i.number, typeName(i.docType), i.category, i.location ?? '', i.beforeVat, i.vat, signed(i),
    sourceName(i), i.subject, ...extra.map((x) => x[1](i))].map(cell).join(','));
  return '﻿' + [cols.map(cell).join(','), ...lines].join('\r\n');
}
function exportCsv(rows) {
  const blob = new Blob([csvText(rows)], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `קניבר-חשבוניות-${REPORT_TABS.includes(ui.tab) ? (shownReport() === 'all' ? 'כל הדיווחים' : 'דיווח ' + reportName(shownReport())) : picked('year').filter((y) => y !== '-').join('+') || 'הכל'}.csv` });
  a.click();
}

// ------------------------------------------------------------------------------------------------
// The package for the accountant: for one report, a folder in Drive inside the app's folder, with a copy of every
// document counted in it and a CSV that lists every document of the report with its status. Copies and not
// shortcuts: a shortcut does not share its file, so the accountant could not open it without the main folder
// (which holds the state file), and a document found in Gmail has no Drive file to point at. The folder carries
// appProperties pkg/report and not `app`, so folder() never mistakes it for the main one; nothing in the app lists
// the folder's files, so the copies are never read as invoices. Running it again updates the same folder.

const hasFile = (i) => !!(i.driveId || i.fileName || i.link);
// The same "waiting for the owner" as the לבדיקה tab.
const inReview = (i) => !!(i.needsCheck || i.noTaxInvoice || (i.recheck && !i.excluded) || (i.waiting && !i.excluded && !i.dup && !i.early));
const skipReason = (i) => i.docType === 'delivery_note' ? 'תעודת משלוח' : labels(i)[0][0];
/** One report's documents: what goes to the accountant (counted, as in the report), what still waits for the owner,
 *  and how many are left out for each reason. */
function packageSummary(all, r) {
  const docs = all.filter((i) => reportOf(i) === r);
  const skipped = new Map();
  for (const i of docs) if (!i.counted && !inReview(i)) skipped.set(skipReason(i), (skipped.get(skipReason(i)) ?? 0) + 1);
  const included = docs.filter((i) => i.counted);
  return { docs, included, review: docs.filter(inReview), skipped, noFile: included.filter((i) => !hasFile(i)), outside: included.filter(outsideReport) };
}
const packageStatus = (i) => i.counted ? 'נכלל' + (hasFile(i) ? '' : ', אין קובץ') + (inReview(i) ? ' (לבדיקה: ' + labels(i)[0][0] + ')' : '')
  : inReview(i) ? 'לא נכלל, ממתין לבדיקה: ' + labels(i)[0][0] : 'לא נספר: ' + skipReason(i);
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim();
function packageFileName(i) {
  const ext = /\.[a-z0-9]{2,5}$/i.exec(i.fileName ?? '')?.[0] ?? '.pdf';
  return safeName([i.date ?? 'ללא תאריך', i.supplierName, typeName(i.docType), i.number].filter(Boolean).join(' ')) + ext;
}
const packageFolderName = (r) => `דיווח ${r} (${reportName(r)})`;
const packageIndexName = (r) => `רשימת מסמכים - דיווח ${reportName(r)}.csv`;
/** The index: every document of the report, by date, with its status and the name of its copy in the folder. */
function packageCsv(s) {
  const rows = [...s.docs].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  return csvText(rows, [['סטטוס', packageStatus], ['מחוץ לתקופה', (i) => outsideReport(i) ? 'כן' : ''],
    ['קובץ בתיקייה', (i) => i.counted && hasFile(i) ? packageFileName(i) : '']]);
}
/** What to change in the folder. existing: its copies, [{ id, name, inv }]. A copy of an invoice no longer counted
 *  goes, a second copy of the same invoice goes, a missing one is added, and one whose name changed is renamed. */
function packagePlan(included, existing) {
  const want = new Map(included.filter(hasFile).map((i) => [i.id, i]));
  const have = new Map(), remove = [];
  for (const f of existing) { if (!want.has(f.inv) || have.has(f.inv)) remove.push(f); else have.set(f.inv, f); }
  return { add: [...want.values()].filter((i) => !have.has(i.id)), remove,
    rename: [...have.values()].map((f) => ({ f, name: packageFileName(want.get(f.inv)) })).filter((x) => x.name !== x.f.name) };
}
async function driveList(q, fields) {
  const out = [];
  let page = '';
  do {
    const r = await drive(`${DRIVE}?q=${encodeURIComponent(q)}&fields=nextPageToken,files(${fields})&pageSize=1000${page ? '&pageToken=' + page : ''}`);
    out.push(...(r.files ?? []));
    page = r.nextPageToken;
  } while (page);
  return out;
}
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const packageFolderQuery = (r) => `mimeType='application/vnd.google-apps.folder' and appProperties has { key='pkg' and value='${APP}' } and appProperties has { key='report' and value='${r}' } and trashed=false`;
/** Builds or updates the report's folder in Drive; returns what was done. progress(text) says where it is. */
async function buildPackage(r, progress) {
  const s = packageSummary(view(), r);
  const fid = (await driveList(packageFolderQuery(r), 'id'))[0]?.id ?? (await drive(`${DRIVE}?fields=id`, json('POST',
    { name: packageFolderName(r), mimeType: 'application/vnd.google-apps.folder', parents: [await folder()], appProperties: { pkg: APP, report: r } }))).id;
  const children = await driveList(`'${fid}' in parents and trashed=false`, 'id,name,appProperties');
  const existing = children.filter((f) => f.appProperties?.kind === 'doc').map((f) => ({ id: f.id, name: f.name, inv: f.appProperties.inv }));
  const plan = packagePlan(s.included, existing);
  const failed = [];
  for (const f of plan.remove) await drive(`${DRIVE}/${f.id}?fields=id`, json('PATCH', { trashed: true }));
  for (const { f, name } of plan.rename) await drive(`${DRIVE}/${f.id}?fields=id`, json('PATCH', { name }));
  let n = 0;
  for (const i of plan.add) {
    progress(`מעתיק מסמכים לתיקייה: ${++n} מתוך ${plan.add.length}`);
    const meta = { name: packageFileName(i), parents: [fid], appProperties: { pkg: APP, kind: 'doc', inv: i.id } };
    try {
      if (i.driveId) await drive(`${DRIVE}/${i.driveId}/copy?fields=id`, json('POST', meta));
      else {
        const file = await invoiceFile(i);
        const form = new FormData();
        form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
        form.append('file', new Blob([file.bytes], { type: file.type }));
        await drive(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', body: form });
      }
    } catch (e) {
      if (/פג תוקף/.test(e.message)) throw e;
      failed.push(i);
    }
  }
  progress('כותב את רשימת המסמכים');
  const csv = new Blob([packageCsv(s)], { type: 'text/csv' });
  const index = children.find((f) => f.appProperties?.kind === 'index');
  if (index) {
    await drive(`${DRIVE}/${index.id}?fields=id`, json('PATCH', { name: packageIndexName(r) }));
    await drive(`${UPLOAD}/${index.id}?uploadType=media&fields=id`, { method: 'PATCH', body: csv });
  } else {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({ name: packageIndexName(r), parents: [fid], appProperties: { pkg: APP, kind: 'index' } })], { type: 'application/json' }));
    form.append('file', csv);
    await drive(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', body: form });
  }
  return { fid, added: plan.add.length - failed.length, removed: plan.remove.length, renamed: plan.rename.length, failed, kept: existing.length - plan.remove.length };
}
const validEmail = (s) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(s);
const accountantEmail = () => data.business?.accountantEmail ?? '';
/** View-only access to one report's folder; Drive itself emails the address. drive.file covers it: the app made the folder. */
const shareFolder = (fid, email) => drive(`${DRIVE}/${fid}/permissions?sendNotificationEmail=true&fields=id`,
  json('POST', { type: 'user', role: 'reader', emailAddress: email }));
/** Who the report's folder is shared with, as Drive says (so a share made or removed in Drive shows too). Asked once
 *  per opening of the box, and only with a live sign-in: it never opens Google's window by itself. */
function folderShares(r) {
  if (ui.shared?.r === r) return ui.shared;
  if (!ui.token || ui.stale || !tokenFresh()) return null;
  const st = ui.shared = { r };
  (async () => {
    const fid = (await driveList(packageFolderQuery(r), 'id'))[0]?.id;
    const perms = fid ? (await drive(`${DRIVE}/${fid}/permissions?fields=permissions(type,role,emailAddress,domain)`)).permissions ?? [] : [];
    st.with = perms.filter((p) => p.role !== 'owner').map((p) => p.type === 'anyone' ? 'כל מי שיש לו את הקישור' : p.emailAddress ?? p.domain);
  })().catch(() => { st.failed = true; }).finally(() => { if (ui.shared === st) render(); });
  return st;
}
/** The box under the report picker: what the package of the shown report holds, and the buttons that make and share it. */
function packageCard(all) {
  const r = shownReport(), s = packageSummary(all, r), st = ui.pkgState ?? {};
  const busy = st.r === r && st.busy;
  const run = () => {
    ui.pkgState = { r, busy: true, text: 'מתחיל' };
    render();
    withToken(() => buildPackage(r, (text) => { ui.pkgState.text = text; render(); }))
      .then((res) => { ui.pkgState = { r, done: res }; })
      .catch((e) => { ui.pkgState = { r }; note(e.message); })
      .finally(() => { ui.shared = null; render(); });
  };
  // The address typed in the box is for this send only; the one kept for next time is set in the settings.
  const share = () => {
    const to = (ui.shareTo ?? accountantEmail()).trim();
    if (!validEmail(to)) return note(to ? `"${to}" אינה כתובת מייל תקינה.` : 'כתוב את כתובת המייל של רואה החשבון.');
    const name = packageFolderName(r);
    if (!confirm(`לשתף את התיקייה "${name}" עם ${to}?\n\nהתיקייה תעודכן (או תיווצר) לפני השיתוף. הגישה היא לצפייה בלבד, ו-Drive ישלח לכתובת הזאת מייל על השיתוף.`)) return;
    ui.pkgState = { r, busy: true, text: 'מתחיל' };
    render();
    withToken(async () => {
      const done = await buildPackage(r, (text) => { ui.pkgState.text = text; render(); });
      ui.pkgState.done = done;
      if (done.failed.length && !confirm(`${done.failed.length} מסמכים לא הועתקו לתיקייה. לשתף את "${name}" עם ${to} בכל זאת?`)) {
        note('התיקייה לא שותפה.');
        return done;
      }
      ui.pkgState.text = 'משתף את התיקייה';
      render();
      try { await shareFolder(done.fid, to); } catch (e) {
        if (/פג תוקף/.test(e.message)) throw e;
        throw new Error(`השיתוף עם ${to} לא הצליח (${e.message}). התיקייה לא שותפה; בדוק את הכתובת ונסה שוב.`);
      }
      note(`התיקייה "${name}" שותפה לצפייה עם ${to}.`, 'ok');
      return done;
    })
      .then((done) => { ui.pkgState = { r, done }; })
      .catch((e) => { ui.pkgState = { r, done: ui.pkgState.done }; note(e.message); })
      .finally(() => { ui.shared = null; render(); });
  };
  const res = st.r === r ? st.done : null;
  const shares = busy ? null : folderShares(r);
  const li = (text, tone) => h('li', { class: tone ?? null }, text);
  return h('div', { class: 'card pkg' },
    h('div', { class: 'box-head' }, h('h2', {}, `חבילה לרואה החשבון · דיווח ${reportName(r)}`),
      h('button', { class: 'link', onclick: () => { ui.pkg = null; ui.shareTo = null; render(); } }, 'סגור')),
    h('ul', {},
      li(`${s.included.length} מסמכים נכללים (נספרים בדוח)` + (s.noFile.length ? `, ל-${s.noFile.length} מהם אין קובץ` : '')),
      s.outside.length ? li(`${s.outside.length} מהם מתוארכים מחוץ לתקופה (מסומנים ברשימה)`, 'warn-text') : null,
      s.review.length ? li(`${s.review.length} מסמכים עדיין מחכים לבדיקה שלך (לשונית לבדיקה)` + (s.review.some((i) => i.counted) ? '. מה שנספר מהם נכלל, השאר לא' : ''), 'warn-text') : null,
      s.skipped.size ? li('לא נספרו: ' + [...s.skipped].map(([why, n]) => `${why} ${n}`).join(' · '), 'muted') : null),
    h('p', { class: 'muted small' }, `נוצרת תיקייה "${packageFolderName(r)}" בתוך התיקייה של האפליקציה ב-Drive, עם עותק של כל מסמך שנכלל וקובץ CSV עם כל מסמכי הדיווח והסטטוס של כל אחד. הפעלה חוזרת מעדכנת את אותה תיקייה.`),
    busy ? h('p', {}, st.text + '...')
      : h('button', { class: 'primary', disabled: !ui.token || !s.docs.length, onclick: run }, res ? 'עדכן שוב' : 'צור / עדכן את התיקייה ב-Drive'),
    res ? h('p', { class: res.failed.length ? 'warn-text' : null },
      `התיקייה מעודכנת: ${res.added} נוספו, ${res.kept} כבר היו` + (res.removed ? `, ${res.removed} הוסרו (כבר לא נספרים)` : '') + (res.renamed ? `, ${res.renamed} שמות עודכנו` : '') + '. ',
      res.failed.length ? `לא הצלחתי להעתיק ${res.failed.length}: ${res.failed.map((i) => i.supplierName + ' ' + fmtDate(i.date)).join(', ')}. ` : '',
      h('a', { href: `https://drive.google.com/drive/folders/${res.fid}`, target: '_blank', rel: 'noopener' }, 'פתח ב-Drive')) : null,
    h('div', { class: 'pkg-share' },
      !shares ? null : shares.failed ? h('p', { class: 'muted small' }, 'לא הצלחתי לבדוק ב-Drive עם מי התיקייה משותפת.')
        : !shares.with ? h('p', { class: 'muted small' }, 'בודק עם מי התיקייה משותפת...')
        : shares.with.length ? h('p', { class: 'pkg-shared' }, '✓ התיקייה משותפת עם: ', h('bdi', {}, shares.with.join(', ')))
        : h('p', { class: 'muted small' }, 'התיקייה עדיין לא משותפת.'),
      h('label', { for: 'share-to' }, 'שיתוף עם רואה החשבון (צפייה בלבד):'),
      h('input', { id: 'share-to', type: 'email', dir: 'ltr', value: ui.shareTo ?? accountantEmail(), placeholder: 'name@example.com',
        oninput: (e) => { ui.shareTo = e.target.value; } }),
      h('button', { disabled: busy || !ui.token || !s.docs.length, onclick: share }, 'שתף את התיקייה'),
      accountantEmail() ? null : h('p', { class: 'muted small' }, 'את הכתובת הקבועה שומרים בלשונית ⚙ הגדרות.')));
}

// ------------------------------------------------------------------------------------------------
// Rendering

const root = document.getElementById('app');
function render() {
  const all = view();
  if (ui.tab === 'income') ensureInc(all);
  const rows = all.filter(inPeriod);
  // A render in the middle of an edit (a product name, say) must not throw the page back to the top: while a
  // field is focused, the scroll of the page and of every box that scrolls is kept, and the field gets the focus
  // back with its caret where it was. Nothing is kept when no field is being edited, so a tab still opens at its
  // top. The field needs an id of its own for this (see nameInput).
  const act = document.activeElement;
  const keep = act?.id && root.contains(act) ? { id: act.id, ...caretOf(act) } : null;
  const tops = keep ? [...root.querySelectorAll(SCROLLERS)].map((el) => el.scrollTop) : null;
  const pageY = window.scrollY;
  root.replaceChildren(...[
    header(all),
    ui.message ? h('div', { class: `msg ${ui.message.kind}` }, ui.message.text, h('button', { class: 'x', onclick: () => { ui.message = null; render(); } }, '×')) : null,
    ui.busy ? progress() : null,
    elsewhere(),
    !ui.token ? signInCard() : null,
    ...(data.invoices.length ? [['list', 'check', 'skipped', 'deleted', 'suppliers', 'grid'].includes(ui.tab) ? subTabs(all) : null, ['suppliers', 'products', 'meat', 'settings', 'skipped', 'deleted'].includes(ui.tab) ? null : filters(all), ui.tab === 'list' && ui.pkg && shownReport() !== 'all' ? packageCard(all) : null, body(rows, all)] : [ui.token && !ui.busy ? h('div', { class: 'card center' }, h('p', {}, 'עדיין אין חשבוניות. לחץ "סרוק את המייל" כדי למצוא את כל החשבוניות במייל.')) : null]),
    ui.dialog ? dialog() : null,
    ui.viewer ? viewer() : null,
    ui.compare ? compareView() : null,
  ].filter(Boolean));
  document.body.classList.toggle('viewing', !!ui.viewer);
  document.body.classList.toggle('viewing-big', !!ui.viewer?.big);
  if (keep) {
    const now = [...root.querySelectorAll(SCROLLERS)];
    if (now.length === tops.length) now.forEach((el, n) => { if (tops[n]) el.scrollTop = tops[n]; });
    if (pageY) window.scrollTo(0, pageY);
    const el = document.getElementById(keep.id);
    if (el) { el.focus(); if (keep.start != null) { try { el.setSelectionRange(keep.start, keep.end); } catch { /* not a text field */ } } }
  }
}

// The boxes that scroll on their own (the invoice panel's details, a dialog, a wide table), for keeping the place.
const SCROLLERS = '.viewer-info, .dialog, .scroll, .multi-list';
const caretOf = (el) => { try { return { start: el.selectionStart, end: el.selectionEnd }; } catch { return {}; } };

/** A product-name field. Enter saves it and moves to the next one, so the list can be run through; the render the
 *  save causes keeps the place, because the field has an id of its own (see render). */
function nameInput(id, attrs) {
  return h('input', { ...attrs, id, type: 'text', class: ((attrs.class ?? '') + ' name-input').trim(),
    onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const fields = [...document.querySelectorAll('input.name-input')];
      const nextId = fields[fields.indexOf(e.target) + 1]?.id;
      e.target.dispatchEvent(new Event('change'));   // saves, and usually renders the page anew
      const next = nextId ? document.getElementById(nextId) : null;
      if (next) { next.focus(); next.select(); }
    } });
}

/** When the data was last read from Drive (where the phone's imports arrive), and a refresh. An old sign-in can't
 *  read Drive until it is renewed, which the click on it does. */
function syncState() {
  const min = ui.synced ? Math.floor((Date.now() - ui.synced) / 60000) : null;
  const stale = ui.stale || !tokenFresh();
  const text = stale ? 'לא מתעדכן: לחץ לרענון' : min == null ? 'רענן' : min < 1 ? 'עודכן עכשיו' : `עודכן לפני ${min} דק'`;
  return h('button', { class: 'sync' + (stale ? ' stale' : ''), disabled: !!ui.busy, title: 'קורא שוב את הנתונים מ-Drive (כולל מה שנוסף בטלפון)',
    onclick: async () => { try { if (stale) await renew(); await loadDrive(); render(); } catch (e) { note(e.message); } } }, '⟳ ', text);
}
function header(all) {
  const check = all.filter((i) => i.needsCheck || i.noTaxInvoice || (i.recheck && !i.excluded) || (i.waiting && !i.excluded && !i.dup && !i.early)).length;
  return h('header', {},
    h('div', { class: 'title' }, h('h1', {}, 'ניהול קניבר'), ui.email ? h('span', { class: 'muted' }, ui.email) : null, ui.token ? syncState() : null),
    // Adding invoices, one menu: the email scan, one invoice by hand, a WhatsApp chat export.
    ui.token ? h('details', { class: 'add-menu' },
      h('summary', { class: 'primary' }, '＋ הוספת חשבוניות'),
      h('div', { class: 'add-menu-list' },
        h('button', { disabled: !!ui.busy, onclick: (e) => { e.target.closest('details').open = false; scan(); } }, h('b', {}, icon('mail'), data.lastScan ? 'סרוק מיילים חדשים' : 'סרוק את המייל'),
          h('span', { class: 'muted small' }, data.lastScan ? 'נסרק לאחרונה ' + new Date(data.lastScan).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'חשבוניות וקבלות מהמייל')),
        h('button', { onclick: (e) => { e.target.closest('details').open = false; ui.dialog = { inv: newInvoice() }; render(); } }, h('b', {}, icon('clip'), 'הוספה ידנית'), h('span', { class: 'muted small' }, 'קובץ או צילום של חשבונית. אפשר לבחור כמה קבצים יחד')),
        h('label', { class: 'menu-item' }, h('b', {}, icon('chat'), "ייבוא צ'אט מווטסאפ"), h('span', { class: 'muted small' }, 'קובץ zip שיוצא מווטסאפ עם המדיה. קבצים שכבר יובאו מדלגים עליהם'),
          h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: (e) => { e.target.closest('details').open = false; importFiles([...e.target.files]); } })))) : null,
    data.invoices.length ? h('nav', {},
      [['summary', 'סיכום לפי קטגוריה'], ['fixed', 'הוצאות קבועות'], ['list', ['חשבוניות', check ? h('span', { class: 'tab-badge', title: 'חשבוניות לבדיקה' }, check) : null]], ['income', 'פלטפורמות'], ['suppliers', 'ספקים'], ['products', 'מוצרים'], ['meat', 'בשר ועוף'], ['settings', '⚙ הגדרות']]
        .map(([id, label]) => h('button', { class: ui.tab === id || (id === 'list' && ['check', 'skipped', 'deleted'].includes(ui.tab)) || (id === 'suppliers' && ui.tab === 'grid') ? 'tab on' : 'tab', onclick: () => { if (ui.tab !== id) Object.assign(ui, { supProduct: null, supPick: null, supMeasure: null, supSel: null });
          // Into the invoices tab from outside it: "לבדיקה" when anything waits there, otherwise "טופלו".
          ui.tab = id === 'list' && check && !['list', 'check', 'skipped', 'deleted'].includes(ui.tab) ? 'check' : id;
          render(); } }, label))) : null,
  );
}

function signInCard() {
  return h('div', { class: 'card center' },
    h('p', {}, `התחבר עם חשבון Google של המסעדה (${CONFIG.expectedEmail}).`),
    h('p', { class: 'muted' }, 'האתר רק קורא מיילים (לא שולח ולא מוחק), ושומר את הסיכום בתיקייה "קניבר - חשבוניות" ב-Drive.'),
    h('button', { class: 'primary', onclick: () => signIn().then(() => { ui.stale = false; return afterSignIn(); }).catch((e) => note(e.message)) }, 'התחברות עם Google'));
}

const fmtAgo = (min) => min < 60 ? `לפני ${min} דק'` : min < 1440 ? `לפני ${Math.round(min / 60)} שעות` : `לפני ${Math.round(min / 1440)} ימים`;
/** An import running on another device (the phone, with a WhatsApp export): its progress, from the data in Drive. */
function elsewhere() {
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
// Every minute, while the page is in front and nothing here waits to be saved: the data in Drive again, to show what
// another device added (and its import's progress). Only with a fresh token: a popup never opens by itself.
// A newer version of the site: the page loads it when nothing would be lost (an import goes on by itself after it).
const VERSION = new URL(import.meta.url).searchParams.get('v');
setInterval(async () => {
  if (document.hidden || !VERSION) return;
  try {
    const v = /app\.js\?v=(\d+)/.exec(await (await fetch('./?u=' + Date.now(), { cache: 'no-store' })).text())?.[1];
    if (v && +v > +VERSION && !ui.dialog && !pendingSave && !saveFails && (!ui.busy || ui.busy.import)) location.reload();
  } catch { /* offline */ }
}, 120000);
setInterval(() => {
  // The hour of the sign-in ran out while the page was open: the next click anywhere renews it (and reads Drive).
  if (ui.token && !ui.stale && !tokenFresh() && !ui.busy) { ui.stale = true; render(); return; }
  if (document.hidden || !ui.token || ui.stale || !tokenFresh() || ui.busy || ui.dialog || ui.viewer?.editing || pendingSave || Date.now() - lastLocalSave < 15000) return;
  loadDrive().then(render).catch(() => {});
}, 60000);

// The steps of a WhatsApp import, from sharing the file to the data in Drive.
const WA_STEPS = ['קבלת הקובץ ששיתפת', 'פתיחת הזיפ', 'מציאת התמונות וקבצי ה-PDF שאפשר שיהיו חשבוניות', 'כל קובץ בתורו: קריאה, שמירה ב-Drive והוספה לרשימה', 'סיום'];
function progress() {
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

document.addEventListener('click', () => { if (ui.incMenu) { ui.incMenu = false; render(); } });
function periodBar(all) {
  ensureInc(all);
  const c = ui.inc, today = new Date().toISOString().slice(0, 7), set = (v) => { ui.inc = v; ui.incMenu = false; render(); };
  const shift = (m, n) => { const d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
  const label = (m) => `${MONTHS_FULL[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
  const base = c.mode === 'month' ? c.month : today;
  const last12 = Array.from({ length: 12 }, (_, n) => shift(today, -n));
  const years = [...new Set(all.map((i) => (i.periodEnd || i.date || '').slice(0, 4)).filter(Boolean).concat(today.slice(0, 4)))].sort().reverse();
  const mode = (m, text, v) => h('button', { class: 'subtab' + (c.mode === m ? ' on' : ''), onclick: () => set(v) }, text);
  return h('div', { class: 'period-bar' },
    h('div', { class: 'stepper' },
      h('button', { class: 'step', title: 'חודש קודם', onclick: () => set({ mode: 'month', month: shift(base, -1) }) }, '‹'),
      h('div', { class: 'month-pick' },
        h('button', { class: 'subtab' + (c.mode === 'month' ? ' on' : ''), onclick: (e) => { e.stopPropagation(); ui.incMenu = !ui.incMenu; render(); } },
          c.mode === 'month' ? label(c.month) : 'בחירת חודש', ' ▾'),
        ui.incMenu ? h('div', { class: 'month-menu', onclick: (e) => e.stopPropagation() }, last12.map((m) => h('button', { class: m === c.month && c.mode === 'month' ? 'on' : '', onclick: () => set({ mode: 'month', month: m }) }, label(m) + (m === today ? ' (נוכחי)' : '')))) : null),
      h('button', { class: 'step', title: 'חודש הבא', disabled: c.mode === 'month' && c.month >= today, onclick: () => set({ mode: 'month', month: shift(base, 1) }) }, '›')),
    h('button', { class: 'subtab', title: 'חוזר לדיווח האחרון', onclick: () => { ui.inc = null; ui.incMenu = false; render(); } }, 'הדיווח האחרון'),
    mode('year', c.mode === 'year' ? 'שנת ' + c.year : 'השנה', { mode: 'year', year: c.year ?? today.slice(0, 4) }),
    c.mode === 'year' ? h('select', { onchange: (e) => set({ mode: 'year', year: e.target.value }) }, years.map((y) => h('option', { value: y, selected: y === c.year }, y))) : null,
    h('button', { class: 'subtab range-ctl' + (c.mode === 'range' ? ' on' : ''), onclick: () => { (ui.rp ??= {}).open = true; ui.rp.a = null; set({ mode: 'range', from: c.from ?? '', to: c.to ?? '' }); ui.incMenu = false; } }, 'טווח תאריכים'),
    c.mode === 'range' ? h('span', { class: 'range-ctl' }, rangePicker(c.from || null, c.to || null, (f, t) => { ui.inc = { mode: 'range', from: f ?? '', to: t ?? '' }; render(); })) : null,
    mode('all', 'הכל', { mode: 'all' }));
}

function filters(all) {
  if (ui.tab === 'income') return periodBar(all);
  const years = [...new Set(all.map((i) => i.date?.slice(0, 4)).filter(Boolean))].sort().reverse();
  const list = ui.tab === 'list', byReport = REPORT_TABS.includes(ui.tab);
  const dated = !byReport && !['suppliers', 'products'].includes(ui.tab); // the suppliers pages have their own dates
  const on = (dated && (picked('year').length || picked('month').length)) || (list && (['category', 'location', 'type', 'source'].some((k) => picked(k).length) || ui.hiddenSuppliers?.length || ui.search || ui.showAll));
  const clear = () => { ui.f = {}; ui.hiddenSuppliers = []; ui.search = ''; ui.showAll = false; render(); };
  return h('div', { class: 'filters' },
    byReport ? reportPicker(all) : null,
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
    h('button', { onclick: () => exportCsv(all.filter((i) => i.counted && inPeriod(i))) }, 'ייצוא לאקסל (CSV)'),
    list && shownReport() !== 'all' ? h('button', { class: ui.pkg ? 'on' : null, title: 'תיקייה ב-Drive עם כל המסמכים של הדיווח ורשימה שלהם', onclick: () => { ui.pkg = !ui.pkg; ui.shared = null; render(); } }, 'חבילה לרואה חשבון') : null);
}

/** The reports from the first one to the one after the current, and any later one an invoice was put in. */
function reportList(all) {
  const last = [shiftReport(currentReport(), 1), ...all.map(reportOf).filter(Boolean)].sort().at(-1);
  const out = [];
  for (let r = FIRST_REPORT; r <= last; r = shiftReport(r, 1)) out.push(r);
  return out;
}
/** Which two-month report the invoices tab shows: the one being prepared at first, a step to either side, or all. */
function reportPicker(all) {
  const cur = currentReport(), r = shownReport(), list = reportList(all);
  const n = (x) => all.filter((i) => i.counted && reportOf(i) === x).length;
  const set = (v) => { ui.rep = v; render(); };
  return h('div', { class: 'report-pick' + (r === cur ? '' : ' on') },
    h('button', { class: 'step', title: 'הדיווח הקודם', disabled: r === 'all' || r <= FIRST_REPORT, onclick: () => set(shiftReport(r, -1)) }, '‹'),
    h('select', { title: 'הדיווח הדו-חודשי לרואה החשבון: החשבוניות ששייכות אליו, גם אם התאריך שלהן מוקדם יותר', onchange: (e) => set(e.target.value) },
      [...list].reverse().map((x) => h('option', { value: x, selected: x === r }, `דיווח ${reportName(x)}${x === cur ? ' (הנוכחי)' : ''} · ${n(x)}`)),
      h('option', { value: 'all', selected: r === 'all' }, 'כל הדיווחים')),
    h('button', { class: 'step', title: 'הדיווח הבא', disabled: r === 'all' || r >= list.at(-1), onclick: () => set(shiftReport(r, 1)) }, '›'),
    r !== cur ? h('button', { class: 'link small', onclick: () => set(null) }, 'לדיווח הנוכחי') : null);
}

/** A filter of many choices: a list with a checkbox each, all ticked at first (no filter). Picked values are kept in
 *  ui.f[key]; a filter that leaves anything out is colored, so it is clear it is on. */
function multiFilter(key, allLabel, noun, options) {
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
function supplierFilter(all) {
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
// An open filter list closes on a click outside it.
/** One filter list open at a time: opening one closes the others. */
function openOnly(el, key) {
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

// All the invoices: the ones done (first, the default) and the ones to check, two tabs inside it.
function subTabs(all) {
  const n = all.filter((i) => i.needsCheck || i.noTaxInvoice || (i.recheck && !i.excluded) || (i.waiting && !i.excluded && !i.dup && !i.early)).length;
  const skipped = all.filter((i) => i.excluded || (i.dup || i.covered || (i.early && i.status !== 'not') || i.notExpense || (i.status === 'not' && !i.deliveryNote))).length;
  const binned = data.invoices.length - all.length;
  const tab = (id, label, ...more) => h('button', { class: ui.tab === id ? 'on' : '', onclick: () => { ui.tab = id; render(); } }, label, ...more);
  // The suppliers: each supplier's page (first, the default) and the table of suppliers by month.
  if (['suppliers', 'grid'].includes(ui.tab)) return h('div', { class: 'sub-tabs', role: 'tablist' }, tab('suppliers', 'ספקים'), tab('grid', 'ספקים לפי חודש'));
  return h('div', { class: 'sub-tabs', role: 'tablist' },
    h('button', { class: 'st-done' + (ui.tab === 'list' ? ' on' : ''), title: 'חשבוניות שנספרות בדוח', onclick: () => { ui.tab = 'list'; render(); } }, h('span', { class: 'st-ico' }, '✓'), 'טופלו'),
    h('button', { class: 'st-check' + (ui.tab === 'check' ? ' on' : ''), title: 'מחכות לפעולה שלך', onclick: () => { ui.tab = 'check'; render(); } }, h('span', { class: 'st-ico' }, '!'), 'לבדיקה', n ? h('span', { class: 'tab-badge' }, n) : null),
    h('button', { class: 'st-skip' + (ui.tab === 'skipped' ? ' on' : ''), title: 'כפילויות, קבלות על חשבוניות קיימות, מסמכים שאינם חשבונית הוצאה ומסמכי מכירה', onclick: () => { ui.tab = 'skipped'; render(); } }, h('span', { class: 'st-ico' }, '–'), 'לא נספרו', h('span', { class: 'tab-count' }, skipped)),
    binned || ui.tab === 'deleted' ? h('button', { class: 'st-del' + (ui.tab === 'deleted' ? ' on' : ''), title: 'חשבוניות שמחקת. אפשר לשחזר אותן מכאן', onclick: () => { ui.tab = 'deleted'; render(); } }, h('span', { class: 'st-ico' }, '×'), 'נמחקו', h('span', { class: 'tab-count' }, binned)) : null);
}
function body(rows, all) {
  if (ui.tab === 'summary') return summary(rows);
  if (ui.tab === 'grid') return grid(rows);
  if (ui.tab === 'fixed') return fixed(all);
  if (ui.tab === 'check') return check(all, 'check');
  if (ui.tab === 'skipped') return check(all, 'skipped');
  if (ui.tab === 'deleted') return check(all, 'deleted');
  if (ui.tab === 'settings') return settings(all);
  if (ui.tab === 'income') return income(rows, all);
  if (ui.tab === 'suppliers') return suppliers(all);
  if (ui.tab === 'products') return productsTab(all);
  if (ui.tab === 'meat') return meatTab(all);
  const q = norm(ui.search);
  return table(rows.filter((i) => (i.counted || ui.showAll) && pass('category', i.category) && pass('type', i.docType ?? 'tax_invoice') &&
    pass('location', i.location ?? 'none') && pass('source', sourceKind(i)) && !(ui.hiddenSuppliers ?? []).includes(i.key) &&
    (!q || norm(i.supplierName).includes(q) || norm(i.legalName).includes(q) || norm(i.number).includes(q) || norm(i.subject).includes(q))));
}

// ------------------------------------------------------------------------------------------------
// Platform income: the sales invoices the delivery platforms (Wolt, Mishloha, HAAT...) issue in the business's
// name, beside the commission invoices they charge. Not part of the expense report; only to see the numbers.

const FEES = 'משלוחים ועמלות סליקה';
const VAT_RATE = 1.18;
const MONTH_SHORT = ['ינו', 'פבר', 'מרץ', 'אפר', 'מאי', 'יונ', 'יול', 'אוג', 'ספט', 'אוק', 'נוב', 'דצמ'];
const PLATFORM_FAMILY = [['wolt', /wolt|וולט|וואלט/i], ['haat', /haat|האאט|האט/i], ['10bis', /10\s*bis|10\s*ביס|תן\s*ביס|takeaway|cibus|סיבוס/i], ['mishloha', /mishloha|משלוחה/i]];
const familyOf = (...xs) => { const s = xs.filter(Boolean).join(' '); return PLATFORM_FAMILY.find(([, re]) => re.test(s))?.[0] ?? null; };
function income(rows, all = rows) {
  // A sale: one of the business's own invoices, addressed to a platform (its tax id read as the customer).
  const sales = rows.filter((i) => i.notExpense === 'מסמך מכירה של העסק (הכנסה)' && i.buyerTaxId && i.total != null && !/^(netting|sales)_report/i.test(i.fileName ?? ''));
  const platforms = new Map();
  // A platform with fee invoices in the period but no sales invoice of its own yet (they come later) still shows.
  const known = new Set(all.filter((i) => i.notExpense === 'מסמך מכירה של העסק (הכנסה)' && i.buyerTaxId).map((i) => 'id:' + i.buyerTaxId));
  for (const i of rows) if (i.counted && i.category === FEES && i.key && (known.has(i.key) || familyOf(i.supplier, i.from)))
    platforms.set(i.key, { key: i.key, name: data.supplierAlias?.[i.key] || i.supplierName, sales: [], fees: [] });
  for (const s of sales) {
    const key = 'id:' + s.buyerTaxId;
    if (!platforms.has(key)) platforms.set(key, { key, name: data.supplierAlias?.[key] || s.buyerName || s.buyerTaxId, sales: [], fees: [] });
    platforms.get(key).sales.push(s);
  }
  // Its fees: the platform's counted invoices in the deliveries and card-fees category (not goods bought through it).
  for (const p of platforms.values()) p.fees = rows.filter((i) => i.key === p.key && i.counted && i.category === FEES);
  const sum = (list) => list.reduce((t, i) => t + (signed(i) ?? 0), 0);
  // The switch "subtract setup costs" (on by default) takes the one-time setup cost marked in a fee invoice's
  // edit out of its fees; every amount and rate below follows it.
  const setup = rows.some((i) => i.setupCost);
  const takeSetup = ui.takeSetup ?? true;
  const feeSum = (list) => list.reduce((t, i) => t + (signed(i) ?? 0) - (takeSetup ? Math.abs(i.setupCost ?? 0) : 0), 0);
  const list = [...platforms.values()].map((p) => ({ ...p, sold: sum(p.sales), fee: feeSum(p.fees) })).sort((a, b) => b.sold - a.sold);
  if (!list.length) return h('div', { class: 'card' }, h('h2', {}, 'הכנסות מפלטפורמות'),
    h('p', { class: 'muted' }, 'לא נמצאו בתקופה הזאת חשבוניות מכירה שהפלטפורמות הפיקו בשם העסק.'));
  const sold = sum(list.flatMap((p) => p.sales)), fee = list.reduce((t, p) => t + p.fee, 0);
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 + '%' : '—');
  const monthOf = (i) => (i.periodEnd || i.date || '').slice(0, 7);
  const reports = rows.filter((r) => r.orderReport && r.id);
  const nameOf = (key) => String(list.find((p) => p.key === key)?.name ?? '').toLowerCase();
  const ob = (i) => {
    if (i.base) return i.base;
    const domain = (x) => /@([\w.-]+)/.exec(x?.from ?? '')?.[1]?.toLowerCase();
    const same = (r) => r.key === i.key || (domain(r) && domain(r) === domain(i)) || (nameOf(i.key) && String(r.supplier ?? '').toLowerCase().includes(nameOf(i.key)));
    const r = i.orderReport ? i : reports.find((r) => r !== i && same(r) && monthOf(r) === monthOf(i));
    return r ? { total: r.orderReport.total, cash: r.orderReport.cash ?? 0 } : null;
  };
  // What a rate is of: every order the platform took commission on (card and cash, from its fee invoices or monthly
  // report), else only the sales invoices, which leave out the orders paid in cash.
  const baseOf = (p) => { const b = p.fees.filter((i) => ob(i)?.total != null); return b.length ? { n: b.reduce((t, i) => t + ob(i).total, 0), of: 'מההזמנות' } : { n: p.sold, of: 'מהמכירות' }; };
  // What the platform's own documents say it pays into the bank (a report or payment notice with the net figure),
  // in the period picked. Exact; the "what is left after fees" above is only an estimate from the invoices.
  const payDate = (r) => r.payout.date || r.date || r.periodEnd || (r.received ? new Date(r.received).toISOString().slice(0, 10) : '');
  const payoutsOf = (p) => {
    const fam = familyOf(p.name, ...p.fees.map((i) => i.supplier), ...p.fees.map((i) => i.from));
    const seen = new Set();
    return fam ? all.filter((r) => r.payout && familyOf(r.supplier, r.from, r.subject, r.fileName) === fam && dateOk(payDate(r)))
      .filter((r) => { const k = [fam, r.payout.amount, payDate(r)].join('|'); return !seen.has(k) && seen.add(k); })
      .sort((a, b) => payDate(a).localeCompare(payDate(b))) : [];
  };
  // All of them for the summary, also a platform with no sales invoice here (10bis), named by its family or its supplier.
  const allPayouts = () => {
    const seen = new Set();
    return all.filter((r) => r.payout && dateOk(payDate(r)))
      .filter((r) => { const k = [familyOf(r.supplier, r.from, r.subject, r.fileName) ?? r.supplier, r.payout.amount, payDate(r)].join('|'); return !seen.has(k) && seen.add(k); })
      .sort((a, b) => payDate(a).localeCompare(payDate(b)));
  };
  const payerOf = (r) => list.find((p) => payoutsOf(p).includes(r))?.name ?? r.supplier ?? '';
  const payoutTile = (pays) => pays.length ? tile('הופקד / יופקד בפועל (לפי המסמכים)', money(pays.reduce((t, r) => t + r.payout.amount, 0)), pays.length + ' מסמכי תשלום; שלילי = החוב שלך לפלטפורמה') : null;
  const payoutTable = (pays) => pays.length ? h('table', { class: 'mini' }, h('tbody', {}, pays.map((r) => h('tr', {},
    h('td', {}, fmtDate(payDate(r))), h('td', {}, payerOf(r)), h('td', {}, r.payout.amount < 0 ? 'לא מועבר, נשאר חוב' : 'מועבר לבנק'), h('td', { class: 'muted small' }, r.fileName ?? r.subject ?? ''),
    h('td', { class: 'num' }, money(r.payout.amount)))))) : null;
  // The bottom line of every platform together: all orders (card, cash, Cibus/10bis), the commission (the % lines),
  // everything else charged, and what was paid in all, each as a share of the orders (same figures as a platform's page).
  // The marketing credit a platform adds on top of its commission (e.g. Mishloha's "+3% credit for accrual", chosen by
  // the owner): its own line, not part of the commission and not an ordinary extra service.
  const isCredit = (l) => l.kind !== 'pct' && l.kind !== 'setup' && /קרדיט|צבירה/.test(l.label ?? '');
  const creditOf = (p) => p.fees.flatMap((i) => i.lines ?? []).filter(isCredit).reduce((t, l) => t + l.amount, 0) * VAT_RATE;
  const bottomOf = (p) => {
    const e = data.supplierTerms?.[p.key]?.expect, b = baseOf(p);
    const pp = p.fees.flatMap((i) => i.lines ?? []).filter((l) => l.kind === 'pct').reduce((t, l) => t + l.amount, 0);
    return { rev: b.of === 'מההזמנות' ? b.n : (e?.pct && pp ? pp / (e.pct / 100) : b.n), comm: pp * VAT_RATE, fee: p.fee, credit: creditOf(p) };
  };
  const bt = list.map(bottomOf), revAll = bt.reduce((t, x) => t + x.rev, 0), commAll = bt.reduce((t, x) => t + x.comm, 0), creditAll = bt.reduce((t, x) => t + x.credit, 0);
  const splitAll = list.every((p, n) => !p.fee || bt[n].comm > 0);
  const bottomTiles = () => revAll ? h('div', { class: 'tiles' },
    tile('הכנסות דרך פלטפורמות', money(revAll), 'כל ההזמנות: אשראי, מזומן, סיבוס/תן ביס'),
    splitAll ? tile('עמלת אחוזים (לפי ההסכם)', money(commAll), pct(commAll, revAll) + ' מההכנסות, לפי שורת האחוזים בחשבונית') : null,
    splitAll && creditAll ? tile('קרדיט שיווקי', money(creditAll), pct(creditAll, revAll) + ' מההכנסות, לפי בחירתך') : null,
    splitAll ? tile('שירותים נוספים', money(fee - commAll - creditAll), pct(fee - commAll - creditAll, revAll) + ' מההכנסות') : null,
    tile('סה"כ שילמת לפלטפורמות', money(fee), pct(fee, revAll) + ' מההכנסות')) : null;
  const allBased = list.every((p) => baseOf(p).of === 'מההזמנות'), totalBase = list.reduce((t, p) => t + baseOf(p).n, 0);
  const tile = (label, value, hint) => h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), hint ? h('div', { class: 'muted small' }, hint) : null);
  // One bar per platform: what is left after its fees, then the fees, together the sales (one scale for all bars).
  const max = Math.max(...list.map((p) => Math.max(p.sold, p.fee)), 1);
  const bars = h('div', { class: 'inc-bars' },
    h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'sw net' }), 'נשאר אחרי עמלות'), h('span', {}, h('i', { class: 'sw fee' }), 'עמלות')),
    list.map((p) => {
      const net = Math.max(0, p.sold - p.fee), f = Math.min(p.fee, p.sold);
      return h('div', { class: 'inc-row' },
        h('div', { class: 'inc-name go', title: 'לדף של ' + p.name, onclick: () => { ui.platform = p.key; render(); scrollTo(0, 0); } }, platformLogo(p), p.name),
        h('div', { class: 'inc-track' },
          net ? h('div', { class: 'seg net', style: `width:${(net / max) * 100}%`, 'data-tip': `${p.name}: נשאר אחרי עמלות ${money(net)}` }) : null,
          f > 0 ? h('div', { class: 'seg fee', style: `width:${(f / max) * 100}%`, 'data-tip': `${p.name}: עמלות ${money(p.fee)} (${pct(p.fee, baseOf(p).n)} ${baseOf(p).of})` }) : null),
        h('div', { class: 'inc-val' }, money(p.sold), h('span', { class: 'muted small' }, ` · עמלות ${money(p.fee)} · ${pct(p.fee, baseOf(p).n)}`)));
    }));
  // By month (the month the sales period ends in).
  const months = [...new Set(list.flatMap((p) => [...p.sales, ...p.fees].map(monthOf)).filter(Boolean))].sort();
  const inMonth = (list, m) => list.filter((i) => monthOf(i) === m);
  const monthName = (m) => `${MONTH_SHORT[+m.slice(5) - 1]} ${m.slice(2, 4)}`;
  const byMonth = h('div', { class: 'card flush scroll' }, h('table', { class: 'grid' },
    h('thead', {}, h('tr', {}, h('th', {}, 'פלטפורמה'), h('th', {}, ''), months.map((m) => h('th', { class: 'num' }, monthName(m))), h('th', { class: 'num' }, 'סה"כ'))),
    h('tbody', {}, list.flatMap((p) => [
      h('tr', {}, h('td', { rowspan: 2 }, h('strong', {}, p.name)), h('td', { class: 'muted' }, 'מכירות'), months.map((m) => h('td', { class: 'num' }, money(sum(inMonth(p.sales, m))))), h('td', { class: 'num strong' }, money(p.sold))),
      h('tr', {}, h('td', { class: 'muted' }, 'עמלות'), months.map((m) => h('td', { class: 'num' }, money(feeSum(inMonth(p.fees, m))))), h('td', { class: 'num strong' }, money(p.fee)))]))));
  // The documents themselves: a click opens the file in the side panel.
  const docTableFor = (ps) => { const docs = ps.flatMap((p) => [...p.sales.map((i) => [p, i, 'מכירה']), ...p.fees.map((i) => [p, i, 'עמלה'])])
    .sort((a, b) => (a[1].periodEnd || a[1].date || '').localeCompare(b[1].periodEnd || b[1].date || ''));
  return h('div', { class: 'card flush scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, ['תאריך', 'פלטפורמה', 'מסמך', 'תקופה', 'מספר', 'לפני מע"מ', 'מע"מ', 'סה"כ'].map((t, n) => h('th', { class: n > 4 ? 'num' : '' }, t)))),
    h('tbody', {}, docs.map(([p, i, what]) => {
      const m = mark(i);
      return h('tr', { class: ['clickable', m.class].join(' ').trim(), style: m.style, 'data-file': '1', 'data-id': i.id, title: 'לחץ לפתיחה', onclick: () => openFile(i) },
        h('td', {}, fmtDate(i.date)), h('td', {}, p.name), h('td', {}, h('span', { class: 'badge ' + (what === 'מכירה' ? 'ok' : 'muted') }, what), i.setupCost ? h('span', { class: 'badge muted' }, 'כולל הקמה ' + money(i.setupCost)) : null),
        h('td', { class: 'muted small' }, i.periodStart || i.periodEnd ? `${fmtDate(i.periodStart)} – ${fmtDate(i.periodEnd)}` : '—'), h('td', {}, i.number ?? '—'),
        h('td', { class: 'num' }, i.total != null && i.vat != null ? money(signed(i) - Math.sign(signed(i)) * Math.abs(i.vat)) : '—'),
        h('td', { class: 'num' }, i.vat != null ? money(Math.abs(i.vat)) : '—'), h('td', { class: 'num' }, money(signed(i))));
    })))); };
  const docTable = docTableFor(list);
  // What was read out of each platform document of the period: the orders (card and cash), the commission lines
  // and the net amount paid. Sales and fee invoices, monthly reports and payment notices, one row each.
  const readTable = () => {
    const seen = new Set(), docs = [];
    for (const i of [...list.flatMap((p) => [...p.sales, ...p.fees]), ...reports, ...allPayouts()]) if (i.id && !seen.has(i.id)) { seen.add(i.id); docs.push(i); }
    docs.sort((a, b) => (a.periodEnd || a.date || '').localeCompare(b.periodEnd || b.date || ''));
    if (!docs.length) return h('div', { class: 'card' }, h('p', { class: 'muted' }, 'אין מסמכים בתקופה הזאת.'));
    const kind = (i) => i.payout ? 'הודעת תשלום' : i.orderReport && !i.counted ? 'דוח חודשי' : i.notExpense ? 'חשבונית מכירה' : 'חשבונית עמלה';
    const who = (i) => list.find((p) => p.key === i.key)?.name ?? list.find((p) => p.sales.includes(i))?.name ?? i.supplier ?? '';
    const dash = (v) => (v == null || v === 0 ? '—' : money(v));
    return h('div', { class: 'card flush scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['פלטפורמה', 'מסמך', 'תקופה', 'מספר', 'הזמנות', 'מזומן', 'עמלה באחוזים', 'סה"כ במסמך', 'שולם נטו'].map((t, n) => h('th', { class: n > 3 ? 'num' : '' }, t)))),
      h('tbody', {}, docs.map((i) => {
        const o = ob(i), pl = (i.lines ?? []).filter((l) => l.kind === 'pct').reduce((t, l) => t + l.amount, 0);
        return h('tr', { class: 'clickable', title: 'לחץ לפתיחה', onclick: () => openFile(i) },
          h('td', {}, who(i)), h('td', {}, h('span', { class: 'badge muted' }, kind(i))),
          h('td', { class: 'muted small' }, i.periodStart || i.periodEnd ? `${fmtDate(i.periodStart)} – ${fmtDate(i.periodEnd)}` : fmtDate(i.date)), h('td', {}, i.number ?? '—'),
          h('td', { class: 'num' }, dash(o?.total)), h('td', { class: 'num' }, dash(o?.cash)), h('td', { class: 'num' }, dash(pl * VAT_RATE)),
          h('td', { class: 'num' }, i.total != null ? money(signed(i)) : '—'), h('td', { class: 'num' }, i.payout ? money(i.payout.amount) : '—'));
      }))));
  };
  // The short lines Gemini read from the platform documents (platlines.js), one table per platform and kind of
  // document (sales / fees) for the period; a document not yet read in the current shape is counted, not shown.
  const isPlatDoc = (i) => !i.excluded && !i.dup && !i.deleted && (i.fileName || i.driveId || i.link) &&
    ((i.notExpense === 'מסמך מכירה של העסק (הכנסה)' && i.buyerTaxId && !/^(netting|sales)_report/i.test(i.fileName ?? '')) || (i.counted && i.category === FEES && i.key && (known.has(i.key) || familyOf(i.supplier, i.from))));
  const toRead = all.filter((i) => isPlatDoc(i) && needsPlatRead(i));
  const readAgain = () => toRead.length ? h('div', { class: 'banner' },
    h('span', {}, `${toRead.length} מסמכי פלטפורמות עוד לא נקראו בפירוט הקצר (בכל התקופות).`),
    h('button', { class: 'primary', disabled: !!ui.busy || !ui.token, title: 'מסמך אחד בכל פעם, כדי להישאר במכסה החינמית של Gemini', onclick: () => readItemsAll(toRead, 'מסמכי הפלטפורמות') }, `קרא את מסמכי הפלטפורמות מחדש (${toRead.length})`)) : null;
  const linesTables = (ps) => {
    const docs = ps.flatMap((p) => [...p.sales.map((inv) => ({ platform: p.name, kind: 'sales', inv })), ...p.fees.map((inv) => ({ platform: p.name, kind: 'fees', inv }))]);
    const tables = platTables(docs);
    return h('div', {}, readAgain(), tables.length ? tables.map((t) => h('div', { class: 'card flush scroll' },
      h('h4', { class: 'group-title' }, `${t.name} · ${t.kind === 'sales' ? 'חשבוניות מכירה' : 'חשבוניות עמלה'} (${t.docs})`),
      t.unread ? h('p', { class: 'muted small' }, `${t.unread} מסמכים עוד לא נקראו בפירוט הקצר.`) : null,
      t.rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'סוג'), h('th', {}, 'שורה'), h('th', { class: 'num' }, 'סכום כולל מע"מ'))),
        h('tbody', {}, t.rows.map((r) => h('tr', {}, h('td', { class: 'muted small' }, CATS[r.cat]), h('td', {}, r.label), h('td', { class: 'num' }, money(Math.round(r.amount * VAT_RATE * 100) / 100)))),
          h('tr', { class: 'strong' }, h('td', {}), h('td', {}, 'סה"כ'), h('td', { class: 'num' }, money(Math.round(t.total * VAT_RATE * 100) / 100))))) : h('p', { class: 'muted small' }, 'אין שורות בתקופה הזאת.'))) : h('p', { class: 'muted' }, 'אין מסמכים בתקופה הזאת.'));
  };
  // The commission the agreement leads to beside what was charged: expect = {pct, fixed, weekly, perOrder} from the
  // agreement's terms, all before VAT: pct of the sales including VAT, a monthly fee for each month with activity,
  // a weekly fee for the weeks the fee invoices cover, and a fee per order for the orders marked on the fee invoices.
  // A fee invoice's orders (with VAT) and their cash part: marked on it (base), read from it, or read from the
  // platform's monthly report for the same month (orderReport, from the platform's report email).
  const agreed = list.filter((p) => data.supplierTerms?.[p.key]?.expect).map((p) => {
    const e = data.supplierTerms[p.key].expect;
    const n = new Set([...p.sales, ...p.fees].map(monthOf).filter(Boolean)).size;
    const days = p.fees.reduce((t, i) => t + (i.periodStart && i.periodEnd ? (Date.parse(i.periodEnd) - Date.parse(i.periodStart)) / 86400000 + 1 : 0), 0);
    const weeks = Math.ceil(days / 7), orders = p.fees.reduce((t, i) => t + (i.orders ?? 0), 0);
    // The commission is on every order the platform wrote on its fee invoices (base.total, cash orders too); without
    // that, on the sales invoices.
    const based = p.fees.filter((i) => ob(i)?.total != null), orderTotal = based.length ? based.reduce((t, i) => t + ob(i).total, 0) : p.sold;
    const exp = (orderTotal * (e.pct ?? 0) / 100 + (e.fixed ?? 0) * n + (e.weekly ?? 0) * weeks + (e.perOrder ?? 0) * orders) * VAT_RATE;
    // Shown with VAT, like every amount here: the agreement's rates are before VAT.
    const pv = Math.round((e.pct ?? 0) * VAT_RATE * 10) / 10, mv = (x) => money(Math.round(x * VAT_RATE * 100) / 100);
    const how = `${pv}% × ${money(orderTotal)}${based.length ? ' הזמנות' : ' מכירות'}` + (e.fixed ? ` + ${mv(e.fixed)} × ${n} חודשים` : '')
      + (e.weekly ? ` + ${mv(e.weekly)} × ${weeks} שבועות` : '') + (e.perOrder ? ` + ${mv(e.perOrder)} × ${orders} הזמנות` : '') + `\n(כולל מע"מ; בהסכם ${e.pct ?? 0}% לפני מע"מ)`;
    const gap = p.fee - exp;
    // Why: the fee invoices' lines (lines = [{label, amount before VAT, kind}], kind pct / fixed / weekly / perOrder
    // for what the agreement counts, setup, or other), each kind beside what the agreement allows, the rest as is.
    const lines = p.fees.flatMap((i) => i.lines ?? []);
    const by = (k) => lines.filter((l) => l.kind === k).reduce((t, l) => t + l.amount, 0);
    const want = { pct: orderTotal * (e.pct ?? 0) / 100, fixed: (e.fixed ?? 0) * n, weekly: (e.weekly ?? 0) * weeks, perOrder: (e.perOrder ?? 0) * orders };
    const names = { pct: based.length ? `עמלה מול ${pv}% מכל ההזמנות (כולל מע"מ)` : `עמלה מעבר ל-${pv}% מהמכירות (כולל מע"מ)`, fixed: 'דמי חודש מול ההסכם', weekly: 'חיובים שבועיים מול ההסכם', perOrder: 'חיוב לפי הזמנה מול ההסכם' };
    const parts = [];
    if (lines.length) {
      for (const k of Object.keys(want)) if ((want[k] || by(k)) && Math.abs(by(k) - want[k]) * VAT_RATE >= 1) parts.push([names[k], by(k) - want[k], e.why?.[k]]);
      const other = new Map();
      for (const l of lines.filter((l) => !['pct', 'fixed', 'weekly', 'perOrder', 'setup'].includes(l.kind))) other.set(l.label, (other.get(l.label) ?? 0) + l.amount);
      parts.push(...[...other].sort((x, y) => y[1] - x[1]));
      if (!takeSetup && by('setup')) parts.push(['הקמה חד-פעמית', by('setup')]);
    }
    const rest = gap - parts.reduce((t, x) => t + x[1] * VAT_RATE, 0);
    if (Math.abs(rest) >= 1) parts.push([lines.length ? 'עיגול / לא מפורט' : 'לא מפורט (אין פירוט שורות בחשבוניות)', rest / VAT_RATE]);
    const why = 'למה הפער (כולל מע"מ):\n' + parts.map(([l, x, w]) => `${x > 0 ? '+' : ''}${money(x * VAT_RATE)}  ${l}` + (w ? `\n      ${w}` : '')).join('\n')
      + `\n────\nסה"כ ${gap > 0 ? '+' : ''}${money(gap)}`;
    return { p, e, exp, gap, how, why, parts };
  });
  const gapClass = (a) => (Math.abs(a.gap) < Math.max(20, a.exp * 0.05) ? 'ok' : a.gap > 0 ? 'warn' : 'muted');
  const compare = agreed.length ? h('div', { class: 'card flush scroll' }, h('table', { class: 'agreed' },
    h('thead', {}, h('tr', {}, ['פלטפורמה', 'מכירות', 'לפי ההסכם', 'בפועל', 'פער'].map((t, n) => h('th', { class: n ? 'num' : '' }, t)))),
    h('tbody', {}, agreed.map((a) => h('tr', {},
      h('td', {}, h('strong', {}, a.p.name), a.e.note ? h('div', { class: 'muted small' }, a.e.note) : null),
      h('td', { class: 'num' }, money(a.p.sold)),
      h('td', { class: 'num', 'data-tip': a.how }, money(a.exp), h('div', { class: 'muted small' }, pct(a.exp, baseOf(a.p).n))),
      h('td', { class: 'num' }, money(a.p.fee), h('div', { class: 'muted small' }, pct(a.p.fee, baseOf(a.p).n))),
      h('td', { class: 'num gap-cell', 'data-tip': a.why }, h('span', { class: 'badge ' + gapClass(a) }, (a.gap > 0 ? '+' : '') + money(a.gap)),
        h('div', { class: 'muted small' }, a.gap > 0 ? 'שילמת יותר' : 'שילמת פחות')))))),
    h('p', { class: 'muted small agreed-note' }, 'לפי ההסכם: האחוזים והסכומים שבהסכם, כולל מע"מ כמו כל הסכומים כאן (מעבר עם העכבר על הסכום מראה את החישוב, ועל הפער את הפירוט שלו). פער קטן מ-5% מסומן בירוק.')) : null;
  const GROUPS = [['pct', 'עמלה באחוזים', 'g1'], ['credit', 'קרדיט שיווקי', 'g10'],['perOrder', 'לפי הזמנה', 'g2'], ['fixed', 'דמי חודש', 'g3'], ['weekly', 'חיובים שבועיים', 'g4'],
    ['ads', 'פרסום', 'g5'], ['fine', 'קנסות ופיצויים', 'g6'], ['missed', 'הנחה שלא ניתנה', 'g7'], ['other', 'אחר', 'g8'], ['setup', 'הקמה', 'g9'], ['none', 'לא מפורט', 'g0']];
  const groupOf = (l) => (isCredit(l) ? 'credit' : l.kind !== 'other' ? l.kind : /פרסום/.test(l.label) ? 'ads' : /קנס|חסר|איחר|פיצוי/.test(l.label) ? 'fine' : /הנחת/.test(l.label) ? 'missed' : 'other');
  // A line's name without its count of orders ("Wolt+ 23 הזמנות"): the two invoices of a month (1st-15th, 16th-end)
  // then fall under one name, with the orders added up.
  // The same for weeks and days ("ממשק קופה (2 שבועות)").
  const COUNT_RE = /\(?\s*(\d[\d.,]*)\s*(הזמנות|הזמנה|שבועות|שבוע|ימים|יום|orders?|weeks?|days?)\s*\)?/i;
  const UNIT_OF = (u) => (/הזמנ|order/i.test(u) ? 'הזמנות' : /שבוע|week/i.test(u) ? 'שבועות' : 'ימים');
  const splitLabel = (label) => { const m = COUNT_RE.exec(label ?? ''); return m ? [String(label).replace(COUNT_RE, ' ').replace(/\s+/g, ' ').trim(), parseFloat(m[1].replace(/,/g, '')), UNIT_OF(m[2])] : [label, 0, '']; };
  const withCount = (base, n, unit) => base + (n ? ` (${n} ${unit})` : '');
  // A group with a single line under it needs no row of its own: that line's name goes beside the group's name in
  // brackets (nothing when it only repeats it), and its amount is not written twice.
  const hasCount = (t) => /\(\d[\d.,]*\s[^()]+\)$/.test(t);
  const foldOf = (texts, groupName) => {
    if (texts.length !== 1 || hasCount(texts[0])) return null; // a line with a count stays as a row of its own
    let t = texts[0].trim();
    if (t.startsWith(groupName)) t = t.slice(groupName.length).replace(/^[\s:\-–,]+/, ''); // "פרסום קמפיין" under "פרסום"
    return t.replace(/^\((.*)\)$/, '$1').trim() || null; // no brackets inside the brackets
  };
  // What the fees of all the platforms are made of: a column for each, the groups with grey rows beneath them
  // (the invoice lines by name; for the commission its rate and what it was taken of).
  const feeMix = () => {
    const cnt = new Map(), parts = new Map();
    const per = list.map((p, pi) => { const g = {}, lab = new Map();
      for (const f of p.fees) { let listed = 0;
        for (const l of f.lines ?? []) { const k = groupOf(l); if (k === 'setup' && takeSetup) continue; const x = l.amount * VAT_RATE;
          g[k] = (g[k] ?? 0) + x; listed += x; const key = k + '|' + splitLabel(l.label)[0]; lab.set(key, (lab.get(key) ?? 0) + x); const [, n, u] = splitLabel(l.label), c0 = cnt.get(key) ?? { n: 0, u: '' }; cnt.set(key, { n: c0.n + n, u: u || c0.u }); const pm = parts.get(key) ?? new Map(), pa = pm.get(l.label) ?? []; pa[pi] = (pa[pi] ?? 0) + x; pm.set(l.label, pa); parts.set(key, pm); }
        const rest = feeSum([f]) - listed; if (Math.abs(rest) >= 1) g.none = (g.none ?? 0) + rest; }
      return { g, lab }; });
    const ks = GROUPS.filter(([k]) => per.some((x) => x.g[k]));
    if (!ks.length) return null;
    const cell = (v) => h('td', { class: 'num' }, v ? money(v) : '—');
    const tot = (f) => per.reduce((t, x) => t + (f(x) ?? 0), 0);
    return h('div', { class: 'card flush scroll' }, h('table', { class: 'mini' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), list.map((p) => h('th', { class: 'num' }, p.name)), h('th', { class: 'num' }, 'סה"כ'))),
      h('tbody', {}, ks.flatMap(([k, l, c]) => {
        const labels = [...new Set(per.flatMap((x) => [...x.lab.keys()].filter((q) => q.startsWith(k + '|'))))];
        const text = (q) => withCount(q.slice(k.length + 1), cnt.get(q)?.n, cnt.get(q)?.u), fold = foldOf(labels.map(text), l);
        return [h('tr', {}, h('td', {}, h('i', { class: 'sw ' + c }), ' ', k !== 'pct' && fold ? l + ' (' + fold + ')' : l), per.map((x) => cell(x.g[k])), h('td', { class: 'num strong' }, money(tot((x) => x.g[k])))),
          k === 'pct' && revAll && commAll ? h('tr', { class: 'sub-row muted small' }, h('td', {}, 'אחוז העמלה, מסך ההזמנות' + (fold ? ' · בחשבונית: ' + fold : '')),
            bt.map((b) => h('td', { class: 'num' }, b.rev && b.comm ? pct(b.comm, b.rev) + ' מ-' + money(b.rev) : '')), h('td', { class: 'num' }, pct(commAll, revAll) + ' מ-' + money(revAll))) : null,
          ...(labels.length > 1 || (labels.length === 1 && hasCount(text(labels[0]))) ? labels : []).flatMap((q) => { const bare = labels.length === 1;
            return [h('tr', { class: 'sub-row muted small' }, h('td', {}, text(q)), per.map((x) => h('td', { class: 'num' }, !bare && x.lab.get(q) ? money(x.lab.get(q)) : '')), h('td', { class: 'num' }, bare ? '' : money(tot((x) => x.lab.get(q))))),
              ...(parts.get(q)?.size > 1 && hasCount(text(q)) ? [...parts.get(q)].map(([raw, pa]) => { const [, n, u] = splitLabel(raw); return h('tr', { class: 'sub-row deep muted small' }, h('td', {}, n ? n + ' ' + u : raw), list.map((_, pi) => h('td', { class: 'num' }, pa[pi] ? money(pa[pi]) : '')), h('td', { class: 'num' }, money(pa.reduce((t, v) => t + (v ?? 0), 0)))); }) : [])]; })];
      }))));
  };
  // A platform's own page: its numbers, how its orders were paid, what its fees are made of, the agreement beside
  // what it charged, what it owes the business, its terms and dates, what is missing, and its documents.
  function platformPage(p) {
    const a = agreed.find((x) => x.p.key === p.key);
    const t = data.supplierTerms?.[p.key], e = t?.expect;
    const lines = p.fees.flatMap((i) => i.lines ?? []);
    const pctPaid = lines.filter((l) => l.kind === 'pct').reduce((s, l) => s + l.amount, 0);
    const section = (title, ...body) => [h('h3', { class: 'group-title' }, title), ...body];

    // Orders by how they were paid: the order totals the platform wrote on its fee invoices (base = {total, cash},
    // with VAT), else estimated from the commission it took; the business's sales invoices are the card part.
    const based = p.fees.filter((i) => ob(i)?.total != null);
    let total = null, est = false;
    if (based.length) total = based.reduce((s, i) => s + ob(i).total, 0);
    else if (e?.pct && pctPaid) { total = pctPaid / (e.pct / 100); est = true; }
    const cash = based.reduce((s, i) => s + (ob(i).cash ?? 0), 0);
    const rate = total ? pctPaid * VAT_RATE / total : null; // the commission actually taken, with VAT, of every order
    const payParts = total == null ? [] : [
      ['אשראי (בחשבונית המכירה)', p.sold, 'c1', 'מה שהפלטפורמה גבתה בכרטיס והעבירה לך, לפי חשבוניות המכירה'],
      ['מזומן', cash, 'c2', 'כך כתבה הפלטפורמה (בחשבונית העמלה או בדוח החודשי); הכסף הזה אצלך ולא עובר דרכה'],
      [est ? 'לא ידוע (מוערך מהעמלה)' : 'לא בחשבונית המכירה', total - p.sold - cash, 'c3', est ? `הפלטפורמה לא כתבה על אילו הזמנות לקחה עמלה. לפי העמלה שלקחה (${e.pct}% לפני מע"מ), ההזמנות היו בערך ${money(total)}` : (t?.baseNote || 'הזמנות שהפלטפורמה לקחה עליהן עמלה, אבל הן לא בחשבוניות המכירה')],
    ].filter((x) => x[1] > 0.5);
    const payMax = Math.max(total ?? 0, 1);
    const payBar = payParts.length ? h('div', { class: 'card' },
      h('div', { class: 'inc-bars' },
        h('div', { class: 'legend' }, payParts.map(([l, , c]) => h('span', {}, h('i', { class: 'sw ' + c }), l))),
        h('div', { class: 'inc-track tall' }, payParts.map(([l, x, c, w]) => h('div', { class: 'seg ' + c, style: `width:${(x / payMax) * 100}%`,
          'data-tip': `${l}: ${money(x)} (${pct(x, total)} מההזמנות)` + (rate ? `\nעמלה עליהן בערך ${money(x * rate)}` : '') + `\n${w}` })))),
      h('table', { class: 'mini' }, h('tbody', {}, payParts.map(([l, x, c, w]) => h('tr', {},
        h('td', {}, h('i', { class: 'sw ' + c }), ' ', l, h('div', { class: 'muted small' }, w)), h('td', { class: 'num' }, money(x)), h('td', { class: 'num muted' }, pct(x, total)),
        h('td', { class: 'num muted small' }, rate ? 'עמלה ' + money(x * rate) : ''))),
        h('tr', { class: 'strong' }, h('td', {}, 'סה"כ הזמנות' + (est ? ' (הערכה)' : '')), h('td', { class: 'num' }, money(total)), h('td', {}), h('td', { class: 'num muted small' }, rate ? `עמלה ${pct(pctPaid * VAT_RATE, total)} מכל הזמנה` : ''))))) : null;

    // The bottom line: all the orders (card, cash, Cibus/10bis: whatever the platform took commission on), what the
    // platform charged as commission (the % lines) and for everything else, and the two rates of the orders.
    const credit = creditOf(p), rev = total ?? baseOf(p).n, comm = pctPaid * VAT_RATE, extra = p.fee - comm - credit;
    const bottom = h('div', { class: 'tiles' },
      rev ? tile('הכנסות דרך הפלטפורמה', money(rev), 'כל ההזמנות: אשראי, מזומן, סיבוס/תן ביס' + (est ? ' (הערכה)' : '')) : null,
      tile('סה"כ שילמת לפלטפורמה', money(p.fee), rev ? pct(p.fee, rev) + ' מההכנסות (כולל מע"מ)' : 'כולל מע"מ'),
      rev && comm ? tile('עמלת אחוזים (לפי ההסכם)', money(comm), pct(comm, rev) + ' מההכנסות, לפי שורת האחוזים בחשבונית') : null,
      rev && comm && credit ? tile('קרדיט שיווקי', money(credit), pct(credit, rev) + ' מההכנסות, לפי בחירתך') : null,
      rev && comm ? tile('שירותים נוספים', money(extra), pct(extra, rev) + ' מההכנסות: דמי חודש, חיוב לפי הזמנה, פרסום, קנסות ועוד') : null);
    const bottomNote = rev && !comm ? h('p', { class: 'muted small' }, 'אין פירוט שורות בחשבוניות העמלה, לכן אין הפרדה בין עמלה לשירותים.') : null;

    // What the fees are made of, month by month (from the fee invoices' lines; what they do not list stays apart).
    const pMonths = [...new Set(p.fees.map(monthOf).filter(Boolean))].sort();
    const mrows = pMonths.map((m) => {
      const g = {};
      for (const i of inMonth(p.fees, m)) {
        let listed = 0;
        for (const l of i.lines ?? []) {
          const k = groupOf(l), x = l.amount * VAT_RATE;
          if (k === 'setup' && takeSetup) continue;
          g[k] = (g[k] ?? 0) + x; listed += x;
        }
        const rest = feeSum([i]) - listed;
        if (Math.abs(rest) >= 1) g.none = (g.none ?? 0) + rest;
      }
      return [m, g, Object.values(g).reduce((s, x) => s + x, 0)];
    });
    const used = GROUPS.filter(([k]) => mrows.some(([, g]) => g[k]));
    // Under each group, grey rows with what it is made of: the invoice lines by name, and for the commission its
    // rate and what it was taken of.
    const infoOf = (k, name) => {
      const byLabel = new Map();
      for (const f of p.fees) for (const l of f.lines ?? []) if (groupOf(l) === k && !(k === 'setup' && takeSetup)) {
        const [base, n, u] = splitLabel(l.label), r = byLabel.get(base) ?? { n: 0, u: '' }; r[monthOf(f)] = (r[monthOf(f)] ?? 0) + l.amount * VAT_RATE; r.n += n; r.u = u || r.u; r.parts ??= new Map(); const pr = r.parts.get(l.label) ?? {}; pr[monthOf(f)] = (pr[monthOf(f)] ?? 0) + l.amount * VAT_RATE; r.parts.set(l.label, pr); byLabel.set(base, r);
      }
      const rows = [...byLabel].map(([label, r]) => [withCount(label, r.n, r.u), (m) => r[m], r.parts]);
      return { rows, fold: foldOf(rows.map((r) => r[0]), name) };
    };
    const mainLabel = (k, name) => { const f = k !== 'pct' && infoOf(k, name).fold; return f ? name + ' (' + f + ')' : name; };
    const subRows = (k, name) => {
      const { rows, fold } = infoOf(k, name);
      const top = rows.length > 1 ? rows : rows.length === 1 && hasCount(rows[0][0]) ? [[rows[0][0], null, rows[0][2]]] : [];
      // A line merged from several invoices (2 weeks + 3 weeks) is broken down into them, one grey row each.
      const all = top.flatMap(([label, of, parts]) => [[label, of, 0], ...(parts && parts.size > 1 && hasCount(label) ? [...parts].map(([raw, pm]) => { const [, n, u] = splitLabel(raw); return [n ? n + ' ' + u : raw, (m) => pm[m], 1]; }) : [])]);
      if (k === 'pct' && rev && comm) all.unshift([pct(comm, rev) + ' מ-' + money(rev) + ' (סך ההזמנות)' + (fold ? ' · בחשבונית: ' + fold : ''), null, 0]);
      return all.map(([label, of, deep]) => h('tr', { class: 'sub-row muted small' + (deep ? ' deep' : '') }, h('td', {}, label), mrows.map(([m]) => h('td', { class: 'num' }, of && of(m) ? money(of(m)) : '')),
        h('td', { class: 'num' }, of ? money(mrows.reduce((t, [mm]) => t + (of(mm) ?? 0), 0)) : '')));
    };
    const fmax = Math.max(...mrows.map((r) => r[2]), 1);
    const feeBars = mrows.length ? h('div', { class: 'card' }, h('div', { class: 'inc-bars' },
      h('div', { class: 'legend wrap' }, used.map(([k, l, c]) => h('span', {}, h('i', { class: 'sw ' + c }), l))),
      mrows.map(([m, g, s]) => h('div', { class: 'inc-row' }, h('div', { class: 'inc-name' }, monthName(m)),
        h('div', { class: 'inc-track' }, used.filter(([k]) => g[k] > 0).map(([k, l, c]) => h('div', { class: 'seg ' + c, style: `width:${(g[k] / fmax) * 100}%`, 'data-tip': `${monthName(m)} · ${l}: ${money(g[k])} (${pct(g[k], s)} מהעמלות)` }))),
        h('div', { class: 'inc-val' }, money(s))))),
      h('table', { class: 'mini' }, h('thead', {}, h('tr', {}, h('th', {}, ''), mrows.map(([m]) => h('th', { class: 'num' }, monthName(m))), h('th', { class: 'num' }, 'סה"כ'))),
        h('tbody', {}, used.flatMap(([k, l, c]) => [h('tr', {}, h('td', {}, h('i', { class: 'sw ' + c }), ' ', mainLabel(k, l)), mrows.map(([, g]) => h('td', { class: 'num' }, g[k] ? money(g[k]) : '—')),
          h('td', { class: 'num strong' }, money(mrows.reduce((s, [, g]) => s + (g[k] ?? 0), 0)))), ...subRows(k, l)])))) : null;

    // The agreement beside what was charged, the reasons in the open.
    const agreeCard = a ? h('div', { class: 'card' },
      h('p', { class: 'muted small' }, 'החישוב: ' + a.how.replace('\n', ' ')),
      h('table', { class: 'mini' }, h('tbody', {}, a.parts.map(([l, x, w]) => h('tr', {},
        h('td', { class: 'num' }, h('span', { class: 'badge ' + (x > 0 ? 'warn' : 'muted') }, (x > 0 ? '+' : '') + money(x * VAT_RATE))),
        h('td', {}, l, w ? h('div', { class: 'muted small' }, w) : null)))))) : null;

    // What the platform owes the business, period by period: the sales less the fees (bank payments are not seen here).
    const pers = new Map();
    const perOf = (i) => p.fees.find((f) => f.periodStart && f.periodEnd && (i.periodEnd || i.date) >= f.periodStart && (i.periodEnd || i.date) <= f.periodEnd);
    for (const f of p.fees) { const k = `${f.periodStart || ''}|${f.periodEnd || f.date}`; pers.set(k, { k, from: f.periodStart, to: f.periodEnd || f.date, sales: [], fees: [] }); }
    for (const f of p.fees) pers.get(`${f.periodStart || ''}|${f.periodEnd || f.date}`).fees.push(f);
    for (const s of p.sales) {
      const f = perOf(s), k = f ? `${f.periodStart || ''}|${f.periodEnd || f.date}` : `${s.periodStart || ''}|${s.periodEnd || s.date}`;
      if (!pers.has(k)) pers.set(k, { k, from: s.periodStart, to: s.periodEnd || s.date, sales: [], fees: [] });
      pers.get(k).sales.push(s);
    }
    const payTerm = t?.terms?.find(([k]) => k === 'תשלום')?.[1];
    const netting = rows.filter((i) => (i.key === p.key || String(i.supplier ?? '').toLowerCase().includes(String(p.name).toLowerCase())) && /netting|ריכוז תשלומים/i.test((i.fileName ?? '') + (i.description ?? '')));
    const payCard = h('div', { class: 'card flush scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['תקופה', 'מכירות באשראי', 'עמלות', 'מגיע לך'].map((x, n) => h('th', { class: n ? 'num' : '' }, x)))),
      h('tbody', {}, [...pers.values()].sort((x, y) => x.to.localeCompare(y.to)).map((r) => h('tr', {},
        h('td', {}, r.from ? `${fmtDate(r.from)} – ${fmtDate(r.to)}` : fmtDate(r.to)),
        h('td', { class: 'num' }, r.sales.length ? money(sum(r.sales)) : r.fees.length && r.fees.every((i) => ob(i) && ob(i).total - (ob(i).cash ?? 0) < 1) ? h('span', { class: 'muted small' }, 'הכל במזומן') : h('span', { class: 'badge warn' }, 'אין חשבונית מכירה')),
        h('td', { class: 'num' }, money(sum(r.fees))), h('td', { class: 'num strong' }, money(sum(r.sales) - sum(r.fees))))),
        // The money owed, with every charge (setup too): what the platform's own statements show as the balance.
        h('tr', { class: 'strong' }, h('td', {}, 'סה"כ לתקופה (לפני תשלומים שכבר התקבלו)'), h('td', { class: 'num' }, money(p.sold)), h('td', { class: 'num' }, money(sum(p.fees))),
          h('td', { class: 'num' }, h('span', { class: 'badge ' + (p.sold - sum(p.fees) < 0 ? 'warn' : 'ok') }, money(p.sold - sum(p.fees))), h('div', { class: 'muted small' }, p.sold - sum(p.fees) < 0 ? 'נטו לטובת הפלטפורמה' : 'נטו לטובתך'))))),
      h('p', { class: 'muted small agreed-note' }, (payTerm ? `לפי ההסכם: ${payTerm}. ` : '') + 'האתר לא רואה את חשבון הבנק, אז אין כאן בדיקה מה נכנס בפועל.'),
      netting.length ? h('p', { class: 'small agreed-note' }, 'דוחות קיזוז של הפלטפורמה: ', netting.map((i) => h('a', { class: 'link', href: '#', onclick: (ev) => { ev.preventDefault(); openFile(i); } }, (i.number ?? i.fileName) + ' '))) : null);

    // Dates from the agreement, nearest first; the ones within 45 days marked.
    const today = new Date().toISOString().slice(0, 10);
    const dates = (t?.dates ?? []).filter(([d]) => d >= today).sort((x, y) => x[0].localeCompare(y[0]));
    const dateCard = dates.length ? h('div', { class: 'card' }, h('table', { class: 'mini' }, h('tbody', {}, dates.map(([d, l]) => {
      const days = Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
      return h('tr', {}, h('td', {}, fmtDate(d)), h('td', {}, l), h('td', { class: 'num' }, h('span', { class: 'badge ' + (days <= 45 ? 'warn' : 'muted') }, `בעוד ${days} ימים`)));
    })))) : null;

    // What is missing to see this platform fully.
    const missing = [
      ...pMonths.filter((m) => !inMonth(p.sales, m).length && !inMonth(p.fees, m).every((i) => ob(i) && ob(i).total - (ob(i).cash ?? 0) < 1)).map((m) => `אין חשבונית מכירה ל${monthName(m)}, אבל יש עמלות.`),
      ...p.fees.filter((i) => !i.lines?.length).map((i) => `בחשבונית העמלה ${i.number ?? ''} (${fmtDate(i.date)}) אין פירוט שורות, אז הפער מול ההסכם לא מוסבר.`),
      ...(e?.perOrder ? p.fees.filter((i) => i.orders == null).map((i) => `בחשבונית העמלה ${i.number ?? ''} חסר מספר ההזמנות בחיוב לפי הזמנה.`) : []),
      ...(est ? ['הפלטפורמה לא כותבת כמה הזמנות היו במזומן; סכום ההזמנות הוא הערכה לפי העמלה. אפשר להשוות לקופה.'] : []),
      ...(t ? [] : ['אין הסכם שמור לפלטפורמה הזאת.']),
    ];

    // One answer on top (what it cost, and why), the detail in four tabs, each figure in one place.
    const tabs = [['costs', 'עלויות'], ['pay', 'הזמנות ותשלומים'], t ? ['terms', 'הסכם'] : null, ['docs', 'מסמכים']].filter(Boolean);
    const tab = tabs.some(([k]) => k === ui.ptab) ? ui.ptab : 'costs';
    const pays = payoutsOf(p);
    const body = {
      costs: [...(feeBars ? section('ממה מורכבות העמלות, לפי חודש', feeBars) : []), ...(agreeCard ? section('למה יש פער מול ההסכם', agreeCard) : [])],
      pay: [...(payBar ? section('הזמנות לפי צורת תשלום', payBar) : []),
        ...section('מה מגיע לך', payCard),
        ...(pays.length ? section('תשלומים שהפלטפורמה ציינה במסמכים', h('div', { class: 'card flush scroll' }, payoutTable(pays))) : [])],
      terms: [...(dateCard ? section('תאריכים חשובים', dateCard) : []), ...(t ? section('תנאי ההסכם', h('div', { class: 'card' }, termsCard(p.key, p.name))) : [])],
      docs: [...section('תוכן המסמכים (שורות מקוצרות)', linesTables([p])), ...section('המסמכים', docTableFor([p]))],
    }[tab];
    const gapLine = a ? h('p', {}, 'לפי ההסכם היה אמור לעלות ', h('strong', {}, money(a.exp)), ' ', h('span', { class: 'muted' }, '(' + pct(a.exp, baseOf(p).n) + ' ' + baseOf(p).of + ')'), ', בפועל ', h('strong', {}, money(p.fee)), ' · ',
      h('span', { class: 'badge ' + gapClass(a) }, (a.gap > 0 ? '+' : '') + money(a.gap) + (a.gap > 0 ? ' שילמת יותר' : ' שילמת פחות')),
      ' ', h('a', { class: 'link', href: '#', onclick: (ev) => { ev.preventDefault(); ui.ptab = 'costs'; render(); } }, 'למה?')) : null;
    return h('div', {},
      h('div', { class: 'card' }, h('h2', {}, p.name), setupSwitch(p.fees.some((i) => i.setupCost)), bottom, bottomNote, gapLine,
        missing.length ? h('details', { class: 'small', open: !!ui.open?.platMiss, ontoggle: (ev) => { (ui.open ??= {}).platMiss = ev.target.open; } }, h('summary', { class: 'muted' }, 'מה חסר כדי לראות את הפלטפורמה במלואה (' + missing.length + ')'), h('ul', { class: 'terms-notes' }, missing.map((x) => h('li', {}, x)))) : null),
      h('div', { class: 'subtabs' }, tabs.map(([k, l]) => h('button', { class: 'subtab' + (tab === k ? ' on' : ''), onclick: () => { ui.ptab = k; render(); } }, l))),
      ...body);
  }
  const setupSwitch = (show) => (show ? h('div', { class: 'quick' }, h('label', { class: 'switch' + (takeSetup ? ' on' : '') + ' setup-switch' }, h('input', { type: 'checkbox', checked: takeSetup, onchange: (e) => { ui.takeSetup = e.target.checked; render(); } }),
    h('span', { class: 'knob' }), 'קזז עלויות הקמה', h('b', {}, takeSetup ? 'כן' : 'לא'))) : null);
  // One page for each platform beside the summary: a row of buttons on top picks it.
  const current = list.find((p) => p.key === ui.platform);
  const nav = h('div', { class: 'subtabs' },
    h('button', { class: 'subtab' + (current ? '' : ' on'), onclick: () => { ui.platform = null; render(); } }, 'סיכום'),
    list.map((p) => h('button', { class: 'subtab' + (current === p ? ' on' : ''), onclick: () => { ui.platform = p.key; render(); scrollTo(0, 0); } }, platformLogo(p), p.name)));
  if (current) return h('div', {}, nav, platformPage(current));
  return h('div', {}, nav,
    h('div', { class: 'card' }, h('h2', {}, 'הכנסות מפלטפורמות'),
      h('p', { class: 'muted' }, 'חשבוניות המכירה שהפלטפורמות מפיקות בשם העסק, מול העמלות שהן גובות. לא חלק מדוח ההוצאות; המכירות האלה נרשמות גם בקופה. לחיצה על שם פלטפורמה פותחת את הדף שלה.'),
      setupSwitch(setup),
      bottomTiles(),
      h('div', { class: 'tiles' }, tile('מכירות דרך פלטפורמות', money(sold), 'כולל מע"מ'), tile('עמלות', money(fee), pct(fee, totalBase) + (allBased ? ' מההזמנות (כולל מזומן)' : ' מהמחזור')),
        payoutTile(allPayouts()), tile('נשאר אחרי עמלות (הערכה)', money(sold - fee)), tile('פלטפורמות', String(list.length))),
      allPayouts().length ? h('div', {}, h('h3', { class: 'group-title' }, 'תשלומים שהפלטפורמות ציינו במסמכים'), payoutTable(allPayouts())) : null,
      bars),
    feeMix() ? h('h3', { class: 'group-title' }, 'ממה מורכבות העמלות') : null, feeMix(),
    compare ? h('h3', { class: 'group-title' }, 'עמלה לפי ההסכם מול בפועל') : null, compare,
    list.some((p) => data.supplierTerms?.[p.key]) ? h('h3', { class: 'group-title' }, 'תנאי ההסכמים') : null,
    list.some((p) => data.supplierTerms?.[p.key]) ? h('div', { class: 'card' }, list.map((p) => termsCard(p.key, p.name))) : null,
    h('h3', { class: 'group-title' }, 'לפי חודש'), byMonth,
    h('h3', { class: 'group-title' }, 'המסמכים'), docTable,
    h('h3', { class: 'group-title' }, 'תוכן המסמכים בתקופה (שורות מקוצרות)'), linesTables(list),
    h('h3', { class: 'group-title' }, 'הנתונים שנקראו מהמסמכים בתקופה'), readTable());
}

// ------------------------------------------------------------------------------------------------
// Suppliers: what was bought from each supplier, product by product, from the invoices' line items.

const GOODS = ['ירקות ופירות', 'בשר ודגים', 'משקאות ואלכוהול', 'מזון וחומרי גלם', 'חד-פעמי ואריזות', 'ניקיון והדברה'];
// A unit as printed → [the unit it is counted in, the factor to it]: grams are counted as kg, ml as liters.
const UNITS = [
  [/^(ק"?ג|קג|ק\.ג\.?|קילו|קילוגרם|kg|kgs|kilo)$/i, 'ק"ג', 1], [/^(ג'?|גר'?|גרם|gr|g)$/i, 'ק"ג', 0.001],
  [/^(יח'?|יח\.|יחידה|יחידות|units?|pcs?|ea|each)$/i, "יח'", 1], [/^(ל'?|ליטר|ליטרים|lt?|ltr|liter|litre)$/i, 'ליטר', 1], [/^(מ"?ל|ml)$/i, 'ליטר', 0.001],
  [/^(קרטון|קרטונים|קר'?|ctn)$/i, 'קרטון', 1], [/^(ארגז|ארגזים)$/, 'ארגז', 1], [/^(חבילה|חבילות|חב'?|אריזה|אריזות|pack|pk)$/i, 'חבילה', 1],
  [/^(שק|שקים)$/, 'שק', 1], [/^(מגש|מגשים)$/, 'מגש', 1],
];
function unitOf(u) {
  const s = String(u ?? '').trim().replace(/[״”“]/g, '"').replace(/[׳’`]/g, "'").replace(/''/g, '"').replace(/\s+/g, '');
  // No unit, or a number where the unit should be: counted by the unit.
  if (!s || /^[\d.,]+$/.test(s)) return ["יח'", 1];
  for (const [re, name, f] of UNITS) if (re.test(s)) return [name, f];
  return [s, 1];
}
/** A product as read, for one supplier: its name in lower case without punctuation. The owner's name for it and
 *  "not a product" are kept by this key (data.productAlias, data.productHidden), apart from what was read. */
const productRaw = (supKey, desc) => supKey + '|' + norm(desc);
// A negative number keeps its minus on the left in the right-to-left page (the mark before it).
const fmtQty = (n) => (n == null ? '—' : (n < 0 ? '‎' : '') + n.toLocaleString('he-IL', { maximumFractionDigits: Math.abs(n) < 10 ? 2 : 1 }));
const perUnit = (unit) => (unit === "יח'" ? 'ליחידה' : 'ל' + unit);
const monthLabel = (m) => `${MONTH_SHORT[+m.slice(5) - 1]} ${m.slice(2, 4)}`;
/**
 * One box for a date range: the first click picks the start, the second the end (either order). The days between
 * are marked, following the pointer before the second click, with how many days the range holds.
 */
function rangePicker(from, to, onPick) {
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
const MONTHS_FULL = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
// The date box closes on a click outside it.
document.addEventListener('click', (e) => { if (ui.rp?.open && !e.target.closest?.('.rp, .range-ctl')) { ui.rp.open = false; ui.rp.a = null; render(); } });
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) { if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v); }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
};

/** The product lines of these invoices: quantity in the product's unit and amounts before VAT, negative for a credit
 *  note or a returned item; each with its product's name (the owner's, else the description read most often). */
function productLines(invs) {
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

/** The counted suppliers with their invoices; the ones with products read; the names of products at every supplier. */
function supplierList(all) {
  const sups = new Map();
  for (const i of all) if ((i.counted && i.status === 'ok') || (i.docType === 'delivery_note' && !i.excluded && !i.error)) (sups.get(i.key) ?? sups.set(i.key, { key: i.key, name: i.supplierName, category: i.category, invs: [] }).get(i.key)).invs.push(i);
  const list = [...sups.values()].map((s) => ({ ...s, spent: s.invs.reduce((t, i) => t + (signed(i) ?? 0), 0), lined: s.invs.some((i) => i.items?.length) }));
  const lined = list.filter((s) => s.lined);
  // The product names in use at every supplier: offered when naming a product, so one product gets one name everywhere.
  const { lines: everyLine } = productLines(lined.flatMap((s) => s.invs));
  return { list, lined, ctx: { known: [...new Set(everyLine.map((l) => l.name))], supName: new Map(list.map((s) => [s.key, s.name])) } };
}

/** The supplier's own web domain, taken from the senders of its documents (never a shared sender): its favicon is its logo. */
function supDomain(s) {
  const c = new Map();
  for (const i of s.invs) { const d = domainOf(i); if (d && !SHARED_DOMAINS.includes(d)) c.set(d, (c.get(d) ?? 0) + 1); }
  return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
function supLogo(s, big) {
  // A logo set by hand (a picture's web address kept in the data, so it syncs) comes before the sender domain's favicon.
  const set = data.supplierLogos?.[s.key];
  if (set) return h('img', { class: 'sup-logo' + (big ? ' big' : ''), alt: '', loading: 'lazy', src: set, onerror: (e) => e.target.remove() });
  const d = supDomain(s);
  if (!d) return null;
  // Google's favicon service answers an unknown site with a 16px globe: that is not a logo, so it is dropped.
  return h('img', { class: 'sup-logo' + (big ? ' big' : ''), alt: '', loading: 'lazy', src: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(d)}&sz=64`,
    onload: (e) => { if (e.target.naturalWidth <= 16) e.target.remove(); }, onerror: (e) => e.target.remove() });
}

// A delivery platform's logo: the hand-set one, else its known site (by name), else the sender domain of its fee invoices.
const PLATFORM_SITES = [[/wolt|וולט/i, 'wolt.com'], [/haat|האט/i, 'haat.delivery'], [/mishloha|משלוחה/i, 'mishloha.co.il'], [/10\s*bis|תן\s*ביס/i, '10bis.co.il']];
function platformLogo(p, big) {
  if (data.supplierLogos?.[p.key]) return supLogo(p, big);
  const site = PLATFORM_SITES.find(([re]) => re.test(p.name || ''))?.[1];
  if (!site) return supLogo({ key: p.key, invs: p.fees || [] }, big);
  return h('img', { class: 'sup-logo' + (big ? ' big' : ''), alt: '', loading: 'lazy', src: `https://www.google.com/s2/favicons?domain=${site}&sz=64`,
    onload: (e) => { if (e.target.naturalWidth <= 16) e.target.remove(); }, onerror: (e) => e.target.remove() });
}

function hiddenSups() { try { return new Set(JSON.parse(localStorage.getItem('kanibar-hidden-suppliers') || '[]')); } catch { return new Set(); } }

/** Props that let an element be dragged onto another of the same kind (`sel`) to reorder: the mouse by drag and drop,
 *  a finger by holding for a moment and sliding. `move(fromId, toId)` does the reordering. */
function dragSort(sel, id, move) {
  return {
    draggable: 'true',
    'data-drag': id,
    ondragstart: (e) => { e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; },
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('dnd-over'); },
    ondragleave: (e) => e.currentTarget.classList.remove('dnd-over'),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('dnd-over'); move(e.dataTransfer.getData('text/plain'), id); },
    ontouchstart: (e) => {
      const el = e.currentTarget; let on = false, over = null;
      const t = setTimeout(() => { on = true; el.classList.add('dnd-lift'); navigator.vibrate?.(15); }, 350);
      const clear = () => document.querySelectorAll(sel + '.dnd-over').forEach((n) => n.classList.remove('dnd-over'));
      const mv = (ev) => {
        if (!on) { end(); return; }
        ev.preventDefault();
        const c = ev.touches[0], x = document.elementFromPoint(c.clientX, c.clientY)?.closest(sel);
        clear(); over = x && x !== el ? x : null; over?.classList.add('dnd-over');
      };
      const end = () => { clearTimeout(t); el.removeEventListener('touchmove', mv); el.removeEventListener('touchend', fin); el.removeEventListener('touchcancel', end); el.classList.remove('dnd-lift'); clear(); };
      const fin = (ev) => { const o = over, was = on; end(); if (was) { ev.preventDefault(); move(id, o?.dataset.drag); } };
      el.addEventListener('touchmove', mv, { passive: false }); el.addEventListener('touchend', fin); el.addEventListener('touchcancel', end);
    },
  };
}

function suppliers(all) {
  const { list, ctx } = supplierList(all);
  // The suppliers of goods (and any whose products were read) get a button; the rest are in a list beside them.
  const hid = hiddenSups();
  const main = list.filter((s) => (s.lined || GOODS.includes(s.category)) && !hid.has(s.key)).sort((a, b) => b.spent - a.spent);
  // The order picked by dragging comes first; suppliers it does not know yet stay after them, by spending.
  const ord = data.supplierOrder ?? [], at = (s) => { const i = ord.indexOf(s.key); return i < 0 ? Infinity : i; };
  main.sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
  const moveSup = (from, to) => {
    if (!from || !to || from === to) return;
    const keys = main.map((s) => s.key).filter((k) => k !== from);
    keys.splice(keys.indexOf(to), 0, from);
    data.supplierOrder = keys; save(); render();
  };
  const dragProps = (s) => dragSort('.subtab.sup', s.key, moveSup);
  const rest = list.filter((s) => !main.includes(s)).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const cur = list.find((s) => s.key === ui.supplier) ?? main[0] ?? null;
  const pick = (key) => { ui.supplier = key; ui.supProduct = null; ui.supMeasure = null; ui.supPick = null; ui.supSel = null; render(); scrollTo(0, 0); };
  const hide = (key, on) => { const x = hiddenSups(); if (on) x.add(key); else x.delete(key); try { localStorage.setItem('kanibar-hidden-suppliers', JSON.stringify([...x])); } catch { /* private mode */ } render(); };
  const setLogo = (s) => {
    const v = prompt(`כתובת (URL) של תמונת הלוגו של ${s.name}. ריק מוחק:`, data.supplierLogos?.[s.key] ?? '');
    if (v == null) return;
    data.supplierLogos ??= {}; if (v.trim()) data.supplierLogos[s.key] = v.trim(); else delete data.supplierLogos[s.key];
    save(); render();
  };
  const nav = h('div', { class: 'subtabs' },
    main.map((s) => h('span', { class: 'subtab sup' + (cur === s ? ' on' : ''), ...dragProps(s) },
      h('button', { class: 'subtab-name', onclick: () => pick(s.key) }, supLogo(s), s.name),
      ui.supEdit ? h('button', { class: 'subtab-x', title: 'כתובת תמונת לוגו (ריק = מחיקה)', onclick: () => setLogo(s) }, '🖼') : null,
      ui.supEdit ? h('button', { class: 'subtab-x', title: 'הסתר מהכפתורים', onclick: () => { if (confirm(`להסתיר את ${s.name} מהכפתורים?

הספק והחשבוניות שלו לא נמחקים; הוא עובר ל"ספק אחר..." ואפשר להחזיר.`)) hide(s.key, true); } }, '×') : null)),
    rest.includes(cur) ? supLogo(cur) : null,
    rest.length ? h('select', { class: 'subtab-more' + (rest.includes(cur) ? ' on' : ''), onchange: (e) => e.target.value && pick(e.target.value) },
      h('option', { value: '' }, 'ספק אחר...'), rest.map((s) => h('option', { value: s.key, selected: cur === s }, s.name))) : null,
    ui.supEdit && rest.includes(cur) ? h('button', { class: 'link', onclick: () => setLogo(cur) }, `🖼 לוגו ל-${cur.name}`) : null,
    cur && hid.has(cur.key) ? h('button', { class: 'link', onclick: () => hide(cur.key, false) }, `החזר את ${cur.name} לכפתורים`) : null,
    h('button', { class: 'link', onclick: () => { ui.supEdit = !ui.supEdit; render(); } }, ui.supEdit ? 'סיום' : '✎ עריכה'));
  if (!cur) return h('div', {}, nav, h('div', { class: 'card center muted' }, 'אין עדיין ספקים.'));
  return h('div', {}, nav, supplierPage(cur, ctx));
}

/** Every supplier together: a product bought from two suppliers under the same name (and unit) is one product here,
 *  with its price at each of them side by side. */
function productsTab(all) {
  const { lined, ctx } = supplierList(all);
  if (!lined.length) return h('div', { class: 'card center muted' }, 'עוד לא נקרא פירוט מוצרים מאף ספק. אפשר לקרוא אותו בלשונית "ספקים".');
  const together = { key: '*', all: true, name: 'כל המוצרים', category: `מ-${lined.length} ספקים: ${lined.map((s) => s.name).join(', ')}`,
    invs: lined.flatMap((s) => s.invs).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')) };
  return supplierPage(together, ctx);
}

// ------------------------------------------------------------------------------------------------
// Meat: what the sales report (דוח פריטים from the POS) says was sold, in kilos, against what the invoices say was bought.

/** What a bought product is, for the meat tab. The owner's choice (data.meatProducts, by product id) or a guess by its name. */
const MEAT_BUY = { burger: 'בקר להמבורגרים', beef: 'בקר אחר', lamb: 'טלה', chicken: 'חזה עוף', none: 'לא נספר' };
function meatGuess(name) {
  const n = String(name ?? '');
  if (/כנפ|פרגי|שוק|כבד|לבבות|טבעוני|צמחי/.test(n)) return 'none';
  if (/טלה|כבש/.test(n)) return 'lamb';
  if (/חזה|שניצל/.test(n) && !/בקר|הודו/.test(n)) return 'chicken';
  // Whole words only: "פלפל שחור טחון" is not minced beef, and "מזון בקרטון" is not beef.
  const word = (re) => new RegExp(`(^|[^\\u05d0-\\u05ea])(${re})($|[^\\u05d0-\\u05ea])`).test(n);
  if ((word('בשר טחון|בקר טחון|טחון בקר|המבורגר|בורגר|קציצות?') || (word('טחון') && word('בשר|בקר'))) && !/עוף|הודו|פלפל/.test(n)) return 'burger';
  if (word("בקר|אנטריקוט|אסאדו|צלע|פיקניה|שייטל|סינטה|צ'?וריסוס|קבב")) return 'beef';
  return null;
}
/** The bakery whose buns are compared with the dishes sold (אלפראן, as the suppliers' names read it). */
const BAKERY = /אל?פראן|אולפראן/;
/** The meat bought from..to: every product line by its product, with its kind and kilos (a product sold by the unit
 *  counts only once the owner says how many kilos one unit is). */
function meatBought(all, from, to) {
  const { lined } = supplierList(all);
  const { allLines } = purchaseLines({ key: '*', all: true, invs: lined.flatMap((s) => s.invs) });
  const prods = new Map();
  for (const l of allLines) {
    if (!l.date || l.date < from || l.date > to || l.qty == null) continue;
    (prods.get(l.id) ?? prods.set(l.id, { id: l.id, name: l.name, unit: l.unit, lines: [] }).get(l.id)).lines.push(l);
  }
  return [...prods.values()].map((p) => {
    // The bakery's products are buns, not meat: counted in the buns table, never guessed as meat.
    const bakery = p.lines.some((l) => BAKERY.test(l.inv.supplierName ?? ''));
    const set = data.meatProducts?.[p.id], guess = bakery ? null : meatGuess(p.name);
    const kind = set?.kind ?? guess ?? null;
    const perKg = p.unit === 'ק"ג' ? 1 : set?.kgPer ?? null;
    const qty = p.lines.reduce((t, l) => t + l.qty, 0), total = p.lines.reduce((t, l) => t + (l.total ?? 0), 0);
    return { ...p, bakery, kind, set: !!set, guess, qty, total, kg: perKg == null ? null : qty * perKg, sups: [...new Set(p.lines.map((l) => l.inv.supplierName))] };
  }).sort((a, b) => b.total - a.total);
}

async function addSalesReport(file) {
  try {
    const rep = readReport(await xlsxRows(await unzip(file)));
    if (!rep.from || !rep.to) throw new Error('לא נמצא טווח התאריכים בראש הדוח ("טווח תאריכים לדוח")');
    const id = `${rep.from}_${rep.to}_${rep.branch ?? ''}`;
    const again = !!data.salesReports?.[id];
    (data.salesReports ??= {})[id] = { ...rep, id, file: file.name, added: Date.now(), v: MEAT_V };
    ui.meatReport = id; save();
    note(`${again ? 'הדוח עודכן' : 'הדוח נוסף'}: ${fmtDate(rep.from)} – ${fmtDate(rep.to)}, ${rep.items.length} פריטים.`, 'ok');
  } catch (e) { note('לא הצלחתי לקרוא את הדוח: ' + e.message); }
}

/** Buns bought from the bakery against the dishes sold that need one, by kind. Each product counts as the kind the owner
 *  chose (data.bunProducts) or its name says; a pack counts its buns (from its name, or the owner's number). */
function bunsCard(prods, bs, rep) {
  const items = prods.map((p) => {
    const set = data.bunProducts?.[p.id], kind = set?.kind ?? bunGuess(p.name);
    const per = set?.per ?? bunsPerPack(p.name) ?? (p.unit === "יח'" ? 1 : null);
    return { ...p, bunKind: kind, bunSet: !!set, per, buns: per == null ? null : p.qty * per };
  });
  const setBun = (p, kind, per) => { const cur = data.bunProducts?.[p.id]; (data.bunProducts ??= {})[p.id] = { kind, ...((per !== undefined ? per : cur?.per) != null ? { per: per !== undefined ? per : cur.per } : {}) }; save(); render(); };
  const boughtOf = (k) => items.filter((p) => p.bunKind === k && p.buns != null);
  const row = (k) => {
    const ps = boughtOf(k), n = ps.reduce((a, p) => a + p.buns, 0), sold = bs.totals[k], gap = n - sold;
    return h('tr', {}, h('td', {}, h('strong', {}, BUNS[k])), h('td', { class: 'num' }, fmtQty(sold)), h('td', { class: 'num' }, ps.length ? fmtQty(+n.toFixed(1)) : '—'),
      h('td', { class: 'num strong ' + (ps.length && gap < 0 ? 'warn-text' : '') }, ps.length ? (gap > 0 ? '+' : '') + fmtQty(+gap.toFixed(1)) : '—'),
      h('td', { class: 'num' }, ps.length && n > 0 ? Math.round((gap / n) * 100) + '%' : '—'));
  };
  const what = { mini: 'כל מה שנמכר בקציצות 90 גרם: מיני בורגר, בורגרון, ארוחת ילדים', large: 'קציצות 220 ו-330 גרם (טלה בכלל, בקומבו אחת לקציצה), המבורגר שניצל והמבורגר Veggie', ciabatta: 'כל הכריכים (חזה עוף, שניצל)' };
  return h('div', { class: 'card flush scroll' },
    h('div', { class: 'card-head' }, h('strong', {}, `לחמניות: נמכר מול נקנה (אלפראן), ${fmtDate(rep.from)} – ${fmtDate(rep.to)}`)),
    h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'נמכרו מנות עם לחמנייה'), h('th', {}, 'נקנו'), h('th', {}, 'הפרש'), h('th', {}, 'מהקנייה'))),
      h('tbody', {}, ['mini', 'large', 'ciabatta'].map((k) => row(k)))),
    h('p', { class: 'muted small pad' }, ['mini', 'large', 'ciabatta'].map((k) => `${BUNS[k]}: ${what[k]}. `).join(''), 'הפרש = נקנה פחות נמכר.'),
    bs.apart.length ? h('p', { class: 'small pad warn-text' }, 'מנות שהכללים לא יודעים איזו לחמנייה הן צריכות, ולא נספרו: ', bs.apart.map((l) => `${l.name} (${fmtQty(l.qty)})`).join(', ')) : null,
    items.length ? h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, 'מוצר'), h('th', {}, 'נספר בתור'), h('th', {}, 'כמות'), h('th', {}, 'לחמניות ביחידה'), h('th', {}, 'לחמניות'))),
      h('tbody', {}, items.map((p) => h('tr', {},
        h('td', {}, p.name, h('div', { class: 'muted small' }, p.sups.join(', '))),
        h('td', {}, h('select', { onchange: (e) => setBun(p, e.target.value) }, h('option', { value: '' }, 'לא ידוע'), Object.entries(BUNS).map(([k, v]) => h('option', { value: k, selected: p.bunKind === k }, v))),
          !p.bunSet && p.bunKind ? h('div', { class: 'muted small' }, 'ניחוש לפי השם') : null),
        h('td', { class: 'num' }, fmtQty(+p.qty.toFixed(2)) + ' ' + p.unit),
        h('td', { class: 'num' }, h('input', { type: 'number', min: 1, step: 1, class: 'num-in', title: 'כמה לחמניות ביחידה אחת (חבילה)', placeholder: p.per == null ? 'לחמניות ליח\'' : String(p.per), value: data.bunProducts?.[p.id]?.per ?? '',
          onchange: (e) => setBun(p, p.bunKind, +e.target.value > 0 ? +e.target.value : null) })),
        h('td', { class: 'num' }, p.buns != null ? fmtQty(+p.buns.toFixed(1)) : '—'))))) : h('p', { class: 'muted pad' }, 'לא נמצאו בתאריכים האלה מוצרים של אלפראן בחשבוניות ובתעודות משלוח שנקרא בהן פירוט מוצרים.'));
}

function meatTab(all) {
  const reps = Object.values(data.salesReports ?? {}).sort((a, b) => b.to.localeCompare(a.to) || b.added - a.added);
  const upload = h('label', { class: 'upload-btn' }, '⬆ העלאת דוח פריטים (Excel)',
    h('input', { type: 'file', accept: '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', hidden: true, onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) addSalesReport(f); } }));
  const intro = h('p', { class: 'muted small' }, 'דוח הפריטים מהקופה (Excel) מתורגם לקילוגרמים של בקר, טלה וחזה עוף לפי המשקל של כל מנה, ומושווה למה שנקנה באותם תאריכים לפי החשבוניות ותעודות המשלוח. צריכה תיאורטית, בלי פחת.');
  if (!reps.length) return h('div', { class: 'card' }, h('h3', {}, 'בשר ועוף: נמכר מול נקנה'), intro, upload);
  const rep = reps.find((r) => r.id === ui.meatReport) ?? reps[0];
  const own = data.dishRules ?? {};
  const sold = meatSold(rep, own);
  const boughtAll = meatBought(all, rep.from, rep.to);
  const bought = boughtAll.filter((p) => !p.bakery);
  const t = sold.totals;

  // The reports kept, newest first; one is shown.
  const pickRow = h('div', { class: 'subtabs' },
    reps.map((r) => h('span', { class: 'subtab' + (r === rep ? ' on' : '') },
      h('button', { class: 'subtab-name', onclick: () => { ui.meatReport = r.id; render(); } }, `${fmtDate(r.from)} – ${fmtDate(r.to)}`, r.branch ? ` · ${r.branch}` : ''),
      r === rep ? h('button', { class: 'subtab-x', title: 'מחיקת הדוח', onclick: () => { if (confirm(`למחוק את דוח הפריטים ${fmtDate(r.from)} – ${fmtDate(r.to)}?`)) { delete data.salesReports[r.id]; ui.meatReport = null; save(); render(); } } }, '×') : null)),
    upload);

  // Sold against bought, by kind.
  const kgOf = (k) => bought.filter((p) => p.kind === k && p.kg != null);
  const sumKg = (ps) => ps.reduce((s, p) => s + p.kg, 0), sumNis = (ps) => ps.reduce((s, p) => s + p.total, 0);
  const row = (label, soldKg, ps, hint) => {
    const kg = sumKg(ps), nis = sumNis(ps), gap = kg - soldKg, perKg = kg > 0 ? nis / kg : null;
    return h('tr', {},
      h('td', {}, h('strong', {}, label), hint ? h('div', { class: 'muted small' }, hint) : null),
      h('td', { class: 'num' }, fmtQty(+soldKg.toFixed(1))),
      h('td', { class: 'num' }, ps.length ? fmtQty(+kg.toFixed(1)) : '—'),
      h('td', { class: 'num strong ' + (!ps.length ? '' : gap < 0 ? 'warn-text' : '') }, ps.length ? (gap > 0 ? '+' : '') + fmtQty(+gap.toFixed(1)) : '—'),
      h('td', { class: 'num' }, ps.length && kg > 0 ? Math.round((gap / kg) * 100) + '%' : '—'),
      h('td', { class: 'num' }, perKg != null ? money(Math.round(gap * perKg)) : '—'));
  };
  const beefAll = [...kgOf('burger'), ...kgOf('beef')];
  const noW = sold.noWeight.filter((l) => l.kind === 'beef').length;
  const compare = h('div', { class: 'card flush scroll' },
    h('div', { class: 'card-head' }, h('strong', {}, `נמכר מול נקנה, ${fmtDate(rep.from)} – ${fmtDate(rep.to)}`)),
    h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'נמכר (ק"ג)'), h('th', {}, 'נקנה (ק"ג)'), h('th', {}, 'הפרש (ק"ג)'), h('th', {}, 'מהקנייה'), h('th', {}, 'שווי ההפרש'))),
      h('tbody', {},
        row('בקר להמבורגרים', t.burgerKg, kgOf('burger'), 'קציצות, בלי טלה'),
        row('בקר אחר', t.beefKg - t.burgerKg, kgOf('beef'), noW ? `${noW} מנות בקר בלי משקל לא נספרו` : null),
        row('סך הכל בקר', t.beefKg, beefAll),
        t.lambKg || kgOf('lamb').length ? row('טלה', t.lambKg, kgOf('lamb')) : null,
        row('חזה עוף', t.chickenKg, kgOf('chicken')))),
    h('p', { class: 'muted small pad' }, 'הפרש = נקנה פחות נמכר. חיובי: נקנה יותר ממה שנמכר (פחת, מלאי שנשאר, מנות גדולות מהמשקל שנקבע). שלילי: נמכר יותר ממה שנקנה (חשבונית חסרה, מלאי מלפני התקופה, או מוצר שלא סווג למטה). שווי ההפרש לפי המחיר הממוצע לק"ג שנקנה, כולל מע"מ.'));

  const tile = (label, value, hint) => h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), hint ? h('div', { class: 'muted small' }, hint) : null);
  const tiles = h('div', { class: 'tiles' },
    tile('קציצות 90 גרם', fmtQty(t.p90)), tile('קציצות 220 גרם', fmtQty(t.p220), t.lambKg ? 'כולל טלה' : null), tile('קציצות 330 גרם', fmtQty(t.p330)),
    t.pOther ? tile('קציצות במשקל אחר', fmtQty(t.pOther)) : null,
    tile('בשר המבורגרים', fmtQty(+t.burgerKg.toFixed(1)) + ' ק"ג', t.lambKg ? `טלה בנפרד: ${fmtQty(+t.lambKg.toFixed(2))} ק"ג` : null),
    tile('סך בקר', fmtQty(+t.beefKg.toFixed(1)) + ' ק"ג'), tile('סך חזה עוף', fmtQty(+t.chickenKg.toFixed(1)) + ' ק"ג'));

  // Dishes the rules do not know, and meat dishes with no weight: each is told what it holds, and kept for next time.
  const define = (l) => {
    const st = (ui.meatDef ??= {})[l.name] ??= { kind: l.kind ?? '', g: '' };
    return h('tr', {},
      h('td', {}, l.name, h('div', { class: 'muted small' }, l.cats.join(' · '))), h('td', { class: 'num' }, fmtQty(l.qty)),
      h('td', {}, h('select', { onchange: (e) => { st.kind = e.target.value; render(); } }, h('option', { value: '' }, 'מה יש במנה?'),
        Object.entries(KINDS).map(([k, v]) => h('option', { value: k, selected: st.kind === k }, v)))),
      h('td', {}, st.kind && st.kind !== 'none' ? h('input', { type: 'number', min: 1, step: 1, class: 'num-in', placeholder: 'גרם למנה', value: st.g, oninput: (e) => { st.g = e.target.value; } }) : null),
      h('td', {}, h('button', { class: 'mini', disabled: !st.kind, onclick: () => {
        if (st.kind !== 'none' && !(+st.g > 0)) { note('צריך לכתוב כמה גרם בשר יש במנה אחת.'); return; }
        (data.dishRules ??= {})[dishKey(l.name)] = st.kind === 'none' ? { kind: 'none' } : { kind: st.kind, g: +st.g };
        delete ui.meatDef[l.name]; save(); render(); } }, 'שמור')));
  };
  const todo = [...sold.unknown, ...sold.noWeight];
  const missing = todo.length ? h('div', { class: 'card flush scroll warn-card' },
    h('div', { class: 'card-head' }, h('strong', {}, `${todo.length} מנות שלא נכנסו לחישוב`)),
    h('p', { class: 'muted small pad' }, sold.unknown.length ? 'מנות שלא מוגדרות בכללים: צריך לדעת אם יש בהן בקר, טלה או חזה עוף, וכמה גרם במנה. ' : '',
      sold.noWeight.length ? 'מנות בקר בלי משקל ידוע: צריך את משקל הבשר במנה אחת. ' : '', 'מה שתגדיר כאן נשמר וישמש גם בדוחות הבאים.'),
    h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, h('th', {}, 'מנה'), h('th', {}, 'נמכרו'), h('th', {}, 'סוג'), h('th', {}, 'גרם למנה'), h('th', {}, ''))),
      h('tbody', {}, todo.map(define)))) : null;

  // How each dish was counted.
  const ruleText = (l) => l.burger ? `${l.n} × ${l.g} גרם` : l.perDish ? `${fmtQty(l.perDish)} גרם` : '—';
  const counted = sold.lines.filter((l) => !l.unknown && l.kind && l.kind !== 'none' && l.perDish != null);
  const byKind = ['beef', 'lamb', 'chicken'].map((k) => [k, counted.filter((l) => l.kind === k)]).filter(([, ls]) => ls.length);
  const unset = (l) => h('button', { class: 'link small', title: 'חזרה לכלל הקבוע', onclick: () => { delete data.dishRules[dishKey(l.name)]; save(); render(); } }, 'בטל');
  const detail = h('details', { class: 'card flush', open: !!ui.open?.meatDetail, ontoggle: (e) => { (ui.open ??= {}).meatDetail = e.target.open; } },
    h('summary', { class: 'card-head' }, h('strong', {}, 'פירוט החישוב לפי מנה')),
    h('div', { class: 'scroll' }, h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, 'מנה'), h('th', {}, 'קטגוריה'), h('th', {}, 'נמכרו'), h('th', {}, 'בשר למנה'), h('th', {}, 'ק"ג'))),
      h('tbody', {}, byKind.flatMap(([k, ls]) => [
        h('tr', { class: 'group' }, h('td', { colspan: 4 }, h('strong', {}, KINDS[k])), h('td', { class: 'num strong' }, fmtQty(+ls.reduce((s, l) => s + l.kg, 0).toFixed(2)))),
        ...ls.map((l) => h('tr', {}, h('td', {}, l.name, l.source === 'owner' ? h('span', { class: 'muted small' }, ' · הוגדר על ידך ', unset(l)) : null),
          h('td', { class: 'muted small' }, l.cats.join(' · ')), h('td', { class: 'num' }, fmtQty(l.qty)), h('td', { class: 'num' }, ruleText(l)), h('td', { class: 'num' }, fmtQty(+l.kg.toFixed(2)))))]),
        sold.lines.filter((l) => l.skip).map((l) => h('tr', { class: 'muted' }, h('td', {}, l.name), h('td', { class: 'small' }, l.cats.join(' · ')), h('td', { class: 'num' }, fmtQty(l.qty)), h('td', { colspan: 2 }, l.skip))),
        sold.lines.filter((l) => l.source === 'owner' && l.kind === 'none').map((l) => h('tr', { class: 'muted' }, h('td', {}, l.name, ' ', unset(l)), h('td', {}, ''), h('td', { class: 'num' }, fmtQty(l.qty)), h('td', { colspan: 2 }, 'ללא בשר (הוגדר על ידך)')))))),
    sold.comboCheck ? h('p', { class: 'small pad ' + (sold.comboCheck.parts === sold.comboCheck.inCombos ? 'muted' : 'warn-text') },
      `בדיקה: ${sold.comboCheck.parts} המבורגרים רשומים כפריטים בתוך קומבו, ובקומבו של המסעדה יש ${sold.comboCheck.inCombos} קציצות.`,
      sold.comboCheck.parts === sold.comboCheck.inCombos ? ' מתאים: הם לא נספרו פעמיים.' : ' לא מתאים: כדאי לבדוק את הקומבואים בדוח.') : null);

  // The products bought, and what each counts as. A guess is marked, and fixed with the list.
  const shown = bought.filter((p) => p.kind && (p.kind !== 'none' || p.set));
  const others = bought.filter((p) => !shown.includes(p));
  const setKind = (p, kind, kgPer) => { (data.meatProducts ??= {})[p.id] = { kind, ...(kgPer != null ? { kgPer } : data.meatProducts[p.id]?.kgPer != null ? { kgPer: data.meatProducts[p.id].kgPer } : {}) }; save(); render(); };
  const buys = h('div', { class: 'card flush scroll' },
    h('div', { class: 'card-head' }, h('strong', {}, 'מה נקנה באותם תאריכים')),
    shown.length ? h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, 'מוצר'), h('th', {}, 'נספר בתור'), h('th', {}, 'כמות'), h('th', {}, 'ק"ג'), h('th', {}, 'סכום'), h('th', {}, 'לק"ג'))),
      h('tbody', {}, shown.map((p) => h('tr', {},
        h('td', {}, p.name, h('div', { class: 'muted small' }, p.sups.join(', '))),
        h('td', {}, h('select', { onchange: (e) => setKind(p, e.target.value) }, Object.entries(MEAT_BUY).map(([k, v]) => h('option', { value: k, selected: p.kind === k }, v))),
          !p.set ? h('div', { class: 'muted small' }, 'ניחוש לפי השם') : null),
        h('td', { class: 'num' }, fmtQty(+p.qty.toFixed(2)) + ' ' + p.unit),
        h('td', { class: 'num' }, p.unit === 'ק"ג' ? fmtQty(+p.qty.toFixed(1)) : h('span', {}, p.kg != null ? fmtQty(+p.kg.toFixed(1)) + ' ' : '',
          h('input', { type: 'number', min: 0, step: 0.01, class: 'num-in', title: 'כמה ק"ג ביחידה אחת', placeholder: 'ק"ג ליח\'', value: data.meatProducts?.[p.id]?.kgPer ?? '',
            onchange: (e) => setKind(p, p.kind, +e.target.value > 0 ? +e.target.value : null) }))),
        h('td', { class: 'num' }, money(Math.round(p.total))),
        h('td', { class: 'num' }, p.kg ? money(Math.round(p.total / p.kg)) : '—'))))) : h('p', { class: 'muted pad' }, 'לא נמצאו בתאריכים האלה מוצרים של בקר, טלה או חזה עוף בחשבוניות שנקרא בהן פירוט מוצרים.'),
    others.length ? h('div', { class: 'pad' }, h('select', { onchange: (e) => { const p = others.find((x) => x.id === e.target.value); if (p) setKind(p, 'beef'); } },
      h('option', { value: '' }, 'מוצר נוסף שהוא בשר...'), others.map((p) => h('option', { value: p.id }, `${p.name} (${p.unit})`)))) : null,
    h('p', { class: 'muted small pad' }, 'רק מוצרים מחשבוניות ותעודות משלוח שנקרא בהן פירוט מוצרים, לפי תאריך המסמך. מוצר שנקנה ביחידות נספר אחרי שכותבים כמה ק"ג ביחידה.'));

  return h('div', {}, pickRow,
    h('p', { class: 'muted small' }, `דוח ${rep.file ?? ''}${rep.made ? `, הופק ${rep.made}` : ''}. ${rep.items.length} פריטים.`),
    compare, bunsCard(boughtAll.filter((p) => p.bakery), bunsSold(sold), rep), tiles, missing, buys, detail);
}

/**
 * The invoice a credit note credits: the one chosen by hand; else the one whose number is printed on it; else the
 * supplier's invoice up to 60 days before it with the most of its products, in at least the credited quantity (the
 * latest of them). Two as good on the same day: none, it is not guessed. how says which way it was found.
 */
function linkCredit(c, all) {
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
const CREDIT_HOW = { manual: 'נבחרה ידנית', number: 'לפי מספר החשבונית שכתוב בזיכוי', match: 'לפי אותו מוצר וכמות בחשבונית קודמת של הספק' };

/** The purchases of these invoices, line by line (supplier s: its key and invs; s.all for every supplier together): a
 *  cancelled invoice and its credit left out, delivery notes in place of the monthly invoice that sums them (with its
 *  prices), and partial credits set against the line they credit. Used by a supplier's page and by the meat tab. */
function purchaseLines(s) {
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
  return { cancelled, sInvs, notes, coveredBy, read, names, allLines };
}

function supplierPage(s, { known: knownAll = [], supName = new Map() } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const { cancelled, sInvs, notes, coveredBy, read, names, allLines } = purchaseLines(s);
  const dates = sInvs.map((i) => i.date).filter(Boolean).sort();
  // The dates: chosen on the page (kept when moving between suppliers), else from the first invoice to today.
  const from = ui.supFrom || dates[0] || today, to = ui.supTo || (dates.at(-1) > today ? dates.at(-1) : today);
  const inRange = (d) => !!d && d >= from && d <= to;
  const invs = sInvs.filter((i) => inRange(i.date));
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
    h('div', { class: 'page-title' }, !s.all ? supLogo(s, true) : null, h('div', {}, h('h2', {}, s.name), h('div', { class: 'muted small' }, s.category))),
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
  const savedPick = data.supplierPicks?.[s.key];
  const picked = ((ui.supPick ?? savedPick) ? (ui.supPick ?? savedPick).map((id) => products.find((p) => p.id === id)).filter(Boolean) : products.slice(0, 4))
    .map((p, n) => ({ ...p, color: n < 9 ? 'g' + (n + 1) : 'g0' }));
  const colorOf = new Map(picked.map((p) => [p.id, p.color]));
  // The products picked (and their order) are kept per supplier in the data, so they sync; null goes back to the top four.
  const setPick = (ids) => {
    ui.supPick = ids;
    data.supplierPicks ??= {}; if (ids) data.supplierPicks[s.key] = ids; else delete data.supplierPicks[s.key];
    save(); render();
  };
  const movePick = (from, to) => {
    if (!from || !to || from === to) return;
    const ids = picked.map((p) => p.id).filter((x) => x !== from);
    ids.splice(ids.indexOf(to), 0, from);
    setPick(ids);
  };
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
  // A click on a product (a chip, a point, a row) shows it alone: its charts and numbers in the comparison above, its
  // names and purchases in a row opened under its row in the table. Another product moves to that one, and the same
  // one again (or "compare all") goes back to all of them.
  const selectProduct = (id) => {
    if (ui.supProduct === id) { ui.supProduct = null; return render(); }
    ui.supProduct = id;
    if (!picked.some((p) => p.id === id)) ui.supPick = [...picked.map((p) => p.id), id];
    render();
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
    picked.map((p) => h('span', { class: 'pick-chip' + (cp?.id === p.id ? ' focus' : cp ? ' dimmed' : ''), ...dragSort('.pick-chip', p.id, movePick) },
      h('i', { class: 'sw ' + p.color }),
      h('button', { class: 'chip-name', title: cp?.id === p.id ? 'חזרה להשוואה' : 'הצג רק אותו', onclick: () => selectProduct(p.id) }, p.name),
      ui.supEdit ? h('button', { class: 'chip-x', title: 'הסר מהגרפים', 'aria-label': 'הסר', onclick: () => { if (cp?.id === p.id) ui.supProduct = null; togglePick(p.id, false); } }, '×') : null)),
    ui.supEdit ? adder : null,
    h('button', { class: 'link', onclick: () => { ui.supEdit = !ui.supEdit; render(); } }, ui.supEdit ? 'סיום' : '✎ עריכה'),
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
  // "Not a product": every name read for these lines leaves the products (prices, charts, totals of products), now and
  // in later invoices of the same supplier. Nothing read is changed, and the invoices' totals are not touched; the
  // folded list "לא מוצרים" below brings a line back.
  const hideRaws = (raws, label) => {
    if (!raws.length) return;
    data.productHidden ??= {};
    for (const raw of raws) data.productHidden[raw] = 1;
    save();
    ui.supSel = (ui.supSel ?? []).filter((id) => !rawsOf([id]).every((r) => raws.includes(r)));
    if (ui.supProduct && rawsOf([ui.supProduct]).every((r) => raws.includes(r))) ui.supProduct = null;
    note(`"${label}" סומן כלא מוצר ויצא מרשימת המוצרים. אפשר להחזיר אותו ב"לא מוצרים" למטה.`, 'ok');
  };
  const mergeBar = selP.length ? h('div', { class: 'merge-bar' },
    h('div', {}, h('strong', {}, selP.length > 1 ? `${selP.length} מוצרים נבחרו: ` : 'מוצר נבחר: '), selP.map((p) => p.name).join(' + ')),
    selUnits.length > 1 ? h('div', { class: 'warn-text small' }, `שים לב: יחידות שונות (${selUnits.join(', ')}). אחרי האיחוד הם יופיעו באותו שם, שורה לכל יחידה.`) : null,
    h('div', { class: 'quick' }, h('span', { class: 'muted small' }, selP.length > 1 ? 'השם המשותף:' : 'השם החדש:'),
      h('input', { type: 'text', id: 'merge-name', list: 'product-names', value: [...selP].sort((a, b) => a.name.length - b.name.length)[0].name, onkeydown: (e) => { if (e.key === 'Enter') doMerge(); } }),
      h('button', { class: 'on', onclick: doMerge }, selP.length > 1 ? 'אחד' : 'שנה שם'),
      h('button', { title: 'לא פריט שנקנה (הובלה, פיקדון, שורה כללית): יוצא מרשימת המוצרים, וסכומי החשבוניות לא משתנים', onclick: () => hideRaws(rawsOf(sel), selP.map((p) => p.name).join(' + ')) }, 'לא מוצר'),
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
  const detailRow = (p) => ui.supProduct === p.id && productCard ? h('tr', { class: 'product-detail' }, h('td', { colspan: 9 }, productCard)) : null;
  const productRow = (p, isNew) => [h('tr', { class: 'clickable' + (isNew ? ' new-row' : '') + (ui.supProduct === p.id ? ' active' : '') + (sel.includes(p.id) ? ' picked' : ''), title: ui.supProduct === p.id ? 'לחץ לסגירה' : 'לחץ לפרטי המוצר', onclick: () => selectProduct(p.id) },
      h('td', { class: 'sel', title: 'סמן כדי לאחד עם מוצרים אחרים, לשנות שם או לסמן כלא מוצר', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', checked: sel.includes(p.id), onchange: (e) => toggleSel(p.id, e.target.checked) })),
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
      h('td', {}, priceChart({ ...p, color: colorOf.get(p.id) ?? 'g0' }, from, to, true))), detailRow(p)];
  const productTable = () => products.length ? h('div', { class: 'card flush' },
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
  // Under each name, the invoices it was read in (newest first, each opens its file): a few, and the rest on a click.
  const memberInvs = (raw) => {
    const invs = [...new Map(cp.lines.filter((l) => l.raw === raw).map((l) => [l.inv.id, l.inv])).values()].sort((a, b) => b.date.localeCompare(a.date));
    if (!invs.length) return null;
    const all = ui.memberInvsAll === raw, shown = all ? invs : invs.slice(0, 6);
    return h('div', { class: 'member-invs small' }, h('span', { class: 'muted' }, invs.length > 1 ? `ב-${invs.length} חשבוניות: ` : 'בחשבונית: '),
      shown.map((i, n) => [n ? ' · ' : null, h('a', { class: 'link', href: '#', title: 'לפתיחת החשבונית', onclick: (e) => { e.preventDefault(); openFile(i); } },
        fmtDate(i.date) + (i.number ? ` (${i.number})` : '') + (i.docType === 'delivery_note' ? ' ת.מ.' : i.docType === 'credit_note' ? ' זיכוי' : ''))]),
      invs.length > shown.length ? [' · ', h('button', { class: 'link small', onclick: () => { ui.memberInvsAll = raw; render(); } }, `ועוד ${invs.length - shown.length}`)] : null);
  };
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
      s.all ? h('span', { class: 'chip' }, m.sup) : null, ' ', m.desc, ' ',
      m.aliased && members.length > 1 ? h('button', { class: 'link small', title: 'להוציא את השם הזה מהאיחוד', onclick: () => { delete data.productAlias[m.raw]; save(); render(); } }, 'הפרד') : null,
      h('button', { class: 'link small', title: 'לא פריט שנקנה: השם הזה יוצא מרשימת המוצרים, וסכומי החשבוניות לא משתנים', onclick: () => hideRaws([m.raw], m.desc) }, 'לא מוצר'),
      memberInvs(m.raw)))),
    h('div', { class: 'toolbar' }, h('button', { title: 'לא פריט שנקנה (הובלה, פיקדון, שורה כללית): יוצא מרשימת המוצרים עם כל שמותיו, וסכומי החשבוניות לא משתנים', onclick: () => hideRaws(members.map((m) => m.raw), cp.name) }, 'סמן את כל המוצר כלא מוצר'))) : null;
  // The product in focus: shown in the comparison card above (its charts and numbers); here its names and purchases.
  const keep = picked.find((p) => p.id === cp?.id);
  if (cp) cp.color = keep?.color ?? 'g1';
  // Its charts start a little before its first purchase, not at the page's first invoice.
  const pFrom = cp ? (() => { const d = cp.lines.map((l) => l.date).sort()[0]; return d > from ? addDays(d, -Math.max(3, Math.round((Date.parse(to) - Date.parse(d)) / 864e5 * 0.05))) : from; })() : from;
  const productCard = cp ? h('div', { id: 'product-page' },
    h('div', { class: 'detail-sec' }, h('h4', {}, `שם המוצר והשמות שהוא מאחד (${members.length})`), membersCard),
    h('div', { class: 'detail-sec' }, h('h4', {}, `כל הרכישות (${cp.lines.length})`), h('div', { class: 'scroll' }, h('table', {},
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
  const setName = (raw, v) => { data.productAlias ??= {}; v = v.trim(); const before = data.productAlias[raw];
    if (v && v !== read.get(raw)) data.productAlias[raw] = v; else delete data.productAlias[raw];
    if (data.productAlias[raw] === before) return;   // the same name as before: nothing to save, nothing to render
    save(); render(); };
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
        nameInput('pname-' + r.raw, { list: 'product-names', value: data.productAlias?.[r.raw] ?? '', placeholder: read.get(r.raw), title: 'Enter שומר ועובר למוצר הבא', onchange: (e) => setName(r.raw, e.target.value) }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!data.productHidden?.[r.raw], onchange: (e) => setHidden(r.raw, e.target.checked) }), 'לא מוצר'))); }),
    s.all ? null : h('div', { class: 'toolbar' }, h('button', { disabled: !!ui.busy || !ui.token, onclick: () => { if (confirm(`לקרוא שוב את פירוט המוצרים של ${files.length} חשבוניות? השמות שנתת נשמרים.`)) readItemsAll(files); } }, `קרא שוב את כל הפירוט (${files.length})`))) : null;

  const empty = !lines.length ? h('div', { class: 'card center muted' }, unread.length ? 'קרא את פירוט המוצרים כדי לראות כמויות ומחירים.' : 'אין שורות מוצרים בתקופה הזאת.') : null;
  // One thing at a time: the overview (the chart, then the products), or one product's page; what is kept for checking
  // (orders, delivery notes, invoices with no lines, names) folded below.
  // Lines marked "not a product", each can be brought back.
  const hiddenRaws = raws.filter((r) => data.productHidden?.[r.raw]);
  const hiddenCard = hiddenRaws.length ? fold('not-products', `לא מוצרים (${hiddenRaws.length})`,
    h('p', { class: 'muted small' }, 'שורות שסומנו כלא מוצר: הן לא נספרות במוצרים ובמחירים, וסכומי החשבוניות לא השתנו. "החזר" מחזיר שורה לרשימת המוצרים.'),
    h('ul', { class: 'members-list' }, hiddenRaws.map((r) => h('li', {},
      s.all ? h('span', { class: 'chip' }, supOf(r.raw)) : null, ' ', r.descs[0], h('span', { class: 'muted small' }, ` · ${r.n} שורות `),
      h('button', { class: 'link small', onclick: () => setHidden(r.raw, false) }, 'החזר'))))) : null;
  const more = [ordersCard, notesCard, bareCard ? fold('bare', `חשבוניות בלי שורות מוצרים (${bare.length})`, bareCard) : null, hiddenCard, namesCard].filter(Boolean);
  return h('div', { class: 'sup-page' }, head, readCard, creditCard,
    [chart(), empty, productTable()],
    more.length ? [h('h3', { class: 'group-title' }, 'עוד'), more] : null);
}

/** Prices per unit over the range, a line for each product: one product small in the products table, or one or more
 *  with axes. Time runs right to left, as the page reads; each point is a delivery (its details on hover). */
/** Quantity (or shekels) over time: a point on every day something was bought, placed by its date, joined by a line;
 *  a line for every product. Time runs right to left, as the page reads. */
function lineChart(series, from, to, fmtVal, onPick, wide = false) {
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

function priceChart(ps, from, to, small = false, wide = false) {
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

function summary(rows) {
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
const stat = (label, value, cls = '', onclick) => h(onclick ? 'button' : 'div', { class: `stat ${cls}`, onclick }, h('div', { class: 'muted' }, label), h('div', { class: 'stat-v' }, value));

function table(rows) {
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
    h('thead', {}, h('tr', {}, head('תאריך', 'date'), head('ספק', 'supplier'), head('סוג', 'type'), head('ח.פ / על שם'), head('קטגוריה', 'category'), head('סה"כ', 'total'))),
    h('tbody', {}, sorted.map(row)),
    h('tfoot', {}, h('tr', {}, h('td', { colspan: 5 }, `${counted.length} מסמכים` + (rows.length > counted.length ? ` · ועוד ${rows.length - counted.length} שלא נספרים` : '')), h('td', { class: 'num' }, money(sum))))));
}
// Beside the date, when the invoice is in a report other than the one of its date's two months: the date is outside
// the report's period, so the label says so and why it is there.
function reportTag(i) {
  if (!outsideReport(i)) return null;
  const r = reportOf(i);
  const why = i.report ? 'הועברה ידנית לדיווח הזה.' : i.added ? 'נכנסה לדיווח של התקופה שבה הועלתה.' : 'תאריך מלפני הדיווח הראשון, ולכן בדיווח הראשון.';
  return h('span', { class: 'tag report-tag', title: `התאריך של החשבונית מחוץ לתקופת הדיווח שהיא משויכת אליו. ${why}` },
    `מחוץ לתקופה · דיווח ${MONTHS[+r.slice(5, 7) - 1]}-${MONTHS[+r.slice(5, 7)]}`);
}
function row(i) {
  const m = mark(i);
  // A click on the row opens its file and details in the side panel (the links in it keep their own job).
  return h('tr', { class: ['clickable', !i.counted ? 'dim' : '', m.class].join(' ').trim(), style: m.style, 'data-file': '1', 'data-id': i.id, title: 'לחץ לפתיחה',
    onclick: (e) => { if (!e.target.closest('a, button')) openFile(i); } },
    h('td', { class: 'nowrap' }, fmtDate(i.date), reportTag(i)),
    h('td', {}, i.supplierName, sourceTag(i),
      labels(i).filter(([t]) => t !== 'נספר בדוח').map(([t, tone]) => h('span', { class: `badge ${tone} small-badge` }, t))),
    h('td', { class: 'nowrap' }, h('span', { class: `type t-${i.docType ?? 'tax_invoice'}` }, typeName(i.docType))),
    h('td', {}, i.buyerName || i.buyerTaxId || '—'),
    h('td', {}, i.category, i.location ? h('span', { class: 'tag' }, i.location) : null),
    h('td', { class: 'num' }, money(signed(i))));
}

function grid(rows) {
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
function activeMonths() {
  const out = [];
  const now = new Date().toISOString().slice(0, 7);
  for (let [y, m] = START.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= now; m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`);
  return out;
}

function fixed(all) {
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

function check(all, part) {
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
    const list = live().filter((x) => supplierKey(x) === i.key);
    list.forEach((x) => { x.approved = true; }); save();
    note(`${list.length} החשבוניות של ${i.supplierName} סומנו "על שם העסק" ויצאו מ"ממתינות לאישורך".`, 'ok');
  };
  if (part === 'deleted') {
    const gone = view(data.invoices.filter((i) => i.deleted)).sort((a, b) => b.deleted - a.deleted);
    return h('div', {},
      h('p', { class: 'muted' }, 'חשבוניות שמחקת. הן לא נספרות ולא מופיעות בשום מקום אחר, וסריקה של המייל או ייבוא מווטסאפ לא יביאו אותן שוב. אפשר לשחזר כל אחת.'),
      gone.length ? h('div', { class: 'list' }, gone.map((i) => item(i, [h('span', { class: 'tag' }, 'נמחקה ' + fmtDate(new Date(i.deleted).toISOString().slice(0, 10))),
        h('button', { class: 'link', onclick: (e) => { e.stopPropagation(); setDeleted(i.id, false); note('החשבונית שוחזרה.', 'ok'); } }, 'שחזר')])))
        : h('p', { class: 'muted' }, 'אין חשבוניות שנמחקו.'));
  }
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
    [...sups.values()].sort((a, b) => b.n - a.n).map((x) => rejoinRow(x, all,
      h('input', { type: 'text', placeholder: 'שם קצר', onchange: (e) => setAlias(x.key, e.target.value) })))) : null;
  return h('div', {}, todo.length ? todo : h('div', { class: 'card center' }, h('p', {}, '✓ אין חשבוניות לבדיקה, הכול טופל.')), unnamed);
}
/**
 * One list of the business's details (its names, or its numbers): each one a chip with ×, removed after a
 * confirmation, and one empty box to add another (Enter or the button).
 */
function chipList(label, field, placeholder, clean, inputmode) {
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
/** The settings: whose name the invoices must carry, the suppliers' short names, the agreements. */
/**
 * Suppliers with no default category, and the category the owner set by hand most often on their invoices.
 * Only categories set on the invoice itself count (guesses are not evidence); a tie gives no default.
 */
function learnedCategories() {
  const votes = new Map();
  for (const inv of live()) {
    if (!inv.category || inv.excluded || inv.status !== 'ok') continue;
    const key = supplierKey(inv);
    if (data.supplierCategory[key]) continue;
    const m = votes.get(key) ?? votes.set(key, { name: inv.supplier || senderName(inv) || '?', n: new Map() }).get(key);
    m.n.set(inv.category, (m.n.get(inv.category) ?? 0) + 1);
  }
  const out = [];
  for (const [key, { name, n }] of votes) {
    const top = [...n].sort((a, b) => b[1] - a[1]);
    if (top.length > 1 && top[0][1] === top[1][1]) continue;
    out.push({ key, name, category: top[0][0], count: top[0][1] });
  }
  return out;
}
function learnCategories() {
  const found = learnedCategories();
  if (!found.length) return note('אין ספקים בלי קטגוריה קבועה שיש להם חשבוניות עם קטגוריה שנקבעה ידנית.', 'ok');
  if (!confirm(`לקבוע קטגוריה קבועה ל-${found.length} ספקים, לפי מה שקבעת בחשבוניות שטופלו?\n\n${found.map((f) => `${f.name}: ${f.category} (${f.count})`).join('\n')}\n\nספק שכבר יש לו קטגוריה קבועה, וחשבונית שקבעת לה קטגוריה בנפרד, לא ישתנו.`)) return;
  for (const f of found) data.supplierCategory[f.key] = f.category;
  save(); note(`נקבעה קטגוריה קבועה ל-${found.length} ספקים.`, 'ok');
}
function settings(all) {
  const b = data.business ?? {};
  const list = (s) => s.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
  return h('div', {},
    fold('business', 'על שם מי החשבוניות צריכות להיות',
      h('p', { class: 'muted' }, 'חשבונית נחשבת על שם העסק אם כתוב בה כלקוח "קניבר", אחד השמות כאן, או אחד המספרים כאן. הפרטים נשמרים רק אצלך ב-Drive, לא בקוד של האתר.'),
      chipList('שמות', 'names', 'שם או צורת כתיבה נוספת, למשל: קני בר', (v) => v.trim()),
      chipList('ח.פ / ע.מ', 'ids', 'מספר, ספרות בלבד', (v) => v.replace(/\D/g, ''), 'numeric')),
    fold('accountant', 'רואה החשבון',
      h('p', { class: 'muted' }, 'הכתובת שמופיעה כברירת מחדל בשיתוף התיקייה של "חבילה לרואה חשבון". נשמרת רק אצלך ב-Drive.'),
      h('input', { id: 'accountant-email', type: 'email', dir: 'ltr', value: accountantEmail(), placeholder: 'name@example.com',
        onchange: (e) => {
          const v = e.target.value.trim();
          if (v && !validEmail(v)) return note(`"${v}" אינה כתובת מייל תקינה, ולא נשמרה.`);
          data.business = { ...(data.business ?? {}), accountantEmail: v };
          ui.shareTo = null;
          save(); note(v ? 'כתובת רואה החשבון נשמרה.' : 'כתובת רואה החשבון נמחקה.', 'ok');
        } })),
    h('div', { class: 'toolbar' }, h('button', { onclick: learnCategories }, 'למד קטגוריות מחשבוניות שטופלו')),
    supplierNames(all),
    agreements());
}
/** A short name for each supplier, shown everywhere in the app; the legal name stays in the data and the CSV. */
/**
 * A supplier's agreement, as kept in Drive (data.supplierTerms[key]): what was signed, when, and its main terms.
 * Shown in the file panel of its invoices, beside its platform income, and all together in the settings.
 */
function termsCard(key, name) {
  const t = data.supplierTerms?.[key];
  if (!t) return null;
  return h('div', { class: 'terms' },
    h('div', { class: 'terms-head' }, h('strong', {}, t.title || 'הסכם'), name ? ' · ' + name : null,
      t.signed ? h('span', { class: 'muted small' }, ' · נחתם ' + fmtDate(t.signed)) : null,
      t.emailId ? h('a', { class: 'link small', href: emailUrl({ emailId: t.emailId }), target: '_blank' }, 'ההסכם במייל') : null),
    h('dl', {}, (t.terms ?? []).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    t.notes?.length ? h('ul', { class: 'terms-notes' }, t.notes.map((n) => h('li', {}, n))) : null);
}
function agreements() {
  const list = Object.keys(data.supplierTerms ?? {});
  return fold('terms', `הסכמים עם ספקים (${list.length})`,
    h('p', { class: 'muted' }, 'התנאים העיקריים מההסכמים החתומים שנמצאו במייל. העמלות לפני מע"מ, אלא אם כתוב אחרת.'),
    list.length ? list.map((k) => termsCard(k, data.supplierAlias?.[k])) : h('p', { class: 'muted' }, 'אין.'));
}
// A supplier worth a short name: one with a document that counts, or waits for the owner (to approve, complete or
// check), or a delivery note. One whose only documents are not counted (a duplicate, not an expense, not an invoice)
// is not asked about.
const activeSupplierDoc = (i) => !i.excluded && !i.dup && (i.counted || i.waiting || i.needsCheck || i.noTaxInvoice || i.recheck || (i.docType === 'delivery_note' && !i.error));
/**
 * A row of a supplier waiting for a short name: its name, its documents, and the boxes given. One that is an invoice
 * renamed off another supplier gets the button that joins it back, before them.
 */
function rejoinRow(x, all, ...actions) {
  const sp = splitOff(x, all);
  const unknown = x.key === UNIDENTIFIED;
  return h('div', { class: 'item' },
    h('div', {}, x.legal, h('span', { class: 'muted small' }, ` · ${x.n} מסמכים`), docLink(x.docs),
      sp ? h('div', { class: 'muted small' }, `נראה שזו חשבונית שנפרדה מ"${sp.legal}" כששינית בה את השם.`) : null,
      unknown ? h('div', { class: 'muted small' }, NAME_IN_INVOICE) : null),
    h('div', { class: 'item-actions' },
      sp ? h('button', { class: 'link', title: 'החשבונית תחזור לספק שלה, והשם שנתת יהיה השם הקצר שלו', onclick: () => rejoinSplit(sp) }, `חבר בחזרה ל"${sp.legal}"`) : null,
      ...(unknown ? [] : actions)));
}
/** A link to a supplier's document (the latest one that counts or waits, else the latest), opening it in the panel. */
function docLink(docs) {
  const d = [...docs].sort((a, b) => activeSupplierDoc(b) - activeSupplierDoc(a) || (b.date ?? '').localeCompare(a.date ?? ''))[0];
  if (!d) return null;
  return h('button', { class: 'link small doc-link', 'data-file': '1', title: 'פתח את החשבונית', onclick: () => openFile(d) },
    `📄 ${typeName(d.docType)}${d.date ? ' · ' + fmtDate(d.date) : ''}${d.total != null ? ' · ' + money(signed(d)) : ''}`);
}
// The documents no supplier name was read from, and that carry no sender name either: they all share one key, the
// one supplierKey falls back to, and they are not a supplier at all. A short name on that key would name every
// document that is not identified, now and in the future, so none is taken for it; the name is set inside each
// document, and from there it joins the supplier it belongs to.
const UNIDENTIFIED = 'n:' + norm('?');
const NAME_IN_INVOICE = 'לא נקרא שם ספק מהמסמכים האלה, והם לא ספק אחד — אולי כל אחד מספק אחר. פתח כל אחד מהם וקבע בו את שם הספק, והוא יצטרף לספק שלו. שם קצר כאן היה חל על כל מסמך שלא יזוהה בעתיד.';
/**
 * A supplier that is really one of its invoices renamed off another supplier: until this was fixed, a new name typed
 * over the name of an invoice wrote that name into the invoice and deleted the tax id read from it, so the invoice
 * left its supplier and became a supplier of its own, with the rest of the documents left behind under the old name.
 * Returns the supplier it left — the one whose legal name holds the new name inside it as a whole word, and only when
 * exactly one does. Nothing is joined back without the owner saying so.
 */
/**
 * A name typed over a supplier's name on one of its invoices: it is the owner's short name for the supplier, so it is
 * kept for the key, shown everywhere in the app, and the supplier leaves the lists that wait for a short name. Where
 * the key holds more than one document the other way out is offered: this invoice alone moves to a supplier of that
 * name, and the tax id read goes with it, so it no longer joins the supplier that number belongs to.
 */
function splitOff(s, all) {
  // The fingerprint the old edit box left: a name and a tax id edited in the same moment, and no tax id left.
  if (!s.docs.length || !s.docs.every((i) => !i.taxId && i.edited?.supplier && i.edited.taxId === i.edited.supplier)) return null;
  const name = norm(s.docs[0].supplier);
  if (!name || s.docs.some((i) => norm(i.supplier) !== name)) return null;
  const whole = new RegExp(`(^| )${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`);
  const hosts = new Map();
  for (const x of all) {
    if (x.key === s.key || hosts.has(x.key)) continue;
    const legal = norm(x.legalName);
    if (legal !== name && whole.test(legal)) hosts.set(x.key, { key: x.key, legal: x.legalName, name: s.docs[0].supplier, docs: s.docs });
  }
  if (hosts.size !== 1) return null;
  const host = [...hosts.values()][0];
  host.taxId = all.find((x) => x.key === host.key && x.taxId)?.taxId ?? null;
  host.n = all.filter((x) => x.key === host.key).length;
  return host;
}
/** The documents go back to the supplier they left, and the name they were given becomes its short name. */
function rejoinSplit(sp) {
  if (!confirm(`לחבר את ${sp.docs.length === 1 ? 'החשבונית' : `${sp.docs.length} החשבוניות`} בחזרה ל"${sp.legal}" (${sp.n} מסמכים), ולקרוא לספק "${sp.name}" בכל האפליקציה?`)) return;
  const stamp = Date.now();
  for (const i of sp.docs) {
    const stored = data.invoices.find((x) => x.id === i.id);
    if (stored) Object.assign(stored, { supplier: sp.legal, taxId: sp.taxId, edited: { ...stored.edited, supplier: stamp, taxId: stamp } });
  }
  data.supplierAlias ??= {};
  data.supplierAlias[sp.key] = sp.name;
  (data.supplierSeen ??= {})[sp.key] = true;
  save();
  note(`חובר בחזרה, ו"${sp.legal}" יוצג מעכשיו כ"${sp.name}".`, 'ok');
}
function nameSupplier(cur, val) {
  const stored = data.invoices.find((x) => x.id === cur.id);
  const n = live().filter((x) => supplierKey(x) === cur.key).length;
  // Nothing was read from this one: the name is its own, not a name for the key every unidentified document shares.
  if (cur.key === UNIDENTIFIED) {
    const stamp = Date.now();
    Object.assign(stored, { supplier: val, edited: { ...stored.edited, supplier: stamp } });
    save();
    return note(`שם הספק של החשבונית הזאת הוא עכשיו "${val}".`, 'ok');
  }
  if (n > 1 && !confirm(`לקרוא לספק "${cur.legalName}" בשם "${val}"?\nהשם יוצג בכל האפליקציה, בכל ${n} המסמכים שלו.\n\nביטול — רק החשבונית הזאת תעבור לספק אחר בשם הזה.`)) {
    const stamp = Date.now();
    Object.assign(stored, { supplier: val, taxId: null, edited: { ...stored.edited, supplier: stamp, taxId: stamp } });
    save();
    return render();
  }
  data.supplierAlias ??= {};
  data.supplierAlias[cur.key] = val;
  (data.supplierSeen ??= {})[cur.key] = true;
  save();
  note(`${cur.legalName} יוצג מעכשיו כ"${val}" בכל האפליקציה.`, 'ok');
}
function supplierNames(all) {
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
  const row = (s, top) => {
    const sp = top && !data.supplierAlias?.[s.key] ? splitOff(s, all) : null;
    const unknown = s.key === UNIDENTIFIED;
    return h('div', { class: 'item' + (top && isNew(s) ? ' new-sup' : '') },
      h('div', {}, top && isNew(s) ? h('span', { class: 'tag new' }, 'חדש') : null, s.legal, h('span', { class: 'muted small' }, ` · ${s.n} מסמכים`),
        top ? docLink(s.docs) : null,
        sp ? h('div', { class: 'muted small' }, `נראה שזו חשבונית שנפרדה מ"${sp.legal}" כששינית בה את השם.`) : null,
        unknown ? h('div', { class: 'muted small' }, NAME_IN_INVOICE) : null),
      h('div', { class: 'item-actions' },
        sp ? h('button', { class: 'link small', title: 'החשבונית תחזור לספק שלה, והשם שנתת יהיה השם הקצר שלו', onclick: () => rejoinSplit(sp) }, `חבר בחזרה ל"${sp.legal}"`) : null,
        unknown ? null : h('input', { type: 'text', value: data.supplierAlias?.[s.key] ?? '', placeholder: 'שם קצר', onchange: (e) => set(s.key, e.target.value) }),
        top && !unknown && data.supplierAlias?.[s.key] ? h('button', { class: 'link small', title: 'להעביר לרשימה הממוזערת', onclick: () => putAway([s.key]) }, 'מזער') : null));
  };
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
/** A part of the check page that opens and closes; all closed at first, and each stays as you left it. */
const fold = (key, title, ...body) => h('details', { class: 'card fold' + (['business', 'accountant', 'names', 'terms'].includes(key) ? ' settings' : ''), open: !!ui.open?.[key], ontoggle: (e) => { (ui.open ??= {})[key] = e.target.open; } },
  h('summary', {}, h('h2', {}, title)), ...body);
const section = (title, hint, items, fn) => fold(title, `${title} (${items.length})`, h('p', { class: 'muted' }, hint),
  items.length ? items.map((i) => { building = () => fn(i).extra; const el = fn(i); building = null; return el; }) : h('p', { class: 'muted' }, 'אין.'));
/** While a list row is built: how to build its actions again, for the panel. */
let building = null;

// ------------------------------------------------------------------------------------------------
// The add / edit dialog

// Puts a file (picked, or shared from another app) into the open add dialog and reads it.
async function useFile(file) {
  const d = ui.dialog;
  if (!d?.form) return;
  const f = d.form;
  d.file = { name: file.name, type: file.type || mimeType(file.name), bytes: new Uint8Array(await file.arrayBuffer()) };
  d.reading = true; d.readError = null; render();
  try {
    const x = fromExtraction(await readFile(d.file.name, d.file.type, d.file.bytes));
    Object.assign(f, { supplier: x.supplier ?? f.supplier, taxId: x.taxId ?? f.taxId, number: x.number ?? f.number, date: x.date ?? f.date,
      total: x.total ?? f.total, vat: x.vat ?? f.vat, docType: x.docType ?? f.docType });
    d.extraction = x;
    if (!f.category) f.category = guessCategory({ supplier: f.supplier });
  } catch (err) { d.readError = err.message; }
  d.reading = false; render();
}

const newInvoice = () => ({ id: null, source: 'manual', date: '', supplier: '', number: '', total: null, category: '' });

// Files shared to the installed app (Android share sheet): sw.js keeps them in a cache and opens ?share=1. One invoice
// opens "add invoice" with it; several files, or a WhatsApp chat exported with its media (.zip), are imported one by
// one. The files waiting are kept in the cache, so an import that stops goes on the next time the app opens.
/** Files left in the import queue (the app was closed while importing), seen while the sign-in is old: the import
 *  goes on after the sign-in is renewed, which a tap does. */
async function waitingImport() {
  if (!('caches' in window)) return;
  const r = await (await caches.open('kanibar-share')).match('wa-queue');
  const q = r ? JSON.parse(await r.text()) : [];
  const wa = q.some((x) => (x.src ?? 'whatsapp') === 'whatsapp');
  if (q.length) ui.message = { text: `${q.length} קבצים${wa ? ' מווטסאפ' : ''} מחכים לייבוא. לחץ כאן כדי להמשיך.`, kind: 'ok' };
}
/** Files chosen here, not shared to the app: a WhatsApp chat export (on the computer), or several invoice files
 *  picked in "הוספת חשבוניות". Both are queued and read one by one, exactly like files shared to the phone's app. */
async function importFiles(files, src = 'whatsapp') {
  if (!files.length || ui.busy) return;
  if (!('caches' in window)) return note('הדפדפן הזה לא תומך בייבוא של כמה קבצים יחד. הוסף אותם אחד-אחד.');
  const cache = await caches.open('kanibar-share');
  try { await queueShared(files, cache, src); } catch (e) { ui.busy = null; return note('לא הצלחתי לפתוח את הקובץ: ' + e.message); }
  await importQueue(cache);
}
async function takeShared() {
  if (!ui.token || !('caches' in window)) return;
  const cache = await caches.open('kanibar-share');
  if (/[?&]share=1/.test(location.search)) {
    history.replaceState(null, '', location.pathname);
    const count = await cache.match('shared-count');
    const n = count ? +(await count.text()) : 0;
    const files = [];
    for (const k of n ? Array.from({ length: n }, (_, i) => `shared-file-${i}`) : ['shared-file']) {
      const r = await cache.match(k);
      if (!r) continue;
      files.push(new File([await r.blob()], decodeURIComponent(r.headers.get('X-Name') || 'shared'), { type: r.headers.get('Content-Type') || '' }));
      await cache.delete(k);
    }
    await cache.delete('shared-count');
    if (!files.length) return note('הקובץ ששותף לא הגיע. נסה לשתף שוב.');
    if (files.length === 1 && !isZip(files[0]) && !isText(files[0])) {
      ui.dialog = { inv: newInvoice(), shared: true };
      render();
      return useFile(files[0]);
    }
    try { await queueShared(files, cache); } catch (e) { ui.busy = null; return note('לא הצלחתי לפתוח את מה ששותף: ' + e.message); }
  }
  await importQueue(cache);
}

/** The same document already here: same supplier, type, number, day and total. The total is part of it on purpose: the
 *  number alone is not trusted, and two purchases from one place on one day differ in number or in amount. */
function sameDoc(x, i) {
  const digits = (v) => String(v ?? '').replace(/D/g, '');
  return i.status === 'ok' && x.status === 'ok' && !!digits(x.number) && digits(x.number) === digits(i.number)
    && x.total != null && i.total != null && Math.round(x.total * 100) === Math.round(i.total * 100)
    && !!x.date && x.date === i.date && (x.docType ?? '') === (i.docType ?? '')
    && (supplierKey(x) === supplierKey(i) || (!!x.supplier && norm(x.supplier) === norm(i.supplier)));
}
/** Puts the invoice files among the shared ones (inside a zip too) in the import queue, with what the chat says about
 *  each (who sent it, when, its caption). Files already here, or already found not to be invoices, are left out.
 *  `src` says where they came from: a WhatsApp share or export, or files picked in "הוספת חשבוניות" ('files'). */
async function queueShared(files, cache, src = 'whatsapp') {
  const wa = src === 'whatsapp';
  ui.busy = { text: wa ? 'פותח את מה ששותף...' : 'פותח את הקבצים...', done: 0, total: 0, steps: { at: 1, notes: { 0: files.map((f) => f.name).join(', ') } } };
  render();
  const entries = [];
  let zipName = null, txtName = null, chat = '';
  for (const f of files) {
    if (isZip(f)) { entries.push(...await unzip(f)); zipName ??= f.name; }
    else entries.push({ name: f.name, size: f.size, read: async () => new Uint8Array(await f.arrayBuffer()) });
  }
  for (const e of entries.filter((e) => /\.txt$/i.test(e.name))) { chat += new TextDecoder().decode(await e.read()) + '\n'; txtName ??= e.name; }
  const name = chatName(txtName) || chatName(zipName);
  const index = chatIndex(chat);
  const known = new Set([...data.invoices.map((i) => i.sha256), ...Object.keys(data.seenFiles ?? {})].filter(Boolean));
  const old = await cache.match('wa-queue');
  const queue = old ? JSON.parse(await old.text()) : [];
  let skipped = 0, already = 0;
  const notes = { ...ui.busy.steps.notes, 1: `${entries.length} קבצים${name ? ` מהצ'אט ${name}` : ''}` };
  ui.busy = { text: wa ? 'בודק את הקבצים ששותפו...' : 'בודק את הקבצים...', done: 0, total: entries.length, steps: { at: 2, notes } };
  for (const e of entries) {
    ui.busy.done++;
    if (!isCandidate(e.name, e.size, wa)) { if (!/\.txt$/i.test(e.name)) skipped++; continue; }
    const bytes = await e.read();
    const sha = await sha256(bytes);
    if (known.has(sha) || queue.some((q) => q.sha === sha)) { already++; continue; }
    const m = index.get(e.name) ?? {};
    queue.push({ sha, name: e.name, ...(wa ? {} : { src }), chat: name, date: m.date ?? nameDate(e.name), time: m.time ?? null, sender: m.sender ?? null, caption: m.caption ?? null });
    await cache.put('wa/' + sha, new Response(bytes, { headers: { 'Content-Type': mimeType(e.name) } }));
    if (ui.busy.done % 10 === 0) render();
  }
  await cache.put('wa-queue', new Response(JSON.stringify(queue)));
  ui.waStats = { skipped, already };
  ui.waNotes = { ...notes, 2: [`${queue.length} לקריאה`, already ? `${already} כבר באפליקציה` : '', skipped ? `${skipped} אחרים (קול, וידאו, מדבקות)` : ''].filter(Boolean).join(' · ') };
  ui.busy = null;
}

/** Reads the queued files one at a time, slowly (Gemini's free tier), and adds the invoices; the rest are remembered
 *  as not invoices, so sharing the same chat again skips them. */
async function importQueue(cache) {
  const since = Date.now();
  const r = await cache.match('wa-queue');
  if (!r || ui.busy) return;
  const queue = JSON.parse(await r.text());
  const stats = { added: 0, not: 0, failed: 0, skipped: 0, already: 0, ...(ui.waStats ?? {}) };
  ui.waStats = null;
  ui.waNotes = null;
  if (!queue.length) {
    await cache.delete('wa-queue');
    return note(stats.already ? `כל ${stats.already} הקבצים כבר באפליקציה (או נבדקו ולא היו חשבוניות).` : 'לא נמצאו קבצי חשבוניות (PDF או תמונות).', 'ok');
  }
  const wa = queue.some((q) => (q.src ?? 'whatsapp') === 'whatsapp');
  const text = `${wa ? `מייבא מווטסאפ${queue[0].chat ? ` (${queue[0].chat})` : ''}` : 'מייבא את הקבצים'}: קורא כל קובץ, אחד בכל פעם`;
  ui.busy = { import: true, steps: { at: 3, notes: ui.waNotes ?? { 0: 'הושלם כשהקובץ שותף, בפתיחה קודמת של האפליקציה', 1: 'הושלם בפתיחה קודמת', 2: 'הושלם בפתיחה קודמת: הקבצים שנמצאו מחכים כאן לקריאה' } }, text, done: 0, total: queue.length, hint: 'השאר את האפליקציה פתוחה: המסך נשאר דולק עד שהייבוא נגמר. אם היא תיסגר, הייבוא ייעצר וימשיך מאותו קובץ כשתפתח אותה שוב.' };
  ui.message = null;
  // A phone stops a page it does not show (the app closed, or the screen off): the screen stays on while importing.
  let lock = null;
  const keepAwake = () => { if (!document.hidden) navigator.wakeLock?.request('screen').then((l) => { lock = l; }).catch(() => {}); };
  keepAwake();
  document.addEventListener('visibilitychange', keepAwake);
  // The progress goes into the data too, so the site open on another device shows that this one is importing.
  const mark = () => { data.importing = { by: SESSION, device: /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'בטלפון' : 'במחשב אחר', chat: queue[0]?.chat ?? null, done: ui.busy.done, total: ui.busy.total, at: Date.now() }; };
  mark(); save();
  render();
  let stop = null;
  while (queue.length) {
    const q = queue[0];
    let keepFile = false;
    // Already here (imported on another device, from the same chat) or found before not to be an invoice: skipped.
    const known = data.invoices.some((i) => i.sha256 === q.sha) || data.seenFiles?.[q.sha];
    if (known) stats.already++;
    const file = known ? null : await cache.match('wa/' + q.sha);
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer()), type = mimeType(q.name);
      let x = null;
      for (let attempt = 0; ; attempt++) {
        ui.busy.phase = 'קורא את החשבונית'; render();
        try { x = fromExtraction(await readFile(q.name, type, bytes)); break; } catch (e) {
          if (e.fatal) { stop = e; break; }
          if (/\b429\b|RESOURCE_EXHAUSTED/.test(e.message) && attempt < 2) { ui.busy.text = text + ' — גוגל ביקשה להאט, ממתין דקה...'; render(); await sleep(60000); ui.busy.text = text; continue; }
          x = { status: 'error', error: e.message };
          break;
        }
      }
      if (stop) break;
      ui.busy.last = x.status === 'not' ? 'לא חשבונית, דולג' : x.status === 'error' ? 'לא נקרא, מחכה ב"לבדיקה"' : [x.supplier, x.total != null ? money(x.total) : ''].filter(Boolean).join(' · ') || 'נוסף';
      if (x.status === 'not') { (data.seenFiles ??= {})[q.sha] = 'not'; stats.not++; }
      else if (data.invoices.some((i) => sameDoc(x, i))) { stats.dupe = (stats.dupe ?? 0) + 1; ui.busy.last = 'כבר קיימת באפליקציה, דולג'; }
      else {
        // Kept in Drive, to show it and to read it again later.
        ui.busy.phase = 'שומר את הקובץ ב-Drive'; render();
        // A failed save (a token that ran out mid-import, a Drive hiccup) is tried again; if it still fails the file stays in
        // the cache, the invoice is flagged, and the summary says so, so the file can be saved when the invoice is opened.
        let driveId = null;
        for (let t = 0; t < 3 && !driveId; t++) {
          driveId = await withToken(() => uploadFile(q.name, type, bytes, { role: 'file' })).catch(() => null);
          if (!driveId && t < 2) await sleep(4000 * (t + 1));
        }
        if (!driveId) { stats.nofile = (stats.nofile ?? 0) + 1; keepFile = true; }
        const received = q.date ? Date.parse(`${q.date}T${(q.time ?? '12:00').padStart(5, '0')}`) || Date.now() : Date.now();
        const waItem = (q.src ?? 'whatsapp') === 'whatsapp';
        data.invoices.push({ id: uid(), added: Date.now(), source: waItem ? 'whatsapp' : 'files', chat: q.chat, from: q.sender, received, fileName: q.name, sha256: q.sha, driveId,
          subject: waItem ? ['ווטסאפ', q.chat, q.sender, q.caption].filter(Boolean).join(' · ') : q.name, ...x, date: x.date ?? q.date ?? null });
        if (x.status === 'error') stats.failed++; else stats.added++;
      }
    }
    queue.shift();
    if (!keepFile) await cache.delete('wa/' + q.sha);
    await cache.put('wa-queue', new Response(JSON.stringify(queue)));
    ui.busy.done++;
    mark();
    save(ui.busy.done % 3 === 0);
    render();
    if (queue.length) await sleep(3000);
  }
  document.removeEventListener('visibilitychange', keepAwake);
  lock?.release().catch(() => {});
  if (!queue.length) await cache.delete('wa-queue');
  if (ui.busy?.steps) { ui.busy.steps.at = 4; render(); }
  delete data.importing;
  save();
  ui.busy = null;
  const parts = [`נוספו ${stats.added} חשבוניות${wa ? ' מווטסאפ' : ''}`, stats.not ? `${stats.not} קבצים לא היו חשבוניות ודילגתי עליהם` : '', stats.already ? `${stats.already} כבר היו באפליקציה` : '', stats.dupe ? `${stats.dupe} חשבוניות לא נוספו כי אותו מסמך (אותו ספק, מספר, תאריך וסכום) כבר קיים` : '',
    stats.skipped ? `${stats.skipped} קבצים אחרים${wa ? ' (הודעות קוליות, סרטונים, מדבקות)' : ''} לא נבדקו` : '', stats.failed ? `${stats.failed} לא נקראו ומחכים ב"לבדיקה"` : '', stats.nofile ? `${stats.nofile} נוספו בלי שהקובץ נשמר ב-Drive (נשמר במכשיר הזה, ויישמר כשתפתח אותם)` : '', outsideNote(since).replace(/\.$/, '')].filter(Boolean);
  note(stop ? `הייבוא נעצר: ${stop.message} — ${queue.length} קבצים ממתינים, והייבוא ימשיך כשהאפליקציה תיפתח שוב.` : parts.join('. ') + '.', stop || stats.nofile ? 'error' : 'ok');
}

/**
 * The supplier box of the edit form, completing from the suppliers there are (shown by their short name too). One
 * picked fills its tax id when the form has none, so the invoice joins that supplier.
 */
function supplierOptions() {
  const sups = new Map();
  const taxOf = new Map(); // a supplier's tax id, from any of its invoices that has one
  for (const i of view()) if (i.taxId && !taxOf.has(i.key)) taxOf.set(i.key, i.taxId);
  const byKey = new Map();
  for (const i of view()) if (i.legalName && i.legalName !== 'ספק לא זוהה' && !i.saleTo && !byKey.has(i.key))
    byKey.set(i.key, { key: i.key, name: i.legalName, shown: i.supplierName, alias: data.supplierAlias?.[i.key], taxId: i.taxId ?? taxOf.get(i.key) });
  // The list offers the name the app shows, the short one where there is one; the legal name finds the supplier too,
  // so a name typed or kept from before still joins it. The short names go in first, so none is shadowed.
  for (const s of byKey.values()) if (!sups.has(s.shown)) sups.set(s.shown, s);
  for (const s of byKey.values()) if (!sups.has(s.name)) sups.set(s.name, s);
  const list = h('datalist', { id: 'supplier-names' }, [...byKey.values()].sort((a, b) => a.shown.localeCompare(b.shown, 'he'))
    .map((x) => h('option', { value: x.shown }, x.shown !== x.name ? x.name : null)));
  return { sups, list };
}
function supplierField(f) {
  const { sups, list } = supplierOptions();
  const pick = (v) => {
    // Picked by its short name: the invoice keeps the supplier's legal name, and the short one is shown over it.
    const s = sups.get(v.trim());
    f.supplier = s ? s.name : v;
    if (s?.taxId && !f.taxId) f.taxId = s.taxId;
    render();
  };
  return h('label', {}, 'ספק', h('input', { type: 'text', value: f.supplier, list: 'supplier-names', autocomplete: 'off', oninput: (e) => { f.supplier = e.target.value; }, onchange: (e) => pick(e.target.value) }), list);
}
/**
 * A value of the open invoice edited in place: the pencil opens a box, the small ✓ keeps it (Enter too), × or Esc
 * leaves it as it was.
 */
function inlineEdit(id, shown, value, save, opts = {}) {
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
function dialog() {
  const d = ui.dialog;
  const inv = d.inv;
  const f = d.form ??= { supplier: inv.supplier ?? '', taxId: inv.taxId ?? '', number: inv.number ?? '', date: inv.date ?? '', total: inv.total ?? '',
    vat: inv.vat ?? '', setupCost: inv.setupCost ?? '', orders: inv.orders ?? '', category: inv.category || (inv.id ? categoryOf(inv) : ''), docType: inv.docType ?? 'tax_invoice', excluded: !!inv.excluded, manualDup: !!inv.manualDup, all: false,
    location: inv.id ? locationOf(inv, categoryOf(inv)) ?? '' : '', locAll: false,
    buyerName: inv.buyerName ?? '', buyerTaxId: inv.buyerTaxId ?? '', periodStart: inv.periodStart ?? '', periodEnd: inv.periodEnd ?? '',
    notInvoice: inv.status === 'not', approved: !!inv.approved };
  const field = (key, label, type = 'text') => h('label', {}, label, h('input', { type, value: f[key], step: type === 'number' ? '0.01' : null, oninput: (e) => { f[key] = e.target.value; } }));
  const close = () => { ui.dialog = null; render(); };
  // One file fills this form; several are read and added one by one, like a batch shared to the app.
  const pick = (e) => {
    const picked = [...e.target.files];
    if (picked.length > 1) { close(); return importFiles(picked, 'files'); }
    if (picked[0]) useFile(picked[0]);
  };
  const submit = async () => {
    const num = (v) => (v === '' || v == null ? null : +v);
    if (!f.notInvoice && (!f.supplier.trim() || !f.date || num(f.total) == null)) { d.error = 'צריך לפחות ספק, תאריך וסכום'; return render(); }
    d.saving = true; render();
    try {
      const target = inv.id ? data.invoices.find((x) => x.id === inv.id) : { id: uid(), added: Date.now(), source: 'manual', shared: d.shared || undefined, status: 'ok', ...(d.extraction ?? {}) };
      if (d.file) {
        target.sha256 = await sha256(d.file.bytes);
        target.driveId = await uploadFile(`${f.date} ${f.supplier} ${f.number || ''}`.trim() + (/\.[^.]+$/.exec(d.file.name)?.[0] ?? ''), d.file.type, d.file.bytes, { role: 'file' });
        target.fileName = d.file.name;
      }
      const key0 = supplierKey(target);
      const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
      // What the owner changed here is remembered per field, to show later where each value came from.
      const FIELDS = ['supplier', 'taxId', 'number', 'date', 'total', 'vat', 'docType', 'buyerName', 'buyerTaxId', 'periodStart', 'periodEnd', 'status', 'setupCost', 'orders'];
      const before = Object.fromEntries(FIELDS.map((k) => [k, target[k] ?? null]));
      const cat0 = inv.id ? categoryOf(target) : null;
      Object.assign(target, { supplier: f.supplier.trim() || null, taxId: f.taxId.replace(/\D/g, '') || null, number: f.number || null, date: day(f.date),
        total: num(f.total) == null ? null : Math.abs(num(f.total)), vat: num(f.vat) == null ? null : Math.abs(num(f.vat)), setupCost: num(f.setupCost) ? Math.abs(num(f.setupCost)) : null, orders: num(f.orders) ? Math.round(Math.abs(num(f.orders))) : null, docType: f.docType,
        buyerName: f.buyerName.trim() || null, buyerTaxId: f.buyerTaxId.replace(/\D/g, '') || null, periodStart: day(f.periodStart), periodEnd: day(f.periodEnd),
        approved: f.approved, excluded: f.excluded, manualDup: f.manualDup, ...(f.manualDup ? {} : target.manualDup ? { keep: true } : {}), status: f.notInvoice || UNCOUNTED_TYPES.includes(f.docType) ? 'not' : 'ok', keepAsInvoice: !f.notInvoice && (target.keepAsInvoice || target.status === 'not'), error: null });
      if (inv.id) { const changed = FIELDS.filter((k) => String(before[k]) !== String(target[k] ?? null)); if (changed.length) target.edited = { ...target.edited, ...Object.fromEntries(changed.map((k) => [k, Date.now()])) }; }
      if (f.category) {
        if (f.all) { data.supplierCategory[supplierKey(target)] = f.category; if (key0 !== supplierKey(target)) data.supplierCategory[key0] = f.category; target.category = null; }
        else if (target.category || f.category !== cat0) target.category = f.category;
      }
      data.supplierLocation ??= {};
      if (f.locAll && f.location) { data.supplierLocation[supplierKey(target)] = f.location; target.location = null; }
      else target.location = f.location || null;
      if (!inv.id) data.invoices.push(target);
      save();
      ui.dialog = null;
      note(inv.id ? 'נשמר.' : ['החשבונית נוספה.', outsideNote(target.added)].filter(Boolean).join(' '), 'ok');
    } catch (err) { d.saving = false; d.error = err.message; render(); }
  };
  return h('div', { class: 'overlay', onclick: (e) => { if (e.target.classList.contains('overlay')) close(); } },
    h('div', { class: 'dialog' },
      h('h2', {}, inv.id ? 'עריכת חשבונית' : d.shared ? 'חשבונית שהתקבלה בשיתוף: בדוק ושמור' : 'הוספת חשבונית'),
      // An invoice whose file was lost (a failed save to Drive): attach it again, without reading it over what is typed.
      inv.id && !inv.driveId ? h('div', { class: 'drop' },
        h('p', {}, 'אין קובץ שמור למסמך הזה. אפשר לצרף אותו כאן (תמונה או PDF).'),
        h('input', { type: 'file', accept: 'application/pdf,image/*', onchange: async (e) => { const fl = e.target.files[0]; if (fl) { d.file = { name: fl.name, type: fl.type || mimeType(fl.name), bytes: new Uint8Array(await fl.arrayBuffer()) }; render(); } } }),
        d.file ? h('p', { class: 'muted small' }, 'קובץ: ' + d.file.name + ' — יישמר כשתלחץ שמור') : null) : null,
      !inv.id ? h('div', { class: 'drop' },
        d.file ? h('p', {}, '✓ הקובץ צורף: ' + d.file.name + (d.reading ? '' : d.readError ? '' : '. הפרטים מולאו ממנו, בדוק אותם ושמור.')) : h('p', {}, 'צלם או בחר קובץ (תמונה או PDF), ואמלא את הפרטים אוטומטית. אפשר לבחור כמה קבצים יחד — כל חשבונית תיקרא ותתווסף בנפרד. אפשר גם להקליד ידנית בלי קובץ.'),
        d.file ? h('details', {}, h('summary', { class: 'muted small' }, 'להחליף קובץ'), h('input', { type: 'file', accept: 'application/pdf,image/*', onchange: pick }))
          : h('input', { type: 'file', accept: 'application/pdf,image/*', multiple: true, onchange: pick }),
        d.reading ? h('p', { class: 'muted' }, 'קורא את החשבונית...') : null,
        d.readError ? h('p', { class: 'warn-text' }, 'הקריאה נכשלה (' + d.readError + '). מלא ידנית.') : null) : null,
      h('div', { class: 'form' },
        h('label', {}, 'סוג מסמך', h('select', { onchange: (e) => { f.docType = e.target.value; } },
          Object.entries(TYPES).map(([v, l]) => h('option', { value: v, selected: v === f.docType }, l)))),
        supplierField(f), field('taxId', 'ח.פ / ע.מ (לא חובה)'), field('number', 'מספר חשבונית'), field('date', 'תאריך', 'date'),
        field('total', 'סה"כ כולל מע"מ (₪)', 'number'), field('vat', 'מע"מ (לא חובה)', 'number'),
        inv.id ? field('setupCost', 'מתוך הסכום: עלות הקמה חד-פעמית, כולל מע"מ (לא חובה)', 'number') : null,
        inv.id && data.supplierTerms?.['id:' + inv.taxId]?.expect?.perOrder ? field('orders', 'מספר הזמנות בחיוב לפי הזמנה (למשל Wolt+, לא חובה)', 'number') : null,
        field('buyerName', 'על שם (הלקוח בחשבונית)'), field('buyerTaxId', 'ח.פ / ע.מ של הלקוח'),
        inv.id ? field('periodStart', 'תקופת חיוב: מתאריך (לא חובה)', 'date') : null, inv.id ? field('periodEnd', 'עד תאריך (לא חובה)', 'date') : null,
        h('label', {}, 'קטגוריה', h('select', { onchange: (e) => { f.category = e.target.value; } },
          h('option', { value: '' }, 'אוטומטי לפי הספק'), CATEGORY_NAMES.map((c) => h('option', { value: c, selected: c === f.category }, c)))),
        h('label', {}, 'מקום', h('select', { onchange: (e) => { f.location = e.target.value; } },
          h('option', { value: '' }, 'לא משויך / כללי'), LOCATIONS.map((l) => h('option', { value: l, selected: l === f.location }, l)))),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.all, onchange: (e) => { f.all = e.target.checked; } }), 'הקטגוריה לכל החשבוניות של הספק'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.locAll, onchange: (e) => { f.locAll = e.target.checked; } }), 'המקום לכל החשבוניות של הספק (לא לחברת החשמל / מים, שמשרתות שני מקומות)'),
        inv.id ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.approved, onchange: (e) => { f.approved = e.target.checked; } }), 'החשבונית על שם העסק (אישור ידני, גם אם הקריאה לא מצאה שם לקוח)') : null,
        inv.id ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.notInvoice, onchange: (e) => { f.notInvoice = e.target.checked; } }), 'זו לא חשבונית הוצאה (הצעת מחיר, תעודת משלוח, דוח, הכנסה...)') : null,
        inv.id ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.excluded, onchange: (e) => { f.excluded = e.target.checked; } }), 'לא הוצאה של המסעדה (פרטי, לא קשור לעסק). לא נספרת.') : null,
        inv.id ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.manualDup, onchange: (e) => { f.manualDup = e.target.checked; } }), 'כפילות של מסמך אחר שכבר ברשימה. לא נספרת.') : null),
      inv.notes ? h('p', { class: 'muted small' }, 'הערת הקריאה: ' + inv.notes) : null,
      inv.id && (inv.fileName || inv.driveId || inv.link) ? h('div', { class: 'dialog-tools' },
        h('button', { class: 'link', 'data-file': '1', onclick: () => openFile(inv) }, 'הצג את הקובץ'),
        inv.fileName || inv.driveId ? h('button', { class: 'link', disabled: d.reading, onclick: async () => {
          d.reading = true; d.error = null; render();
          try { await withToken(() => reread(inv)); ui.dialog = { inv: data.invoices.find((x) => x.id === inv.id) }; note('נקרא שוב. בדוק את הפרטים ושמור.', 'ok'); }
          catch (err) { d.reading = false; d.error = 'הקריאה נכשלה: ' + err.message; render(); }
        } }, d.reading ? 'קורא...' : 'קרא שוב את הקובץ ומלא מחדש') : null) : null,
      d.error ? h('p', { class: 'warn-text' }, d.error) : null,
      h('div', { class: 'dialog-actions' },
        h('button', { class: 'primary', disabled: d.saving || d.reading, onclick: submit }, d.saving ? 'שומר...' : 'שמירה'),
        h('button', { onclick: close }, 'ביטול'),
        inv.id && !inv.deleted ? h('button', { class: 'danger', onclick: () => {
          if (!confirm('למחוק את החשבונית?\nהיא תעבור ל"נמחקו" ברשימת החשבוניות, ומשם אפשר לשחזר אותה.')) return;
          setDeleted(inv.id, true); close(); if (ui.viewer?.inv?.id === inv.id) closeViewer(); note('החשבונית נמחקה ועברה ל"נמחקו".', 'ok');
        } }, 'מחק חשבונית') : null)));
}

// ------------------------------------------------------------------------------------------------
// Start

// The file panel closes on a click on an empty spot only: not on a control (a field, a button, a menu), and a click
// on another row swaps the file instead.
// The add menu closes on a click elsewhere.
document.addEventListener('click', (e) => { document.querySelectorAll('details.add-menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }); });
document.addEventListener('click', (e) => {
  if (!ui.viewer || e.target.closest?.('.viewer, .compare, [data-file], .overlay, input, select, textarea, button, a, label, summary, .multi')) return;
  closeViewer();
});
window.addEventListener('beforeunload', (e) => { if (ui.busy) { e.preventDefault(); e.returnValue = ''; } });
(async () => {
  render();
  try {
    const a = JSON.parse(localStorage.getItem(AUTH) || 'null');
    if (a && a.scopes === SCOPES) { ui.token = a.token; ui.email ||= CONFIG.expectedEmail; if (a.until > Date.now()) await afterSignIn(); else { ui.stale = true; await waitingImport(); } }
  } catch (e) { note(e.message); }
  render();
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// One floating tooltip for the marks that say where a value came from: placed by the page, so a scrolling card never cuts it.
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest?.('[data-tip]');
  document.getElementById('tip')?.remove();
  if (!el) return;
  const tip = Object.assign(document.createElement('div'), { id: 'tip', textContent: el.dataset.tip });
  document.body.append(tip);
  const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
  tip.style.left = Math.max(6, Math.min(innerWidth - t.width - 6, r.left + r.width / 2 - t.width / 2)) + 'px';
  tip.style.top = (r.top - t.height - 6 < 6 ? r.bottom + 6 : r.top - t.height - 6) + 'px';
});
