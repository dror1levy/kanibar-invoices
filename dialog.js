// Adding an invoice by hand, and the files shared or imported into the app.
import { CATEGORY_NAMES, LOCATIONS, TYPES, UNCOUNTED_TYPES } from './const.js?v=1';
import { SESSION, data, note, render, ui } from './state.js?v=1';
import { categoryOf, guessCategory, locationOf, supplierKey } from './invoices.js?v=1';
import { chatIndex, chatName, isCandidate, isText, isZip, nameDate, unzip } from './whatsapp.js?v=1';
import { fromExtraction, readFile, reread } from './read.js?v=1';
import { h, money, sha256, sleep, uid } from './dom.js?v=1';
import { mimeType } from './gmail.js?v=3';
import { openFile } from './panel.js?v=1';
import { save, uploadFile } from './store.js?v=1';
import { supplierField } from './widgets.js?v=1';
import { withToken } from './auth.js?v=1';

// ------------------------------------------------------------------------------------------------
// The add / edit dialog

// Puts a file (picked, or shared from another app) into the open add dialog and reads it.
export async function useFile(file) {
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

export const newInvoice = () => ({ id: null, source: 'manual', date: '', supplier: '', number: '', total: null, category: '' });

// Files shared to the installed app (Android share sheet): sw.js keeps them in a cache and opens ?share=1. One invoice
// opens "add invoice" with it; several files, or a WhatsApp chat exported with its media (.zip), are imported one by
// one. The files waiting are kept in the cache, so an import that stops goes on the next time the app opens.
/** Files left in the import queue (the app was closed while importing), seen while the sign-in is old: the import
 *  goes on after the sign-in is renewed, which a tap does. */
export async function waitingImport() {
  if (!('caches' in window)) return;
  const r = await (await caches.open('kanibar-share')).match('wa-queue');
  const n = r ? JSON.parse(await r.text()).length : 0;
  if (n) ui.message = { text: `${n} קבצים מווטסאפ מחכים לייבוא. לחץ כאן כדי להמשיך.`, kind: 'ok' };
}
/** A WhatsApp chat export chosen here (on the computer): queued and imported as one shared to the phone's app. */
export async function importZip(files) {
  if (!files.length || ui.busy || !('caches' in window)) return;
  const cache = await caches.open('kanibar-share');
  try { await queueShared(files, cache); } catch (e) { ui.busy = null; return note('לא הצלחתי לפתוח את הקובץ: ' + e.message); }
  await importQueue(cache);
}
export async function takeShared() {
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

/** Puts the invoice files among the shared ones (inside a zip too) in the import queue, with what the chat says about
 *  each (who sent it, when, its caption). Files already here, or already found not to be invoices, are left out. */
export async function queueShared(files, cache) {
  ui.busy = { text: 'פותח את מה ששותף...', done: 0, total: 0, steps: { at: 1, notes: { 0: files.map((f) => f.name).join(', ') } } };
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
  ui.busy = { text: 'בודק את הקבצים ששותפו...', done: 0, total: entries.length, steps: { at: 2, notes } };
  for (const e of entries) {
    ui.busy.done++;
    if (!isCandidate(e.name, e.size)) { if (!/\.txt$/i.test(e.name)) skipped++; continue; }
    const bytes = await e.read();
    const sha = await sha256(bytes);
    if (known.has(sha) || queue.some((q) => q.sha === sha)) { already++; continue; }
    const m = index.get(e.name) ?? {};
    queue.push({ sha, name: e.name, chat: name, date: m.date ?? nameDate(e.name), time: m.time ?? null, sender: m.sender ?? null, caption: m.caption ?? null });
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
export async function importQueue(cache) {
  const r = await cache.match('wa-queue');
  if (!r || ui.busy) return;
  const queue = JSON.parse(await r.text());
  const stats = { added: 0, not: 0, failed: 0, skipped: 0, already: 0, ...(ui.waStats ?? {}) };
  ui.waStats = null;
  ui.waNotes = null;
  if (!queue.length) {
    await cache.delete('wa-queue');
    return note(stats.already ? `כל ${stats.already} הקבצים שבצ'אט כבר באפליקציה (או נבדקו ולא היו חשבוניות).` : 'לא נמצאו בצ\'אט קבצי חשבוניות (PDF או תמונות).', 'ok');
  }
  const text = `מייבא מווטסאפ${queue[0].chat ? ` (${queue[0].chat})` : ''}: קורא כל קובץ, אחד בכל פעם`;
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
      else {
        // Kept in Drive, to show it and to read it again later.
        ui.busy.phase = 'שומר את הקובץ ב-Drive'; render();
        const driveId = await withToken(() => uploadFile(q.name, type, bytes, { role: 'file' })).catch(() => null);
        const received = q.date ? Date.parse(`${q.date}T${(q.time ?? '12:00').padStart(5, '0')}`) || Date.now() : Date.now();
        data.invoices.push({ id: uid(), added: Date.now(), source: 'whatsapp', chat: q.chat, from: q.sender, received, fileName: q.name, sha256: q.sha, driveId,
          subject: ['ווטסאפ', q.chat, q.sender, q.caption].filter(Boolean).join(' · '), ...x, date: x.date ?? q.date ?? null });
        if (x.status === 'error') stats.failed++; else stats.added++;
      }
    }
    queue.shift();
    await cache.delete('wa/' + q.sha);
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
  const parts = [`נוספו ${stats.added} חשבוניות מווטסאפ`, stats.not ? `${stats.not} קבצים לא היו חשבוניות ודילגתי עליהם` : '', stats.already ? `${stats.already} כבר היו באפליקציה` : '',
    stats.skipped ? `${stats.skipped} קבצים אחרים (הודעות קוליות, סרטונים, מדבקות) לא נבדקו` : '', stats.failed ? `${stats.failed} לא נקראו ומחכים ב"לבדיקה"` : ''].filter(Boolean);
  note(stop ? `הייבוא נעצר: ${stop.message} — ${queue.length} קבצים ממתינים, והייבוא ימשיך כשהאפליקציה תיפתח שוב.` : parts.join('. ') + '.', stop ? 'error' : 'ok');
}

export function dialog() {
  const d = ui.dialog;
  const inv = d.inv;
  const f = d.form ??= { supplier: inv.supplier ?? '', taxId: inv.taxId ?? '', number: inv.number ?? '', date: inv.date ?? '', total: inv.total ?? '',
    vat: inv.vat ?? '', setupCost: inv.setupCost ?? '', orders: inv.orders ?? '', category: inv.category || (inv.id ? categoryOf(inv) : ''), docType: inv.docType ?? 'tax_invoice', excluded: !!inv.excluded, manualDup: !!inv.manualDup, all: false,
    location: inv.id ? locationOf(inv, categoryOf(inv)) ?? '' : '', locAll: false,
    buyerName: inv.buyerName ?? '', buyerTaxId: inv.buyerTaxId ?? '', periodStart: inv.periodStart ?? '', periodEnd: inv.periodEnd ?? '',
    notInvoice: inv.status === 'not', approved: !!inv.approved };
  const field = (key, label, type = 'text') => h('label', {}, label, h('input', { type, value: f[key], step: type === 'number' ? '0.01' : null, oninput: (e) => { f[key] = e.target.value; } }));
  const close = () => { ui.dialog = null; render(); };
  const pick = (e) => { if (e.target.files[0]) useFile(e.target.files[0]); };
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
      note(inv.id ? 'נשמר.' : 'החשבונית נוספה.', 'ok');
    } catch (err) { d.saving = false; d.error = err.message; render(); }
  };
  return h('div', { class: 'overlay', onclick: (e) => { if (e.target.classList.contains('overlay')) close(); } },
    h('div', { class: 'dialog' },
      h('h2', {}, inv.id ? 'עריכת חשבונית' : 'הוספת חשבונית'),
      !inv.id ? h('div', { class: 'drop' },
        h('p', {}, 'צלם או בחר קובץ (תמונה או PDF), ואמלא את הפרטים אוטומטית. אפשר גם להקליד ידנית בלי קובץ.'),
        h('input', { type: 'file', accept: 'application/pdf,image/*', onchange: pick }),
        d.file ? h('p', { class: 'muted small' }, 'קובץ: ' + d.file.name) : null,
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
        inv.id && inv.source === 'manual' ? h('button', { class: 'danger', onclick: () => {
          if (!confirm('למחוק את החשבונית מהרשימה?')) return;
          data.invoices = data.invoices.filter((x) => x.id !== inv.id); save(); close();
        } }, 'מחיקה') : null)));
}

