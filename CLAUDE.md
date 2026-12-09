# ניהול קניבר — working notes

A static ES-module PWA for the restaurant's invoices and suppliers. No build step.
What each part does and how the data is kept: `docs/SPEC.md`. File map: `README.md`.

## Hard rules

- Never rename `APP='kanibar-invoices'`, the Drive folder, the GCP project, or the
  localStorage keys `kanibar-state` and `kanibar-base`.
- Never put the owner's ID or personal name in code. They live in `data.business`, in Drive.
- Free Gemini (AI Studio) only — never Vertex, never paid billing. `reader.js` refuses
  paid-project keys on purpose; keep that check.
- `gcloud` only with `--account=info.kanibar@gmail.com --project=kanibar-invoices`.
- Never store bank details. The Gemini key stays in localStorage; never print a key.
- End commit messages with `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`.

## Deploy

A push to `master` publishes to <https://dror1levy.github.io/kanibar-manager/>.

1. `deno lint --rules-exclude=no-unused-vars,no-window,no-window-prefix,no-inner-declarations,prefer-const,no-empty,no-cond-assign,no-control-regex,no-explicit-any app.js auth.js const.js dialog.js dom.js income.js invoices.js panel.js read.js shell.js state.js store.js suppliers.js tabs.js widgets.js`
2. Bump `?v=` in `index.html` for whichever of `app.js` / `style.css` changed. A changed module
   needs its `?v=` bumped on every import line of it (a query is not inherited), and then
   `app.js` in `index.html` too, or a phone keeps the old copy.
3. Commit, push, then poll `https://dror1levy.github.io/kanibar-manager/?x=RANDOM`
   with curl until the new version shows (about a minute).

If a push is refused by a permission check, ask and retry on a yes.

## Test a UI change before pushing

Serve the folder:
`deno run --allow-net=127.0.0.1:8771 --allow-read=. jsr:@std/http/file-server --host 127.0.0.1 --port 8771 .`
(8765 is taken.) To get real data into the local copy: open the live site in a browser
with `?r=N` (it caches the old index), inject a button that `window.open`s the local copy
and `postMessage`s `localStorage['kanibar-state']` to it, click it, then store and reload
in the local tab. Without a token nothing saves to Drive. Afterwards clear the local
copy's localStorage and remove the injected button.

For pure logic, copy the functions out of their module into a Deno script and test them there —
faster and far cheaper than driving the UI.

## Working in this repo

- The page is split into modules — `README.md` has the table of which file holds what, and
  `app.js` is only the start. Open the one module the work is in; `suppliers.js` (~580 lines) and
  `panel.js` (~450) are the big ones, so there `grep -n` for the function and read that range.
  Never read `style.css` whole either.
- The shared state lives in `state.js` (`data`, `ui`, `base`): a module reads it by importing it.
  `render` and `afterSignIn` are also exported from there, but they are slots that `app.js` fills
  at startup, so that nothing below the page imports the page. Keep the imports a tree: a circle
  between modules is a bug, not a trade-off.
- Don't ask for the current version numbers here — this file goes stale. `git log` and
  `index.html` are the truth.

## Standing rules (always, every session — the user asked for these once, for good)

### Keep sessions short and split work yourself

The whole conversation is re-sent on every turn, so a long session costs several times
what the same work costs in a fresh one. The user will not remember to ask.

- When a request is a task of its own — it stands on nothing decided in this session, and
  a short brief would be enough to start it — start it as its own session instead of doing
  it here. Do not wait to be told.
- The same when the user piles a third or fourth unrelated task onto a session that has
  already finished one. Split it off, say so in one line, and carry on.
- Stay here for: corrections, follow-ups on what this session just did or found, questions,
  and anything a few tool calls settle.
- Everything a new session needs to know belongs in this file or in `docs/SPEC.md`, not in
  a hand-written brief. If a session had to be told something that is not written down here,
  write it down.

### Don't spend tokens for nothing

- Open the one module the work is in, not the lot: `README.md` says which file holds what. In
  `suppliers.js` and `panel.js`, the long ones, `grep -n` for the function and read that range.
  Never read `style.css` whole.
- Read parts of files with `sed -n '120,180p'`, not `cat`.
- Prefer `read_page` / `get_page_text` over screenshots when driving a browser — a
  screenshot costs about as much as 300 lines of code, and a test loop takes ten of them.
- For pure logic, copy the functions into a Deno script and test them there instead of
  driving the UI.
- Keep `git log` short (`--oneline -10`), and lint output to the errors.
- No subagent for a small job: it starts cold and rebuilds the context from scratch.
- Don't re-read a file that is already in the conversation, and don't re-derive what was
  settled earlier in it.

### Model — say so before starting, every time

The user wants to be told, and will not remember to ask. This is not advice to give when it
occurs to you: it is a check to run at the start of every task, before the first tool call.

- **A cheaper model fits this task** → say so in one line before doing anything, and wait.
  Don't start the work and mention it afterwards; by then the saving is gone. One line is
  enough: what the task is, which model it wants, and nothing else. No case for it, no
  apology, no paragraph about tokens.
- **The next task needs the stronger one back** → say that too, in the same one line, before
  starting. The user switches back; a session left on the cheap model doing architecture is
  the expensive mistake, not the saving.
- **Not sure** → stay on the stronger model and say nothing. A wrong guess downward costs
  more than the switch saves.

Which is which, in this repo:

| Sonnet is enough | Opus |
| --- | --- |
| Styling, layout, RTL, copy and wording | The Drive three-way merge (`mergeState`, `mergeInvoices`, `merge3`) |
| A fix in one known function | `reader.js`, the Gemini prompts and the extraction shape |
| Adding a column, a filter, a sort | The Gmail scan and delivery-note matching |
| Renames, moving code, mechanical refactors | Anything about invoice identity: duplicates, supplier keying, the checks |
| Reading code to answer a question | Designing a new tab or a data shape |
| Version bumps and deploys | A bug whose cause is not yet known |

The switch is the user's to make, not yours: say the line and let them. Don't call
`set_session_model` on their behalf.
