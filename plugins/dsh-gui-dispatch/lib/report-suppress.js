/**
 * Report suppression —— decide whether a finished turn deserves a report.
 *
 * The rules exist because every report costs the user attention. A turn that
 * merely said "好的" is not worth an interruption, and a long night is not the
 * time for good news.
 *
 * Everything here is pure: the clock is a parameter, never `Date.now()`. That
 * keeps the whole rule set testable in milliseconds instead of minutes.
 *
 * Order of evaluation matters and is deliberate:
 *   1. empty turn   — the most fundamental reason (nothing to report)
 *   2. failure      — never suppressed by the short-turn rule
 *   3. short turn   — chit-chat / confirmations
 *   4. rate limit   — too many reports already
 *   5. quiet hours  — good news waits until morning
 *
 * @module gui-dispatch/report-suppress
 */

/** Window used by the frequency cap. */
export const RATE_WINDOW_MS = 10 * 60 * 1000

/** Defaults; overridable via `config.suppress`. */
export const DEFAULT_SUPPRESS_CONFIG = {
  shortTurnMs: 30000,
  perSession10min: 3,
  quietHours: { start: '23:00', end: '08:00' },
}

/** Suppression reasons (also written to the audit trail). */
export const SUPPRESS_REASONS = {
  SHORT_TURN: 'short-turn',
  EMPTY_TURN: 'empty-turn',
  RATE_LIMITED: 'rate-limited',
  QUIET_HOURS: 'quiet-hours',
}

/**
 * Parse `HH:MM` into minutes since midnight.
 *
 * @param {unknown} text candidate time
 * @returns {number|null} minutes, or null when unparseable
 */
export function parseHHMM(text) {
  if (typeof text !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  if (!m) return null
  const hours = Number(m[1])
  const minutes = Number(m[2])
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return (hours * 60) + minutes
}

/**
 * Merge user config over the defaults.
 *
 * @param {any} [input] partial config
 * @returns {{shortTurnMs: number, perSession10min: number, quietHours: {start: string, end: string}}} resolved config
 */
export function resolveSuppressConfig(input) {
  const raw = input && typeof input === 'object' ? input : {}
  const quiet = raw.quietHours && typeof raw.quietHours === 'object' ? raw.quietHours : {}

  const shortTurnMs = Number.isFinite(raw.shortTurnMs) && raw.shortTurnMs >= 0
    ? Number(raw.shortTurnMs)
    : DEFAULT_SUPPRESS_CONFIG.shortTurnMs
  const perSession10min = Number.isFinite(raw.perSession10min) && raw.perSession10min >= 1
    ? Math.floor(Number(raw.perSession10min))
    : DEFAULT_SUPPRESS_CONFIG.perSession10min

  return {
    shortTurnMs,
    perSession10min,
    quietHours: {
      start: parseHHMM(quiet.start) === null
        ? DEFAULT_SUPPRESS_CONFIG.quietHours.start
        : String(quiet.start),
      end: parseHHMM(quiet.end) === null
        ? DEFAULT_SUPPRESS_CONFIG.quietHours.end
        : String(quiet.end),
    },
  }
}

/**
 * Whether `now` falls inside the configured quiet hours.
 *
 * Handles windows that wrap midnight (23:00 → 08:00) as well as ordinary ones.
 *
 * @param {number} now epoch ms (local time is used)
 * @param {{quietHours: {start: string, end: string}}} config resolved config
 * @returns {boolean} true when reporting should stay quiet
 */
export function isQuietHour(now, config) {
  const start = parseHHMM(config?.quietHours?.start)
  const end = parseHHMM(config?.quietHours?.end)
  if (start === null || end === null) return false
  if (start === end) return false

  const date = new Date(now)
  const minutes = (date.getHours() * 60) + date.getMinutes()

  // Wrapping window: quiet from `start` through midnight until `end`.
  if (start > end) return minutes >= start || minutes < end
  return minutes >= start && minutes < end
}

/**
 * Fresh in-memory suppression state.
 *
 * Pure memory on purpose: a reload clears the counters, which is the honest
 * behaviour (we no longer know what was already reported).
 *
 * @returns {{sessions: Map<string, {reports: number[], lastMergeAt: number}>}} state
 */
export function createSuppressState() {
  return { sessions: new Map() }
}

/**
 * Per-session bookkeeping, created on demand.
 *
 * @param {any} state suppress state
 * @param {string} sessionId session id
 * @returns {{reports: number[], lastMergeAt: number}} record
 */
function recordOf(state, sessionId) {
  let rec = state.sessions.get(sessionId)
  if (!rec) {
    rec = { reports: [], lastMergeAt: 0 }
    state.sessions.set(sessionId, rec)
  }
  return rec
}

/**
 * Decide whether one finished turn should produce a report.
 *
 * @param {any} state suppress state
 * @param {object} input turn facts
 * @param {number} [input.durationMs] turn duration
 * @param {boolean} [input.durationKnown] false when the duration was never observed
 * @param {number} [input.toolCalls] tool calls made during the turn
 * @param {boolean} [input.hasText] whether the turn produced assistant text
 * @param {string} [input.status] dispatch status (done/failed/timeout)
 * @param {string} [input.kind] envelope kind (report/blocked/...)
 * @param {string} [input.sessionId] session id
 * @param {number} [input.turn] turn number (for the audit line)
 * @param {any} config resolved suppress config
 * @param {number} now epoch ms
 * @returns {{suppress: boolean, reason?: string, merge?: boolean}} verdict
 */
export function decideSuppress(state, input, config, now) {
  const cfg = config ?? DEFAULT_SUPPRESS_CONFIG
  const sessionId = String(input?.sessionId ?? '')
  const failed = input?.status === 'failed' || input?.kind === 'blocked'

  // 1. Nothing to say. Checked first because it is the most basic reason and
  //    the most common one in practice.
  if (input?.hasText === false) {
    return { suppress: true, merge: false, reason: SUPPRESS_REASONS.EMPTY_TURN }
  }

  // 2. Failures always surface. Suppressing a failure would hide exactly the
  //    thing the user needs to know, so this short-circuits before the
  //    "keep quiet" rules below.
  if (failed) return { suppress: false, merge: false }

  // 3. Short chit-chat: fast AND no tools. Either alone is not enough —
  //    a fast turn that ran a tool did real work.
  // 只有【观测到】时长时才套用这条规则。
  // 拿不到时长（插件在回合中途加载、事件重放）不等于回合短——
  // 没有证据就假设「短」会把该报的汇报静默吞掉。
  const duration = Number(input?.durationMs)
  const tools = Number(input?.toolCalls) || 0
  const durationKnown = input?.durationKnown !== false
  if (durationKnown && Number.isFinite(duration) && duration < cfg.shortTurnMs && tools === 0) {
    return { suppress: true, merge: false, reason: SUPPRESS_REASONS.SHORT_TURN }
  }

  // 4. Frequency cap. After `perSession10min` reports inside the window, later
  //    ones collapse into a single summary, and that summary itself is limited
  //    to one per window.
  const rec = recordOf(state, sessionId)
  const windowStart = now - RATE_WINDOW_MS
  rec.reports = rec.reports.filter((ts) => ts > windowStart)
  if (rec.reports.length >= cfg.perSession10min) {
    if (now - rec.lastMergeAt >= RATE_WINDOW_MS) {
      // 合并额度在这里就落账，而不是等调用方回传一个标记。
      // 否则并发决策会同时拿到 merge:true，各自产出一条汇总，
      // 「每窗口最多一条汇总」就失效了。
      rec.lastMergeAt = now
      return { suppress: false, merge: true }
    }
    return { suppress: true, merge: false, reason: SUPPRESS_REASONS.RATE_LIMITED }
  }

  // 5. Quiet hours: only failures get through (and they returned above).
  if (isQuietHour(now, cfg)) {
    return { suppress: true, merge: false, reason: SUPPRESS_REASONS.QUIET_HOURS }
  }

  return { suppress: false, merge: false }
}

/**
 * Record that a report was actually emitted for this session.
 *
 * Called by the caller after it decides to send (including merged summaries),
 * so the frequency cap reflects reality rather than intent.
 *
 * @param {any} state suppress state
 * @param {string} sessionId session id
 * @param {number} now epoch ms
 * @param {{merge?: boolean}} [options] set `merge` when emitting a summary
 * @returns {void}
 */
export function recordReport(state, sessionId, now, options = {}) {
  const rec = recordOf(state, sessionId)
  rec.reports.push(now)
  const windowStart = now - RATE_WINDOW_MS
  rec.reports = rec.reports.filter((ts) => ts > windowStart)
  if (options.merge === true) rec.lastMergeAt = now
}

/**
 * Clear one session's counters (used when a session is removed).
 *
 * @param {any} state suppress state
 * @param {string} sessionId session id
 * @returns {void}
 */
export function resetSession(state, sessionId) {
  state.sessions.delete(sessionId)
}
