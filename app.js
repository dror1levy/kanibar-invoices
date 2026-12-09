// Kanibar management (ניהול קניבר): the restaurant's invoices, suppliers and products in one page.
// Finds invoice emails in Gmail (and delivery notes, WhatsApp exports and files shared to the
// installed app), reads each one with Gemini (supplier, date, amounts, product lines), sorts them
// into categories, and shows expenses, platform income, suppliers and products over time.
// Everything is saved as one JSON file in the restaurant's Drive. APP in const.js stays
// 'kanibar-invoices': it is how the saved data is found in Drive.
//
// This file is the page's start: it signs in, wires the redraw to the shell, and listens for the
// clicks that belong to no one card. The rest is in the modules it loads — const.js (the names and
// lists), state.js (the data and the screen state), dom.js (elements and formatting), store.js
// (saving, Drive and the merge), auth.js, invoices.js (what an invoice is), read.js (Gemini, the
// Gmail scan), widgets.js, panel.js (the file panel), income.js, suppliers.js, tabs.js, dialog.js
// and shell.js (the page itself). README.md has the map.

import { AUTH, SCOPES } from './const.js?v=1';
import { CONFIG } from './config.js?v=3';
import { closeViewer } from './panel.js?v=1';
import { lastLocalSave, loadDrive, pendingSave, saveFails } from './store.js?v=1';
import { note, render, tokenFresh, ui, wire } from './state.js?v=1';
import { takeShared, waitingImport } from './dialog.js?v=1';
import { drawPage } from './shell.js?v=1';

async function afterSignIn() {
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: 'Bearer ' + ui.token } });
  if (r.status === 401) { ui.stale = true; return render(); }
  ui.email = (await r.json()).emailAddress ?? '';
  if (CONFIG.expectedEmail && ui.email.toLowerCase() !== CONFIG.expectedEmail) note(`מחובר כ-${ui.email}, לא כ-${CONFIG.expectedEmail}. מומלץ להתנתק ולהתחבר עם המייל של המסעדה.`);
  await loadDrive();
  render();
  takeShared().catch((e) => note(e.message));
}

// From here on a redraw anywhere in the page draws this page, and a sign-in anywhere runs the above.
wire(drawPage, afterSignIn);

// Every minute, while the page is in front and nothing here waits to be saved: the data in Drive again, to show what
// another device added (and its import's progress). Only with a fresh token: a popup never opens by itself.
// A newer version of the site: the page loads it when nothing would be lost (an import goes on by itself after it).
const VERSION = new URL(import.meta.url).searchParams.get('v');
setInterval(async () => {
  if (document.hidden || !VERSION) return;
  try {
    const v = /app\.js\?v=(\d+)/.exec(await (await fetch('./?u=' + Date.now(), { cache: 'no-store' })).text())?.[1];
    if (v && +v > +VERSION && !ui.dialog && !pendingSave && !saveFails && (!ui.busy || ui.busy.import)) location.reload();
  } catch { /* offline */ }
}, 120000);
setInterval(() => {
  // The hour of the sign-in ran out while the page was open: the next click anywhere renews it (and reads Drive).
  if (ui.token && !ui.stale && !tokenFresh() && !ui.busy) { ui.stale = true; render(); return; }
  if (document.hidden || !ui.token || ui.stale || !tokenFresh() || ui.busy || ui.dialog || ui.viewer?.editing || pendingSave || Date.now() - lastLocalSave < 15000) return;
  loadDrive().then(render).catch(() => {});
}, 60000);

// ------------------------------------------------------------------------------------------------
// Start

// The file panel closes on a click on an empty spot only: not on a control (a field, a button, a menu), and a click
// on another row swaps the file instead.
// The add menu closes on a click elsewhere.
document.addEventListener('click', (e) => { document.querySelectorAll('details.add-menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }); });
document.addEventListener('click', (e) => {
  if (!ui.viewer || e.target.closest?.('.viewer, .compare, [data-file], .overlay, input, select, textarea, button, a, label, summary, .multi')) return;
  closeViewer();
});
window.addEventListener('beforeunload', (e) => { if (ui.busy) { e.preventDefault(); e.returnValue = ''; } });
(async () => {
  render();
  try {
    const a = JSON.parse(localStorage.getItem(AUTH) || 'null');
    if (a && a.scopes === SCOPES) { ui.token = a.token; ui.email ||= CONFIG.expectedEmail; if (a.until > Date.now()) await afterSignIn(); else { ui.stale = true; await waitingImport(); } }
  } catch (e) { note(e.message); }
  render();
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// One floating tooltip for the marks that say where a value came from: placed by the page, so a scrolling card never cuts it.
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest?.('[data-tip]');
  document.getElementById('tip')?.remove();
  if (!el) return;
  const tip = Object.assign(document.createElement('div'), { id: 'tip', textContent: el.dataset.tip });
  document.body.append(tip);
  const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
  tip.style.left = Math.max(6, Math.min(innerWidth - t.width - 6, r.left + r.width / 2 - t.width / 2)) + 'px';
  tip.style.top = (r.top - t.height - 6 < 6 ? r.bottom + 6 : r.top - t.height - 6) + 'px';
});

