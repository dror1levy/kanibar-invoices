// Reads a WhatsApp chat export in the browser: the .zip WhatsApp makes ("Export chat" with media), or its files shared
// one by one. No library: the zip's own directory, and the browser's own inflate (DecompressionStream).

const MEDIA = /\.(pdf|jpe?g|png|heic|heif)$/i;
// Files picked by hand, not pulled out of a chat: a sticker or a small image is there because it was chosen.
const PICKED = /\.(pdf|jpe?g|png|heic|heif|webp)$/i;

/** The files in a zip: [{name, size, read() → bytes}]. */
export async function unzip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('הקובץ ששותף אינו ZIP תקין');
  let count = dv.getUint16(eocd + 10, true), cd = dv.getUint32(eocd + 16, true);
  // A big export: the zip64 directory.
  if ((cd === 0xffffffff || count === 0xffff) && eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
    const z = Number(dv.getBigUint64(eocd - 12, true));
    count = Number(dv.getBigUint64(z + 32, true)); cd = Number(dv.getBigUint64(z + 48, true));
  }
  const text = new TextDecoder();
  const out = [];
  for (let n = 0, p = cd; n < count && dv.getUint32(p, true) === 0x02014b50; n++) {
    const method = dv.getUint16(p + 10, true), csize0 = dv.getUint32(p + 20, true), size0 = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    let local = dv.getUint32(p + 42, true), csize = csize0, size = size0;
    const name = text.decode(buf.subarray(p + 46, p + 46 + nameLen));
    for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end; e += 4 + dv.getUint16(e + 2, true)) {
      if (dv.getUint16(e, true) !== 1) continue;
      let q = e + 4;
      if (size0 === 0xffffffff) { size = Number(dv.getBigUint64(q, true)); q += 8; }
      if (csize0 === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
      if (local === 0xffffffff) local = Number(dv.getBigUint64(q, true));
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const at = local, length = csize;
    out.push({ name: name.split('/').pop(), size, read: async () => {
      const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
      const data = buf.subarray(start, start + length);
      if (method === 0) return data.slice();
      if (method !== 8) throw new Error('דחיסה לא נתמכת בקובץ ' + name);
      return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    } });
  }
  return out;
}

/** The chat's name from its file name ("WhatsApp Chat with X.txt", "צ'אט WhatsApp עם X.zip"). */
export function chatName(fileName) {
  return String(fileName ?? '').replace(/\.(txt|zip)$/i, '').replace(/^(WhatsApp Chat( with|\s*-)?|צ.?אט (של )?WhatsApp( עם)?|_chat)\s*/i, '').trim() || null;
}

/** Each attached file's message in the chat's text: file name → {date (YYYY-MM-DD), time, sender, caption}. Android
 *  ("23/11/2026, 14:05 - דני: IMG-20261123-WA0001.jpg (הקובץ מצורף)") and iPhone ("[23/11/2026, 14:05:12] דני:
 *  <attached: 00000012-PHOTO-....jpg>"); dates day first, as an Israeli phone writes them. */
export function chatIndex(chat) {
  const map = new Map();
  const lines = String(chat ?? '').replace(/[‎‏‪-‮]/g, '').split(/\r?\n/);
  const head = /^\[?(\d{1,2})[./-](\d{1,2})[./-](\d{2,4}),?\s+(\d{1,2}:\d{2})(?::\d{2})?(?:\s*[AaPp]\.?[Mm]\.?)?\]?\s*(?:-\s*)?([^:]+?):\s*(.*)$/;
  for (let n = 0; n < lines.length; n++) {
    const m = head.exec(lines[n]);
    if (!m) continue;
    const [, d, mo, y, time, sender, rest] = m;
    const file = /([\w\-. ()א-ת]+\.(?:pdf|jpe?g|png|heic|heif|webp))/i.exec(rest)?.[1]?.trim();
    if (!file) continue;
    const year = y.length === 2 ? '20' + y : y;
    // A caption: written on the same line after the file, or the next line that is not a new message.
    const after = rest.slice(rest.indexOf(file) + file.length).replace(/^[\s>]*(\((?:file attached|הקובץ מצורף|קובץ מצורף)\))?\s*/i, '').trim();
    const caption = after || (lines[n + 1] && !head.test(lines[n + 1]) ? lines[n + 1].trim() : '');
    map.set(file, { date: `${year}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`, time, sender: sender.trim(), caption: caption.slice(0, 200) || null });
  }
  return map;
}

/** The date in a WhatsApp media file's name (IMG-20261123-WA0001.jpg, 00000012-PHOTO-2026-11-23-14-05-12.jpg). */
export function nameDate(fileName) {
  const m = /(20\d{2})-?(\d{2})-?(\d{2})/.exec(fileName ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** A file worth reading as an invoice: a PDF, or a photo that is not a sticker and not a tiny one. `strict` is for a
 *  chat's media, where most files are not invoices; a file picked by hand only has to be a PDF or an image. */
export const isCandidate = (name, size, strict = true) => size <= 15 * 1024 * 1024 && (strict
  ? MEDIA.test(name) && !/^STK-/i.test(name) && (/\.pdf$/i.test(name) || size >= 20 * 1024)
  : PICKED.test(name));
export const isZip = (f) => /\.zip$/i.test(f.name) || /zip/.test(f.type);
export const isText = (f) => /\.txt$/i.test(f.name) || f.type === 'text/plain';
