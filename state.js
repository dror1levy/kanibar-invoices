// The data and the screen state, and what the page below is wired to at startup.
import { AUTH, BASE, LOCAL } from './const.js?v=1';

// ------------------------------------------------------------------------------------------------
// State

export const empty = () => ({ version: 1, invoices: [], scanned: {}, supplierCategory: {}, supplierLocation: {}, lastScan: 0 });
export let data = load();
export const ui = { tab: 'summary', f: {}, search: '', token: null, email: '', busy: null, message: null, dialog: null };
export function load() {
  try { return { ...empty(), ...JSON.parse(localStorage.getItem(LOCAL) || '{}') }; } catch { return empty(); }
}
// What Drive held at the last sync. Everything that changed here since is what this computer has to say;
// the rest Drive may have changed meanwhile (the phone), and that comes along.
export let base = (() => { try { return JSON.parse(localStorage.getItem(BASE) || 'null'); } catch { return null; } })();
export function setBase(d) { base = d; try { localStorage.setItem(BASE, JSON.stringify(d)); } catch { /* no room: the next sync keeps whichever copy is fuller */ } }
export const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// The same two states written the same way, so that a merge which only reordered the keys does not look like a change.
export const stable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
/** An invoice without the stamp that only says when it last changed. */
export const invBody = (i) => { if (!i) return null; const { touched: _t, ...rest } = i; return rest; };
/** Marks every invoice that changed here since the last sync, so a merge can tell whose edit is the newer one. */
export function stampTouched() {
  if (!base) return;
  const was = new Map((base.invoices ?? []).map((i) => [i.id, invBody(i)]));
  const now = Date.now();
  for (const i of data.invoices) if (!same(invBody(i), was.get(i.id))) i.touched = now;
}
export const note = (text, kind = 'error') => { ui.message = { text, kind }; render(); };
// This device's own id, kept in the browser, to tell its own import (one it will go on with) apart from another device's.
export const SESSION = localStorage.getItem('kanibar-device') || (() => { const id = Math.random().toString(36).slice(2); localStorage.setItem('kanibar-device', id); return id; })();
// The Google token lasts an hour. Renew it quietly when it ran out, or when Google says 401 anyway.
export const tokenFresh = () => { try { const a = JSON.parse(localStorage.getItem(AUTH) || 'null'); return !!a && a.token === ui.token && a.until > Date.now(); } catch { return false; } };
// ------------------------------------------------------------------------------------------------
// Wiring

// The page is drawn by shell.js and set up by app.js, and the parts below the page must not import
// either of them: that would close a circle of imports. app.js puts both here when it starts, and
// everything else asks for a redraw, or for the work that follows a sign-in, through these two.
export let render = () => {};
export let afterSignIn = async () => {};
export const wire = (drawPage, signedIn) => { render = drawPage; afterSignIn = signedIn; };
/** The merge made one state out of the copy here and the copy in Drive: from now on that is the data. */
export const setData = (d) => { data = d; };

