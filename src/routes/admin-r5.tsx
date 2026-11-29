/**
 * Release 5 admin: the "Ready to ask" list on the Reviews page (one tap opens WhatsApp and marks the order asked, one
 * gentle reminder later), the menu count, and the mini product preview that opens from any piece thumbnail.
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { Env, Product, Media } from '../lib/db'
import { fmtLyd } from '../lib/db'
import { catalog, offerNow } from '../lib/catalog'
import { shopPrice } from '../lib/pricing'
import { mediaUrl } from '../lib/media'
import { waCustomer } from '../lib/orders'
import { reviewUrl } from '../lib/r3'
import { askLists, askScore, askMessage, remindMessage, piecesOf, thumbsFor, byIds, READY_DAYS, REMIND_DAYS, type AskRow } from '../lib/r5'
import { libyaTime } from '../views/admin-shell'

type Vars = { admin: { id: number; email: string } }
export const r5Api = new Hono<{ Bindings: Env; Variables: Vars }>()

/* ---------- piece thumbnails that open the mini preview ---------- */
export type PeekItem = { product_id: number; name: string; brand: string; code: string; price?: number; qty?: number; is_gift?: number }

/**
 * A small photo of a piece. Tapping it opens the preview sheet (admin.js) without leaving the page. The data-pv-* values
 * are what the customer bought, so the sheet still has something to show if the piece was deleted since.
 */
export const PeekThumb = ({ it, img, size }: { it: PeekItem; img?: string; size?: 's' | 'm' }) => (
  <button type="button" class={`pv-t${size === 's' ? ' s' : ''}`} data-pv={it.product_id} data-pv-name={it.name} data-pv-brand={it.brand} data-pv-code={it.code}
    data-pv-paid={it.price !== undefined && !Number(it.is_gift) ? String(it.price) : undefined} data-pv-gift={Number(it.is_gift) ? '1' : undefined} data-pv-img={img}
    aria-label={`Preview ${it.brand ? it.brand + ' ' : ''}${it.name}`} title={`${it.brand ? it.brand + ' · ' : ''}${it.name}`}>
    {img ? <img src={img} alt="" loading="lazy" decoding="async" width="56" height="56" /> : <span aria-hidden="true">{(it.brand || it.name || '?').slice(0, 1)}</span>}
    {Number(it.qty) > 1 ? <i>×{it.qty}</i> : null}
  </button>
)

/** Thumbnails for many orders at once (Customers page): order id → its items, and product id → photo. */
export async function orderPieces(db: D1Database, orderIds: number[]) {
  const items = await byIds<PeekItem & { order_id: number }>(db, 'SELECT order_id, product_id, name, brand, code, price, qty, is_gift FROM order_items WHERE order_id IN (?) ORDER BY rowid', orderIds)
  const by = new Map<number, PeekItem[]>()
  for (const i of items) by.set(i.order_id, [...(by.get(i.order_id) ?? []), i])
  return { by, thumbs: await thumbsFor(db, items.map((i) => i.product_id)) }
}

/* ---------- "Ready to ask" ---------- */
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
const daysAgo = (n: number) => (n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`)
const firstName = (s: string) => s.trim().split(/\s+/)[0] || s

/** Everything one row needs: the message in the customer's language, with their own review link. */
function rowLinks(origin: string, r: AskRow) {
  const lang = r.lang === 'en' ? 'en' : 'ar'
  const o = { name: r.name, number: r.number, pieces: piecesOf(r.items), link: reviewUrl(origin, lang, r.number, r.view_token) }
  return { lang, ask: waCustomer(r.phone, askMessage(lang, o)), remind: waCustomer(r.phone, remindMessage(lang, o)) }
}

const AskLine = ({ r, thumbs, origin, kind }: { r: AskRow; thumbs: Map<number, string>; origin: string; kind: 'ready' | 'remind' | 'soon' | 'waiting' }) => {
  const l = rowLinks(origin, r)
  const shown = r.items.slice(0, 4)
  return (
    <li class="ask" data-ask-row={r.id}>
      <div class="ask-pics">
        {shown.map((i) => <PeekThumb it={i} img={thumbs.get(i.product_id)} />)}
        {r.items.length > shown.length ? <span class="ask-more">+{r.items.length - shown.length}</span> : null}
      </div>
      <div class="ask-who">
        <b><bdi>{firstName(r.name)}</bdi></b> · <a href={`/admin/orders/${r.id}`}>{r.number}</a>
        <span class="a-muted">{l.lang === 'en' ? ' · English' : ''}</span>
        <br />
        <span class="a-muted">
          {kind === 'remind' || kind === 'waiting'
            ? <>Asked {daysAgo(Math.max(0, Math.floor((Date.now() - Date.parse(String(r.review_asked_at).replace(' ', 'T') + 'Z')) / 86400000)))} · delivered {daysAgo(r.days)}</>
            : <>Delivered {daysAgo(r.days)}</>}
          {r.linkDays <= 14 ? <> · <span class="warn-t">link works {plural(r.linkDays, 'more day')}</span></> : null}
        </span>
      </div>
      <div class="ask-do">
        {kind === 'ready' || kind === 'soon'
          ? <a class={`a-btn${kind === 'ready' ? ' p' : ''}`} href={l.ask} target="_blank" rel="noopener" data-ask={`${r.id}:ask`}>{kind === 'ready' ? 'Ask on WhatsApp' : 'Ask now'}</a>
          : kind === 'remind'
          ? <a class="a-btn p" href={l.remind} target="_blank" rel="noopener" data-ask={`${r.id}:remind`}>Gentle reminder</a>
          : <span class="tag ok">Asked ✓</span>}
        {kind !== 'waiting' ? <button class="a-btn ghost" type="button" data-ask={`${r.id}:skip`} title="Don't ask this customer for this order">Skip</button> : null}
      </div>
    </li>
  )
}

/** The block at the top of Admin → Reviews. */
export async function AskPanel({ db, origin }: { db: D1Database; origin: string }) {
  const [lists, score] = await Promise.all([askLists(db), askScore(db)])
  const all = [...lists.ready, ...lists.remind, ...lists.soon, ...lists.waiting]
  const thumbs = await thumbsFor(db, all.flatMap((r) => r.items.map((i) => i.product_id)))
  const todo = lists.ready.length + lists.remind.length
  const rate = score.asked ? Math.round((score.reviewed / score.asked) * 100) : 0
  return (
    <section class="a-card ask-card" data-ask-panel>
      <h2>Ready to ask {todo ? <span class="tag warn">{todo} to send</span> : <span class="tag ok">All done</span>}</h2>
      <p class="ask-score" data-ask-score>
        <b>{score.asked}</b> asked · <b>{score.reviewed}</b> reviewed{score.asked ? <span class="a-muted"> ({rate}%)</span> : null} · <b>{score.photos}</b> photo{score.photos === 1 ? '' : 's'}
      </p>
      <p class="a-muted">Delivered orders with no review yet, oldest first. One tap opens WhatsApp with the message ready (it names the piece and asks for 1 to 3 photos) and marks the order “Asked”. If nothing comes back after {REMIND_DAYS} days, one gentle reminder shows here. Only one, never more.</p>
      {lists.ready.length ? <ul class="ask-list">{lists.ready.map((r) => <AskLine r={r} thumbs={thumbs} origin={origin} kind="ready" />)}</ul>
        : <p class="a-muted ask-empty">Nobody to ask right now.{lists.soon.length ? ` ${plural(lists.soon.length, 'order')} delivered in the last ${READY_DAYS} days will show here soon.` : ''}</p>}
      {lists.remind.length ? <>
        <h3>Gentle reminder <span class="a-muted">(asked {REMIND_DAYS}+ days ago, still no review)</span></h3>
        <ul class="ask-list">{lists.remind.map((r) => <AskLine r={r} thumbs={thumbs} origin={origin} kind="remind" />)}</ul>
      </> : null}
      {lists.soon.length ? <details class="ask-more-list">
        <summary>Delivered in the last {READY_DAYS} days ({lists.soon.length})</summary>
        <p class="a-muted">Give them a day or two with the piece first. You can still ask now.</p>
        <ul class="ask-list">{lists.soon.map((r) => <AskLine r={r} thumbs={thumbs} origin={origin} kind="soon" />)}</ul>
      </details> : null}
      {lists.waiting.length ? <details class="ask-more-list">
        <summary>Asked, waiting for their review ({lists.waiting.length})</summary>
        <ul class="ask-list">{lists.waiting.map((r) => <AskLine r={r} thumbs={thumbs} origin={origin} kind="waiting" />)}</ul>
      </details> : null}
    </section>
  )
}

/** Menu count: orders to ask or remind, plus reviews waiting for approval. Read by admin.js on every admin page. */
r5Api.get('/reviews/todo', async (c) => {
  const db = c.env.DB
  const [lists, p, on] = await Promise.all([
    askLists(db),
    db.prepare("SELECT count(*) AS n FROM reviews WHERE status = 'pending'").first<{ n: number }>(),
    db.prepare("SELECT value FROM settings WHERE key = 'reviews_on'").first<{ value: string }>(),
  ])
  const ask = on?.value === '1' ? lists.ready.length + lists.remind.length : 0
  const approve = p?.n ?? 0
  return c.json({ ask, approve, total: ask + approve }, 200, { 'cache-control': 'private, no-store' })
})

/** Marks a review request: ask | remind | skip, and their undo (the toast offers it right after). */
r5Api.post('/orders/:id{[0-9]+}/review-ask', async (c) => {
  const id = Number(c.req.param('id'))
  const { do: what } = await c.req.json<{ do?: string }>().catch(() => ({ do: '' }))
  const sql: Record<string, string> = {
    ask: "UPDATE orders SET review_asked_at = coalesce(review_asked_at, datetime('now')), review_skipped_at = NULL WHERE id = ?",
    remind: "UPDATE orders SET review_reminded_at = datetime('now'), review_asked_at = coalesce(review_asked_at, datetime('now')) WHERE id = ?",
    skip: "UPDATE orders SET review_skipped_at = datetime('now') WHERE id = ?",
    unask: 'UPDATE orders SET review_asked_at = NULL, review_reminded_at = NULL WHERE id = ?',
    unremind: 'UPDATE orders SET review_reminded_at = NULL WHERE id = ?',
    unskip: 'UPDATE orders SET review_skipped_at = NULL WHERE id = ?',
  }
  if (!what || !sql[what]) return c.json({ error: 'Unknown action' }, 400)
  const r = await c.env.DB.prepare(sql[what] + ' RETURNING review_asked_at, review_reminded_at, review_skipped_at').bind(id).first()
  if (!r) return c.json({ error: 'Order not found' }, 404)
  return c.json({ ok: true, ...r })
})

/* ---------- mini product preview ---------- */
r5Api.get('/products/:id{[0-9]+}/peek', async (c) => {
  const id = Number(c.req.param('id'))
  const db = c.env.DB
  const [pr, md, sold, wait, rv] = await db.batch([
    db.prepare('SELECT p.*, b.name AS brand FROM products p LEFT JOIN brands b ON b.id = p.brand_id WHERE p.id = ?').bind(id),
    db.prepare("SELECT * FROM media WHERE product_id = ? AND status != 'broken' ORDER BY sort, id").bind(id),
    db.prepare("SELECT coalesce(sum(i.qty), 0) AS n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.product_id = ? AND o.status != 'cancelled' AND i.is_gift = 0").bind(id),
    db.prepare('SELECT count(*) AS n FROM waitlist WHERE product_id = ? AND notified_at IS NULL').bind(id),
    db.prepare("SELECT count(*) AS n, coalesce(avg(rating), 0) AS avg FROM reviews WHERE product_id = ? AND status = 'approved'").bind(id),
  ])
  const p = pr.results[0] as (Product & { brand: string | null }) | undefined
  if (!p) return c.json({ error: 'gone' }, 404)
  const media = (md.results as Media[]).filter((m) => m.kind === 'image').slice(0, 10)
  const now = shopPrice(p, offerNow(await catalog(c as unknown as Context<{ Bindings: Env }>)))
  const state = p.deleted_at ? 'deleted' : p.status !== 'live' ? 'hidden' : Number(p.in_stock) ? 'in_stock' : 'sold_out'
  const n = (r: D1Result) => Number((r.results[0] as { n?: number } | undefined)?.n ?? 0)
  return c.json({
    id: p.id, code: p.code, brand: p.brand ?? '', name: p.name_en || p.name_ar, name_ar: p.name_ar !== p.name_en ? p.name_ar : '',
    state, deleted_at: p.deleted_at ? libyaTime(p.deleted_at) : null,
    price: p.price, price_txt: fmtLyd(p.price), today: now.price, today_txt: fmtLyd(now.price), pct: now.pct,
    photos: media.map((m) => ({ s: mediaUrl(m, 900), w: m.width, h: m.height })),
    sold: n(sold), waiting: n(wait),
    reviews: n(rv), rating: Math.round(Number((rv.results[0] as { avg?: number } | undefined)?.avg ?? 0) * 10) / 10,
    shop: `/ar/p/${p.id}`, edit: `/admin/p/${p.id}`,
  }, 200, { 'cache-control': 'private, no-store' })
})
