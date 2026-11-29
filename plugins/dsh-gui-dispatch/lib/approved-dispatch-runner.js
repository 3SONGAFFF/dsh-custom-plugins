import { createTurnCapture, DISPATCH_REQUEST_PREFIX, RECEIPT_REQUEST_PREFIX } from './dispatch-turn.js'

/** @template T @param {AbortSignal} signal @param {() => T|Promise<T>} start */
export async function bounded(signal, start) {
  signal.throwIfAborted()
  let stop
  /** @type {Promise<never>} */
  const cancellation = new Promise((_resolve, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try { return await Promise.race([start(), cancellation]) } finally { signal.removeEventListener('abort', stop) }
}

/**
 * Runtime for the board. The Host adapter provides the verified native user
 * decision, live roster and queue transport; there is no caller-supplied token.
 * @param {{board: ReturnType<typeof import('./approved-dispatch-board.js').createDispatchBoard>, roster: (signal: AbortSignal) => Promise<{rows: import('./approved-dispatch-board.js').Roster}>, prompt: (request: {sessionId:string, requestId:string, mode:'queue', content:Array<{type:'text',text:string}>}, signal:AbortSignal) => Promise<{accepted:true}>, notice?: (item: import('./approved-dispatch-board.js').Order) => string, changed?: () => void, log?: (error: unknown) => void, waitMs?: number}} opts
 */
export function createApprovedDispatchRunner({ board, roster, prompt, notice, changed = () => {}, log = () => {}, waitMs = 180_000 }) {
  const owner = new AbortController()
  /** @type {Map<string, {capture: ReturnType<typeof createTurnCapture>, settle: (result: import('./dispatch-turn.js').TurnOutcome) => void}>} */
  const active = new Map()
  const reviewing = new Set()
  /** @type {Set<Promise<void>>} */
  const deliveries = new Set()

  function publish() {
    try { changed() } catch (error) { log(error) }
  }

  /** @param {string} id */
  async function deliver(id) {
    const scope = AbortSignal.any([owner.signal, AbortSignal.timeout(waitMs)])
    let to
    let ownsTarget = false
    let claimed = false
    let timer
    let onAbort
    try {
      const { rows } = await bounded(scope, () => roster(scope))
      scope.throwIfAborted()
      const draft = board.snapshot().orders.find((item) => item.id === id)
      if (!draft) return
      const item = board.claim(id, rows)
      to = item.to
      claimed = true
      if (active.has(item.to)) {
        board.finish(id, 'failed', '目标已有一张在途工单；本单未投递。')
        return
      }
      const requestId = DISPATCH_REQUEST_PREFIX + item.id
      /** @type {Promise<import('./dispatch-turn.js').TurnOutcome>} */
      const result = new Promise((settle) => {
        active.set(item.to, { capture: createTurnCapture(requestId, item.text), settle })
        ownsTarget = true
        onAbort = () => settle({ status: 'uncertain', text: '未观察到匹配的目标回合结束；不会自动重发。' })
        scope.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(onAbort, waitMs)
        timer.unref?.()
      })
      // No awaits between this final recheck and the Host admission call. Calling
      // prompt is the submission boundary; it does not mean task completion.
      if (!board.mayDeliver(id, rows)) {
        board.finish(id, 'failed', '派单前授权已被撤销。')
        return
      }
      const accepted = await bounded(scope, () => prompt({ sessionId: item.to, requestId, mode: 'queue', content: [{ type: 'text', text: item.text }] }, scope))
      if (accepted?.accepted !== true) throw new Error('missing admission acknowledgement')
      publish()
      const final = await result
      owner.signal.throwIfAborted()
      const closed = board.finish(id, final.status, final.text)
      publish()
      if (notice && closed.status === 'done' && !scope.aborted) {
        const latest = await bounded(scope, () => roster(scope))
        if (!scope.aborted && board.mayReturn(id, latest.rows)) {
          await bounded(scope, () => prompt({ sessionId: closed.from, requestId: RECEIPT_REQUEST_PREFIX + closed.id, mode: 'queue', content: [{ type: 'text', text: notice(closed) }] }, scope))
        }
      }
    } catch (error) {
      if (owner.signal.aborted) return
      const current = board.snapshot().orders.find((item) => item.id === id)
      if (claimed && current?.status === 'sending') {
        board.finish(id, 'uncertain', '宿主接收或完成状态待核对；不会自动重发。')
      } else if (!claimed && current?.status === 'approved') {
        board.failBeforeSubmission(id, '派单前会话目录不可用或授权已变更；本单未提交宿主。')
      }
      log(error)
    } finally {
      if (timer) clearTimeout(timer)
      if (onAbort) scope.removeEventListener('abort', onAbort)
      if (ownsTarget) active.delete(to)
      publish()
    }
  }

  return {
    observe(sessionId, event) {
      const pending = active.get(sessionId)
      if (!pending) return
      const result = pending.capture.observe(event)
      if (result) pending.settle(result)
    },
    /** Ask the Host answerer from the live originating turn, never via HTTP. */
    async review(id, from, signal, ask) {
      const scope = AbortSignal.any([owner.signal, signal])
      scope.throwIfAborted()
      const item = board.snapshot().orders.find((entry) => entry.id === id && entry.from === from)
      if (!item || item.status !== 'draft' || reviewing.has(id)) {
        throw Object.assign(new Error('该工单不属于此会话、已处理或正在等待放行。'), { code: 'board/state' })
      }
      reviewing.add(id)
      try {
        const now = await bounded(scope, () => roster(scope))
        scope.throwIfAborted()
        board.assertReviewable(id, now.rows)
        const answer = await bounded(scope, () => ask(item, now.rows, scope))
        scope.throwIfAborted()
        if (answer !== 'allowed-once') {
          const latest = board.snapshot().orders.find((entry) => entry.id === id)
          if (latest?.status === 'draft') board.reject(id)
          return 'rejected'
        }
        scope.throwIfAborted()
        const refreshed = await bounded(scope, () => roster(scope))
        scope.throwIfAborted()
        board.approve(id, item.fingerprint, refreshed.rows)
        // The caller never awaits the recipient's execution. The owning effect
        // nevertheless drains state writers before it can be reloaded.
        const job = deliver(id).catch(log).finally(() => deliveries.delete(job))
        deliveries.add(job)
        return 'approved'
      } finally {
        reviewing.delete(id)
        publish()
      }
    },
    async dispose() {
      owner.abort()
      await Promise.allSettled([...deliveries])
    },
  }
}
