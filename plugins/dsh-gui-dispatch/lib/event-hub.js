/**
 * SSE event hub —— 推送「会话集合变了」给控制台。
 *
 * 为什么需要：别的会话在别处被归档/删除后，控制台里的残留行会一直留着，
 * 直到用户手动刷新。轮询能做到，但每 30 秒才一次；SSE 让它几秒内消失。
 *
 * 三条纪律：
 *  1 断开必须摘订阅 —— 否则订阅者会无限增长，每个还带一条心跳定时器；
 *  2 订阅数有上限 —— 一个泄漏的客户端不该把宿主拖死；
 *  3 定时器只在有订阅者时存在 —— 空转的 interval 是纯泄漏。
 *
 * @module gui-dispatch/event-hub
 */

/** 默认最多同时存在的订阅者。 */
export const MAX_SUBSCRIBERS = 50

/** 默认心跳间隔：15 秒。 */
export const HEARTBEAT_MS = 15000

/** 浏览器重连间隔（首包发给客户端）。 */
export const RETRY_MS = 3000

/**
 * 创建一个事件中心。
 *
 * @param {{maxSubscribers?: number, heartbeatMs?: number, setIntervalFn?: Function, clearIntervalFn?: Function}} [options] tuning
 * @returns {{
 *   subscribe: (res: any, req?: any) => boolean,
 *   broadcast: (event: string, data: any) => number,
 *   heartbeat: () => void,
 *   size: () => number,
 *   closeAll: () => void,
 * }} hub
 */
export function createEventHub(options = {}) {
  const maxSubscribers = Number.isFinite(options.maxSubscribers) ? Number(options.maxSubscribers) : MAX_SUBSCRIBERS
  const heartbeatMs = Number.isFinite(options.heartbeatMs) ? Number(options.heartbeatMs) : HEARTBEAT_MS
  const setIntervalFn = options.setIntervalFn || ((fn, ms) => setInterval(fn, ms))
  const clearIntervalFn = options.clearIntervalFn || ((id) => clearInterval(id))

  /** @type {Set<any>} */
  const subscribers = new Set()
  /** @type {any} */
  let timer = null

  /** Stop the heartbeat when nobody is listening. */
  function stopTimerIfIdle() {
    if (subscribers.size === 0 && timer !== null) {
      clearIntervalFn(timer)
      timer = null
    }
  }

  /** Write one SSE frame to every subscriber, dropping the dead ones. */
  function writeAll(chunk) {
    let delivered = 0
    for (const res of [...subscribers]) {
      try {
        res.write(chunk)
        delivered += 1
      } catch {
        subscribers.delete(res)
      }
    }
    stopTimerIfIdle()
    return delivered
  }

  /**
   * Register one SSE response.
   *
   * @param {any} res Node response
   * @param {any} [req] Node request（可选：同时监听它的 close）
   * @returns {boolean} whether the subscription was accepted
   */
  function subscribe(res, req) {
    if (!res || typeof res.write !== 'function') return false
    if (subscribers.size >= maxSubscribers) return false

    try {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      // First frame must be the reconnect hint, before any event.
      res.write('retry: ' + RETRY_MS + '\n\n')
    } catch {
      return false
    }

    subscribers.add(res)

    // Cleanup on either side of the connection closing.
    const drop = () => {
      subscribers.delete(res)
      stopTimerIfIdle()
    }
    if (typeof res.on === 'function') {
      res.on('close', drop)
      res.on('finish', drop)
      res.on('error', drop)
    }
    // 客户端中途断开时 Node 可能只在 request 上触发 close。
    if (req && typeof req.on === 'function') {
      req.on('close', drop)
      req.on('aborted', drop)
    }

    if (heartbeatMs > 0 && timer === null) {
      timer = setIntervalFn(() => heartbeat(), heartbeatMs)
      // Never keep the process alive just for a heartbeat.
      if (timer && typeof timer.unref === 'function') timer.unref()
    }

    return true
  }

  /**
   * Broadcast one named event.
   *
   * @param {string} event event name
   * @param {any} data payload (JSON encoded)
   * @returns {number} how many subscribers received it
   */
  function broadcast(event, data) {
    if (subscribers.size === 0) return 0
    return writeAll('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
  }

  /** Send one comment line to keep proxies from closing the stream. */
  function heartbeat() {
    if (subscribers.size === 0) return
    writeAll(': ping\n\n')
  }

  /** Drop every subscriber (plugin dispose). */
  function closeAll() {
    for (const res of [...subscribers]) {
      try { res.end() } catch { /* already gone */ }
    }
    subscribers.clear()
    stopTimerIfIdle()
  }

  return {
    subscribe,
    broadcast,
    heartbeat,
    size: () => subscribers.size,
    closeAll,
  }
}

/**
 * Compare two session-id sets.
 *
 * @param {Set<string>} before previous snapshot
 * @param {Set<string>} after current snapshot
 * @returns {{added: string[], removed: string[], changed: boolean}} diff
 */
export function diffSessionIds(before, after) {
  const added = []
  const removed = []
  for (const id of after) if (!before.has(id)) added.push(id)
  for (const id of before) if (!after.has(id)) removed.push(id)
  return { added, removed, changed: added.length > 0 || removed.length > 0 }
}

/**
 * Pull session ids out of `sessionPersistence.list()` elements.
 *
 * Handles both shapes the host produces: `{ header: { id } }` and flat `{ id }`.
 * Elements that carry neither are skipped — same rule the reportTo validator uses.
 *
 * @param {unknown} elements list output
 * @returns {Set<string>} ids
 */
export function collectSessionIds(elements) {
  const ids = new Set()
  if (!Array.isArray(elements)) return ids
  for (const element of elements) {
    if (!element || typeof element !== 'object') continue
    const record = /** @type {any} */ (element)
    const nested = record.header
    if (nested && typeof nested === 'object' && typeof nested.id === 'string' && nested.id !== '') {
      ids.add(nested.id)
      continue
    }
    if (typeof record.id === 'string' && record.id !== '') ids.add(record.id)
  }
  return ids
}
