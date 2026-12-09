# ניהול קניבר (Kanibar management)

A web app for the Kanibar restaurant: every invoice, supplier and product in one place.
It runs entirely in the browser (and as an installed app on Android), signed in with the
restaurant's Google account. See [docs/SPEC.md](docs/SPEC.md) for what each part does and how
the data is kept.

**Live:** <https://dror1levy.github.io/kanibar-manager/>. A push to `master` publishes it
(GitHub Pages).

## What it does

- **Collects invoices** from Gmail (attachments, and links to invoices that the server function
  downloads), from delivery notes in the mail, from WhatsApp chat exports and files shared to the
  installed app, and from photos, PDFs or typed entries added by hand.
- **Reads each document** with Gemini (Google AI Studio, free tier): supplier, date, number,
  amounts, VAT and the product lines.
- **Sorts and checks**: categories, duplicates, receipts for invoices already there, documents not
  addressed to the business, and red flags (a receipt with no tax invoice).
- **Shows**: expenses by category, fixed monthly expenses, suppliers by month, delivery platforms'
  income and fees, and suppliers and products over time (quantities, prices, comparisons).
- **Exports** the counted invoices to CSV for the accountant.

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `style.css` | The page and its styles |
| `app.js` | The start: signs in, wires the redraw, the listeners that belong to no one card |
| `const.js` | The names, addresses and lists that never change |
| `state.js` | The data and the screen state, and what the page is wired to at startup |
| `dom.js` | Making elements, formatting, and the small shared bits of layout |
| `store.js` | Saving: localStorage, the Drive folder, the three-way merge |
| `auth.js` | Signing in with Google and keeping the token fresh |
| `invoices.js` | What an invoice is: supplier key, category, checks, the list, the product lines |
| `read.js` | Reading files with Gemini, the Gmail scan, the delivery notes |
| `widgets.js` | The shared controls: a field edited in place, the supplier box, chips, the filter lists |
| `panel.js` | The file panel and the compare view |
| `income.js` | The delivery platforms' income and fees |
| `suppliers.js` | The suppliers and products tabs |
| `tabs.js` | The summary, the invoices, the fixed expenses, the checks, the settings |
| `dialog.js` | Adding an invoice by hand, and the files shared or imported into the app |
| `shell.js` | The page itself: header, filters, progress, which tab is drawn |
| `gmail.js` | Gmail search and attachment/link handling |
| `reader.js` | Reading a document with Gemini (AI Studio key kept in the browser only) |
| `whatsapp.js` | Unzipping a WhatsApp chat export and matching files to messages |
| `config.js` | The Google OAuth client ID and the server function's address (public by design) |
| `sw.js`, `manifest.webmanifest` | The installed app and the Android share target |
| `cloud/` | The server function that downloads invoices from email links |
| `docs/SPEC.md` | How it works and how the data is kept |

## Running it

There is no build step. Open the live address, or serve the folder locally:

```powershell
deno run -A jsr:@std/http/file-server .
```

Google sign-in only works from an origin listed in the OAuth client
(`https://dror1levy.github.io`, plus any local origin added there).

### Checks before a commit

```powershell
deno lint --rules-exclude=no-unused-vars,no-window,no-window-prefix,no-inner-declarations,prefer-const,no-empty,no-cond-assign,no-control-regex,no-explicit-any app.js auth.js const.js dialog.js dom.js income.js invoices.js panel.js read.js shell.js state.js store.js suppliers.js tabs.js widgets.js
```

When `app.js` or `style.css` changes, bump its `?v=` in `index.html`. A module is imported with its
own `?v=`, and a query is not inherited: when a module changes, bump it on every import of it and
bump `app.js` in `index.html` too, so phones load the new version.

## Google Cloud

The restaurant's own project is `kanibar-invoices`, under `info.kanibar@gmail.com`. Always pass
both when using `gcloud`:

```powershell
gcloud functions list --account=info.kanibar@gmail.com --project=kanibar-invoices
```

- **OAuth client (web):** origin `https://dror1levy.github.io`, scopes Gmail read-only and
  Drive `drive.file` (the app sees only files it created).
- **Server function `fetchInvoiceLink`** (`cloud/index.js`): downloads an invoice from a link in
  an email. It accepts only the owner's sign-in token issued to the page's client, and fetches
  only public addresses. Environment: `CLIENT_ID`, `ORIGINS`.
- **No paid services.** Reading uses AI Studio's free tier with a key the owner pastes into the
  page (kept in the browser's storage, never in the code). Vertex AI is not used.

## Privacy

- The business's ID numbers and the owner's name are never in the code: they are kept in the
  saved data in Drive (`business`), set on the "לבדיקה" tab.
- Bank account details are not stored.
- The saved data is one JSON file in the restaurant's Drive, found by its `appProperties`
  (`app=kanibar-invoices`, `role=state`), with a copy in the browser's `localStorage`.
