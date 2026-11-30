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

  /** @typedef {{status:'submitted'|'failed'|'uncertain', submitted:boolean|null}} Admission */
  /** @param {string} id @param {{item:import('./approved-dispatch-board.js').Order, rows:import('./approved-dispatch-board.js').Roster, signal:AbortSignal, settle:(status:Admission)=>void}} [direct] */
  async function deliver(id, direct) {
    const scope = AbortSignal.any([owner.signal, AbortSignal.timeout(waitMs)])
    let to
    let ownsTarget = false
    let claimed = Boolean(direct)
    let attempted = false
    let timer
    let onAbort
    try {
      const rows = direct ? direct.rows : (await bounded(scope, () => roster(scope))).rows
      const admission = direct ? AbortSignal.any([scope, direct.signal]) : scope
      admission.throwIfAborted()
      const item = direct?.item ?? board.claim(id, rows)
      to = item.to
      claimed = true
      if (active.has(item.to) || (direct && rows.get(item.to)?.running === true)) {
        board.finish(id, 'failed', '目标正在运行或已有在途工单；本单未投递。')
        direct?.settle({ status: 'failed', submitted: false })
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
        direct?.settle({ status: 'failed', submitted: false })
        return
      }
      const accepted = await bounded(admission, () => {
        attempted = true
        return prompt({ sessionId: item.to, requestId, mode: 'queue', content: [{ type: 'text', text: item.text }] }, admission)
      })
      if (accepted?.accepted !== true) throw new Error('missing admission acknowledgement')
      direct?.settle({ status: 'submitted', submitted: true })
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
        board.finish(id, attempted ? 'uncertain' : 'failed', attempted
          ? '宿主接收或完成状态待核对；不会自动重发。' : '派单前校验未通过；本单未提交宿主。')
      } else if (!claimed && current?.status === 'approved') {
        board.failBeforeSubmission(id, '派单前会话目录不可用或授权已变更；本单未提交宿主。')
      }
      log(error)
    } finally {
      if (timer) clearTimeout(timer)
      if (onAbort) scope.removeEventListener('abort', onAbort)
      if (ownsTarget) active.delete(to)
      direct?.settle(attempted ? { status: 'uncertain', submitted: null } : { status: 'failed', submitted: false })
      publish()
    }
  }

  /** @param {Promise<void>} delivery */
  function track(delivery) {
    const job = delivery.catch(log).finally(() => deliveries.delete(job))
    deliveries.add(job)
  }

  return {
    /** Wait only for explicit admission, not for recipient completion. @param {{from:string,to:string,text:string}} input @param {AbortSignal} signal @param {() => void} checkDirect */
    async send(input, signal, checkDirect) {
      const scope = AbortSignal.any([owner.signal, signal])
      const { rows } = await bounded(scope, () => roster(scope))
      scope.throwIfAborted()
      const item = board.prepareSend(input, rows, checkDirect)
      if (item.status === 'draft') {
        publish()
        return { id: item.id, status: 'draft', submitted: false }
      }
      /** @type {Admission} */
      const admission = await new Promise((settle) => track(deliver(item.id, { item, rows, signal: scope, settle })))
      return { id: item.id, ...admission }
    },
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
        track(deliver(id))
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
