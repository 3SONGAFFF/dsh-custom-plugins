/**
 * Direct report delivery to Feishu, bypassing the IM gateway.
 *
 * Why this exists: the injected-prompt path makes the target session echo the
 * report back through the gateway, which is what produced repeated pushes. This
 * module calls the message API directly instead.
 *
 * Every side effect is injectable (http / clock / sleep / credentials) so the
 * whole thing is testable without touching the real API or real secrets.
 *
 * Design rules, all deliberate:
 *   - credentials live in memory only, never logged, never written to disk;
 *   - a missing credential is NOT an error the user must fix — it degrades to
 *     the old path and says so in the audit trail;
 *   - a timeout is "outcome unknown": retrying it could deliver the same report
 *     twice, which is exactly the failure this module exists to prevent.
 *
 * @module gui-dispatch/direct-send
 */

/** Feishu endpoints. */
export const TOKEN_URL = 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal'
export const SEND_URL = 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id'

/** Refresh a token this long before it actually expires. */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000

/** Minimum gap between two sends to the SAME target. */
export const MIN_SEND_INTERVAL_MS = 1200

/** Default per-request timeout. */
export const DEFAULT_TIMEOUT_MS = 10000

/** Feishu rate-limit codes. */
export const THROTTLE_CODES = new Set([230020, 11232, 99991400])

/** Token-expired codes worth one refresh-and-retry. */
export const TOKEN_EXPIRED_CODES = new Set([99991663, 99991661])

/**
 * Extract the chat id from a reportTo session id.
 *
 * `im:<channel>:dm:<userOpenId>:<chatId>` — the chat id is the last segment.
 *
 * @param {unknown} reportTo reportTo value
 * @returns {string|null} chat id
 */
export function chatIdFromReportTo(reportTo) {
  if (typeof reportTo !== 'string') return null
  const parts = reportTo.split(':').filter((x) => x !== '')
  if (parts.length < 2) return null
  const last = parts[parts.length - 1]
  return last === '' ? null : last
}

/**
 * Read the feishu channel's appId / appSecretRef out of channels.json.
 *
 * @param {unknown} json parsed channels.json
 * @param {string} channelId channel id
 * @returns {{appId: string, appSecretRef: string}|null} credentials locator
 */
export function parseFeishuChannel(json, channelId) {
  if (!json || typeof json !== 'object') return null
  const channels = /** @type {any} */ (json).channels
  if (!channels || typeof channels !== 'object') return null
  const channel = channels[channelId]
  if (!channel || typeof channel !== 'object') return null
  if (channel.platform !== 'feishu') return null
  const config = channel.config
  if (!config || typeof config !== 'object') return null
  const appId = typeof config.appId === 'string' ? config.appId : ''
  const appSecretRef = typeof config.appSecretRef === 'string' ? config.appSecretRef : ''
  if (appId === '' || appSecretRef === '') return null
  return { appId, appSecretRef }
}

/**
 * Build a credential resolver.
 *
 * Kept as a factory so the filesystem and the credential service are both
 * injectable — tests never touch the real channels.json or the real vault,
 * and the secret never leaves memory.
 *
 * @param {object} io wiring
 * @param {() => string} io.readChannelsFile returns channels.json contents
 * @param {(ref: string) => Promise<any>} io.resolveRef credential service lookup
 * @returns {() => Promise<{appId: string, appSecret: string}|null>} resolver
 */
export function createCredentialResolver(io) {
  return async function resolveCredentials() {
    let parsed
    try {
      parsed = JSON.parse(io.readChannelsFile())
    } catch {
      return null
    }
    const channels = parsed && parsed.channels ? Object.values(parsed.channels) : []
    const feishu = channels.find((c) => c && c.platform === 'feishu' && c.config && c.config.appId)
    if (!feishu) return null
    const located = parseFeishuChannel(parsed, feishu.id)
    if (!located) return null
    let resolved
    try {
      resolved = await io.resolveRef(located.appSecretRef)
    } catch {
      return null
    }
    const secret = typeof resolved === 'string' ? resolved : (resolved && resolved.value)
    if (typeof secret !== 'string' || secret === '') return null
    return { appId: located.appId, appSecret: secret }
  }
}

/**
 * Whether a session opts into direct sending.
 *
 * Default false on purpose: existing installs keep their behaviour until the
 * operator flips the switch. Only a literal `true` enables it.
 *
 * @param {unknown} session session entry
 * @returns {boolean} true when direct send is on
 */
export function shouldUseDirectSend(session) {
  if (!session || typeof session !== 'object') return false
  return /** @type {any} */ (session).directSend === true
}

/**
 * Create a sender.
 *
 * @param {object} options wiring
 * @param {(url: string, init: any, timeoutMs: number) => Promise<{status?: number, body?: any, timedOut?: boolean}>} options.http request function
 * @param {() => Promise<{appId: string, appSecret: string}|null>} options.loadCredentials credential loader
 * @param {() => number} [options.now] clock
 * @param {(ms: number) => Promise<void>} [options.sleep] sleeper
 * @param {number} [options.minIntervalMs] per-target throttle
 * @param {number} [options.timeoutMs] per-request timeout
 * @returns {{send: (input: {reportId: string, reportTo: unknown, text: string}) => Promise<any>, sendText: (chatId: string, text: string) => Promise<any>}} sender
 */
export function createDirectSender(options) {
  const http = options.http
  const loadCredentials = options.loadCredentials
  const now = options.now || (() => Date.now())
  const sleep = options.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)))
  const minIntervalMs = Number.isFinite(options.minIntervalMs) ? Number(options.minIntervalMs) : MIN_SEND_INTERVAL_MS
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS

  /** @type {{token: string, expiresAt: number}|null} */
  let cached = null
  /** @type {Map<string, Promise<any>>} */
  const inflight = new Map()
  /** @type {Map<string, number>} */
  const lastSendAt = new Map()

  /**
   * Fetch (or reuse) a tenant access token.
   *
   * @param {boolean} force ignore the cache and refresh
   * @returns {Promise<{ok: true, token: string}|{ok: false, unavailable?: boolean, unknown?: boolean, reason?: string}>} token result
   */
  async function getToken(force) {
    if (!force && cached !== null && now() < cached.expiresAt) {
      return { ok: true, token: cached.token }
    }
    let creds
    try {
      creds = await loadCredentials()
    } catch {
      return { ok: false, unavailable: true, reason: 'credential-unavailable' }
    }
    if (!creds || typeof creds.appId !== 'string' || typeof creds.appSecret !== 'string') {
      return { ok: false, unavailable: true, reason: 'credential-unavailable' }
    }

    const response = await http(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      // Secret goes into the request body only; never logged, never persisted.
      body: JSON.stringify({ app_id: creds.appId, app_secret: creds.appSecret }),
    }, timeoutMs)

    if (!response || response.timedOut === true) {
      return { ok: false, unknown: true, reason: 'token-timeout' }
    }
    const body = response.body || {}
    if (body.code !== 0 || typeof body.tenant_access_token !== 'string') {
      return { ok: false, reason: 'token-rejected', unavailable: true }
    }

    const expireSeconds = Number(body.expire) || 7200
    cached = {
      token: body.tenant_access_token,
      // Keep a safety margin so a token does not expire mid-flight.
      expiresAt: (now() + (expireSeconds * 1000)) - TOKEN_REFRESH_MARGIN_MS,
    }
    return { ok: true, token: cached.token }
  }

  /**
   * One delivery attempt.
   *
   * @param {string} token access token
   * @param {string} chatId target chat
   * @param {string} text message body
   * @returns {Promise<any>} attempt outcome
   */
  async function attempt(token, chatId, text) {
    const response = await http(SEND_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({
        receive_id: chatId,
        msg_type: 'text',
        content: JSON.stringify({ text }),
      }),
    }, timeoutMs)

    if (!response || response.timedOut === true) {
      // Unknown outcome: it may have arrived. Never retried here.
      return { ok: false, unknown: true, reason: 'send-timeout' }
    }
    const body = response.body || {}
    const code = Number(body.code)
    if (code === 0) return { ok: true }
    if (TOKEN_EXPIRED_CODES.has(code) || response.status === 401) {
      return { ok: false, tokenExpired: true, reason: 'token-expired' }
    }
    if (THROTTLE_CODES.has(code) || response.status === 429) {
      return { ok: false, throttled: true, reason: 'throttled' }
    }
    return { ok: false, reason: 'send-rejected:' + String(code) }
  }

  /**
   * Send one report.
   *
   * @param {{reportId: string, reportTo: unknown, text: string}} input report
   * @returns {Promise<any>} outcome
   */
  async function send(input) {
    const reportId = String(input.reportId ?? '')
    const chatId = chatIdFromReportTo(input.reportTo)
    if (chatId === null) return { ok: false, reason: 'no-chat-id' }

    // Single-flight: a second call for the same report joins the first rather
    // than producing a second message.
    const existing = inflight.get(reportId)
    if (existing) return existing

    const task = (async () => {
      // Per-target throttle.
      const last = lastSendAt.get(chatId)
      if (last !== undefined) {
        const wait = minIntervalMs - (now() - last)
        if (wait > 0) await sleep(wait)
      }

      const first = await getToken(false)
      if (first.ok !== true) return first

      let outcome = await attempt(first.token, chatId, String(input.text ?? ''))

      if (outcome.tokenExpired === true) {
        // Exactly one refresh-and-retry, never a loop.
        const refreshed = await getToken(true)
        if (refreshed.ok !== true) return refreshed
        outcome = await attempt(refreshed.token, chatId, String(input.text ?? ''))
      }

      if (outcome.ok === true) lastSendAt.set(chatId, now())
      return outcome
    })()

    inflight.set(reportId, task)
    try {
      return await task
    } finally {
      inflight.delete(reportId)
    }
  }

  /**
   * Send one plain-text message to a chat id.
   *
   * This is the primitive the report path uses; `send` adds the report-level
   * single-flight and target throttling on top of it.
   *
   * @param {string} chatId target chat
   * @param {string} text message body
   * @returns {Promise<any>} outcome
   */
  async function sendText(chatId, text) {
    const target = String(chatId ?? '')
    if (target === '') return { ok: false, reason: 'no-chat-id' }

    const first = await getToken(false)
    if (first.ok !== true) return first

    let outcome = await attempt(first.token, target, String(text ?? ''))
    if (outcome.tokenExpired === true) {
      // Exactly one refresh-and-retry, never a loop.
      const refreshed = await getToken(true)
      if (refreshed.ok !== true) return refreshed
      outcome = await attempt(refreshed.token, target, String(text ?? ''))
    }
    return outcome
  }

  return { send, sendText }
}
