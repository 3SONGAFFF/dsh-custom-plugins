/**
 * 汇报缓冲区 — level 2: the serial consumer.
 *
 * One consumer drains the queue, one report at a time:
 *
 *   - strictly serial: at most one send in flight, ever;
 *   - retries with growing backoff, then gives up and moves on (a permanently
 *     failing report must not block the ones behind it);
 *   - a minimum interval between successful sends keeps the IM channel healthy;
 *   - every drop and every final failure surfaces in the run report so the
 *     caller can audit it instead of losing it silently.
 *
 * No timers of its own: the host drives it. `sleep` is injectable so tests do
 * not wait in real time.
 *
 * @module gui-dispatch/report-consumer
 */
import {
  peekPersistent,
  ackPersistent,
  persistentSize,
  recoverPersistent,
} from './report-buffer-persist.js'
import { currentInterval, isThrottleError, onThrottled, onSuccess, saveLearned } from './report-rate-limit.js'
import { isUnconfirmed, moveToUnconfirmed } from './report-unconfirmed.js'

/**
 * @typedef {{ok: boolean, reason?: string, throttled?: boolean, unknown?: boolean}} SendResult
 * @typedef {{
 *   buffer: any,
 *   send: (item: any) => Promise<SendResult>,
 *   sleep?: (ms: number) => Promise<void>,
 *   minIntervalMs?: number,
 *   maxRetries?: number,
 *   backoffMs?: number,
 *   timeoutMs?: number,
 *   limiter?: any,
 *   unconfirmed?: any,
 * }} ConsumerOptions
 *
 * @typedef {{
 *   failed: Array<any>,
 *   dropped: Array<any>,
 *   sent: number,
 *   unknown?: any[],
 *   unconfirmedSkipped?: any[],
 *   intervalMs?: number,
 *   skipped?: string,
 * }} RunReport
 */

/** Default real-time sleep. */
const realSleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Wrap a promise with a timeout.
 *
 * @param {Promise<any>} promise work to bound
 * @param {number} ms budget
 * @returns {Promise<SendResult>} outcome
 */
async function withTimeout(promise, ms) {
  if (!Number.isFinite(ms) || ms <= 0) return promise
  let timer = null
  const timeout = new Promise((resolve) => {
    // 超时是「结果未知」而不是「明确失败」：请求可能已经送达。
    timer = setTimeout(() => resolve({ ok: false, unknown: true, reason: 'timeout after ' + ms + 'ms' }), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Create a consumer bound to one buffer.
 *
 * The consumer keeps its own failure/drop journal, cleared at the start of each
 * run so a caller draining periodically does not see the same failure twice.
 *
 * @param {ConsumerOptions} options wiring
 * @returns {any} consumer
 */
export function createReportConsumer(options) {
  const sleep = options.sleep ?? realSleep
  return {
    buffer: options.buffer,
    send: options.send,
    sleep,
    /** 自适应限流器（由调用方注入，便于持久化学习值）。 */
    limiter: options.limiter,
    /** 互斥：同一时刻只允许一轮排空，防止定时器重叠导致重复投递。 */
    running: false,
    /** 待确认区（可选）。给了才启用「未知结果进待确认」的能力。 */
    unconfirmed: options.unconfirmed ?? null,
    minIntervalMs: Number.isFinite(options.minIntervalMs) ? Number(options.minIntervalMs) : 1200,
    maxRetries: Number.isFinite(options.maxRetries) ? Number(options.maxRetries) : 2,
    backoffMs: Number.isFinite(options.backoffMs) ? Number(options.backoffMs) : 1000,
    timeoutMs: Number.isFinite(options.timeoutMs) ? Number(options.timeoutMs) : 30000,
    /** @type {Array<any>} */
    failed: [],
    /** @type {Array<any>} */
    dropped: [],
    /** 结果未知、已移入待确认区的条目。 */
    /** @type {Array<any>} */
    unknown: [],
    /** 因已在待确认区而跳过的条目（防重复）。 */
    /** @type {Array<any>} */
    unconfirmedSkipped: [],
  }
}

/**
 * Attempt one report with retries and backoff.
 *
 * @param {any} consumer consumer
 * @param {any} item report
 * @returns {Promise<SendResult>} final outcome
 */
/**
 * Whether an error means the delivery outcome is UNKNOWN.
 *
 * Unknown = the request may already have reached the recipient: timeouts,
 * network drops, connection resets. Retrying those sends the same report twice,
 * which is worse than missing it — the user gets spammed.
 *
 * Deliberately NOT unknown (safe to retry): throttling codes and explicit
 * rejections, where the platform told us it did NOT accept the message.
 *
 * @param {any} error thrown error
 * @returns {boolean} true when the outcome is unknown
 */
function isUnknownOutcome(error) {
  if (!error || typeof error !== 'object') return false
  // 限流：平台明确没受理，可以安全重试
  if (isThrottleError(error)) return false
  const code = String(error.code ?? error.errno ?? '').toUpperCase()
  const message = String(error.message ?? '').toLowerCase()
  if (/ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|ENETUNREACH|EAI_AGAIN/.test(code)) return true
  if (/timeout|timed out|aborted|socket hang up|network|connection (reset|closed)/.test(message)) return true
  return false
}

async function deliverWithRetry(consumer, item) {
  let lastReason = 'unknown'
  const attempts = consumer.maxRetries + 1

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    item.attempts = attempt + 1
    try {
      const outcome = /** @type {SendResult} */ (await withTimeout(
        Promise.resolve().then(() => consumer.send(item)),
        consumer.timeoutMs,
      ))
      if (outcome && outcome.ok === true) return { ok: true }

      // 【关键】超时 = 结果未知，请求可能已经送达。
      // 立刻返回，不在循环里重试 —— 重试就是重复推送。
      if (outcome && outcome.unknown === true) {
        return { ok: false, unknown: true, reason: String(outcome.reason || 'timeout') }
      }

      lastReason = String((outcome && outcome.reason) || 'send returned not-ok')
      // 限流：抬高全局间隔，让后续所有汇报都放慢，而不只是这一条重试。
      if (outcome && outcome.throttled === true) {
        onThrottled(consumer.limiter)
        saveLearned(consumer.limiter)
      }
    } catch (error) {
      lastReason = String((error && error.message) || error)

      // 【关键】网络错误/连接中断也是结果未知，同样不重试。
      if (isUnknownOutcome(error)) {
        return { ok: false, unknown: true, reason: lastReason }
      }

      if (isThrottleError(error)) {
        onThrottled(consumer.limiter)
        saveLearned(consumer.limiter)
      }
    }

    // 最后一次失败后不再退避等待。
    if (attempt < attempts - 1) {
      // 指数退避：1000, 2000, 4000…
      await consumer.sleep((consumer.backoffMs * Math.pow(2, attempt)))
    }
  }

  // 走到这里的一定是「明确失败」（未知结果已在上面的分支提前返回）。
  return { ok: false, reason: lastReason }
}

/**
 * Drain the persistent queue once.
 *
 * Contract with the audit's requirements:
 *   - the queue is the jsonl file on disk, not memory;
 *   - an entry is removed ONLY after delivery succeeded (ackPersistent);
 *   - the gap between sends is learned (report-rate-limit), not hard-coded;
 *   - a throttling error raises the gap and counts as a retry, so our backoff
 *     and the gateway's own [0,1,3,8,20] ladder do not multiply into minutes.
 *
 * @param {any} consumer consumer (see createReportConsumer)
 * @returns {Promise<RunReport>} run summary
 */
export async function runConsumerOnce(consumer) {
  // 【关键】互斥保护。
  // 定时器每 2 秒触发一次，而一次投递可能超过 2 秒（prompt 注入要等目标回合）。
  // 没有互斥时，后一轮会在前一轮 ack 之前重新取到同一条，导致重复投递。
  // 这正是「同一条汇报每 2 秒重发一次」的直接原因。
  if (consumer.running === true) {
    return {
      sent: 0, failed: [], unknown: [], unconfirmedSkipped: [], dropped: [],
      intervalMs: currentInterval(consumer.limiter),
      skipped: "already-running",
    }
  }
  consumer.running = true
  try {
    return await drainOnce(consumer)
  } finally {
    consumer.running = false
  }
}

/**
 * The actual drain body, called under the mutex.
 *
 * @param {any} consumer consumer
 * @returns {Promise<RunReport>} run summary
 */
async function drainOnce(consumer) {
  consumer.failed.length = 0
  consumer.dropped.length = 0
  consumer.unknown.length = 0
  consumer.unconfirmedSkipped.length = 0

  const buf = consumer.buffer
  // 重启后第一条任务就是恢复：把 jsonl 里未确认的条目读回内存队列。
  // 这是「持久化」真正生效的地方 —— 不恢复等于没落盘。
  if (persistentSize(buf) === 0) {
    recoverPersistent(buf)
  }
  if (buf && Array.isArray(buf.dropped) && buf.dropped.length > 0) {
    consumer.dropped.push(...buf.dropped.splice(0, buf.dropped.length))
  }

  let sent = 0
  let firstInRun = true

  while (persistentSize(buf) > 0) {
    const item = peekPersistent(buf)
    if (!item) break

    // 条与条之间的间隔：由自适应限流器决定，第一条不必等。
    if (!firstInRun) {
      const gap = currentInterval(consumer.limiter)
      if (gap > 0) await consumer.sleep(gap)
    }
    firstInRun = false

    // 【投递之前】先查本地记录：已在待确认区的条目，上一次尝试可能已经
    // 到了，再发一次就是重复送达。这一步必须在 send 之前。
    if (consumer.unconfirmed && isUnconfirmed(consumer.unconfirmed, item.id)) {
      ackPersistent(buf, item)
      consumer.unconfirmedSkipped.push(item)
      continue
    }

    const outcome = await deliverWithRetry(consumer, item)

    if (outcome.ok) {
      // 投递成功才从盘上删除。
      ackPersistent(buf, item)
      onSuccess(consumer.limiter)
      saveLearned(consumer.limiter)
      sent += 1
    } else if (outcome.unknown === true && consumer.unconfirmed) {
      // 结果未知（超时等）：可能已经送达，不能当失败重试。
      // 移入待确认区，由人或后续确认流程处理。
      moveToUnconfirmed(consumer.unconfirmed, { ...item, reason: outcome.reason })
      ackPersistent(buf, item)
      consumer.unknown.push({ ...item, reason: outcome.reason })
    } else {
      // 明确失败：出队并记录，避免每轮都重试同一条永远失败的汇报。
      ackPersistent(buf, item)
      consumer.failed.push({ ...item, reason: outcome.reason })
    }
  }

  return {
    sent,
    failed: consumer.failed.slice(),
    unknown: consumer.unknown.slice(),
    unconfirmedSkipped: consumer.unconfirmedSkipped.slice(),
    dropped: consumer.dropped.slice(),
    intervalMs: currentInterval(consumer.limiter),
  }
}

/**
 * Record reports that were lost when the plugin reloaded.
 *
 * Kept even though the queue is now persistent: recovery handles the normal
 * case, but a manually deleted or corrupted queue file still loses entries, and
 * those must leave a trace. **Never resend automatically** — a duplicate
 * announcement is worse than a missed one, and the audit record carries enough
 * detail (sessionId / reportTo / summary / attempts) to resend by hand.
 *
 * @param {{leftover: any[], record: (entry: any) => void, send?: (item: any) => any}} params wiring
 * @returns {{unknown: number}} how many were recorded
 */
export function recordUnknownOnStartup(params) {
  const leftover = Array.isArray(params.leftover) ? params.leftover : []
  for (const item of leftover) {
    params.record({
      action: 'report-unknown',
      sessionId: item.sessionId ?? null,
      sessionName: item.sessionName ?? null,
      reportTo: item.reportTo ?? null,
      finishedAt: item.finishedAt ?? null,
      enqueuedAt: item.enqueuedAt ?? null,
      summary: item.summary ?? '',
      attempts: item.attempts ?? 0,
      reason: 'plugin-reloaded-before-delivery',
    })
  }
  void params.send
  return { unknown: leftover.length }
}
