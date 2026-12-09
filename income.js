// Platform income: the sales invoices the delivery platforms issue in the business's name.
import { FEES, MONTH_SHORT, VAT_RATE } from './const.js?v=1';
import { data, render, ui } from './state.js?v=1';
import { fmtDate, h, money } from './dom.js?v=1';
import { mark, openFile } from './panel.js?v=1';
import { signed } from './invoices.js?v=1';
import { termsCard } from './widgets.js?v=1';

export function income(rows) {
  // A sale: one of the business's own invoices, addressed to a platform (its tax id read as the customer).
  const sales = rows.filter((i) => i.notExpense === 'מסמך מכירה של העסק (הכנסה)' && i.buyerTaxId && i.total != null && !/^(netting|sales)_report/i.test(i.fileName ?? ''));
  const platforms = new Map();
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
  const tile = (label, value, hint) => h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), hint ? h('div', { class: 'muted small' }, hint) : null);
  // One bar per platform: what is left after its fees, then the fees, together the sales (one scale for all bars).
  const max = Math.max(...list.map((p) => Math.max(p.sold, p.fee)), 1);
  const bars = h('div', { class: 'inc-bars' },
    h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'sw net' }), 'נשאר אחרי עמלות'), h('span', {}, h('i', { class: 'sw fee' }), 'עמלות')),
    list.map((p) => {
      const net = Math.max(0, p.sold - p.fee), f = Math.min(p.fee, p.sold);
      return h('div', { class: 'inc-row' },
        h('div', { class: 'inc-name go', title: 'לדף של ' + p.name, onclick: () => { ui.platform = p.key; render(); scrollTo(0, 0); } }, p.name),
        h('div', { class: 'inc-track' },
          net ? h('div', { class: 'seg net', style: `width:${(net / max) * 100}%`, 'data-tip': `${p.name}: נשאר אחרי עמלות ${money(net)}` }) : null,
          f > 0 ? h('div', { class: 'seg fee', style: `width:${(f / max) * 100}%`, 'data-tip': `${p.name}: עמלות ${money(p.fee)} (${pct(p.fee, p.sold)} מהמכירות)` }) : null),
        h('div', { class: 'inc-val' }, money(p.sold), h('span', { class: 'muted small' }, ` · עמלות ${money(p.fee)} · ${pct(p.fee, p.sold)}`)));
    }));
  // By month (the month the sales period ends in).
  const monthOf = (i) => (i.periodEnd || i.date || '').slice(0, 7);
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
  // The commission the agreement leads to beside what was charged: expect = {pct, fixed, weekly, perOrder} from the
  // agreement's terms, all before VAT: pct of the sales including VAT, a monthly fee for each month with activity,
  // a weekly fee for the weeks the fee invoices cover, and a fee per order for the orders marked on the fee invoices.
  // A fee invoice's orders (with VAT) and their cash part: marked on it (base), read from it, or read from the
  // platform's monthly report for the same month (orderReport, from the platform's report email).
  const reports = rows.filter((r) => r.orderReport && r.id);
  const nameOf = (key) => String(list.find((p) => p.key === key)?.name ?? '').toLowerCase();
  const ob = (i) => {
    if (i.base) return i.base;
    const domain = (x) => /@([\w.-]+)/.exec(x?.from ?? '')?.[1]?.toLowerCase();
    const same = (r) => r.key === i.key || (domain(r) && domain(r) === domain(i)) || (nameOf(i.key) && String(r.supplier ?? '').toLowerCase().includes(nameOf(i.key)));
    const r = i.orderReport ? i : reports.find((r) => r !== i && same(r) && monthOf(r) === monthOf(i));
    return r ? { total: r.orderReport.total, cash: r.orderReport.cash ?? 0 } : null;
  };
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
      h('td', { class: 'num', 'data-tip': a.how }, money(a.exp), h('div', { class: 'muted small' }, pct(a.exp, a.p.sold))),
      h('td', { class: 'num' }, money(a.p.fee), h('div', { class: 'muted small' }, pct(a.p.fee, a.p.sold))),
      h('td', { class: 'num gap-cell', 'data-tip': a.why }, h('span', { class: 'badge ' + gapClass(a) }, (a.gap > 0 ? '+' : '') + money(a.gap)),
        h('div', { class: 'muted small' }, a.gap > 0 ? 'שילמת יותר' : 'שילמת פחות')))))),
    h('p', { class: 'muted small agreed-note' }, 'לפי ההסכם: האחוזים והסכומים שבהסכם, כולל מע"מ כמו כל הסכומים כאן (מעבר עם העכבר על הסכום מראה את החישוב, ועל הפער את הפירוט שלו). פער קטן מ-5% מסומן בירוק.')) : null;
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

    // What the fees are made of, month by month (from the fee invoices' lines; what they do not list stays apart).
    const GROUPS = [['pct', 'עמלה באחוזים', 'g1'], ['perOrder', 'לפי הזמנה', 'g2'], ['fixed', 'דמי חודש', 'g3'], ['weekly', 'חיובים שבועיים', 'g4'],
      ['ads', 'פרסום', 'g5'], ['fine', 'קנסות ופיצויים', 'g6'], ['missed', 'הנחה שלא ניתנה', 'g7'], ['other', 'אחר', 'g8'], ['setup', 'הקמה', 'g9'], ['none', 'לא מפורט', 'g0']];
    const groupOf = (l) => (l.kind !== 'other' ? l.kind : /פרסום/.test(l.label) ? 'ads' : /קנס|חסר|איחר|פיצוי/.test(l.label) ? 'fine' : /הנחת/.test(l.label) ? 'missed' : 'other');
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
    const fmax = Math.max(...mrows.map((r) => r[2]), 1);
    const feeBars = mrows.length ? h('div', { class: 'card' }, h('div', { class: 'inc-bars' },
      h('div', { class: 'legend wrap' }, used.map(([, l, c]) => h('span', {}, h('i', { class: 'sw ' + c }), l))),
      mrows.map(([m, g, s]) => h('div', { class: 'inc-row' }, h('div', { class: 'inc-name' }, monthName(m)),
        h('div', { class: 'inc-track' }, used.filter(([k]) => g[k] > 0).map(([k, l, c]) => h('div', { class: 'seg ' + c, style: `width:${(g[k] / fmax) * 100}%`, 'data-tip': `${monthName(m)} · ${l}: ${money(g[k])} (${pct(g[k], s)} מהעמלות)` }))),
        h('div', { class: 'inc-val' }, money(s))))),
      h('table', { class: 'mini' }, h('thead', {}, h('tr', {}, h('th', {}, ''), mrows.map(([m]) => h('th', { class: 'num' }, monthName(m))), h('th', { class: 'num' }, 'סה"כ'))),
        h('tbody', {}, used.map(([k, l, c]) => h('tr', {}, h('td', {}, h('i', { class: 'sw ' + c }), ' ', l), mrows.map(([, g]) => h('td', { class: 'num' }, g[k] ? money(g[k]) : '—')),
          h('td', { class: 'num strong' }, money(mrows.reduce((s, [, g]) => s + (g[k] ?? 0), 0)))))))) : null;

    // The agreement beside what was charged, the reasons in the open.
    const agreeCard = a ? h('div', { class: 'card' },
      h('div', { class: 'tiles' }, tile('לפי ההסכם', money(a.exp), pct(a.exp, p.sold) + ' מהמכירות'), tile('בפועל', money(p.fee), pct(p.fee, p.sold) + ' מהמכירות'),
        tile(a.gap > 0 ? 'שילמת יותר' : 'שילמת פחות', (a.gap > 0 ? '+' : '') + money(a.gap))),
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
      h('thead', {}, h('tr', {}, ['תקופה', 'מכירות', 'עמלות', 'מגיע לך'].map((x, n) => h('th', { class: n ? 'num' : '' }, x)))),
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
    const missCard = missing.length ? h('div', { class: 'card' }, h('ul', { class: 'terms-notes' }, missing.map((x) => h('li', {}, x)))) : null;

    return h('div', {},
      h('div', { class: 'card' }, h('h2', {}, p.name),
        setupSwitch(p.fees.some((i) => i.setupCost)),
        h('div', { class: 'tiles' }, tile('מכירות (בחשבוניות המכירה)', money(p.sold), 'כולל מע"מ'), tile('עמלות', money(p.fee), pct(p.fee, p.sold) + ' מהמכירות'),
          tile('נשאר אחרי עמלות', money(p.sold - p.fee)), a ? tile('מול ההסכם', (a.gap > 0 ? '+' : '') + money(a.gap), a.gap > 0 ? 'שילמת יותר' : 'שילמת פחות') : null)),
      ...(payBar ? section('הזמנות לפי צורת תשלום', payBar) : []),
      ...(feeBars ? section('ממה מורכבות העמלות', feeBars) : []),
      ...(agreeCard ? section('עמלה לפי ההסכם מול בפועל', agreeCard) : []),
      ...section('מה מגיע לך', payCard),
      ...(dateCard ? section('תאריכים חשובים', dateCard) : []),
      ...(t ? section('תנאי ההסכם', h('div', { class: 'card' }, termsCard(p.key, p.name))) : []),
      ...(missCard ? section('מה חסר', missCard) : []),
      ...section('המסמכים', docTableFor([p])));
  }
  const setupSwitch = (show) => (show ? h('div', { class: 'quick' }, h('label', { class: 'switch' + (takeSetup ? ' on' : '') + ' setup-switch' }, h('input', { type: 'checkbox', checked: takeSetup, onchange: (e) => { ui.takeSetup = e.target.checked; render(); } }),
    h('span', { class: 'knob' }), 'קזז עלויות הקמה', h('b', {}, takeSetup ? 'כן' : 'לא'))) : null);
  // One page for each platform beside the summary: a row of buttons on top picks it.
  const current = list.find((p) => p.key === ui.platform);
  const nav = h('div', { class: 'subtabs' },
    h('button', { class: 'subtab' + (current ? '' : ' on'), onclick: () => { ui.platform = null; render(); } }, 'סיכום'),
    list.map((p) => h('button', { class: 'subtab' + (current === p ? ' on' : ''), onclick: () => { ui.platform = p.key; render(); scrollTo(0, 0); } }, p.name)));
  if (current) return h('div', {}, nav, platformPage(current));
  return h('div', {}, nav,
    h('div', { class: 'card' }, h('h2', {}, 'הכנסות מפלטפורמות'),
      h('p', { class: 'muted' }, 'חשבוניות המכירה שהפלטפורמות מפיקות בשם העסק, מול העמלות שהן גובות. לא חלק מדוח ההוצאות; המכירות האלה נרשמות גם בקופה. לחיצה על שם פלטפורמה פותחת את הדף שלה.'),
      setupSwitch(setup),
      h('div', { class: 'tiles' }, tile('מכירות דרך פלטפורמות', money(sold), 'כולל מע"מ'), tile('עמלות', money(fee), pct(fee, sold) + ' מהמכירות'),
        tile('נשאר אחרי עמלות', money(sold - fee)), tile('פלטפורמות', String(list.length))),
      bars),
    compare ? h('h3', { class: 'group-title' }, 'עמלה לפי ההסכם מול בפועל') : null, compare,
    list.some((p) => data.supplierTerms?.[p.key]) ? h('h3', { class: 'group-title' }, 'תנאי ההסכמים') : null,
    list.some((p) => data.supplierTerms?.[p.key]) ? h('div', { class: 'card' }, list.map((p) => termsCard(p.key, p.name))) : null,
    h('h3', { class: 'group-title' }, 'לפי חודש'), byMonth,
    h('h3', { class: 'group-title' }, 'המסמכים'), docTable);
}

