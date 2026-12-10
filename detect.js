// Bot-block and vendor detection.
// Copied from the config repo so this app runs without a config checkout:
//   config/.claude/skills/onboard-retailer/gate.js (BLOCK_TITLE, VENDOR_MARKERS, thresholds, detectBotBlock)
//   config/.claude/skills/tunnel-advisor/advisor.js (VENDORS cookie/host markers)
// Keep in sync by hand if those change.

export const BLOCK_TITLE = /access denied|access to this page has been denied|blocked|captcha|challenge|are you a human|verify you|just a moment|attention required|pardon our interruption|request unsuccessful/i

// Vendor markers ship on healthy pages too, so they only count on a thin page (gate.js rule).
export const VENDOR_MARKERS = [
  ['cloudflare', /cf-browser-verification|cf-challenge-running|__cf_chl_|cdn-cgi\/challenge-platform|challenges\.cloudflare\.com/i],
  ['datadome', /captcha-delivery\.com|datadome/i],
  ['perimeterx', /perimeterx|_pxhd|px-captcha|px-cdn\.net|px-cloud\.net/i],
  ['imperva', /incapsula|_incap_|imperva|_Incapsula_Resource|reese84/i],
  ['akamai', /akamai.*reference\s*#/i],
  ['kasada', /kasada|kpsdk/i],
  ['captcha widget', /\/recaptcha\/api2\/bframe|class\s*=\s*["'][^"']*\bg-recaptcha\b|\bh-captcha\b|hcaptcha\.com\/captcha|\bcf-turnstile\b|geetest_panel|funcaptcha|arkoselabs|press\s*(?:&amp;|&|and)\s*hold/i]
]

// Cookie names that reveal a vendor even on a healthy page (advisor.js VENDORS).
export const VENDOR_COOKIES = [
  ['cloudflare', /^(cf_clearance|__cf_bm)$/],
  ['perimeterx', /^_px(3|2|hd)?$/],
  ['datadome', /^datadome$/],
  ['akamai', /^(_abck|bm_sz|ak_bmsc)$/],
  ['imperva', /^(incap_ses|visid_incap|reese84)/]
]

const GEO_TEXT = /not available in your (country|region)|not available in your location|unavailable in your region|only available in|geo.?block|region.?restricted/i

export const EMPTY_TEXT = 200
export const THIN_TEXT = 1000

/**
 * Script for chrome-devtools `evaluate_script` (arg `function`) or neo `evaluate_in_page`.
 * Returns a compact probe so the agent never pastes whole pages into a tool call.
 */
export function probeScript() {
  const markers = JSON.stringify(VENDOR_MARKERS.map(([n, re]) => [n, re.source, re.flags]))
  return `() => {
  const html = document.documentElement ? document.documentElement.outerHTML : '';
  const clone = document.body ? document.body.innerText || '' : '';
  const markers = ${markers};
  const vendorHits = markers.filter(([, s, f]) => new RegExp(s, f).test(html)).map(([n]) => n);
  const pick = sel => document.querySelector(sel);
  const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map(s => s.textContent || '');
  return {
    url: location.href,
    title: document.title || '',
    textLength: clone.replace(/\\s+/g, ' ').trim().length,
    textSample: clone.replace(/\\s+/g, ' ').trim().slice(0, 400),
    vendorHits,
    cookieNames: document.cookie.split(';').map(c => c.split('=')[0].trim()).filter(Boolean),
    dataBlobs: {
      nextData: !!pick('#__NEXT_DATA__'),
      nuxt: typeof window.__NUXT__ !== 'undefined',
      initialState: typeof window.__INITIAL_STATE__ !== 'undefined' || typeof window.__PRELOADED_STATE__ !== 'undefined',
      ldJsonProduct: ld.some(t => /"@type"\\s*:\\s*"Product"/.test(t)),
      ldJsonItemList: ld.some(t => /"@type"\\s*:\\s*"ItemList"/.test(t))
    },
    localStorageKeys: (() => { try { return Object.keys(localStorage).slice(0, 60) } catch { return [] } })()
  };
}`
}

/**
 * Classify a probe (output of probeScript) the same way gate.js classifies a saved page.
 * @returns {{blocked:boolean, strong:string[], vendors:string[], thinWithVendor:boolean, geo:boolean, textLength:number}}
 */
export function classifyProbe(probe = {}) {
  const title = String(probe.title || '').trim()
  const textLength = Number(probe.textLength) || 0
  const cookieVendors = VENDOR_COOKIES
    .filter(([, re]) => (probe.cookieNames || []).some(c => re.test(c)))
    .map(([n]) => n)
  const vendors = [...new Set([...(probe.vendorHits || []), ...cookieVendors])]
  const strong = []
  if (title && BLOCK_TITLE.test(title)) strong.push(`title "${title}"`)
  if (textLength < EMPTY_TEXT) strong.push(`only ${textLength} chars of visible text`)
  const pageMarkers = (probe.vendorHits || []).length > 0
  const thinWithVendor = pageMarkers && textLength < THIN_TEXT
  const geo = GEO_TEXT.test(`${title} ${probe.textSample || ''}`)
  return { blocked: strong.length > 0 || thinWithVendor, strong, vendors, thinWithVendor, geo, textLength }
}

/** Same check on raw HTML (used by check.js samples). */
export function detectBotBlock(html) {
  const title = ((html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim()
  const text = html
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const vendorHits = VENDOR_MARKERS.filter(([, re]) => re.test(html)).map(([n]) => n)
  return classifyProbe({ title, textLength: text.length, textSample: text.slice(0, 400), vendorHits, cookieNames: [] })
}

// ---------- home page banners ----------
// The agent finds the banner groups and writes their selectors; measureBanners measures them in the page and
// classifyBanners decides, per banner, whether onboarding can read it straight from the page (a CSS extract rule,
// config repo retailer/*/extract/banners/*.banner.json) or has to save it as a picture first (DriverUtils.captureElement
// in retailer/*/gather/*-home.groovy). Rules were taken from how the config repo handles 1,488 home banner rules.

/**
 * Runs inside the retailer's page, so it may use nothing from this module. One entry per banner (copies left out):
 *  s  where the main picture comes from: an attribute an extract rule can read (src, srcset, data-src, …), 'style'
 *     (inline background), or a reason it can't: 'sheet' (stylesheet background), 'video', 'canvas', 'svg', 'frame',
 *     'custom' (custom element), 'none' (no picture address in the page)
 *  c  main picture's share of the banner in %, c2 the second picture's share (0 when there is none)
 *  t  characters of page text over the banner; l 'h' link, 'k' click hint, '' none; a 1 when the picture has alt text
 *  f  flags: 'h' not rendered (decided by its siblings), 'p' has an add-to-cart control
 *  k  short hash of picture address + link, used to spot copies ('' without a real address)
 */
function measureBanners(groups) {
  const rect = e => e.getBoundingClientRect()
  const clip = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  const real = u => !!u && !/^\s*data:/i.test(u) && !/(^|\/)(blank|spacer|pixel|placeholder|transparent|1x1)[^/]*\.(gif|png|svg|jpe?g|webp)(\?|#|$)/i.test(u)
  const LAZY = /^data-(lazy-?)?(src|srcset|original|image|bg|background)$/i
  const cls = n => n.getAttribute && (n.getAttribute('class') || '')
  const from = img => {
    if (real(img.getAttribute('src'))) return 'src'
    if (real(img.getAttribute('srcset'))) return 'srcset'
    const p = img.closest('picture')
    if (p && [...p.querySelectorAll('source')].some(s => real(s.getAttribute('srcset') || s.getAttribute('data-srcset')))) return 'srcset'
    const lazy = [...img.attributes].find(a => LAZY.test(a.name) && real(a.value))
    return lazy ? lazy.name : ''
  }
  const address = img => img.currentSrc || img.getAttribute('src') || ([...img.attributes].find(a => LAZY.test(a.name)) || {}).value || ''
  const hash = s => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }
  const measure = (el, box) => {
    const R = rect(el), A = R.width * R.height, shown = A > 0
    const share = n => shown ? clip(rect(n), R) / A : 0
    let imgs = [...(el.matches('img') ? [el] : []), ...el.querySelectorAll('img')]
    // Next.js and similar add a data: sizer image next to the real one; ignore it when a real picture exists
    if (imgs.some(from)) imgs = imgs.filter(from)
    const pics = imgs.map(i => ({ i, c: share(i) })).filter(x => !shown || x.c >= 0.08).sort((a, b) => b.c - a.c)
    const cands = []
    const imgCand = pics[0] && { s: from(pics[0].i) || 'none', c: shown ? pics[0].c : 1 }
    if (imgCand) cands.push(imgCand)
    const nodes = [el, ...[...el.querySelectorAll('*')].slice(0, 400)]
    const bgNode = nodes.find(n => (n === el || !shown || share(n) >= 0.3) && (/url\(/i.test(getComputedStyle(n).backgroundImage) || [...n.attributes].some(a => LAZY.test(a.name) && /bg|background/i.test(a.name) && real(a.value))))
    if (bgNode) {
      const lazy = [...bgNode.attributes].find(a => LAZY.test(a.name) && real(a.value))
      cands.push({ s: /url\(/i.test(bgNode.getAttribute('style') || '') ? 'style' : lazy ? lazy.name : 'sheet', c: bgNode === el || !shown ? 1 : share(bgNode) })
    }
    for (const [sel, s] of [['video', 'video'], ['canvas', 'canvas'], ['iframe', 'frame'], [':scope > svg, :scope > * > svg', 'svg']]) {
      const n = [...el.querySelectorAll(sel)].find(x => !shown || share(x) >= 0.3)
      if (n) cands.push({ s, c: shown ? share(n) : 1 })
    }
    const host = nodes.find(n => n !== el && n.shadowRoot && (!shown || share(n) >= 0.3))
    if (host) cands.push({ s: 'custom', c: shown ? share(host) : 1 })
    // A picture that fills most of the banner wins over a decorative background behind it.
    const main = imgCand && imgCand.c >= 0.6 ? imgCand : cands.sort((a, b) => b.c - a.c)[0] || { s: 'none', c: 0 }
    const a = el.closest('a[href]') || el.querySelector('a[href]')
    const href = a ? a.getAttribute('href') || '' : ''
    const realHref = href && !/^\s*(#|javascript:)/i.test(href)
    const hint = el.matches('[onclick],[role=link],[data-href],[data-url]') || el.querySelector('[onclick],[role=link],[data-href],[data-url]') || (shown && getComputedStyle(el).cursor === 'pointer')
    const mainImg = main === imgCand ? pics[0].i : null
    const addr = mainImg ? address(mainImg) : ''
    const flags = (shown ? '' : 'h') + (el.querySelector('[class*="add-to-cart" i],[class*="addtocart" i],[class*="add_to_cart" i],[data-testid*="add-to-cart" i],button[class*="cart" i],button[class*="basket" i]') ? 'p' : '')
    return {
      s: main.s, c: Math.round(main.c * 100), c2: pics[1] ? Math.round(pics[1].c * 100) : 0,
      t: ((shown ? el.innerText : el.textContent) || '').replace(/\s+/g, ' ').trim().length,
      l: realHref ? 'h' : hint ? 'k' : '', a: mainImg && (mainImg.getAttribute('alt') || '').trim() ? 1 : 0,
      f: flags, k: real(addr) ? hash(addr + '|' + href) : ''
    }
  }
  return {
    vw: window.innerWidth,
    groups: (Array.isArray(groups) ? groups : [groups]).map(g => {
      g = g || {}
      const out = { position: g.position, kind: g.kind, group: String(g.group || '').slice(0, 300), item: String(g.item || '').slice(0, 300), seen: g.seen || null }
      let cs
      try { cs = document.querySelectorAll(out.group) } catch (e) { return { ...out, error: 'the group selector is not valid CSS' } }
      out.containers = cs.length
      const box = cs[0]
      if (!box) return { ...out, matched: 0, clones: 0, unique: 0, items: [] }
      let els
      try { els = out.item ? [...box.querySelectorAll(out.item)] : [box] } catch (e) { return { ...out, error: 'the item selector is not valid CSS' } }
      out.matched = els.length
      // A copy is marked on the item or on a wrapper between it and the group (Owl puts "cloned" on the wrapper)
      const isCopy = el => { for (let n = el; n && n !== box; n = n.parentElement) if (/(^|[\s_-])(cloned?|duplicate)([\s_-]|$)/i.test(cls(n)) || n.getAttribute('data-clone') === 'true') return true; return false }
      const keys = new Set(), items = []
      let clones = 0
      for (const el of els) {
        if (isCopy(el)) { clones++; continue }
        const m = measure(el, box)
        if (m.k && keys.has(m.k)) { clones++; continue }
        if (m.k) keys.add(m.k)
        items.push(m)
      }
      return { ...out, clones, unique: items.length, items: items.slice(0, 24) }
    })
  }
}

/** In-page script: run it once on the home page; it installs window.__feasBanners(groups) and answers 'ready'. */
export function bannerProbeScript() {
  return `() => {\n  window.__feasBanners = ${measureBanners.toString()};\n  return 'ready';\n}`
}

// Picture sources a CSS rule cannot read, with the plain reason shown to the user.
const CAPTURE_REASON = {
  sheet: 'background image', none: 'no picture address in the page', video: 'video or animation', canvas: 'video or animation',
  svg: 'drawn graphic', frame: 'inside an advert frame', custom: 'inside a custom element'
}
// Banners the agent counted but the probe could not reach, and why (group input `seen.why`).
const SEEN_REASON = { slides: 'one slide at a time', frame: 'inside an advert frame', custom: 'inside a custom element' }
const SIZEABLE = 8 // a second picture from 8% of the banner means the banner is a layout of pictures
const PAGE_TEXT = 20 // this much page text over the picture (headline, prices) is lost unless the banner is captured
// Generated class names: CSS-in-JS hashes (css-1x2y3z, sc-bdVaJa) and CSS-module hashes (Hero_slide__3xK9a).
const GENERATED = /(^|[\s.#>+~:(,])(css|sc|jsx|emotion|styled)-[A-Za-z0-9]{4,}|__(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{5,}/

/** 'page' when a CSS rule can read the banner, otherwise the plain reason it has to be saved as a picture. */
export function bannerMethod(it = {}) {
  if (CAPTURE_REASON[it.s]) return CAPTURE_REASON[it.s]
  if (!it.s) return CAPTURE_REASON.none
  if ((Number(it.c2) || 0) >= SIZEABLE) return 'several pictures'
  if ((Number(it.t) || 0) >= PAGE_TEXT) return 'text drawn by the page'
  return 'page'
}

const mostCommon = list => {
  const n = new Map()
  for (const x of list) n.set(x, (n.get(x) || 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
}

/**
 * Turn the probe output into counts. Never throws: odd input gives zero banners and a warning.
 * @returns {{total:number, collectable:number, page:number, picture:number, notMeasured:number, groups:object[], warnings:string[]}}
 */
export function classifyBanners(probe) {
  const warnings = []
  const list = Array.isArray(probe?.groups) ? probe.groups.filter(g => g && typeof g === 'object').slice(0, 8) : []
  const groups = list.map(g => {
    const name = `${g.position || 'unplaced'} ${g.kind || 'group'}`
    const raw = (Array.isArray(g.items) ? g.items : []).filter(x => x && typeof x === 'object')
    // Not-rendered slides take the verdict of their measured siblings, or their own source when none was measured.
    const shown = raw.filter(x => !String(x.f || '').includes('h')).map(bannerMethod)
    const methods = raw.map(x => String(x.f || '').includes('h') ? (mostCommon(shown) || bannerMethod(x)) : bannerMethod(x))
    const unique = Math.max(Number(g.unique) || 0, raw.length)
    // ponytail: the probe sends at most 24 banners per group; the rest are taken to follow the group's most common method
    while (methods.length < unique) methods.push(mostCommon(methods))
    const seenCount = Math.max(0, Number(g.seen?.count) || 0), why = SEEN_REASON[g.seen?.why]
    const gap = Math.max(0, seenCount - methods.length)
    if (gap && why) methods.push(...Array(gap).fill(why))
    const notMeasured = gap && !why ? gap : 0
    const page = methods.filter(m => m === 'page').length
    const productLike = raw.filter(x => String(x.f || '').includes('p')).length
    const unstable = GENERATED.test(`${g.group || ''} ${g.item || ''}`)
    if (g.error) warnings.push(`${name}: ${g.error}.`)
    else if (!g.containers) warnings.push(`${name}: the group selector found nothing on the page.`)
    else if (!g.matched) warnings.push(`${name}: the item selector found nothing inside the group.`)
    if (productLike) warnings.push(`${name}: ${productLike} item${productLike > 1 ? 's have' : ' has'} an add-to-cart button, so this looks like a product list, not banners. Leave it out if so.`)
    if (seenCount && seenCount < unique) warnings.push(`${name}: you counted ${seenCount} but ${unique} were measured. Check for copies or non-banner items.`)
    if (notMeasured) warnings.push(`${name}: you counted ${seenCount} but only ${unique} were measured. Fix the selectors, or set seen.why when the rest can't be reached.`)
    if (unstable) warnings.push(`${name}: the selectors use generated class names that may change. Use stable ones if you can.`)
    return {
      position: g.position || null, kind: g.kind || null,
      count: methods.length + notMeasured, page, picture: methods.length - page, notMeasured,
      reasons: [...new Set(methods.filter(m => m !== 'page'))],
      link: raw.filter(x => x.l === 'h' || x.l === 'k').length, alt: raw.filter(x => Number(x.a) === 1).length,
      // Kept for comparing with config files later; never shown to users.
      group: String(g.group || '').slice(0, 300), item: String(g.item || '').slice(0, 300),
      containers: Number(g.containers) || 0, matched: Number(g.matched) || 0, clones: Number(g.clones) || 0, seen: seenCount || null,
      unstable, productLike
    }
  })
  if (!groups.length) warnings.push('No banner groups were measured.')
  if (probe && Number(probe.vw) && probe.vw < 1000) warnings.push(`The page was measured ${probe.vw} px wide; banners can differ on a desktop window.`)
  const sum = k => groups.reduce((n, g) => n + g[k], 0)
  return { total: sum('count'), collectable: sum('count') - sum('notMeasured'), page: sum('page'), picture: sum('picture'), notMeasured: sum('notMeasured'), groups, warnings }
}
