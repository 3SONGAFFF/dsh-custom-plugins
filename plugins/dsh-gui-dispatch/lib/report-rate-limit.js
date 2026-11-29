/**
 * 汇报缓冲区 — adaptive rate limiting.
 *
 * Feishu publishes no fixed rate limit: it varies by tenant, chat size and API.
 * Hard-coding 1.2s was therefore wrong in both directions (too slow when healthy,
 * too fast when throttled). This module learns:
 *
 *   healthy      -> slowly lower the gap back toward the initial value
 *   throttled    -> raise the gap exponentially
 *   learned value persisted, so a restart does not relearn the hard way
 *
 * The grown value is clamped so it never compounds with the gateway's own
 * retry table (`SEND_RETRY_DELAYS_MS = [0, 1, 3, 8, 20]s`, 5s of which is already
 * covered by the delivery layer below us). Two naive exponential ladders stacked
 * become "a wait that never ends", which the audit warned about.
 *
 * @module gui-dispatch/report-rate-limit
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Feishu throttling codes (from dsh-im-connect/lib/channels/feishu.js). */
export const FEISHU_THROTTLE_CODES = new Set([230020, 11232, 99991400])

/** The gateway's own retry ladder — kept in sync deliberately, see module doc. */
export const GATEWAY_RETRY_DELAYS_MS = [0, 1000, 3000, 8000, 20000]

/** Where we start, and the floor we relax back to. */
export const INITIAL_INTERVAL_MS = 1200
export const MIN_INTERVAL_MS = 1200

/**
 * Ceiling: the gateway's last two rungs plus one base interval.
 *
 * That is ~29s — long enough to genuinely back off, short enough that the two
 * layers cannot multiply into minutes.
 */
export const MAX_INTERVAL_MS =
  GATEWAY_RETRY_DELAYS_MS[GATEWAY_RETRY_DELAYS_MS.length - 1]
  + GATEWAY_RETRY_DELAYS_MS[GATEWAY_RETRY_DELAYS_MS.length - 2]
  + INITIAL_INTERVAL_MS // 尾两档 + 一个基础间隔 ≈ 29s

/** Successful sends needed before easing the interval down one step. */
export const SUCCESSES_BEFORE_RELAX = 10

/** Multiplier applied per throttling event. */
export const THROTTLE_GROWTH = 1.6

/**
 * @typedef {{intervalMs: number, successes: number, file: string|null}} RateLimiter
 */

/**
 * Create a limiter, optionally bound to a persistence file.
 *
 * @param {{file?: string|null, intervalMs?: number}} [params] wiring
 * @returns {RateLimiter} limiter
 */
export function createRateLimiter(params = {}) {
  const requested = Number(params.intervalMs)
  const intervalMs = Number.isFinite(requested)
    ? clamp(requested)
    : INITIAL_INTERVAL_MS
  return { intervalMs, successes: 0, file: params.file ?? null }
}

/**
 * Clamp an interval into the legal band.
 *
 * @param {number} ms raw value
 * @returns {number} clamped value
 */
function clamp(ms) {
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(ms)))
}

/**
 * Current gap to honour before the next send.
 *
 * @param {RateLimiter} limiter limiter
 * @returns {number} milliseconds
 */
export function currentInterval(limiter) {
  return limiter.intervalMs
}

/**
 * Whether an error means "you are being throttled".
 *
 * @param {any} error thrown error or a plain `{status, code}` shape
 * @returns {boolean} true when throttled
 */
export function isThrottleError(error) {
  if (!error || typeof error !== 'object') return false
  const raw = /** @type {any} */ (error)
  // 直接以码判断：SDK 常把业务码放在 error.code
  if (FEISHU_THROTTLE_CODES.has(Number(raw.code))) return true
  const status = Number(raw.status ?? raw.statusCode ?? raw?.response?.status)
  if (status === 429) return true
  // 旧接口用 400 表示限流，但只有配合限流码才算
  if (status === 400 && FEISHU_THROTTLE_CODES.has(Number(raw?.response?.data?.code))) return true
  if (FEISHU_THROTTLE_CODES.has(Number(raw?.response?.data?.code))) return true
  return false
}

/**
 * Record one throttling event: raise the gap exponentially.
 *
 * @param {RateLimiter} limiter limiter
 * @returns {number} new interval
 */
export function onThrottled(limiter) {
  limiter.successes = 0
  limiter.intervalMs = clamp(limiter.intervalMs * THROTTLE_GROWTH)
  return limiter.intervalMs
}

/**
 * Record one successful send; ease the gap down after a run of successes.
 *
 * Deliberately slow: one step per {@link SUCCESSES_BEFORE_RELAX} successes, and
 * each step only closes part of the remaining distance. Rocketing back to 1.2s
 * after two good sends just re-triggers throttling.
 *
 * @param {RateLimiter} limiter limiter
 * @returns {number} current interval
 */
export function onSuccess(limiter) {
  limiter.successes += 1
  if (limiter.successes < SUCCESSES_BEFORE_RELAX) return limiter.intervalMs

  limiter.successes = 0
  if (limiter.intervalMs > MIN_INTERVAL_MS) {
    // 每次只补 25% 的差，越接近下限越慢。
    const gap = limiter.intervalMs - MIN_INTERVAL_MS
    limiter.intervalMs = clamp(limiter.intervalMs - Math.max(1, Math.floor(gap * 0.25)))
  }
  return limiter.intervalMs
}

/**
 * Persist the learned interval (atomic replace).
 *
 * @param {RateLimiter} limiter limiter
 * @returns {boolean} whether anything was written
 */
export function saveLearned(limiter) {
  if (!limiter.file) return false
  try {
    mkdirSync(dirname(limiter.file), { recursive: true })
    const tmp = limiter.file + '.tmp'
    writeFileSync(tmp, JSON.stringify({ intervalMs: limiter.intervalMs, at: Date.now() }, null, 2), 'utf8')
    renameSync(tmp, limiter.file)
    return true
  } catch {
    return false
  }
}

/**
 * Load a previously learned interval.
 *
 * @param {RateLimiter} limiter limiter
 * @returns {boolean} whether a value was applied
 */
export function loadLearned(limiter) {
  if (!limiter.file || !existsSync(limiter.file)) return false
  try {
    const raw = JSON.parse(readFileSync(limiter.file, 'utf8'))
    const value = Number(raw?.intervalMs)
    if (!Number.isFinite(value)) return false
    limiter.intervalMs = clamp(value)
    return true
  } catch {
    // 损坏就回退初始值，不阻断投递。
    limiter.intervalMs = INITIAL_INTERVAL_MS
    return false
  }
}
