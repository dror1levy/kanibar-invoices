// The names, addresses and lists that never change.

export const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/cloud-platform';
export const APP = 'kanibar-invoices';
export const LOCAL = 'kanibar-state';
// The copy Drive last had, kept to tell, when the phone and the computer both worked, which side changed what.
export const BASE = 'kanibar-base';
export const AUTH = 'kanibar-auth';
export const DRIVE = 'https://www.googleapis.com/drive/v3/files';
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
// From two weeks before the activity started: a June bill or rent may be emailed a little early.
export const QUERY = '{חשבונית invoice קבלה receipt "חשבון תקופתי" filename:pdf "הדוח החודשי" "דוח חודשי" "monthly report"} after:2026/05/15 -in:sent -in:drafts -in:chats';
export const SKIP_WORDS = ['תעודת משלוח', 'delivery note', 'הצעת מחיר', 'quote', 'order confirmation', 'אישור הזמנה'];
export const TAX_WORDS = ['חשבונית', 'invoice', 'קבלה', 'receipt'];
// A delivery platform's monthly report: its file (or the link to it) tells the orders and the cash part.
export const REPORT_WORDS = ['הדוח החודשי', 'דוח חודשי', 'monthly report'];
export const MAX_BYTES = 15 * 1024 * 1024;
export const MONTHS = ['ינו', 'פבר', 'מרץ', 'אפר', 'מאי', 'יונ', 'יול', 'אוג', 'ספט', 'אוק', 'נוב', 'דצמ'];
export const OTHER = 'אחר';
/** The restaurant's activity started on this day: earlier invoices are not counted. */
export const START = '2026-06-01';
export const LOCATIONS = ['מסעדה', 'מטבח הכנות', 'מחסן'];
// The landlords: a rent invoice from one of them belongs to its place.
export const LANDLORDS = [['גילה', 'מחסן'], ['אופיר', 'מטבח הכנות'], ['משה', 'מסעדה']];
// The fixed expenses expected every month at each place.
// The fixed expenses expected every month: per place by category, and the general ones by category alone.
export const FIXED = [['מסעדה', ['שכירות', 'חשמל', 'ארנונה', 'מים']], ['מטבח הכנות', ['שכירות', 'חשמל', 'ארנונה', 'מים']], ['מחסן', ['שכירות']], [null, ['בזק', 'קופה (ביקום)', 'גז']]];
// Categories, and words in a supplier's name (or email) that suggest one. The first match wins.
export const CATEGORIES = [
  ['ירקות ופירות', ['ירקות', 'פירות', 'ירק ', 'פרי ']],
  ['בשר ודגים', ['בשר', 'עוף', 'עופות', 'דגים', 'אטליז', 'קצב', 'meat', 'fish']],
  ['משקאות ואלכוהול', ['משקאות', 'יין', 'יקב', 'בירה', 'קוקה', 'טמפו', 'החברה המרכזית', 'אלכוהול', 'ספיריט', 'קפה', 'coffee', 'wine', 'beer', 'drinks']],
  ['מזון וחומרי גלם', ['מזון', 'תנובה', 'שטראוס', 'אסם', 'מאפ', 'לחם', 'חלב', 'מחלב', 'טרה', 'סנפרוסט', 'ויליפוד', 'שופרסל', 'רמי לוי', 'מעדנ', 'תבלינ', 'food']],
  ['חד-פעמי ואריזות', ['אריז', 'חד פעמי', 'חד-פעמי', 'פלסטיק', 'נייר', 'pack']],
  ['ניקיון והדברה', ['ניקיון', 'ניקוי', 'כימיקל', 'הדברה', 'clean']],
  ['חשמל', ['חברת החשמל', 'חברת חשמל', 'חשמל לישראל', 'electric', 'אלקטרה פאוור', 'סלקום אנרג', 'אמישראגז חשמל', 'פזגז חשמל']],
  ['מים', ['תאגיד', 'מים', 'מקורות', 'water']],
  ['ארנונה', ['עירייה', 'עיריית', 'ארנונה', 'מועצה', 'municipality']],
  ['גז', ['סופרגז', 'אמישראגז', 'פזגז', 'דור גז', 'גז ']],
  ['שכירות', ['שכירות', 'שכ"ד', 'דמי שימוש', 'נכסים']],
  ['בזק', ['בזק', 'bezeq']],
  ['קופה (ביקום)', ['ביקום', 'beecomm', 'bcomm', 'בי-קום', 'בי קום']],
  ['תקשורת ותוכנה', ['סלקום', 'פרטנר', 'הוט', 'גולן טלקום', 'טאביט', 'tabit', 'google', 'microsoft', 'apple', 'wix', 'canva', 'meta', 'facebook', 'תוכנה', 'תקשורת', 'אינטרנט', 'cellcom', 'partner']],
  ['משלוחים ועמלות סליקה', ['וולט', 'wolt', 'תן ביס', '10bis', 'סיבוס', 'cibus', 'משלוח', 'קארדקום', 'cardcom', 'טרנזילה', 'tranzila', 'ישראכרט', 'כאל', 'עמלה', 'paypal', 'סליקה', 'שופיפיי']],
  ['שיפוץ והקמה', ['שיפוץ', 'בניה', 'בנייה', 'קבלן', 'אלומיניום', 'נגרי', 'ריצוף', 'צבע', 'חומרי בני', 'גבס', 'זגג', 'מסגרי', 'שלטים', 'אדריכל', 'עיצוב פנים']],
  ['ציוד ותחזוקה', ['ציוד', 'תיקון', 'מיזוג', 'אינסטלצ', 'חשמלאי', 'מטבח', 'הום סנטר', 'ace', 'ikea', 'איקאה', 'כלי בית', 'שירות טכני']],
  ['שירותים מקצועיים וביטוח', ['רואה חשבון', 'רו"ח', 'עו"ד', 'הנהלת חשבונות', 'ביטוח', 'הראל', 'מגדל', 'הפניקס', 'מנורה', 'פרסום', 'שיווק', 'יעוץ', 'ייעוץ']],
  ['רכב ודלק', ['דלק', 'סונול', 'דור אלון', 'פז ', 'yellow', 'חניה', 'פנגו', 'סלופארק', 'ליסינג', 'רכב']],
];
export const CATEGORY_NAMES = [...CATEGORIES.map((c) => c[0]), OTHER];
export const TYPES = { tax_invoice: 'חשבונית מס', tax_invoice_receipt: 'חשבונית מס/קבלה', receipt: 'קבלה', credit_note: 'חשבונית זיכוי', delivery_note: 'תעודת משלוח', payment_request: 'שובר / דרישת תשלום', other: 'חשבון / אחר' };
export const typeName = (t) => TYPES[t] ?? TYPES.tax_invoice;
/** Kinds that are never counted: they only say what is to come (goods, a payment), the invoice or receipt does the counting. */
export const UNCOUNTED_TYPES = ['delivery_note', 'payment_request'];

// Senders that send for many businesses (invoicing services, free mail): their domain says nothing about the supplier.
export const SHARED_DOMAINS = ['gmail.com', 'walla.co.il', 'walla.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'ezcount.co.il', 'invoice-one.com',
  'powerdoc.co.il', 'metronic.co.il', 'invoice-maven.co.il', 'greeninvoice.co.il', 'morning.co', 'icount.co.il', 'rivhit.co.il', 'cardcom.co.il', 'tranzila.com', 'sumit.co.il'];
// ------------------------------------------------------------------------------------------------
// Platform income: the sales invoices the delivery platforms (Wolt, Mishloha, HAAT...) issue in the business's
// name, beside the commission invoices they charge. Not part of the expense report; only to see the numbers.

export const FEES = 'משלוחים ועמלות סליקה';
export const VAT_RATE = 1.18;
export const MONTH_SHORT = ['ינו', 'פבר', 'מרץ', 'אפר', 'מאי', 'יונ', 'יול', 'אוג', 'ספט', 'אוק', 'נוב', 'דצמ'];
// A unit as printed → [the unit it is counted in, the factor to it]: grams are counted as kg, ml as liters.
export const UNITS = [
  [/^(ק"?ג|קג|ק\.ג\.?|קילו|קילוגרם|kg|kgs|kilo)$/i, 'ק"ג', 1], [/^(ג'?|גר'?|גרם|gr|g)$/i, 'ק"ג', 0.001],
  [/^(יח'?|יח\.|יחידה|יחידות|units?|pcs?|ea|each)$/i, "יח'", 1], [/^(ל'?|ליטר|ליטרים|lt?|ltr|liter|litre)$/i, 'ליטר', 1], [/^(מ"?ל|ml)$/i, 'ליטר', 0.001],
  [/^(קרטון|קרטונים|קר'?|ctn)$/i, 'קרטון', 1], [/^(ארגז|ארגזים)$/, 'ארגז', 1], [/^(חבילה|חבילות|חב'?|אריזה|אריזות|pack|pk)$/i, 'חבילה', 1],
  [/^(שק|שקים)$/, 'שק', 1], [/^(מגש|מגשים)$/, 'מגש', 1],
];
