/**
 * Release 6 admin: «طلب خاص» special orders. The list (stats, search, filters), one request's page (what she wants, the
 * team's price calculator, the price she sees, the deposit, the steps after it, one-tap WhatsApp texts), requests the
 * team types in for a WhatsApp/Instagram customer, a small report and the settings (the switch starts OFF).
 * Offers and discount codes never touch special orders: the team sets the price by hand.
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { Env, Brand } from '../lib/db'
import { fmtLyd, getBrands, getSettings, toDirham } from '../lib/db'
import { bumpCatalog } from '../lib/catalog'
import { normalizePhone, randomToken, waCustomer } from '../lib/orders'
import { Shell, libyaTime, libyaDay } from '../views/admin-shell'
import {
  SO_STATUSES, SO_EN, SO_NEXT, SO_STEPS, OPEN_SO, PAID_SO, MAX_SO_ITEMS, MAX_SO_PHOTOS, isSoStatus, soSettings, depositOf, restOf, calcPrice,
  dayAfter, msOf, priceExpired, soUrl, soPhotos, soMessage, type SoRow, type SoItem, type SoStatus, type Calc, type SoMsg,
} from '../lib/r6'
import { readPhotos, putPhoto, servePrivate } from './special-api'
import { MAX_REVIEW_PHOTO } from '../lib/r3'

type Vars = { admin: { id: number; email: string } }
export const r6Pages = new Hono<{ Bindings: Env; Variables: Vars }>()
export const r6Api = new Hono<{ Bindings: Env; Variables: Vars }>()

const lyd = (d: number) => `${fmtLyd(d)} LYD`
/** Dirhams → the number typed in a box ('1250.5'). */
const box = (d: number | null | undefined) => (d == null ? '' : String(d / 1000))
const CURRENCIES = ['EUR', 'USD', 'GBP', 'AED', 'TRY', 'LYD'] as const
const REMIND_AFTER_H = 24
const brandName = (brands: Brand[], id: string) => brands.find((b) => b.id === id)?.name ?? id
const langOf = (o: { lang: string }) => (o.lang === 'en' ? 'en' : 'ar') as 'ar' | 'en'
const stTag = (o: Pick<SoRow, 'status' | 'declined_by'>) => (
  <span class={`tag so-st-${o.status}`}>{o.status === 'declined' ? DECLINED_EN[o.declined_by] ?? 'Declined' : SO_EN[o.status as SoStatus] ?? o.status}</span>
)
const DECLINED_EN: Record<string, string> = {
  customer: 'Declined by her', unavailable: 'Can’t get it', instock: 'We have it in stock', expired: 'Price expired', team: 'Closed by the team',
}
/** Can a reminder about an unanswered price be sent now? One only, a day after the price, while it is still valid. */
const remindDue = (o: SoRow, now = Date.now()) =>
  o.status === 'quoted' && !o.reminded_at && !!o.quoted_at && now - msOf(o.quoted_at) > REMIND_AFTER_H * 3600000 && !priceExpired(o, now)

/** What the team does next, for the list's last column. */
function nextOf(o: SoRow): { text: string; hot: boolean } {
  switch (o.status) {
    case 'new': return { text: o.renew_asked_at ? 'Send a new price' : 'Send the price', hot: true }
    case 'quoted':
      if (priceExpired(o)) return { text: 'Price expired', hot: false }
      return remindDue(o) ? { text: 'Send a reminder', hot: true } : { text: 'Waiting for her answer', hot: false }
    case 'agreed':
      if (o.deposit_method === 'courier') return o.visit_time ? { text: 'Collect the deposit', hot: true } : { text: 'Set the courier visit', hot: true }
      return o.receipt_key ? { text: 'Check the LyPay receipt', hot: true } : { text: 'Waiting for her LyPay', hot: false }
    case 'paid': return { text: 'Order from the supplier', hot: true }
    case 'ordered': return { text: 'Mark “On the way”', hot: false }
    case 'shipping': return { text: 'Mark “Arrived, checked”', hot: false }
    case 'arrived': return { text: 'Send out for delivery', hot: true }
    case 'out': return { text: 'Mark delivered', hot: false }
    case 'delivered': return { text: o.issue ? `Damaged/wrong: ${o.issue}` : '—', hot: !!o.issue && !o.refunded_at && o.issue === 'refund' }
    default: return { text: o.deposit_paid_at && !o.refunded_at ? 'Refund the deposit' : '—', hot: !!o.deposit_paid_at && !o.refunded_at }
  }
}

/** The first photo of each request, for the list. */
const firstPhoto = (items: SoItem[]) => {
  for (const it of items) { const k = soPhotos(it.photos); if (k.length) return { item: it.id, n: 0 } }
  return null
}

/* ---------- the list ---------- */
r6Pages.get('/special', async (c) => {
  const db = c.env.DB
  const q = (c.req.query('q') ?? '').trim().slice(0, 60)
  const st = c.req.query('status') ?? ''
  const brand = (c.req.query('brand') ?? '').slice(0, 40)
  const where: string[] = [], args: (string | number)[] = []
  if (st === 'open') where.push(`o.status IN (${OPEN_SO.map(() => '?').join(',')})`), args.push(...OPEN_SO)
  else if (isSoStatus(st)) where.push('o.status = ?'), args.push(st)
  if (brand) where.push('EXISTS (SELECT 1 FROM special_order_items i WHERE i.so_id = o.id AND i.brand_id = ?)'), args.push(brand)
  if (q) {
    const digits = q.replace(/\D/g, '')
    where.push(`(o.number LIKE ? OR o.name LIKE ?${digits.length >= 3 ? ' OR o.phone LIKE ?' : ''} OR EXISTS (SELECT 1 FROM special_order_items i WHERE i.so_id = o.id AND (i.link LIKE ? OR i.description LIKE ?)))`)
    args.push(`%${q}%`, `%${q}%`, ...(digits.length >= 3 ? [`%${digits}%`] : []), `%${q}%`, `%${q}%`)
  }
  const [{ results }, stats, brands] = await Promise.all([
    db.prepare(`SELECT o.*, (SELECT count(*) FROM orders x WHERE x.phone = o.phone AND x.status != 'cancelled') + (SELECT count(*) FROM special_orders y WHERE y.phone = o.phone AND y.id != o.id) AS prev
      FROM special_orders o ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.id DESC LIMIT 300`).bind(...args).all<SoRow & { prev: number }>(),
    db.prepare(`SELECT coalesce(sum(status = 'new'), 0) AS price, coalesce(sum(status = 'agreed'), 0) AS deposit, coalesce(sum(status = 'paid'), 0) AS ord,
      coalesce(sum(status IN ('ordered', 'shipping')), 0) AS way,
      coalesce(sum(CASE WHEN deposit_paid_at IS NOT NULL AND refunded_at IS NULL AND status != 'delivered' THEN deposit END), 0) AS held FROM special_orders`)
      .first<{ price: number; deposit: number; ord: number; way: number; held: number }>(),
    getBrands(db, true),
  ])
  const ids = results.map((o) => o.id)
  const items = ids.length
    ? (await db.prepare(`SELECT * FROM special_order_items WHERE so_id IN (${ids.map(() => '?').join(',')}) ORDER BY sort, id`).bind(...ids).all<SoItem>()).results
    : []
  const byOrder = new Map<number, SoItem[]>()
  for (const it of items) byOrder.set(it.so_id, [...(byOrder.get(it.so_id) ?? []), it])
  const s = stats ?? { price: 0, deposit: 0, ord: 0, way: 0, held: 0 }
  const settings = soSettings(await getSettings(db))
  const filtered = !!(q || st || brand)
  return c.html(
    <Shell title="Special orders" nav="special">
      <div class="a-head"><h1>Special orders {settings.on ? <span class="tag ok">On</span> : <span class="tag">Off</span>}</h1>
        <div class="a-row"><a class="a-btn" href="/admin/special/report">Report</a><a class="a-btn" href="/admin/special/settings">Settings</a><a class="a-btn p" href="/admin/special/new">+ New request</a></div>
      </div>
      {settings.on ? null : <p class="a-note">Special orders are switched off: customers don’t see them yet. You can still add requests yourself and try the pages. Turn it on in <a href="/admin/special/settings">Settings</a>.</p>}
      <div class="a-stats so-stats">
        <a href="/admin/special?status=new"><b>{s.price}</b>To price</a>
        <a href="/admin/special?status=agreed"><b>{s.deposit}</b>Deposit to collect</a>
        <a href="/admin/special?status=paid"><b>{s.ord}</b>To order</a>
        <a href="/admin/special?status=shipping"><b>{s.way}</b>On the way</a>
        <div><b>{fmtLyd(s.held)}</b>LYD deposits held</div>
      </div>
      <form method="get" class="a-filter so-filter">
        <input type="search" name="q" value={q} placeholder="Number, name, phone, link…" aria-label="Search" />
        <select name="status" aria-label="Status"><option value="">All</option><option value="open" selected={st === 'open'}>Open</option>{SO_STATUSES.map((x) => <option value={x} selected={st === x}>{SO_EN[x]}</option>)}</select>
        <select name="brand" aria-label="Brand"><option value="">All brands</option>{brands.map((b) => <option value={b.id} selected={brand === b.id}>{b.name}</option>)}</select>
        <button class="a-btn">Filter</button>{filtered ? <a class="a-btn" href="/admin/special">Clear</a> : null}
      </form>
      <div class="a-table-wrap">
        <table class="a-table so-list">
          <thead><tr><th>No.</th><th>Piece</th><th>Customer</th><th>Status</th><th class="num">Price</th><th class="num">Deposit</th><th>Next</th></tr></thead>
          <tbody>
            {results.map((o) => {
              const its = byOrder.get(o.id) ?? []
              const ph = firstPhoto(its)
              const nx = nextOf(o)
              return (
                <tr>
                  <td class="c-no"><a href={`/admin/special/${o.id}`}><b>{o.number}</b></a><span class="c-t">{libyaDay(o.created_at)}</span>{o.source === 'team' ? <span class="tag">Team</span> : null}</td>
                  <td class="c-so">
                    <a class="so-th" href={`/admin/special/${o.id}`} aria-hidden="true" tabindex={-1}>{ph ? <img src={`/admin/special/${o.id}/photo/${ph.item}/${ph.n}`} alt="" loading="lazy" width="48" height="48" /> : <span>◇</span>}</a>
                    <span>{[...new Set(its.map((i) => brandName(brands, i.brand_id)))].join(', ')}<br /><span class="a-muted">{its.length} piece{its.length === 1 ? '' : 's'}</span></span>
                  </td>
                  <td class="c-cust"><bdi>{o.name}</bdi>{o.prev > 0 ? <span class="tag ret">Returning</span> : null}<br /><span class="a-muted" dir="ltr">{o.phone}</span></td>
                  <td>{stTag(o)}{priceExpired(o) ? <span class="tag warn">Expired</span> : null}{o.renew_asked_at && o.status === 'new' ? <span class="tag warn">Asked again</span> : null}</td>
                  <td class="num">{o.price ? lyd(o.price) : '—'}</td>
                  <td class="num">{o.deposit ? <>{lyd(o.deposit)}{o.deposit_paid_at ? <><br /><span class={`tag ${o.refunded_at ? '' : 'ok'}`}>{o.refunded_at ? 'Refunded' : 'Paid'}</span></> : null}</> : '—'}</td>
                  <td class={nx.hot ? 'so-hot' : 'a-muted'}>{nx.text}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {results.length ? null : <p class="a-muted">{filtered ? 'No requests match.' : 'No special orders yet.'}</p>}
      </div>
    </Shell>,
  )
})

/** The menu count: requests waiting on the team (to price, deposits to collect, to order). */
r6Api.get('/special/todo', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT coalesce(sum(status = 'new'), 0) AS price, coalesce(sum(status = 'agreed' AND (receipt_key != '' OR deposit_method = 'courier')), 0) AS deposit,
       coalesce(sum(status = 'paid'), 0) AS ord FROM special_orders`,
  ).first<{ price: number; deposit: number; ord: number }>()
  const d = r ?? { price: 0, deposit: 0, ord: 0 }
  return c.json({ ...d, total: d.price + d.deposit + d.ord }, 200, { 'cache-control': 'private, no-store' })
})

/* ---------- one request ---------- */
async function loadSo(db: D1Database, id: number) {
  const o = await db.prepare('SELECT * FROM special_orders WHERE id = ?').bind(id).first<SoRow>()
  if (!o) return null
  const [items, ev] = await db.batch([
    db.prepare('SELECT * FROM special_order_items WHERE so_id = ? ORDER BY sort, id').bind(id),
    db.prepare('SELECT e.status, e.at, e.admin_id, e.note, a.email FROM special_order_events e LEFT JOIN admins a ON a.id = e.admin_id WHERE e.so_id = ? ORDER BY e.id').bind(id),
  ])
  return { o, items: items.results as SoItem[], events: ev.results as { status: string; at: string; admin_id: number | null; note: string; email: string | null }[] }
}
const parseCalc = (raw: string): Partial<Calc> => { try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} } }
const EVENT_NOTE: Record<string, string> = {
  renew: 'she asked for a new price', receipt: 'she sent the LyPay receipt', lypay: 'deposit by LyPay', courier: 'deposit to the courier',
  customer: 'by her', unavailable: 'we can’t get it', instock: 'we have it in stock', team: 'closed by the team', remind: 'reminder sent',
  visit: 'courier visit set', refunded: 'deposit refunded', replace: 'damaged/wrong: replace', refund: 'damaged/wrong: refund',
}

r6Pages.get('/special/:id{[0-9]+}', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const got = await loadSo(db, id)
  if (!got) return c.redirect('/admin/special')
  const { o, items, events } = got
  const [brands, st, prev] = await Promise.all([
    getBrands(db, true),
    getSettings(db),
    db.prepare(`SELECT (SELECT count(*) FROM orders WHERE phone = ? AND status != 'cancelled') AS orders, (SELECT count(*) FROM special_orders WHERE phone = ? AND id != ?) AS special`)
      .bind(o.phone, o.phone, id).first<{ orders: number; special: number }>(),
  ])
  const s = soSettings(st)
  const lang = langOf(o)
  const origin = new URL(c.req.url).origin
  const link = soUrl(origin, lang, o.number, o.view_token)
  const status = (isSoStatus(o.status) ? o.status : 'new') as SoStatus
  const msg = (k: SoMsg, extra = '') => soMessage(k, lang, o, link, extra)
  const send = (k: SoMsg, label: string, primary = true, mark = '', extra = '') => (
    <a class={`a-btn${primary ? ' p' : ''}`} href={waCustomer(o.phone, msg(k, extra))} target="_blank" rel="noopener" data-so-mark={mark ? `${o.id}:${mark}` : undefined}>{label}</a>
  )
  const preview = (k: SoMsg, extra = '') => <details class="a-preview"><summary>Message</summary><pre dir="auto">{msg(k, extra)}</pre></details>
  const expired = priceExpired(o)
  const paid = !!o.deposit_paid_at
  const instockLink = [...events].reverse().find((e) => e.note.startsWith('instock:'))?.note.slice(8) ?? ''
  const nOther = (prev?.orders ?? 0) + (prev?.special ?? 0)
  const stepAt = (k: string) => events.filter((e) => e.status === k).at(-1)?.at
  const reached = (k: (typeof SO_STEPS)[number]) => status !== 'declined' && SO_STEPS.indexOf(k) <= Math.max(SO_STEPS.indexOf(status === 'agreed' ? 'quoted' : status as (typeof SO_STEPS)[number]), 0)
  const canPrice = status === 'new' || status === 'quoted'
  const total = items.reduce((t, i) => t + i.price * i.qty, 0)
  return c.html(
    <Shell title={o.number} nav="special">
      <div class="a-head"><h1>Special order {o.number} {stTag(o)}{expired ? <span class="tag warn">Price expired</span> : null}</h1><a class="a-btn" href="/admin/special">All special orders</a></div>
      <div class="a-cols so-cols">
        <div class="a-card">
          <h2>What she wants</h2>
          {items.map((it, n) => {
            const ph = soPhotos(it.photos)
            const isUrl = /^https?:\/\//i.test(it.link)
            return (
              <div class="so-want">
                <h3>{items.length > 1 ? `Piece ${n + 1} · ` : ''}{brandName(brands, it.brand_id)} <span class="a-muted">× {it.qty}</span>{it.price ? <span class="so-pp">{lyd(it.price)} each</span> : null}</h3>
                {ph.length ? <div class="so-phs">{ph.map((_, k) => <a href={`/admin/special/${o.id}/photo/${it.id}/${k}`} target="_blank" rel="noopener"><img src={`/admin/special/${o.id}/photo/${it.id}/${k}`} alt={`Photo ${k + 1}`} loading="lazy" width="96" height="96" /></a>)}</div> : null}
                <dl class="a-dl">
                  {it.link ? <><dt>{isUrl ? 'Link' : 'Code'}</dt><dd dir="ltr">{isUrl ? <a href={it.link} target="_blank" rel="noopener noreferrer">{it.link.length > 60 ? it.link.slice(0, 60) + '…' : it.link}</a> : <code>{it.link}</code>}</dd></> : null}
                  {it.description ? <><dt>Description</dt><dd dir="auto" class="so-pre">{it.description}</dd></> : null}
                  <dt>Colour</dt><dd dir="auto">{it.color || '—'}</dd>
                  <dt>Size</dt><dd dir="auto">{it.size === '?' ? <span class="tag warn">Not sure</span> : it.size || '—'}</dd>
                </dl>
              </div>
            )
          })}
          {o.note ? <><h3>Her note</h3><p dir="auto" class="so-pre">{o.note}</p></> : null}
        </div>

        <div class="a-card">
          <h2>Customer {nOther > 0 ? <span class="tag ret">Returning · {nOther} other order{nOther === 1 ? '' : 's'}</span> : <span class="tag">First order</span>}</h2>
          <dl class="a-dl">
            <dt>Name</dt><dd dir="auto">{o.name}</dd>
            <dt>Phone</dt><dd dir="ltr">{o.phone} · <a href={waCustomer(o.phone)} target="_blank" rel="noopener">WhatsApp</a> · <a href={`/admin/customers/${o.phone}`}>Her orders</a></dd>
            <dt>Place</dt><dd dir="auto">{[o.city, o.area].filter(Boolean).join(' · ') || '—'}</dd>
            <dt>Language</dt><dd>{lang === 'ar' ? 'Arabic' : 'English'}</dd>
            <dt>From</dt><dd>{o.source === 'team' ? 'Added by the team' : 'The site'}</dd>
            <dt>Received</dt><dd>{libyaTime(o.created_at)} <span class="a-muted">Libya time</span></dd>
            <dt>Her page</dt><dd><a href={link} target="_blank" rel="noopener">Open her private page ↗</a> <button type="button" class="a-btn sm" data-so-copy={link}>Copy link</button></dd>
          </dl>
        </div>

        <div class="a-card">
          <h2>Steps</h2>
          <ol class="so-steps">
            {SO_STEPS.map((k) => <li class={reached(k) ? 'done' : ''}><b>{SO_EN[k as SoStatus]}</b>{reached(k) && stepAt(k) ? <span class="a-muted"> {libyaTime(stepAt(k)!)}</span> : null}</li>)}
          </ol>
          <details class="a-preview"><summary>Full history</summary>
            <ol class="a-hist">{events.map((e) => <li><b>{SO_EN[e.status as SoStatus] ?? e.status}</b>{e.note ? ` · ${EVENT_NOTE[e.note.split(':')[0]] ?? e.note}` : ''} <span class="a-muted">{libyaTime(e.at)}{e.admin_id ? ` · ${e.email ?? 'removed admin'}` : ''}</span></li>)}</ol>
          </details>
          <label class="a-f">Team note <span class="a-muted">(only the team sees it)</span><textarea name="admin_note" rows={2} data-so-note={o.id}>{o.admin_note}</textarea></label>
        </div>

        {canPrice ? (
          <form class="a-card so-price" data-so-quote={o.id} data-pct={s.pct}>
            <h2>Price {status === 'quoted' ? <span class="tag">Sent {o.quoted_at ? libyaDay(o.quoted_at) : ''}</span> : null}</h2>
            {o.renew_asked_at && status === 'new' ? <p class="a-note">She asked for a new price on {libyaDay(o.renew_asked_at)} (the last one expired).</p> : null}
            {items.map((it, n) => {
              const k = parseCalc(it.calc)
              return (
                <fieldset class="so-calc" data-item={it.id} data-qty={it.qty}>
                  <legend>{items.length > 1 ? `Piece ${n + 1} · ` : ''}{brandName(brands, it.brand_id)}{it.qty > 1 ? ` × ${it.qty}` : ''}</legend>
                  <details class="so-k" open={!it.price}>
                    <summary>Calculator <span class="tag">Only you see this</span></summary>
                    <div class="so-kg">
                      <label class="a-f">Supplier price<input name="supplier" inputmode="decimal" value={k.supplier ?? ''} /></label>
                      <label class="a-f">Currency<select name="currency">{CURRENCIES.map((x) => <option selected={(k.currency ?? 'EUR') === x}>{x}</option>)}</select></label>
                      <label class="a-f">Rate (LYD)<input name="rate" inputmode="decimal" value={k.rate ?? ''} /></label>
                      <label class="a-f">Shipping (LYD)<input name="shipping" inputmode="decimal" value={k.shipping ?? ''} /></label>
                      <label class="a-f">Margin %<input name="margin" inputmode="decimal" value={k.margin ?? 30} /></label>
                      <label class="a-f">Round to<select name="round">{[1, 5, 10, 50, 100].map((x) => <option value={x} selected={(k.round ?? 10) === x}>{x} LYD</option>)}</select></label>
                    </div>
                    <p class="so-kout" data-kout>Cost <b data-cost>—</b> · Suggested <b data-sugg>—</b> · Profit <b data-profit>—</b> <button type="button" class="a-btn sm" data-use>Use</button></p>
                  </details>
                  <label class="a-f">Price for her, one piece (LYD)<input name="price" inputmode="decimal" required value={box(it.price || null)} /></label>
                </fieldset>
              )
            })}
            <h3>Price for the customer</h3>
            <div class="a-grid2">
              <label class="a-f">Delivery (LYD) <span class="a-muted">empty = agree in the chat</span><input name="fee" inputmode="decimal" value={box(o.delivery_fee)} /></label>
              <div class="a-f">Delivery days<span class="a-row"><input name="days_min" inputmode="numeric" value={o.days_min} aria-label="From" class="so-n" /> – <input name="days_max" inputmode="numeric" value={o.days_max} aria-label="To" class="so-n" /></span></div>
            </div>
            <p class="so-sum" data-so-sum>Total <b data-total>{lyd(total)}</b> · Deposit {s.pct}% <b data-dep>{lyd(depositOf(total, s.pct))}</b> · On delivery <b data-rest>{lyd(restOf({ price: total, deposit: depositOf(total, s.pct), delivery_fee: o.delivery_fee }))}</b></p>
            <label class="a-f">«ملاحظة منّا» <span class="a-muted">she sees this on her price page (optional)</span><textarea name="note" rows={2} dir="auto">{o.quote_note}</textarea></label>
            <p class="a-muted">The price stays valid {s.validDays} days. If she doesn’t answer, one gentle reminder can be sent after a day.</p>
            <div class="a-sends">
              <button class="a-btn p" type="submit">{status === 'quoted' ? 'Save a new price' : 'Save price'}</button>
            </div>
            {status === 'quoted' ? (
              <div class="so-sendbox">
                <p><b>Price saved.</b> Valid until {o.valid_until ? libyaTime(o.valid_until) : '—'}{o.reminded_at ? ` · reminder sent ${libyaDay(o.reminded_at)}` : ''}</p>
                <div class="a-sends">
                  {send('quote', 'Send price on WhatsApp')}
                  {remindDue(o) ? send('remind', 'Send gentle reminder', false, 'remind') : null}
                </div>
                {preview('quote')}
              </div>
            ) : null}
          </form>
        ) : null}

        {canPrice || status === 'agreed' ? (
          <div class="a-card">
            <h2>Other answers</h2>
            <form class="so-inline" data-so-act={`${o.id}:instock`}>
              <label class="a-f">We have it in stock: shop link (optional)<input name="link" dir="ltr" placeholder={`${origin}/${lang}/p/…`} /></label>
              <button class="a-btn" type="submit">We have it in stock</button>
            </form>
            <div class="a-sends">
              <button type="button" class="a-btn" data-so-act={`${o.id}:unavailable`} data-confirm="Close this request as “Can’t get it”?">Can’t get it</button>
              <button type="button" class="a-btn danger" data-so-act={`${o.id}:close`} data-confirm="Close this request?">Close request</button>
            </div>
            <p class="a-muted">Each one closes the request, then shows the WhatsApp message to send her.</p>
          </div>
        ) : null}

        {status === 'agreed' || paid ? (
          <div class="a-card">
            <h2>Deposit {paid ? <span class="tag ok">Received {libyaDay(o.deposit_paid_at!)}</span> : <span class="tag warn">To collect</span>}</h2>
            <dl class="a-dl">
              <dt>Deposit</dt><dd><b>{lyd(o.deposit)}</b> ({s.pct}%) · on delivery {lyd(restOf(o))}</dd>
              <dt>Her choice</dt><dd>{o.deposit_method === 'courier' ? 'Courier visit (cash or card)' : o.deposit_method === 'lypay' ? 'LyPay' : '—'}</dd>
              {o.terms_ticked_at ? <><dt>Terms ticked</dt><dd>{libyaTime(o.terms_ticked_at)}</dd></> : null}
              {o.deposit_how ? <><dt>Paid by</dt><dd>{{ lypay: 'LyPay', cash: 'Cash to the courier', card: 'Card to the courier' }[o.deposit_how] ?? o.deposit_how}</dd></> : null}
              {o.receipt_key ? <><dt>LyPay receipt</dt><dd><a href={`/admin/special/${o.id}/receipt`} target="_blank" rel="noopener"><img class="so-receipt-th" src={`/admin/special/${o.id}/receipt`} alt="LyPay receipt" width="120" height="120" loading="lazy" /></a></dd></> : null}
            </dl>
            {status === 'agreed' && o.deposit_method === 'courier' ? (
              <form class="so-inline" data-so-visit={o.id}>
                <label class="a-f">Courier visit time <span class="a-muted">she sees this</span><input name="visit_time" dir="auto" value={o.visit_time} placeholder={lang === 'ar' ? 'غداً بين 4 و 6 مساءً' : 'tomorrow between 4 and 6 pm'} maxlength={80} /></label>
                <button class="a-btn" type="submit">Save</button>
                {o.visit_time ? send('visit', 'Send visit time on WhatsApp') : null}
              </form>
            ) : null}
            {status === 'agreed' ? (
              <form class="so-inline" data-so-deposit={o.id}>
                <label class="a-f">Received by<select name="how">
                  {o.deposit_method === 'courier' ? <><option value="cash">Cash to the courier</option><option value="card">Card to the courier</option><option value="lypay">LyPay</option></> : <><option value="lypay">LyPay</option><option value="cash">Cash</option><option value="card">Card</option></>}
                </select></label>
                <button class="a-btn p" type="submit">Deposit received</button>
              </form>
            ) : null}
            <p class="so-warn-a">After the deposit she can’t cancel and the deposit isn’t refunded, except when we can’t get the piece (full refund) or it arrives damaged or wrong (replace or refund, her choice).</p>
          </div>
        ) : null}

        {paid ? (
          <form class="a-card" data-so-after={o.id}>
            <h2>After the deposit</h2>
            <div class="a-grid2">
              <label class="a-f">Expected from <span class="a-muted">she sees this</span><input type="date" name="expected_from" value={o.expected_from} /></label>
              <label class="a-f">Expected to<input type="date" name="expected_to" value={o.expected_to} /></label>
              <label class="a-f">Supplier order no. <span class="a-muted">team only</span><input name="supplier_ref" value={o.supplier_ref} dir="ltr" maxlength={80} /></label>
              <label class="a-f">Our cost, delivered to Libya (LYD) <span class="a-muted">team only</span><input name="cost" inputmode="decimal" value={box(o.cost || null)} /></label>
            </div>
            <div class="a-sends">
              <button class="a-btn" type="submit">Save</button>
              {status === 'paid' || status === 'ordered' ? <button type="button" class="a-btn" data-so-act={`${o.id}:unavailable`} data-confirm={`We can’t get it: close the request? Her deposit of ${lyd(o.deposit)} is refunded in full.`}>Can’t get it</button> : null}
              {SO_NEXT[status] ? <button type="button" class="a-btn p" data-so-next={o.id}>Next step: {SO_EN[SO_NEXT[status]!]}</button> : null}
              {status !== 'declined' ? send(status, 'Send update on WhatsApp', false) : null}
            </div>
            {status !== 'declined' ? preview(status) : null}
            {status === 'delivered' ? (
              <div class="so-issue">
                <label class="a-f">Damaged or wrong? <span class="a-muted">replace or refund, her choice</span><select name="issue" data-so-issue={o.id}>
                  <option value="" selected={!o.issue}>No problem</option><option value="replace" selected={o.issue === 'replace'}>Replace it</option><option value="refund" selected={o.issue === 'refund'}>Refund</option>
                </select></label>
              </div>
            ) : null}
            {status === 'delivered' && o.issue === 'refund' && !o.refunded_at ? <button type="button" class="a-btn danger" data-so-act={`${o.id}:refunded`} data-confirm={`Mark the deposit of ${lyd(o.deposit)} as refunded?`}>Deposit refunded</button> : null}
            {o.refunded_at ? <p><span class="tag">Deposit refunded {libyaDay(o.refunded_at)}</span></p> : null}
          </form>
        ) : null}

        {status === 'declined' ? (
          <div class="a-card">
            <h2>Closed · {DECLINED_EN[o.declined_by] ?? 'Declined'}</h2>
            {o.declined_by === 'unavailable' ? <><div class="a-sends">{send('unavailable', 'Send “can’t get it” on WhatsApp')}</div>{preview('unavailable')}</>
              : o.declined_by === 'instock' ? <><div class="a-sends">{send('instock', 'Send “in stock” on WhatsApp', true, '', instockLink)}</div>{preview('instock', instockLink)}</>
              : o.declined_by === 'customer' ? <p class="a-muted">She said no thanks on her page.</p>
              : <div class="a-sends">{send('declined', 'Send “closed” on WhatsApp', false)}</div>}
            {paid && !o.refunded_at ? <p class="so-warn-a">She paid a deposit of {lyd(o.deposit)}: refund it in full, then mark it below.</p> : null}
            {paid && !o.refunded_at ? <button type="button" class="a-btn danger" data-so-act={`${o.id}:refunded`} data-confirm={`Mark the deposit of ${lyd(o.deposit)} as refunded?`}>Deposit refunded</button> : null}
          </div>
        ) : null}
      </div>
    </Shell>,
  )
})

/* private images: the team's view of her photos and the LyPay receipt */
r6Pages.get('/special/:id{[0-9]+}/photo/:item{[0-9]+}/:n{[0-2]}', async (c) => {
  const it = await c.env.DB.prepare('SELECT photos FROM special_order_items WHERE id = ? AND so_id = ?').bind(Number(c.req.param('item')), Number(c.req.param('id'))).first<{ photos: string }>()
  return servePrivate(c, it ? soPhotos(it.photos)[Number(c.req.param('n'))] : '')
})
r6Pages.get('/special/:id{[0-9]+}/receipt', async (c) => {
  const o = await c.env.DB.prepare('SELECT receipt_key FROM special_orders WHERE id = ?').bind(Number(c.req.param('id'))).first<{ receipt_key: string }>()
  return servePrivate(c, o?.receipt_key && /^so\/[0-9a-f]{24}$/.test(o.receipt_key) ? o.receipt_key : '')
})

/* ---------- the team's actions ---------- */
type Ctx = Context<{ Bindings: Env; Variables: Vars }>
const body = async (c: Ctx) => { try { return (await c.req.json()) as Record<string, unknown> } catch { return {} as Record<string, unknown> } }
const getRow = (c: Ctx) => c.env.DB.prepare('SELECT * FROM special_orders WHERE id = ?').bind(Number(c.req.param('id'))).first<SoRow>()
const event = (c: Ctx, id: number, status: string, note = '') => c.env.DB.prepare('INSERT INTO special_order_events (so_id, status, admin_id, note) VALUES (?, ?, ?, ?)').bind(id, status, c.get('admin').id, note)
const ymd = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : '')
const lydIn = (v: unknown, max = 1e6) => { const s = String(v ?? '').trim().replace(/,/g, ''); if (!s) return null; const n = Number(s); return Number.isFinite(n) && n >= 0 && n <= max ? toDirham(n) : NaN }
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1e7 ? n : 0 }

r6Api.post('/special/:id{[0-9]+}/quote', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  if (o.status !== 'new' && o.status !== 'quoted') return c.json({ error: 'This request already has an answer' }, 409)
  const b = await body(c)
  const db = c.env.DB
  const { results: items } = await db.prepare('SELECT * FROM special_order_items WHERE so_id = ?').bind(o.id).all<SoItem>()
  const given = Array.isArray(b.items) ? (b.items as Record<string, unknown>[]) : []
  const rows: { id: number; price: number; calc: string; cost: number; qty: number }[] = []
  for (const it of items) {
    const g = given.find((x) => Number(x.id) === it.id)
    const price = lydIn(g?.price)
    if (price == null || Number.isNaN(price) || price <= 0) return c.json({ error: 'Type a price for every piece' }, 422)
    const k = (g?.calc ?? {}) as Record<string, unknown>
    const calc: Calc = { supplier: num(k.supplier), currency: CURRENCIES.includes(k.currency as never) ? String(k.currency) : 'EUR', rate: num(k.rate), shipping: num(k.shipping), margin: num(k.margin), round: num(k.round) || 1 }
    rows.push({ id: it.id, price, calc: JSON.stringify(calc), cost: toDirham(calcPrice(calc).cost), qty: it.qty })
  }
  const fee = lydIn(b.fee, 10000)
  if (Number.isNaN(fee)) return c.json({ error: 'Check the delivery price' }, 422)
  const dmin = Number(b.days_min), dmax = Number(b.days_max)
  if (!Number.isInteger(dmin) || !Number.isInteger(dmax) || dmin < 1 || dmax < dmin || dmax > 180) return c.json({ error: 'Check the delivery days' }, 422)
  const s = soSettings(await getSettings(db))
  const price = rows.reduce((t, r) => t + r.price * r.qty, 0)
  const cost = rows.every((r) => r.cost) ? rows.reduce((t, r) => t + r.cost * r.qty, 0) : 0
  const note = String(b.note ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 400)
  await db.batch([
    ...rows.map((r) => db.prepare('UPDATE special_order_items SET price = ?, calc = ? WHERE id = ?').bind(r.price, r.calc, r.id)),
    db.prepare(`UPDATE special_orders SET status = 'quoted', price = ?, deposit = ?, delivery_fee = ?, days_min = ?, days_max = ?, quote_note = ?, cost = ?,
      quoted_at = datetime('now'), valid_until = datetime('now', '+${s.validDays} days'), reminded_at = NULL WHERE id = ? AND status IN ('new', 'quoted')`)
      .bind(price, depositOf(price, s.pct), fee, dmin, dmax, note, cost, o.id),
    event(c, o.id, 'quoted'),
  ])
  return c.json({ ok: true })
})

/** Close a request before the deposit (or after it, when we can't get the piece). */
r6Api.post('/special/:id{[0-9]+}/:act{instock|unavailable|close}', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  const act = c.req.param('act')
  const before = ['new', 'quoted', 'agreed'].includes(o.status) && !o.deposit_paid_at
  // after the deposit only "can't get it" may close it (and the deposit is refunded in full)
  if (!(before || (act === 'unavailable' && ['paid', 'ordered'].includes(o.status)))) return c.json({ error: 'This request can’t be closed now' }, 409)
  const b = await body(c)
  const shop = String(b.link ?? '').trim()
  const okLink = /^https?:\/\/[^\s]{3,300}$/.test(shop) ? shop : ''
  const by = act === 'close' ? 'team' : act
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE special_orders SET status = 'declined', declined_by = ? WHERE id = ?").bind(by, o.id),
    event(c, o.id, 'declined', act === 'instock' && okLink ? `instock:${okLink}` : by),
  ])
  return c.json({ ok: true })
})

r6Api.post('/special/:id{[0-9]+}/visit', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  if (o.status !== 'agreed') return c.json({ error: 'Not waiting for a deposit' }, 409)
  const v = String((await body(c)).visit_time ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80)
  await c.env.DB.batch([c.env.DB.prepare('UPDATE special_orders SET visit_time = ? WHERE id = ?').bind(v, o.id), event(c, o.id, 'agreed', 'visit')])
  return c.json({ ok: true })
})

r6Api.post('/special/:id{[0-9]+}/deposit', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  if (o.status !== 'agreed') return c.json({ error: 'Not waiting for a deposit' }, 409)
  const how = String((await body(c)).how ?? '')
  if (!['lypay', 'cash', 'card'].includes(how)) return c.json({ error: 'Choose how it was paid' }, 422)
  const now = Date.now()
  const r = await c.env.DB.prepare(`UPDATE special_orders SET status = 'paid', deposit_how = ?, deposit_paid_at = datetime('now'),
      expected_from = CASE WHEN expected_from = '' THEN ? ELSE expected_from END, expected_to = CASE WHEN expected_to = '' THEN ? ELSE expected_to END
    WHERE id = ? AND status = 'agreed'`).bind(how, dayAfter(now, o.days_min), dayAfter(now, o.days_max), o.id).run()
  if (!r.meta.changes) return c.json({ error: 'Not waiting for a deposit' }, 409)
  await event(c, o.id, 'paid', how).run()
  return c.json({ ok: true })
})

r6Api.post('/special/:id{[0-9]+}/after', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  if (!o.deposit_paid_at) return c.json({ error: 'Only after the deposit' }, 409)
  const b = await body(c)
  const from = ymd(b.expected_from), to = ymd(b.expected_to)
  if (from && to && to < from) return c.json({ error: 'The “to” date is before the “from” date' }, 422)
  const cost = lydIn(b.cost)
  if (Number.isNaN(cost)) return c.json({ error: 'Check the cost' }, 422)
  await c.env.DB.prepare('UPDATE special_orders SET expected_from = ?, expected_to = ?, supplier_ref = ?, cost = ? WHERE id = ?')
    .bind(from, to, String(b.supplier_ref ?? '').trim().slice(0, 80), cost ?? 0, o.id).run()
  return c.json({ ok: true })
})

r6Api.post('/special/:id{[0-9]+}/next', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  const to = isSoStatus(o.status) ? SO_NEXT[o.status] : undefined
  if (!to) return c.json({ error: 'No next step' }, 409)
  const r = await c.env.DB.prepare('UPDATE special_orders SET status = ? WHERE id = ? AND status = ?').bind(to, o.id, o.status).run()
  if (!r.meta.changes) return c.json({ error: 'Changed meanwhile, reload' }, 409)
  await event(c, o.id, to).run()
  return c.json({ ok: true, status: to })
})

r6Api.post('/special/:id{[0-9]+}/issue', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  if (o.status !== 'delivered') return c.json({ error: 'Only after delivery' }, 409)
  const issue = String((await body(c)).issue ?? '')
  if (!['', 'replace', 'refund'].includes(issue)) return c.json({ error: 'bad_request' }, 400)
  await c.env.DB.batch([c.env.DB.prepare('UPDATE special_orders SET issue = ? WHERE id = ?').bind(issue, o.id), event(c, o.id, 'delivered', issue || 'issue cleared')])
  return c.json({ ok: true })
})

r6Api.post('/special/:id{[0-9]+}/refunded', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  if (!o.deposit_paid_at || o.refunded_at || !(o.status === 'declined' || o.issue === 'refund')) return c.json({ error: 'Nothing to refund' }, 409)
  await c.env.DB.batch([c.env.DB.prepare("UPDATE special_orders SET refunded_at = datetime('now') WHERE id = ?").bind(o.id), event(c, o.id, o.status, 'refunded')])
  return c.json({ ok: true })
})

r6Api.post('/special/:id{[0-9]+}/remind', async (c) => {
  const o = await getRow(c)
  if (!o) return c.json({ error: 'missing' }, 404)
  if (o.status !== 'quoted' || o.reminded_at) return c.json({ ok: true })
  await c.env.DB.batch([c.env.DB.prepare("UPDATE special_orders SET reminded_at = datetime('now') WHERE id = ?").bind(o.id), event(c, o.id, 'quoted', 'remind')])
  return c.json({ ok: true })
})

r6Api.post('/special/:id{[0-9]+}/note', async (c) => {
  const v = String((await body(c)).admin_note ?? '').slice(0, 2000)
  const r = await c.env.DB.prepare('UPDATE special_orders SET admin_note = ? WHERE id = ?').bind(v, Number(c.req.param('id'))).run()
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: 'missing' }, 404)
})

/* ---------- a request the team types in (from a WhatsApp or Instagram chat) ---------- */
r6Pages.get('/special/new', async (c) => {
  const brands = await getBrands(c.env.DB, true)
  return c.html(
    <Shell title="New special order" nav="special">
      <div class="a-head"><h1>New special order</h1><a class="a-btn" href="/admin/special">All special orders</a></div>
      <form class="so-new" data-so-new>
        <section class="a-card">
          <h2>Customer</h2>
          <div class="a-grid2">
            <label class="a-f">Name<input name="name" required maxlength={60} dir="auto" /></label>
            <label class="a-f">WhatsApp number<input name="phone" required inputmode="tel" dir="ltr" placeholder="091 234 5678" /></label>
            <label class="a-f">City<input name="city" required maxlength={60} dir="auto" /></label>
            <label class="a-f">Area<input name="area" maxlength={60} dir="auto" /></label>
            <label class="a-f">Her language<select name="lang"><option value="ar">Arabic</option><option value="en">English</option></select></label>
            <label class="a-f">Note<input name="note" maxlength={300} dir="auto" /></label>
          </div>
        </section>
        {Array.from({ length: MAX_SO_ITEMS }, (_, i) => (
          <section class="a-card so-newp" data-piece={i} hidden={i > 0}>
            <h2>Piece {i + 1}{i > 0 ? <button type="button" class="a-btn sm" data-so-rm>Remove</button> : null}</h2>
            <div class="a-grid2">
              <label class="a-f">Brand<select name="brand"><option value="">Choose…</option>{brands.map((b) => <option value={b.id}>{b.name}</option>)}</select></label>
              <label class="a-f">Link or code<input name="link" maxlength={300} dir="ltr" /></label>
              <label class="a-f">Colour<input name="color" maxlength={60} dir="auto" /></label>
              <label class="a-f">Size<input name="size" maxlength={30} dir="auto" placeholder="? = not sure" /></label>
              <label class="a-f">Quantity<input name="qty" inputmode="numeric" value="1" /></label>
              <label class="a-f">Photos (up to {MAX_SO_PHOTOS})<input type="file" name="photos" accept="image/*" multiple /></label>
            </div>
            <label class="a-f">Description<textarea name="description" rows={2} maxlength={500} dir="auto"></textarea></label>
          </section>
        ))}
        <div class="a-sends">
          <button type="button" class="a-btn" data-so-addp>+ Add another piece</button>
          <button class="a-btn p" type="submit">Save request</button>
        </div>
        <p class="a-muted">Photos are made smaller on this device and their location data removed. They stay private: only the team and the customer (with her link) can see them.</p>
      </form>
    </Shell>,
  )
})

r6Api.post('/special', async (c) => {
  if (Number(c.req.header('content-length') ?? 0) > MAX_SO_ITEMS * MAX_SO_PHOTOS * MAX_REVIEW_PHOTO + 64 * 1024) return c.json({ error: 'Too large' }, 413)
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
  const db = c.env.DB
  const brands = await getBrands(db, true)
  const t = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max)
  const name = t(d.name, 60), phone = normalizePhone(String(d.phone ?? '')) ?? '', city = t(d.city, 60)
  if (!name) return c.json({ error: 'Type her name' }, 422)
  if (!phone) return c.json({ error: 'Check the WhatsApp number' }, 422)
  if (!city) return c.json({ error: 'Type the city' }, 422)
  const raw = Array.isArray(d.items) ? (d.items as Record<string, unknown>[]) : []
  if (!raw.length || raw.length > MAX_SO_ITEMS) return c.json({ error: 'Add 1 to 5 pieces' }, 422)
  const items = []
  for (const [i, it] of raw.entries()) {
    const qty = Number(it.qty ?? 1)
    const x = { brand_id: String(it.brand ?? ''), link: t(it.link, 300), description: t(it.description, 500), color: t(it.color, 60), size: t(it.size, 30), qty }
    if (!brands.some((b) => b.id === x.brand_id)) return c.json({ error: `Choose the brand of piece ${i + 1}` }, 422)
    if (!Number.isInteger(qty) || qty < 1 || qty > 9) return c.json({ error: `Check the quantity of piece ${i + 1}` }, 422)
    if (!x.link && !x.description && !files.get(i)?.length) return c.json({ error: `Piece ${i + 1}: add a link, a description or a photo` }, 422)
    if ((files.get(i)?.length ?? 0) > MAX_SO_PHOTOS) return c.json({ error: `Piece ${i + 1}: up to ${MAX_SO_PHOTOS} photos` }, 422)
    items.push(x)
  }
  const keys = new Map<number, string[]>()
  for (const [i, list] of files) {
    if (i >= items.length) continue
    const got = await readPhotos(list)
    if (!got) return c.json({ error: `Piece ${i + 1}: a photo could not be read (JPEG or WebP, under 3 MB)` }, 415)
    keys.set(i, await Promise.all(got.map((b) => putPhoto(c, b))))
  }
  const s = soSettings(await getSettings(db))
  const lang = d.lang === 'en' ? 'en' : 'ar'
  const ins = await db.prepare(`INSERT INTO special_orders (lang, source, name, phone, city, area, note, view_token, days_min, days_max) VALUES (?, 'team', ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(lang, name, phone, city, t(d.area, 60), t(d.note, 300), randomToken(), s.daysMin, s.daysMax).first<{ id: number }>()
  const id = ins!.id
  await db.batch([
    db.prepare('UPDATE special_orders SET number = ? WHERE id = ?').bind(`SO-${100 + id}`, id),
    event(c, id, 'new', 'team'),
    ...items.map((it, i) => db.prepare('INSERT INTO special_order_items (so_id, sort, brand_id, link, description, color, size, qty, photos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, i, it.brand_id, it.link, it.description, it.color, it.size === '?' ? '?' : it.size, it.qty, JSON.stringify(keys.get(i) ?? []))),
  ])
  return c.json({ ok: true, id })
})

/* ---------- report ---------- */
r6Pages.get('/special/report', async (c) => {
  const db = c.env.DB
  const row = (since: string) => db.prepare(
    `SELECT count(*) AS n, coalesce(sum(quoted_at IS NOT NULL), 0) AS quoted, coalesce(sum(deposit_paid_at IS NOT NULL), 0) AS paid,
       coalesce(sum(status = 'delivered'), 0) AS delivered, coalesce(sum(status = 'declined'), 0) AS declined,
       coalesce(sum(CASE WHEN status = 'delivered' THEN price END), 0) AS revenue,
       coalesce(sum(CASE WHEN status = 'delivered' AND cost > 0 THEN price - cost END), 0) AS profit,
       coalesce(sum(status = 'delivered' AND cost = 0), 0) AS nocost
     FROM special_orders ${since}`,
  ).first<{ n: number; quoted: number; paid: number; delivered: number; declined: number; revenue: number; profit: number; nocost: number }>()
  const [m30, all, held, why] = await Promise.all([
    row("WHERE created_at > datetime('now', '-30 days')"),
    row(''),
    db.prepare("SELECT count(*) AS n, coalesce(sum(deposit), 0) AS sum FROM special_orders WHERE deposit_paid_at IS NOT NULL AND refunded_at IS NULL AND status != 'delivered'").first<{ n: number; sum: number }>(),
    db.prepare("SELECT declined_by, count(*) AS n FROM special_orders WHERE status = 'declined' GROUP BY declined_by").all<{ declined_by: string; n: number }>(),
  ])
  const cols = [['Last 30 days', m30], ['All time', all]] as const
  const line = (label: string, f: (r: NonNullable<typeof all>) => string | number) => <tr><th>{label}</th>{cols.map(([, r]) => <td class="num">{r ? f(r) : 0}</td>)}</tr>
  return c.html(
    <Shell title="Special orders report" nav="special">
      <div class="a-head"><h1>Special orders report</h1><a class="a-btn" href="/admin/special">All special orders</a></div>
      <div class="a-stats">
        <div><b>{held?.n ?? 0}</b>deposits held</div>
        <div><b>{fmtLyd(held?.sum ?? 0)}</b>LYD held (until delivery or refund)</div>
      </div>
      <div class="a-table-wrap">
        <table class="a-table so-rep">
          <thead><tr><th></th>{cols.map(([l]) => <th class="num">{l}</th>)}</tr></thead>
          <tbody>
            {line('Requests', (r) => r.n)}
            {line('Priced', (r) => r.quoted)}
            {line('Deposit paid', (r) => r.paid)}
            {line('Delivered', (r) => r.delivered)}
            {line('Closed', (r) => r.declined)}
            {line('Revenue (delivered, pieces)', (r) => lyd(r.revenue))}
            {line('Profit (delivered, with a cost)', (r) => lyd(r.profit))}
          </tbody>
        </table>
      </div>
      {(all?.nocost ?? 0) > 0 ? <p class="a-muted">{all!.nocost} delivered request{all!.nocost === 1 ? ' has' : 's have'} no cost typed in, so {all!.nocost === 1 ? 'it isn’t' : 'they aren’t'} in the profit.</p> : null}
      {why.results.length ? <p class="a-muted">Closed: {why.results.map((r) => `${DECLINED_EN[r.declined_by] ?? r.declined_by} ${r.n}`).join(' · ')}</p> : null}
      <p class="a-muted">Revenue counts the pieces of delivered requests (delivery not included). Requests are counted by the day they arrived.</p>
    </Shell>,
  )
})

/* ---------- settings ---------- */
r6Pages.get('/special/settings', async (c) => {
  const [st, brands] = await Promise.all([getSettings(c.env.DB), getBrands(c.env.DB, true)])
  const s = soSettings(st)
  return c.html(
    <Shell title="Special orders settings" nav="special">
      <div class="a-head"><h1>Special orders settings</h1><a class="a-btn" href="/admin/special">All special orders</a></div>
      <form data-so-settings>
        <section class="a-card">
          <h2>«طلب خاص» {s.on ? <span class="tag ok">On</span> : <span class="tag">Off</span>}</h2>
          <p class="a-muted">On: a soft card on the home page, a button on sold-out pieces and empty searches, and a footer link. Off: customers see none of it (you can still open the pages while logged in).</p>
          <label class="a-check"><input type="checkbox" name="on" checked={s.on} /> Show special orders on the site</label>
        </section>
        <section class="a-card">
          <h2>Brands customers can ask for</h2>
          <div class="so-bgrid">{brands.map((b) => <label class="a-check"><input type="checkbox" name={`brand:${b.id}`} checked={!s.brandsOff.includes(b.id)} /> {b.name}{b.visible ? null : <span class="a-muted"> (hidden in the shop)</span>}</label>)}</div>
        </section>
        <section class="a-card">
          <h2>Deposit</h2>
          <label class="a-check"><input type="checkbox" name="courier" checked={s.courier} /> Offer «مندوب يجيك» (a courier collects the deposit in cash or by card)</label>
          <label class="a-f">LyPay details <span class="a-muted">shown to her after she agrees</span><textarea name="lypay" rows={4} dir="auto">{s.lypay}</textarea></label>
          <div class="a-grid2">
            <label class="a-f">Deposit %<input name="pct" inputmode="numeric" value={s.pct} /></label>
            <label class="a-f">Price valid (days)<input name="valid" inputmode="numeric" value={s.validDays} /></label>
            <label class="a-f">Hold after arrival (days)<input name="hold" inputmode="numeric" value={s.holdDays} /></label>
            <div class="a-f">Delivery days<span class="a-row"><input name="days_min" inputmode="numeric" value={s.daysMin} class="so-n" aria-label="From" /> – <input name="days_max" inputmode="numeric" value={s.daysMax} class="so-n" aria-label="To" /></span></div>
          </div>
        </section>
        <button class="a-btn p" type="submit">Save settings</button>
      </form>
    </Shell>,
  )
})

r6Api.post('/special-settings', async (c) => {
  const b = await body(c)
  const db = c.env.DB
  const brands = await getBrands(db, true)
  const int = (v: unknown, lo: number, hi: number) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null }
  const pct = int(b.pct, 1, 100), valid = int(b.valid, 1, 30), hold = int(b.hold, 1, 90), dmin = int(b.days_min, 1, 120), dmax = int(b.days_max, 1, 180)
  if (pct == null || valid == null || hold == null || dmin == null || dmax == null || dmax < dmin) return c.json({ error: 'Check the numbers' }, 422)
  const off = brands.filter((x) => b[`brand:${x.id}`] === false).map((x) => x.id)
  if (brands.length && off.length >= brands.length) return c.json({ error: 'Leave at least one brand on' }, 422)
  const kv: [string, string][] = [
    ['so_on', b.on === true ? '1' : '0'], ['so_brands_off', off.join(',')], ['so_courier_on', b.courier === true ? '1' : '0'],
    ['so_lypay', String(b.lypay ?? '').slice(0, 600)], ['so_deposit_pct', String(pct)], ['so_valid_days', String(valid)], ['so_hold_days', String(hold)],
    ['so_days_min', String(dmin)], ['so_days_max', String(dmax)],
  ]
  await db.batch(kv.map(([k, v]) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, v)))
  await bumpCatalog(db)
  return c.json({ ok: true, on: b.on === true })
})

/* ---------- on a customer's page (Customers → one phone) ---------- */
export async function specialFor(db: D1Database, phone: string) {
  const { results } = await db.prepare('SELECT id, number, created_at, name, city, status, declined_by, price, deposit, deposit_paid_at, refunded_at FROM special_orders WHERE phone = ? ORDER BY id DESC').bind(phone).all<SoRow>()
  return results
}
export const SpecialRows = ({ rows }: { rows: SoRow[] }) => rows.length ? (
  <section class="a-card">
    <h2>Special orders · {rows.length}</h2>
    <div class="a-table-wrap">
      <table class="a-table">
        <thead><tr><th>No.</th><th>Date</th><th>Status</th><th class="num">Price</th><th class="num">Deposit</th></tr></thead>
        <tbody>{rows.map((o) => (
          <tr>
            <td class="c-no"><a href={`/admin/special/${o.id}`}><b>{o.number}</b></a></td>
            <td class="c-date">{libyaTime(o.created_at)}</td>
            <td>{stTag(o)}</td>
            <td class="num">{o.price ? lyd(o.price) : '—'}</td>
            <td class="num">{o.deposit ? lyd(o.deposit) : '—'}{o.deposit_paid_at ? <span class={`tag ${o.refunded_at ? '' : 'ok'}`}>{o.refunded_at ? 'Refunded' : 'Paid'}</span> : null}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  </section>
) : null
