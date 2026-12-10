// Residential proxy for the "crawler-like visit": onboarding fetches pages through a proxy in the retailer's
// country, so the check does the same (user decision, 2026-12-02). Chrome cannot send a proxy user and password,
// so this small helper listens on this computer only and adds the login on the way out. The login never reaches
// the agent, the browser arguments, the run files or the report.
import http from 'node:http'
import net from 'node:net'
import { randomBytes } from 'node:crypto'

export const proxySettings = () => ({
  host: process.env.FEAS_PROXY_HOST || '', // host:port, e.g. brd.superproxy.io:33335
  user: process.env.FEAS_PROXY_USER || '',
  pass: process.env.FEAS_PROXY_PASS || ''
})
export const proxyConfigured = (s = proxySettings()) => !!(s.host && s.user && s.pass)

const REGION = new Intl.DisplayNames(['en'], { type: 'region' })
const ALIAS = { UK: 'GB', EL: 'GR' } // retailer-name suffixes and domains that are not ISO country codes
const NOT_COUNTRY = new Set(['EU', 'UN', 'IO', 'AI', 'TV', 'ME', 'CO', 'FM'])
const asCountry = code => {
  const c = ALIAS[code.toUpperCase()] || code.toUpperCase()
  if (!/^[A-Z]{2}$/.test(c) || NOT_COUNTRY.has(c)) return null
  const name = REGION.of(c)
  return name && name !== c ? { code: c, name } : null
}

export const countryName = code => { try { return code ? REGION.of(code) : null } catch { return null } }

/** Country of the retailer: from the name suffix ("Woolworths-AU", "Loblaws-EN-CA"), else from the site address (".de", ".co.uk"). */
export function countryOf(name = '', url = '') {
  const last = String(name).trim().split('-').pop()
  const fromName = String(name).includes('-') && last.length === 2 ? asCountry(last) : null
  if (fromName) return fromName
  let host = ''
  try { host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname } catch {}
  const tld = host.split('.').pop() || ''
  return tld.length === 2 ? asCountry(tld) : null
}

/** Bright Data picks the exit country and the exit address from the user name (…-country-au-session-x7k2). */
export function proxyUser(user, country, session) {
  if (!/^brd-customer-/.test(user)) return user // other providers: their own format, used as given
  return `${user}${country && !/-country-/.test(user) ? `-country-${country.toLowerCase()}` : ''}${session ? `-session-${session}` : ''}`
}

const splitHost = hp => { const i = hp.lastIndexOf(':'); return i > 0 ? { host: hp.slice(0, i), port: Number(hp.slice(i + 1)) } : { host: hp, port: 80 } }
const errorOf = (status, headers) => `${status}${headers['x-brd-error'] || headers['x-luminati-error'] ? ` ${headers['x-brd-error'] || headers['x-luminati-error']}` : ''}`

/** Open one tunnel through the upstream proxy; resolves { status, error, socket, rest }. */
function tunnel(settings, target, user, timeoutMs = 15000) {
  const { host, port } = splitHost(settings.host)
  return new Promise(resolve => {
    const up = net.connect(port, host)
    const done = r => { clearTimeout(t); resolve(r) }
    const t = setTimeout(() => { up.destroy(); done({ status: 0, error: 'timeout' }) }, timeoutMs)
    up.on('error', e => done({ status: 0, error: e.code || e.message }))
    up.on('connect', () => up.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${Buffer.from(`${user}:${settings.pass}`).toString('base64')}\r\n\r\n`))
    let buf = Buffer.alloc(0)
    const onData = d => {
      buf = Buffer.concat([buf, d])
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) return
      up.removeListener('data', onData)
      const lines = buf.toString('latin1', 0, end).split('\r\n')
      const status = Number(lines[0].split(' ')[1]) || 0
      const headers = Object.fromEntries(lines.slice(1).map(l => [l.slice(0, l.indexOf(':')).trim().toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]))
      if (status === 200) done({ status, socket: up, rest: buf.subarray(end + 4) })
      else { up.destroy(); done({ status, error: errorOf(status, headers) }) }
    }
    up.on('data', onData)
  })
}

/**
 * Start the helper for one check. Chrome is started with --proxyServer=http://127.0.0.1:<port>.
 * hostOk(site) tells whether the proxy ever reached that site: if not, a "blocked" page was the proxy's
 * fault, not the retailer's, and the visit counts as not tested.
 */
export async function startProxyHelper(settings, country) {
  let session = randomBytes(4).toString('hex')
  const reached = new Map() // host -> true, or the last error text
  const open = new Set() // live tunnels: closed on rotate(), so Chrome has to reconnect through the new address
  const user = () => proxyUser(settings.user, country, session)
  // Plain http:// pages (some sites redirect through them): forward the request with the login added.
  const server = http.createServer((req, res) => {
    const { host, port } = splitHost(settings.host)
    let site = ''
    try { site = new URL(req.url).hostname } catch {}
    const up = http.request({ host, port, method: req.method, path: req.url, headers: { ...req.headers, 'proxy-authorization': `Basic ${Buffer.from(`${user()}:${settings.pass}`).toString('base64')}` } }, r => {
      if (r.statusCode === 407 || r.headers['x-brd-error'] || r.headers['x-luminati-error']) { if (reached.get(site) !== true) reached.set(site, errorOf(r.statusCode, r.headers)) } else reached.set(site, true)
      res.writeHead(r.statusCode, r.headers); r.pipe(res)
    })
    up.on('error', e => { if (reached.get(site) !== true) reached.set(site, e.code || e.message); res.writeHead(502); res.end() })
    req.pipe(up)
  })
  server.on('connect', async (req, client, head) => {
    client.on('error', () => {})
    const r = await tunnel(settings, req.url, user())
    const host = String(req.url).split(':')[0]
    if (!r.socket) {
      if (reached.get(host) !== true) reached.set(host, r.error)
      client.end(`HTTP/1.1 ${r.status || 502} Proxy Error\r\n\r\n`)
      return
    }
    reached.set(host, true)
    open.add(client)
    client.on('close', () => open.delete(client))
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (r.rest.length) client.write(r.rest)
    if (head && head.length) r.socket.write(head)
    r.socket.on('error', () => client.destroy())
    client.on('close', () => r.socket.destroy())
    r.socket.pipe(client); client.pipe(r.socket)
  })
  // Every connection, so close() never waits on a half-closed one (a refused tunnel, a slow page).
  const sockets = new Set()
  server.on('connection', c => { sockets.add(c); c.on('close', () => sockets.delete(c)) })
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok) })
  return {
    port: server.address().port,
    country,
    /** A new exit address for the next connections (Bright Data: a new session id). */
    rotate() { session = randomBytes(4).toString('hex'); for (const c of open) c.destroy(); open.clear() },
    /** Did the proxy reach this site (or a sub-domain of it) at least once? */
    hostOk(site) {
      const base = String(site || '').toLowerCase().replace(/^www\./, '')
      return [...reached].some(([h, v]) => v === true && (h === base || h.endsWith(`.${base}`)))
    },
    lastError(site) {
      const base = String(site || '').toLowerCase().replace(/^www\./, '')
      return ([...reached].find(([h, v]) => v !== true && (h === base || h.endsWith(`.${base}`))) || [])[1] || null
    },
    close: () => new Promise(ok => { for (const c of [...open, ...sockets]) c.destroy(); server.close(() => ok()) })
  }
}

/** Setup check: can the proxy open a tunnel at all? No page is loaded. */
export async function testProxy(settings = proxySettings()) {
  if (!proxyConfigured(settings)) return { ok: true, off: true, detail: 'Off (optional). Set FEAS_PROXY_HOST, FEAS_PROXY_USER and FEAS_PROXY_PASS to check pages through a residential proxy.' }
  const r = await tunnel(settings, 'example.com:443', proxyUser(settings.user, null, null), 8000)
  if (r.socket) { r.socket.destroy(); return { ok: true, detail: `Ready (${splitHost(settings.host).host})` } }
  return { ok: false, detail: r.status === 407 ? 'The proxy refused the user name or password.' : `Not connecting (${r.error || r.status}).` }
}
