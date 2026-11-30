export const DISPATCH_REQUEST_PREFIX = 'gui-dispatch-approved-'
export const RECEIPT_REQUEST_PREFIX = 'gui-dispatch-result-'

const MAX_ACTIVE_ORIGINS = 2_048

/** Track only current observed native turns; no transcript scans or retained
 * history. Unknown/overflow origins fail closed until a fresh turn starts. */
export function createDispatchOriginTracker() {
  /** @type {Map<string, {turn:number, user:boolean, forwarded:boolean}>} */
  const active = new Map()
  return {
    /** @param {string} sessionId */
    observe(sessionId, event) {
      if (event?.type === 'turn/start') {
        active.delete(sessionId)
        if (Number.isSafeInteger(event.data?.turn) && active.size < MAX_ACTIVE_ORIGINS) {
          active.set(sessionId, { turn: event.data.turn, user: false, forwarded: false })
        }
        return
      }
      const current = active.get(sessionId)
      if (!current) return
      if (event?.type === 'turn/end' && event.data?.turn === current.turn) {
        active.delete(sessionId)
      } else if (event?.type === 'user/message') {
        const source = event.data?.source
        const requestId = source?.rpcId
        current.forwarded ||= typeof requestId === 'string' && (requestId.startsWith(DISPATCH_REQUEST_PREFIX) || requestId.startsWith(RECEIPT_REQUEST_PREFIX))
        current.user ||= source?.kind === 'user'
      }
    },
    /** @param {string} sessionId */
    forget(sessionId) { active.delete(sessionId) },
    /** @param {string} sessionId */
    permits(sessionId) {
      const current = active.get(sessionId)
      return current?.user === true && !current.forwarded
    },
    clear() { active.clear() },
  }
}

/** @typedef {{status: 'done'|'failed'|'uncertain', text: string}} TurnOutcome */

/**
 * Consume events for one target session only. No fallback to latest output:
 * a mixed turn could expose the answer to a different user's input.
 * @param {string} rpcId
 * @param {string} approvedText
 */
export function createTurnCapture(rpcId, approvedText) {
  /** @type {number|null} */
  let turn = null
  let seen = false
  let mixed = false
  let modified = false
  let other = false
  let text = ''
  return {
    /** @returns {TurnOutcome|undefined} */
    observe(event) {
      if (event?.type === 'turn/start' && Number.isInteger(event.data?.turn)) {
        turn = event.data.turn
        seen = mixed = modified = other = false
        text = ''
      } else if (turn === null) {
        return
      } else if (event?.type === 'user/message') {
        const source = event.data?.source
        if (source?.kind === 'runtime-context') return
        // Ignore only the host-recorded OpenViking recall event, not text
        // that looks like recall or any event carrying a submission anchor.
        if (source?.kind === 'plugin:openviking-memory' && source.plugin === 'openviking-memory' &&
            source.form === 'recall' && !Object.hasOwn(source, 'rpcId')) return
        if (source?.rpcId === rpcId) {
          mixed ||= other || seen
          seen = true
          const content = event.data?.content
          modified ||= source?.kind !== 'user' || !Array.isArray(content) || content.length !== 1
            || content[0]?.type !== 'text' || content[0]?.text !== approvedText
        } else {
          other = true
          mixed ||= seen
        }
      } else if (event?.type === 'assistant/message' && seen && event.data?.turn === turn && !event.data.interrupted) {
        const content = event.data.message?.content
        if (Array.isArray(content)) {
          const current = content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n').slice(0, 4_000)
          if (current) text = current
        }
      } else if (event?.type === 'turn/end' && event.data?.turn === turn) {
        turn = null
        if (!seen) return
        if (mixed || modified) return { status: 'uncertain', text: '目标回合包含其他输入，或入队正文已被修改；未摘取结果。' }
        if (event.data?.reason?.kind !== 'completed') return { status: 'failed', text: '目标回合未正常完成。' }
        return { status: 'done', text }
      }
    },
  }
}
