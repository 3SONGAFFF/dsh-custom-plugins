/**
 * 汇报缓冲区 — level 1: the in-memory queue.
 *
 * Multiple sessions can finish at the same moment. Sending all of their reports
 * at once is what breaks the IM channel, and sending them in arrival order makes
 * the transcript incoherent. This module is the ordering/limiting layer:
 *
 *   - reports are ordered by COMPLETION time, not insertion time;
 *   - the queue is bounded, and overflow drops the OLDEST entry;
 *   - dropped entries are recorded so they can be audited, never silently lost.
 *
 * It holds no timers and performs no I/O, so every rule here is unit-testable.
 * Delivery (level 2) lives in the consumer.
 *
 * @module gui-dispatch/report-buffer
 */
import { DEFAULT_REPORT_BUFFER } from './core.js'

/** Minimum legal queue length. */
export const MIN_BUFFER_LENGTH = 1

/**
 * @typedef {{
 *   sessionId: string,
 *   sessionName?: string,
 *   reportTo?: string,
 *   finishedAt: number,
 *   summary: string,
 *   outboxPath?: string,
 *   text?: string,
 *   enqueuedAt: number,
 *   attempts: number,
 *   seq?: number,
 * }} ReportItem
 *
 * @typedef {{
 *   queue: ReportItem[],
 *   dropped: Array<ReportItem & {droppedAt: number, reason: string}>,
 *   maxLength: number,
 *   seq: number,
 * }} ReportBuffer
 */

/**
 * Create an empty buffer.
 *
 * @param {{maxLength?: number}} [params] tuning
 * @returns {ReportBuffer} fresh buffer
 */
export function createReportBuffer(params = {}) {
  // 给了数字就夹到 [MIN_BUFFER_LENGTH, ∞)：0 或负数不该静默升成默认值 100，
  // 用户显式写 0 的意思是「不要队列」，最接近的合法值是 1。
  const requested = Number(params.maxLength)
  const maxLength = Number.isFinite(requested)
    ? Math.max(MIN_BUFFER_LENGTH, Math.floor(requested))
    : DEFAULT_REPORT_BUFFER.maxLength
  return { queue: [], dropped: [], maxLength, seq: 0 }
}

/**
 * Current number of pending reports.
 *
 * @param {ReportBuffer} buf buffer
 * @returns {number} size
 */
export function bufferSize(buf) {
  return buf.queue.length
}

/**
 * Whether adding one more entry would overflow.
 *
 * @param {ReportBuffer} buf buffer
 * @returns {boolean} true when the next enqueue drops the oldest
 */
export function shouldDrop(buf) {
  return buf.queue.length >= buf.maxLength
}

/**
 * Order key: completion time, then insertion sequence for ties.
 *
 * A stable tie-break matters: two reports finishing in the same millisecond
 * must still keep the order in which they were produced.
 *
 * @param {ReportItem} item entry
 * @returns {number} sort key
 */
function orderKey(item) {
  return (item.finishedAt * 1000) + (item.seq ?? 0)
}

/**
 * Add one report.
 *
 * @param {ReportBuffer} buf buffer
 * @param {Omit<ReportItem, 'enqueuedAt'|'attempts'|'seq'>} report report payload
 * @returns {{accepted: boolean, dropped: ReportItem|null}} outcome
 */
export function enqueueReport(buf, report) {
  buf.seq += 1
  /** @type {ReportItem} */
  const item = {
    ...report,
    enqueuedAt: Date.now(),
    attempts: 0,
    seq: buf.seq,
  }

  let dropped = null
  if (buf.queue.length >= buf.maxLength) {
    // 保新弃旧：最新一条更贴近用户当下的关注点。
    const oldestIndex = findOldestIndex(buf.queue)
    const oldest = buf.queue.splice(oldestIndex, 1)[0]
    if (oldest) {
      dropped = oldest
      buf.dropped.push({ ...oldest, droppedAt: Date.now(), reason: 'overflow' })
    }
  }

  // 插入到正确位置，保持按完成时间有序。
  const insertAt = findInsertIndex(buf.queue, item)
  buf.queue.splice(insertAt, 0, item)

  return { accepted: true, dropped }
}

/**
 * Locate the insertion point that keeps `queue` ordered.
 *
 * @param {ReportItem[]} queue current queue
 * @param {ReportItem} item entry to insert
 * @returns {number} index
 */
function findInsertIndex(queue, item) {
  const key = orderKey(item)
  for (let i = 0; i < queue.length; i += 1) {
    if (orderKey(queue[i]) > key) return i
  }
  return queue.length
}

/**
 * Index of the entry that should be dropped first (oldest completion).
 *
 * @param {ReportItem[]} queue current queue
 * @returns {number} index
 */
function findOldestIndex(queue) {
  let oldest = 0
  for (let i = 1; i < queue.length; i += 1) {
    if (orderKey(queue[i]) < orderKey(queue[oldest])) oldest = i
  }
  return oldest
}

/**
 * Look at the next report without removing it.
 *
 * @param {ReportBuffer} buf buffer
 * @returns {ReportItem|null} head
 */
export function peekReport(buf) {
  return buf.queue[0] ?? null
}

/**
 * Remove and return the next report.
 *
 * @param {ReportBuffer} buf buffer
 * @returns {ReportItem|null} head
 */
export function dequeueReport(buf) {
  return buf.queue.shift() ?? null
}

/**
 * Remove and return everything, oldest first (used on shutdown/diagnostics).
 *
 * @param {ReportBuffer} buf buffer
 * @returns {ReportItem[]} remaining entries
 */
export function drainReportBuffer(buf) {
  const all = buf.queue.slice()
  buf.queue.length = 0
  return all
}
