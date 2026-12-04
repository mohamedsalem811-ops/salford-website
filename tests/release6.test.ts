// Release 6 end to end: «طلب خاص». The request page and its API (up to 5 pieces, private photos, spam limits), the
// "we have it in stock" match, her private page (price → agree → deposit → tracking), and the team's Special orders tab.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import app from '../src/index'
import { makeD1 } from './d1'
import { bumpCatalog } from '../src/lib/catalog'
import { depositOf, restOf, calcPrice, matchProduct, codesIn, soMessage, priceExpired, dayAfter } from '../src/lib/r6'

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
const freshIp = () => `10.6.${Math.floor(++ipN / 250)}.${ipN % 250}`
const get = (path: string, headers: Record<string, string> = {}) => app.request(ORIGIN + path, { headers }, env)
const call = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(ORIGIN + path, { method, headers: { 'content-type': 'application/json', origin: ORIGIN, 'cf-connecting-ip': freshIp(), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }, env)
const send = (path: string, body: unknown, headers: Record<string, string> = {}) => call('POST', path, body, headers)

DB.sqlite.exec(`
  UPDATE settings SET value = '218912345678' WHERE key = 'whatsapp';
  INSERT INTO products (id, code, brand_id, category_id, name_en, name_ar, price, in_stock) VALUES
    (1, '5732414', 'swarovski', 'necklaces', 'Swan Pendant', 'قلادة البجعة', 250000, 1),
    (2, '5600003', 'swarovski', 'rings', 'Sold Ring', '', 200000, 0);
  INSERT INTO media (product_id, kind, source, r2_key, sizes, status) VALUES
    (1, 'image', 'upload', 'p/1/a', '[400,900]', 'ok'), (2, 'image', 'upload', 'p/2/a', '[400,900]', 'ok');
  UPDATE delivery_areas SET price = 15000 WHERE city_id = 1;
  INSERT INTO admins (id, email, pass_hash, salt) VALUES (1, 'owner@shop.test', 'x', 'x');
`)
const adminToken = 'e'.repeat(64)
DB.sqlite.prepare("INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, 1, datetime('now', '+1 hour'))").run(createHash('sha256').update(adminToken).digest('hex'))
const asAdmin = { cookie: `sl_admin=${adminToken}` }
const setS = async (k: string, v: string) => { DB.sqlite.prepare('UPDATE settings SET value = ? WHERE key = ?').run(v, k); await bumpCatalog(DB as never) }
const row = (sql: string, ...a: (string | number | null)[]) => DB.sqlite.prepare(sql).get(...a) as Record<string, string | number | null>
const html = async (path: string, h: Record<string, string> = {}, status = 200) => { const r = await get(path, h); assert.equal(r.status, status, path); return r.text() }
const area = () => Number(row("SELECT id FROM delivery_areas WHERE city_id = 1 ORDER BY sort LIMIT 1").id)

const bytes = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)))
const jpeg = (tag = 'pixels') => bytes([0xff, 0xd8], [0xff, 0xe1, 0x00, 0x0e], 'Exif\0\0', 'GPS123', [0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0], tag, [0xff, 0xd9])
const png = () => bytes([0x89], 'PNG\r\n\x1a\n', 'x'.repeat(50))

let phoneN = 0
type Req = { items?: Record<string, unknown>[]; files?: Record<string, Uint8Array[]>; phone?: string; extra?: Record<string, unknown>; headers?: Record<string, string> }
const request = (r: Req = {}) => {
  const fd = new FormData()
  fd.append('data', JSON.stringify({
    lang: 'ar', name: 'Test Customer', phone: r.phone ?? `09180${String(++phoneN).padStart(5, '0')}`, area_id: area(),
    items: r.items ?? [{ brand: 'tiffany', description: 'Silver heart necklace', color: 'silver', size: '?', qty: 1 }], ...r.extra,
  }))
  for (const [k, list] of Object.entries(r.files ?? {})) list.forEach((b, i) => fd.append(k, new Blob([b], { type: 'image/jpeg' }), `p${i}.jpg`))
  return app.request(ORIGIN + '/api/special', { method: 'POST', headers: { origin: ORIGIN, 'cf-connecting-ip': freshIp(), ...r.headers }, body: fd }, env)
}
const made = async (r: Req = {}) => {
  const res = await request(r)
  assert.equal(res.status, 200, await res.clone().text())
  const d = (await res.json()) as { number: string; url: string }
  const o = row('SELECT * FROM special_orders WHERE number = ?', d.number)
  return { ...d, o, id: Number(o.id), t: String(o.view_token) }
}
const quote = (id: number, price: number, extra: Record<string, unknown> = {}) =>
  DB.sqlite.prepare(`UPDATE special_orders SET status = 'quoted', price = ?, deposit = ?, quoted_at = datetime('now'), valid_until = datetime('now', '+3 days') WHERE id = ?`).run(price, depositOf(price), id) && extra

test('money and matching helpers', () => {
  assert.equal(depositOf(250000), 163000) // 162.5 → 163 dinars
  assert.equal(depositOf(100000), 65000)
  assert.equal(depositOf(1000), 1000)
  assert.equal(restOf({ price: 250000, deposit: 163000, delivery_fee: 15000 }), 102000)
  assert.equal(restOf({ price: 250000, deposit: 163000, delivery_fee: null }), 87000)
  const c = calcPrice({ supplier: 100, currency: 'EUR', rate: 7, shipping: 50, margin: 20, round: 5 })
  assert.equal(c.cost, 750)
  assert.equal(c.suggested % 5, 0)
  assert.ok(c.suggested >= 900)
  assert.equal(c.profit, c.suggested - c.cost)
  assert.deepEqual(codesIn('https://x.com/en/p/5732414.html?a=1'), ['5732414'])
  const ps = [{ code: '5732414', in_stock: 1 }, { code: '5600003', in_stock: 0 }]
  assert.equal(matchProduct(ps, 'see 5732414')?.code, '5732414')
  assert.equal(matchProduct(ps, '5600003'), null) // sold out is not "in stock"
  assert.equal(matchProduct(ps, 'nothing here'), null)
  assert.equal(priceExpired({ status: 'quoted', valid_until: '2000-01-01 00:00:00' }), true)
  assert.equal(priceExpired({ status: 'paid', valid_until: '2000-01-01 00:00:00' }), false)
  assert.match(dayAfter(Date.now(), 15), /^\d{4}-\d{2}-\d{2}$/)
  const msg = soMessage('quote', 'ar', { number: 'SO-101', name: 'Test', price: 250000, deposit: 163000, delivery_fee: 15000, valid_until: '2030-01-01 10:00:00', days_min: 15, days_max: 20, expected_from: '', expected_to: '', deposit_paid_at: null, quote_note: '' } as never, 'https://shop.test/x')
  assert.ok(msg.includes('163') && msg.includes('https://shop.test/x'))
  assert.ok(!msg.includes('محل'))
})

test('switched off: no request page, no entry points, API closed (team can still use it)', async () => {
  assert.equal(row("SELECT value FROM settings WHERE key = 'so_on'").value, '0')
  const r = await get('/ar/special')
  assert.equal(r.status, 302)
  const home = await html('/ar/')
  assert.ok(!home.includes('class="soA"') && !home.includes('/ar/special'))
  assert.equal((await request()).status, 403)
  const team = await html('/ar/special', asAdmin)
  assert.ok(team.includes('class="so-off"') && team.includes('data-so-form'))
  assert.equal((await request({ headers: asAdmin })).status, 200)
})

test('switched on: home card, footer link, empty search box, sold-out button, request page', async () => {
  await setS('so_on', '1')
  const home = await html('/ar/')
  assert.ok(home.includes('class="soA"') && home.includes('اطلب قطعتك'))
  assert.ok(home.includes('href="/ar/special"'))
  const empty = await html('/ar/shop?q=zzzznothing')
  assert.ok(empty.includes('class="so-none"') && empty.includes('/ar/special?q=zzzznothing'))
  const sold = await html('/ar/p/2')
  assert.ok(sold.includes('so-sold') && sold.includes('brand=swarovski'))
  assert.ok(!(await html('/ar/p/1')).includes('so-sold'))
  const page = await html('/ar/special')
  for (const s of ['24 ساعة', '65%', '15–20 يوم', 'مش متأكد/ة', '+ أضف قطعة ثانية', 'أرسل الطلب', 'نرد عليك خلال 24 ساعة على واتساب', 'لا يُسترد', 'id="so-areas"', 'name="website"'])
    assert.ok(page.includes(s), s)
  assert.ok(!page.includes('محل'))
  assert.ok((await html('/en/special')).includes('Request your piece'))
  await setS('so_brands_off', 'apm')
  const less = await html('/ar/special')
  assert.ok(!less.includes('value="apm"') && less.includes('value="tiffany"'))
  assert.equal((await request({ items: [{ brand: 'apm', description: 'x' }] })).status, 422)
  await setS('so_brands_off', '')
})

test('the request: checks, photos kept private, number, link, limits', async () => {
  // checks
  const bad = await request({ items: [{ brand: 'tiffany' }] })
  assert.equal(bad.status, 422)
  assert.deepEqual(((await bad.json()) as { fields: string[] }).fields, ['what:0'])
  assert.equal((await request({ items: Array.from({ length: 6 }, () => ({ brand: 'tiffany', description: 'x' })) })).status, 422)
  assert.equal((await request({ phone: '123' })).status, 422)
  assert.equal((await request({ extra: { area_id: 0, city: '' } })).status, 422)
  assert.equal((await request({ extra: { website: 'http://spam' } })).status, 400)
  assert.equal((await request({ items: [{ brand: 'tiffany', qty: 12, description: 'x' }] })).status, 422)
  assert.equal((await request({ items: [{ brand: 'tiffany' }], files: { p0: [png()] } })).status, 415)
  assert.equal((await request({ items: [{ brand: 'tiffany' }], files: { p0: [jpeg(), jpeg(), jpeg(), jpeg()] } })).status, 422)

  // a good one: 2 pieces, a photo only for the second, the area's delivery price
  const a = await made({
    items: [{ brand: 'tiffany', link: 'https://www.tiffany.com/x', description: '', color: 'silver', size: '52', qty: 2 }, { brand: 'pandora', qty: 1, size: '?' }],
    files: { p1: [jpeg('one'), jpeg('two')] },
  })
  assert.match(a.number, /^SO-\d+$/)
  assert.equal(a.o.status, 'new')
  assert.equal(a.o.delivery_fee, 15000)
  assert.equal(a.o.city, 'طرابلس')
  assert.match(a.t, /^[0-9a-f]{32}$/)
  const items = DB.sqlite.prepare('SELECT * FROM special_order_items WHERE so_id = ? ORDER BY sort').all(a.id) as { id: number; photos: string; size: string; qty: number }[]
  assert.equal(items.length, 2)
  assert.equal(items[0].qty, 2)
  assert.equal(items[1].size, '?')
  const keys = JSON.parse(items[1].photos) as string[]
  assert.equal(keys.length, 2)
  assert.ok(keys.every((k) => /^so\/[0-9a-f]{24}$/.test(k)))
  assert.ok(!Buffer.from(store.get(keys[0])!.bytes).includes(Buffer.from('GPS123'))) // location data removed
  assert.equal(row("SELECT count(*) AS n FROM special_order_events WHERE so_id = ? AND status = 'new'", a.id).n, 1)

  // the photos are private: never from /m/, only with her token (or the team)
  assert.equal((await get(`/m/${keys[0]}`)).status, 404)
  assert.equal((await get(`/api/special/${a.number}/photo/${items[1].id}/0?t=${'0'.repeat(32)}`)).status, 404)
  const ph = await get(`/api/special/${a.number}/photo/${items[1].id}/0?t=${a.t}`)
  assert.equal(ph.status, 200)
  assert.match(ph.headers.get('cache-control') ?? '', /no-store/)
  assert.equal((await get(`/api/special/${a.number}/photo/${items[1].id}/5?t=${a.t}`)).status, 404)
  assert.equal((await get(`/api/special/${a.number}/photo/${items[0].id}/0?t=${a.t}`)).status, 404)

  // her page right after sending: thanks + the link to keep
  const page = await html(`${a.url}&new=1`)
  assert.ok(page.includes('وصلنا طلبك') && page.includes('data-so-copy'))
  assert.ok(page.includes(`طلب خاص رقم ${a.number.slice(3)}`) || page.includes('so-thanks'))
  const r = await get(a.url)
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
  assert.match(r.headers.get('cache-control') ?? '', /no-store/)
  const plain = await r.text()
  assert.ok(plain.includes('استلمنا طلبك') && plain.includes('نحدّث هذه الصفحة مع كل خطوة'))
  assert.ok(!plain.includes('محل') && !plain.includes('so-big'))
  // wrong token, wrong number
  await html(`/ar/special/${a.number}?t=${'1'.repeat(32)}`, {}, 404)
  await html(`/ar/special/SO-99999?t=${a.t}`, {}, 404)

  // limits: 5 a day for one phone
  const phone = '0919999990'
  for (let i = 0; i < 5; i++) assert.equal((await request({ phone })).status, 200)
  assert.equal((await request({ phone })).status, 429)
})

test('"we have it in stock" match', async () => {
  const m = (await (await get('/api/special/match?lang=ar&q=' + encodeURIComponent('https://swarovski.com/5732414.html'))).json()) as { product?: { id: number; url: string } }
  assert.equal(m.product?.id, 1)
  assert.equal(m.product?.url, '/ar/p/1')
  assert.deepEqual(await (await get('/api/special/match?q=5600003')).json(), {})
  assert.deepEqual(await (await get('/api/special/match?q=hello')).json(), {})
})

test('price page → agree (terms required) → deposit page → receipt', async () => {
  await setS('so_lypay', 'LyPay: 0910000000 (Salford)')
  const a = await made()
  quote(a.id, 250000)
  DB.sqlite.prepare("UPDATE special_orders SET quote_note = 'Comes in its blue box' WHERE id = ?").run(a.id)
  const p = await html(a.url)
  for (const s of ['💬', 'ملاحظة منّا:', 'Comes in its blue box', 'العربون الآن (65%)', '163 د.ل', 'الباقي عند الاستلام', '102 د.ل', 'نقداً أو بطاقة أو LyPay', 'التوصيل خلال 15–20 يوم',
    'تدفع من تطبيقك مباشرة', 'مندوب يجيك', 'مهم قبل ما تدفع', 'لا يُسترد', 'نحتفظ بها لك 14 يوم', 'حقك محفوظ', 'نرجّع لك العربون كاملاً', 'نبدّلها لك أو نرجّع لك المبلغ كاملاً',
    'قرأت وفهمت', 'أوافق وأدفع العربون 163 د.ل', 'لا شكراً', '⏳ السعر صالح حتى'])
    assert.ok(p.includes(s), s)
  assert.ok(!p.includes('محل'))
  // courier switched off → only LyPay
  await setS('so_courier_on', '0')
  assert.ok(!(await html(a.url)).includes('value="courier"'))
  assert.equal((await send(`/api/special/${a.number}/agree`, { t: a.t, method: 'courier', terms: true })).status, 422)
  await setS('so_courier_on', '1')

  assert.equal((await send(`/api/special/${a.number}/agree`, { t: a.t, method: 'lypay' })).status, 422) // not ticked
  assert.equal((await send(`/api/special/${a.number}/agree`, { t: a.t, method: 'bank', terms: true })).status, 422)
  assert.equal((await send(`/api/special/${a.number}/agree`, { t: '0'.repeat(32), method: 'lypay', terms: true })).status, 404)
  assert.equal((await send(`/api/special/${a.number}/agree`, { t: a.t, method: 'lypay', terms: true })).status, 200)
  const o = row('SELECT * FROM special_orders WHERE id = ?', a.id)
  assert.equal(o.status, 'agreed')
  assert.equal(o.deposit_method, 'lypay')
  assert.ok(o.terms_ticked_at && o.agreed_at)
  assert.equal((await send(`/api/special/${a.number}/agree`, { t: a.t, method: 'lypay', terms: true })).status, 409) // once
  const dep = await html(a.url)
  assert.ok(dep.includes('LyPay: 0910000000') && dep.includes('data-so-receipt') && dep.includes('لا يمكن إلغاء الطلب بعد دفع العربون'))

  // the receipt
  const rf = (b: Uint8Array, t = a.t) => { const fd = new FormData(); fd.append('t', t); fd.append('photo', new Blob([b], { type: 'image/jpeg' }), 'r.jpg'); return app.request(`${ORIGIN}/api/special/${a.number}/receipt`, { method: 'POST', headers: { origin: ORIGIN, 'cf-connecting-ip': freshIp() }, body: fd }, env) }
  assert.equal((await rf(png())).status, 415)
  assert.equal((await rf(jpeg(), '2'.repeat(32))).status, 404)
  assert.equal((await rf(jpeg())).status, 200)
  const key = String(row('SELECT receipt_key FROM special_orders WHERE id = ?', a.id).receipt_key)
  assert.match(key, /^so\//)
  assert.equal((await get(`/m/${key}`)).status, 404)
  assert.ok((await html(a.url)).includes('وصلنا الإيصال'))

  // courier
  const b = await made()
  quote(b.id, 100000)
  assert.equal((await send(`/api/special/${b.number}/agree`, { t: b.t, method: 'courier', terms: true })).status, 200)
  const cp = await html(b.url)
  assert.ok(cp.includes('نتواصل معك على واتساب ونتفق على موعد المندوب') && !cp.includes('data-so-receipt'))
  DB.sqlite.prepare("UPDATE special_orders SET visit_time = 'Sunday 4–6 pm' WHERE id = ?").run(b.id)
  assert.ok((await html(b.url)).includes('Sunday 4–6 pm'))
})

test('saying no, and an expired price', async () => {
  const a = await made()
  quote(a.id, 100000)
  assert.equal((await send(`/api/special/${a.number}/decline`, { t: a.t })).status, 200)
  const o = row('SELECT status, declined_by FROM special_orders WHERE id = ?', a.id)
  assert.equal(o.status, 'declined')
  assert.equal(o.declined_by, 'customer')
  assert.ok((await html(a.url)).includes('أغلقنا الطلب بناءً على طلبك'))

  // after the deposit she cannot cancel
  const p = await made()
  DB.sqlite.prepare("UPDATE special_orders SET status = 'paid', price = 100000, deposit = 65000, deposit_paid_at = datetime('now') WHERE id = ?").run(p.id)
  assert.equal((await send(`/api/special/${p.number}/decline`, { t: p.t })).status, 409)

  const e = await made()
  quote(e.id, 100000)
  DB.sqlite.prepare("UPDATE special_orders SET valid_until = datetime('now', '-1 hour') WHERE id = ?").run(e.id)
  const page = await html(e.url)
  assert.ok(page.includes('انتهت صلاحية السعر') && page.includes('data-so-renew') && !page.includes('data-so-agree'))
  assert.equal((await send(`/api/special/${e.number}/agree`, { t: e.t, method: 'lypay', terms: true })).status, 409)
  assert.equal((await send(`/api/special/${e.number}/renew`, { t: e.t })).status, 200)
  const r = row('SELECT status, renew_asked_at FROM special_orders WHERE id = ?', e.id)
  assert.equal(r.status, 'new')
  assert.ok(r.renew_asked_at)
})

test('tracking after the deposit: 8 steps, payment summary, lock note, no outside link', async () => {
  const a = await made()
  quote(a.id, 250000)
  DB.sqlite.prepare(`UPDATE special_orders SET status = 'shipping', deposit_method = 'courier', deposit_how = 'card', deposit_paid_at = datetime('now'),
    expected_from = '2030-01-10', expected_to = '2030-01-15' WHERE id = ?`).run(a.id)
  const p = await html(a.url)
  for (const s of ['استلمنا طلبك', 'أرسلنا لك السعر', 'دفعت العربون — 163 د.ل', 'للمندوب، بالبطاقة', 'طلبنا القطعة من المورّد', 'في الطريق إلى ليبيا', 'وصلت ليبيا وفحصناها', 'خرجت للتوصيل', 'تم التسليم',
    'العربون المدفوع', 'باقي القطعة', '87 د.ل', 'تدفع عند الاستلام', '(نقداً أو بطاقة أو LyPay)', '102 د.ل', 'لا يمكن إلغاء الطلب بعد دفع العربون', 'راسلنا على واتساب', 'نحدّث هذه الصفحة مع كل خطوة'])
    assert.ok(p.includes(s), s)
  assert.ok(!p.includes('محل') && !p.includes('so-big') && !p.includes('so-ship'))
  assert.equal((p.match(/<li class="t-/g) ?? []).length, 8)
  const en = await html(a.url.replace('/ar/', '/en/'))
  assert.ok(en.includes('Special order no.') && en.includes('to the courier, by card'))
})

/* ---------- the team's Special orders tab ---------- */
const adm = (path: string, body: unknown = {}) => send('/admin/api' + path, body, asAdmin)

test('admin: needs a login; list with stats, filters, menu count', async () => {
  assert.equal((await get('/admin/special')).status, 302)
  assert.equal((await send('/admin/api/special/1/quote', {})).status, 401)
  const a = await made({ files: { p0: [jpeg()] } })
  const list = await html('/admin/special', asAdmin)
  for (const s of ['Special orders', 'To price', 'Deposit to collect', 'To order', 'On the way', 'deposits held', a.number, 'Send the price', '+ New request', 'Report', 'Settings', `/admin/special/${a.id}/photo/`])
    assert.ok(list.includes(s), s)
  assert.ok((await html('/admin/special?status=delivered', asAdmin)).includes('No requests match'))
  assert.ok((await html(`/admin/special?q=${a.number}`, asAdmin)).includes(a.number))
  assert.ok((await html('/admin/special?brand=tiffany', asAdmin)).includes(a.number))
  assert.ok(!(await html('/admin/special?brand=swarovski', asAdmin)).includes(`>${a.number}<`))
  const todo = (await (await get('/admin/api/special/todo', asAdmin)).json()) as { price: number; total: number }
  assert.ok(todo.price >= 1 && todo.total >= todo.price)
  // her photo: the team can see it; nobody else
  const item = row('SELECT id FROM special_order_items WHERE so_id = ?', a.id).id
  assert.equal((await get(`/admin/special/${a.id}/photo/${item}/0`, asAdmin)).status, 200)
  assert.equal((await get(`/admin/special/${a.id}/photo/${item}/0`)).status, 302)
  assert.equal((await get(`/admin/special/${a.id}/photo/${item}/1`, asAdmin)).status, 404)
})

test('admin: price → WhatsApp → her yes → courier → deposit → steps → delivered, with history', async () => {
  const a = await made({ items: [{ brand: 'tiffany', description: 'Ring', size: '52', qty: 2 }, { brand: 'tiffany', link: 'https://example.com/x', qty: 1 }] })
  const page = await html(`/admin/special/${a.id}`, asAdmin)
  for (const s of ['What she wants', 'Only you see this', 'Supplier price', 'Margin %', 'Round to', 'Price for the customer', 'Save price', 'We have it in stock', 'Can’t get it', 'First order', 'Her orders', 'Open her private page'])
    assert.ok(page.includes(s), s)
  const items = DB.sqlite.prepare('SELECT id FROM special_order_items WHERE so_id = ? ORDER BY sort').all(a.id) as { id: number }[]
  const calc = { supplier: 100, currency: 'EUR', rate: 7, shipping: 50, margin: 30, round: 10 }
  // every piece needs a price
  assert.equal((await adm(`/special/${a.id}/quote`, { items: [{ id: items[0].id, price: '500' }], fee: '', days_min: 15, days_max: 20 })).status, 422)
  assert.equal((await adm(`/special/${a.id}/quote`, { items: items.map((i) => ({ id: i.id, price: '500', calc })), fee: '15', days_min: 20, days_max: 15 })).status, 422)
  assert.equal((await adm(`/special/${a.id}/quote`, { items: items.map((i, n) => ({ id: i.id, price: n ? '250.5' : '1,000', calc })), fee: '15', days_min: 15, days_max: 20, note: 'Blue box' })).status, 200)
  let o = row('SELECT * FROM special_orders WHERE id = ?', a.id)
  assert.equal(o.status, 'quoted')
  assert.equal(o.price, 2250500) // 2 × 1000 + 250.5
  assert.equal(o.deposit, depositOf(2250500)) // 65% rounded up to a dinar
  assert.equal(o.deposit, 1463000)
  assert.equal(o.delivery_fee, 15000)
  assert.equal(o.cost, 3 * 750000) // (100 × 7 + 50) per piece
  assert.ok(o.valid_until && o.quoted_at && o.quote_note === 'Blue box')
  assert.equal(JSON.parse(String(row('SELECT calc FROM special_order_items WHERE id = ?', items[0].id).calc)).rate, 7)
  const q = await html(`/admin/special/${a.id}`, asAdmin)
  assert.ok(q.includes('Send price on WhatsApp') && q.includes('https://wa.me/218918') && q.includes('سعر طلبك الخاص'))
  assert.ok(!q.includes('Send gentle reminder')) // not before a day has passed
  DB.sqlite.prepare("UPDATE special_orders SET quoted_at = datetime('now', '-2 days') WHERE id = ?").run(a.id)
  assert.ok((await html(`/admin/special/${a.id}`, asAdmin)).includes('Send gentle reminder'))
  assert.equal((await adm(`/special/${a.id}/remind`)).status, 200)
  assert.ok(row('SELECT reminded_at FROM special_orders WHERE id = ?', a.id).reminded_at)
  assert.ok(!(await html(`/admin/special/${a.id}`, asAdmin)).includes('Send gentle reminder')) // only one
  // the deposit can't be marked before she agrees
  assert.equal((await adm(`/special/${a.id}/deposit`, { how: 'cash' })).status, 409)
  assert.equal((await send(`/api/special/${a.number}/agree`, { t: a.t, method: 'courier', terms: true })).status, 200)
  assert.equal((await adm(`/special/${a.id}/quote`, { items: items.map((i) => ({ id: i.id, price: '1' })), days_min: 1, days_max: 2 })).status, 409) // price locked once agreed
  const ag = await html(`/admin/special/${a.id}`, asAdmin)
  assert.ok(ag.includes('Courier visit time') && ag.includes('Deposit received') && ag.includes('can’t cancel'))
  assert.equal((await adm(`/special/${a.id}/visit`, { visit_time: 'Sunday 4–6 pm' })).status, 200)
  assert.ok((await html(`/admin/special/${a.id}`, asAdmin)).includes('Send visit time on WhatsApp'))
  assert.ok((await html(a.url)).includes('Sunday 4–6 pm'))
  assert.equal((await adm(`/special/${a.id}/deposit`, { how: 'bank' })).status, 422)
  assert.equal((await adm(`/special/${a.id}/deposit`, { how: 'card' })).status, 200)
  o = row('SELECT * FROM special_orders WHERE id = ?', a.id)
  assert.equal(o.status, 'paid')
  assert.equal(o.deposit_how, 'card')
  assert.match(String(o.expected_from), /^\d{4}-\d{2}-\d{2}$/)
  // she can no longer cancel
  assert.equal((await send(`/api/special/${a.number}/decline`, { t: a.t })).status, 409)
  // team details
  assert.equal((await adm(`/special/${a.id}/after`, { expected_from: '2027-01-10', expected_to: '2027-01-05', supplier_ref: 'X' })).status, 422)
  assert.equal((await adm(`/special/${a.id}/after`, { expected_from: '2027-01-05', expected_to: '2027-01-10', supplier_ref: 'SUP-778', cost: '2000' })).status, 200)
  const her = await html(a.url)
  assert.ok(!her.includes('SUP-778')) // team only
  // steps, one at a time
  for (const st of ['ordered', 'shipping', 'arrived', 'out', 'delivered']) {
    const r = await adm(`/special/${a.id}/next`)
    assert.equal(((await r.json()) as { status: string }).status, st)
  }
  assert.equal((await adm(`/special/${a.id}/next`)).status, 409)
  const done = await html(`/admin/special/${a.id}`, asAdmin)
  assert.ok(done.includes('Damaged or wrong?') && done.includes('Full history'))
  assert.equal((await adm(`/special/${a.id}/refunded`)).status, 409) // nothing to refund yet
  assert.equal((await adm(`/special/${a.id}/issue`, { issue: 'refund' })).status, 200)
  assert.equal((await adm(`/special/${a.id}/refunded`)).status, 200)
  assert.ok(row('SELECT refunded_at FROM special_orders WHERE id = ?', a.id).refunded_at)
  const ev = DB.sqlite.prepare('SELECT status, admin_id FROM special_order_events WHERE so_id = ? ORDER BY id').all(a.id) as { status: string; admin_id: number | null }[]
  assert.deepEqual([...new Set(ev.map((e) => e.status))], ['new', 'quoted', 'agreed', 'paid', 'ordered', 'shipping', 'arrived', 'out', 'delivered'])
  // the report counts it
  const rep = await html('/admin/special/report', asAdmin)
  assert.ok(rep.includes('Revenue') && rep.includes('2,250.5 LYD') && rep.includes('250.5 LYD')) // profit 2250.5 − 2000
})

test('admin: in stock, can’t get it (refund after a deposit), close; customers page', async () => {
  const a = await made()
  assert.equal((await adm(`/special/${a.id}/instock`, { link: `${ORIGIN}/ar/p/1` })).status, 200)
  assert.equal(row('SELECT declined_by FROM special_orders WHERE id = ?', a.id).declined_by, 'instock')
  const p = await html(`/admin/special/${a.id}`, asAdmin)
  assert.ok(p.includes('Send “in stock” on WhatsApp') && p.includes(encodeURIComponent(`${ORIGIN}/ar/p/1`)))
  assert.equal((await adm(`/special/${a.id}/close`)).status, 409) // already closed

  const b = await made()
  quote(b.id, 100000)
  DB.sqlite.prepare("UPDATE special_orders SET status = 'paid', deposit_paid_at = datetime('now') WHERE id = ?").run(b.id)
  assert.equal((await adm(`/special/${b.id}/close`)).status, 409) // after the deposit only "can't get it"
  assert.equal((await adm(`/special/${b.id}/unavailable`)).status, 200)
  const pb = await html(`/admin/special/${b.id}`, asAdmin)
  assert.ok(pb.includes('refund it in full') && pb.includes(encodeURIComponent('نرجّع لك العربون كاملاً')))
  assert.equal((await adm(`/special/${b.id}/refunded`)).status, 200)
  assert.equal((await adm(`/special/${b.id}/refunded`)).status, 409)

  const c = await made({ phone: '0918899001' })
  assert.equal((await adm(`/special/${c.id}/close`)).status, 200)
  assert.equal(row('SELECT declined_by FROM special_orders WHERE id = ?', c.id).declined_by, 'team')
  // a customer with only special orders still has a page, with them listed
  const cust = await html('/admin/customers/0918899001', asAdmin)
  assert.ok(cust.includes('Special orders · 1') && cust.includes(c.number))
})

test('admin: a request typed in by the team, and settings', async () => {
  const fd = (data: Record<string, unknown>, files: Uint8Array[] = []) => {
    const f = new FormData()
    f.append('data', JSON.stringify(data))
    files.forEach((b) => f.append('p0', new Blob([b], { type: 'image/jpeg' }), 'p.jpg'))
    return app.request(ORIGIN + '/admin/api/special', { method: 'POST', headers: { origin: ORIGIN, ...asAdmin }, body: f }, env)
  }
  assert.ok((await html('/admin/special/new', asAdmin)).includes('+ Add another piece'))
  const base = { name: 'Team Customer', phone: '0917766554', city: 'Tripoli', lang: 'en', items: [{ brand: 'tiffany', description: 'Bracelet', qty: 1 }] }
  assert.equal((await fd({ ...base, phone: '12' })).status, 422)
  assert.equal((await fd({ ...base, items: [{ brand: 'nope', description: 'x', qty: 1 }] })).status, 422)
  assert.equal((await fd({ ...base, items: [{ brand: 'tiffany', qty: 1 }] })).status, 422)
  assert.equal((await fd(base, [png()])).status, 415)
  const r = await fd(base, [jpeg()])
  assert.equal(r.status, 200)
  const id = ((await r.json()) as { id: number }).id
  const o = row('SELECT * FROM special_orders WHERE id = ?', id)
  assert.equal(o.source, 'team')
  assert.equal(o.lang, 'en')
  assert.equal(o.number, `SO-${100 + id}`)
  assert.equal(JSON.parse(String(row('SELECT photos FROM special_order_items WHERE so_id = ?', id).photos)).length, 1)
  assert.ok((await html(`/admin/special/${id}`, asAdmin)).includes('Added by the team'))

  // settings: the switch, brands, courier, LyPay, numbers
  assert.ok((await html('/admin/special/settings', asAdmin)).includes('Show special orders on the site'))
  assert.equal((await adm('/special-settings', { on: true, 'brand:tiffany': false, courier: false, lypay: 'LyPay 0910000001', pct: 70, valid: 2, hold: 10, days_min: 10, days_max: 9 })).status, 422)
  assert.equal((await adm('/special-settings', { on: true, 'brand:tiffany': false, courier: false, lypay: 'LyPay 0910000001', pct: 70, valid: 2, hold: 10, days_min: 10, days_max: 14 })).status, 200)
  const s = Object.fromEntries((DB.sqlite.prepare("SELECT key, value FROM settings WHERE key LIKE 'so_%'").all() as { key: string; value: string }[]).map((x) => [x.key, x.value]))
  assert.deepEqual([s.so_on, s.so_brands_off, s.so_courier_on, s.so_lypay, s.so_deposit_pct, s.so_valid_days, s.so_hold_days, s.so_days_min, s.so_days_max], ['1', 'tiffany', '0', 'LyPay 0910000001', '70', '2', '10', '10', '14'])
  const form = await html('/ar/special')
  assert.ok(!form.includes('value="tiffany"')) // switched-off brand isn't offered
  // back to the defaults for the other tests
  await adm('/special-settings', { on: false, courier: true, lypay: '', pct: 65, valid: 3, hold: 14, days_min: 15, days_max: 20 })
  assert.equal(row("SELECT value FROM settings WHERE key = 'so_on'").value, '0')
})
