// Reads an invoice file with Gemini on Vertex AI, straight from the page with the owner's sign-in
// (the cloud-platform scope). Billed to the restaurant's own project (kanibar-invoices), so it uses
// that project's free credit. A server cannot do it: on a free trial account Google lets only the
// project's owner, not a service account, call Gemini.

const PROJECT = 'kanibar-invoices';
// On the free trial only the lite model is open (the others answer 403 "eligible paid billing account").
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const url = (model) => `https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global/publishers/google/models/${model}:generateContent`;

const nullable = (type) => ({ anyOf: [{ type }, { type: 'null' }] });
const FIELDS = {
  is_invoice: { type: 'boolean' }, doc_type: { type: 'string', enum: ['tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_note', 'other'] },
  supplier_name: nullable('string'), supplier_tax_id: nullable('string'), buyer_name: nullable('string'), buyer_tax_id: nullable('string'),
  invoice_number: nullable('string'), invoice_date: nullable('string'), currency: { type: 'string' },
  amount_before_vat: nullable('number'), vat_amount: nullable('number'), total: nullable('number'), notes: nullable('string'),
  billing_period_start: nullable('string'), billing_period_end: nullable('string'), description: nullable('string'),
};
const SCHEMA = { type: 'object', properties: FIELDS, required: Object.keys(FIELDS) };

let prompt = null;
async function getPrompt() {
  // The same prompt as the server's (cloud/prompt.json); products don't matter here, so no line items.
  prompt ??= (await (await fetch('cloud/prompt.json?v=3')).json()).prompt +
    '\n\nIMPORTANT: leave out line items entirely: answer without a "lines" key and without line_prices_include_vat.';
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
  let last = '', denied = null;
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(url(model), { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body })
        .catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
      if (r.ok) {
        const c = (await r.json()).candidates?.[0];
        if (!c || (c.finishReason && c.finishReason !== 'STOP')) throw new Error('לא נקרא: ' + (c?.finishReason ?? 'אין תשובה'));
        const text = (c.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim().replace(/^```(json)?|```$/g, '').trim();
        return JSON.parse(text);
      }
      const detail = (await r.text().catch(() => '')).slice(0, 300);
      last = `${model}: ${r.status} ${detail}`;
      if (r.status === 401) throw Object.assign(new Error('פג תוקף ההתחברות. התחבר שוב והמשך.'), { fatal: true, auth: true });
      if (r.status === 403 || r.status === 402) { denied = detail; break; } // not open to this account: the next model
      if (r.status === 404) break; // this model is not available: the next one
      if (r.status === 429 || r.status >= 500 || r.status === 0) { await new Promise((ok) => setTimeout(ok, 3000 * 2 ** attempt)); continue; }
      throw new Error(last);
    }
  }
  // No model open at all: every reading would fail the same way, so stop.
  if (denied) throw Object.assign(new Error('גוגל לא מאשרת את הקריאה: ' + denied.replace(/\s+/g, ' ').slice(0, 160)), { fatal: true });
  throw new Error(last || 'הקריאה נכשלה');
}
