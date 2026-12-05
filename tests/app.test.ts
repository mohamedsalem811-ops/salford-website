// The whole app against the real database schema: shop pages, a full order, the order link, the admin.
// Run: npm test
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import app from '../src/index'
import { makeD1 } from './d1'

const DB = makeD1()
const env = { DB, PREVIEW_KEY: 'k' } as never
const ORIGIN = 'https://shop.test'
const get = (path: string, headers: Record<string, string> = {}) => app.request(ORIGIN + path, { headers }, env)
const send = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(ORIGIN + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body) }, env)

DB.sqlite.exec(`
  UPDATE settings SET value = '218912345678' WHERE key = 'whatsapp';
  INSERT INTO products (id, code, brand_id, category_id, name_en, short_en, short_ar, price) VALUES
    (1, '5732414', 'swarovski', 'necklaces', 'Swan Pendant', 'Blue crystal swan', 'بجعة كريستال زرقاء', 250000),
    (2, '5600001', 'swarovski', 'bracelets', 'Tennis Bracelet', '', '', 400000),
    (3, '5600002', 'swarovski', 'rings', 'Draft Ring', '', '', 100000);
  UPDATE products SET status = 'draft' WHERE id = 3;
  INSERT INTO media (product_id, kind, source, r2_key, sizes, status) VALUES
    (1, 'image', 'upload', 'p/1/a', '[400,900]', 'ok'), (2, 'image', 'upload', 'p/2/a', '[400,900]', 'ok'), (3, 'image', 'upload', 'p/3/a', '[400]', 'ok');
  INSERT INTO media (product_id, kind, source, r2_key, sizes, status, sort) VALUES (1, 'image', 'upload', 'p/1/first', '[400,900]', 'ok', -1), (1, 'image', 'upload', 'p/1/bad', '[400]', 'broken', 5);
  INSERT INTO admins (id, email, pass_hash, salt) VALUES (1, 'owner@shop.test', 'x', 'x');
`)
const adminToken = 'a'.repeat(64)
DB.sqlite.prepare("INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, 1, datetime('now', '+1 hour'))").run(createHash('sha256').update(adminToken).digest('hex'))
const asAdmin = { cookie: `sl_admin=${adminToken}` }

test('shop pages open', async () => {
  for (const p of ['/ar/', '/en/', '/en/shop', '/ar/brands', '/en/brand/swarovski', '/en/p/1', '/ar/p/1', '/en/cart', '/en/checkout', '/sitemap.xml']) {
    const r = await get(p)
    assert.equal(r.status, 200, p)
  }
  const shop = await (await get('/en/shop')).text()
  assert.ok(shop.includes('Swan Pendant') && shop.includes('Tennis Bracelet'))
  assert.ok(!shop.includes('Draft Ring'), 'drafts stay hidden')
  assert.ok(shop.indexOf('Tennis Bracelet') < shop.indexOf('Swan Pendant'), 'newest first')
  const p1 = await (await get('/en/p/1')).text()
  assert.ok(p1.indexOf('p/1/first') > 0 && p1.indexOf('p/1/first') < p1.indexOf('p/1/a'), 'photos in their set order')
  assert.ok(!p1.includes('p/1/bad'), 'broken photos are left out')
  assert.equal((await get('/en/p/3')).status, 404)
  const r = await get('/en/products?brand=swarovski&cat=necklaces')
  assert.equal(r.status, 301)
  assert.equal(r.headers.get('location'), '/en/brand/swarovski?cat=necklaces')
})

test('cart prices come from the shop', async () => {
  const r = await get('/api/cart?lang=en&ids=1,2,3')
  const d = (await r.json()) as { items: { id: number }[] }
  assert.deepEqual(d.items.map((x) => x.id).sort(), [1, 2])
})

test('a full order: checkout → order link → admin', async () => {
  const bad = await send('/api/orders', { lang: 'en', name: 'Sara', phone: '0981234567', city: 'Benghazi', payment: 'cod_cash', channel: 'whatsapp', items: [{ id: 1, qty: 1 }] })
  assert.equal(bad.status, 422)
  assert.deepEqual(((await bad.json()) as { fields: string[] }).fields, ['phone'])
  const robot = await send('/api/orders', { lang: 'en', name: 'Bot', phone: '0912345678', city: 'X', payment: 'cod_cash', channel: 'whatsapp', website: 'spam', items: [{ id: 1 }] })
  assert.equal(robot.status, 400)

  const r = await send('/api/orders', {
    lang: 'en', name: 'Sara', phone: '٠٩١٢٣٤٥٦٧٨', city: 'Benghazi', address: 'Fwayhat', note: 'gift', payment: 'lypay', channel: 'whatsapp',
    items: [{ id: 1, qty: 2 }, { id: 2, qty: 1 }, { id: 3, qty: 1 }],
  })
  assert.equal(r.status, 200)
  const d = (await r.json()) as { number: string; token: string; message: string; unavailable: unknown[] }
  assert.match(d.number, /^SL-\d+$/)
  assert.match(d.token, /^[0-9a-f]{32}$/)
  assert.ok(d.message.includes('0912345678') && d.message.includes('Swan Pendant') && d.message.includes('900'))
  assert.ok(!d.message.includes('Draft Ring'))

  // the order link works in any browser, and only with its token
  const page = await get(`/en/order/${d.number}?t=${d.token}`)
  assert.equal(page.status, 200)
  const html = await page.text()
  for (const part of ['data-order-page', 'data-open', 'data-msg', 'https://wa.me/218912345678', 'Swan Pendant', 'Tennis Bracelet', '900']) assert.ok(html.includes(part), part)
  assert.equal((await get(`/en/order/${d.number}`)).status, 404)
  assert.equal((await get(`/en/order/${d.number}?t=${'0'.repeat(32)}`)).status, 404)

  // the admin sees it, in Libya time, with its lines
  const list = await get('/admin/orders', asAdmin)
  assert.equal(list.status, 200)
  assert.ok((await list.text()).includes(d.number))
  const id = Number(d.number.slice(3)) - 1000
  const detail = await get(`/admin/orders/${id}`, asAdmin)
  assert.equal(detail.status, 200)
  const dh = await detail.text()
  assert.ok(dh.includes('Swan Pendant') && dh.includes('Tennis Bracelet') && dh.includes('Libya time'))
  const upd = await send(`/admin/api/orders/${id}`, { status: 'confirmed', admin_note: 'called' }, asAdmin)
  assert.equal(upd.status, 200)
  assert.notEqual((await get('/admin/orders')).status, 200, 'admin needs a login')
})

test('admin changes show in the shop at once; other copies within seconds', async () => {
  assert.ok(!(await (await get('/en/p/2')).text()).includes('Out of stock'))
  const t = await send('/admin/api/products/2/toggle', { field: 'in_stock' }, asAdmin)
  assert.equal(t.status, 200)
  assert.ok((await (await get('/en/p/2')).text()).includes('Out of stock'), 'same copy is refreshed straight away')
  const shop = await (await get('/en/shop')).text()
  assert.ok(shop.indexOf('Swan Pendant') < shop.indexOf('Tennis Bracelet'), 'in-stock pieces come first')

  // a change saved through another server copy: visitors here see it after the re-check interval
  mock.timers.enable({ apis: ['Date'], now: Date.now() })
  try {
    await get('/en/p/1') // warm
    DB.sqlite.exec("UPDATE products SET name_en = 'Swan Pendant Renamed' WHERE id = 1; UPDATE settings SET value = 'other' WHERE key = 'catalog_v'")
    assert.ok(!(await (await get('/en/p/1')).text()).includes('Renamed'))
    mock.timers.tick(16_000)
    assert.ok((await (await get('/en/p/1')).text()).includes('Renamed'))
  } finally {
    mock.timers.reset()
  }
})

test('settings: pasted WhatsApp and Instagram links are cleaned', async () => {
  const r = await send('/admin/api/settings', { whatsapp: '091 234 5678', instagram: 'https://www.instagram.com/salford.libya?igsh=abc', facebook: 'facebook.com/SalfordLibya', pay_cod_cash: true, pay_lypay: true }, asAdmin)
  assert.equal(r.status, 200)
  const s = Object.fromEntries(DB.sqlite.prepare('SELECT key, value FROM settings').all().map((x) => [(x as { key: string }).key, (x as { value: string }).value]))
  assert.equal(s.whatsapp, '218912345678')
  assert.equal(s.instagram, 'https://www.instagram.com/salford.libya/')
  assert.equal(s.facebook, 'https://facebook.com/SalfordLibya')
  assert.equal(s.pay_cod_card, '0')
})

test('every page starts with the doctype, so browsers use standards mode (not quirks mode)', async () => {
  const pages: [string, Record<string, string>][] = [
    ['/ar/', {}], ['/en/p/1', {}], ['/en/no-such-page', {}], // storefront, including the not-found page
    ['/admin', asAdmin], ['/admin/orders', asAdmin], ['/admin/login', {}], // admin, signed in and signed out
  ]
  for (const [p, h] of pages) {
    const r = await get(p, h)
    assert.ok((r.headers.get('content-type') || '').includes('text/html'), p)
    const body = await r.text()
    assert.ok(body.startsWith('<!DOCTYPE html><html'), `${p} starts with: ${body.slice(0, 30)}`)
    assert.equal(body.split('<!DOCTYPE').length, 2, `${p} has one doctype`)
  }
})

test('no empty pages for Google (soft 404)', async () => {
  DB.sqlite.exec(`
    INSERT INTO products (id, code, brand_id, category_id, name_en, short_en, short_ar, price) VALUES (40, 'PD-40', 'pandora', 'earrings', 'Heart Studs', '', '', 90000);
    INSERT INTO media (product_id, kind, source, r2_key, sizes, status) VALUES (40, 'image', 'upload', 'p/40/a', '[400]', 'ok');
    UPDATE settings SET value = 'soft404' WHERE key = 'catalog_v';
  `)
  // jump past the catalog re-check interval so this copy sees the new piece
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 })
  try {
    const robots = (h: string) => /<meta name="robots"[^>]*noindex/.test(h)
    // a brand page only offers the categories that brand has pieces in
    const sw = await (await get('/en/brand/swarovski')).text()
    assert.ok(sw.includes('/en/brand/swarovski?cat=necklaces') && !sw.includes('/en/brand/swarovski?cat=earrings'), 'no empty category button on a brand page')
    assert.ok(!robots(sw), 'a brand page with pieces can be on Google')
    const pd = await (await get('/en/brand/pandora')).text()
    assert.ok(pd.includes('/en/brand/pandora?cat=earrings') && !pd.includes('/en/brand/pandora?cat=necklaces'))
    // the shop filtered by a brand does the same
    const shopPd = await (await get('/en/shop?brand=pandora')).text()
    assert.ok(shopPd.includes('cat=earrings') && !shopPd.includes('cat=bracelets'))
    // an empty list, a search, or a brand with nothing yet stays out of Google
    assert.ok(robots(await (await get('/en/brand/swarovski?cat=earrings')).text()), 'empty category list is noindex')
    assert.ok(robots(await (await get('/en/shop?q=zzqqxx')).text()), 'search results are noindex')
    assert.ok(robots(await (await get('/en/shop?q=swan')).text()), 'search results with pieces are noindex too')
    assert.ok(robots(await (await get('/ar/brand/apm')).text()), 'a brand coming soon is noindex')
    assert.ok(!robots(await (await get('/en/shop')).text()) && !robots(await (await get('/en/shop?cat=necklaces')).text()))
    // an old-site piece that no longer exists is a real 404, not a jump to the shop
    assert.equal((await get('/en/product/old-gone-123')).status, 404)
    DB.sqlite.exec("UPDATE products SET legacy_id = 'old-swan' WHERE id = 1; UPDATE settings SET value = 'soft404b' WHERE key = 'catalog_v'")
    mock.timers.tick(60_000)
    const old = await get('/ar/product/old-swan')
    assert.equal(old.status, 301)
    assert.equal(old.headers.get('location'), '/ar/p/1')
  } finally {
    mock.timers.reset()
  }
})
