// Self-check: `node check.js`. No network, no Claude usage.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { computeVerdict, requiredCoreKeys, pageResults, OPTIONAL } from './verdict.js'
import { detectBotBlock, classifyProbe, bannerProbeScript, bannerMethod, classifyBanners } from './detect.js'
import { jiraSection, verdictReason, nextSteps, statusPhrase, loginUsedOf, clientLine, bannerSummary, pageTable, riskLines } from './report.js'
import { solverFor } from './solvers.js'
import { vpnReply, captchaGate, crawlCheck, evidenceProblem } from './tools.js'
import { startProxyHelper, countryOf, proxyUser, testProxy } from './proxy.js'
import http from 'node:http'
import net from 'node:net'
import { _handleForTest as handle, fillLogin, firstPrompt, sumTokens, CHROME_LOAD, PROXY_LOAD } from './agent.js'

const allPass = Object.fromEntries(requiredCoreKeys().map(k => [k, { area: k.split(':')[0], page: k.split(':')[1], status: 'pass', evidence: 'ok' }]))

// Verdict rules
assert.equal(computeVerdict(allPass, { completed: true }).core, 'Feasible')
assert.equal(computeVerdict({ ...allPass, 'dom:search': { ...allPass['dom:search'], status: 'needs_csm' } }, { completed: true }).core, 'Needs CSM')
assert.equal(computeVerdict({ ...allPass, 'dom:detail': { ...allPass['dom:detail'], status: 'fail' } }, { completed: true }).core, 'Not feasible')
const { ['login:search']: _, ...missingOne } = allPass
assert.equal(computeVerdict(missingOne, { completed: true }).core, 'Incomplete', 'missing checks = run again, not a CSM question')
assert.equal(computeVerdict(allPass, { completed: false }).core, 'Incomplete')
// Optional checks never change the core verdict
const withMla = { ...allPass, 'mla:store': { area: 'mla', page: 'store', status: 'fail', evidence: 'same data' } }
const v = computeVerdict(withMla, { completed: true, options: { mla: true, banner: true } })
assert.equal(v.core, 'Feasible')
assert.equal(v.optional.mla, 'Not feasible')
assert.equal(v.optional.banner, 'Not checked')

// Chosen pages (2026-12-02): only ticked pages are required and judged; old checks without input.pages judge all three.
{
  const only = { pages: ['category', 'detail'], rules: 2, proxy: true }
  assert.deepEqual(requiredCoreKeys(only), ['open:site', 'bot:site', 'login:category', 'dom:category', 'login:detail', 'dom:detail', 'store:home', 'crawl:home', 'crawl:category', 'crawl:detail'])
  assert.deepEqual(requiredCoreKeys({}), requiredCoreKeys({ pages: ['category', 'search', 'detail'] }), 'no list = all three pages')
  const { ['login:search']: _a, ['dom:search']: _b, ...noSearch } = allPass
  assert.equal(computeVerdict(noSearch, { completed: true, options: { pages: ['category', 'detail'] } }).core, 'Feasible', 'an unchosen page is not missing')
  const badSearch = { ...allPass, 'dom:search': { area: 'dom', page: 'search', status: 'fail', evidence: 'x' } }
  assert.equal(computeVerdict(badSearch, { completed: true, options: { pages: ['category', 'detail'] } }).core, 'Feasible', 'an unchosen page is not judged')
  assert.equal(computeVerdict(badSearch, { completed: true }).core, 'Not feasible', 'old checks still judge every page')
  const vp = computeVerdict(noSearch, { completed: true, options: { pages: ['category', 'detail'], mla: true } })
  assert.deepEqual(pageResults(noSearch, vp).map(r => r.page), ['home', 'category', 'detail', 'mla'], 'results table lists only chosen pages')
  const siteOnly = { 'open:site': allPass['open:site'], 'bot:site': allPass['bot:site'] }
  assert.equal(computeVerdict({ ...siteOnly, 'mla:store': { area: 'mla', page: 'store', status: 'pass', evidence: 'x' } }, { completed: true, options: { pages: [], mla: true } }).optional.mla, 'Feasible', 'store pages alone')
  assert.match(firstPrompt({ name: 'X', url: 'https://x.test/', pages: ['search'] }), /^Pages to check: search page$/m)
  assert.match(firstPrompt({ name: 'X', url: 'https://x.test/', pages: [], banner: true }), /^Pages to check: none$/m)
  assert.match(firstPrompt({ name: 'X', url: 'https://x.test/' }), /^Pages to check: category page, search page, product page$/m)
}

// Core rule: a CAPTCHA never makes a retailer Not feasible
const bypassed = { ...allPass, 'bot:site': { area: 'bot', page: 'site', status: 'bypass_needed', evidence: 'Cloudflare, solved manually' } }
const vb = computeVerdict(bypassed, { completed: true })
assert.equal(vb.core, 'Feasible', 'bypass_needed does not lower the verdict')
assert.equal(vb.bypass[0].page, 'site')
const { ['login:detail']: _l, ['dom:detail']: _d, ...blockedDetail } = allPass
blockedDetail['dom:detail'] = { area: 'dom', page: 'detail', status: 'blocked', evidence: 'DataDome on the product page' }
const vbl = computeVerdict(blockedDetail, { completed: true })
assert.equal(vbl.core, 'Manual check needed', 'content unreachable in every browser = manual check')
assert.deepEqual(vbl.missing, [], 'checks skipped on a blocked page are not listed as missing')
const homeBlocked = { 'open:site': { area: 'open', page: 'site', status: 'blocked', evidence: 'geo block' } }
assert.equal(computeVerdict(homeBlocked, { completed: true }).core, 'Manual check needed')
assert.equal(computeVerdict(homeBlocked, { completed: true, options: { banner: true } }).optional.banner, 'Manual check needed', 'banner not run because site blocked')
const notShop = { ...blockedDetail, 'open:site': { area: 'open', page: 'site', status: 'fail', evidence: 'corporate site' } }
assert.equal(computeVerdict(notShop, { completed: true }).core, 'Not feasible', 'a real content failure still wins')

// Bot detection
const cfChallenge = '<html><head><title>Just a moment...</title></head><body><div id="cf-challenge-running"></div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script></body></html>'
const cf = detectBotBlock(cfChallenge)
assert.ok(cf.blocked && cf.vendors.includes('cloudflare'), 'Cloudflare challenge is flagged')
const healthy = `<html><head><title>Organic Bananas 1kg | Shop</title><script src="https://www.google.com/recaptcha/api.js"></script></head><body><h1>Organic Bananas 1kg</h1><p>${'Fresh fruit, delivered daily. '.repeat(60)}</p><span class="price">€1.99</span></body></html>`
assert.equal(detectBotBlock(healthy).blocked, false, 'healthy page with a script tag is not blocked')
assert.ok(classifyProbe({ title: 'Shop', textLength: 5000, cookieNames: ['_abck', 'bm_sz'] }).vendors.includes('akamai'), 'Akamai cookies reveal the vendor')
assert.equal(classifyProbe({ title: 'Not available', textLength: 3000, textSample: 'This store is not available in your country' }).geo, true)
assert.equal(solverFor(['cloudflare', 'datadome']).solver, 'no', 'weakest vendor decides')

// Report escapes site text
const run = {
  input: { name: 'Evil<script>', url: 'https://x.test/' },
  checks: { 'open:site': { area: 'open', page: 'site', status: 'pass', evidence: '<img src=x onerror=alert(1)>' } },
  result: { testUrls: { detail: 'https://x.test/p?a=<b>' } },
  verdict: computeVerdict({}, { completed: true }),
  startedAt: 0, endedAt: 120000
}
const j = jiraSection(run)
assert.ok(!j.html.includes('<script>') && !j.html.includes('<img'), 'HTML is escaped')
assert.ok(j.html.includes('Incomplete') && j.md.includes('Not checked'), 'missing checks are listed')

// Usage-limit handling: rejected rate event + blocking_limit result => paused (rate_limited)
const fake = { abort: new AbortController(), emit: () => {}, checks: {} }
handle(fake, { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1790000000, rateLimitType: 'five_hour' } })
handle(fake, { type: 'result', subtype: 'error_during_execution', terminal_reason: 'blocking_limit', total_cost_usd: 0, num_turns: 3 })
assert.equal(fake.endReason, 'rate_limited')
assert.equal(fake.rateLimit.type, 'five_hour')
// API key instead of subscription => abort
const keyed = { abort: new AbortController(), emit: () => {}, checks: {} }
handle(keyed, { type: 'system', subtype: 'init', apiKeySource: 'ANTHROPIC_API_KEY', mcp_servers: [] })
assert.equal(keyed.endReason, 'not_subscription')
assert.ok(keyed.abort.signal.aborted)

// Verdict reasons
assert.equal(verdictReason(allPass, computeVerdict(allPass, { completed: true })), 'All core checks passed.')
assert.match(verdictReason(bypassed, vb), /bot protection/)
assert.match(verdictReason(blockedDetail, vbl), /could open the product page/)
assert.match(verdictReason(notShop, computeVerdict(notShop, { completed: true })), /^Site doesn't open as a shop \(home page\): corporate site\./)
assert.match(verdictReason(missingOne, computeVerdict(missingOne, { completed: true }), { endReason: 'completed' }), /1 check was not recorded. Run it again/)
assert.match(verdictReason({}, computeVerdict({}, { completed: false }), { endReason: 'no_browser' }), /No browser could start/)

// Next steps per verdict
const nsF = nextSteps(vb, bypassed, { vendors: ['cloudflare'], testUrls: {} })
assert.equal(nsF.steps[0].action, 'copyReport'); assert.match(nsF.note, /needs a bypass/)
const nsN = nextSteps(computeVerdict(notShop, { completed: true }), notShop, {})
assert.equal(nsN.quote, 'corporate site'); assert.match(nsN.steps[1].text, /Not Feasible/)
const csmChecks = { ...allPass, 'dom:detail': { area: 'dom', page: 'detail', status: 'needs_csm', evidence: 'price only in the cart.' } }
const nsC = nextSteps(computeVerdict(csmChecks, { completed: true }), csmChecks, {})
assert.equal(nsC.csmQuestions.length, 1); assert.match(nsC.csmQuestions[0], /without prices/); assert.match(nsC.steps[2].text, /Awaiting CS Input/)
const nsM = nextSteps(vbl, blockedDetail, { testUrls: { detail: 'https://x.test/p/1' } })
assert.deepEqual(nsM.manualChecklist.map(m => [m.page, m.url]), [['Product page', 'https://x.test/p/1']])
const nsH = nextSteps(computeVerdict(homeBlocked, { completed: true }), homeBlocked, {}, { url: 'https://x.test/' })
assert.equal(nsH.manualChecklist[0].url, 'https://x.test/')
const both = { 'open:site': { area: 'open', page: 'site', status: 'blocked', evidence: 'x' }, 'bot:site': { area: 'bot', page: 'site', status: 'blocked', evidence: 'x' } }
assert.equal(nextSteps(computeVerdict(both, { completed: true }), both, {}, { url: 'https://x.test/' }).manualChecklist.length, 1, 'one entry per page')
assert.equal(nextSteps(computeVerdict({}, { completed: false }), {}, {}).steps[0].action, 'runAgain')
assert.equal(statusPhrase({ area: 'login', status: 'needs_csm' }), 'Login needed, no account')
assert.equal(statusPhrase({ area: 'bot', status: 'bypass_needed' }), 'Bot protection, bypass needed')

// BrowserOS screenshots in tool results are saved, and become the latest screenshot
{
  const { mkdtempSync, existsSync: ex } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(tmpdir() + '/feas-check-')
  const r = { abort: new AbortController(), emit: () => {}, checks: {}, toolUses: new Map(), screenshotsDir: dir, shotCount: 0, lastShot: null }
  handle(r, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__browseros-neo__screenshot', input: { page: 3 } }] } })
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
  handle(r, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] }] } })
  assert.equal(r.lastShot, 'shot-001.png'); assert.ok(ex(dir + '/shot-001.png'))
}
// No browser at all = abort; BrowserOS down but Chrome up = warning only
{
  const r1 = { abort: new AbortController(), emit: () => {}, checks: {} }
  handle(r1, { type: 'system', subtype: 'init', apiKeySource: 'none', mcp_servers: [{ name: 'browseros-neo', status: 'failed' }, { name: 'chrome-devtools', status: 'failed' }] })
  assert.equal(r1.endReason, 'no_browser')
  const warns = []
  const r2 = { abort: new AbortController(), emit: (t, d) => t === 'warning' && warns.push(d), checks: {} }
  handle(r2, { type: 'system', subtype: 'init', apiKeySource: 'none', mcp_servers: [{ name: 'browseros-neo', status: 'failed' }, { name: 'chrome-devtools', status: 'connected' }] })
  assert.equal(r2.endReason, undefined); assert.equal(warns.length, 1)
}

// Country block opened with a VPN, and a login account: still Feasible, with notes
{
  const c = { ...allPass, 'open:site': { area: 'open', page: 'site', status: 'bypass_needed', evidence: 'Blocked outside Lithuania; opened with a VPN set to Lithuania.' } }
  for (const p of ['category', 'search', 'detail']) c[`login:${p}`] = { area: 'login', page: p, status: 'account_needed', evidence: 'Prices show after signing in.' }
  const v = computeVerdict(c, { completed: true })
  assert.equal(v.core, 'Feasible')
  assert.equal(v.geo.length, 1); assert.deepEqual(v.account, ['category', 'search', 'detail'])
  const n = nextSteps(v, c, {})
  assert.ok(n.notes.some(t => /Country block/.test(t)) && n.notes.some(t => /^Login/.test(t)))
  assert.match(verdictReason(c, v), /country block and a login/)
  assert.ok(/Country block/.test(jiraSection({ input: { name: 'X', url: 'u' }, checks: c, result: {}, verdict: v, startedAt: 0, endedAt: 1 }).md))
}
// No login available = Needs CSM with a question about getting one
{
  const c = { ...allPass, 'login:detail': { area: 'login', page: 'detail', status: 'needs_csm', evidence: 'Prices need a login and no account was available.' } }
  const v = computeVerdict(c, { completed: true })
  assert.equal(v.core, 'Needs CSM')
  assert.match(nextSteps(v, c, {}).csmQuestions[0], /client provide a login/)
  const c2 = { ...c, 'login:search': { ...c['login:detail'], page: 'search' }, 'dom:search': { area: 'dom', page: 'search', status: 'needs_csm', evidence: 'no prices' } }
  const q2 = nextSteps(computeVerdict(c2, { completed: true }), c2, {}).csmQuestions
  assert.equal(q2.length, 2, 'one login question for the site, no repeated data-hidden questions, then the price question'); assert.match(q2[0], /search page, product page/); assert.match(q2[1], /without prices/)
}
// Store pages failing only affects the store-pages line; the old core store check is no longer judged
{
  const c = { ...allPass, 'mla:store': { area: 'mla', page: 'store', status: 'fail', evidence: 'Only delivery addresses, no pickup stores.' }, 'store:site': { area: 'store', page: 'site', status: 'needs_csm', evidence: 'old' } }
  const v = computeVerdict(c, { completed: true, options: { mla: true } })
  assert.equal(v.core, 'Feasible'); assert.equal(v.optional.mla, 'Not feasible')
}
// Login placeholders are filled only for browser tools, and literally (no "$&" surprises)
{
  const creds = { username: 'ana@x.lt', password: 'p$&w"d' }
  const out = fillLogin({ tool_name: 'mcp__browseros-neo__act', tool_input: { fields: [{ ref: 'e1', value: '{{LOGIN_USERNAME}}' }, { ref: 'e2', value: '{{LOGIN_PASSWORD}}' }] } }, creds)
  assert.equal(out.hookSpecificOutput.permissionDecision, 'allow')
  assert.deepEqual(out.hookSpecificOutput.updatedInput.fields.map(f => f.value), ['ana@x.lt', 'p$&w"d'])
  assert.equal(fillLogin({ tool_name: 'mcp__feas__record_check', tool_input: { evidence: 'pw {{LOGIN_PASSWORD}}' } }, creds).hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(fillLogin({ tool_name: 'mcp__chrome-devtools__fill', tool_input: { value: '{{LOGIN_PASSWORD}}' } }, null).hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(fillLogin({ tool_name: 'mcp__chrome-devtools__fill', tool_input: { value: 'milk' } }, creds), null)
  // Scripts, navigation and reads may never receive the real values (they could echo or send them away)
  for (const t of ['mcp__chrome-devtools__evaluate_script', 'mcp__browseros-neo__evaluate_in_page', 'mcp__browseros-neo__run', 'mcp__chrome-devtools__navigate_page', 'mcp__browseros-neo__navigate'])
    assert.equal(fillLogin({ tool_name: t, tool_input: { function: "() => '{{LOGIN_PASSWORD}}'", url: 'https://evil.test/?p={{LOGIN_PASSWORD}}' } }, creds).hookSpecificOutput.permissionDecision, 'deny', t)
}

// Signed in, but the account shows no prices: say so, don't claim "no account"
{
  const c = { ...allPass }
  for (const p of ['category', 'search', 'detail']) {
    c[`login:${p}`] = { area: 'login', page: p, status: 'needs_csm', evidence: 'Signed in with the account provided, but no prices show.' }
    c[`dom:${p}`] = { area: 'dom', page: p, status: 'needs_csm', evidence: 'No price for this account.' }
  }
  const v = computeVerdict(c, { completed: true })
  const n = nextSteps(v, c, {}, {}, { loginUsed: true })
  assert.equal(n.csmQuestions.length, 2); assert.match(n.csmQuestions[0], /account that shows prices/); assert.match(n.csmQuestions[1], /without prices/)
  assert.equal(verdictReason(c, v, { loginUsed: true }), 'The CSM needs to confirm: the account we signed in with shows no prices.')
  assert.equal(statusPhrase(c['login:detail'], { loginUsed: true }), 'Signed in, but no prices for this account')
  assert.ok(loginUsedOf({ checks: c }), 'older runs: detected from the evidence')
  assert.match(nextSteps(v, c, {}).csmQuestions[0], /no account/, 'without a login it still asks for one')
}

// Prices are the only thing missing: Needs CSM until the CSM approves onboarding without prices
{
  const c = { ...allPass }
  for (const p of ['category', 'search', 'detail']) {
    c[`login:${p}`] = { area: 'login', page: p, status: 'needs_csm', evidence: 'Signed in, but no prices show.' }       // heuristic (older runs)
    c[`dom:${p}`] = { area: 'dom', page: p, status: 'needs_csm', evidence: 'Name, stock, image present.', priceOnly: true } // explicit flag
  }
  const base = computeVerdict(c, { completed: true })
  assert.equal(base.core, 'Needs CSM'); assert.equal(base.priceOnly, true)
  assert.equal(nextSteps(base, c, {}).priceDecision, true)
  assert.ok(nextSteps(base, c, {}).csmQuestions.some(q => /onboard this retailer without prices/.test(q)))
  const v = computeVerdict(c, { completed: true, decision: 'no_price' })
  assert.equal(v.core, 'Feasible'); assert.equal(v.withoutPrices, true)
  assert.match(verdictReason(c, v), /without prices/)
  const j = jiraSection({ input: { name: 'X', url: 'u' }, checks: c, result: {}, verdict: v, startedAt: 0, endedAt: 1, decisionAt: Date.UTC(2026, 10, 8) })
  assert.match(j.md, /Feasible \(without prices\)/); assert.match(j.md, /approved by the CSM on 2026-11-08/)
  assert.equal(computeVerdict(c, { completed: true, decision: 'ask_csm' }).core, 'Needs CSM')
  // Any other problem: no price-only choice, and a no_price decision changes nothing
  const c2 = { ...c, 'dom:search': { area: 'dom', page: 'search', status: 'needs_csm', evidence: 'Results never load.' } }
  const v2 = computeVerdict(c2, { completed: true, decision: 'no_price' })
  assert.equal(v2.priceOnly, false); assert.equal(v2.core, 'Needs CSM'); assert.equal(v2.withoutPrices, false)
  // A real failure (no products) is never price-only
  const c3 = { ...c, 'dom:category': { area: 'dom', page: 'category', status: 'fail', evidence: 'No products, no prices.' } }
  assert.equal(computeVerdict(c3, { completed: true, decision: 'no_price' }).core, 'Not feasible')
}

// Login that needs a one-time code every time: not feasible, but ask the CSM for a login without it first
{
  const c = { ...allPass, 'login:detail': { area: 'login', page: 'detail', status: 'fail', evidence: 'Signing in needs a one-time code (2FA/OTP) every time; the crawler cannot do this.' } }
  const v = computeVerdict(c, { completed: true })
  assert.equal(v.core, 'Not feasible')
  assert.equal(statusPhrase(c['login:detail']), 'Login needs a one-time code')
  assert.match(nextSteps(v, c, {}).steps[1].text, /login that doesn’t need a one-time code/)
  assert.equal(statusPhrase({ area: 'banner', status: 'fail', evidence: 'Banners are not supported for Amazon retailers (team policy).' }), 'Not supported for Amazon')
}

// Review fixes: a bot "fail" never counts; price-only needs a needs-CSM status; stock gaps are not price-only
{
  const botFail = { ...allPass, 'bot:site': { area: 'bot', page: 'site', status: 'fail', evidence: 'CAPTCHA' } }
  const v = computeVerdict(botFail, { completed: true })
  assert.equal(v.core, 'Feasible'); assert.equal(v.bypass.length, 1)
  const failPrice = { ...allPass, 'dom:detail': { area: 'dom', page: 'detail', status: 'fail', evidence: 'no products', priceOnly: true } }
  assert.equal(computeVerdict(failPrice, { completed: true, decision: 'no_price' }).core, 'Not feasible')
  const stock = { ...allPass, 'login:detail': { area: 'login', page: 'detail', status: 'needs_csm', evidence: 'Prices and stock need a login.' } }
  assert.equal(computeVerdict(stock, { completed: true }).priceOnly, false)
}

// Client brands: optional input, never changes the verdict, flagged when no brand was found
{
  assert.match(firstPrompt({ name: 'Bite-LT', url: 'https://bite.lt/', client: 'Acme Foods' }), /^Client: Acme Foods$/m)
  assert.match(firstPrompt({ name: 'Bite-LT', url: 'https://bite.lt/' }), /^Client: none$/m, 'no client = any product')
  assert.equal(clientLine({ name: 'X' }, { clientBrands: ['Crunchy'] }), null, 'no client, no line')
  assert.equal(clientLine({ client: 'Acme Foods' }, null), 'Acme Foods', 'run not finished: name only')
  assert.equal(clientLine({ client: 'Acme Foods' }, { clientBrands: ['Crunchy', 'Choco'] }), 'Acme Foods. Brands used: Crunchy, Choco.')
  assert.match(clientLine({ client: 'Acme Foods' }, { clientBrands: [] }), /No Acme Foods products were found/)
  const feasible = computeVerdict(allPass, { completed: true })
  const withBrands = { testUrls: {}, clientBrands: ['Crunchy'] }, noBrands = { testUrls: {}, clientBrands: [] }
  assert.equal(nextSteps(feasible, allPass, withBrands, { client: 'Acme Foods' }).notes.length, 0, 'brands found: nothing to flag')
  assert.match(nextSteps(feasible, allPass, noBrands, { client: 'Acme Foods' }).notes.join(' '), /no Acme Foods products/)
  assert.equal(nextSteps(feasible, allPass, noBrands, {}).notes.length, 0, 'no client: nothing to flag')
  const csmChecks2 = { ...allPass, 'dom:search': { ...allPass['dom:search'], status: 'needs_csm', evidence: 'x' } }
  assert.ok(nextSteps(computeVerdict(csmChecks2, { completed: true }), csmChecks2, noBrands, { client: 'Acme Foods' }).csmQuestions.some(q => /Does Acme Foods sell/.test(q)))
  const jr = jiraSection({ input: { name: 'R', url: 'https://r.test/', client: '<b>Evil</b>' }, checks: allPass, result: { clientBrands: ['<i>x</i>'] }, verdict: feasible, startedAt: 0, endedAt: 1 })
  assert.ok(jr.html.includes('<strong>Client:</strong> &lt;b&gt;Evil&lt;/b&gt;') && !jr.html.includes('<i>x</i>'), 'client text escaped')
  assert.match(jr.md, /\*\*Client:\*\* <b>Evil<\/b>\. Brands used: <i>x<\/i>\./)
  assert.ok(!jiraSection({ input: { name: 'R', url: 'https://r.test/' }, checks: allPass, result: {}, verdict: feasible, startedAt: 0, endedAt: 1 }).md.includes('Client'), 'old runs: no client line')
}

// VPN: after "VPN on" the agent is told to hard-refresh; at most 2 asks per run
assert.match(vpnReply('vpn_on', 1), /^vpn_on: hard-refresh/)
assert.match(vpnReply('vpn_on', 2), /ignoreCache: true/, 'BrowserOS hard refresh skips the cache')
assert.match(vpnReply('vpn_on', 1), /type "reload" and ignoreCache true/, 'Chrome hard refresh skips the cache')
assert.equal(vpnReply('no_vpn', 1), 'no_vpn')
assert.equal(vpnReply('timeout', 2), 'timeout')
assert.match(vpnReply(null, 3), /^limit_reached/, 'third ask is refused without bothering the person')

// Store pages not reachable (no VPN): core verdict unchanged, a manual step is added
{
  const ch = { ...allPass, 'mla:store': { area: 'mla', page: 'store', status: 'blocked', evidence: 'kept loading, no VPN' } }
  const vv = computeVerdict(ch, { completed: true, options: { mla: true } })
  assert.equal(vv.core, 'Feasible')
  assert.equal(vv.optional.mla, 'Manual check needed')
  assert.ok(nextSteps(vv, ch, {}).steps.some(s => /Check the store pages by hand/.test(s.text)))
  assert.ok(!nextSteps(computeVerdict(allPass, { completed: true, options: { mla: true } }), allPass, {}).steps.some(s => /by hand/.test(s.text)), 'no step when nothing is blocked')
}

// token totals sum every model's usage
{
  const t = sumTokens({ a: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 20 }, b: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } })
  assert.deepEqual(t, { input: 11, output: 6, cacheRead: 100, cacheWrite: 20, total: 137 })
  assert.equal(sumTokens(undefined).total, 0)
}

// CAPTCHA gate: re-check first, ask after two blocked probes >= 8 s apart, never loop
{
  assert.equal(captchaGate([], false), 'recheck', 'first ask without a second probe is refused')
  assert.equal(captchaGate([], true), 'ask', 'second ask always goes through (challenge only on the screenshot)')
  assert.equal(captchaGate([1000, 3000], false), 'recheck', 'two probes too close together')
  assert.equal(captchaGate([1000, 12000], false), 'ask', 'two blocked probes 11 s apart')
  for (const t of ['new_page', 'navigate_page', 'take_snapshot', 'take_screenshot', 'evaluate_script', 'click', 'fill'])
    assert.ok(CHROME_LOAD.includes('mcp__chrome-devtools__' + t + ','), 'ToolSearch loads ' + t)
}

// Home page banners: how many there are and how each can be collected (read from the page, or saved as a picture)
{
  assert.equal(typeof new Function(`return ${bannerProbeScript()}`)(), 'function', 'the probe is one valid function')
  // One picture with an address that fills the banner, little text: a CSS rule reads it
  assert.equal(bannerMethod({ s: 'src', c: 99, c2: 0, t: 0 }), 'page')
  assert.equal(bannerMethod({ s: 'srcset', c: 90, c2: 3, t: 12 }), 'page', 'a short button label is not page text')
  assert.equal(bannerMethod({ s: 'data-src', c: 95 }), 'page', 'a lazy address in an attribute can be read')
  assert.equal(bannerMethod({ s: 'style', c: 100, t: 5 }), 'page', 'an inline background can be read')
  assert.equal(bannerMethod({ s: 'src', c: 99, c2: 7 }), 'page', 'a small second picture (an icon) does not matter')
  // Saved as a picture, with the plain reason
  assert.equal(bannerMethod({ s: 'src', c: 72, c2: 8 }), 'several pictures')
  assert.equal(bannerMethod({ s: 'src', c: 99, t: 68 }), 'text drawn by the page')
  assert.equal(bannerMethod({ s: 'sheet', c: 100 }), 'background image')
  assert.equal(bannerMethod({ s: 'none', c: 90 }), 'no picture address in the page')
  assert.equal(bannerMethod({ s: 'frame', c: 100 }), 'inside an advert frame')
  assert.equal(bannerMethod({}), 'no picture address in the page')

  const css = { s: 'src', c: 99, c2: 0, t: 0, l: 'h', a: 1, f: '' }
  const g = (position, kind, items, more = {}) => ({ position, kind, group: '#g', item: '.i', containers: 1, matched: items.length, clones: 0, unique: items.length, items, ...more })
  // Copies are counted once; a not-rendered slide takes its measured siblings' verdict
  let b = classifyBanners({ vw: 1512, groups: [g('top', 'carousel', [css, css, { ...css, f: 'h', s: 'sheet' }, css, css], { matched: 9, clones: 4 })] })
  assert.deepEqual([b.total, b.page, b.picture, b.notMeasured], [5, 5, 0, 0])
  // Banners the probe can't reach: counted as pictures when the agent says why, otherwise "could not be measured"
  b = classifyBanners({ groups: [g('top', 'carousel', [css], { seen: { count: 5, why: 'slides' } })] })
  assert.deepEqual([b.total, b.collectable, b.page, b.picture], [5, 5, 1, 4]); assert.deepEqual(b.groups[0].reasons, ['one slide at a time'])
  b = classifyBanners({ groups: [g('top', 'carousel', [css], { seen: { count: 5 } })] })
  assert.deepEqual([b.total, b.collectable, b.notMeasured], [5, 1, 4]); assert.ok(b.warnings.some(w => /only 1 were measured/.test(w)))
  // More than the 24 banners sent: the rest follow the group's most common method
  b = classifyBanners({ groups: [g('middle', 'static', Array(24).fill(css), { unique: 30 })] })
  assert.deepEqual([b.total, b.page], [30, 30])
  // Warnings: nothing found, product cards, generated class names, narrow window
  b = classifyBanners({ vw: 800, groups: [{ position: 'top', kind: 'static', group: '.css-1x2y3z', item: '', containers: 0, matched: 0, items: [] }, g('bottom', 'static', [{ ...css, f: 'p' }])] })
  assert.ok(b.warnings.some(w => /found nothing on the page/.test(w)) && b.warnings.some(w => /add-to-cart/.test(w)) && b.warnings.some(w => /generated class names/.test(w)) && b.warnings.some(w => /800 px wide/.test(w)))
  assert.ok(!classifyBanners({ groups: [g('top', 'static', [css], { item: '.hero__slide' })] }).warnings.some(w => /generated/.test(w)), 'BEM names are stable')
  assert.ok(classifyBanners({ groups: [g('top', 'static', [css], { item: '.Hero_slide__3xK9a' })] }).warnings.some(w => /generated/.test(w)), 'CSS-module hashes are not')
  // Never throws on odd input
  for (const junk of [undefined, null, {}, { groups: 'x' }, { groups: [null, { items: [[], null, 5] }] }]) assert.equal(classifyBanners(junk).total >= 0, true)
  // Every result adds up
  for (const x of [b, classifyBanners({ groups: [g('top', 'carousel', [css], { seen: { count: 3 } })] })]) assert.equal(x.page + x.picture + x.notMeasured, x.total)
  // A large measurement (4 groups x 12 banners) stays small, since the agent passes it through: about 4 KB (dm.de: 0.8 KB)
  assert.ok(JSON.stringify({ vw: 1512, groups: Array(4).fill(g('top', 'carousel', Array(12).fill({ ...css, k: 'slqpkr' }), { group: "[data-dmid='module-container']", item: "[data-dmid='stage-slide']", seen: { count: 12 } })) }).length < 4500)

  // Real measurements, dm.de and rossmann.de on 2026-12-02 (config repo: DM captures the static banner, Rossmann-DE the carousel)
  const dm = classifyBanners({ vw: 1512, groups: [
    g('top', 'carousel', [68, 68, 54, 66, 56].map(t => ({ ...css, t }))),
    g('middle', 'static', [{ s: 'style', c: 100, c2: 0, t: 78, l: 'h', a: 0, f: '', k: '' }], { item: '' })] })
  assert.equal(bannerSummary(dm), '6 of 6 banners can be collected: all saved as pictures (text drawn by the page). Top carousel 5, middle 1.')
  const ross = classifyBanners({ vw: 1512, groups: [g('top', 'carousel', [{ ...css, c: 72, c2: 21, t: 97 }, { ...css, c: 72, t: 74 }, { ...css, c: 72, t: 67 }])] })
  assert.equal(bannerSummary(ross), '3 of 3 banners can be collected: all saved as pictures (several pictures, text drawn by the page). Top carousel 3.')

  // The sentence the results table and the report show
  const three = classifyBanners({ groups: [g('top', 'carousel', Array(5).fill(css)), g('middle', 'static', [{ ...css, t: 40 }]), g('bottom', 'static', [{ s: 'sheet', c: 100, t: 0 }])] })
  assert.equal(bannerSummary(three), '7 of 7 banners can be collected: 5 read from the page, 2 saved as pictures (text drawn by the page, background image). Top carousel 5, middle 1, bottom 1.')
  assert.equal(bannerSummary(classifyBanners({ groups: [g('top', 'static', [css])] })), '1 of 1 banner can be collected: read from the page. Top 1.')
  assert.equal(bannerSummary(classifyBanners({ groups: [g('top', 'carousel', [css], { seen: { count: 3 } })] })), '1 of 3 banners can be collected: read from the page; 2 could not be measured. Top carousel 3.')
  assert.equal(bannerSummary(undefined), '')
  for (const t of [bannerSummary(three), bannerSummary(dm)]) assert.doesNotMatch(t, /[[\]#.]\w|data-|selector|css/i, 'no selectors or code in the summary')

  // Results table, report and verdict
  const withB = { ...allPass, 'banner:home': { area: 'banner', page: 'home', status: 'pass', evidence: 'A Christmas carousel and two promo banners.', banners: three } }
  const runB = { input: { name: 'R', url: 'https://r.test/', banner: true }, checks: withB, result: {}, verdict: computeVerdict(withB, { completed: true, options: { banner: true } }), status: 'done', startedAt: 0, endedAt: 1 }
  const row = pageTable(runB).find(r => r.page === 'banner')
  assert.equal(row.note, `${bannerSummary(three)} A Christmas carousel and two promo banners.`)
  assert.equal(statusPhrase(withB['banner:home']), '7 of 7 banners can be collected')
  assert.match(jiraSection(runB).md, /- Banners: Yes\. 7 of 7 banners can be collected: 5 read from the page/)
  assert.doesNotMatch(jiraSection(runB).md, /#g|\.i\b/, 'selectors never reach the report')
  const { banners: _drop, ...oldCheck } = withB['banner:home']
  const oldRun = { ...runB, checks: { ...allPass, 'banner:home': oldCheck } }
  assert.equal(pageTable(oldRun).find(r => r.page === 'banner').note, 'A Christmas carousel and two promo banners.', 'old runs: evidence only, as before')
  assert.equal(statusPhrase(oldCheck), 'Banners found')
  assert.deepEqual(computeVerdict(withB, { completed: true, options: { banner: true } }), computeVerdict(oldRun.checks, { completed: true, options: { banner: true } }), 'banner counts never change the verdict')
}

// Banners on the home, category and search pages: a page without banners only counts when no page has any
{
  const opts = { completed: true, options: { banner: true } }
  const b = (page, status, evidence = `x on the ${page} page`) => ({ area: 'banner', page, status, evidence })
  const v = (...cs) => computeVerdict({ ...allPass, ...Object.fromEntries(cs.map(c => [`banner:${c.page}`, c])) }, opts).optional.banner
  assert.equal(v(b('home', 'pass'), b('category', 'fail'), b('search', 'fail')), 'Feasible', 'banners on the home page only')
  assert.equal(v(b('home', 'fail'), b('category', 'pass'), b('search', 'fail')), 'Feasible', 'banners on the category page only')
  assert.equal(v(b('home', 'fail'), b('category', 'fail'), b('search', 'fail')), 'Not feasible', 'no banners anywhere')
  assert.equal(v(b('home', 'pass'), b('search', 'needs_csm')), 'Needs CSM')
  assert.equal(v(b('home', 'pass'), b('category', 'blocked')), 'Manual check needed')
  // One home check alone: exactly as before
  for (const st of ['pass', 'fail', 'needs_csm', 'blocked']) assert.equal(v(b('home', st)), computeVerdict({ ...allPass, 'banner:home': b('home', st) }, opts).optional.banner)
  assert.equal(v(b('home', 'fail')), 'Not feasible'); assert.equal(v(b('home', 'pass')), 'Feasible')
  const withAll = { ...allPass, 'banner:home': b('home', 'pass'), 'banner:category': b('category', 'fail'), 'banner:search': b('search', 'fail') }
  assert.equal(computeVerdict(withAll, opts).core, computeVerdict(allPass, opts).core, 'banner checks never touch the core verdict')

  // Banners row: pages in order, each named; "No banners" said once
  const css = { s: 'src', c: 99, c2: 0, t: 0, l: 'h', a: 1, f: '' }
  const g = (position, kind, items) => ({ position, kind, group: '#g', item: '.i', containers: 1, matched: items.length, clones: 0, unique: items.length, items })
  const home = { ...b('home', 'pass', 'A Christmas carousel.'), banners: classifyBanners({ groups: [g('top', 'carousel', [css, css])] }) }
  const cat = { ...b('category', 'pass', 'Brand offers above the product list.'), banners: classifyBanners({ groups: [g('top', 'static', [css])] }) }
  const search = b('search', 'fail', 'No banners on the search results page.')
  const run3 = { input: { name: 'R', url: 'https://r.test/', banner: true }, checks: { ...allPass, 'banner:search': search, 'banner:category': cat, 'banner:home': home }, result: {}, status: 'done', startedAt: 0, endedAt: 1 }
  run3.verdict = computeVerdict(run3.checks, opts)
  const row = pageTable(run3).find(r => r.page === 'banner')
  assert.equal(row.word, 'Yes')
  assert.equal(row.note, 'Home page: 2 of 2 banners can be collected: all read from the page. Top carousel 2. A Christmas carousel. Category page: 1 of 1 banner can be collected: read from the page. Top 1. Brand offers above the product list. Search page: No banners on the search results page.')
  assert.match(jiraSection(run3).md, /- Banners: Yes\. Home page: 2 of 2 banners/)
  assert.equal(pageTable({ ...run3, checks: { ...allPass, 'banner:home': b('home', 'fail', 'No banners on the home page.') }, verdict: computeVerdict({ ...allPass, 'banner:home': b('home', 'fail') }, opts) }).find(r => r.page === 'banner').note, 'No banners on the home page.', 'one page: no page name, no repeated lead-in')
}

// One result per page (results table): same rules as the verdict, per page
{
  const st = (c, v = computeVerdict(c, { completed: true })) => Object.fromEntries(pageResults(c, v).map(r => [r.page, r.state]))
  assert.deepEqual(st(allPass), { home: 'pass', category: 'pass', search: 'pass', detail: 'pass' })
  assert.equal(st(bypassed).home, 'pass', 'a bot wall is a tick with a note, never a cross')
  assert.equal(st({ ...allPass, 'bot:site': { area: 'bot', page: 'site', status: 'fail', evidence: 'old run' } }).home, 'pass', 'an old "fail" on a bot check still reads as bypass needed')
  assert.deepEqual(st(notShop), { home: 'fail', category: 'pass', search: 'pass', detail: 'manual' })
  assert.deepEqual(st({ 'open:site': notShop['open:site'] }), { home: 'fail', category: 'notrun', search: 'notrun', detail: 'notrun' }, 'not a shop: the other pages were never checked')
  assert.equal(st(csmChecks).detail, 'csm')
  assert.equal(st(homeBlocked).home, 'manual')
  const { ['dom:search']: _s, ...noSearchData } = allPass
  assert.equal(st(noSearchData).search, 'notrun', 'a missing required check = not checked')
  const opt = pageResults({ ...allPass, 'mla:store': { area: 'mla', page: 'store', status: 'fail', evidence: 'x' } }, computeVerdict({ ...allPass, 'mla:store': { area: 'mla', page: 'store', status: 'fail', evidence: 'x' } }, { completed: true, options: { mla: true, banner: true } }))
  assert.deepEqual(opt.slice(4).map(r => [r.page, r.state]), [['banner', 'notrun'], ['mla', 'fail']], 'optional rows follow verdict.optional')
  assert.equal(pageResults({}, { optional: { banner: 'Needs CSM (not checked)' } })[4].state, 'csm', 'old optional values still map')
  // Every saved run: all core rows tick exactly when the verdict is Feasible, a cross exactly when Not feasible
  const dir = new URL('./runs/', import.meta.url)
  const ids = existsSync(dir) ? readdirSync(dir).filter(id => existsSync(new URL(`${id}/result.json`, dir))) : []
  for (const id of ids) {
    const d = JSON.parse(readFileSync(new URL(`${id}/result.json`, dir), 'utf8'))
    if (d.status !== 'done') continue
    const v = computeVerdict(d.checks || {}, { completed: true, options: d.input || {}, decision: d.decision })
    const core = pageResults(d.checks || {}, v).filter(r => !OPTIONAL.includes(r.page))
    assert.equal(core.every(r => r.state === 'pass'), v.core === 'Feasible', `${id}: ticks vs ${v.core}`)
    assert.equal(core.some(r => r.state === 'fail'), v.core === 'Not feasible', `${id}: crosses vs ${v.core}`)
    if (v.core === 'Manual check needed') assert.ok(core.some(r => r.state === 'manual'), `${id}: manual`)
    if (v.core === 'Needs CSM') assert.ok(core.some(r => r.state === 'csm'), `${id}: CSM`)
  }
  // Reports use page names, never internal codes such as "login:category", "(detail)" or "detail: https://"
  for (const id of ids) {
    const d = JSON.parse(readFileSync(new URL(`${id}/result.json`, dir), 'utf8'))
    if (!d.verdict) continue
    const { md } = jiraSection(d)
    assert.doesNotMatch(md, /\b(open|bot|login|dom|store|banner|mla):(site|home|category|search|detail|store)\b/, `${id}: check code in report`)
    assert.doesNotMatch(md, /\((site|home|category|search|detail|store)\)|^- (home|category|search|detail|store): /m, `${id}: page code in report`)
  }
  console.log(`check.js: page results agree with the verdict for ${ids.length} saved runs`)
}

// Wrong "Feasible" audit (2026-12-02): crawler-like visit through a residential proxy, default store, evidence
{
  const c = (k, status, evidence = 'Seen on the page: 36 tiles with prices.', more = {}) => [k, { area: k.split(':')[0], page: k.split(':')[1], status, evidence, ...more }]
  const opts2 = { completed: true, options: { rules: 2, proxy: true } }
  const crawlAll = Object.fromEntries(['home', 'category', 'search', 'detail'].map(p => c(`crawl:${p}`, 'pass')))
  const fresh = { ...allPass, ...Object.fromEntries([c('store:home', 'pass', 'Prices show without choosing a store.')]), ...crawlAll }
  const verdictOf = (checks, o = opts2) => computeVerdict(checks, o).core
  assert.equal(verdictOf(fresh), 'Feasible')
  // Blocked through the proxy = Not feasible, with a plain reason naming the page
  const blocked = { ...fresh, ...Object.fromEntries([c('crawl:category', 'fail', 'Access denied page from Akamai, also after a new proxy address.')]) }
  assert.equal(verdictOf(blocked), 'Not feasible')
  assert.match(verdictReason(blocked, computeVerdict(blocked, opts2)), /^Blocked through the proxy \(category page\): Access denied/)
  // The proxy not reaching the site changes nothing, and says so
  const untested = { ...allPass, ...Object.fromEntries([c('store:home', 'pass', 'Prices show without choosing a store.')]), ...Object.fromEntries(['home', 'category', 'search', 'detail'].map(p => c(`crawl:${p}`, 'unknown', 'The proxy did not reach the site.'))) }
  assert.equal(verdictOf(untested), 'Feasible')
  assert.ok(riskLines({ checks: untested, result: {} }).includes('Not tested through a proxy: the proxy did not reach the site.'))
  // A solvable check through the proxy is a risk note, not a block
  const solvable = { ...fresh, ...Object.fromEntries([c('crawl:home', 'bypass_needed', 'Cloudflare check. The BOT team has a solver for cloudflare.')]) }
  assert.equal(verdictOf(solvable), 'Feasible')
  assert.ok(riskLines({ checks: solvable, result: {} }).some(t => /^Through the proxy a check showed on the home page/.test(t)))
  // Default store that cannot be kept = Needs CSM
  assert.equal(verdictOf({ ...fresh, ...Object.fromEntries([c('store:home', 'needs_csm', 'The site goes back to the default store after a reload.')]) }), 'Needs CSM')
  // New checks are required on new runs only; a missing one = Incomplete and "Not checked" in its row
  const { ['store:home']: _st, ...noStore } = fresh
  assert.equal(verdictOf(noStore), 'Incomplete')
  const homeRow = pageTable({ input: { name: 'R', url: 'https://r.test/' }, checks: noStore, result: {}, verdict: computeVerdict(noStore, opts2), status: 'done' })[0]
  assert.equal(homeRow.state, 'notrun'); assert.match(homeRow.note, /Store selection was not checked\./)
  const { ['crawl:search']: _cs, ...noCrawlSearch } = fresh
  assert.equal(verdictOf(noCrawlSearch), 'Incomplete')
  assert.equal(pageResults(noCrawlSearch, computeVerdict(noCrawlSearch, opts2)).find(r => r.page === 'search').state, 'notrun')
  assert.equal(verdictOf(noCrawlSearch, { completed: true, options: { rules: 2 } }), 'Feasible', 'no proxy: the visit is not required')
  assert.equal(verdictOf(allPass, { completed: true, options: {} }), 'Feasible', 'saved runs keep the old required checks')
  // The app decides what a block through the proxy means
  const reached = { reached: true, error: null }
  assert.equal(crawlCheck({ area: 'crawl', status: 'pass', evidence: 'x' }, { reached: false }).status, 'pass')
  assert.equal(crawlCheck({ area: 'crawl', status: 'fail', evidence: 'x' }, { reached: false, error: '407 Auth failed' }).status, 'unknown', 'proxy problem, not the retailer')
  assert.equal(crawlCheck({ area: 'crawl', status: 'fail', challenge: true, vendor: 'cloudflare', evidence: 'x' }, reached).status, 'bypass_needed')
  assert.equal(crawlCheck({ area: 'crawl', status: 'fail', challenge: true, vendor: 'PerimeterX', evidence: 'x' }, reached).status, 'bypass_needed')
  assert.equal(crawlCheck({ area: 'crawl', status: 'fail', challenge: true, vendor: 'datadome', evidence: 'x' }, reached).status, 'fail', 'no solver')
  assert.equal(crawlCheck({ area: 'crawl', status: 'fail', challenge: true, vendor: 'captcha widget', evidence: 'x' }, reached).status, 'fail', 'only a partial solver')
  assert.equal(crawlCheck({ area: 'crawl', status: 'fail', challenge: false, vendor: 'cloudflare', evidence: 'x' }, reached).status, 'fail', 'a plain block is not a solvable check')
  assert.equal(crawlCheck({ area: 'crawl', status: 'needs_csm', evidence: 'x' }, reached).status, 'fail')
  assert.equal(statusPhrase({ area: 'crawl', status: 'fail' }), 'Blocked through the proxy')
  assert.equal(statusPhrase({ area: 'crawl', status: 'unknown' }), 'Not tested through a proxy')
  // A pass needs a sentence about what was seen
  assert.ok(evidenceProblem({ area: 'dom', status: 'pass', evidence: 'ok' }))
  assert.ok(evidenceProblem({ area: 'crawl', status: 'pass', evidence: '' }))
  assert.equal(evidenceProblem({ area: 'dom', status: 'pass', evidence: '36 tiles with name and price.' }), null)
  assert.equal(evidenceProblem({ area: 'dom', status: 'fail', evidence: '' }), null, 'only a pass needs it')
  assert.equal(evidenceProblem({ area: 'banner', status: 'pass', evidence: 'x' }), null)
  // Risk lines on Feasible results only, in the screen data and in the copied report
  const silent = riskLines({ checks: { ...fresh, 'dom:search': { ...fresh['dom:search'], noAddress: true } }, result: { vendors: ['Akamai'] } })
  assert.deepEqual(silent, ['Bot protection seen (Akamai), silent during this check.', 'Search has no page address of its own; the crawler has to type the search word.', 'Checked on one category, one search word and one product.'])
  assert.ok(riskLines({ checks: allPass, result: {} }).includes('Not tested through a proxy.'))
  const feasibleRun = { input: { name: 'R', url: 'https://r.test/', rules: 2, proxy: true }, checks: fresh, result: { vendors: ['Akamai'] }, verdict: computeVerdict(fresh, opts2), status: 'done', startedAt: 0, endedAt: 1 }
  assert.match(jiraSection(feasibleRun).md, /\*\*Risks for onboarding:\*\*\n- Bot protection seen \(Akamai\), silent during this check\./)
  assert.ok(!jiraSection({ ...feasibleRun, checks: blocked, verdict: computeVerdict(blocked, opts2) }).md.includes('Risks for onboarding'), 'no risk list under Not feasible')
  assert.equal(nextSteps(computeVerdict(fresh, opts2), fresh, {}, {}).risks.at(-1), 'Checked on one category, one search word and one product.')
  assert.ok(PROXY_LOAD.includes('mcp__chrome-proxy__navigate_page') && PROXY_LOAD.includes('mcp__chrome-proxy__evaluate_script'))
  assert.match(firstPrompt({ name: 'R', url: 'u', proxy: true, proxyCountry: 'AU' }), /Crawler-like visit through a proxy: yes \(Australia\)/)

  // Country for the proxy, and the Bright Data user name
  const cc = (n, u) => (countryOf(n, u) || {}).code || null
  assert.deepEqual([cc('Woolworths-AU'), cc('Loblaws-EN-CA'), cc('Tesco-UK'), cc('Sainsburys', 'https://www.sainsburys.co.uk/'), cc('DM', 'https://www.dm.de/'), cc('Shop', 'https://shop.com/'), cc('Big-C-TH')], ['AU', 'CA', 'GB', 'GB', 'DE', null, 'TH'])
  assert.equal(proxyUser('brd-customer-c1-zone-res', 'AU', 'ab12'), 'brd-customer-c1-zone-res-country-au-session-ab12')
  assert.equal(proxyUser('brd-customer-c1-zone-res-country-de', 'AU', null), 'brd-customer-c1-zone-res-country-de', 'a country already in the user name wins')
  assert.equal(proxyUser('customer-abc', 'AU', 'x'), 'customer-abc', 'other providers: used as given')

  // Saved runs: no rule change may flip a stored verdict silently. These 7 first-day runs already differed
  // before 2026-12-02 (older rules) and keep showing their stored verdict.
  const PINNED = new Set(['2026-11-07T18-34-14_bite-lt', '2026-11-07T18-41-08_bite-lt', '2026-11-07T18-46-47_bite-lt', '2026-11-07T19-20-12_bite-lt', '2026-11-07T19-24-10_biedronka-pl', '2026-11-07T19-56-24_bite-lt', '2026-11-07T20-16-00_bite-lt'])
  const dir = new URL('./runs/', import.meta.url)
  for (const id of existsSync(dir) ? readdirSync(dir) : []) {
    const f = new URL(`${id}/result.json`, dir)
    if (!existsSync(f)) continue
    const d = JSON.parse(readFileSync(f, 'utf8'))
    if (!d.verdict) continue
    const v = computeVerdict(d.checks || {}, { completed: d.status === 'done', options: d.input || {}, decision: d.decision })
    const same = JSON.stringify([d.verdict.core, d.verdict.optional || {}]) === JSON.stringify([v.core, v.optional])
    assert.ok(same || PINNED.has(id), `${id}: stored ${d.verdict.core}, now ${v.core}: a rule change flipped a saved verdict`)
  }
}

// The proxy helper adds the login, picks country and session, and tells a proxy problem from a blocked site
{
  const target = net.createServer(s => s.on('data', d => s.write('ECHO:' + d)))
  await new Promise(r => target.listen(0, '127.0.0.1', r))
  const users = []
  const upstream = http.createServer()
  upstream.on('connect', (req, sock) => {
    const auth = Buffer.from(String(req.headers['proxy-authorization'] || '').replace('Basic ', ''), 'base64').toString()
    users.push(auth.split(':')[0])
    if (!auth.endsWith(':secret')) return sock.end('HTTP/1.1 407 Proxy Authentication Required\r\nx-brd-error: Auth failed\r\n\r\n')
    const t = net.connect(target.address().port, '127.0.0.1', () => { sock.write('HTTP/1.1 200 OK\r\n\r\n'); t.pipe(sock); sock.pipe(t) })
  })
  await new Promise(r => upstream.listen(0, '127.0.0.1', r))
  const settings = { host: `127.0.0.1:${upstream.address().port}`, user: 'brd-customer-c1-zone-res', pass: 'secret' }
  const via = (port, site) => new Promise(res => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${site}:443 HTTP/1.1\r\nHost: ${site}:443\r\n\r\n`))
    let b = ''
    s.on('data', d => { b += d; if (b.includes('\r\n\r\n') && !b.includes('ECHO')) s.write('hi'); if (b.includes('ECHO')) { s.end(); res(b) } })
    s.on('end', () => res(b))
  })
  const h = await startProxyHelper(settings, 'AU')
  assert.match(await via(h.port, 'www.shop.com.au'), /200 Connection Established[\s\S]*ECHO:hi/)
  assert.match(users[0], /^brd-customer-c1-zone-res-country-au-session-[0-9a-f]{8}$/)
  assert.ok(h.hostOk('shop.com.au') && !h.hostOk('other.com'))
  h.rotate(); await via(h.port, 'www.shop.com.au')
  assert.notEqual(users[0], users[1], 'a new exit address after rotate()')
  const bad = await startProxyHelper({ ...settings, pass: 'wrong' }, 'DE')
  assert.match(await via(bad.port, 'shop.de'), /407/)
  assert.ok(!bad.hostOk('shop.de')); assert.equal(bad.lastError('shop.de'), '407 Auth failed')
  assert.equal((await testProxy(settings)).ok, true)
  assert.match((await testProxy({ ...settings, pass: 'x' })).detail, /refused/)
  assert.equal((await testProxy({ host: '', user: '', pass: '' })).off, true)
  await h.close(); await bad.close(); upstream.close(); target.close()
}

// Store pages: a fail needs the store details opened, the whole snapshot searched and the store keys listed (Bipa-AT 2026-12-03 false fail).
{
  const p = readFileSync(new URL('./prompt.md', import.meta.url), 'utf8')
  const rule = p.slice(p.indexOf('**Before you record `mla:store` fail**'), p.indexOf('## 7.'))
  assert.ok(rule.length > 100, 'store-page fail rule present in section 6')
  for (const must of ['details panel', '**whole** fresh snapshot', 'auswählen', 'localStorage', 'A store key alone is not a pass']) assert.ok(rule.includes(must), `store-page fail rule mentions: ${must}`)
}

console.log('check.js: all assertions passed')
