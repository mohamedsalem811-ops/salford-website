/**
 * Release 5 helpers: up to 3 photos per review (each one can be hidden by the team), the "Ready to ask" list of
 * delivered orders, the WhatsApp messages that ask for a review (and the one gentle reminder), and small product
 * thumbnails for the admin. Shared by the shop, the public API and the admin.
 */
import type { Lang } from './i18n'
import type { Media } from './db'
import { mediaUrl } from './media'
import { LINK_DAYS } from './orders'

/* ---------- review photos ---------- */
export const MAX_REVIEW_PHOTOS = 3
export type ReviewPhoto = { key: string; hidden: number }
const RV_KEY = /^rv\/[0-9a-f]{24}$/

/**
 * A review's photos, in the customer's order. `photos` is the list saved by this release; `photoKey` covers a review
 * saved by the previous build (one photo in photo_key, the list still empty).
 */
export function parsePhotos(raw: string | null | undefined, photoKey = ''): ReviewPhoto[] {
  let list: unknown = []
  try { list = JSON.parse(raw || '[]') } catch { list = [] }
  const out = Array.isArray(list)
    ? list.filter((x) => x && RV_KEY.test(String((x as ReviewPhoto).key))).slice(0, MAX_REVIEW_PHOTOS)
      .map((x) => ({ key: String((x as ReviewPhoto).key), hidden: (x as ReviewPhoto).hidden ? 1 : 0 }))
    : []
  if (!out.length && RV_KEY.test(photoKey)) out.push({ key: photoKey, hidden: 0 })
  return out
}

/** The photos the public may see, each with its place `n` in the full list (its address stays the same when another is hidden). */
export const shownPhotos = (r: { photos?: string; photo_key: string }) =>
  parsePhotos(r.photos, r.photo_key).map((p, n) => ({ ...p, n })).filter((p) => !p.hidden)

/** photo_key mirrors the first photo on show, so the previous build (which reads only photo_key) never shows a hidden one. */
export const firstShownKey = (list: ReviewPhoto[]) => list.find((p) => !p.hidden)?.key ?? ''

/** Public address of photo `n` of an approved review. */
export const reviewPhotoUrl = (id: number, n: number) => `/api/review-photo/${id}/${n}`

/* ---------- asking for a review ---------- */
/** Orders show in "Ready to ask" this long after delivery, and the gentle reminder this long after asking. */
export const READY_DAYS = 2
export const REMIND_DAYS = 5

const firstName = (name: string) => name.trim().split(/\s+/)[0] || ''
const uniq = (list: string[]) => [...new Set(list.map((x) => x.trim()).filter(Boolean))]

/** The WhatsApp message asking for a review: names the piece and asks for 1 to 3 photos. */
export function askMessage(lang: Lang, o: { name: string; number: string; pieces: string[]; link: string }) {
  const f = firstName(o.name)
  const p = uniq(o.pieces)
  if (lang === 'ar') {
    const hi = f ? `مرحباً ${f}،` : 'مرحباً،'
    const first = !p.length ? `${hi} نتمنى إن طلبيتك ${o.number} عجبتك 🤍`
      : p.length === 1 ? `${hi} نتمنى إن ${p[0]} عجبتك 🤍`
      : p.length === 2 ? `${hi} نتمنى إن ${p[0]} و ${p[1]} عجبوك 🤍`
      : `${hi} نتمنى إن ${p[0]} وباقي القطع عجبوك 🤍`
    const photos = p.length > 1 ? 'يسعدنا تشاركينا رأيك مع صورة أو 3 صور للقطع عليك أو في علبها 📸' : 'يسعدنا تشاركينا رأيك مع صورة أو 3 صور للقطعة عليك أو في علبتها 📸'
    return [first, photos, 'دقيقة وحدة من هنا:', o.link].join('\n')
  }
  const hi = f ? `Hello ${f},` : 'Hello,'
  const first = !p.length ? `${hi} we hope you love your order ${o.number} 🤍`
    : p.length === 1 ? `${hi} we hope you love your ${p[0]} 🤍`
    : p.length === 2 ? `${hi} we hope you love your ${p[0]} and ${p[1]} 🤍`
    : `${hi} we hope you love your ${p[0]} and the other pieces 🤍`
  const photos = p.length > 1 ? 'We would love to hear what you think, with 1 to 3 photos of the pieces on you or in their boxes 📸' : 'We would love to hear what you think, with 1 to 3 photos of the piece on you or in its box 📸'
  return [first, photos, 'It takes one minute, here:', o.link].join('\n')
}

/** The one gentle reminder, sent only if there is still no review some days after asking. */
export function remindMessage(lang: Lang, o: { name: string; number: string; pieces: string[]; link: string }) {
  const f = firstName(o.name)
  const p = uniq(o.pieces)
  if (lang === 'ar') {
    const what = p.length === 1 ? p[0] : p.length ? 'قطعك' : 'طلبيتك'
    return [`${f ? `مرحباً ${f}،` : 'مرحباً،'} تذكير لطيف فقط 🤍`, `لو عندك دقيقة، رأيك في ${what} مع صورة يفرق معانا هلبة 📸`, o.link, 'وإذا ما عندكش وقت، ما في مشكلة أبداً. شكراً لك!'].join('\n')
  }
  const what = p.length === 1 ? `your ${p[0]}` : p.length ? 'your pieces' : 'your order'
  return [`${f ? `Hello ${f},` : 'Hello,'} just a gentle reminder 🤍`, `If you have a minute, your thoughts on ${what} with a photo would mean a lot to us 📸`, o.link, 'And if not, no problem at all. Thank you!'].join('\n')
}

export type AskItem = { order_id: number; product_id: number; name: string; brand: string; code: string; price: number; qty: number; is_gift: number }
export type AskRow = {
  id: number; number: string; name: string; phone: string; lang: string; view_token: string; created_at: string
  review_asked_at: string | null; review_reminded_at: string | null; delivered_at: string
  days: number // days since delivery
  linkDays: number // days the private link still works
  items: AskItem[]
}

const msOf = (utc: string) => Date.parse(String(utc).replace(' ', 'T') + 'Z')
const DAY = 86400000

/** Runs `sql` (with `(?)` for the id list) over any number of ids, 90 at a time (D1 takes at most 100 values per query). */
export async function byIds<T>(db: D1Database, sql: string, ids: number[]): Promise<T[]> {
  const uniqIds = [...new Set(ids)]
  if (!uniqIds.length) return []
  const parts: number[][] = []
  for (let i = 0; i < uniqIds.length; i += 90) parts.push(uniqIds.slice(i, i + 90))
  const res = await db.batch(parts.map((p) => db.prepare(sql.replace('(?)', `(${p.map(() => '?').join(',')})`)).bind(...p)))
  return res.flatMap((r) => r.results as T[])
}

/** First working photo of each product, small (for admin lists). Deleted and hidden products keep theirs. */
export async function thumbsFor(db: D1Database, productIds: number[]): Promise<Map<number, string>> {
  const rows = await byIds<Media>(db, "SELECT id, product_id, kind, url, r2_key, sizes, sort FROM media WHERE product_id IN (?) AND kind = 'image' AND status != 'broken' ORDER BY product_id, sort, id", productIds)
  const out = new Map<number, string>()
  for (const m of rows) if (!out.has(m.product_id)) out.set(m.product_id, mediaUrl(m, 400))
  return out
}

/**
 * Delivered orders that have no review yet, sorted into:
 * ready (delivered READY_DAYS+ ago, not asked), soon (delivered more recently), remind (asked REMIND_DAYS+ ago, no reminder yet)
 * and waiting (asked recently). Orders whose private link has expired, or that the team chose not to ask, are left out.
 */
export async function askLists(db: D1Database, now = Date.now()) {
  const { results } = await db.prepare(
    `SELECT o.id, o.number, o.name, o.phone, o.lang, o.view_token, o.created_at, o.review_asked_at, o.review_reminded_at,
       coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.status = 'delivered'), o.created_at) AS delivered_at
     FROM orders o
     WHERE o.status = 'delivered' AND o.view_token != '' AND o.created_at > datetime('now', '-${LINK_DAYS} days')
       AND o.review_skipped_at IS NULL AND o.review_reminded_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id)
     ORDER BY o.id DESC LIMIT 300`,
  ).all<Omit<AskRow, 'days' | 'linkDays' | 'items'>>()
  const rows: AskRow[] = results.map((r) => ({
    ...r,
    days: Math.max(0, Math.floor((now - msOf(r.delivered_at)) / DAY)),
    linkDays: Math.max(0, Math.ceil((msOf(r.created_at) + LINK_DAYS * DAY - now) / DAY)),
    items: [],
  }))
  const items = await byIds<AskItem>(db, 'SELECT order_id, product_id, name, brand, code, price, qty, is_gift FROM order_items WHERE order_id IN (?) ORDER BY rowid', rows.map((r) => r.id))
  const byOrder = new Map(rows.map((r) => [r.id, r]))
  for (const i of items) byOrder.get(i.order_id)?.items.push(i)
  const ready: AskRow[] = [], soon: AskRow[] = [], remind: AskRow[] = [], waiting: AskRow[] = []
  for (const r of rows) {
    if (!r.review_asked_at) (now - msOf(r.delivered_at) >= READY_DAYS * DAY ? ready : soon).push(r)
    else (now - msOf(r.review_asked_at) >= REMIND_DAYS * DAY ? remind : waiting).push(r)
  }
  // the oldest delivery first: the one most likely to be forgotten
  const oldest = (a: AskRow, b: AskRow) => msOf(a.delivered_at) - msOf(b.delivered_at)
  return { ready: ready.sort(oldest), soon, remind: remind.sort(oldest), waiting }
}

/** How review requests are going: orders asked, of those how many sent a review, and photos received in all reviews. */
export async function askScore(db: D1Database) {
  const r = await db.prepare(
    `SELECT
       (SELECT count(*) FROM orders WHERE review_asked_at IS NOT NULL) AS asked,
       (SELECT count(*) FROM orders o WHERE o.review_asked_at IS NOT NULL AND EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id AND r.status != 'rejected')) AS reviewed,
       (SELECT coalesce(sum(CASE WHEN photos != '[]' THEN json_array_length(photos) WHEN photo_key != '' THEN 1 ELSE 0 END), 0) FROM reviews WHERE status != 'rejected') AS photos`,
  ).first<{ asked: number; reviewed: number; photos: number }>()
  return { asked: r?.asked ?? 0, reviewed: r?.reviewed ?? 0, photos: r?.photos ?? 0 }
}

/** The pieces to name in the message: what was bought (not the free gift), each once. */
export const piecesOf = (items: { name: string; is_gift: number; product_id: number }[]) => {
  const bought = items.filter((i) => !Number(i.is_gift))
  return uniq((bought.length ? bought : items).map((i) => i.name))
}
