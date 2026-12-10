// Fixed verdict rules. The agent's opinion is shown as a note only.
//
// Rules from the user (2026-11-08):
// - A CAPTCHA / bot wall never makes a retailer Not feasible (onboarding bypasses bots).
// - A country block never makes it Not feasible either: the user turns on a VPN and the check goes on
//   (onboarding uses a tunnel for that country).
// - A login wall is fine when an account is available (the user signs in, or hands the login to the tool).
//   No account available = Needs CSM.
// - Store pages are their own line: set 3 pickup stores on category pages. Failing that makes only
//   "Store pages" not feasible, never the whole retailer.
// - If no browser can reach the content at all, the tool can't decide: "Manual check needed".
//
// Rules from the user (2026-12-02), after an audit of wrong "Feasible" results (Jira: 8 onboardings failed after a
// Feasible check; 3 bot protection, 2 store setting):
// - Crawler-like visit: the home, category, search and product pages are opened once more in a clean browser through
//   a residential proxy in the retailer's country, with nobody helping. Blocked there = Not feasible. This is the one
//   case where bot protection counts; a challenge a person solves in the main browser still never does. A proxy that
//   does not connect leaves the result unchanged ("not tested through a proxy").
// - Default store (SOP "Store Selection"): when prices need a store, the check confirms a store can be set without
//   signing in and stays set. If not: Needs CSM.
// - Both apply to checks started from 2026-12-02 on (input.rules >= 2); saved checks are judged as before.

export const CORE_PAGES = ['category', 'search', 'detail']
export const OPTIONAL = ['banner', 'mla']
// Rule from the user (2026-12-02): the person picks the pages to check (category, search and product are ticked by
// default). Only those pages are judged. Checks saved before the choice existed (no input.pages) used all three.
export const pagesOf = (options = {}) => Array.isArray(options.pages) ? CORE_PAGES.filter(p => options.pages.includes(p)) : CORE_PAGES
// A login, product data or crawler check on a page that was not chosen is not judged.
const unchosen = (k, pages) => ['login', 'dom', 'crawl'].includes(k.split(':')[0]) && CORE_PAGES.includes(k.split(':')[1]) && !pages.includes(k.split(':')[1])
export const MANUAL = 'Manual check needed'
// Statuses that pass the check but leave a note for onboarding.
const PASS_WITH_NOTE = ['bypass_needed', 'account_needed']

/** Every check the core verdict needs. Missing ones count as unknown. */
export function requiredCoreKeys(options = {}) {
  const keys = ['open:site', 'bot:site'] // bot protection is one check for the whole retailer
  const pages = pagesOf(options)
  for (const p of pages) keys.push(`login:${p}`, `dom:${p}`)
  if (options.rules >= 2) keys.push('store:home') // default store
  if (options.proxy) keys.push(...['home', ...pages].map(p => `crawl:${p}`)) // crawler-like visit through the proxy
  return keys
}

// A crawler-like visit that could not be done (the proxy did not reach the site) is "not tested": it changes nothing.
const notTested = (k, c) => k.startsWith('crawl:') && c.status === 'unknown'

/**
 * Check statuses: pass | fail | needs_csm | unknown | bypass_needed | account_needed | blocked
 *  - bypass_needed: bot protection (bot) or a country block opened with a VPN (open); onboarding needs a bypass/tunnel.
 *  - account_needed (login): prices need signing in, and an account was available.
 *  - blocked: no browser could reach the content of that page.
 * @param {Record<string,{status:string, evidence?:string}>} checks keyed `${area}:${page}`
 * @param {{completed:boolean, options:{banner?:boolean, mla?:boolean}}} run
 */
/**
 * Is this problem only about prices? (The agent flags it with priceOnly; older runs: a needs-CSM
 * login or data check whose evidence talks about prices.)
 */
export function isPriceOnly(key, c) {
  // Only a needs-CSM gap can be waived; a fail or a blocked page never can.
  if (c.status !== 'needs_csm' || !['login', 'dom'].includes(key.split(':')[0])) return false
  if (c.priceOnly !== undefined) return c.priceOnly === true
  // Runs from before the flag existed: the evidence must talk about prices and not about stock.
  return /\bprices?\b|\bpricing\b/i.test(c.evidence || '') && !/\bstock\b|availability/i.test(c.evidence || '')
}

/**
 * One result per page type for the results table: home, category, search, product (detail), then the
 * optional pages the ticket asked for. Core pages use the same rule order as computeVerdict, applied to
 * that page's own checks; banners and store pages reuse verdict.optional as it is.
 * States: pass | fail | csm (ask the CSM) | manual (check by hand) | notrun.
 * @returns {{page:string, state:string, keys:string[], withoutPrices?:boolean, value?:string}[]}
 */
export function pageResults(checks = {}, verdict = {}) {
  const entries = Object.entries(checks)
  const pageOf = k => { const [area, page] = k.split(':'); return area === 'open' || ['site', 'home'].includes(page) ? 'home' : page }
  const rows = ['home', ...(verdict.pages || CORE_PAGES)].map(page => {
    const recs = entries.filter(([k]) => !OPTIONAL.includes(k.split(':')[0]) && k !== 'store:site' && pageOf(k) === page)
    const judged = recs.filter(([k, c]) => !(k.startsWith('bot:') && ['pass', 'fail'].includes(c.status)) && !PASS_WITH_NOTE.includes(c.status) && !notTested(k, c))
    // Saved verdicts from before 2026-12-02 carry no list: they get the old required checks.
    const required = (verdict.required || requiredCoreKeys()).filter(k => pageOf(k) === page)
    let state = 'pass'
    if (judged.some(([, c]) => c.status === 'fail')) state = 'fail'
    else if (judged.some(([, c]) => c.status === 'blocked')) state = 'manual'
    else if (judged.some(([, c]) => ['needs_csm', 'unknown'].includes(c.status))) state = 'csm'
    else if (required.some(k => !checks[k])) state = 'notrun'
    const row = { page, state, keys: recs.map(([k]) => k), required }
    // The CSM approved onboarding without prices: that is only possible when prices were the only gap.
    if (state === 'csm' && verdict.withoutPrices) Object.assign(row, { state: 'pass', withoutPrices: true })
    return row
  })
  const OPTIONAL_STATE = { Feasible: 'pass', 'Not feasible': 'fail', 'Needs CSM': 'csm', [MANUAL]: 'manual', 'Not checked': 'notrun' }
  for (const [area, value] of Object.entries(verdict.optional || {})) {
    // Older runs saved values such as "Needs CSM (not checked)".
    const state = OPTIONAL_STATE[value] || (/^Needs CSM/.test(value) ? 'csm' : 'notrun')
    rows.push({ page: area, state, value, keys: entries.filter(([k]) => k.startsWith(`${area}:`)).map(([k]) => k) })
  }
  return rows
}

/**
 * @param decision 'no_price' = the CSM approved onboarding without prices; 'ask_csm' (older runs) = keep asking the CSM.
 */
export function computeVerdict(checks, { completed, options = {}, decision = null }) {
  const entries = Object.entries(checks)
  // A bot wall never counts against a retailer: an old "fail" on a bot check is read as "bypass needed".
  const bypass = entries.filter(([k, c]) => k.startsWith('bot:') && ['bypass_needed', 'fail'].includes(c.status)).map(([k, c]) => ({ page: k.split(':')[1], evidence: c.evidence }))
  const geo = entries.filter(([k, c]) => k === 'open:site' && c.status === 'bypass_needed').map(([, c]) => c.evidence)
  const account = entries.filter(([k, c]) => k.startsWith('login:') && c.status === 'account_needed').map(([k]) => k.split(':')[1])
  const blockedPages = entries.filter(([, c]) => c.status === 'blocked').map(([k]) => k)
  const pages = pagesOf(options)
  if (!completed) return { core: 'Incomplete', optional: {}, missing: [], required: requiredCoreKeys(options), pages, bypass, geo, account, blockedPages }

  // The old core "store:site" check (before 2026-11-08) is shown but no longer judged.
  const core = entries.filter(([k]) => !OPTIONAL.includes(k.split(':')[0]) && k !== 'store:site' && !unchosen(k, pages))
  const judged = core.filter(([k, c]) => !(k.startsWith('bot:') && ['pass', 'fail'].includes(c.status)) && !PASS_WITH_NOTE.includes(c.status) && !notTested(k, c))
  const blockedCorePages = new Set(judged.filter(([, c]) => c.status === 'blocked').map(([k]) => k.split(':')[1]))
  // Checks that could not run because their page was blocked are covered by "Manual check needed".
  const required = requiredCoreKeys(options)
  const missing = required.filter(k => !checks[k] && !blockedCorePages.has(k.split(':')[1]) && !blockedCorePages.has('site'))

  let verdict = 'Feasible'
  if (judged.some(([, c]) => c.status === 'fail')) verdict = 'Not feasible'
  else if (blockedCorePages.size) verdict = MANUAL
  else if (judged.some(([, c]) => ['needs_csm', 'unknown'].includes(c.status))) verdict = 'Needs CSM'
  else if (missing.length) verdict = 'Incomplete' // checks were skipped: run it again, nothing to ask the CSM yet

  // Some retailers are onboarded without prices. When prices are the only thing missing, the result stays
  // Needs CSM until the CSM approves onboarding without prices (user, 2026-12-02; before, the team decided alone).
  const problems = judged.filter(([, c]) => c.status !== 'pass')
  const priceOnly = !missing.length && problems.length > 0 && problems.every(([k, c]) => isPriceOnly(k, c))
  let withoutPrices = false
  if (priceOnly && decision === 'no_price') { verdict = 'Feasible'; withoutPrices = true }

  const optional = {}
  for (const area of OPTIONAL) {
    if (!options[area]) continue
    let c = entries.filter(([k]) => k.startsWith(`${area}:`)).map(([, v]) => v)
    // Banners are checked on the home, category and search pages. Most sites have none on listing pages, so a page
    // without banners only counts when no page has any (rule from the user, 2026-12-02).
    if (area === 'banner' && c.some(x => x.status === 'pass')) c = c.filter(x => x.status !== 'fail')
    optional[area] = !c.length ? (blockedCorePages.has('site') ? MANUAL : 'Not checked')
      : c.some(x => x.status === 'fail') ? 'Not feasible'
      : c.some(x => x.status === 'blocked') ? MANUAL
      : c.some(x => !['pass', ...PASS_WITH_NOTE].includes(x.status)) ? 'Needs CSM'
      : 'Feasible'
  }
  return { core: verdict, optional, missing, required, pages, bypass, geo, account, blockedPages, priceOnly, withoutPrices, decision: priceOnly ? decision : null }
}
