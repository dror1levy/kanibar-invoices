// The meat in what was sold: a POS "items report" (דוח פריטים, Excel) turned into kilos of beef, lamb and chicken
// breast, by the owner's rules for each dish. Pure: no page, no data; app.js keeps the reports and the owner's own
// rules for dishes these do not know (data.dishRules) and sets them against what was bought.

export const MEAT_V = 1;
export const KINDS = { beef: 'בקר', lamb: 'טלה', chicken: 'חזה עוף', none: 'ללא בשר' };

/** A dish name as compared: one kind of quote mark, no brackets, single spaces, lower case. */
export const dishKey = (s) => String(s ?? '').replace(/[׳’`]/g, "'").replace(/[״”“]/g, '"').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

// The grams written in a dish's name ("צ'יזי קלאסי 330 גרם"): they win over the default.
const gramsIn = (k) => +(k.match(/(\d{2,4})\s*(?:גרם|גר'?|g)(?![a-zא-ת])/)?.[1] ?? 0) || null;

/**
 * The owner's rules, in order (the first that matches decides). Each gives: kind (beef, lamb, chicken, none), and either
 * patties (n, g: a burger) or g (meat in one dish), or g: null (meat, weight unknown: shown apart, never guessed).
 * skip: a line that is part of something already counted (a combo's burgers).
 */
const RULES = [
  // A combo's burgers are listed again as items of their own; the combo is counted, they are not.
  [/^המבורגר קומבו( \d)?$/, { skip: 'בתוך קומבו שכבר נספר' }],
  [/veggie|צמחוני|טבעוני|כנפיים|פרגי/, { kind: 'none' }],
  // Chicken breast. The first four weights are the owner's; the rest are working estimates, used the same way each time.
  [/combo שניצלונים|קומבו שניצלונים/, { kind: 'chicken', g: 1000 }],
  [/שניצלונ.*ילדים|ילדים.*שניצלונ/, { kind: 'chicken', g: 350 }],
  [/שניצלונים.*משפחתי/, { kind: 'chicken', g: 1000 }],
  [/שניצלונים.*אישי/, { kind: 'chicken', g: 500 }],
  [/המבורגר שניצל/, { kind: 'chicken', g: 180 }],
  [/כריך שניצל/, { kind: 'chicken', g: 180 }],
  [/שניצל ענק/, { kind: 'chicken', g: 250 }],
  [/חזה עוף בריאות/, { kind: 'chicken', g: 200 }],
  [/כריך חזה עוף/, { kind: 'chicken', g: 150 }],
  [/חזה עוף קניבר/, { kind: 'chicken', g: 220 }],
  [/^סלט הבית$/, { kind: 'chicken', g: 150 }],
  // Burgers: 90 g patties.
  [/ילדים/, { kind: 'beef', n: 1, g: 90, burgerIf: /בורגר/ }],
  [/בורגרון/, { kind: 'beef', n: 1, g: 90 }],
  [/מיני בורגר/, { kind: 'beef', n: (k) => +(k.match(/^(\d+)/)?.[1] ?? 3), g: 90 }],
  // Combos: 220 g each, delivery ones too, and the system item for a pair.
  [/(combo|קומבו) סטודנטים/, { kind: 'beef', n: 4, g: 220 }],
  [/(combo|קומבו) משולש/, { kind: 'beef', n: 3, g: 220 }],
  [/(combo|קומבו) זוגי/, { kind: 'beef', n: 2, g: 220 }],
  [/(combo|קומבו) (יחיד|רגיל)/, { kind: 'beef', n: 1, g: 220 }],
  [/טלה/, { kind: 'lamb', n: 1, g: 220, burgerIf: /בורגר/ }],
  // Other beef: weight only when the name gives it ("4 קציצות ... 50 גרם כול קציצה").
  [/אסאדו|קבב/, { kind: 'beef', g: null }],
  [/קציצ/, { kind: 'beef', g: (k) => { const n = +(k.match(/^(\d+)\s*קציצ/)?.[1] ?? 0), g = gramsIn(k); return n && g ? n * g : null; } }],
  // Any other meat burger: 220 g, unless its name says otherwise.
  [/המבורגר|בורגר|צ'יזי|איטלקי|מקסיקני|סמוקי|ספיישל אנטריקוט/, { kind: 'beef', n: 1, g: 220 }],
  // Known to hold no beef or chicken breast.
  [/^סלט (יווני|ירקות|קולסלואו)/, { kind: 'none' }],
];
// Not food, or food with no meat by its category: drinks, sides, sauces and parts of dishes, desserts, fees.
const NO_MEAT_CATS = /שתי|תוספ|מרכיבי מנות|קינוח|רטב|אלכוהול|בירות|קוקטייל/;

// Dishes the owner does not want to see at all: left out of the report as if they were not in it.
export const IGNORED = /שיפודי אנטריקוט|צ'וריסוס|קנטקי/;

/**
 * One line of the report, as the rules see it. own: the owner's rules (dishKey → { kind, g }), which win.
 * Returns { kind, n, g, patty, burger, perDish, source, skip, unknown }.
 */
export function dishRule(name, cats = [], own = {}) {
  const k = dishKey(name);
  const mine = own[k];
  if (mine) return { kind: mine.kind, g: mine.kind === 'none' ? 0 : mine.g ?? null, perDish: mine.kind === 'none' ? 0 : mine.g ?? null, source: 'owner' };
  for (const [re, r] of RULES) {
    if (!re.test(k)) continue;
    if (r.skip) return { skip: r.skip, source: 'rule' };
    if (r.kind === 'none') return { kind: 'none', perDish: 0, source: 'rule' };
    let n = typeof r.n === 'function' ? r.n(k) : r.n;
    if (r.burgerIf && !r.burgerIf.test(k)) continue; // not a burger: the next rule decides
    let g = typeof r.g === 'function' ? r.g(k) : r.g;
    if (n && g) g = gramsIn(k) ?? g; // the weight in the name wins
    if (n && g) return { kind: r.kind, n, g, patty: g, burger: true, perDish: n * g, source: 'rule' };
    return { kind: r.kind, g, perDish: g, source: 'rule' };
  }
  const food = cats[0] === 'אוכל' || /combo|קומבו/.test(k);
  if (!food || NO_MEAT_CATS.test(cats.join(' '))) return { kind: 'none', perDish: 0, source: 'category' };
  return { unknown: true, source: 'none' };
}

/**
 * The report's rows (the sheet as rows of cells) → { from, to, branch, made, items: [{ name, cats, combo, qty }] }.
 * Found by its headers, not by place: the quantity sold is the column "כמות שנמכרו".
 */
export function readReport(rows) {
  const at = rows.findIndex((r) => r.some((c) => String(c).trim() === 'שם הפריט'));
  if (at < 0) throw new Error('זה לא נראה כמו דוח פריטים: אין עמודה "שם הפריט"');
  const head = rows[at].map((c) => String(c).trim());
  const col = (re) => head.findIndex((c) => re.test(c));
  const cName = col(/^שם הפריט$/), cQty = col(/^כמות שנמכרו$/), cCombo = col(/^קומבו$/), cCancel = col(/^כמות ביטולים$/);
  const cCats = head.map((c, i) => (/^קטגוריה/.test(c) ? i : -1)).filter((i) => i >= 0);
  if (cQty < 0) throw new Error('בדוח אין עמודה "כמות שנמכרו"');
  const top = rows.slice(0, at).map((r) => r.filter((c) => c !== '' && c != null).join(' ')).join('\n');
  const d = top.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  const iso = (dd, mm, yy) => `${yy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  const items = [];
  for (const r of rows.slice(at + 1)) {
    const name = String(r[cName] ?? '').trim();
    if (!name) continue;
    items.push({ name, cats: cCats.map((i) => String(r[i] ?? '').trim()).filter((c) => c && c !== '-'), combo: String(r[cCombo] ?? '').trim() === 'כן',
      qty: +r[cQty] || 0, cancelled: cCancel >= 0 ? +r[cCancel] || 0 : 0 });
  }
  return { from: d ? iso(d[1], d[2], d[3]) : null, to: d ? iso(d[4], d[5], d[6]) : null,
    branch: top.match(/סניפים:\s*([^\n(]+)/)?.[1]?.trim() ?? null, made: top.match(/הופק:\s*([^\n]+)/)?.[1]?.trim() ?? null, items };
}

/**
 * What the report sold, in meat. Every line with its rule and kilos; the totals; the lines with meat but no weight,
 * and the dishes the rules do not know (each needs the owner to say what meat it holds and how much).
 */
export function meatSold(report, own = {}) {
  const lines = [];
  const t = { p90: 0, p220: 0, p330: 0, pOther: 0, burgerKg: 0, lambKg: 0, beefKg: 0, chickenKg: 0 };
  const noWeight = [], unknown = [];
  for (const it of report.items) {
    if (!it.qty || IGNORED.test(dishKey(it.name))) continue;
    const r = dishRule(it.name, it.cats, own);
    const kg = r.perDish ? (r.perDish * it.qty) / 1000 : 0;
    const line = { ...it, ...r, kg };
    lines.push(line);
    if (r.skip || r.kind === 'none') continue;
    if (r.unknown) { unknown.push(line); continue; }
    if (r.perDish == null) { noWeight.push(line); continue; }
    if (r.burger) {
      const n = r.n * it.qty;
      if (r.patty === 90) t.p90 += n; else if (r.patty === 220) t.p220 += n; else if (r.patty === 330) t.p330 += n; else t.pOther += n;
      if (r.kind === 'beef') t.burgerKg += kg;
    }
    if (r.kind === 'beef') t.beefKg += kg;
    else if (r.kind === 'lamb') t.lambKg += kg;
    else if (r.kind === 'chicken') t.chickenKg += kg;
  }
  // A check: the burgers listed as a combo's items (in the restaurant's combos) are as many as those combos' patties.
  const parts = lines.filter((l) => l.skip).reduce((s, l) => s + l.qty, 0);
  const inCombos = lines.filter((l) => l.combo && l.burger).reduce((s, l) => s + l.n * l.qty, 0);
  return { lines, totals: t, noWeight, unknown, comboCheck: parts || inCombos ? { parts, inCombos } : null };
}

export const BUNS = { mini: 'לחמניות מיני', large: 'לחמניות גדולות', ciabatta: "ג'בטה", none: 'לא נספר' };

/**
 * The buns the dishes sold need (meatSold's result): one per patty (90 g: mini bun; 220/330 g, lamb too: large bun,
 * combos one per patty), one per sandwich (כריך: ciabatta), one per schnitzel burger or veggie burger (large).
 * apart: burger or sandwich dishes the rules do not know a bun for; never guessed.
 */
export function bunsSold(sold) {
  const t = { mini: 0, large: 0, ciabatta: 0 }, lines = [], apart = [];
  for (const l of sold.lines) {
    if (l.skip) continue;
    const k = dishKey(l.name);
    let kind = null, per = 1;
    if (/כריך/.test(k)) kind = 'ciabatta';
    else if (l.burger) { kind = l.patty === 90 ? 'mini' : 'large'; per = l.n; }
    else if (/המבורגר שניצל/.test(k)) kind = 'large';
    else if (/veggie|צמחוני|טבעוני/.test(k) && /בורגר|burger/.test(k)) kind = 'large';
    else if (l.cats.some((c) => /המבורגר|כריכים/.test(c)) && !/combo|קומבו/.test(k)) apart.push(l);
    if (!kind) continue;
    t[kind] += per * l.qty;
    lines.push({ name: l.name, qty: l.qty, kind, per });
  }
  return { totals: t, lines, apart };
}

/** What a bakery product is, by its name: a kind of bun, or null. Quote marks are ignored ("ג'בטה", "גאבטה"). */
export function bunGuess(name) {
  const n = String(name ?? '').replace(/['׳’`"״]/g, '');
  if (/מיני/.test(n)) return 'mini';
  if (/ג[אי]?בטה|ציאבטה|ciabatta/i.test(n)) return 'ciabatta';
  if (/בורגר|לחמני|באן|bun/i.test(n)) return 'large';
  return null;
}
/** Buns in one unit of a product, when its name says ("לחמניות 10 יח' 600 גרם" → 10); otherwise null. */
export const bunsPerPack = (name) => +(String(name ?? '').match(/(\d+)\s*(?:יח|יחידות)/)?.[1] ?? 0) || null;

/** The first sheet of an .xlsx (its files as from unzip: [{ name, read }]) as rows of cells. No library. */
export async function xlsxRows(files) {
  const text = async (name) => { const f = files.find((x) => x.name === name); return f ? new TextDecoder().decode(await f.read()) : null; };
  const sheet = await text('sheet1.xml');
  if (!sheet) throw new Error('לא נמצא גיליון בקובץ. צריך קובץ Excel (xlsx)');
  const ent = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
  const shared = [...((await text('sharedStrings.xml')) ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => ent([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const colNo = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const rows = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] ?? '';
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1], type = attrs.match(/\bt="(\w+)"/)?.[1];
      const v = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1];
      let val = '';
      if (type === 's') val = shared[+v] ?? '';
      else if (type === 'inlineStr') val = ent([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
      else if (type === 'str' || type === 'b' || type === 'e') val = ent(v ?? '');
      else if (v != null) val = +v;
      row[ref ? colNo(ref) : row.length] = val;
    }
    rows.push(Array.from(row, (c) => c ?? ''));
  }
  return rows;
}
