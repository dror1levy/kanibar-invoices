# ניהול קניבר: how it works

A single-page app (plain ES modules, no build) that keeps the restaurant's purchase documents and
turns them into expenses, supplier and product figures. Everything below is in `app.js` unless
another file is named.

## Tabs

| Tab | What it shows |
| --- | --- |
| סיכום לפי קטגוריה | For the report picked in the invoices tab (see Reports below): total expenses, VAT, documents by type, and expenses by category. Red flags (receipts with no tax invoice) as their own figure |
| הוצאות קבועות | Rent, electricity, water, municipal tax (ארנונה), phone, gas: month by month for each place, with missing months marked |
| כל החשבוניות | Every document of one two-month report (the report picker, see Reports below), with filters (category, place, type, source, supplier, search). Each filter that leaves something out is colored. Only one filter list is open at a time. Sub-tabs: טופלו, לבדיקה, לא נספרו, and נמחקו (only once something was deleted) |
| ספקים לפי חודש | Suppliers by month |
| הכנסות מפלטפורמות | Delivery platforms (Wolt, 10bis...): orders, fees and payouts, checked against the signed agreements |
| ספקים | One supplier: purchases, deliveries, delivery notes and how they match the monthly invoice, every order, and its products |
| מוצרים | Every supplier's products together, merged by the owner's names: a comparison of chosen products (quantity and price over time), then the products table. A click on a product shows it alone, in the same place |
| בשר ועוף | A POS items report (דוח פריטים, xlsx) uploaded here, turned into kilos sold by the owner's grams per dish (`meat.js`), against the kilos bought in the same dates. See Meat below |
| לבדיקה | Settings (the business's names and ID numbers, supplier names, agreements) and the documents that need a decision |

## Reports

The accountant gets a report every two months: Jan-Feb, Mar-Apr, May-Jun, Jul-Aug, Sep-Oct, Nov-Dec. A
report is named by its first month (`2026-11` is Nov-Dec 2026). An invoice belongs to the report of the two
calendar months it was added in (`invoices[].added`: uploaded, scanned or imported), unless the owner put it in
another one in the invoice panel (row דיווח); then `invoices[].report` holds that report. One with no `added` goes
by its date. The date is never changed. Nothing was reported before the first report, `FIRST_REPORT` (`2026-11`),
so an invoice added earlier goes into it by itself (`reportOf` in app.js).

An invoice whose date is outside its report's two months is marked: "מחוץ לתקופה" beside the date in the list, a
warning under the report row in its panel, and a line in the message after a manual add, a scan or an import.

The invoices tab (טופלו) and the summary show one report, picked at the top: by default the one being prepared,
which is the report two weeks ago fell in (so in the first half of January it is still Nov-Dec), with steps to
the reports before and after, and "all reports". The CSV export has the report as a column. The other tabs keep the year and month filters.

**חבילה לרואה חשבון** (button by the export, on one report): a box with the report's counts (documents counted,
how many are dated outside it, how many still wait in לבדיקה, and what is not counted, by reason) and a button that
makes or updates a Drive folder `דיווח 2026-11 (נובמבר-דצמבר 2026)` inside the app's folder. It holds a copy of every
counted document that has a file, and `רשימת מסמכים - דיווח ….csv`: every document of the report with the export's
columns plus status, outside-the-period, and the copy's name. Copies, not shortcuts: a shortcut does not share its
file, and a document found in Gmail has no Drive file. The folder carries appProperties `pkg=kanibar-invoices`,
`report=<r>` (never `app`, so `folder()` cannot pick it); each copy `kind=doc`, `inv=<invoice id>`; the list
`kind=index`. Running it again reuses the folder: missing copies are added, ones no longer counted go to the trash,
names are updated, the list is overwritten.

**שיתוף התיקייה** (same box): an email field, filled with the accountant's address from Settings
(`data.business.accountantEmail`, in Drive only; an edit in the box is for that send only), and a button. After a
confirm naming the address and the folder it creates or updates the folder, then adds a view-only (`reader`)
permission through the Drive `permissions` endpoint (the `drive.file` scope covers it), with Drive's own
notification email. Invalid or empty addresses are refused; if some documents failed to copy it asks again before
sharing. The box shows who the folder is shared with, read from Drive's `permissions` each time it is opened (so shares made
or removed in Drive show too). Removing a share is done in Drive.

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

For delivery-platform documents it also returns `platform_lines` (`label, category, amount`): a short Hebrew
summary of the document, no campaign codes or ids (`platlines.js`). Stored as `platLines`, stamped `platV`.
When the shape or prompt changes, bump `PLAT_V`: the platforms tab then offers "read platform documents
again" (`readItemsAll`, one at a time). New documents are always read in the current shape.

## Rules applied to every document (`view`)

- **Counted** unless it is excluded by the owner, a duplicate (same supplier, type and number, or
  same name, day and total), a receipt for a tax invoice already here, from before the activity
  started (01/06/2026), not addressed to the business (waiting for approval), a sales document of
  the business itself, or not an invoice.
- **Not counted, ever:** delivery notes and payment requests (`UNCOUNTED_TYPES`). The invoice
  that bills them counts.
- **Red flag:** a counted receipt with no tax invoice, so no VAT or income tax can be claimed.
  Municipal tax is exempt, and the owner can mark any other one as fine (`receiptOk`).

## Deleting a document

"מחק חשבונית" (in the file panel and in the edit form, after a confirm) is a soft delete: the invoice
stays in `invoices` with `deleted` (the time, ms) and moves to the נמחקו sub-tab, where "שחזר" removes
the field. `live()` is every invoice without `deleted`; `view()` and everything built on it (lists,
totals, checks, duplicates, supplier keys and counts, learned categories) sees only those. The scans
deliberately look at all of `invoices`, deleted included: the Gmail `emailId` check, the file SHA-256
(`knownHashes`, `known` in the WhatsApp `importQueue`) and `sameDoc`, so a deleted document is never
imported again. In the Drive merge, a delete on one side wins over a mere edit on the other, whichever is
newer, so an older copy on another device does not bring it back; a restore against an edit goes by the
newer `touched`.

## Meat (בשר ועוף)

- **Sold.** The items report from the POS is read in the browser (`xlsxRows` in `meat.js`, with `unzip` from
  `whatsapp.js`): its date range from the header, and per row the name, categories, the combo column and
  "כמות שנמכרו". Each dish goes through the owner's rules (`RULES` in `meat.js`, first match wins): burgers by patty
  count and weight (90 / 220 / 330 g; a weight in the name wins; combos 1-4 patties, delivery combos and the system
  pair combo included), chicken breast grams per dish, other beef only when its weight is known. The combo burgers
  listed again as items ("המבורגר קומבו", "… 2/3/4") are skipped, and the tab checks they equal the restaurant
  combos' patties. Lamb is in the patty counts but not in beef. No waste is added.
- **Not known.** A food dish no rule knows, or meat with no weight, is listed apart and never guessed; the owner
  sets what it holds and grams per dish there (`data.dishRules`), kept for later reports. These win over `RULES`.
- **Bought.** The same product lines as a supplier's page (`purchaseLines`: notes instead of the monthly invoice,
  credits set off), dated within the report's range. Each product is burger beef, other beef, lamb, chicken breast
  or not counted: the owner's choice (`data.meatProducts`) or a guess by whole words of its name (marked as a guess).
  A product bought by the unit counts once its kilos per unit are given.
- **Gap** = bought − sold, in kg, as a share of bought, and in ₪ at the average price per kg bought.
- **Ignored dishes.** `IGNORED` in `meat.js` (שיפודי אנטריקוט, צ'וריסוס, קנטקי) are dropped from the sold side
  as if the report did not list them: not counted, not listed, not asked about.
- **Buns (לחמניות).** Bought: the products of the bakery אלפראן (`BAKERY` in `app.js`, matched on the supplier's
  name; these are left out of the meat tables), through the same `purchaseLines`, by kind: mini, large, ciabatta. The
  kind is the owner's choice (`data.bunProducts`, by product id: `kind`, and `per` = buns in one unit) or a guess by
  name (`bunGuess`: מיני → mini, ג'בטה/גאבטה → ciabatta, בורגר/לחמני… → large; marked as a guess). A pack counts its buns:
  from its name ("10 יח'", `bunsPerPack`), else the owner's number, else 1 for a unit product. Sold (`bunsSold`): one bun
  per patty, mini for 90 g and large for 220/330 g (lamb included, combos one per patty); one ciabatta per sandwich
  (כריך…); one large per schnitzel burger and per Veggie burger. Burger or sandwich dishes with no bun rule are listed
  apart, never guessed. Gap = bought − sold.

## Suppliers and products

- A product line's key is `supplier | normalized description`. The owner's name for it is in
  `data.productAlias`; giving two lines the same name merges them, at one supplier or across
  suppliers. "Not a product" (`data.productHidden`) leaves a line out of the products, prices and
  charts, now and in that supplier's later invoices with the same wording. It is set from the
  products table (ticked rows), from a product's page (one name or all of them) or from the names
  list, and undone in the folded "לא מוצרים" list. It never touches an invoice's totals, and the
  delivery-note check by units still counts the line. What was read is never changed.
- A click on a product (its row, its chip or its point in the chart) opens its details in a row under
  its row in the products table: the names it merges, the invoices each was read in, and every
  purchase. The comparison above shows its charts and numbers. A second click closes it.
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
| `invoices` | Every document: what was read, plus the owner's decisions (`excluded`, `approved`, `keep`, `manualDup`, `receiptOk`, category, place, `report`: the two-month report it was moved to, absent when it goes by when it was added), and `deleted` (time) for one in the deleted list |
| `business` | The business's names and ID numbers (only here, never in the code) |
| `supplierAlias`, `supplierCategory`, `supplierLocation` | The owner's short names and defaults for each supplier |. `supplierCategory` is filled by itself: the first category set by hand on a supplier's invoice becomes its default, and the settings button "למד קטגוריות מחשבוניות שטופלו" fills it from past invoices (most common hand-set category, ties skipped, never overwrites)
| `supplierTerms` | The main terms of each signed agreement (platform fees) |
| `productAlias`, `productHidden` | The owner's product names, and lines that are not products |
| `salesReports`, `dishRules`, `meatProducts` | The meat tab: the uploaded items reports (by `from_to_branch`, rows only), the owner's grams for dishes the rules do not know (by `dishKey`), and what each bought product counts as (by product id: `kind`, and `kgPer` for one sold by the unit) |
| `bunProducts` | The bakery's products: what each counts as (`mini`/`large`/`ciabatta`/`none`) and `per`, buns in one unit |
| `scanned`, `noteSenders`, `seenFiles`, `lastScan` | What the scans already went through |

To change data outside the page: fetch the state file from Drive, change it, upload it back
(`PATCH upload/drive/v3/files/{id}?uploadType=media`), set `localStorage['kanibar-state']` to the
same JSON, and reload.

## Deploying

Commit and push to `master`; GitHub Pages publishes in about a minute. Bump `?v=` in
`index.html` for every changed script or stylesheet, then check that the new `app.js?v=N` is
served before reloading.
