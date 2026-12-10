// Report rendering. Every site-derived string goes through esc().
import { pageResults } from './verdict.js'

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const AREA_LABEL = { open: 'Site opens', bot: 'Bot protection', login: 'Login', dom: 'Product data', store: 'Store selection', crawl: 'Crawler-like visit', banner: 'Banners', mla: 'Store pages' }
const ORDER = ['open', 'bot', 'store', 'login', 'dom', 'crawl', 'banner', 'mla']
const OPTIONAL_AREAS = ['banner', 'mla']
const PAGE_ORDER = ['site', 'home', 'category', 'search', 'detail', 'store']

export function sortedChecks(checks) {
  return Object.values(checks).sort((a, b) =>
    ORDER.indexOf(a.area) - ORDER.indexOf(b.area) || PAGE_ORDER.indexOf(a.page) - PAGE_ORDER.indexOf(b.page))
}

const STATUS_WORD = { fail: 'failed', needs_csm: 'needs CSM', unknown: 'not checked', blocked: 'unreachable' }

/** Was a login used in this run (the user signed in, or handed one over)? Older runs: read it from the evidence. */
export function loginUsedOf(run) {
  if (typeof run.loginUsed === 'boolean' && run.loginUsed) return true
  return Object.values(run.checks || {}).some(c => c.area === 'login' && (c.status === 'account_needed' || /signed in with the account/i.test(c.evidence || '')))
}

/** One plain sentence that explains the verdict from the recorded checks. */
const END_REASON = {
  auth: 'Claude isn’t signed in on this computer.',
  not_subscription: 'Claude is set up with an API key instead of a Claude login.',
  no_browser: 'No browser could start: BrowserOS was closed and Chrome was not available.',
  max_turns: 'The check took too many steps and stopped.',
  timeout: 'The check stopped after 60 minutes.',
  cancelled: 'You cancelled the check.',
  server_restart: 'The app was closed or restarted during the check.',
  rate_limited: 'Claude’s usage limit was reached.'
}

export function verdictReason(checks, verdict, { loginUsed = false, endReason = null } = {}) {
  const rows = sortedChecks(checks)
  const core = rows.filter(c => !OPTIONAL_AREAS.includes(c.area) && c.area !== 'store') // store:site is a legacy check
  switch (verdict.core) {
    case 'Not feasible': {
      const f = core.filter(c => c.status === 'fail')
      // The same problem on several pages is said once, naming the pages: "Blocked through the proxy (home page, category page): …"
      const same = new Map()
      for (const c of f) { const k = `${statusPhrase(c, { loginUsed })}|${trim(c.evidence)}`; same.set(k, [...(same.get(k) || []), PAGE_NAME[c.page] || c.page]) }
      return f.length ? [...same].map(([k, pages]) => { const [phrase, ev] = k.split('|'); return `${phrase} (${[...new Set(pages)].join(', ')}): ${ev}.` }).join(' ') : 'A core check failed.'
    }
    case 'Manual check needed': {
      // Use the agent's own reason when it explains the block (e.g. a country block with no VPN).
      const why = checks['open:site']?.status === 'blocked' && checks['open:site'].evidence
      if (why) return `${why.replace(/[.\s]+$/, '')}.`
      const b = (verdict.blockedPages || []).map(k => k.split(':')[1])
      const where = b.includes('site') || !b.length ? 'the site' : b.map(x => `the ${PAGE_NAME[x] || x}`).join(', ')
      return `No browser could open ${where}, so this needs a check by hand.`
    }
    case 'Needs CSM': {
      const n = core.filter(c => ['needs_csm', 'unknown'].includes(c.status))
      const loginPages = n.filter(c => c.area === 'login' && c.status === 'needs_csm').map(c => c.page)
      const parts = []
      if (loginPages.length) parts.push(loginUsed ? 'the account we signed in with shows no prices' : 'prices need a login and no account was available')
      // Hidden data on a login page is the same problem; list everything else once, in plain words.
      for (const c of n) {
        if (c.area === 'login' && c.status === 'needs_csm') continue
        if (c.area === 'dom' && loginPages.includes(c.page)) continue
        parts.push(`${(PAGE_NAME[c.page] || c.page)}: ${statusPhrase(c, { loginUsed }).toLowerCase()}`)
      }
      const t = parts.join('; ')
      if (!t) return 'This check was saved by an older version of the tool. Run it again for an up-to-date verdict.'
      return `The CSM needs to confirm: ${t.charAt(0).toLowerCase() + t.slice(1)}.`
    }
    case 'Feasible': {
      if (verdict.withoutPrices) return 'Everything except prices is there. The CSM approved onboarding without prices.'
      const extra = []
      if ((verdict.bypass || []).length) extra.push('bot protection')
      if ((verdict.geo || []).length) extra.push('a country block')
      if ((verdict.account || []).length) extra.push('a login')
      return extra.length ? `All core checks passed. Onboarding will need to handle ${extra.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : 'All core checks passed.'
    }
    default: {
      const m = verdict.missing || []
      if (endReason === 'completed' && m.length) return `The check finished, but ${m.length} check${m.length > 1 ? 's were' : ' was'} not recorded. Run it again.`
      const why = END_REASON[endReason] || 'The check ended early.'
      const done = rows.length
      return `${why} ${done ? `${done} check${done > 1 ? 's were' : ' was'} recorded before it stopped.` : 'Nothing was recorded.'}`
    }
  }
}

const minutes = (a, b) => (a && b ? `${Math.max(1, Math.round((b - a) / 60000))} min` : 'n/a')

function testUrlList(result) {
  const t = (result && result.testUrls) || {}
  return ['home', 'category', 'search', 'detail', 'store'].filter(k => t[k]).map(k => [k, t[k]])
}

/**
 * What could still make onboarding slow or fail, although the result is Feasible. Plain lines, each only when
 * true. Evidence (Jira, 2026-12-02): bot protection caused 3 of 8 failed onboardings and 9 of 13 hard ones.
 */
export function riskLines({ checks = {}, result, input = {} }) {
  const out = []
  const vendors = (result && result.vendors) || []
  const seen = vendors.length ? ` (${vendors.join(', ')})` : ''
  const bot = checks['bot:site']
  if (bot && ['bypass_needed', 'fail'].includes(bot.status)) out.push(`Bot protection${seen}: a check showed during this check, so onboarding needs a bypass.`)
  else if (vendors.length) out.push(`Bot protection seen${seen}, silent during this check.`)
  const crawl = Object.values(checks).filter(c => c.area === 'crawl')
  const solvable = crawl.filter(c => c.status === 'bypass_needed').map(c => PAGE_NAME[c.page] || c.page)
  if (solvable.length) out.push(`Through the proxy a check showed on the ${solvable.join(', ')}; the BOT team has a solver for it.`)
  if (!crawl.length) out.push('Not tested through a proxy.')
  else if (crawl.every(c => c.status === 'unknown')) out.push('Not tested through a proxy: the proxy did not reach the site.')
  const search = checks['dom:search'], searchUrl = result && result.testUrls && result.testUrls.search
  if (search && (search.noAddress || (searchUrl && !/^https?:\/\/\S+$/.test(searchUrl)))) out.push('Search has no page address of its own; the crawler has to type the search word.')
  out.push('Checked on one category, one search word and one product.')
  return out
}
export const RISK_NOTE = 'These do not change the result, but they are the usual reasons onboarding takes longer. Confirm them before promising a date.'

/** Copy-ready Jira text (jira-comment-style: strong labels, one <p> each, <ul> for 3+ items, no emoji, no tables). */
export function jiraSection(run) {
  const { input, result, verdict, startedAt, endedAt } = run
  const date = new Date(endedAt || Date.now()).toISOString().slice(0, 10)
  const urls = testUrlList(result)
  const client = clientLine(input, result)
  const pages = pageTable(run)
  const risks = verdict.core === 'Feasible' ? riskLines(run) : []
  const reason = verdictReason(run.checks || {}, verdict, { loginUsed: loginUsedOf(run), endReason: run.endReason })

  const title = verdict.withoutPrices ? 'Feasible (without prices)' : verdict.core
  const decided = verdict.withoutPrices ? `Onboard without prices: approved by the CSM${run.decisionAt ? ` on ${new Date(run.decisionAt).toISOString().slice(0, 10)}` : ''}. Prices will not be collected.` : ''
  const line = r => `${r.name}: ${r.word}.${r.note ? ` ${r.note}` : ''}`
  const html = [
    `<p><strong>Feasibility check — ${esc(date)} — ${esc(title)}</strong></p>`,
    `<p>${esc(reason)}</p>`,
    decided ? `<p><strong>Decision:</strong> ${esc(decided)}</p>` : '',
    `<p><strong>Retailer:</strong> ${esc(input.name)} (${esc(input.url)})</p>`,
    client ? `<p><strong>Client:</strong> ${esc(client)}</p>` : '',
    `<p><strong>Result per page:</strong></p>`,
    `<ul>${pages.map(r => `<li>${esc(line(r))}</li>`).join('')}</ul>`,
    urls.length ? `<p><strong>Test URLs:</strong></p><ul>${urls.map(([k, u]) => `<li>${esc(URL_LABEL[k])}: ${esc(u)}</li>`).join('')}</ul>` : '',
    result && result.storeInfo ? `<p><strong>Store selection:</strong> ${esc(result.storeInfo)}</p>` : '',
    risks.length ? `<p><strong>Risks for onboarding:</strong></p><ul>${risks.map(t => `<li>${esc(t)}</li>`).join('')}</ul><p>${esc(RISK_NOTE)}</p>` : '',
    `<p><strong>Run time:</strong> ${esc(minutes(startedAt, endedAt))}</p>`
  ].filter(Boolean).join('\n')

  const md = [
    `**Feasibility check — ${date} — ${title}**`,
    reason,
    '',
    decided ? `**Decision:** ${decided}` : '',
    `**Retailer:** ${input.name} (${input.url})`,
    client ? `**Client:** ${client}` : '',
    '',
    '**Result per page:**',
    ...pages.map(r => `- ${line(r)}`),
    urls.length ? '\n**Test URLs:**' : '',
    ...urls.map(([k, u]) => `- ${URL_LABEL[k]}: ${u}`),
    result && result.storeInfo ? `\n**Store selection:** ${result.storeInfo}` : '',
    risks.length ? '\n**Risks for onboarding:**' : '',
    ...risks.map(t => `- ${t}`),
    risks.length ? RISK_NOTE : '',
    `**Run time:** ${minutes(startedAt, endedAt)}`
  ].filter(x => x !== '').join('\n')

  return { html, md }
}

/** Standalone report page saved as runs/<id>/report.html. */
export function reportPage(run) {
  const { html } = jiraSection(run)
  return `<!doctype html><meta charset="utf-8"><title>Feasibility — ${esc(run.input.name)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem}li{margin:.2rem 0}</style>
${html}`
}

// ---------- plain-language labels and next steps (UI) ----------

const PHRASE = {
  pass: { open: 'Site opens', bot: 'No bot challenge', login: 'No login needed', dom: 'Product data present', store: 'Store selection OK', banner: 'Banners found', mla: 'Pickup stores can be set' },
  fail: { open: "Site doesn't open as a shop", bot: 'Blocked', login: 'Login wall', dom: 'Product data missing', store: "Store can't be set", banner: 'No banners', mla: "Pickup store can't be set" },
  needs_csm: { open: 'Needs CSM', bot: 'Needs CSM', login: 'Login needed, no account', dom: 'Data partly hidden', store: 'No default store', banner: 'Banners need login or a store', mla: 'Needs CSM' },
  bypass_needed: { open: 'Opens with a VPN (country block)', bot: 'Bot protection, bypass needed', crawl: 'Check through the proxy, bypass needed' },
  account_needed: { login: 'Signed in with an account' },
  blocked: {}, unknown: {}
}
const PHRASE_ANY = { bypass_needed: 'Bypass needed', account_needed: 'Signed in with an account', blocked: 'Not reachable', unknown: 'Not checked' }

/** Short human label for one check, e.g. "Login needed, no account". */
export function statusPhrase(c, { loginUsed = false } = {}) {
  if (c.area === 'crawl') return { pass: 'Opens through the proxy', fail: 'Blocked through the proxy', unknown: 'Not tested through a proxy' }[c.status] || (PHRASE[c.status] && PHRASE[c.status].crawl) || PHRASE_ANY[c.status] || c.status
  if (c.area === 'banner' && c.status === 'pass' && c.banners?.total) return `${c.banners.collectable} of ${c.banners.total} banner${c.banners.total > 1 ? 's' : ''} can be collected`
  if (c.area === 'login' && c.status === 'needs_csm' && loginUsed) return 'Signed in, but no prices for this account'
  if (c.area === 'login' && c.status === 'fail' && /one-time code|2FA|OTP|two-factor|verification code/i.test(c.evidence || '')) return 'Login needs a one-time code'
  if (c.area === 'banner' && c.status === 'fail' && /Amazon/.test(c.evidence || '')) return 'Not supported for Amazon'
  return (PHRASE[c.status] && PHRASE[c.status][c.area]) || PHRASE_ANY[c.status] || c.status
}

/** "Acme Foods. Brands used: Crunchy, Choco. <clientInfo>", or null when no client was given. */
export function clientLine(input = {}, result) {
  if (!input.client) return null
  if (!result) return input.client
  const brands = result.clientBrands || []
  const info = result.clientInfo ? ` ${result.clientInfo}` : ''
  if (brands.length) return `${input.client}. Brands used: ${brands.join(', ')}.${info}`
  return `${input.client}. ${result.clientInfo || `No ${input.client} products were found on this site; the pages were checked with other products.`}`
}
const noClientBrands = (input = {}, result) => !!(input.client && result && !(result.clientBrands || []).length)

const PAGE_NAME = { site: 'home page', home: 'home page', category: 'category page', search: 'search page', detail: 'product page', store: 'store pages' }
const trim = s => String(s || '').replace(/[.\s]+$/, '')
const cap = s => s.charAt(0).toUpperCase() + s.slice(1)

// ---------- results table: one row per page type ----------

const PAGE_TITLE = { home: 'Home page', category: 'Category page', search: 'Search page', detail: 'Product page', banner: 'Banners', mla: 'Store pages' }
const URL_LABEL = { home: 'Home page', category: 'Category page', search: 'Search page', detail: 'Product page', store: 'Store pages' }
export const STATE_WORD = { pass: 'Yes', fail: 'No', csm: 'Ask CSM', manual: 'Check by hand', notrun: 'Not checked' }
const BANNER_PAGES = ['home', 'category', 'search']
const TEST_URL_OF = { home: 'home', category: 'category', search: 'search', detail: 'detail', banner: 'home', mla: 'store' }
const PROBLEM = ['fail', 'blocked', 'needs_csm', 'unknown']
// Passing pages read best data-first ("36 tiles with prices. No login needed."); problems lead with the login gap.
const NOTE_ORDER = ['open', 'bot', 'store', 'dom', 'login', 'crawl', 'banner', 'mla']
const PROBLEM_ORDER = ['open', 'bot', 'crawl', 'store', 'login', 'dom', 'banner', 'mla']
const sentence = s => (trim(s) ? `${trim(s)}.` : '')

/**
 * Plain summary of measured home page banners, e.g. "7 of 7 banners can be collected: 5 read from the page,
 * 2 saved as pictures (text drawn by the page, background image). Top carousel 5, middle 1, bottom 1."
 * No selectors or internal names: the tool is used by other teams.
 */
export function bannerSummary(b) {
  if (!b || !b.total) return ''
  const pictures = n => (n === 1 ? 'a picture' : 'pictures')
  const reasons = [...new Set((b.groups || []).flatMap(g => g.reasons || []))]
  const how = !b.collectable ? ''
    : b.page && b.picture ? `${b.page} read from the page, ${b.picture} saved as ${pictures(b.picture)}`
    : b.picture ? (b.collectable === 1 ? 'saved as a picture' : 'all saved as pictures')
    : b.collectable === 1 ? 'read from the page' : 'all read from the page'
  const parts = [how && `${how}${b.picture && reasons.length ? ` (${reasons.join(', ')})` : ''}`, b.notMeasured ? `${b.notMeasured} could not be measured` : ''].filter(Boolean)
  const groups = (b.groups || []).filter(g => g.count).map((g, i) => {
    const pos = g.position || 'other'
    return `${i ? pos : cap(pos)}${g.kind === 'carousel' ? ' carousel' : ''} ${g.count}`
  })
  return `${b.collectable} of ${b.total} banner${b.total > 1 ? 's' : ''} can be collected: ${parts.join('; ')}.${groups.length ? ` ${groups.join(', ')}.` : ''}`
}

/** One short sentence (or two) for one check, in the table's notes column. */
function notePiece(c, { loginUsed, vendors, loginGap }) {
  const phrase = statusPhrase(c, { loginUsed })
  const problem = PROBLEM.includes(c.status)
  const seen = vendors.length ? ` (${vendors.join(', ')})` : ''
  // Measured banners: the counts lead, then the agent's sentence about what they show. Old runs fall through.
  if (c.area === 'banner' && c.banners?.total) return `${bannerSummary(c.banners)} ${problem ? `${phrase}: ` : ''}${sentence(c.evidence)}`.trim()
  // "No banners on the category page." says it all; "No banners: No banners on …" would repeat it.
  if (c.area === 'banner' && c.status === 'fail' && c.evidence) return sentence(c.evidence)
  switch (c.area) {
    case 'bot':
      if (c.status === 'pass') return vendors.length ? `No bot challenge; bot protection seen${seen}.` : 'No bot challenge.'
      if (['bypass_needed', 'fail'].includes(c.status)) return `Bot protection, bypass needed${seen}: ${sentence(c.evidence)}`
      break
    case 'open':
      if (c.status === 'bypass_needed') return `Country block, opened with a VPN: ${sentence(c.evidence)} Onboarding needs a tunnel for that country.`
      break
    case 'login':
      if (!problem) return `${phrase}.`
      break
    case 'dom':
      if (c.status === 'needs_csm' && loginGap) return sentence(c.evidence) // same gap as the login line: say it once
      break
    case 'crawl':
      if (c.status === 'pass') return 'Opens through the proxy with nobody helping.'
      if (c.status === 'unknown') return 'Not tested through a proxy.'
  }
  return problem || c.status === 'bypass_needed' ? `${phrase}: ${sentence(c.evidence)}` : sentence(c.evidence)
}

/** The results table: one row per page type, with a note built from the evidence already recorded. */
export function pageTable(run) {
  const { checks = {}, verdict = {}, result } = run
  const loginUsed = loginUsedOf(run)
  const vendors = (result && result.vendors) || []
  const urls = (result && result.testUrls) || {}
  const rows = pageResults(checks, verdict)
  const home = rows[0].state
  const unreached = home === 'fail' ? 'The home page failed, so this page was not checked.'
    : home === 'manual' ? 'The site could not be opened, so this page was not checked.'
    : run.status === 'done' ? '' : 'The check stopped before this page.'
  return rows.map(r => {
    const recs = r.keys.map(k => checks[k]).filter(Boolean)
    const rank = c => PROBLEM.includes(c.status) ? PROBLEM_ORDER.indexOf(c.area) : 10 + NOTE_ORDER.indexOf(c.area)
    const loginGap = recs.some(c => c.area === 'login' && c.status === 'needs_csm')
    let parts = recs.sort((a, b) => rank(a) - rank(b)).map(c => notePiece(c, { loginUsed, vendors, loginGap }))
    // Banners are measured on up to three pages: list them in page order, each named (one page: no name, as before).
    if (r.page === 'banner' && recs.length > 1) parts = BANNER_PAGES.map(p => recs.find(c => c.page === p)).filter(Boolean).map(c => `${cap(PAGE_NAME[c.page] || c.page)}: ${notePiece(c, { loginUsed, vendors, loginGap })}`)
    if (r.state === 'notrun' && recs.length && r.page !== 'banner' && r.page !== 'mla') {
      for (const k of r.required || []) if (!checks[k]) parts.push(`${AREA_LABEL[k.split(':')[0]]} was not checked.`)
    }
    if (!recs.length) {
      const info = r.page === 'banner' ? result?.bannerInfo : r.page === 'mla' ? result?.mlaInfo : null
      parts.push(info ? sentence(info) : r.page === 'home' ? (run.status === 'done' ? '' : 'The check stopped before this page.') : unreached)
    }
    if (r.withoutPrices) parts.unshift('Onboarding without prices (approved by the CSM).')
    const url = urls[TEST_URL_OF[r.page]] || (r.page === 'home' || r.page === 'banner' ? run.input?.url : null) || null
    return { page: r.page, name: PAGE_TITLE[r.page], state: r.state, word: STATE_WORD[r.state], note: parts.filter(Boolean).join(' '), url, optional: OPTIONAL_AREAS.includes(r.page) }
  })
}

function csmQuestion(c, loginUsed) {
  const page = PAGE_NAME[c.page] || c.page
  if (c.status === 'unknown') return `The ${page} could not be checked (${trim(c.evidence)}). Can we onboard without it?`
  switch (c.area) {
    case 'store': return `Prices or stock only show after a store is chosen and there is no default store (${trim(c.evidence)}). Can we onboard without a default store, and which store should we use?`
    case 'dom': return `On the ${page}, part of the product data is hidden (${trim(c.evidence)}). Is the visible data enough to onboard?`
    case 'login': return loginUsed ? `We signed in with the account provided, but it shows no prices (${trim(c.evidence)}). Can the client provide an account that shows prices?` : `The site needs a login to show prices or stock (${trim(c.evidence)}), and we have no account. Can the client provide a login for onboarding?`
    default: return `${trim(c.evidence)}. Can we proceed with onboarding?`
  }
}

const MANUAL_CHECKS = ['The page loads without a block', 'The price shows and finishes loading', 'Name, stock and images are present', 'No sign-in is needed to see the price']

/**
 * What the user should do next, by verdict.
 * @returns {{ steps: {text:string, action?:'copyReport'|'copyUrls'|'runAgain'|'resume'}[], csmQuestions: string[], manualChecklist: {page:string, url:string|null, items:string[]}[], quote: string|null, note: string|null }}
 */
export function nextSteps(verdict, checks, result, input = {}, { loginUsed = false } = {}) {
  const all = Object.values(checks || {})
  const core = all.filter(c => !OPTIONAL_AREAS.includes(c.area) && c.area !== 'store') // store:site is a legacy check
  const urls = (result && result.testUrls) || {}
  const vendors = (result && result.vendors) || []
  const out = { steps: [], csmQuestions: [], manualChecklist: [], quote: null, headline: null, note: null, notes: [], clientNote: null }
  switch (verdict.core) {
    case 'Feasible':
      out.steps.push({ text: 'Paste the report into the feasibility ticket', action: 'copyReport' })
      out.steps.push({ text: 'Move the ticket to Feasible' })
      out.steps.push({ text: 'When the onboarding ticket appears, add the test URLs', action: 'copyUrls' })
      out.notes = []
      if ((verdict.bypass || []).length) out.notes.push(`Bot protection${vendors.length ? ` (${vendors.join(', ')})` : ''}: onboarding needs a bypass.`)
      if ((verdict.geo || []).length) out.notes.push(`Country block: ${trim(verdict.geo[0]).replace(/\.?$/, '.')} Onboarding needs a tunnel for that country.`)
      if ((verdict.account || []).length) out.notes.push('Login: prices need signing in. Onboarding needs a login account.')
      if (noClientBrands(input, result)) out.notes.push(out.clientNote = `Client: no ${input.client} products found on this site. Confirm with the CSM that ${input.client} sells here.`)
      out.note = out.notes.length ? out.notes.join(' ') : null
      out.risks = riskLines({ checks, result, input })
      out.riskNote = RISK_NOTE
      break
    case 'Not feasible': {
      const f = core.find(c => c.status === 'fail')
      out.quote = f ? trim(f.evidence) : null
      // Every page with the same problem: "Blocked through the proxy (home page, category page)."
      const samePages = f ? [...new Set(core.filter(c => c.status === 'fail' && statusPhrase(c) === statusPhrase(f)).map(c => PAGE_NAME[c.page] || c.page))] : []
      out.headline = f ? `${statusPhrase(f)} (${samePages.join(', ')}).` : null
      out.steps.push({ text: 'Paste the report into the feasibility ticket', action: 'copyReport' })
      if (f && f.area === 'login' && /one-time code|2FA|OTP|two-factor/i.test(f.evidence || '')) out.steps.push({ text: 'Ask the CSM whether the client has a login that doesn’t need a one-time code. If not, move the ticket to Not Feasible' })
      else out.steps.push({ text: 'Move the ticket to Not Feasible' })
      break
    }
    case 'Needs CSM':
      out.priceDecision = !!verdict.priceOnly // prices are the only thing missing: onboarding without prices needs the CSM's approval (user, 2026-12-02)
      {
        const open = core.filter(c => ['needs_csm', 'unknown'].includes(c.status))
        // One login question for the whole site; "data hidden" on those pages is the same problem, so it is not asked again.
        const loginPages = open.filter(c => c.area === 'login' && c.status === 'needs_csm').map(c => c.page).sort((a, b) => ['category', 'search', 'detail'].indexOf(a) - ['category', 'search', 'detail'].indexOf(b))
        if (loginPages.length) out.csmQuestions.push(loginUsed
          ? `We signed in with the account provided, but it shows no prices on the ${loginPages.map(p => PAGE_NAME[p] || p).join(', ')}. Can the client provide an account that shows prices?`
          : `The site needs a login to show prices or stock (${loginPages.map(p => PAGE_NAME[p] || p).join(', ')}), and we have no account. Can the client provide a login for onboarding?`)
        for (const c of open) {
          if (c.area === 'login' && c.status === 'needs_csm') continue
          if (c.area === 'dom' && loginPages.includes(c.page)) continue
          if (c.area === 'dom' && verdict.priceOnly) continue // asked once below: onboard without prices?
          out.csmQuestions.push(csmQuestion(c, loginUsed))
        }
      }
      if (verdict.priceOnly) out.csmQuestions.push('Everything except prices is there. Can we onboard this retailer without prices?')
      if (noClientBrands(input, result)) out.csmQuestions.push(`We found no ${input.client} products on this site. Does ${input.client} sell on this retailer, and under which brands?`)
      out.steps.push({ text: 'Ask the CSM the questions below' })
      out.steps.push({ text: 'Paste the report into the feasibility ticket', action: 'copyReport' })
      out.steps.push({ text: 'Move the ticket to Awaiting CS Input' })
      break
    case 'Manual check needed':
      out.manualChecklist = [...new Set((verdict.blockedPages || []).map(k => k.split(':')[1]))].map(page => {
        const url = page === 'site' || page === 'home' ? (urls.home || input.url || null) : (urls[page] || null)
        const items = MANUAL_CHECKS
        return { page: cap(PAGE_NAME[page] || page), url, items }
      })
      out.steps.push({ text: 'Open the pages below yourself (try a VPN for the retailer’s country if the site is blocked)' })
      out.steps.push({ text: 'Paste the report into the feasibility ticket and add what you found', action: 'copyReport' })
      break
    default:
      out.steps.push({ text: 'Run the check again', action: 'runAgain' })
  }
  // Store pages or banners could not be reached (e.g. the page kept loading and no VPN was available).
  const manualOpt = Object.entries(verdict.optional || {}).filter(([, v]) => v === 'Manual check needed').map(([k]) => k === 'mla' ? 'store pages' : 'banners')
  if (manualOpt.length && verdict.core !== 'Incomplete') out.steps.push({ text: `Check the ${manualOpt.join(' and ')} by hand (turn on a VPN for the retailer’s country if the page keeps loading) and add what you found to the ticket` })
  return out
}
