# ניהול קניבר: how it works

A single-page app (plain ES modules, no build) that keeps the restaurant's purchase documents and
turns them into expenses, supplier and product figures. `app.js` is only the start of the page; the
work is in the modules it loads, and the table in `README.md` says which file holds what.

## Tabs

| Tab | What it shows |
| --- | --- |
| סיכום לפי קטגוריה | Total expenses, VAT, documents by type, and expenses by category. Red flags (receipts with no tax invoice) as their own figure |
| הוצאות קבועות | Rent, electricity, water, municipal tax (ארנונה), phone, gas: month by month for each place, with missing months marked |
| כל החשבוניות | Every document, with filters (year, month, category, place, type, source, supplier, search). Each filter that leaves something out is colored. Only one filter list is open at a time |
| ספקים לפי חודש | Suppliers by month |
| הכנסות מפלטפורמות | Delivery platforms (Wolt, 10bis...): orders, fees and payouts, checked against the signed agreements |
| ספקים | One supplier: purchases, deliveries, delivery notes and how they match the monthly invoice, every order, and its products |
| מוצרים | Every supplier's products together, merged by the owner's names: a comparison of chosen products (quantity and price over time), then the products table. A click on a product shows it alone, in the same place |
| לבדיקה | Settings (the business's names and ID numbers, supplier names, agreements) and the documents that need a decision |

## Where documents come from

- **Gmail scan** (`scan`, `gmail.js`): emails after 15/05/2026 that look like invoices, receipts or
  platform reports. It takes attachments, or downloads the file behind an invoice link through the
  server function (`cloud/`). Each email is scanned once (`data.scanned`).
- **Delivery notes** (`fetchNotes`, `importNotes`): for a supplier who bills once a month, the
  notes in the mail from the same sender. Once fetched, every scan brings new ones
  (`data.noteSenders`).
- **Shared to the installed app** (`sw.js`, `takeShared`, `importQueue`, `whatsapp.js`): one or
  more files, or a WhatsApp chat export with its media. Files are read one at a time, and a closed
  page picks up where it stopped. Files that are not invoices are remembered (`data.seenFiles`) so
  they are not read again.
- **By hand**: a photo, a PDF or typed details.

Every document shows where it came from (mail, WhatsApp, shared, link, by hand).

## Reading

`reader.js` sends the file to Gemini through Google AI Studio with the owner's key (kept in
`localStorage` as `kanibar-gemini-key`). It returns supplier, tax ID, document type, number,
dates and billing period, totals, VAT, the customer, and the product lines
(`description, quantity, unit, unit_price, line_total, kind`). Reading is slow on purpose: one
file at a time, a few seconds apart, waiting a minute when the free quota says 429.

## Rules applied to every document (`view`)

- **Counted** unless it is excluded by the owner, a duplicate (same supplier, type and number, or
  same name, day and total), a receipt for a tax invoice already here, from before the activity
  started (01/06/2026), not addressed to the business (waiting for approval), a sales document of
  the business itself, or not an invoice.
- **Not counted, ever:** delivery notes and payment requests (`UNCOUNTED_TYPES`). The invoice
  that bills them counts.
- **Red flag:** a counted receipt with no tax invoice, so no VAT or income tax can be claimed.
  Municipal tax is exempt, and the owner can mark any other one as fine (`receiptOk`).

## Suppliers and products

- A product line's key is `supplier | normalized description`. The owner's name for it is in
  `data.productAlias`; giving two lines the same name merges them, at one supplier or across
  suppliers. "Not a product" (`data.productHidden`) leaves a line out. What was read is never
  changed.
- A product is a name and a unit: kg and units are never added together.
- Prices and amounts are shown with VAT, as paid (produce, which has none, as is).
- A tax invoice that a credit note of the same total cancels is left out, and so is the credit
  note. A partial credit stays in, as a minus.
- A monthly invoice that sums delivery notes gives its products through the notes, not twice. Notes
  with no prices take each product's price from the invoice that bills them (else the latest).
  The invoice is checked against its notes: by amount, or by units when the notes have no prices.

## Saved data

One JSON file in the restaurant's Drive, in the folder "קניבר - חשבוניות", found by its
`appProperties` (`app=kanibar-invoices`, `role=state`). A copy lives in `localStorage`
(`kanibar-state`); writes to Drive are debounced. The files themselves are stored in Drive, each
with its SHA-256 so the same file is never added twice.

| Field | What it holds |
| --- | --- |
| `invoices` | Every document: what was read, plus the owner's decisions (`excluded`, `approved`, `keep`, `manualDup`, `receiptOk`, category, place) |
| `business` | The business's names and ID numbers (only here, never in the code) |
| `supplierAlias`, `supplierCategory`, `supplierLocation` | The owner's short names and defaults for each supplier |
| `supplierTerms` | The main terms of each signed agreement (platform fees) |
| `productAlias`, `productHidden` | The owner's product names, and lines that are not products |
| `scanned`, `noteSenders`, `seenFiles`, `lastScan` | What the scans already went through |

To change data outside the page: fetch the state file from Drive, change it, upload it back
(`PATCH upload/drive/v3/files/{id}?uploadType=media`), set `localStorage['kanibar-state']` to the
same JSON, and reload.

## Deploying

Commit and push to `master`; GitHub Pages publishes in about a minute. Bump `?v=` in
`index.html` for every changed script or stylesheet, then check that the new `app.js?v=N` is
served before reloading. A module is loaded with its own `?v=` on the import line, and a query
is not inherited: when a module changes, bump it on every import of it, and bump `app.js` in
`index.html` as well, or a phone will keep the old copy.
