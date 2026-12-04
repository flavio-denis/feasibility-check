import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { classifyProbe, classifyBanners } from './detect.js'
import { bannerSummary } from './report.js'
import { CORE_PAGES, pagesOf } from './verdict.js'

const PAGE_WORD = { category: 'category page', search: 'search page', detail: 'product page' }
import { solverFor, SOLVERS } from './solvers.js'

const HUMAN_TIMEOUT_MS = 15 * 60 * 1000
const MAX_CAPTCHA_ASKS_PER_VENDOR = 3
const MAX_VPN_ASKS = 2 // per run: the first ask, plus one more if the page still keeps loading

/** What the agent is told after a VPN answer. Pure, so check.js can test it. */
export function vpnReply(answer, asks) {
  if (asks > MAX_VPN_ASKS) return 'limit_reached: the human was already asked twice to turn on a VPN. Do not ask again; record this page as blocked and continue.'
  if (answer === 'vpn_on') return 'vpn_on: hard-refresh the page now (it reloads everything and skips the cache). BrowserOS: `run` with code `await browser.page(<pageId>).cdp(\'Page.reload\', JSON.stringify({ ignoreCache: true }))` using your tab\'s page id. Chrome: `navigate_page` with type "reload" and ignoreCache true. Wait 10 seconds, then probe and take a screenshot.'
  return answer
}

/**
 * CAPTCHA gate: ask the human only after the challenge was seen twice, at least 8 s apart
 * (many checks pass on their own). One re-check request per situation, so a challenge the
 * probe misses (seen only on the screenshot) still reaches the human on the next ask.
 */
export function captchaGate(blockedAt, rechecked) {
  if (blockedAt.length >= 2 && blockedAt.at(-1) - blockedAt[0] >= 8000) return 'ask'
  return rechecked ? 'ask' : 'recheck'
}
export const CAPTCHA_RECHECK = 'not_asked_yet: many checks pass on their own. Wait 10 seconds (browser wait tool), run the probe and detect_block again, and take a screenshot. Only if it is still blocked, call ask_human again.'

const text = t => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t) }] })
const hostOf = u => { try { return new URL(u).hostname } catch { return '' } }

// A pass needs a sentence about what was seen: a "Feasible" must never rest on an empty check.
export const EVIDENCE_MIN = 15
export function evidenceProblem(args) {
  if (args.status !== 'pass' || !['dom', 'login', 'crawl', 'store'].includes(args.area)) return null
  return String(args.evidence || '').trim().length < EVIDENCE_MIN
    ? 'Not recorded: say in the evidence what you saw on the page (one short sentence, e.g. "36 tiles with name, price and picture").'
    : null
}

/**
 * Crawler-like visit through the residential proxy. The app, not the agent, decides what a block means:
 * - the proxy never reached the site → not tested (unknown): a proxy problem is not the retailer's;
 * - a check page (CAPTCHA, "just a moment", press-and-hold) from a vendor the BOT team can solve → bypass needed;
 * - any other block, or a check with no sure solver → fail, which makes the retailer Not feasible.
 */
export function crawlCheck(args, { reached, error }) {
  if (args.status === 'pass') return args
  if (!reached) return { ...args, status: 'unknown', evidence: `The proxy did not reach the site${error ? ` (${error})` : ''}, so this page was not tested through a proxy.` }
  if (args.status === 'unknown') return args
  const vendor = String(args.vendor || '').toLowerCase()
  const key = Object.keys(SOLVERS).find(k => vendor.includes(k))
  if (args.challenge && key && SOLVERS[key].solver === 'yes') return { ...args, status: 'bypass_needed', evidence: `${String(args.evidence || '').trim()} The BOT team has a solver for ${key}.`.trim() }
  return { ...args, status: 'fail' }
}

/**
 * In-process MCP server "feas", bound to one run.
 * run: { id, emit(type, data), recordCheck(check), waitForHuman(question, timeoutMs) -> Promise<answer> }
 */
export function makeFeasServer(run) {
  const captchaAsks = {}
  let vpnAsks = 0
  let blockedAt = [] // times detect_block said blocked, since the last CAPTCHA answer
  let captchaRechecked = false

  const recordCheck = tool(
    'record_check',
    'Record the result of one feasibility check as soon as you know it. Call again with the same area+page to overwrite.',
    {
      area: z.enum(['open', 'bot', 'login', 'dom', 'banner', 'mla', 'store', 'crawl']),
      page: z.enum(['site', 'home', 'category', 'search', 'detail', 'store']),
      status: z.enum(['pass', 'fail', 'needs_csm', 'unknown', 'bypass_needed', 'account_needed', 'blocked'])
        .describe('bypass_needed = bot protection passed, or (open) the site only opened with a VPN. account_needed = login: prices need signing in and an account was used. blocked = no browser could reach this page\'s content.'),
      evidence: z.string().describe('Short plain evidence: what you saw, URL, vendor, cookie/localStorage key, count'),
      url: z.string().optional(),
      priceOnly: z.boolean().optional().describe('login/dom only: true when the ONLY problem on this page is that prices are missing (everything else is there). Some retailers are onboarded without prices.'),
      screenshot: z.string().optional().describe('Optional. The app attaches the latest screenshot by itself.'),
      noAddress: z.boolean().optional().describe('dom:search only: true when the search results have no page address of their own (drop-down only, or the address does not change with the search word).'),
      challenge: z.boolean().optional().describe('crawl only: true when a check page shows (CAPTCHA, "just a moment", press-and-hold); false for a plain block (access denied, 403, empty page).'),
      vendor: z.string().optional().describe('crawl only: the bot-protection vendor detect_block named, if any.'),
      banners: z.looseObject({ groups: z.array(z.looseObject({})).max(8) }).optional()
        .describe('banner:home only: the output of window.__feasBanners(...), unchanged. Include it every time you record banner:home (a new record replaces the old one).')
    },
    async args => {
      let note = ''
      const problem = evidenceProblem(args)
      if (problem) return text(problem)
      if (['login', 'dom', 'crawl'].includes(args.area) && CORE_PAGES.includes(args.page) && !pagesOf(run.input).includes(args.page)) {
        return text(`Not recorded: the ${PAGE_WORD[args.page]} was not chosen for this check. Open it only when banners, store pages or another chosen page need it, and record nothing else for it.`)
      }
      if (args.area === 'crawl') {
        if (!run.proxyHelper) return text('Not recorded: no proxy is set up for this check, so skip the crawler-like visit.')
        const site = hostOf(args.url) || hostOf(run.input.url)
        const before = args.status
        args = crawlCheck(args, { reached: run.proxyHelper.hostOk(site) || run.proxyHelper.hostOk(hostOf(run.input.url)), error: run.proxyHelper.lastError(site) })
        if (args.status !== before) note = args.status === 'unknown' ? ' The proxy did not reach the site, so the app records this page as not tested.'
          : args.status === 'bypass_needed' ? ' The BOT team has a solver for this check, so the app records it as bypass needed.'
          : ' The app records this as blocked through the proxy.'
      }
      if (args.banners !== undefined) {
        const { banners, ...rest } = args
        args = rest
        if (rest.area === 'banner') {
          // The app decides how each banner can be collected; a bad measurement never loses the check itself.
          try {
            args.banners = classifyBanners(banners)
            const b = args.banners
            note = ` ${bannerSummary(b) || 'No banners were measured.'}${b.warnings.length ? ` Check: ${b.warnings.join(' ')}` : ''}`
          } catch (e) { note = ` The banner measurements could not be read (${e.message}); recorded without them.` }
        }
      }
      run.recordCheck(args)
      return text(`recorded ${args.area}:${args.page} = ${args.status}.${note}`)
    }
  )

  const progress = tool(
    'progress',
    'Tell the non-technical person watching what you are doing now. Call it when you start each stage and at key moments. One short plain sentence, no tool names or jargon.',
    {
      stage: z.enum(['site', 'category', 'search', 'detail', 'banner', 'mla', 'crawl', 'finish']),
      note: z.string().max(200)
    },
    async args => {
      run.setProgress(args)
      return text('ok')
    }
  )

  const detectBlock = tool(
    'detect_block',
    'Classify the current page as blocked or not. Pass the JSON object returned by the probe script (run it with evaluate_script / evaluate_in_page first).',
    {
      probe: z.looseObject({
        url: z.string().optional(),
        title: z.string().optional(),
        textLength: z.number().optional(),
        textSample: z.string().optional(),
        vendorHits: z.array(z.string()).optional(),
        cookieNames: z.array(z.string()).optional()
      })
    },
    async ({ probe }) => {
      const c = classifyProbe(probe)
      if (c.blocked) blockedAt.push(Date.now()); else blockedAt = []
      const s = solverFor(c.vendors)
      return text({ ...c, solver: s.solver, solverNote: s.note, solverVendor: s.vendor || null })
    }
  )

  const askHuman = tool(
    'ask_human',
    [
      'Pause and ask the human.',
      'kind=captcha: they solve it in the named browser window. Answer: solved | cant_solve | not_captcha | timeout | limit_reached.',
      'kind=vpn: the site is blocked for this country, or a page keeps loading and may only work from that country; they turn on a VPN for `country`. Put the reason in `message`. Answer: vpn_on (then hard-refresh the page as the answer says) | no_vpn | timeout | limit_reached.',
      'kind=login: prices need signing in. Answer: signed_in (they signed in themselves in the named window) | signed_in_otp (they signed in, but it needed a one-time code: record login fail) | credentials_ready (type {{LOGIN_USERNAME}} and {{LOGIN_PASSWORD}} exactly as written into the login form; the app fills in the real values) | no_account | timeout.',
      'kind=question: answer is one of options or free text.',
      'Never ask for passwords in a question; use kind=login.'
    ].join(' '),
    {
      kind: z.enum(['captcha', 'vpn', 'login', 'question']),
      country: z.string().optional().describe('kind=vpn: the country the VPN must be set to, e.g. Lithuania'),
      message: z.string(),
      url: z.string().optional(),
      vendor: z.string().optional(),
      browser: z.enum(['chrome', 'neo']).optional().describe('Which window the human must use: chrome = the clean Chrome window, neo = BrowserOS'),
      options: z.array(z.string()).optional()
    },
    async args => {
      if (args.kind === 'captcha') {
        if (captchaGate(blockedAt, captchaRechecked) === 'recheck') { captchaRechecked = true; return text(CAPTCHA_RECHECK) }
        const v = `${args.browser || 'chrome'}:${args.vendor || 'unknown'}`
        captchaAsks[v] = (captchaAsks[v] || 0) + 1
        if (captchaAsks[v] > MAX_CAPTCHA_ASKS_PER_VENDOR) {
          return text(args.browser === 'neo'
            ? 'limit_reached: the human already solved this challenge 3 times in BrowserOS. Do not ask again; record this page as blocked.'
            : 'limit_reached: the human already solved this vendor 3 times in Chrome. Do not ask again; switch to the BrowserOS neo fallback.')
        }
      }
      if (args.kind === 'vpn' && ++vpnAsks > MAX_VPN_ASKS) return text(vpnReply(null, vpnAsks))
      const answer = await run.waitForHuman(args, HUMAN_TIMEOUT_MS)
      if (args.kind === 'captcha') { blockedAt = []; captchaRechecked = false }
      if (args.kind === 'vpn') return text(vpnReply(answer, vpnAsks))
      if (answer === 'credentials_ready') return text('credentials_ready: type {{LOGIN_USERNAME}} into the username/email field and {{LOGIN_PASSWORD}} into the password field, exactly as written, then submit. Never write these placeholders anywhere else.')
      return text(answer)
    }
  )

  const proxyNewAddress = tool(
    'proxy_new_address',
    'Crawler-like visit only: switch the proxy to a new exit address in the same country for the next page loads. Use it once after a blocked page, then reload.',
    {},
    async () => {
      if (!run.proxyHelper) return text('No proxy is set up for this check.')
      run.proxyHelper.rotate()
      return text('ok: new exit address. Reload the page now.')
    }
  )

  return createSdkMcpServer({
    name: 'feas',
    version: '1.0.0',
    tools: [progress, recordCheck, detectBlock, askHuman, proxyNewAddress],
    alwaysLoad: true,
    timeout: 60 * 60 * 1000 // ask_human may wait up to 15 min; leave headroom
  })
}
