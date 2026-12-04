/**
 * Release 6 public API for «طلب خاص»: sending a request (up to 5 pieces, 3 private photos each), checking a pasted link
 * or code against what we sell, and the customer's own steps on her private page (agree, decline, ask for a new price,
 * send the LyPay receipt, see her own photos).
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { Env } from '../lib/db'
import { pName, fmtLyd, getSettings } from '../lib/db'
import { catalog } from '../lib/catalog'
import { shopPrice } from '../lib/pricing'
import { firstImage, mediaUrl } from '../lib/media'
import { isLang, type Lang } from '../lib/i18n'
import { normalizePhone, randomToken } from '../lib/orders'
import { stripMetadata, photoType, MAX_REVIEW_PHOTO } from '../lib/r3'
import { clean, ipHashOf, overLimit } from './api'
import { currentAdmin } from '../lib/auth'
import { soSettings, soBrands, matchProduct, loadSpecial, soPhotos, priceExpired, MAX_SO_ITEMS, MAX_SO_PHOTOS } from '../lib/r6'

type C = Context<{ Bindings: Env }>
export const soApi = new Hono<{ Bindings: Env }>()

const SO_TRIES = 5 // requests per connection per hour
const STEP_TRIES = 30 // agree / decline / receipt per connection per hour
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)

export async function readPhotos(files: File[]) {
  const out: Uint8Array[] = []
  for (const f of files) {
    if (f.size > MAX_REVIEW_PHOTO) return null
    const b = stripMetadata(new Uint8Array(await f.arrayBuffer()))
    if (!b) return null
    out.push(b)
  }
  return out
}
export const putPhoto = async (c: { env: Env }, b: Uint8Array) => {
  const key = `so/${randomToken().slice(0, 24)}`
  await c.env.MEDIA.put(key, b, { httpMetadata: { contentType: photoType(b) === 'webp' ? 'image/webp' : 'image/jpeg' } })
  return key
}

/** A new request from the shop's form. Multipart: `data` (JSON) and photos named p0…p4 (the piece they belong to). */
soApi.post('/', async (c) => {
  if (Number(c.req.header('content-length') ?? 0) > MAX_SO_ITEMS * MAX_SO_PHOTOS * MAX_REVIEW_PHOTO + 64 * 1024) return c.json({ error: 'too_large' }, 413)
  let d: Record<string, unknown> = {}
  const files = new Map<number, File[]>()
  try {
    const fd = await c.req.formData()
    for (const [k, v] of fd.entries()) {
      const fv = v as unknown as File | string
      if (k === 'data' && typeof fv === 'string') d = JSON.parse(fv)
      const m = /^p([0-4])$/.exec(k)
      if (m && typeof fv !== 'string' && fv.size) files.set(Number(m[1]), [...(files.get(Number(m[1])) ?? []), fv])
    }
  } catch { return c.json({ error: 'bad_request' }, 400) }
  if (String(d.website ?? '')) return c.json({ error: 'bad_request' }, 400)
  const db = c.env.DB
  const cat = await catalog(c)
  const s = soSettings(cat.settings)
  if (!s.on && !(await currentAdmin(c))) return c.json({ error: 'off' }, 403)
  const lang: Lang = isLang(String(d.lang)) ? (d.lang as Lang) : 'ar'
  const brands = soBrands(cat.brands, s)
  const raw = Array.isArray(d.items) ? (d.items as Record<string, unknown>[]).slice(0, MAX_SO_ITEMS + 1) : []
  const fields: string[] = []
  const name = clean(d.name, 60)
  const phone = normalizePhone(String(d.phone ?? '')) ?? ''
  if (!name) fields.push('name')
  if (!phone) fields.push('phone')
  if (!raw.length || raw.length > MAX_SO_ITEMS) fields.push('items')
  const items = raw.map((it, i) => {
    const qty = Number(it.qty ?? 1)
    const item = {
      brand_id: String(it.brand ?? ''), link: clean(it.link, 300), description: text(it.description, 500), color: clean(it.color, 60),
      size: it.size === '?' ? '?' : clean(it.size, 30), qty: Number.isInteger(qty) && qty >= 1 && qty <= 9 ? qty : 0,
    }
    if (!brands.some((b) => b.id === item.brand_id)) fields.push(`brand:${i}`)
    if (!item.qty) fields.push(`qty:${i}`)
    if (!item.link && !item.description && !files.get(i)?.length) fields.push(`what:${i}`)
    if ((files.get(i)?.length ?? 0) > MAX_SO_PHOTOS) fields.push(`photos:${i}`)
    return item
  })
  // the place: a listed area, or a city typed in
  const areaId = Number(d.area_id) || 0
  const area = areaId ? cat.areas.find((a) => a.id === areaId) : undefined
  const city = area ? cat.cities.find((x) => x.id === area.city_id) : undefined
  const nm = (x: { name_ar: string; name_en: string }) => (lang === 'ar' ? x.name_ar || x.name_en : x.name_en || x.name_ar)
  const cityName = city ? nm(city) : clean(d.city, 60)
  const areaName = area && city && area.name_en !== 'All areas' ? nm(area) : clean(d.area, 60)
  if (!cityName) fields.push('city')
  if (fields.length) return c.json({ error: 'invalid', fields }, 422)

  const photos = new Map<number, Uint8Array[]>()
  for (const [i, list] of files) {
    if (i >= items.length) continue
    const got = await readPhotos(list)
    if (!got) return c.json({ error: 'photo', n: i }, 415)
    photos.set(i, got)
  }
  const ipHash = await ipHashOf(c, 'sl-special:')
  const byPhone = await db.prepare("SELECT count(*) AS n FROM special_orders WHERE phone = ? AND created_at > datetime('now', '-1 day')").bind(phone).first<{ n: number }>()
  if ((byPhone?.n ?? 0) >= 5 || (await overLimit(db, 'special', ipHash, SO_TRIES))) return c.json({ error: 'too_many' }, 429)

  const keys = new Map<number, string[]>()
  for (const [i, list] of photos) keys.set(i, await Promise.all(list.map((b) => putPhoto(c, b))))
  const token = randomToken()
  const fee = area && city ? area.price : null
  const ins = await db.prepare(
    `INSERT INTO special_orders (lang, name, phone, city, area, area_id, note, view_token, ip_hash, delivery_fee, days_min, days_max)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(lang, name, phone, cityName, areaName, area ? area.id : null, text(d.note, 300), token, ipHash, fee, s.daysMin, s.daysMax).first<{ id: number }>()
  const id = ins!.id
  const number = `SO-${100 + id}`
  await db.batch([
    db.prepare('UPDATE special_orders SET number = ? WHERE id = ?').bind(number, id),
    db.prepare("INSERT INTO special_order_events (so_id, status) VALUES (?, 'new')").bind(id),
    ...items.map((it, i) => db.prepare('INSERT INTO special_order_items (so_id, sort, brand_id, link, description, color, size, qty, photos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, i, it.brand_id, it.link, it.description, it.color, it.size, it.qty, JSON.stringify(keys.get(i) ?? []))),
  ])
  return c.json({ ok: true, number, url: `/${lang}/special/${number}?t=${token}` })
})

/** Is the pasted link or code a piece we already sell (in stock)? */
soApi.get('/match', async (c) => {
  const lang: Lang = isLang(c.req.query('lang')) ? (c.req.query('lang') as Lang) : 'ar'
  const cat = await catalog(c)
  const p = matchProduct(cat.products.filter((x) => cat.media.get(x.id)?.length), c.req.query('q') ?? '')
  if (!p) return c.json({})
  const img = firstImage(cat.media.get(p.id) ?? [])
  return c.json({
    product: {
      id: p.id, name: pName(p, lang), brand: cat.allBrands.find((b) => b.id === p.brand_id)?.name ?? '',
      price: fmtLyd(shopPrice(p, null).price), image: img ? mediaUrl(img, 400) : '', url: `/${lang}/p/${p.id}`,
    },
  })
})

/* ---------- the customer's own steps, from her private page ---------- */
async function mine(c: C, body: Record<string, unknown>) {
  const ipHash = await ipHashOf(c, 'sl-sostep:')
  if (await overLimit(c.env.DB, 'sostep', ipHash, STEP_TRIES)) return { err: c.json({ error: 'too_many' }, 429) }
  const got = await loadSpecial(c.env.DB, c.req.param('num') ?? '', String(body.t ?? ''))
  if (!got) return { err: c.json({ error: 'missing' }, 404) }
  return { got }
}
const jsonBody = async (c: C) => { try { return (await c.req.json()) as Record<string, unknown> } catch { return null } }

soApi.post('/:num{SO-[0-9]+}/agree', async (c) => {
  const b = await jsonBody(c)
  if (!b) return c.json({ error: 'bad_request' }, 400)
  const { got, err } = await mine(c, b)
  if (err) return err
  const o = got!.o
  if (o.status !== 'quoted') return c.json({ error: 'state' }, 409)
  if (priceExpired(o)) return c.json({ error: 'expired' }, 409)
  if (b.terms !== true) return c.json({ error: 'invalid', fields: ['terms'] }, 422)
  const s = soSettings(await getSettings(c.env.DB))
  const method = b.method === 'courier' && s.courier ? 'courier' : b.method === 'lypay' ? 'lypay' : ''
  if (!method) return c.json({ error: 'invalid', fields: ['method'] }, 422)
  const r = await c.env.DB.prepare("UPDATE special_orders SET status = 'agreed', agreed_at = datetime('now'), terms_ticked_at = datetime('now'), deposit_method = ? WHERE id = ? AND status = 'quoted'").bind(method, o.id).run()
  if (!r.meta.changes) return c.json({ error: 'state' }, 409)
  await c.env.DB.prepare("INSERT INTO special_order_events (so_id, status, note) VALUES (?, 'agreed', ?)").bind(o.id, method).run()
  return c.json({ ok: true })
})

soApi.post('/:num{SO-[0-9]+}/decline', async (c) => {
  const b = await jsonBody(c)
  if (!b) return c.json({ error: 'bad_request' }, 400)
  const { got, err } = await mine(c, b)
  if (err) return err
  const o = got!.o
  // after the deposit she can no longer cancel
  if (!['new', 'quoted', 'agreed'].includes(o.status) || o.deposit_paid_at) return c.json({ error: 'state' }, 409)
  // guarded again in the UPDATE: the team may mark the deposit received at the same moment
  const r = await c.env.DB.prepare("UPDATE special_orders SET status = 'declined', declined_by = 'customer' WHERE id = ? AND status IN ('new', 'quoted', 'agreed') AND deposit_paid_at IS NULL").bind(o.id).run()
  if (!r.meta.changes) return c.json({ error: 'state' }, 409)
  await c.env.DB.prepare("INSERT INTO special_order_events (so_id, status, note) VALUES (?, 'declined', 'customer')").bind(o.id).run()
  return c.json({ ok: true })
})

/** The price ran out before she answered: she asks for a new one, and the request goes back to "To price". */
soApi.post('/:num{SO-[0-9]+}/renew', async (c) => {
  const b = await jsonBody(c)
  if (!b) return c.json({ error: 'bad_request' }, 400)
  const { got, err } = await mine(c, b)
  if (err) return err
  const o = got!.o
  if (!priceExpired(o)) return c.json({ error: 'state' }, 409)
  const r = await c.env.DB.prepare("UPDATE special_orders SET status = 'new', renew_asked_at = datetime('now') WHERE id = ? AND status = 'quoted'").bind(o.id).run()
  if (!r.meta.changes) return c.json({ error: 'state' }, 409)
  await c.env.DB.prepare("INSERT INTO special_order_events (so_id, status, note) VALUES (?, 'new', 'renew')").bind(o.id).run()
  return c.json({ ok: true })
})

/** The LyPay receipt: one photo (sending again replaces it). Multipart: t, photo. */
soApi.post('/:num{SO-[0-9]+}/receipt', async (c) => {
  if (Number(c.req.header('content-length') ?? 0) > MAX_REVIEW_PHOTO + 16 * 1024) return c.json({ error: 'too_large' }, 413)
  let t = '', photo: File | null = null
  try {
    const fd = await c.req.formData()
    t = String(fd.get('t') ?? '')
    const f = fd.get('photo') as unknown as File | string | null
    if (f && typeof f !== 'string' && f.size) photo = f
  } catch { return c.json({ error: 'bad_request' }, 400) }
  const { got, err } = await mine(c, { t })
  if (err) return err
  const o = got!.o
  if (o.status !== 'agreed') return c.json({ error: 'state' }, 409)
  if (!photo) return c.json({ error: 'invalid', fields: ['photo'] }, 422)
  const b = await readPhotos([photo])
  if (!b) return c.json({ error: 'photo' }, 415)
  const key = await putPhoto(c, b[0])
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE special_orders SET receipt_key = ? WHERE id = ?').bind(key, o.id),
    c.env.DB.prepare("INSERT INTO special_order_events (so_id, status, note) VALUES (?, 'agreed', 'receipt')").bind(o.id),
  ])
  if (o.receipt_key) await c.env.MEDIA.delete(o.receipt_key)
  return c.json({ ok: true })
})

/** Her own photo of piece `item`, photo `n`: only with her private link, never cached by others. */
soApi.get('/:num{SO-[0-9]+}/photo/:item{[0-9]+}/:n{[0-2]}', async (c) => {
  const got = await loadSpecial(c.env.DB, c.req.param('num'), c.req.query('t') ?? '')
  if (!got) return c.notFound()
  const it = got.items.find((x) => x.id === Number(c.req.param('item')))
  const key = it ? soPhotos(it.photos)[Number(c.req.param('n'))] : ''
  return servePrivate(c, key)
})

export async function servePrivate(c: { notFound: () => Response | Promise<Response>; env: Env }, key: string | undefined) {
  if (!key) return c.notFound()
  const obj = await c.env.MEDIA.get(key)
  if (!obj) return c.notFound()
  return new Response(obj.body, {
    headers: { 'content-type': obj.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
  })
}
