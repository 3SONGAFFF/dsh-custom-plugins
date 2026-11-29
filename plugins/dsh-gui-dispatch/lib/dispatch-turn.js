export const DISPATCH_REQUEST_PREFIX = 'gui-dispatch-approved-'
export const RECEIPT_REQUEST_PREFIX = 'gui-dispatch-result-'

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
