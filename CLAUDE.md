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

1. `deno lint --rules-exclude=no-unused-vars,no-window,no-window-prefix,no-inner-declarations,prefer-const,no-empty,no-cond-assign,no-control-regex,no-explicit-any app.js`
2. Bump `?v=` in `index.html` for whichever of `app.js` / `style.css` changed.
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

For pure logic, copy the functions out of `app.js` into a Deno script and test them there —
faster and far cheaper than driving the UI.

## Working in this repo

- `app.js` is ~3000 lines. Never read it whole: `grep -n` for the function and read that
  range. Same for `style.css`.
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

- `app.js` is ~3000 lines. `grep -n` for the function, then read that range. Never the
  whole file; the same for `style.css`.
- Read parts of files with `sed -n '120,180p'`, not `cat`.
- Prefer `read_page` / `get_page_text` over screenshots when driving a browser — a
  screenshot costs about as much as 300 lines of code, and a test loop takes ten of them.
- For pure logic, copy the functions into a Deno script and test them there instead of
  driving the UI.
- Keep `git log` short (`--oneline -10`), and lint output to the errors.
- No subagent for a small job: it starts cold and rebuilds the context from scratch.
- Don't re-read a file that is already in the conversation, and don't re-derive what was
  settled earlier in it.

### Model

Opus for design, architecture and anything touching the Drive merge or the reader.
Sonnet for routine edits, styling, copy and small fixes. This cannot be set from a file —
when a session opens on Opus and the task is plainly routine, say so in one line.
