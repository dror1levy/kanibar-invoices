// The short, cleaned lines of a delivery platform's documents (sales invoices / reports and fee invoices), as Gemini
// summarised them (reader.js, platform_lines), and the tables made of them. Pure: no page, no network.

/** Bumped when the shape or the prompt changes: a platform document read with an older one is read again. */
export const PLAT_V = 2;

/** Categories Gemini picks from, in the order the tables list them. */
export const CATS = {
  orders: 'הזמנות', cash: 'הזמנות במזומן', commission: 'עמלה', delivery: 'משלוחים', marketing: 'שיווק וקמפיינים',
  subscription: 'דמי מנוי וקבועים', setup: 'הקמה', card: 'עמלות סליקה', refund: 'זיכויים והחזרים', other: 'אחר',
};
export const CAT_KEYS = Object.keys(CATS);

/** One line as read, made safe to show: a short label without ids and codes, a number, a known category. */
export function cleanLine(l) {
  if (!l || typeof l !== 'object' || !Number.isFinite(l.amount)) return null;
  const cat = CAT_KEYS.includes(l.category) ? l.category : 'other';
  const label = String(l.label ?? '').replace(/[A-Za-z0-9_-]*\d[A-Za-z0-9_-]{3,}/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–:,.]+|[\s\-–:,.]+$/g, '').slice(0, 40);
  return { label: label || CATS[cat], cat, amount: Math.round(l.amount * 100) / 100 };
}
export const cleanLines = (a) => (Array.isArray(a) ? a.map(cleanLine).filter(Boolean) : null);

/** Does this platform document still need reading in the current shape? */
export const needsPlatRead = (i) => i.platV !== PLAT_V;

/**
 * Tables for the platform documents: [{ name, kind: 'sales' | 'fees', rows: [{ cat, label, amount, n }], total, docs, unread }],
 * one per platform and kind. docs = [{ platform, kind, inv }]. Equal lines (same category and label) of several
 * documents are added up, n counting them. Documents not read in the current shape count in `unread`.
 */
export function platTables(docs) {
  const by = new Map();
  for (const { platform, kind, inv } of docs) {
    const k = platform + '\u0000' + kind;
    if (!by.has(k)) by.set(k, { name: platform, kind, rows: new Map(), docs: 0, unread: 0 });
    const t = by.get(k);
    t.docs++;
    if (needsPlatRead(inv) || !inv.platLines) { t.unread++; continue; }
    for (const l of inv.platLines) {
      const rk = l.cat + '\u0000' + l.label;
      const r = t.rows.get(rk) ?? { cat: l.cat, label: l.label, amount: 0, n: 0 };
      r.amount = Math.round((r.amount + l.amount) * 100) / 100;
      r.n++;
      t.rows.set(rk, r);
    }
  }
  const order = (c) => CAT_KEYS.indexOf(c);
  return [...by.values()].map((t) => {
    const rows = [...t.rows.values()].sort((a, b) => order(a.cat) - order(b.cat) || b.amount - a.amount);
    return { name: t.name, kind: t.kind, rows, total: Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100, docs: t.docs, unread: t.unread };
  }).sort((a, b) => a.name.localeCompare(b.name, 'he') || (a.kind === b.kind ? 0 : a.kind === 'sales' ? -1 : 1));
}
