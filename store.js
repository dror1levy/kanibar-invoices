// Saving: localStorage, the Drive folder, and the three-way merge against what Drive last held.
import { APP, DRIVE, LOCAL, UPLOAD } from './const.js?v=1';
import { base, data, empty, invBody, note, render, same, setBase, setData, stable, stampTouched, tokenFresh, ui } from './state.js?v=1';

export let driveFileId = null, folderId = null, saveTimer = null;

export let pendingSave = false, lastLocalSave = 0;
export let savedAt = 0; // bumped on every save, so what is derived from the invoices is worked out again
export function save(toDrive = true) {
  savedAt++;
  if (toDrive) { lastLocalSave = Date.now(); stampTouched(); }
  localStorage.setItem(LOCAL, JSON.stringify(data));
  if (!toDrive || !ui.token) return;
  // The token ran out: the copy here is kept, and Drive gets it right after the next click renews the token.
  if (ui.stale || !tokenFresh()) { pendingSave = true; return; }
  clearTimeout(saveTimer); saveTimer = setTimeout(() => saveDrive().then(() => { saveFails = 0; }).catch(saveFailed), 1500);
}
// A failed save (no network for a moment, the phone's screen off) is tried again quietly; only a lasting failure is said.
export let saveFails = 0;
export function saveFailed(e) {
  saveFails++;
  if (saveFails >= 4) note('השמירה ב-Drive נכשלה כמה פעמים: ' + e.message + '. השינויים שמורים כאן וישמרו כשהחיבור יחזור.');
  clearTimeout(saveTimer); saveTimer = setTimeout(() => save(), Math.min(60000, 5000 * saveFails));
}
window.addEventListener('online', () => { if (saveFails) save(); });

// ------------------------------------------------------------------------------------------------
// Drive: one folder with the state file and the files added by hand

export async function drive(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: 'Bearer ' + ui.token, ...(init.headers ?? {}) } });
  if (r.status === 401) { ui.stale = true; throw new Error('פג תוקף ההתחברות, התחבר שוב'); }
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  return r.status === 204 ? null : r.json();
}
export async function folder() {
  if (folderId) return folderId;
  const q = `mimeType='application/vnd.google-apps.folder' and appProperties has { key='app' and value='${APP}' } and trashed=false`;
  folderId = (await drive(`${DRIVE}?q=${encodeURIComponent(q)}&fields=files(id)`)).files?.[0]?.id;
  folderId ??= (await drive(`${DRIVE}?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'קניבר - חשבוניות', mimeType: 'application/vnd.google-apps.folder', appProperties: { app: APP } }) })).id;
  return folderId;
}
export async function uploadFile(name, type, bytes, props) {
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name, parents: [await folder()], appProperties: { app: APP, ...props } })], { type: 'application/json' }));
  form.append('file', new Blob([bytes], { type }));
  return (await drive(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', body: form })).id;
}
export async function loadDrive() {
  const q = `appProperties has { key='app' and value='${APP}' } and appProperties has { key='role' and value='state' } and trashed=false`;
  const f = (await drive(`${DRIVE}?q=${encodeURIComponent(q)}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc`)).files?.[0];
  if (!f) return;
  driveFileId = f.id;
  const remote = await drive(`${DRIVE}/${f.id}?alt=media`);
  const merged = mergeState(remote);
  const mine = stable(merged);
  if (mine !== stable(data)) { setData(merged); save(false); }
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
export function mergeState(remote) {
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
export function mergeInvoices(b, l, r) {
  const [mb, ml, mr] = [b, l, r].map((list) => new Map(list.map((i) => [i.id, i])));
  const out = [];
  for (const id of new Set([...mr.keys(), ...ml.keys()])) {
    const [was, here, there] = [mb.get(id), ml.get(id), mr.get(id)];
    const changedHere = !same(invBody(here), invBody(was)), changedThere = !same(invBody(there), invBody(was));
    // Gone on one side is a deletion that side made, and it stands unless the other side changed the invoice.
    const pick = !changedHere ? there : !changedThere ? here : (here?.touched ?? 0) >= (there?.touched ?? 0) ? here : there;
    if (pick) out.push(pick);
  }
  return out;
}
/** The settings, key by key: what changed here wins over what did not, and what Drive changed comes along. */
export function merge3(was, here, there) {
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
export async function saveDrive() {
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

/** The save that waited for the token, now that the token is fresh again. */
export function savePending() {
  if (!pendingSave) return;
  pendingSave = false;
  save();
}

