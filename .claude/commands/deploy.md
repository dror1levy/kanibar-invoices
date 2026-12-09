---
description: Lint, bump the version, commit, push and confirm the live site serves it
---

Deploy the current working tree to https://dror1levy.github.io/kanibar-manager/.

Do this, stopping and reporting if any step fails:

1. Run the lint:
   `deno lint --rules-exclude=no-unused-vars,no-window,no-window-prefix,no-inner-declarations,prefer-const,no-empty,no-cond-assign,no-control-regex,no-explicit-any app.js auth.js const.js dialog.js dom.js income.js invoices.js panel.js read.js shell.js state.js store.js suppliers.js tabs.js widgets.js`
   Report the errors and stop if there are any. Don't show clean output.
2. If this change touches the UI and has not been tried in a browser yet, say so and stop.
   A push of an untested panel was blocked once. The local-serve routine is in CLAUDE.md.
3. `git status --short` to see what changed. Bump `?v=` in `index.html` for each of
   `app.js` / `style.css` that changed. If a module imported by `app.js` changed
   (`gmail.js`, `reader.js`, `whatsapp.js`, `config.js`, or a module split out of `app.js`),
   bump the `?v=` on its import line in `app.js` and bump `app.js` itself in `index.html`.
4. Commit with a message in the style of this repo's log: what the user now sees, in a
   sentence, not a list of files. End it with
   `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`.
5. Push to `master`. This publishes the live site, so a permission check may refuse it —
   ask the user and retry on their yes.
6. Poll `https://dror1levy.github.io/kanibar-manager/?x=$RANDOM` with curl until the new
   `?v=` shows (about a minute). Report the live version numbers.

$ARGUMENTS
