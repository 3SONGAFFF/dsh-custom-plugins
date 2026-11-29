import { createHash, randomUUID } from 'node:crypto'

/** @typedef {{ workspaceId: string|null, archived?: boolean }} Endpoint */
/** @typedef {ReadonlyMap<string, Endpoint>} Roster */
/** @typedef {{id: string, from: string, to: string, fromWorkspace: string|null, toWorkspace: string|null}} Grant */
/** @typedef {'draft'|'approved'|'revoked'|'rejected'|'sending'|'done'|'failed'|'uncertain'} OrderStatus */
/** @typedef {{id: string, edgeId: string, fingerprint: string, from: string, to: string, text: string, status: OrderStatus, createdAt: number, updatedAt: number, result?: string}} Order */
/** @typedef {{version: 1, global: string|null, workspaceLeads: Array<{workspaceId:string, sessionId:string}>, edges: Grant[], orders: Order[]}} Board */
const MAX_ORDERS = 500
const MAX_TEXT = 2_000 // Native approval embeds the whole order, never a truncated preview.
const MAX_RESULT = 4_000

function failure(code, message) {
  throw Object.assign(new Error(message), { code: 'board/' + code })
}

/**
 * The policy store is separate from the old address book. A role never implies
 * a grant. An approved order captures an immutable instruction, exact sender
 * and target, workspace bindings, and one grant generation. No restart replay.
 * @param {{load: () => Board|undefined, save: (state: Board) => void, now?: () => number, makeId?: () => string}} options
 */
export function createDispatchBoard({ load, save, now = Date.now, makeId = randomUUID }) {
  /** @type {Board} */
  let state = load()
  if (state === undefined) state = { version: 1, global: null, workspaceLeads: [], edges: [], orders: [] }
  if (!state || state.version !== 1 || !Array.isArray(state.edges) || !Array.isArray(state.orders) || !Array.isArray(state.workspaceLeads)) {
    failure('format', '工单文件格式不兼容，拒绝派单。')
  }

  /** @param {(next: Board) => void} change */
  function update(change) {
    const next = structuredClone(state)
    change(next)
    save(next)
    state = next
  }

  if (state.orders.some((item) => item.status === 'sending' || item.status === 'approved')) {
    update((next) => {
      for (const item of next.orders) {
        if (item.status === 'sending') item.status = 'uncertain'
        else if (item.status === 'approved') item.status = 'draft'
        else continue
        item.updatedAt = now()
      }
    })
  }

  function order(id) {
    const item = state.orders.find((entry) => entry.id === id)
    if (!item) failure('unknown', '未找到工单。')
    return item
  }

  /** @param {Roster} roster */
  function available(roster, id) {
    const entry = roster.get(id)
    return entry && entry.archived !== true ? entry : undefined
  }

  /** @param {Grant|undefined} edge @param {Roster} roster */
  function valid(edge, roster) {
    if (!edge || edge.from === edge.to) return false
    const from = available(roster, edge.from)
    const to = available(roster, edge.to)
    return Boolean(from) && Boolean(to) && from.workspaceId === edge.fromWorkspace && to.workspaceId === edge.toWorkspace
  }

  /** @param {Order} item @param {Roster} roster */
  function retainedGrant(item, roster) {
    return valid(state.edges.find((edge) => edge.id === item.edgeId && edge.from === item.from && edge.to === item.to), roster)
  }

  /** @param {OrderStatus[]} expected @param {OrderStatus} status */
  function transition(id, expected, status, result) {
    const current = order(id)
    if (!expected.includes(current.status)) failure('state', '该工单状态已改变。')
    update((next) => {
      const item = next.orders.find((entry) => entry.id === id)
      item.status = status
      item.updatedAt = now()
      if (typeof result === 'string') item.result = result.slice(0, MAX_RESULT)
    })
    return structuredClone(order(id))
  }

  return {
    snapshot() { return structuredClone(state) },
    /** @param {'global'|'workspace'} scope @param {string} id @param {Roster} roster */
    assign(scope, id, roster) {
      const row = available(roster, id)
      if (!row) failure('endpoint', '会话不存在或已归档。')
      if (scope === 'workspace' && !row.workspaceId) failure('endpoint', '工作区主管必须属于一个工作区。')
      if (scope !== 'global' && scope !== 'workspace') failure('role', '未知主管类型。')
      update((next) => {
        if (scope === 'global') next.global = id
        else {
          next.workspaceLeads = next.workspaceLeads.filter((entry) => entry.workspaceId !== row.workspaceId)
          next.workspaceLeads.push({ workspaceId: row.workspaceId, sessionId: id })
        }
      })
    },
    /** @param {string} from @param {string} to @param {Roster} roster */
    grant(from, to, roster) {
      const source = available(roster, from)
      const target = available(roster, to)
      if (!source || !target || from === to) failure('endpoint', '不能授权给不可用会话或会话自己。')
      const old = state.edges.find((edge) => edge.from === from && edge.to === to)
      if (valid(old, roster)) return structuredClone(old)
      if (old) failure('stale', '会话归属已变更；请撤销旧授权后再连线。')
      const edge = { id: makeId(), from, to, fromWorkspace: source.workspaceId, toWorkspace: target.workspaceId }
      update((next) => { next.edges.push(edge) })
      return structuredClone(edge)
    },
    /** @param {string} edgeId */
    revoke(edgeId) {
      if (!state.edges.some((entry) => entry.id === edgeId)) failure('unknown', '未找到该授权。')
      update((next) => {
        next.edges = next.edges.filter((entry) => entry.id !== edgeId)
        for (const item of next.orders) {
          if (item.edgeId === edgeId && (item.status === 'draft' || item.status === 'approved')) {
            item.status = 'revoked'
            item.updatedAt = now()
          }
        }
      })
    },
    /** @param {{from: string, to: string, text: string}} input @param {Roster} roster */
    draft({ from, to, text }, roster) {
      const edge = state.edges.find((entry) => entry.from === from && entry.to === to)
      if (!valid(edge, roster)) failure('no-edge', '没有当前有效的定向授权。')
      if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) failure('text', '工单正文为空或超出长度限制。')
      const id = makeId()
      const fingerprint = createHash('sha256').update(JSON.stringify([id, edge.id, from, to, text])).digest('hex')
      const time = now()
      const item = /** @type {Order} */ ({ id, edgeId: edge.id, from, to, text, fingerprint, status: 'draft', createdAt: time, updatedAt: time })
      update((next) => {
        if (next.orders.length >= MAX_ORDERS) failure('capacity', '工单已达到保留上限；未删除历史工单，也未创建新工单。')
        next.orders.push(item)
      })
      return structuredClone(item)
    },
    /** @param {Roster} roster */
    assertReviewable(id, roster) {
      const item = order(id)
      if (item.status !== 'draft') failure('state', '该工单已不在待审状态。')
      if (!retainedGrant(item, roster)) failure('no-edge', '授权已撤销，或会话状态已经变更。')
    },
    /** @param {Roster} roster */
    approve(id, fingerprint, roster) {
      const item = order(id)
      if (item.fingerprint !== fingerprint) failure('stale', '预览内容不匹配，请重新打开工单。')
      if (!retainedGrant(item, roster)) failure('no-edge', '授权已撤销，或会话状态已经变更。')
      return transition(id, ['draft'], 'approved', undefined)
    },
    reject(id) { return transition(id, ['draft', 'approved'], 'rejected', undefined) },
    failBeforeSubmission(id, result) { return transition(id, ['approved'], 'failed', result) },
    /** @param {Roster} roster */
    claim(id, roster) {
      const item = order(id)
      if (item.status !== 'approved') failure('state', '该工单没有可用的人工放行。')
      if (!retainedGrant(item, roster)) failure('no-edge', '授权已撤销，或会话状态已经变更。')
      return transition(id, ['approved'], 'sending', undefined)
    },
    /** @param {Roster} roster */
    mayDeliver(id, roster) {
      const item = order(id)
      return item.status === 'sending' && retainedGrant(item, roster)
    },
    /** @param {'done'|'failed'|'uncertain'} status */
    finish(id, status, result) { return transition(id, ['sending'], status, result) },
    /** @param {Roster} roster */
    mayReturn(id, roster) {
      const item = state.orders.find((entry) => entry.id === id)
      return Boolean(item) && item.status === 'done' && retainedGrant(item, roster)
    },
  }
}
