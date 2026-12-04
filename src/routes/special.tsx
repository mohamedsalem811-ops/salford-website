/**
 * Release 6 storefront for «طلب خاص»: the request page (one page, up to 5 pieces) and the customer's private page,
 * which is the price page while a price waits for her answer, the deposit page after she agrees, and the tracker after.
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { Env } from '../lib/db'
import { fmtLyd } from '../lib/db'
import { currentAdmin } from '../lib/auth'
import { t, type Lang } from '../lib/i18n'
import { Icons } from '../views/layout'
import { waNumber } from '../lib/orders'
import { base, render } from './store'
import {
  soSettings, soBrands, loadSpecial, soPhotos, priceExpired, restOf, between, fmtWhen, fmtDay, dayAfter, msOf, soAboutText,
  isSoStatus, SO_STEPS, SO_STEP_WORDS, SO_TITLE, MAX_SO_ITEMS, type SoRow, type SoItem, type SoEvent, type SoStatus,
} from '../lib/r6'

type C = Context<{ Bindings: Env }>
export const soPages = new Hono<{ Bindings: Env }>()

/* ---------- words ---------- */
export const SW = {
  ar: {
    tag: 'طلب خاص', reqH: 'اطلب قطعتك', reqSub: 'القطعة اللي تبيها مش موجودة عندنا؟ نجيبها لك أصلية من الخارج.',
    f24: '24 ساعة', f24s: 'نرسل لك السعر', fPcts: 'عربون بعد موافقتك', fDays: (a: number, b: number) => `${a}–${b} يوم`, fDayss: 'التوصيل',
    piece: 'القطعة', pieceN: (n: number) => `القطعة ${n}`, removePiece: 'حذف القطعة', brand: 'الماركة',
    link: 'رابط القطعة أو كودها', linkPh: 'الصق الرابط أو اكتب الكود', linkHint: 'من موقع الماركة أو إنستغرام، أو الكود المكتوب على القطعة',
    inStock: 'موجودة عندنا الآن!', inStockSub: 'ما تحتاج طلب خاص، تقدر تطلبها مباشرة وتوصلك بسرعة.', seeIt: 'شوف القطعة',
    photos: 'صور القطعة (حتى 3)', photosNote: 'لقطة شاشة أو صورة. صورك خاصة، يشوفها فريقنا فقط.', addPhoto: (n: number) => `أضف الصورة ${n}`, removePhoto: (n: number) => `احذف الصورة ${n}`,
    desc: 'وصف القطعة', descPh: 'مثلاً: قلادة فضية بفراشة زرقاء', color: 'اللون', colorPh: 'مثلاً: فضي', size: 'المقاس', sizePh: 'مثلاً: 52 أو M', unsure: 'مش متأكد/ة', qty: 'الكمية',
    addPiece: '+ أضف قطعة ثانية', maxPieces: `حتى ${MAX_SO_ITEMS} قطع في الطلب`, you: 'بياناتك', name: 'الاسم', phone: 'رقم الواتساب',
    city: 'المدينة', cityPh: 'اختر مدينتك', cityOther: 'مدينة أخرى', cityType: 'اكتب مدينتك', area: 'المنطقة', areaPh: 'اختر منطقتك', areaOther: 'منطقة أخرى',
    note: 'ملاحظة (اختياري)', notePh: 'أي شيء تحب نعرفه',
    info: (p: number) => <>الطلب <b>مجاني</b> وبدون أي التزام. بعد ما نرسل لك السعر وتوافق، تدفع <b>عربون {p}%</b>. بعد دفع العربون <b>ما تقدر تلغي الطلب</b>، والعربون <b>لا يُسترد</b>.</>,
    send: 'أرسل الطلب', reply: 'نرد عليك خلال 24 ساعة على واتساب',
    offNote: 'الطلب الخاص مقفل حالياً. هذه الصفحة تظهر لك فقط لأنك من الفريق.',
    // her page
    num: (n: string) => `طلب خاص رقم ${n.replace(/^SO-/, '')}`, thanks: 'وصلنا طلبك، شكراً لك!', thanksSub: 'نراجع طلبك ونرسل لك السعر خلال 24 ساعة على واتساب.',
    saveLink: 'احفظ هذا الرابط لمتابعة طلبك:', copyLink: 'انسخ الرابط', copied: 'تم نسخ الرابط',
    newSub: 'نرسل لك السعر خلال 24 ساعة على واتساب.', updates: 'نحدّث هذه الصفحة مع كل خطوة، ونرسل لك رسالة على واتساب.',
    yourPieces: 'قطعتك', yourPiecesN: 'قطعك', ourNote: 'ملاحظة منّا:', pPrice: 'سعر القطعة', pPrices: 'سعر القطع', delivery: 'التوصيل', delChat: 'نتفق عليه معك', plusDel: '+ التوصيل', total: 'المجموع',
    issueReplace: 'وصلتك القطعة فيها مشكلة: نستبدلها لك، ونتواصل معك على واتساب.', issueRefund: 'وصلتك القطعة فيها مشكلة: نرجّع لك المبلغ، ونتواصل معك على واتساب.', issueRefunded: 'رجّعنا لك المبلغ.',
    depNowPct: (p: number) => `العربون الآن (${p}%)`, restAt: 'الباقي عند الاستلام', restHow: 'نقداً أو بطاقة أو LyPay',
    delIn: (a: number, b: number) => `التوصيل خلال ${a}–${b} يوم`, expected: (w: string) => `متوقع ${w}`,
    howPay: 'كيف تحب تدفع العربون؟', lypay: 'LyPay', lypaySub: 'تدفع من تطبيقك مباشرة', courier: 'مندوب يجيك', courierSub: 'تدفع له نقداً أو بالبطاقة، ونتفق معك على الموعد',
    warnH: 'مهم قبل ما تدفع', warn1: 'القطعة نطلبها لك خصيصاً من الخارج.', warn2: 'بعد دفع العربون ما تقدر تلغي الطلب.', warn3: (x: string) => <>إذا ألغيت الطلب، العربون (<b>{x}</b>) لا يُسترد.</>,
    warn4: (d: number) => `إذا ما استلمت القطعة عند التوصيل، نحتفظ بها لك ${d} يوم، وبعدها العربون لا يُسترد.`,
    safeH: 'حقك محفوظ', safe1: 'إذا ما قدرنا نوفّر القطعة، نرجّع لك العربون كاملاً.', safe2: 'إذا وصلت القطعة تالفة أو غير اللي طلبتها، أنت تختار: نبدّلها لك أو نرجّع لك المبلغ كاملاً.',
    agree: 'قرأت وفهمت: لا يمكن إلغاء الطلب بعد دفع العربون، والعربون لا يُسترد.', agreeBtn: (x: string) => `أوافق وأدفع العربون ${x}`, no: 'لا شكراً',
    noSure: 'متأكد/ة؟ نقفل الطلب، وتقدر ترسل طلب جديد في أي وقت.', validUntil: (d: string) => `⏳ السعر صالح حتى ${d}`,
    expiredH: 'انتهت صلاحية السعر', expiredSub: 'الأسعار تتغير مع سعر الصرف والشحن. اطلب سعر جديد ونرسله لك خلال 24 ساعة.', renew: 'اطلب سعر جديد', renewed: 'وصلنا، نرسل لك سعر جديد قريباً.',
    errTick: 'علّم على «قرأت وفهمت» أولاً', errMethod: 'اختر طريقة دفع العربون',
    depH: 'باقي خطوة: العربون', depAmount: 'مبلغ العربون', lypayH: 'ادفع عبر LyPay', lypayNone: 'نرسل لك بيانات LyPay على واتساب.',
    receipt: 'أرسل صورة الإيصال', receiptSub: 'بعد الدفع، أرسل لنا صورة الإيصال من هنا أو على واتساب.', receiptPick: 'اختر صورة الإيصال', receiptSend: 'أرسل الإيصال', receiptOk: 'وصلنا الإيصال، نتأكد منه ونرسل لك تأكيد.', receiptHave: 'وصلنا الإيصال ✓ نتأكد منه قريباً.',
    courierWait: 'نتواصل معك على واتساب ونتفق على موعد المندوب.', courierAt: (w: string) => `المندوب يجيك ${w}`, courierPay: 'تدفع له نقداً أو بالبطاقة.',
    depPaid: (x: string) => `دفعت العربون — ${x}`, viaLypay: 'عبر LyPay', viaCash: 'للمندوب، نقداً', viaCard: 'للمندوب، بالبطاقة', viaCourier: 'للمندوب',
    payH: 'الدفع', depPaidRow: 'العربون المدفوع', restPiece: 'باقي القطعة', payOnDel: 'تدفع عند الاستلام', payOnDelHow: '(نقداً أو بطاقة أو LyPay)',
    lock: 'لا يمكن إلغاء الطلب بعد دفع العربون.', msgUs: 'راسلنا على واتساب', missing: 'ما لقينا هذا الطلب', missingSub: 'تأكد من الرابط، أو راسلنا ونساعدك.',
    closedCustomer: 'أغلقنا الطلب بناءً على طلبك. تقدر ترسل طلب جديد في أي وقت.', closedUnavailable: 'نعتذر، ما قدرنا نوفّر القطعة.', closedRefund: (x: string) => `نرجّع لك العربون كاملاً (${x}).`,
    closedInstock: 'القطعة موجودة عندنا الآن، تقدر تطلبها مباشرة من المتجر.', closedOther: 'هذا الطلب مُغلق. إذا عندك سؤال راسلنا.', newReq: 'طلب خاص جديد',
    stepsH: 'مراحل طلبك', qtyX: (n: number) => `× ${n}`, sizeUnsure: 'المقاس: مش متأكد/ة', refunded: (x: string) => `أرجعنا لك العربون كاملاً (${x}).`,
    errPiece: 'اكتب وصف القطعة أو الصق رابطها أو أضف صورة', errBrand: 'اختر الماركة', errCity: 'اختر مدينتك', tooMany: 'أرسلت طلبات كثيرة. حاول بعد ساعة أو راسلنا مباشرة.',
  },
  en: {
    tag: 'Special order', reqH: 'Request your piece', reqSub: 'Can’t find the piece you want? We bring it to you, original, from abroad.',
    f24: '24 hours', f24s: 'we send the price', fPcts: 'deposit once you agree', fDays: (a: number, b: number) => `${a}–${b} days`, fDayss: 'delivery',
    piece: 'The piece', pieceN: (n: number) => `Piece ${n}`, removePiece: 'Remove piece', brand: 'Brand',
    link: 'Link or code of the piece', linkPh: 'Paste the link or type the code', linkHint: 'From the brand’s site or Instagram, or the code on the piece',
    inStock: 'We have it in stock now!', inStockSub: 'No need for a special order, you can order it directly and get it fast.', seeIt: 'See the piece',
    photos: 'Photos of the piece (up to 3)', photosNote: 'A screenshot or a photo. Your photos are private, only our team sees them.', addPhoto: (n: number) => `Add photo ${n}`, removePhoto: (n: number) => `Remove photo ${n}`,
    desc: 'Describe the piece', descPh: 'e.g. silver necklace with a blue butterfly', color: 'Colour', colorPh: 'e.g. silver', size: 'Size', sizePh: 'e.g. 52 or M', unsure: 'Not sure', qty: 'Quantity',
    addPiece: '+ Add another piece', maxPieces: `Up to ${MAX_SO_ITEMS} pieces per request`, you: 'Your details', name: 'Name', phone: 'WhatsApp number',
    city: 'City', cityPh: 'Choose your city', cityOther: 'Another city', cityType: 'Type your city', area: 'Area', areaPh: 'Choose your area', areaOther: 'Another area',
    note: 'Note (optional)', notePh: 'Anything you would like us to know',
    info: (p: number) => <>The request is <b>free</b>, with no commitment. Once we send the price and you agree, you pay a <b>{p}% deposit</b>. After paying the deposit you <b>cannot cancel</b>, and the deposit is <b>not refunded</b>.</>,
    send: 'Send request', reply: 'We reply within 24 hours on WhatsApp',
    offNote: 'Special orders are switched off. You see this page only because you are on the team.',
    num: (n: string) => `Special order no. ${n.replace(/^SO-/, '')}`, thanks: 'We received your request, thank you!', thanksSub: 'We will review it and send you the price within 24 hours on WhatsApp.',
    saveLink: 'Keep this link to follow your request:', copyLink: 'Copy link', copied: 'Link copied',
    newSub: 'We send you the price within 24 hours on WhatsApp.', updates: 'We update this page at every step, and send you a WhatsApp message.',
    yourPieces: 'Your piece', yourPiecesN: 'Your pieces', ourNote: 'A note from us:', pPrice: 'Piece price', pPrices: 'Pieces', delivery: 'Delivery', delChat: 'agreed with you', plusDel: '+ delivery', total: 'Total',
    issueReplace: 'Your piece arrived with a problem: we are replacing it and will contact you on WhatsApp.', issueRefund: 'Your piece arrived with a problem: we are refunding you and will contact you on WhatsApp.', issueRefunded: 'We refunded your money.',
    depNowPct: (p: number) => `Deposit now (${p}%)`, restAt: 'The rest on delivery', restHow: 'cash, card or LyPay',
    delIn: (a: number, b: number) => `Delivery in ${a}–${b} days`, expected: (w: string) => `Expected ${w}`,
    howPay: 'How would you like to pay the deposit?', lypay: 'LyPay', lypaySub: 'Pay from your app directly', courier: 'A courier visits you', courierSub: 'Pay in cash or by card; we agree the time with you',
    warnH: 'Important before you pay', warn1: 'We order the piece especially for you from abroad.', warn2: 'After paying the deposit you cannot cancel the order.', warn3: (x: string) => <>If you cancel, the deposit (<b>{x}</b>) is not refunded.</>,
    warn4: (d: number) => `If you don’t take the piece on delivery, we keep it for you for ${d} days; after that the deposit is not refunded.`,
    safeH: 'You are protected', safe1: 'If we cannot get the piece, we refund your full deposit.', safe2: 'If the piece arrives damaged or not what you asked for, you choose: we replace it or refund you in full.',
    agree: 'I read and understand: the order cannot be cancelled after paying the deposit, and the deposit is not refunded.', agreeBtn: (x: string) => `I agree, pay the deposit ${x}`, no: 'No, thanks',
    noSure: 'Are you sure? We will close the request; you can send a new one any time.', validUntil: (d: string) => `⏳ Price valid until ${d}`,
    expiredH: 'This price has expired', expiredSub: 'Prices change with exchange rates and shipping. Ask for a new price and we send it within 24 hours.', renew: 'Ask for a new price', renewed: 'Got it, we will send you a new price soon.',
    errTick: 'Tick “I read and understand” first', errMethod: 'Choose how to pay the deposit',
    depH: 'One step left: the deposit', depAmount: 'Deposit', lypayH: 'Pay with LyPay', lypayNone: 'We will send you the LyPay details on WhatsApp.',
    receipt: 'Send the receipt photo', receiptSub: 'After paying, send us a photo of the receipt here or on WhatsApp.', receiptPick: 'Choose the receipt photo', receiptSend: 'Send receipt', receiptOk: 'We received the receipt; we will check it and confirm.', receiptHave: 'Receipt received ✓ We will check it soon.',
    courierWait: 'We will message you on WhatsApp to agree the courier’s visit.', courierAt: (w: string) => `Our courier visits you ${w}`, courierPay: 'Pay in cash or by card.',
    depPaid: (x: string) => `You paid the deposit — ${x}`, viaLypay: 'with LyPay', viaCash: 'to the courier, in cash', viaCard: 'to the courier, by card', viaCourier: 'to the courier',
    payH: 'Payment', depPaidRow: 'Deposit paid', restPiece: 'Rest of the piece', payOnDel: 'You pay on delivery', payOnDelHow: '(cash, card or LyPay)',
    lock: 'The order cannot be cancelled after paying the deposit.', msgUs: 'Message us on WhatsApp', missing: 'We could not find this request', missingSub: 'Check the link, or message us and we will help.',
    closedCustomer: 'We closed the request as you asked. You can send a new one any time.', closedUnavailable: 'We are sorry, we could not get the piece.', closedRefund: (x: string) => `We refund your full deposit (${x}).`,
    closedInstock: 'The piece is in stock with us now; you can order it directly from the shop.', closedOther: 'This request is closed. Message us if you have a question.', newReq: 'New special order',
    stepsH: 'Your order’s steps', qtyX: (n: number) => `× ${n}`, sizeUnsure: 'Size: not sure', refunded: (x: string) => `We refunded your full deposit (${x}).`,
    errPiece: 'Describe the piece, paste its link or add a photo', errBrand: 'Choose the brand', errCity: 'Choose your city', tooMany: 'You sent many requests. Please try again in an hour or message us directly.',
  },
}

/* ---------- icons ---------- */
export const SoIcons = {
  gem: <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12l3 5-9 11L3 9z" /><path d="M3 9h18M9 4l3 16M15 4l-3 16" /></svg>,
  warn: <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></svg>,
  shield: <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5.5c0 4.5-3 7.6-7 9.5-4-1.9-7-5-7-9.5V6z" /><path d="M9 12l2 2 4-4" /></svg>,
  cal: <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>,
  lock: <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>,
  info: <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></svg>,
}

const cur = (lang: Lang) => (lang === 'ar' ? 'د.ل' : 'LYD')
const lyd = (d: number, lang: Lang) => `${fmtLyd(d)} ${cur(lang)}`

/** The soft pink card (home page, under the hero). */
export const SoHomeCard = ({ lang, daysMin, daysMax }: { lang: Lang; daysMin: number; daysMax: number }) => {
  const ar = lang === 'ar'
  return (
    <a class="soA" href={`/${lang}/special`}>
      <span class="bubble">{SoIcons.gem}</span>
      <h2>{SW[lang].tag}</h2>
      <p>{SW[lang].reqSub}</p>
      <span class="row">
        <span class="mini">✓ {ar ? 'السعر خلال 24 ساعة' : 'Price within 24 hours'}<br />✓ {ar ? `التوصيل ${daysMin}–${daysMax} يوم` : `Delivery in ${daysMin}–${daysMax} days`}</span>
        <span class="btn sm">{ar ? 'اطلب قطعتك' : 'Request your piece'}</span>
      </span>
    </a>
  )
}

/* ---------- the request page ---------- */
const PhotoBoxes = ({ lang }: { lang: Lang }) => (
  <div class="phb" data-photo-boxes>
    {[1, 2, 3].map((n) => (
      <div class="phb-i" data-box>
        <label class="phb-add"><input class="vh" type="file" accept="image/*" multiple data-photo-in /><span class="phb-plus" aria-hidden="true">+</span><span class="vh">{SW[lang].addPhoto(n)}</span></label>
        <button class="phb-x" type="button" data-photo-x aria-label={SW[lang].removePhoto(n)} hidden>×</button>
      </div>
    ))}
  </div>
)

const Piece = ({ lang, i, brands }: { lang: Lang; i: number | 'X'; brands: { id: string; name: string }[] }) => {
  const w = SW[lang]
  return (
    <fieldset class="so-card so-pc" data-so-piece>
      <legend class="vh">{typeof i === 'number' ? w.pieceN(i + 1) : w.piece}</legend>
      <h2><span class="n" data-so-n>{typeof i === 'number' ? i + 1 : ''}</span><span data-so-title>{w.piece}</span>
        <button class="so-rm" type="button" data-so-rm hidden aria-label={w.removePiece}>×</button></h2>
      <div class="field" data-field="brand">
        <span>{w.brand}</span>
        <div class="so-brands" role="radiogroup" aria-label={w.brand}>
          {brands.map((b, k) => <label><input class="vh" type="radio" name={`brand_${i}`} value={b.id} checked={brands.length === 1 && k === 0} /><span class="bd">{b.name}</span></label>)}
        </div>
      </div>
      <label class="field"><span>{w.link}</span><input name="link" dir="auto" maxlength={300} placeholder={w.linkPh} autocomplete="off" inputmode="url" data-so-link /><small class="muted">{w.linkHint}</small></label>
      <div class="so-stock" data-so-stock hidden aria-live="polite"></div>
      <div class="field">
        <span>{w.photos}</span>
        <PhotoBoxes lang={lang} />
        <small class="muted">{w.photosNote}</small>
      </div>
      <label class="field"><span>{w.desc}</span><textarea name="description" rows={2} maxlength={500} placeholder={w.descPh} dir="auto"></textarea></label>
      <div class="so-2">
        <label class="field"><span>{w.color}</span><input name="color" maxlength={60} placeholder={w.colorPh} dir="auto" /></label>
        <label class="field"><span>{w.qty}</span><select name="qty">{[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option value={n}>{n}</option>)}</select></label>
      </div>
      <div class="field so-size">
        <label for={`so-size-${i}`}>{w.size}</label>
        <div class="so-sizerow">
          <input id={`so-size-${i}`} name="size" maxlength={30} placeholder={w.sizePh} dir="auto" />
          <label class="chip so-unsure"><input type="checkbox" name="unsure" /><span>{w.unsure}</span></label>
        </div>
      </div>
    </fieldset>
  )
}

soPages.get('/:lang{(?:ar|en)}/special', async (c) => {
  const lang = c.req.param('lang') as Lang
  const w = SW[lang]
  const b = await base(c, lang)
  const s = soSettings(b.settings)
  const admin = s.on ? null : await currentAdmin(c)
  if (!s.on && !admin) return c.redirect(`/${lang}/`, 302)
  const brands = soBrands(b.brands, s)
  const nm = (x: { name_ar: string; name_en: string }) => (lang === 'ar' ? x.name_ar || x.name_en : x.name_en || x.name_ar)
  const areas = b.cat.areas.filter((a) => b.cat.cities.some((x) => x.id === a.city_id))
  const cities = b.cat.cities.filter((x) => areas.some((a) => a.city_id === x.id))
  const prefill = String(c.req.query('q') ?? '').slice(0, 300)
  const brandPick = String(c.req.query('brand') ?? '')
  if (!s.on) c.header('cache-control', 'private, no-store')
  return render(c, { lang, path: '/special', title: w.reqH, desc: w.reqSub, noindex: !s.on }, b, (
    <section class="wrap narrow so">
      {admin ? <p class="so-off">{w.offNote}</p> : null}
      <div class="so-hero">
        <span class="so-tag">{SoIcons.gem}{w.tag}</span>
        <h1>{w.reqH}</h1>
        <p>{w.reqSub}</p>
        <div class="so-facts">
          <div><b>{w.f24}</b>{w.f24s}</div><div><b>{s.pct}%</b>{w.fPcts}</div><div><b>{w.fDays(s.daysMin, s.daysMax)}</b>{w.fDayss}</div>
        </div>
      </div>
      <form class="form so-form" novalidate data-so-form data-max={MAX_SO_ITEMS} data-prefill={prefill || undefined} data-brand={brandPick || undefined}>
        <div data-so-pieces><Piece lang={lang} i={0} brands={brands} /></div>
        <template data-so-tpl><Piece lang={lang} i="X" brands={brands} /></template>
        <button class="so-add" type="button" data-so-add>{w.addPiece}</button>
        <p class="so-small" data-so-max hidden>{w.maxPieces}</p>

        <fieldset class="so-card">
          <legend class="vh">{w.you}</legend>
          <h2><span class="n">✓</span>{w.you}</h2>
          <label class="field"><span>{w.name}</span><input name="name" required autocomplete="name" maxlength={60} /></label>
          <label class="field"><span>{w.phone}</span><input name="phone" required type="tel" inputmode="tel" autocomplete="tel" dir="ltr" placeholder="09X XXX XXXX" maxlength={20} /></label>
          {cities.length ? (
            <>
              <label class="field"><span>{w.city}</span>
                <select name="city_id" data-so-city>
                  <option value="">{w.cityPh}</option>
                  {cities.map((x) => <option value={x.id}>{nm(x)}</option>)}
                  <option value="other">{w.cityOther}</option>
                </select>
              </label>
              <label class="field" data-so-area-wrap hidden><span>{w.area}</span><select name="area_id" data-so-area></select></label>
              <label class="field" data-so-city-other hidden><span>{w.cityType}</span><input name="city" maxlength={60} autocomplete="address-level2" /></label>
              <script type="application/json" id="so-areas" dangerouslySetInnerHTML={{ __html: JSON.stringify({ areas: areas.map((a) => ({ id: a.id, c: a.city_id, n: nm(a), one: a.name_en === 'All areas' })), ph: w.areaPh, other: w.areaOther }).replace(/</g, '\\u003c') }} />
            </>
          ) : <label class="field"><span>{w.city}</span><input name="city" required maxlength={60} autocomplete="address-level2" /></label>}
          <label class="field"><span>{w.note}</span><input name="note" maxlength={300} placeholder={w.notePh} dir="auto" /></label>
          <input class="vh" name="website" tabindex={-1} autocomplete="off" aria-hidden="true" />
        </fieldset>

        <div class="so-note">{SoIcons.info}<p>{w.info(s.pct)}</p></div>
        <p class="form-err" data-form-err role="alert" hidden></p>
        <div class="so-btns"><button class="btn wide" type="submit">{w.send}</button></div>
        <p class="so-small">{w.reply}</p>
        <script type="application/json" id="so-words" dangerouslySetInnerHTML={{ __html: JSON.stringify({
          piece: w.piece, pieceN: w.pieceN(0).replace('0', '#'), inStock: w.inStock, inStockSub: w.inStockSub, seeIt: w.seeIt, errPiece: w.errPiece, errBrand: w.errBrand, errCity: w.errCity, tooMany: w.tooMany,
        }).replace(/</g, '\\u003c') }} />
      </form>
    </section>
  ))
})

/* ---------- her private page ---------- */
const PieceCard = ({ lang, o, it, brands, token, priced }: { lang: Lang; o: SoRow; it: SoItem; brands: { id: string; name: string }[]; token: string; priced: boolean }) => {
  const w = SW[lang]
  const pics = soPhotos(it.photos)
  const bits = [it.color, it.size === '?' ? w.sizeUnsure : it.size ? `${lang === 'ar' ? 'المقاس' : 'Size'}: ${it.size}` : ''].filter(Boolean)
  return (
    <div class="so-piece">
      {pics.length ? <img src={`/api/special/${o.number}/photo/${it.id}/0?t=${token}`} alt="" loading="lazy" width="84" height="104" /> : <span class="so-ph">{SoIcons.gem}</span>}
      <div>
        <span class="bd">{brands.find((b) => b.id === it.brand_id)?.name ?? ''}</span>
        <b dir="auto">{it.description || it.link || (lang === 'ar' ? 'القطعة من صورتك' : 'The piece in your photo')}</b>
        <small>{[...bits, it.qty > 1 ? w.qtyX(it.qty) : ''].filter(Boolean).join(' · ')}</small>
        {priced && it.price ? <small class="so-pp">{lyd(it.price * it.qty, lang)}</small> : null}
      </div>
    </div>
  )
}

function Steps({ lang, o, events }: { lang: Lang; o: SoRow; events: SoEvent[] }) {
  const w = SW[lang]
  const st = o.status as SoStatus
  const order: string[] = [...SO_STEPS]
  const now = st === 'agreed' ? order.indexOf('paid') : order.indexOf(st)
  const at = (s: string) => { const e = [...events].reverse().find((x) => x.status === s && x.note !== 'receipt'); return e ? fmtWhen(e.at, lang) : '' }
  const via = o.deposit_method === 'lypay' ? w.viaLypay : o.deposit_how === 'cash' ? w.viaCash : o.deposit_how === 'card' ? w.viaCard : w.viaCourier
  return (
    <ol class="track so-track">
      {SO_STEPS.map((s, i) => {
        const state = i < now ? 'done' : i === now ? (s === 'delivered' ? 'done' : 'now') : 'todo'
        const label = s === 'paid' && o.deposit_paid_at ? w.depPaid(lyd(o.deposit, lang)) : SO_STEP_WORDS[lang][s]
        const when = i <= now ? at(s) : ''
        return (
          <li class={`t-${state}`} aria-current={i === now ? 'step' : undefined}>
            <span class="t-dot" aria-hidden="true">{state === 'done' ? '✓' : ''}</span>
            <span class="t-txt"><b>{label}</b>{s === 'paid' && o.deposit_paid_at ? <small>{via}</small> : null}{when ? <small>{when}</small> : null}</span>
          </li>
        )
      })}
    </ol>
  )
}

soPages.get('/:lang{(?:ar|en)}/special/:num{SO-[0-9]+}', async (c) => {
  const lang = c.req.param('lang') as Lang
  const w = SW[lang], tr = t(lang)
  const num = c.req.param('num')
  const token = c.req.query('t') ?? ''
  const [b, got] = await Promise.all([base(c, lang), loadSpecial(c.env.DB, num, token)])
  c.header('cache-control', 'private, no-store')
  c.header('referrer-policy', 'no-referrer') // the link carries her private token
  const wa = waNumber(b.settings.whatsapp || '')
  const meta = { lang, path: '/special', title: w.tag, noindex: true }
  if (!got) {
    return render(c, { ...meta, title: w.missing }, b, (
      <section class="wrap narrow done">
        <h1 class="h1">{w.missing}</h1>
        <p class="muted">{w.missingSub}</p>
        {wa ? <div class="sends"><a class="send whatsapp" href={`https://wa.me/${wa}`} rel="noopener" target="_blank"><span>{tr.whatsapp}</span></a></div> : null}
        <a class="btn ghost wide" href={`/${lang}/`}>{tr.keepShopping}</a>
      </section>
    ), 404)
  }
  const { o, items, events } = got
  const s = soSettings(b.settings)
  const brands = b.cat.allBrands
  const status: SoStatus = isSoStatus(o.status) ? o.status : 'new'
  const expired = priceExpired(o)
  const many = items.length > 1 || items.some((i) => i.qty > 1)
  const waLink = wa ? `https://wa.me/${wa}?text=${encodeURIComponent(soAboutText(lang, o.number))}` : ''
  const fresh = c.req.query('new') === '1' && status === 'new'
  const link = `${new URL(c.req.url).origin}/${lang}/special/${o.number}?t=${o.view_token}`
  const when = between(o.expected_from, o.expected_to, lang)
  const pieces = (priced: boolean) => (
    <div class="so-card">
      <h2>{many ? w.yourPiecesN : w.yourPieces}</h2>
      {items.map((it) => <PieceCard lang={lang} o={o} it={it} brands={brands} token={o.view_token} priced={priced} />)}
      {priced && o.quote_note ? <p class="so-shopnote" dir="auto">💬 <b>{w.ourNote}</b> {o.quote_note}</p> : null}
    </div>
  )
  const msgBtn = waLink ? <div class="sends"><a class="send whatsapp" href={waLink} target="_blank" rel="noopener"><span>{w.msgUs}</span></a></div> : null
  const head = (title: string, sub?: unknown) => (
    <div class="so-top">
      <span class="so-tag">{SoIcons.gem}{w.num(o.number)}</span>
      <h1>{title}</h1>
      {sub ? <p>{sub as never}</p> : null}
    </div>
  )
  meta.title = SO_TITLE[lang][status]

  /* the price, waiting for her answer */
  if (status === 'quoted' && !expired) {
    const fee = o.delivery_fee
    const daysTxt = w.delIn(o.days_min, o.days_max)
    const from = dayAfter(Date.now(), o.days_min), to = dayAfter(Date.now(), o.days_max)
    return render(c, meta, b, (
      <section class="wrap narrow so" data-so-page={o.number} data-so-t={o.view_token}>
        {head(SO_TITLE[lang].quoted)}
        {pieces(true)}
        <div class="so-card">
          <div class="so-pay">
            <div><span>{many ? w.pPrices : w.pPrice}</span><span>{lyd(o.price, lang)}</span></div>
            <div><span>{w.delivery}{o.area || o.city ? <small class="muted"> ({o.area || o.city})</small> : null}</span><span>{fee === null ? w.delChat : fee === 0 ? (lang === 'ar' ? 'مجاني' : 'Free') : lyd(fee, lang)}</span></div>
            <div class="left"><span>{w.total}</span><span>{lyd(o.price + (fee ?? 0), lang)}{fee === null ? <small> {w.plusDel}</small> : null}</span></div>
          </div>
          <div class="so-split">
            <div class="now"><small>{w.depNowPct(s.pct)}</small><b>{lyd(o.deposit, lang)}</b></div>
            <div><small>{w.restAt}</small><b>{lyd(restOf(o), lang)}</b>{fee === null ? <small>{w.plusDel}</small> : null}<small>{w.restHow}</small></div>
          </div>
          <div class="so-when"><span class="cal">{SoIcons.cal}</span><span><b>{daysTxt}</b><small>{w.expected(between(from, to, lang))}</small></span></div>
        </div>
        <form class="so-card" novalidate data-so-agree>
          <fieldset class="pay">
            <legend>{w.howPay}</legend>
            <label class="payopt"><input type="radio" name="method" value="lypay" /><span>{w.lypay}</span><small>{w.lypaySub}</small></label>
            {s.courier ? <label class="payopt"><input type="radio" name="method" value="courier" /><span>{w.courier}</span><small>{w.courierSub}</small></label> : null}
          </fieldset>
          <div class="so-warn">
            <h3>{SoIcons.warn}{w.warnH}</h3>
            <ul><li>{w.warn1}</li><li>{w.warn2}</li><li>{w.warn3(lyd(o.deposit, lang))}</li><li>{w.warn4(s.holdDays)}</li></ul>
          </div>
          <div class="so-safe">
            <h3>{SoIcons.shield}{w.safeH}</h3>
            <ul><li>{w.safe1}</li><li>{w.safe2}</li></ul>
          </div>
          <label class="so-agree"><input type="checkbox" name="terms" /><span>{w.agree}</span></label>
          <p class="form-err" data-form-err role="alert" hidden></p>
          <div class="so-btns">
            <button class="btn wide" type="submit">{w.agreeBtn(lyd(o.deposit, lang))}</button>
            <button class="btn ghost wide" type="button" data-so-no data-confirm={w.noSure}>{w.no}</button>
          </div>
          {o.valid_until ? <p class="so-valid">{w.validUntil(fmtWhen(o.valid_until, lang))}</p> : null}
        </form>
        {msgBtn}
      </section>
    ))
  }

  /* the price ran out */
  if (status === 'quoted' && expired) {
    return render(c, meta, b, (
      <section class="wrap narrow so" data-so-page={o.number} data-so-t={o.view_token}>
        {head(w.expiredH, w.expiredSub)}
        {pieces(false)}
        <div class="so-btns"><button class="btn wide" type="button" data-so-renew data-done={w.renewed}>{w.renew}</button></div>
        {msgBtn}
      </section>
    ))
  }

  /* closed */
  if (status === 'declined') {
    const why = o.declined_by === 'customer' ? w.closedCustomer : o.declined_by === 'unavailable' ? w.closedUnavailable : o.declined_by === 'instock' ? w.closedInstock : w.closedOther
    return render(c, meta, b, (
      <section class="wrap narrow so">
        {head(SO_TITLE[lang].declined, why)}
        {o.deposit_paid_at ? <p class="so-safe">{o.refunded_at ? w.refunded(lyd(o.deposit, lang)) : w.closedRefund(lyd(o.deposit, lang))}</p> : null}
        {pieces(false)}
        {msgBtn}
        <div class="so-btns">
          {o.declined_by === 'instock' ? <a class="btn wide" href={`/${lang}/shop`}>{tr.shopNow}</a> : null}
          {s.on ? <a class="btn ghost wide" href={`/${lang}/special`}>{w.newReq}</a> : null}
        </div>
      </section>
    ))
  }

  /* agreed: the deposit */
  if (status === 'agreed') {
    const visit = o.visit_time
    return render(c, meta, b, (
      <section class="wrap narrow so" data-so-page={o.number} data-so-t={o.view_token}>
        {head(w.depH)}
        <div class="so-card">
          <div class="so-split one"><div class="now"><small>{w.depAmount}</small><b>{lyd(o.deposit, lang)}</b></div></div>
          {o.deposit_method === 'lypay' ? (
            <>
              <h2>{w.lypayH}</h2>
              {s.lypay ? <pre class="so-lypay" dir="auto">{s.lypay}</pre> : <p class="muted">{w.lypayNone}</p>}
              {o.receipt_key ? <p class="so-ok">{w.receiptHave}</p> : null}
              <form class="so-receipt" novalidate data-so-receipt data-ok-text={w.receiptOk}>
                <p class="muted small">{w.receiptSub}</p>
                <label class="btn ghost wide so-pick"><input class="vh" type="file" accept="image/*" name="photo" data-so-receipt-in /><span data-so-receipt-name>{w.receiptPick}</span></label>
                <p class="form-err" data-form-err role="alert" hidden></p>
                <button class="btn wide" type="submit" hidden data-so-receipt-send>{w.receiptSend}</button>
              </form>
            </>
          ) : (
            <>
              <h2>{w.courier}</h2>
              <p>{visit ? <b>{w.courierAt(visit)}</b> : w.courierWait}</p>
              <p class="muted">{w.courierPay}</p>
            </>
          )}
        </div>
        <p class="so-lock">{SoIcons.lock}<span>{w.lock}</span></p>
        <h2 class="h">{w.stepsH}</h2>
        <Steps lang={lang} o={o} events={events} />
        {pieces(true)}
        {msgBtn}
      </section>
    ))
  }

  /* new, and everything after the deposit: the tracker */
  const paid = !!o.deposit_paid_at
  const sub = status === 'new' ? w.newSub : when && status !== 'delivered' ? w.expected(when) : ''
  return render(c, meta, b, (
    <section class="wrap narrow so" data-so-page={o.number}>
      {fresh ? (
        <div class="so-thanks">
          <span class="ok-ico" aria-hidden="true">✓</span>
          <h1 class="h1">{w.thanks}</h1>
          <p class="muted">{w.thanksSub}</p>
          <p class="so-small">{w.saveLink}</p>
          <div class="so-linkbox"><input readonly value={link} dir="ltr" aria-label={w.saveLink} data-so-link-box /><button class="btn sm" type="button" data-so-copy data-done={w.copied}>{w.copyLink}</button></div>
        </div>
      ) : head(SO_TITLE[lang][status], sub)}
      {status === 'delivered' && o.issue ? <p class="so-safe">{o.refunded_at ? w.issueRefunded : o.issue === 'refund' ? w.issueRefund : w.issueReplace}</p> : null}
      {fresh ? null : <p class="so-here">{w.updates}</p>}
      <h2 class="h">{w.stepsH}</h2>
      <Steps lang={lang} o={o} events={events} />
      {pieces(paid)}
      {paid ? (
        <div class="so-card">
          <h2>{w.payH}</h2>
          <div class="so-pay">
            <div class="paid"><span>✓ {w.depPaidRow}</span><span>{lyd(o.deposit, lang)}</span></div>
            <div><span>{w.restPiece}</span><span>{lyd(Math.max(0, o.price - o.deposit), lang)}</span></div>
            <div><span>{w.delivery}</span><span>{o.delivery_fee === null ? w.delChat : o.delivery_fee === 0 ? (lang === 'ar' ? 'مجاني' : 'Free') : lyd(o.delivery_fee, lang)}</span></div>
            {status === 'delivered' ? null : <div class="left"><span>{w.payOnDel} <small>{w.payOnDelHow}</small></span><span>{lyd(restOf(o), lang)}{o.delivery_fee === null ? <small> {w.plusDel}</small> : null}</span></div>}
          </div>
          {status === 'delivered' ? null : <p class="so-lock">{SoIcons.lock}<span>{w.lock}</span></p>}
        </div>
      ) : null}
      {msgBtn}
      <a class="btn ghost wide" href={`/${lang}/`}>{tr.keepShopping}</a>
    </section>
  ))
})

/** Not exported for the shop: kept here so the day helpers stay in one place. */
export const _soDays = { fmtDay, msOf }
