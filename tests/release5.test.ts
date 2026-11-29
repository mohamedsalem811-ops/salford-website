// Release 5 end to end: up to 3 photos per review (the team can hide any one), the customer's review page with piece
// cards, the "Ready to ask" list with its one gentle reminder, the new WhatsApp messages, and the mini product preview.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import app from '../src/index'
import { makeD1 } from './d1'
import { askLists, askMessage, remindMessage, piecesOf, parsePhotos, shownPhotos } from '../src/lib/r5'

const store = new Map<string, { bytes: Uint8Array; type: string }>()
const MEDIA = {
  async put(key: string, v: Uint8Array, o?: { httpMetadata?: { contentType?: string } }) { store.set(key, { bytes: new Uint8Array(v), type: o?.httpMetadata?.contentType ?? '' }) },
  async get(key: string) { const x = store.get(key); return x ? { body: x.bytes, httpMetadata: { contentType: x.type } } : null },
  async delete(key: string) { store.delete(key) },
}
const DB = makeD1()
const env = { DB, MEDIA, PREVIEW_KEY: 'k' } as never
const ORIGIN = 'https://shop.test'
let ipN = 0
const freshIp = () => `10.5.${Math.floor(++ipN / 250)}.${ipN % 250}`
const get = (path: string, headers: Record<string, string> = {}) => app.request(ORIGIN + path, { headers }, env)
const call = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(ORIGIN + path, { method, headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }, env)
const send = (path: string, body: unknown, headers: Record<string, string> = {}) => call('POST', path, body, headers)

DB.sqlite.exec(`
  UPDATE settings SET value = '218912345678' WHERE key = 'whatsapp';
  UPDATE settings SET value = '1' WHERE key = 'reviews_on';
  INSERT INTO products (id, code, brand_id, category_id, name_en, name_ar, price, in_stock) VALUES
    (1, '5732414', 'swarovski', 'necklaces', 'Swan Pendant', 'قلادة البجعة', 250000, 1),
    (2, '5600002', 'swarovski', 'bracelets', 'Tennis Bracelet', '', 400000, 1),
    (3, '5600003', 'swarovski', 'rings', 'Sold Ring', '', 200000, 0),
    (4, '5600004', 'swarovski', 'earrings', 'Hidden Studs', '', 150000, 1),
    (5, '5600005', 'swarovski', 'rings', 'Gone Ring', '', 180000, 1);
  INSERT INTO media (product_id, kind, source, r2_key, sizes, status) VALUES
    (1, 'image', 'upload', 'p/1/a', '[400,900]', 'ok'), (1, 'image', 'upload', 'p/1/b', '[400,900]', 'ok'),
    (2, 'image', 'upload', 'p/2/a', '[400,900]', 'ok'), (3, 'image', 'upload', 'p/3/a', '[400,900]', 'ok'),
    (4, 'image', 'upload', 'p/4/a', '[400,900]', 'ok'), (5, 'image', 'upload', 'p/5/a', '[400,900]', 'ok');
  INSERT INTO admins (id, email, pass_hash, salt) VALUES (1, 'owner@shop.test', 'x', 'x');
`)
const adminToken = 'd'.repeat(64)
DB.sqlite.prepare("INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, 1, datetime('now', '+1 hour'))").run(createHash('sha256').update(adminToken).digest('hex'))
const asAdmin = { cookie: `sl_admin=${adminToken}` }
const setting = (k: string) => (DB.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value
const html = async (path: string, h: Record<string, string> = {}) => { const r = await get(path, h); assert.equal(r.status, 200, path); return r.text() }
const row = (sql: string, ...a: (string | number | null)[]) => DB.sqlite.prepare(sql).get(...a) as Record<string, string | number | null>

let phoneN = 0
const order = async (items = [{ id: 1, qty: 1 }], name = 'Sara Ali') => {
  const phone = `09170${String(++phoneN).padStart(5, '0')}`
  const r = await send('/api/orders', { lang: 'en', name, phone, city: 'Benghazi', payment: 'cod_cash', channel: 'whatsapp', items }, { 'cf-connecting-ip': freshIp() })
  assert.equal(r.status, 200, await r.clone().text())
  const d = (await r.json()) as { number: string; token: string }
  const id = Number(row('SELECT id FROM orders WHERE number = ?', d.number).id)
  return { ...d, id, phone }
}
const deliver = async (id: number, daysAgo = 0) => {
  assert.equal((await send(`/admin/api/orders/${id}`, { status: 'delivered', admin_note: '', paid: false }, asAdmin)).status, 200)
  if (daysAgo) DB.sqlite.prepare(`UPDATE order_events SET at = datetime('now', '-${daysAgo} days') WHERE order_id = ? AND status = 'delivered'`).run(id)
}

/* tiny photos: a JPEG with location data, and a PNG (refused) */
const bytes = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)))
const jpeg = (tag = 'pixels') => bytes(
  [0xff, 0xd8], [0xff, 0xe1, 0x00, 0x0e], 'Exif\0\0', 'GPS123',
  [0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0], tag, [0xff, 0xd9],
)
const png = () => bytes([0x89], 'PNG\r\n\x1a\n', 'x'.repeat(50))
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s, 'latin1'))
const post = (files: (Blob | Uint8Array)[], extra: Record<string, string> = {}) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries({ lang: 'en', rating: '5', name: 'Photo Person', product_id: '1', ...extra })) fd.append(k, v)
  files.forEach((f, i) => fd.append('photo', f instanceof Blob ? f : new Blob([f]), `p${i}.jpg`))
  return app.request(ORIGIN + '/api/reviews', { method: 'POST', headers: { origin: ORIGIN, 'cf-connecting-ip': freshIp() }, body: fd }, env)
}
const lastReview = () => row('SELECT * FROM reviews ORDER BY id DESC LIMIT 1')
const keysOf = (r: Record<string, unknown>) => parsePhotos(String(r.photos)).map((p) => p.key)
const act = (id: number | string, b: Record<string, unknown>) => send(`/admin/api/reviews/${id}`, b, asAdmin)

test('migration 0007: a photo saved by the previous build becomes photo 1; the new order columns start empty', () => {
  const db = new DatabaseSync(':memory:')
  const files = ['0001_init.sql', '0002_order_view.sql', '0003_offers_codes_delivery.sql', '0004_tracking_customers_loyalty.sql', '0005_waitlist_reviews_trust.sql', '0006_full_offers.sql']
  for (const f of files) db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'))
  db.exec(`INSERT INTO reviews (name, rating, photo_key) VALUES ('With', 5, 'rv/0123456789abcdef01234567'), ('Without', 4, '')`)
  db.exec(readFileSync(new URL('../migrations/0007_review_photos_ask.sql', import.meta.url), 'utf8'))
  const rows = db.prepare('SELECT name, photos FROM reviews ORDER BY id').all() as { name: string; photos: string }[]
  assert.deepEqual(JSON.parse(rows[0].photos), [{ key: 'rv/0123456789abcdef01234567', hidden: 0 }])
  assert.equal(rows[1].photos, '[]')
  const cols = (db.prepare('PRAGMA table_info(orders)').all() as { name: string; dflt_value: unknown }[]).filter((c) => c.name.startsWith('review_'))
  assert.deepEqual(cols.map((c) => [c.name, c.dflt_value]), [['review_asked_at', null], ['review_reminded_at', null], ['review_skipped_at', null]])
  // an old review read through the new code still has its one photo
  assert.deepEqual(parsePhotos('[]', 'rv/0123456789abcdef01234567'), [{ key: 'rv/0123456789abcdef01234567', hidden: 0 }])
  assert.deepEqual(parsePhotos('not json', 'bad key'), [])
})

test('review form: up to 3 photos, each cleaned of location data; a problem photo is named by its box', async () => {
  const before = store.size
  const four = await post([jpeg('a'), jpeg('b'), jpeg('c'), jpeg('d')])
  assert.equal(four.status, 413)
  assert.deepEqual(await four.json(), { error: 'photos' })
  const bad = await post([new Blob([jpeg()]), new Blob([png()]), new Blob([jpeg()])].map((b) => b))
  assert.equal(bad.status, 415)
  assert.deepEqual(await bad.json(), { error: 'photo', n: 1 })
  const big = await post([new Blob([jpeg()]), new Blob([new Uint8Array(3 * 1024 * 1024 + 10)])])
  assert.equal(big.status, 413)
  assert.deepEqual(await big.json(), { error: 'photo', n: 1 })
  assert.equal(store.size, before, 'nothing is saved when one photo is refused')

  assert.equal((await post([jpeg('one'), jpeg('two'), jpeg('three')].map((b) => new Blob([b])), { text: 'Three photos' })).status, 200)
  const r = lastReview()
  const keys = keysOf(r)
  assert.equal(keys.length, 3)
  assert.equal(r.photo_key, keys[0], 'photo_key is the first photo (the previous build reads it)')
  keys.forEach((k, i) => {
    const b = store.get(k)!.bytes
    assert.ok(!has(b, 'Exif') && !has(b, 'GPS'), 'no location')
    assert.ok(has(b, ['one', 'two', 'three'][i]), 'kept in the customer’s order')
  })
  assert.equal(r.status, 'pending')
  for (let n = 0; n < 3; n++) assert.equal((await get(`/api/review-photo/${r.id}/${n}`)).status, 404, 'private until approved')
  assert.equal((await get(`/api/review-photo/${r.id}/3`)).status, 404, 'only 0 to 2')
})

test('hiding one photo: the others stay on the site, it stays private and can come back; deleting removes them all', async () => {
  assert.equal((await post([jpeg('h1'), jpeg('h2'), jpeg('h3')].map((b) => new Blob([b])), { text: 'Hide test', product_id: '2' })).status, 200)
  const r = lastReview()
  const id = Number(r.id)
  const keys = keysOf(r)
  let page = await html('/admin/reviews', asAdmin)
  assert.ok(page.includes(`data-rv-photos="${id}"`) && page.includes(`data-rv-ph="${id}:2"`))
  assert.ok(page.includes('Approve with 3 photos'))

  let d = await (await act(id, { action: 'photo', n: 0, hidden: true })).json() as Record<string, unknown>
  assert.deepEqual(d, { ok: true, shown: 2, total: 3 })
  assert.equal(lastReview().photo_key, keys[1], 'photo_key moves to the first photo on show')
  page = await html('/admin/reviews', asAdmin)
  assert.ok(page.includes('Approve with 2 photos') && page.includes('Show it'))
  assert.equal((await get(`/admin/reviews/${id}/photo/0`, asAdmin)).status, 200, 'the team still sees a hidden photo')

  assert.equal((await act(id, { action: 'approve' })).status, 200)
  assert.equal((await get(`/api/review-photo/${id}/0`)).status, 404, 'a hidden photo is never public')
  assert.equal((await get(`/api/review-photo/${id}/1`)).status, 200)
  assert.equal((await get(`/api/review-photo/${id}/2`)).status, 200)
  const old = await get(`/api/review-photo/${id}`)
  assert.equal(old.status, 200, 'the previous address shows the first photo on show')
  assert.ok(has(new Uint8Array(await old.arrayBuffer()), 'h2'))
  const shop = await html('/en/p/2')
  assert.ok(shop.includes(`/api/review-photo/${id}/1`) && shop.includes(`/api/review-photo/${id}/2`) && !shop.includes(`/api/review-photo/${id}/0`))
  assert.ok(shop.includes('Customer photos') && shop.includes('data-rvp-group') && shop.includes('rv-phs n2'))
  assert.ok(shop.includes('data-rvp-stars="5"') && shop.includes('data-rvp-by="Photo Person"'))

  // shown again: back on the site at the same address
  d = await (await act(id, { action: 'photo', n: 0, hidden: false })).json() as Record<string, unknown>
  assert.deepEqual(d, { ok: true, shown: 3, total: 3 })
  assert.equal((await get(`/api/review-photo/${id}/0`)).status, 200)
  assert.equal(lastReview().photo_key, keys[0])
  // all hidden: no photo for the previous build either
  for (const n of [0, 1, 2]) await act(id, { action: 'photo', n, hidden: 1 })
  assert.equal(lastReview().photo_key, '')
  assert.equal((await get(`/api/review-photo/${id}`)).status, 404)
  assert.equal((await act(id, { action: 'photo', n: 3, hidden: true })).status, 400)
  assert.equal((await act(id, { action: 'photo', n: 'x', hidden: true })).status, 400)
  assert.equal(keys.filter((k) => store.has(k)).length, 3, 'hidden photos are kept')

  // "Delete all photos" on an approved review: every photo goes, the review stays
  assert.equal((await act(id, { action: 'approve_nophoto' })).status, 200)
  assert.equal(keys.filter((k) => store.has(k)).length, 0)
  assert.deepEqual([lastReview().photos, lastReview().photo_key, lastReview().status], ['[]', '', 'approved'])

  // deleting a review deletes its photos, hidden ones too
  assert.equal((await post([jpeg('x1'), jpeg('x2')].map((b) => new Blob([b])), { product_id: '2', name: 'Del Person' })).status, 200)
  const w = lastReview()
  await act(w.id!, { action: 'photo', n: 1, hidden: true })
  assert.equal((await call('DELETE', `/admin/api/reviews/${w.id}`, undefined, asAdmin)).status, 200)
  assert.equal(keysOf(w).filter((k) => store.has(k)).length, 0)
})

test('shownPhotos keeps each photo’s place, so its address does not change when another is hidden', () => {
  const list = JSON.stringify([{ key: 'rv/aaaaaaaaaaaaaaaaaaaaaaaa', hidden: 1 }, { key: 'rv/bbbbbbbbbbbbbbbbbbbbbbbb', hidden: 0 }, { key: 'nope', hidden: 0 }])
  assert.deepEqual(shownPhotos({ photos: list, photo_key: '' }).map((p) => p.n), [1])
})

test('the customer’s review page: photo cards for each piece, reviewed pieces marked, then “all done”', async () => {
  const o = await order([{ id: 1, qty: 1 }, { id: 2, qty: 2 }])
  await deliver(o.id)
  const url = `/en/review/${o.number}?t=${o.token}`
  let page = await html(url)
  assert.equal((page.match(/<label class="pc">/g) ?? []).length, 2)
  assert.ok(page.includes('class="pc pc-shop"') && page.includes('data-pc-name="Swan Pendant"') && page.includes('data-pc-name="Tennis Bracelet"'))
  assert.match(page, /<input type="radio" name="product_id" value="1" checked/)
  assert.equal((page.match(/data-box/g) ?? []).length, 3, 'three photo boxes')
  assert.ok(page.includes('/m/p/1/a-400'), 'piece photo')
  assert.ok(page.includes('data-next-note') && page.includes('We have your review of every piece'))

  const rv = (pid: string) => post([], { number: o.number, token: o.token, product_id: pid, name: 'Sara' })
  assert.equal((await rv('1')).status, 200)
  page = await html(url)
  assert.ok(page.includes('<label class="pc done">'))
  assert.match(page, /value="1" disabled/)
  assert.match(page, /value="2" checked/)
  assert.equal((await rv('1')).status, 409, 'once per piece')
  assert.equal((await rv('2')).status, 200)
  page = await html(url)
  assert.match(page, /name="product_id" value="" checked/, 'only the shop is left')
  assert.equal((await rv('')).status, 200)
  page = await html(url)
  assert.ok(!page.includes('rv-form'), 'everything reviewed')
})

test('Ready to ask: delivered 2+ days ago, not asked, no review, link still working; one tap marks it asked', async () => {
  const ready = await order([{ id: 1, qty: 1 }], 'Huda Salem'); await deliver(ready.id, 3)
  const soon = await order([{ id: 2, qty: 1 }], 'Soon Person'); await deliver(soon.id, 0)
  const reviewed = await order(); await deliver(reviewed.id, 4)
  assert.equal((await post([], { number: reviewed.number, token: reviewed.token, product_id: '1', name: 'R' })).status, 200)
  const skipped = await order(); await deliver(skipped.id, 5)
  const expired = await order(); await deliver(expired.id, 5)
  DB.sqlite.prepare("UPDATE orders SET created_at = datetime('now', '-61 days') WHERE id = ?").run(expired.id)
  const notYet = await order()

  const ids = (l: { id: number }[]) => l.map((r) => r.id)
  let L = await askLists(DB as unknown as D1Database)
  assert.ok(ids(L.ready).includes(ready.id) && ids(L.soon).includes(soon.id))
  for (const x of [reviewed, expired, notYet]) assert.ok(![...L.ready, ...L.soon, ...L.remind, ...L.waiting].some((r) => r.id === x.id), 'left out')
  const line = L.ready.find((r) => r.id === ready.id)!
  assert.equal(line.days, 3)
  assert.ok(line.linkDays >= 59 && line.linkDays <= 60)
  assert.deepEqual(line.items.map((i) => i.name), ['Swan Pendant'])

  const v = setting('catalog_v')
  const ask = (id: number, what: string) => send(`/admin/api/orders/${id}/review-ask`, { do: what }, asAdmin)
  assert.equal((await ask(skipped.id, 'skip')).status, 200)
  assert.equal(setting('catalog_v'), v, 'marking an order does not refresh the shop')
  L = await askLists(DB as unknown as D1Database)
  assert.ok(!ids(L.ready).includes(skipped.id), 'skipped orders are not suggested')
  await ask(skipped.id, 'unskip')
  assert.ok(ids((await askLists(DB as unknown as D1Database)).ready).includes(skipped.id), 'undo')
  await ask(skipped.id, 'skip')

  // the Reviews page: the list, the WhatsApp message, the score line, the menu count
  let page = await html('/admin/reviews', asAdmin)
  assert.ok(page.includes('Ready to ask') && page.includes(`data-ask-row="${ready.id}"`) && page.includes(`data-ask="${ready.id}:ask"`))
  assert.ok(!page.includes(`data-ask-row="${skipped.id}"`) && !page.includes(`data-ask-row="${expired.id}"`))
  const m = new RegExp(`href="(https://wa\\.me/218${ready.phone.slice(1)}\\?text=[^"]+)"[^>]*data-ask="${ready.id}:ask"`).exec(page)
  assert.ok(m, 'one tap opens WhatsApp')
  const text = decodeURIComponent(m[1].split('text=')[1].replace(/&amp;/g, '&'))
  assert.ok(text.startsWith('Hello Huda, we hope you love your Swan Pendant 🤍'), text)
  assert.ok(text.includes('1 to 3 photos') && text.includes(`${ORIGIN}/en/review/${ready.number}?t=${ready.token}`))
  assert.ok(page.includes(`data-pv="1"`), 'piece thumbnail opens the preview')
  assert.match(page, /Delivered 3 days ago/)
  assert.ok(page.includes('data-ask-score'))
  const todo = async () => (await (await get('/admin/api/reviews/todo', asAdmin)).json()) as { ask: number; approve: number; total: number }
  const t0 = await todo()
  assert.equal(t0.total, t0.ask + t0.approve)
  assert.ok(t0.ask >= 1)

  // asked: moves to "waiting", the count goes down, the order page shows it
  const a = await (await ask(ready.id, 'ask')).json() as Record<string, unknown>
  assert.equal(a.ok, true)
  assert.ok(a.review_asked_at && !a.review_reminded_at)
  const first = row('SELECT review_asked_at FROM orders WHERE id = ?', ready.id).review_asked_at
  await ask(ready.id, 'ask')
  assert.equal(row('SELECT review_asked_at FROM orders WHERE id = ?', ready.id).review_asked_at, first, 'the first time asked is kept')
  assert.equal((await todo()).ask, t0.ask - 1)
  L = await askLists(DB as unknown as D1Database)
  assert.ok(ids(L.waiting).includes(ready.id) && !ids(L.ready).includes(ready.id))
  let op = await html(`/admin/orders/${ready.id}`, asAdmin)
  assert.ok(op.includes('Ask again') && op.includes('data-ask-state') && !op.includes(`data-ask="${ready.id}:remind"`), 'no reminder before 5 days')

  // 5 days later and still nothing: one gentle reminder
  DB.sqlite.prepare("UPDATE orders SET review_asked_at = datetime('now', '-6 days') WHERE id = ?").run(ready.id)
  L = await askLists(DB as unknown as D1Database)
  assert.ok(ids(L.remind).includes(ready.id))
  page = await html('/admin/reviews', asAdmin)
  assert.ok(page.includes(`data-ask="${ready.id}:remind"`) && page.includes('Gentle reminder'))
  op = await html(`/admin/orders/${ready.id}`, asAdmin)
  const rm = /href="(https:\/\/wa\.me\/[^"]+)"[^>]*data-ask="\d+:remind">Send gentle reminder/.exec(op)
  assert.ok(rm, 'the order page offers the reminder too')
  assert.ok(decodeURIComponent(rm[1].split('text=')[1].replace(/&amp;/g, '&')).includes('just a gentle reminder'))
  await ask(ready.id, 'remind')
  L = await askLists(DB as unknown as D1Database)
  assert.ok(![...L.ready, ...L.remind, ...L.waiting].some((r) => r.id === ready.id), 'never a second reminder')
  op = await html(`/admin/orders/${ready.id}`, asAdmin)
  assert.ok(op.includes('Reminder sent') && !op.includes('Send gentle reminder'))
  await ask(ready.id, 'unremind')
  assert.ok(ids((await askLists(DB as unknown as D1Database)).remind).includes(ready.id), 'undo the reminder')
  await ask(ready.id, 'unask')
  assert.ok(ids((await askLists(DB as unknown as D1Database)).ready).includes(ready.id), 'undo the ask')

  assert.equal((await ask(ready.id, 'drop')).status, 400)
  assert.equal((await ask(999999, 'ask')).status, 404)
  assert.notEqual((await get('/admin/api/reviews/todo')).status, 200, 'team only')

  // score: asked orders and how many of them sent a review
  await ask(reviewed.id, 'ask')
  page = await html('/admin/reviews', asAdmin)
  assert.match(page, /<b>1<\/b> asked · <b>1<\/b> reviewed/)

  // reviews switched off: nothing to ask in the menu count, and no panel
  await send('/admin/api/r3-switch', { key: 'reviews_on', on: false }, asAdmin)
  assert.equal((await todo()).ask, 0)
  assert.ok(!(await html('/admin/reviews', asAdmin)).includes('data-ask-panel'))
  await send('/admin/api/r3-switch', { key: 'reviews_on', on: true }, asAdmin)
})

test('messages: name the piece and ask for 1 to 3 photos, in the customer’s language; at most one reminder', () => {
  const o = { name: 'سارة علي', number: 'SL-1001', pieces: ['Swan pendant'], link: 'https://salfordlibya.com/ar/review/SL-1001?t=x' }
  assert.equal(askMessage('ar', o), [
    'مرحباً سارة، نتمنى إن Swan pendant عجبتك 🤍',
    'يسعدنا تشاركينا رأيك مع صورة أو 3 صور للقطعة عليك أو في علبتها 📸',
    'دقيقة وحدة من هنا:',
    o.link,
  ].join('\n'))
  const en = askMessage('en', { ...o, name: 'Sara Ali', pieces: ['Swan pendant', 'Tennis bracelet'] })
  assert.ok(en.startsWith('Hello Sara, we hope you love your Swan pendant and Tennis bracelet 🤍') && en.includes('1 to 3 photos of the pieces') && en.endsWith(o.link))
  assert.ok(askMessage('en', { ...o, name: '', pieces: ['A', 'B', 'C'] }).startsWith('Hello, we hope you love your A and the other pieces'))
  assert.ok(askMessage('ar', { ...o, pieces: [] }).includes('طلبيتك SL-1001'))
  assert.ok(remindMessage('ar', o).includes('تذكير لطيف') && remindMessage('ar', o).includes(o.link))
  assert.ok(remindMessage('en', { ...o, name: 'Sara' }).includes('your thoughts on your Swan pendant with a photo'))
  // the free gift is not named, each piece once
  assert.deepEqual(piecesOf([{ name: 'Swan', is_gift: 0, product_id: 1 }, { name: 'Swan', is_gift: 0, product_id: 1 }, { name: 'Gift Pouch', is_gift: 1, product_id: 9 }]), ['Swan'])
})

test('mini preview: photos, price paid vs today, stock, and what was bought even after the piece is deleted', async () => {
  const peek = async (id: number) => { const r = await get(`/admin/api/products/${id}/peek`, asAdmin); return { status: r.status, cache: r.headers.get('cache-control'), d: (await r.json()) as Record<string, unknown> } }
  const p1 = await peek(1)
  assert.equal(p1.status, 200)
  assert.equal(p1.cache, 'private, no-store')
  assert.equal(p1.d.state, 'in_stock')
  assert.deepEqual([p1.d.code, p1.d.brand, p1.d.name, p1.d.name_ar, p1.d.price_txt, p1.d.shop, p1.d.edit], ['5732414', 'Swarovski', 'Swan Pendant', 'قلادة البجعة', '250', '/ar/p/1', '/admin/p/1'])
  assert.equal((p1.d.photos as unknown[]).length, 2)
  assert.ok(Number(p1.d.sold) >= 1, 'pieces sold come from orders')
  assert.equal((await peek(3)).d.state, 'sold_out')
  DB.sqlite.exec("UPDATE products SET status = 'hidden' WHERE id = 4")
  assert.equal((await peek(4)).d.state, 'hidden')
  assert.equal((await get('/admin/api/products/999/peek', asAdmin)).status, 404)
  assert.notEqual((await get('/admin/api/products/1/peek')).status, 200, 'team only')

  // an order with a piece deleted since: the thumbnail keeps what was bought
  const o = await order([{ id: 5, qty: 2 }, { id: 1, qty: 1 }], 'Mona Faraj')
  DB.sqlite.exec("UPDATE products SET deleted_at = datetime('now') WHERE id = 5")
  const gone = await peek(5)
  assert.equal(gone.d.state, 'deleted')
  assert.ok(String(gone.d.deleted_at).length > 0)
  const op = await html(`/admin/orders/${o.id}`, asAdmin)
  assert.ok(op.includes('class="c-pv"') && op.includes('data-pv="5"') && op.includes('data-pv-name="Gone Ring"') && op.includes('data-pv-paid="180000"'))
  assert.ok(op.includes('data-pv-img="/m/p/5/a-400"'), 'the photo still shows for a deleted piece')

  // the same thumbnails on the customer page and the waiting list
  const cust = await html(`/admin/customers/${o.phone}`, asAdmin)
  assert.ok(cust.includes('data-pv="5"') && cust.includes('<i>×2</i>'), 'with the quantity')
  DB.sqlite.exec("UPDATE settings SET value = '1' WHERE key = 'waitlist_on'")
  DB.sqlite.exec("INSERT INTO waitlist (product_id, name, phone, lang) VALUES (3, 'Wait Person', '0918888888', 'en')")
  assert.ok((await html('/admin/waitlist', asAdmin)).includes('data-pv="3"'))
  const rv = await html('/admin/reviews?show=approved', asAdmin)
  assert.ok(rv.includes('class="pv-t s"'), 'and on each review')
})
