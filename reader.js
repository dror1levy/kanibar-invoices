// Reads an invoice file with Gemini through Google AI Studio's free tier, straight from the page,
// with an API key the owner made at aistudio.google.com. The key is kept only in this browser
// (localStorage), never in the code. Vertex AI was dropped: on the free trial it refuses every model.

const KEY = 'kanibar-gemini-key';
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
const url = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

function apiKey() {
  let k = localStorage.getItem(KEY);
  if (!k) {
    k = (window.prompt('הדבק כאן את המפתח מ-Google AI Studio (aistudio.google.com ← Get API key):') || '').trim();
    if (!k) throw Object.assign(new Error('אין מפתח לקריאה.'), { fatal: true });
    localStorage.setItem(KEY, k);
  }
  return k;
}

const nullable = (type) => ({ anyOf: [{ type }, { type: 'null' }] });
const FIELDS = {
  is_invoice: { type: 'boolean' }, doc_type: { type: 'string', enum: ['tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_note', 'other'] },
  supplier_name: nullable('string'), supplier_tax_id: nullable('string'), buyer_name: nullable('string'), buyer_tax_id: nullable('string'),
  invoice_number: nullable('string'), invoice_date: nullable('string'), currency: { type: 'string' },
  amount_before_vat: nullable('number'), vat_amount: nullable('number'), total: nullable('number'), notes: nullable('string'),
  billing_period_start: nullable('string'), billing_period_end: nullable('string'), description: nullable('string'),
  platform_orders_total: nullable('number'), platform_cash_total: nullable('number'),
  payout_amount: nullable('number'), payout_date: nullable('string'),
  line_prices_include_vat: nullable('boolean'), refers_to_invoice: nullable('string'),
  platform_lines: { type: 'array', items: { type: 'object', properties: {
    label: { type: 'string' }, category: { type: 'string', enum: ['orders', 'cash', 'commission', 'delivery', 'marketing', 'subscription', 'setup', 'card', 'refund', 'other'] }, amount: { type: 'number' },
  }, required: ['label', 'category', 'amount'] } },
  lines: { type: 'array', items: { type: 'object', properties: {
    description: nullable('string'), sku: nullable('string'), quantity: nullable('number'), unit: nullable('string'),
    unit_price: nullable('number'), line_total: nullable('number'), kind: { type: 'string', enum: ['product', 'shipping', 'fee', 'discount', 'deposit', 'other'] },
  }, required: ['description', 'sku', 'quantity', 'unit', 'unit_price', 'line_total', 'kind'] } },
};
const SCHEMA = { type: 'object', properties: FIELDS, required: Object.keys(FIELDS) };

let prompt = null;
async function getPrompt() {
  // The same prompt as the server's (cloud/prompt.json), with the line items: the suppliers page counts the products.
  prompt ??= (await (await fetch('cloud/prompt.json?v=3')).json()).prompt +
    '\n\nLine items: copy every line as printed. quantity is the number in the quantity column (כמות, משקל, ק"ג), in the' +
    ' unit the line is sold by; unit as printed (ק"ג, יח\', ליטר, קרטון, ארגז...), or "ק\\"ג" when the column is a weight' +
    ' (משקל) and no unit is printed. unit_price is the price per that unit and line_total the line\'s amount, both as printed.' +
    ' kind "deposit" for a bottle or crate deposit (פיקדון). lines is [] when the document lists no items (a bill, a fee invoice).' +
    // Delivery platforms: the orders a commission was taken on, and how much of them the restaurant got in cash.
    '\n\nAlso answer platform_orders_total and platform_cash_total. When the document comes from a food delivery or ordering' +
    ' platform (Wolt, HAAT, Mishloha, 10bis, Cibus...) and states the total of the restaurant\'s orders or sales for the period' +
    ' (מכירות, סה"כ הזמנות, הכנסה), give that total and the part of it paid in cash (מזומן), as printed, including VAT;' +
    ' platform_cash_total 0 when it says nothing was paid in cash, null when it does not say. Both null for any other document.' +
    ' A platform\'s monthly report (דוח חודשי) is is_invoice false, doc_type "other", with its month as the billing period;' +
    ' its supplier is the platform, never the restaurant.' +
    // What a platform says it pays (or keeps owing) the restaurant: the exact figure, never computed.
    '\n\nAlso answer payout_amount and payout_date. When the document states the net amount the platform pays or will pay' +
    ' into the restaurant\'s bank account (Wolt "סה״כ תשלום לשותף" in a netting/payout report; 10bis/Just Eat Takeaway "הודעת תשלום"' +
    ' with its amount; HAAT "סכום שיועבר לחשבון הבנק"; any "amount to be transferred"), give that figure exactly as printed, negative' +
    ' when printed negative, and payout_date as the transfer / payment date YYYY-MM-DD when printed, else null. Never add or' +
    ' subtract figures yourself: null when no such figure is printed, and null on any other document, including a plain invoice.' +
    ' For such a payment notice the supplier is the platform (Wolt, HAAT, 10bis), not the restaurant.' +
    // A credit note: the invoice it credits, to set it against that invoice's products.
    // Delivery platforms: the content of the document as a few short lines, for the platforms tab's tables.
    '\n\nAlso answer platform_lines. For a document of a delivery platform (Wolt, HAAT, Mishloha, 10bis, Cibus...): a sales' +
    ' invoice / sales report of the restaurant, or the platform\'s fee invoice (חשבונית עמלה) to the restaurant, summarise' +
    ' its content as SHORT lines, as few as are needed (usually 3-10), never one line per order. Each line: label = a short' +
    ' readable Hebrew name of 1-4 words (e.g. "עמלת פלטפורמה 25%", "דמי משלוח", "קמפיין שיווקי", "הקמה", "עמלת אשראי",' +
    ' "זיכוי הזמנות", "הזמנות במזומן", "מכירות באשראי"); NEVER campaign names or codes, promotion ids, order numbers,' +
    ' dates or other identifiers in the label. Lines of the same kind (several campaigns, many deliveries) are ONE line with' +
    ' their sum. category is one of: orders (sales / orders total), cash (orders paid in cash), commission (the % commission' +
    ' on orders), delivery (delivery / courier fees), marketing (campaigns, promotions, ads, discounts funded by the' +
    ' restaurant), subscription (monthly or fixed fees), setup (one-time setup / onboarding), card (card clearing fees),' +
    ' refund (credits, refunds, cancelled or corrected orders), other. amount = the line\'s amount as printed, before VAT' +
    ' when the document prints it so, negative when printed as a credit or deduction. Do not add VAT or totals as lines.' +
    ' platform_lines is [] for any document that is not from a delivery platform.' +
    '\n\nrefers_to_invoice: on a credit note (חשבונית זיכוי), the number of the invoice it credits or refers to, when printed' +
    ' (e.g. "זיכוי לחשבונית 51759", "אסמכתא", "מתייחס לחשבונית"); null when not printed, and null on any other document.';
  return prompt;
}

function base64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The reading's fields, or throws; an error with fatal set means every reading would fail the same way. */
export async function readInvoice(token, mimeType, bytes) {
  const body = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: await getPrompt() }, { inlineData: { mimeType, data: base64(bytes) } }] }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA },
  });
  const key = apiKey();
  let last = '', denied = null, slow = null;
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(url(model), { method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body })
        .catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
      if (r.ok) {
        const c = (await r.json()).candidates?.[0];
        if (!c || (c.finishReason && c.finishReason !== 'STOP')) throw new Error('לא נקרא: ' + (c?.finishReason ?? 'אין תשובה'));
        const text = (c.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim().replace(/^```(json)?|```$/g, '').trim();
        return JSON.parse(text);
      }
      const detail = (await r.text().catch(() => '')).slice(0, 300);
      last = `${model}: ${r.status} ${detail}`;
      if (r.status === 401 || /API_KEY_INVALID|API key not valid/.test(detail)) {
        localStorage.removeItem(KEY);
        throw Object.assign(new Error('המפתח לא תקין. לחץ שוב והדבק מפתח חדש.'), { fatal: true });
      }
      // A key of a paid project (prepaid credits, billing): never used, so nothing is ever charged. It is forgotten,
      // and the next reading asks again for a key of a free project.
      if (r.status === 402 || /prepayment|credits are depleted|billing/i.test(detail)) {
        localStorage.removeItem(KEY);
        throw Object.assign(new Error('המפתח הזה שייך לפרויקט בתשלום ב-AI Studio, ולא אשתמש בו. במסך Get API key בחר מפתח של פרויקט שכתוב לידו Free (חינמי), ונסה שוב.'), { fatal: true });
      }
      if (r.status === 403 || r.status === 402) { denied = detail; break; } // not open to this account: the next model
      if (r.status === 404) break; // this model is not available: the next one
      if (r.status === 429) slow = last;
      if (r.status === 429 || r.status >= 500 || r.status === 0) { await new Promise((ok) => setTimeout(ok, 5000 * 2 ** attempt)); continue; }
      throw new Error(last);
    }
  }
  // No model open at all: every reading would fail the same way, so stop.
  if (denied) throw Object.assign(new Error('גוגל לא מאשרת את הקריאה: ' + denied.replace(/\s+/g, ' ').slice(0, 160)), { fatal: true });
  // Google asked to slow down on the way: that is the reason (the import waits and tries again), not what came after.
  throw new Error(slow || last || 'הקריאה נכשלה');
}
