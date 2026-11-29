/**
 * 多对话线队列 —— the outbound line pool.
 *
 * A "line" is a QUEUE SLOT, not a parallel channel. DSH still runs one turn at a
 * time in the target session; lines exist so that multiple callers do not block
 * each other waiting for their respective dispatches to be accepted.
 *
 * Semantics (see docs/多对话线队列语义.md):
 *   - acquire returns the LOWEST-INDEX idle line;
 *   - when every line is busy it reports `saturated` — it never queues, because
 *     an invisible queue makes timeouts unpredictable;
 *   - reducing the configured count never interrupts a busy line;
 *   - state is pure memory: a reload clears it, which avoids "ghost occupancy"
 *     left behind by a dead process.
 *
 * @module gui-dispatch/line-queue
 */

/** Window used for the saturation counter. */
export const SATURATION_WINDOW_MS = 5 * 60 * 1000

/**
 * @typedef {{
 *   busy: Map<string, Set<number>>,
 *   saturation: Map<string, number[]>,
 * }} LinePool
 *
 * @typedef {{total: number, busy: number, idle: number, saturatedLast5m: number}} LineUsage
 */

/**
 * Create an empty pool.
 *
 * @returns {LinePool} pool
 */
export function createLinePool() {
  return { busy: new Map(), saturation: new Map() }
}

/**
 * Busy-line set for one session (created on demand).
 *
 * @param {LinePool} pool pool
 * @param {string} sessionId session id
 * @returns {Set<number>} busy line indices
 */
function busySetOf(pool, sessionId) {
  let set = pool.busy.get(sessionId)
  if (!set) {
    set = new Set()
    pool.busy.set(sessionId, set)
  }
  return set
}

/**
 * Record one saturation event (used to tell "configured too few lines").
 *
 * @param {LinePool} pool pool
 * @param {string} sessionId session id
 * @param {number} [now] epoch ms
 * @returns {void}
 */
function noteSaturation(pool, sessionId, now = Date.now()) {
  let list = pool.saturation.get(sessionId)
  if (!list) {
    list = []
    pool.saturation.set(sessionId, list)
  }
  list.push(now)
  // 只保留窗口内的，避免数组无限增长。
  const cutoff = now - SATURATION_WINDOW_MS
  while (list.length > 0 && list[0] < cutoff) list.shift()
}

/**
 * Acquire the lowest-index idle line for a session.
 *
 * @param {LinePool} pool pool
 * @param {string} sessionId session id
 * @param {number} total configured line count (1..10)
 * @param {number} [now] epoch ms (for saturation bookkeeping)
 * @returns {{ok: true, line: number} | {ok: false, reason: 'saturated'}} outcome
 */
export function acquireLine(pool, sessionId, total, now = Date.now()) {
  const busy = busySetOf(pool, sessionId)
  const count = Number.isFinite(total) ? Math.max(1, Math.floor(total)) : 1

  for (let line = 0; line < count; line += 1) {
    if (!busy.has(line)) {
      busy.add(line)
      return { ok: true, line }
    }
  }

  noteSaturation(pool, sessionId, now)
  return { ok: false, reason: 'saturated' }
}

/**
 * Release a line. Releasing an unoccupied line is a no-op (idempotent), which
 * makes cleanup paths safe to call twice.
 *
 * @param {LinePool} pool pool
 * @param {string} sessionId session id
 * @param {number} line line index
 * @returns {void}
 */
export function releaseLine(pool, sessionId, line) {
  const busy = pool.busy.get(sessionId)
  if (!busy) return
  busy.delete(line)
  if (busy.size === 0) pool.busy.delete(sessionId)
}

/**
 * Snapshot of one session's line usage.
 *
 * `busy` counts ACTUAL occupancy, which may exceed `total` right after the
 * configured count was reduced — busy lines are never interrupted.
 *
 * @param {LinePool} pool pool
 * @param {string} sessionId session id
 * @param {number} total configured line count
 * @param {number} [now] epoch ms
 * @returns {LineUsage} usage
 */
export function lineUsageOf(pool, sessionId, total, now = Date.now()) {
  const busy = pool.busy.get(sessionId)
  const busyCount = busy ? busy.size : 0
  const configured = Number.isFinite(total) ? Math.max(1, Math.floor(total)) : 1

  const list = pool.saturation.get(sessionId) ?? []
  const cutoff = now - SATURATION_WINDOW_MS
  const recent = list.filter((ts) => ts >= cutoff).length

  return {
    total: configured,
    busy: busyCount,
    // 空闲数按配置减去实际占用，最小为 0（改小时可能已占超配）。
    idle: Math.max(0, configured - busyCount),
    saturatedLast5m: recent,
  }
}

/**
 * Clear all occupancy (plugin reload / tests).
 *
 * @param {LinePool} pool pool
 * @returns {void}
 */
export function resetLinePool(pool) {
  pool.busy.clear()
  pool.saturation.clear()
}
