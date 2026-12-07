// Downloads an invoice from a link in an email ("click to download your invoice") for the
// Kanibar invoices page, which a browser can't do itself (other sites don't allow it).
// The same steps as the phone (gmail/InvoiceLinks.kt, imports/ImportPreparer.fetchFile): follow
// the link, and from a web page the "download original" / PDF link, a few steps at most.
//
// Only the owner can use it: each request carries the Google access token of the web page's
// sign-in, and it must be issued to the page's OAuth client with Gmail access. Only public web
// addresses are fetched (no internal or cloud-metadata addresses).
import functions from '@google-cloud/functions-framework';
import dns from 'node:dns/promises';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const CLIENT_ID = process.env.CLIENT_ID;
const ORIGINS = (process.env.ORIGINS ?? '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_STEPS = 4; // pages followed after the email's link
const MAX_REDIRECTS = 6;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

// --- the owner's sign-in -----------------------------------------------------------------
const verified = new Map(); // token -> {until, scopes}
/** The token of the page's sign-in when it is issued to the page's client with [scope]; else null. */
async function allowed(auth, scope = GMAIL_SCOPE) {
  const token = /^Bearer (.+)$/.exec(auth ?? '')?.[1];
  if (!token || !CLIENT_ID) return null;
  let v = verified.get(token);
  if (!v || v.until < Date.now()) {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(token));
    if (!r.ok) return null;
    const info = await r.json();
    if (info.aud !== CLIENT_ID && info.azp !== CLIENT_ID) return null;
    v = { until: Date.now() + Math.min(+info.expires_in || 0, 600) * 1000, scopes: String(info.scope ?? '').split(' ') };
    verified.set(token, v);
  }
  return v.scopes.includes(scope) ? token : null;
}

// --- public addresses only ---------------------------------------------------------------
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}
async function publicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || (u.port && !['80', '443'].includes(u.port))) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/(^|\.)(internal|local|localhost)$/i.test(host)) return null;
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) return null;
  return u;
}

/** GET with redirects followed by hand, so every hop is checked. */
async function get(raw) {
  let url = raw;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const u = await publicUrl(url);
    if (!u) return null;
    const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': UA, Accept: '*/*' }, signal: AbortSignal.timeout(20000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), u).toString(); continue; }
    if (!r.ok) return null;
    if (+(r.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
    const chunks = [];
    let size = 0;
    for await (const c of r.body) { size += c.length; if (size > MAX_BYTES) return null; chunks.push(c); }
    return { bytes: Buffer.concat(chunks), type: r.headers.get('content-type'), disposition: r.headers.get('content-disposition'), url: u.toString() };
  }
  return null;
}

// --- InvoiceLinks.kt ---------------------------------------------------------------------
const GOOD = ['חשבונית', 'invoice', 'הורד', 'להורדה', 'download', 'pdf', 'לצפייה', 'צפייה', 'צפה', 'מסמך', 'document', 'קבלה', 'receipt'];
const NOT_THE_INVOICE = ['אישור', 'העתק', 'copy', 'תקנון', 'terms', 'מדיניות', 'certificate'];
const ANCHOR = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
const SCRIPT_REDIRECT = [
  /location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/,
  /location\.(?:replace|assign)\(\s*['"]([^'"]+)['"]/,
  /http-equiv\s*=\s*["']refresh["'][^>]*content\s*=\s*["']\s*\d+\s*;\s*url=([^"']+)["']/i,
];
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const has = (s, w) => s.toLowerCase().includes(w.toLowerCase());
const absolute = (url, base) => { try { return new URL(url, base).toString(); } catch { return url; } };

function knownSite(base) {
  const u = new URL(base);
  if (u.hostname.toLowerCase().endsWith('digital-invoice.co.il') && has(base, 'document.aspx')) {
    const p = (n) => [...u.searchParams].find(([k]) => k.toLowerCase() === n)?.[1];
    const doc = p('docid'), comp = p('compid');
    if (!doc || !comp) return null;
    return `https://digital-invoice.co.il/views/${p('in') != null ? 'pdf_in.aspx' : 'pdf.aspx'}?docid=${doc}&compid=${comp}`;
  }
  return null;
}

function fileLinkInPage(html, base) {
  const known = knownSite(base);
  if (known) return known;
  for (const r of SCRIPT_REDIRECT) { const m = r.exec(html); if (m) return absolute(decode(m[1]).trim(), base); }
  const links = [...html.matchAll(ANCHOR)]
    .map((m) => ({ url: absolute(decode(m[1]).trim(), base), text: decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() }))
    .filter((l) => /^https?:/i.test(l.url) && !NOT_THE_INVOICE.some((w) => has(l.text, w) || has(l.url, w)));
  return links.find((l) => ['מקור', 'original'].some((w) => has(l.text, w)))?.url
    ?? links.find((l) => /\.pdf$/i.test(l.url.split('?')[0]) && (!l.text || GOOD.some((w) => has(l.text, w))))?.url
    ?? links.find((l) => ['download', 'הורד'].some((w) => has(l.url, w) || has(l.text, w)))?.url
    ?? null;
}

function fileType(b, contentType) {
  if (b.length >= 4 && b.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50) return 'png';
  if (contentType && has(contentType, 'pdf') && b.length > 100) return 'pdf';
  return null;
}

async function fetchFile(url, depth = 0) {
  const r = await get(url);
  if (!r) return null;
  const type = fileType(r.bytes, r.type);
  if (type) {
    let name = /filename\*?=(?:UTF-8'')?["']?([^"';]+)/i.exec(r.disposition ?? '')?.[1];
    if (name) { try { name = decodeURIComponent(name); } catch { /* as is */ } }
    name ??= decodeURIComponent(new URL(r.url).pathname.split('/').pop() || '');
    if (!/\.(pdf|jpe?g|png)$/i.test(name ?? '')) name = 'invoice.' + type;
    return { name, mimeType: type === 'pdf' ? 'application/pdf' : type === 'png' ? 'image/png' : 'image/jpeg', data: r.bytes.toString('base64') };
  }
  if (depth < MAX_STEPS && r.type && has(r.type, 'html')) {
    const next = fileLinkInPage(r.bytes.toString('utf8'), r.url);
    return next ? fetchFile(next, depth + 1) : null;
  }
  return null;
}

// --- the endpoints -------------------------------------------------------------------------
/** CORS for the page; true when the request is done (preflight or not a POST). */
function cors(req, res) {
  const origin = req.get('origin');
  if (origin && ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.set('Access-Control-Allow-Methods', 'POST');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Max-Age', '3600');
    res.status(204).send('');
    return true;
  }
  if (req.method !== 'POST') { res.status(405).send('POST only'); return true; }
  return false;
}

functions.http('fetchInvoiceLink', async (req, res) => {
  if (cors(req, res)) return;
  if (!(await allowed(req.get('authorization')))) return res.status(401).json({ error: 'not allowed' });
  const links = Array.isArray(req.body?.links) ? req.body.links.slice(0, 3).filter((l) => typeof l === 'string') : [];
  for (const link of links) {
    try {
      const file = await fetchFile(link);
      if (file) return res.json({ ...file, link });
    } catch { /* next link */ }
  }
  return res.status(404).json({ error: 'no file' });
});

// --- reading an invoice with Gemini (as the phone does: gemini/GeminiClient.kt) -------------
// Gemini through Vertex AI, billed to this Google Cloud project (no separate AI Studio prepay),
// with the function's own service account. The reading is saved in Drive (קניבר - קריאות).
const PROJECT = process.env.GCP_PROJECT_ID || 'kanibar-invoices';
const VERTEX = (model) => `https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global/publishers/google/models/${model}:generateContent`;
let vertexToken = { value: null, until: 0 };
async function serviceToken() {
  if (vertexToken.until > Date.now()) return vertexToken.value;
  const r = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  const t = await r.json();
  vertexToken = { value: t.access_token, until: Date.now() + (t.expires_in - 120) * 1000 };
  return t.access_token;
}
const MODELS = [...new Set([process.env.GEMINI_MODEL || 'gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'])];
const PROMPT = JSON.parse(readFileSync(new URL('./prompt.json', import.meta.url), 'utf8')).prompt;
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const nullable = (type) => ({ anyOf: [{ type }, { type: 'null' }] });
const LINE = {
  type: 'object',
  properties: { description: { type: 'string' }, sku: nullable('string'), quantity: nullable('number'), unit: nullable('string'),
    unit_price: nullable('number'), line_total: nullable('number'), kind: { type: 'string', enum: ['product', 'shipping', 'fee', 'discount', 'other'] } },
  required: ['description', 'sku', 'quantity', 'unit', 'unit_price', 'line_total', 'kind'],
};
const SCHEMA = {
  type: 'object',
  properties: {
    is_invoice: { type: 'boolean' }, doc_type: { type: 'string', enum: ['tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_note', 'other'] },
    supplier_name: nullable('string'), supplier_tax_id: nullable('string'), buyer_name: nullable('string'), buyer_tax_id: nullable('string'), invoice_number: nullable('string'), invoice_date: nullable('string'),
    currency: { type: 'string' }, amount_before_vat: nullable('number'), vat_amount: nullable('number'), total: nullable('number'),
    line_prices_include_vat: { type: 'boolean' }, lines: { type: 'array', items: LINE }, notes: nullable('string'),
    billing_period_start: nullable('string'), billing_period_end: nullable('string'), description: nullable('string'),
  },
  required: ['is_invoice', 'doc_type', 'supplier_name', 'supplier_tax_id', 'buyer_name', 'buyer_tax_id', 'invoice_number', 'invoice_date', 'currency', 'amount_before_vat',
    'vat_amount', 'total', 'line_prices_include_vat', 'lines', 'notes', 'billing_period_start', 'billing_period_end', 'description'],
};

async function gemini(bytes, mimeType) {
  let last = 'no model';
  for (const model of MODELS) {
    const body = { contents: [{ role: 'user', parts: [{ text: PROMPT }, { inlineData: { mimeType, data: bytes.toString('base64') } }] }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA } };
    const r = await fetch(VERTEX(model), {
      method: 'POST', headers: { Authorization: 'Bearer ' + (await serviceToken()), 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(80000),
    }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
    if (!r.ok) {
      last = `${model}: ${r.status} ${(await r.clone().text().catch(() => '')).slice(0, 300)}`;
      // Refused for billing (most likely no Gemini credit left): the same for every model.
      if (r.status === 402 || (r.status === 429 && /prepay|credits? (are |is )?depleted|billing/i.test(await r.text().catch(() => '')))) throw new Error('billing');
      if (r.status === 429 || r.status === 404 || r.status >= 500 || r.status === 0) continue; // overloaded or over quota: next model
      throw new Error(last);
    }
    const o = await r.json();
    const c = o.candidates?.[0];
    if (!c || (c.finishReason && c.finishReason !== 'STOP')) throw new Error('unreadable: ' + (c?.finishReason ?? 'no answer'));
    const text = (c.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim()
      .replace(/^```json/, '').replace(/^```/, '').replace(/```$/, '').trim();
    return { extraction: JSON.parse(text), model };
  }
  throw new Error(last);
}

async function driveJson(token, url, init = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: 'Bearer ' + token, ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  return r.json();
}
const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
async function folder(token, name, parent) {
  const query = `mimeType='application/vnd.google-apps.folder' and name='${q(name)}' and '${q(parent)}' in parents and trashed=false`;
  const found = (await driveJson(token, `${DRIVE}?q=${encodeURIComponent(query)}&fields=files(id)&spaces=drive`)).files?.[0];
  if (found) return found.id;
  return (await driveJson(token, `${DRIVE}?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }) })).id;
}
/** A saved reading by one of its properties (file = Drive file id, sha256 = file content). */
async function savedReading(token, key, value) {
  if (!value) return null;
  const query = `appProperties has { key='role' and value='reading' } and appProperties has { key='${key}' and value='${q(value)}' } and trashed=false`;
  const f = (await driveJson(token, `${DRIVE}?q=${encodeURIComponent(query)}&fields=files(id)&spaces=drive`)).files?.[0];
  return f ? driveJson(token, `${DRIVE}/${f.id}?alt=media`) : null;
}

/** Saves a reading in קניבר - קריאות, found later by the given properties. */
async function saveReading(token, reading, props, name) {
  const target = await folder(token, 'קניבר - קריאות', 'root');
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name, parents: [target], appProperties: { role: 'reading', ...props } })], { type: 'application/json' }));
  form.append('file', new Blob([JSON.stringify(reading)], { type: 'application/json' }));
  await driveJson(token, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body: form });
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

functions.http('readInvoice', async (req, res) => {
  if (cors(req, res)) return;
  const token = await allowed(req.get('authorization'), DRIVE_SCOPE);
  if (!token) return res.status(401).json({ error: 'not allowed' });
  try {
    // 1. A file not uploaded yet (the page checks it before uploading). Readings are kept by the
    //    file's content, so the same file found again (a repeated email import) is never read twice.
    if (typeof req.body?.data === 'string') {
      const bytes = Buffer.from(req.body.data, 'base64');
      if (!bytes.length || bytes.length > MAX_BYTES) return res.status(413).json({ error: 'bad size' });
      const mimeType = String(req.body.mimeType ?? '');
      if (!/^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/.test(mimeType)) return res.status(400).json({ error: 'bad type' });
      const hash = sha256(bytes);
      const known = await savedReading(token, 'sha256', hash);
      if (known) return res.json({ ...known, cached: true });
      const { extraction, model } = await gemini(bytes, mimeType);
      const reading = { name: String(req.body.name ?? ''), sha256: hash, model, readAt: new Date().toISOString(), extraction };
      await saveReading(token, reading, { sha256: hash }, `${hash}.json`);
      return res.json(reading);
    }
    // 2. A file in Drive: the reading the phone will use, by its file id.
    const fileId = String(req.body?.fileId ?? '');
    if (!/^[\w-]{10,}$/.test(fileId)) return res.status(400).json({ error: 'bad file' });
    const existing = await savedReading(token, 'file', fileId);
    if (existing) return res.json(existing);
    // Only the app's own invoice files.
    const meta = await driveJson(token, `${DRIVE}/${fileId}?fields=id,name,mimeType,size,appProperties`);
    if (meta.appProperties?.app !== 'invoice-collector') return res.status(403).json({ error: 'not an invoice file' });
    if (+meta.size > MAX_BYTES) return res.status(413).json({ error: 'too large' });
    const hash = meta.appProperties?.sha256 ?? null;
    // Read already (before the upload, or the same content before): no second reading.
    let given = req.body?.reading?.extraction && typeof req.body.reading.extraction === 'object' ? req.body.reading : await savedReading(token, 'sha256', hash);
    if (!given) {
      const r = await fetch(`${DRIVE}/${fileId}?alt=media`, { headers: { Authorization: 'Bearer ' + token } });
      if (!r.ok) return res.status(502).json({ error: `Drive ${r.status}` });
      const { extraction, model } = await gemini(Buffer.from(await r.arrayBuffer()), meta.mimeType);
      given = { model, readAt: new Date().toISOString(), extraction };
    }
    const reading = { file: fileId, name: meta.name, sha256: hash, model: String(given.model ?? 'server'), readAt: String(given.readAt ?? new Date().toISOString()), extraction: given.extraction };
    await saveReading(token, reading, hash ? { file: fileId, sha256: hash } : { file: fileId }, `${fileId}.json`);
    return res.json(reading);
  } catch (e) {
    console.error('readInvoice', String(e));
    return res.status(500).json({ error: String(e.message ?? e) });
  }
});
