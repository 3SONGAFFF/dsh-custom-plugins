/**
 * Per-turn statistics: how long a turn took and how many tools it called.
 *
 * Suppression depends on these two facts, and neither is available on the
 * `turn/end` event alone. So this module watches `session/event` independently
 * of the outbox guard — the guard keeps its "only turn/end matters" shape.
 *
 * The clock is injected (`now`), never read internally, so the whole thing is
 * testable without waiting.
 *
 * @module gui-dispatch/turn-stats
 */

/** Tools whose calls count as "did real work". */
const TOOL_EVENT = 'tool/call'

/** Turn boundaries. */
const START_EVENT = 'turn/start'
const END_EVENT = 'turn/end'

/**
 * Fresh tracker.
 *
 * @returns {{sessions: Map<string, {startedAt: number, toolCalls: number, latest: {durationMs: number, toolCalls: number, observed: boolean}}>}} tracker
 */
export function createTurnStats() {
  return { sessions: new Map() }
}

/**
 * Bookkeeping for one session, created on demand.
 *
 * @param {any} stats tracker
 * @param {string} sessionId session id
 * @returns {any} record
 */
function recordOf(stats, sessionId) {
  let rec = stats.sessions.get(sessionId)
  if (!rec) {
    rec = { startedAt: 0, toolCalls: 0, latest: { durationMs: 0, toolCalls: 0, observed: false } }
    stats.sessions.set(sessionId, rec)
  }
  return rec
}

/**
 * Feed one session event.
 *
 * @param {any} stats tracker
 * @param {string} sessionId session the event belongs to
 * @param {any} event session event
 * @param {number} now epoch ms
 * @returns {void}
 */
export function noteEvent(stats, sessionId, event, now) {
  if (!sessionId || !event || typeof event.type !== 'string') return
  const rec = recordOf(stats, sessionId)

  if (event.type === START_EVENT) {
    rec.startedAt = now
    rec.toolCalls = 0
    return
  }
  if (event.type === TOOL_EVENT) {
    rec.toolCalls += 1
    return
  }
  if (event.type === END_EVENT) {
    // A turn that never reported `turn/start` (cold start, replay) has an
    // unknown duration. Report 0 rather than inventing one — the suppression
    // rule treats 0 as "short", which errs toward not bothering the user.
    const observed = rec.startedAt > 0
    const durationMs = observed ? Math.max(0, now - rec.startedAt) : 0
    rec.latest = { durationMs, toolCalls: rec.toolCalls, observed }
    rec.startedAt = 0
    rec.toolCalls = 0
  }
}

/**
 * Statistics for the most recently finished turn of a session.
 *
 * @param {any} stats tracker
 * @param {string} sessionId session id
 * @returns {{durationMs: number, toolCalls: number, observed: boolean}} latest stats
 */
export function latestTurnStats(stats, sessionId) {
  const rec = stats.sessions.get(sessionId)
  if (!rec) return { durationMs: 0, toolCalls: 0, observed: false }
  return { durationMs: rec.latest.durationMs, toolCalls: rec.latest.toolCalls, observed: rec.latest.observed }
}

/**
 * Drop a session's bookkeeping (used when a session is removed).
 *
 * @param {any} stats tracker
 * @param {string} sessionId session id
 * @returns {void}
 */
export function forgetSession(stats, sessionId) {
  stats.sessions.delete(sessionId)
}
