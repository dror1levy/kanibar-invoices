// Reading invoice files with Gemini, the Gmail scan, and the delivery notes.
import { CONFIG } from './config.js?v=3';
import { DRIVE, MAX_BYTES, QUERY, REPORT_WORDS, SKIP_WORDS, TAX_WORDS } from './const.js?v=1';
import { candidates, client as gmailClient, mimeType } from './gmail.js?v=3';
import { data, note, render, tokenFresh, ui } from './state.js?v=1';
import { fromName, has, sha256, sleep, uid } from './dom.js?v=1';
import { ourIds } from './invoices.js?v=1';
import { readInvoice } from './reader.js?v=12';
import { renew, withToken } from './auth.js?v=1';
import { save, uploadFile } from './store.js?v=1';

// ------------------------------------------------------------------------------------------------
// Reading an invoice file with the server (Gemini)

export async function readFile(name, type, bytes) {
  try {
    return await readInvoice(ui.token, type, bytes);
  } catch (e) {
    if (e.auth) ui.stale = true;
    throw e;
  }
}
export function fromExtraction(e) {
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
    // The products bought, as read (the suppliers page names and merges them; the owner's names are kept apart).
    items: Array.isArray(e.lines) ? e.lines.map((l) => ({ desc: l.description ?? '', sku: l.sku ?? null, qty: l.quantity ?? null, unit: l.unit ?? null,
      price: l.unit_price ?? null, total: l.line_total ?? null, kind: l.kind ?? 'product' })) : null,
    itemsVat: e.line_prices_include_vat ?? null,
    refNumber: e.refers_to_invoice ? String(e.refers_to_invoice) : null,
  };
}

// ------------------------------------------------------------------------------------------------
// Scanning Gmail

export async function scan() {
  if (ui.busy) return;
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
  else note('הסריקה הסתיימה.', 'ok');
}

/** Invoice sites the page can download from itself (they allow it): InvoiceOne's viewer (תן ביס, BeeComm...). */
export async function fetchInBrowser(link) {
  const doc = /invoice-one\.com\/viewernew\/pages\/(?:y_)?greeviewer_document\/([a-z0-9]+)/i.exec(link ?? '')?.[1];
  if (!doc) return null;
  const r = await fetch(`https://invoice-one.com/viewernew/api/GreeViewer/Document/GetPDF?DocumentID=${encodeURIComponent(doc)}`).catch(() => null);
  const e = r?.ok ? (await r.json().catch(() => null))?.Entity : null;
  return e?.ArrData ? { name: e.FileName || `invoice-${doc}.pdf`, mimeType: 'application/pdf', data: e.ArrData } : null;
}
export async function fetchLink(links) {
  for (const l of links) { const f = await fetchInBrowser(l); if (f) return f; }
  const r = await fetch(CONFIG.linkFetcher, { method: 'POST', headers: { Authorization: 'Bearer ' + ui.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ links }) });
  if (!r.ok) return null;
  const b = await r.json();
  return b?.data ? b : null;
}

/** Reads again an invoice whose reading failed. */
export async function reread(inv) {
  const bytes = await invoiceBytes(inv);
  const fresh = fromExtraction(await readFile(inv.fileName, mimeType(inv.fileName), bytes));
  // Fields read again come from the reading, not from an earlier edit.
  const stored = data.invoices.find((i) => i.id === inv.id);
  Object.assign(stored, fresh, { error: null, edited: Object.fromEntries(Object.entries(stored.edited ?? {}).filter(([k]) => !(k in fresh))) });
  save();
}

/** Reads again every invoice whose reading failed, a few at a time. */
export async function rereadAll(list) {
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
export async function readItems(inv) {
  const file = await invoiceFile(inv);
  const { items, itemsVat, refNumber } = fromExtraction(await readFile(inv.fileName, file.type, file.bytes));
  Object.assign(data.invoices.find((i) => i.id === inv.id), { items: items ?? [], itemsVat }, inv.docType === 'credit_note' ? { refNumber, refRead: true } : {});
}
/** Reads the products of these invoices one at a time, slowly (Gemini's free tier allows a few readings a minute). */
export async function readItemsAll(list) {
  if (ui.busy) return;
  if (!tokenFresh()) try { await renew(); } catch (e) { return note(e.message); }
  const text = 'קורא את פירוט המוצרים, חשבונית אחת בכל פעם';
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
  note(stop ? stop.message : failed ? `נקראו ${list.length - failed}, נכשלו ${failed}. הסיבה: ${why.slice(0, 300)}` : 'פירוט המוצרים נקרא.', stop || failed ? 'error' : 'ok');
}

/** A reading, slowly enough for Gemini's free tier: over the quota, waits a minute and tries again, twice. */
export async function readWithRetry(name, type, bytes) {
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
export const noteQuery = (names) => `{"תעודת משלוח" "תעודות משלוח" "delivery note"} {${names.map((n) => `from:"${n.replace(/"/g, '')}"`).join(' ')}} -in:sent -in:drafts`;

/** Reads these emails' delivery notes (attached, or a link in the email) and adds them, one at a time. */
export async function importNotes(ids, gmail) {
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
export async function fetchNotes(s) {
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

/** The invoice's file: from its email, or from Drive when it was added by hand. */
export async function invoiceBytes(inv) {
  return (await invoiceFile(inv)).bytes;
}
export async function invoiceFile(inv) {
  const named = inv.fileName ? mimeType(inv.fileName) : 'application/octet-stream';
  if (inv.driveId) {
    const r = await fetch(`${DRIVE}/${inv.driveId}?alt=media`, { headers: { Authorization: 'Bearer ' + ui.token } });
    if (!r.ok) throw new Error(`Drive ${r.status}`);
    const type = named !== 'application/octet-stream' ? named : (r.headers.get('Content-Type') || named).split(';')[0];
    return { bytes: new Uint8Array(await r.arrayBuffer()), type };
  }
  if (inv.fileName) {
    const gmail = gmailClient(ui.token);
    const m = await gmail.message(inv.emailId);
    const a = m.attachments.find((x) => x.fileName === inv.fileName);
    if (a) return { bytes: await gmail.download(a), type: named };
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
  throw new Error('הקובץ לא נמצא במייל');
}
