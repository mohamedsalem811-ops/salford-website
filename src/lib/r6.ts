/**
 * Release 6: «طلب خاص» special orders. A customer asks for a piece we don't stock (up to 5 pieces, 3 private photos
 * each); the team sends a price; she agrees and pays a 65% deposit (LyPay, or to a courier in cash or by card); we order
 * it, bring it to Libya, check it and deliver it in 15–20 days. The rest is paid on delivery.
 * Shared by the shop, the public API and the admin.
 */
import type { Lang } from './i18n'
import { fmtLyd } from './db'
import { LINK_DAYS } from './orders'

/* ---------- statuses ---------- */
export const SO_STATUSES = ['new', 'quoted', 'agreed', 'paid', 'ordered', 'shipping', 'arrived', 'out', 'delivered', 'declined'] as const
export type SoStatus = (typeof SO_STATUSES)[number]
export const isSoStatus = (v: unknown): v is SoStatus => SO_STATUSES.includes(v as SoStatus)
export const SO_EN: Record<SoStatus, string> = {
  new: 'New', quoted: 'Price sent', agreed: 'Agreed', paid: 'Deposit paid', ordered: 'Ordered', shipping: 'On the way',
  arrived: 'Arrived, checked', out: 'Out for delivery', delivered: 'Delivered', declined: 'Declined',
}
/** After the deposit the team moves the order on one step at a time with «Next step». */
export const SO_NEXT: Partial<Record<SoStatus, SoStatus>> = { paid: 'ordered', ordered: 'shipping', shipping: 'arrived', arrived: 'out', out: 'delivered' }
/** The 8 steps the customer sees ('agreed' waits on the deposit step). */
export const SO_STEPS = ['new', 'quoted', 'paid', 'ordered', 'shipping', 'arrived', 'out', 'delivered'] as const
export const SO_STEP_WORDS: Record<Lang, Record<(typeof SO_STEPS)[number], string>> = {
  ar: { new: 'استلمنا طلبك', quoted: 'أرسلنا لك السعر', paid: 'دفعت العربون', ordered: 'طلبنا القطعة من المورّد', shipping: 'في الطريق إلى ليبيا', arrived: 'وصلت ليبيا وفحصناها', out: 'خرجت للتوصيل', delivered: 'تم التسليم' },
  en: { new: 'We received your request', quoted: 'We sent you the price', paid: 'You paid the deposit', ordered: 'We ordered it from the supplier', shipping: 'On its way to Libya', arrived: 'Arrived in Libya and checked', out: 'Out for delivery', delivered: 'Delivered' },
}
/** The big title on the customer's page. */
export const SO_TITLE: Record<Lang, Record<SoStatus, string>> = {
  ar: { new: 'استلمنا طلبك ✨', quoted: 'سعر قطعتك جاهز', agreed: 'باقي خطوة: العربون', paid: 'استلمنا العربون، شكراً لك', ordered: 'طلبنا قطعتك من المورّد', shipping: 'قطعتك في الطريق إلى ليبيا', arrived: 'وصلت قطعتك ليبيا وفحصناها', out: 'قطعتك خرجت للتوصيل', delivered: 'تم التسليم، نتمنى تعجبك 🤍', declined: 'هذا الطلب مُغلق' },
  en: { new: 'We received your request ✨', quoted: 'Your price is ready', agreed: 'One step left: the deposit', paid: 'Deposit received, thank you', ordered: 'We ordered your piece', shipping: 'Your piece is on its way to Libya', arrived: 'Your piece arrived in Libya and was checked', out: 'Your piece is out for delivery', delivered: 'Delivered, we hope you love it 🤍', declined: 'This request is closed' },
}
export const OPEN_SO = ['new', 'quoted', 'agreed', 'paid', 'ordered', 'shipping', 'arrived', 'out'] as const
/** Statuses where the deposit has been paid (we hold it until delivery). */
export const PAID_SO: SoStatus[] = ['paid', 'ordered', 'shipping', 'arrived', 'out', 'delivered']
export const MAX_SO_ITEMS = 5
export const MAX_SO_PHOTOS = 3

/* ---------- settings ---------- */
export type SoSettings = { on: boolean; brandsOff: string[]; courier: boolean; lypay: string; validDays: number; holdDays: number; pct: number; daysMin: number; daysMax: number }
const intIn = (v: string | undefined, def: number, lo: number, hi: number) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : def }
export function soSettings(s: Record<string, string>): SoSettings {
  const daysMin = intIn(s.so_days_min, 15, 1, 120)
  return {
    on: s.so_on === '1',
    brandsOff: String(s.so_brands_off || '').split(',').map((x) => x.trim()).filter(Boolean),
    courier: s.so_courier_on !== '0',
    lypay: String(s.so_lypay || ''),
    validDays: intIn(s.so_valid_days, 3, 1, 30),
    holdDays: intIn(s.so_hold_days, 14, 1, 90),
    pct: intIn(s.so_deposit_pct, 65, 1, 100),
    daysMin,
    daysMax: Math.max(daysMin, intIn(s.so_days_max, 20, 1, 180)),
  }
}
/** The brands a customer may ask for: the shop's visible brands, minus those switched off. */
export const soBrands = <B extends { id: string }>(brands: B[], s: SoSettings) => brands.filter((b) => !s.brandsOff.includes(b.id))

/* ---------- money ---------- */
/** The deposit: pct% of the pieces, rounded UP to a whole dinar (amounts are dirhams). */
export const depositOf = (price: number, pct = 65) => Math.ceil((price * pct) / 100 / 1000) * 1000
/** What she pays on delivery: the rest of the pieces plus delivery. */
export const restOf = (o: { price: number; deposit: number; delivery_fee: number | null }) => Math.max(0, o.price - o.deposit) + (o.delivery_fee ?? 0)

/** The team's price calculator. Everything in LYD (decimals allowed); returns LYD too. */
export type Calc = { supplier: number; currency: string; rate: number; shipping: number; margin: number; round: number }
export function calcPrice(k: Calc) {
  const num = (x: number) => (Number.isFinite(x) && x > 0 ? x : 0)
  const cost = num(k.supplier) * num(k.rate) + num(k.shipping)
  const step = num(k.round) || 1
  const suggested = cost ? Math.ceil((cost * (1 + num(k.margin) / 100)) / step - 1e-9) * step : 0
  return { cost: Math.round(cost * 1000) / 1000, suggested, profit: Math.round((suggested - cost) * 1000) / 1000 }
}

/* ---------- dates ---------- */
const DAY = 86400000
export const msOf = (utc: string) => Date.parse(String(utc).replace(' ', 'T') + (String(utc).length > 10 ? 'Z' : 'T00:00:00Z'))
/** 'YYYY-MM-DD' (Libya day) n days after a UTC time. */
export const dayAfter = (fromMs: number, n: number) => new Date(fromMs + 2 * 3600000 + n * DAY).toISOString().slice(0, 10)
const dayFmt = {
  ar: new Intl.DateTimeFormat('ar-LY-u-nu-latn', { day: 'numeric', month: 'long', timeZone: 'UTC' }),
  en: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }),
}
const timeFmt = {
  ar: new Intl.DateTimeFormat('ar-LY-u-nu-latn', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Tripoli' }),
  en: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Tripoli' }),
}
/** '2026-12-20' → '20 ديسمبر' / '20 December'. */
export const fmtDay = (ymd: string, lang: Lang) => { const ms = Date.parse(`${ymd}T00:00:00Z`); return /^\d{4}-\d{2}-\d{2}$/.test(ymd) && !Number.isNaN(ms) ? dayFmt[lang].format(ms) : '' }
/** A UTC time → Libya day and time. */
export const fmtWhen = (utc: string | null | undefined, lang: Lang) => { if (!utc) return ''; const ms = msOf(utc); return Number.isNaN(ms) ? '' : timeFmt[lang].format(ms) }
/** «بين 20 ديسمبر و 25 ديسمبر» */
export const between = (from: string, to: string, lang: Lang) => {
  const a = fmtDay(from, lang), b = fmtDay(to, lang)
  if (!a) return ''
  if (!b || a === b) return a
  return lang === 'ar' ? `بين ${a} و ${b}` : `between ${a} and ${b}`
}
export const priceExpired = (o: { status: string; valid_until: string | null }, now = Date.now()) => o.status === 'quoted' && !!o.valid_until && msOf(o.valid_until) < now

/* ---------- the customer's private link ---------- */
export const soUrl = (origin: string, lang: Lang, number: string, token: string) => `${origin}/${lang}/special/${number}?t=${token}`
/** The link keeps working while the order is open, and LINK_DAYS days after it closes. */
export type SoRow = {
  id: number; number: string; created_at: string; lang: string; source: string; name: string; phone: string; city: string; area: string; area_id: number | null; note: string
  status: string; declined_by: string; view_token: string; price: number; delivery_fee: number | null; deposit: number; days_min: number; days_max: number
  quote_note: string; quoted_at: string | null; valid_until: string | null; reminded_at: string | null; renew_asked_at: string | null
  agreed_at: string | null; terms_ticked_at: string | null; deposit_method: string; deposit_how: string; visit_time: string; receipt_key: string; deposit_paid_at: string | null
  expected_from: string; expected_to: string; supplier_ref: string; cost: number; refunded_at: string | null; issue: string; admin_note: string
}
export type SoItem = { id: number; so_id: number; sort: number; brand_id: string; link: string; description: string; color: string; size: string; qty: number; photos: string; price: number; calc: string }
export type SoEvent = { status: string; at: string; admin_id: number | null; note: string }

export async function loadSpecial(db: D1Database, number: string, token: string) {
  if (!/^SO-\d{1,9}$/.test(number) || !/^[0-9a-f]{32}$/.test(token)) return null
  const o = await db.prepare(
    `SELECT * FROM special_orders WHERE number = ? AND (status NOT IN ('delivered', 'declined')
       OR coalesce((SELECT max(at) FROM special_order_events e WHERE e.so_id = special_orders.id), created_at) > datetime('now', '-${LINK_DAYS} days'))`,
  ).bind(number).first<SoRow>()
  if (!o || o.view_token.length !== token.length) return null
  let diff = 0
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ o.view_token.charCodeAt(i)
  if (diff) return null
  const [items, ev] = await db.batch([
    db.prepare('SELECT * FROM special_order_items WHERE so_id = ? ORDER BY sort, id').bind(o.id),
    db.prepare('SELECT status, at, admin_id, note FROM special_order_events WHERE so_id = ? ORDER BY id').bind(o.id),
  ])
  return { o, items: items.results as SoItem[], events: ev.results as SoEvent[] }
}

/** A special order's private photos: ["so/…"]. */
const SO_KEY = /^so\/[0-9a-f]{24}$/
export function soPhotos(raw: string | null | undefined): string[] {
  let v: unknown = []
  try { v = JSON.parse(raw || '[]') } catch { v = [] }
  return Array.isArray(v) ? v.map(String).filter((k) => SO_KEY.test(k)).slice(0, MAX_SO_PHOTOS) : []
}

/* ---------- matching a link or code to a piece we sell ---------- */
/** Product codes (5+ digits, or letters and digits) found in what she typed or pasted. */
export function codesIn(text: string): string[] {
  const t = String(text || '').slice(0, 500)
  const found = new Set<string>()
  for (const m of t.matchAll(/(?<![A-Za-z0-9])([A-Za-z]{0,4}\d{4,}[A-Za-z0-9]{0,4})(?![A-Za-z0-9])/g)) found.add(m[1].toUpperCase())
  return [...found].slice(0, 10)
}
export function matchProduct<P extends { code: string; in_stock: number }>(products: P[], text: string): P | null {
  const codes = codesIn(text)
  if (!codes.length) return null
  return products.find((p) => p.in_stock && p.code && codes.includes(String(p.code).toUpperCase())) ?? null
}

/* ---------- WhatsApp messages (the team → the customer) ---------- */
const first = (name: string) => name.trim().split(/\s+/)[0] || ''
const money = (d: number, lang: Lang) => `${fmtLyd(d)} ${lang === 'ar' ? 'د.ل' : 'LYD'}`
type MsgOrder = Pick<SoRow, 'number' | 'name' | 'price' | 'deposit' | 'delivery_fee' | 'valid_until' | 'expected_from' | 'expected_to' | 'visit_time' | 'days_min' | 'days_max' | 'deposit_paid_at'>
export type SoMsg = 'quote' | 'remind' | 'visit' | 'unavailable' | 'instock' | SoStatus

/** One-tap texts, in the order's language. `link` is her private page; `extra` is a shop link for 'instock'. */
export function soMessage(kind: SoMsg, lang: Lang, o: MsgOrder, link: string, extra = ''): string {
  const f = first(o.name)
  const num = o.number
  const valid = o.valid_until ? fmtDay(dayAfter(msOf(o.valid_until), 0), lang) : ''
  const when = between(o.expected_from, o.expected_to, lang)
  const rest = money(restOf(o), lang)
  const paid = !!o.deposit_paid_at
  if (lang === 'ar') {
    const hi = f ? `مرحباً ${f}،` : 'مرحباً،'
    const L: Record<string, string[]> = {
      quote: [`${hi} سعر طلبك الخاص ${num} جاهز ✨`, `سعر القطعة: ${money(o.price, lang)}`, `العربون الآن: ${money(o.deposit, lang)}`, `التوصيل خلال ${o.days_min}–${o.days_max} يوم`, valid ? `السعر صالح حتى ${valid}` : '', 'التفاصيل والموافقة من هنا:', link],
      remind: [`${hi} تذكير لطيف فقط 🤍`, `سعر طلبك الخاص ${num} صالح حتى ${valid}.`, link, 'وإذا غيّرت رأيك، ما في مشكلة أبداً.'],
      visit: [`${hi} المندوب يجيك ${o.visit_time} لاستلام العربون ${money(o.deposit, lang)}.`, 'تقدر تدفع له نقداً أو بالبطاقة.', link],
      unavailable: [`${hi} نعتذر منك، ما قدرنا نوفّر القطعة اللي طلبتها في طلبك ${num}.`, paid ? `نرجّع لك العربون كاملاً ${money(o.deposit, lang)}، ونتفق معك على الطريقة.` : '', 'إذا تحب نبحث لك عن قطعة شبهها، راسلنا هنا 🤍'],
      instock: [`${hi} خبر حلو! القطعة اللي طلبتها موجودة عندنا الآن ✨`, 'تقدر تطلبها مباشرة وتوصلك بسرعة:', extra || link],
      new: [`${hi} استلمنا طلبك الخاص ${num} ✨ نرسل لك السعر خلال 24 ساعة.`, link],
      quoted: [], agreed: [`${hi} شكراً لموافقتك على طلبك الخاص ${num}.`, `العربون: ${money(o.deposit, lang)}`, link],
      paid: [`${hi} استلمنا العربون ${money(o.deposit, lang)} ✅ ونطلب قطعتك الآن.`, when ? `نتوقع توصيلها ${when}.` : '', link],
      ordered: [`${hi} طلبنا قطعتك من المورّد ✅`, when ? `نتوقع توصيلها ${when}.` : '', link],
      shipping: [`${hi} قطعتك في الطريق إلى ليبيا ✈️`, when ? `نتوقع توصيلها ${when}.` : '', link],
      arrived: [`${hi} وصلت قطعتك ليبيا وفحصناها ✅ نتفق معك على موعد التوصيل.`, `الباقي ${rest} تدفعه عند الاستلام (نقداً أو بطاقة أو LyPay).`, link],
      out: [`${hi} قطعتك خرجت للتوصيل 🚚`, `الباقي ${rest} تدفعه عند الاستلام (نقداً أو بطاقة أو LyPay).`, link],
      delivered: [`${hi} تم تسليم طلبك الخاص ${num}. شكراً لثقتك في سالفورد 🤍`],
      declined: [`${hi} تم إغلاق طلبك الخاص ${num}. إذا تحب نكمل معك، راسلنا هنا.`],
    }
    return (L[kind] ?? L.quote).filter(Boolean).join('\n')
  }
  const hi = f ? `Hello ${f},` : 'Hello,'
  const L: Record<string, string[]> = {
    quote: [`${hi} the price for your special order ${num} is ready ✨`, `Piece price: ${money(o.price, lang)}`, `Deposit now: ${money(o.deposit, lang)}`, `Delivery in ${o.days_min}–${o.days_max} days`, valid ? `The price is valid until ${valid}` : '', 'Details and your OK here:', link],
    remind: [`${hi} just a gentle reminder 🤍`, `The price for your special order ${num} is valid until ${valid}.`, link, 'And if you changed your mind, no problem at all.'],
    visit: [`${hi} our courier will visit you ${o.visit_time} to collect the deposit of ${money(o.deposit, lang)}.`, 'You can pay in cash or by card.', link],
    unavailable: [`${hi} we are sorry, we could not get the piece in your special order ${num}.`, paid ? `We will refund your full deposit of ${money(o.deposit, lang)}, and agree the way with you.` : '', 'If you would like us to look for something similar, message us here 🤍'],
    instock: [`${hi} good news! The piece you asked for is in stock with us now ✨`, 'You can order it directly and get it fast:', extra || link],
    new: [`${hi} we received your special order ${num} ✨ We will send you the price within 24 hours.`, link],
    quoted: [], agreed: [`${hi} thank you for agreeing to your special order ${num}.`, `Deposit: ${money(o.deposit, lang)}`, link],
    paid: [`${hi} we received your deposit of ${money(o.deposit, lang)} ✅ and are ordering your piece now.`, when ? `Expected delivery ${when}.` : '', link],
    ordered: [`${hi} we ordered your piece from the supplier ✅`, when ? `Expected delivery ${when}.` : '', link],
    shipping: [`${hi} your piece is on its way to Libya ✈️`, when ? `Expected delivery ${when}.` : '', link],
    arrived: [`${hi} your piece arrived in Libya and we checked it ✅ We will agree a delivery time with you.`, `The rest, ${rest}, is paid on delivery (cash, card or LyPay).`, link],
    out: [`${hi} your piece is out for delivery 🚚`, `The rest, ${rest}, is paid on delivery (cash, card or LyPay).`, link],
    delivered: [`${hi} your special order ${num} has been delivered. Thank you for trusting Salford 🤍`],
    declined: [`${hi} your special order ${num} is closed. If you would like to continue, message us here.`],
  }
  return (L[kind] ?? L.quote).filter(Boolean).join('\n')
}

/** What the customer sends us from her page (prefilled WhatsApp text). */
export const soAboutText = (lang: Lang, number: string) => (lang === 'ar' ? `بخصوص طلبي الخاص ${number}` : `About my special order ${number}`)
