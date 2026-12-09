// Signing in with Google and keeping the token fresh.
import { AUTH, SCOPES } from './const.js?v=1';
import { CONFIG } from './config.js?v=3';
import { afterSignIn, render, tokenFresh, ui } from './state.js?v=1';
import { pendingSave, savePending } from './store.js?v=1';

// ------------------------------------------------------------------------------------------------
// Google sign-in

export let tokenClient = null;
export function signIn(silent = false) {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) return reject(new Error('Google עדיין לא נטען, נסה שוב בעוד רגע'));
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CONFIG.clientId, scope: SCOPES,
      // Always the restaurant's account, so Google does not ask which account each time.
      login_hint: CONFIG.expectedEmail || ui.email || undefined,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...SCOPES.split(' '))) return reject(new Error('צריך לאשר גם קריאת מיילים וגם Drive'));
        ui.token = r.access_token;
        localStorage.setItem(AUTH, JSON.stringify({ token: r.access_token, scopes: SCOPES, until: Date.now() + (+r.expires_in || 3600) * 1000 - 60000 }));
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new Error(e.message || e.type || 'ההתחברות בוטלה')),
    });
    tokenClient.requestAccessToken(silent ? { prompt: '' } : {});
  });
}
export let renewing = null;
export function renew() {
  renewing ??= signIn(true).catch(() => { throw new Error('פג תוקף ההתחברות ל-Google. התחבר שוב.'); }).then(async (t) => {
    // Opened with an old token: now the data in Drive, and what was shared to the app, as on a fresh sign-in.
    if (ui.stale) { ui.stale = false; await afterSignIn(); }
    savePending();
    return t;
  }).finally(() => { renewing = null; });
  return renewing;
}
// Signed in before, the page stays signed in (as on the other site): Google's token lasts an hour, and the next click
// after it renews it quietly (Google's window only flashes; a popup needs a click, so it never opens by itself).
document.addEventListener('click', () => { if (ui.token && (ui.stale || pendingSave) && !tokenFresh() && !renewing) renew().then(render).catch(() => {}); }, true);
export async function withToken(fn) {
  if (!tokenFresh()) await renew();
  try { return await fn(); }
  catch (e) { if (!/\b401\b|פג תוקף/.test(e.message)) throw e; await renew(); return fn(); }
}
