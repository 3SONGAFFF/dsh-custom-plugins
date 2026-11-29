/**
 * 探活与唤醒 (keep-alive) — pure decision logic.
 *
 * Two tiers, deliberately separated by cost:
 *
 *  1. Passive probe (free): read the agent's liveness. No prompt, no turn,
 *     no tokens. Drives the UI colour only.
 *  2. Active wake (costly): inject a minimal heartbeat so a sleeping session
 *     comes back. Default OFF; only sessions with `keepAlive: true` qualify,
 *     and only after the probe has seen them offline for a while.
 *
 * The golden rule: **probe first, wake second**. If the probe says the session
 * is online, we never wake it.
 *
 * Everything here is pure: no ctx, no timers, no I/O, so every threshold is
 * unit-testable.
 *
 * @module gui-dispatch/keepalive
 */

/** Passive probe cadence. Cheap in-memory lookup, so 30s is fine. */
export const PROBE_INTERVAL_MS = 30_000

/** How long a session must stay offline before a wake is considered. */
export const KEEPALIVE_OFFLINE_THRESHOLD_MS = 3 * 60 * 1000

/** Minimum gap between two wakes of the same session. */
export const KEEPALIVE_MIN_INTERVAL_MS = 5 * 60 * 1000

/** Hard cap per session per local day. */
export const KEEPALIVE_MAX_PER_DAY = 20

/** After this many consecutive failures the session's keepAlive is switched off. */
export const KEEPALIVE_MAX_CONSECUTIVE_FAILURES = 2

/** How long to wait before re-checking whether a wake actually worked. */
export const KEEPALIVE_RECHECK_MS = 5_000

/**
 * @typedef {{lastWakeAt: number, dayCount: number, dayKey: string, consecutiveFailures: number}} SessionKeepAliveState
 * @typedef {{
 *   offlineSince: Map<string, number>,
 *   sessions: Record<string, SessionKeepAliveState>,
 * }} KeepAliveState
 */

/**
 * Create an empty in-memory state store.
 *
 * Deliberately not persisted: a probe conclusion is evidence for the current
 * process only. Restarting must not resurrect a stale "was offline" claim.
 *
 * @returns {KeepAliveState} fresh state
 */
export function createKeepAliveState() {
  return { offlineSince: new Map(), sessions: {} }
}

/**
 * Local calendar key (`YYYY-MM-DD`) used for the daily counter.
 *
 * @param {number} now epoch ms
 * @returns {string} day key
 */
function dayKeyOf(now) {
  const d = new Date(now)
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

/**
 * Read (creating on demand) the per-session record.
 *
 * @param {KeepAliveState} state store
 * @param {string} sessionId session id
 * @param {number} now epoch ms
 * @returns {SessionKeepAliveState} record
 */
function ensureSession(state, sessionId, now) {
  const existing = state.sessions[sessionId]
  if (existing) return existing
  const fresh = { lastWakeAt: 0, dayCount: 0, dayKey: dayKeyOf(now), consecutiveFailures: 0 }
  state.sessions[sessionId] = fresh
  return fresh
}

/**
 * Reset the daily counter when the local day changed.
 *
 * @param {KeepAliveState} state store
 * @param {string} sessionId session id
 * @param {number} now epoch ms
 * @returns {void}
 */
export function resetDailyIfNeeded(state, sessionId, now) {
  const record = ensureSession(state, sessionId, now)
  const today = dayKeyOf(now)
  if (record.dayKey !== today) {
    record.dayKey = today
    record.dayCount = 0
  }
}

/**
 * Record one probe result.
 *
 * Offline starts the clock (first sighting wins); online clears it.
 *
 * @param {KeepAliveState} state store
 * @param {string} sessionId session id
 * @param {{online: boolean, now: number}} probe result
 * @returns {void}
 */
export function recordProbe(state, sessionId, probe) {
  if (probe.online) {
    state.offlineSince.delete(sessionId)
    return
  }
  if (!state.offlineSince.has(sessionId)) {
    state.offlineSince.set(sessionId, probe.now)
  }
}

/**
 * Decide whether to wake one session right now.
 *
 * Order matters: the cheapest disqualifiers come first so the audit trail
 * records the most specific reason.
 *
 * @param {KeepAliveState} state store
 * @param {{sessionId: string, keepAlive: boolean, online: boolean}} session live facts
 * @param {number} now epoch ms
 * @returns {{wake: true} | {wake: false, reason: string, retryAfterMs?: number}} verdict
 */
export function shouldWake(state, session, now) {
  const record = ensureSession(state, session.sessionId, now)
  resetDailyIfNeeded(state, session.sessionId, now)
  const daily = state.sessions[session.sessionId]

  // The golden rule: an online session is never woken.
  if (session.online) return { wake: false, reason: 'online' }
  if (session.keepAlive !== true) return { wake: false, reason: 'keepalive-disabled' }

  const since = state.offlineSince.get(session.sessionId)
  if (since === undefined) return { wake: false, reason: 'no-offline-record' }
  if (now - since < KEEPALIVE_OFFLINE_THRESHOLD_MS) {
    return { wake: false, reason: 'offline-too-short' }
  }

  if (daily.lastWakeAt > 0) {
    const elapsed = now - daily.lastWakeAt
    if (elapsed < KEEPALIVE_MIN_INTERVAL_MS) {
      return { wake: false, reason: 'throttled', retryAfterMs: KEEPALIVE_MIN_INTERVAL_MS - elapsed }
    }
  }

  if (daily.dayCount >= KEEPALIVE_MAX_PER_DAY) {
    return { wake: false, reason: 'daily-limit' }
  }

  void record
  return { wake: true }
}

/**
 * Record the outcome of one wake attempt.
 *
 * A success clears the failure streak; a failure increments it, and reaching
 * the limit asks the caller to switch keepAlive off for this session.
 *
 * @param {KeepAliveState} state store
 * @param {string} sessionId session id
 * @param {{ok: boolean, now: number}} outcome result of the attempt
 * @returns {{consecutiveFailures: number, shouldDisable: boolean, dayCount: number}} post-update facts
 */
export function recordWakeAttempt(state, sessionId, outcome) {
  const record = ensureSession(state, sessionId, outcome.now)
  resetDailyIfNeeded(state, sessionId, outcome.now)

  record.lastWakeAt = outcome.now
  record.dayCount += 1

  if (outcome.ok) {
    record.consecutiveFailures = 0
  } else {
    record.consecutiveFailures += 1
  }

  return {
    consecutiveFailures: record.consecutiveFailures,
    shouldDisable: record.consecutiveFailures >= KEEPALIVE_MAX_CONSECUTIVE_FAILURES,
    dayCount: record.dayCount,
  }
}

/**
 * The heartbeat payload. Must stay tiny — it exists only to produce a turn.
 *
 * @returns {string} heartbeat text
 */
export function keepAliveText() {
  return '[keepalive] 保持在线心跳，无需回复。'
}

/**
 * Whether a text is a keep-alive heartbeat (used to skip receipts and archives).
 *
 * @param {unknown} text message text
 * @returns {boolean} true for heartbeat text
 */
export function isKeepAliveText(text) {
  return typeof text === 'string' && text.startsWith('[keepalive]')
}
