import { createHash, randomUUID } from 'node:crypto'
import { availableEndpoint as available, boardFailure as failure, changeCanvas, projectPositions, revokeGrants, validGrant as valid, validPositions, validateCommand } from './dispatch-canvas-state.js'

/** @typedef {{ workspaceId: string|null, archived?: boolean, running?: boolean }} Endpoint */
/** @typedef {ReadonlyMap<string, Endpoint>} Roster */
/** @typedef {{id: string, from: string, to: string, fromWorkspace: string|null, toWorkspace: string|null, requiresApproval:boolean}} Grant */
/** @typedef {'draft'|'approved'|'revoked'|'rejected'|'sending'|'done'|'failed'|'uncertain'} OrderStatus */
/** @typedef {{id: string, edgeId: string, fingerprint: string, from: string, to: string, text: string, status: OrderStatus, createdAt: number, updatedAt: number, result?: string}} Order */
/** @typedef {{version: 1, global: string|null, workspaceLeads: Array<{workspaceId:string, sessionId:string}>, edges: Grant[], orders: Order[], positions: import('./dispatch-canvas-state.js').Position[], revision:number}} Board */
const MAX_ORDERS = 500
const MAX_TEXT = 2_000 // Native approval embeds the whole order, never a truncated preview.
const MAX_RESULT = 4_000

/** @typedef {Omit<Board, 'revision'|'positions'|'edges'> & Partial<Pick<Board, 'revision'|'positions'>> & {edges:Array<Omit<Grant,'requiresApproval'> & {requiresApproval?:boolean}>}} LoadedBoard */

/**
 * A role and a placed node never imply a grant. Immutable orders bind to one
 * grant generation. No restart replay. Legacy grants default to manual;
 * the additive schema preserves the existing file and every historical row.
 * @param {{load: () => LoadedBoard|undefined, save: (state: Board) => void, assertCurrent?: () => void, now?: () => number, makeId?: () => string}} options
 */
export function createDispatchBoard({ load, save, assertCurrent = () => {}, now = Date.now, makeId = randomUUID }) {
  const loaded = load()
  const base = loaded === undefined ? /** @type {LoadedBoard} */ ({ version: 1, global: null, workspaceLeads: [], edges: [], orders: [] }) : loaded
  if (!base || base.version !== 1 || !Array.isArray(base.edges) || !Array.isArray(base.orders) || !Array.isArray(base.workspaceLeads) ||
    (base.revision !== undefined && (!Number.isSafeInteger(base.revision) || base.revision < 0)) ||
    (base.positions !== undefined && !validPositions(base.positions)) ||
    base.edges.some((edge) => !edge || (edge.requiresApproval !== undefined && typeof edge.requiresApproval !== 'boolean'))) {
    failure('format', '工单文件格式不兼容，拒绝派单。')
  }
  /** @type {Board} */
  let state = {
    ...structuredClone(base), revision: base.revision ?? 0, positions: structuredClone(base.positions ?? []),
    edges: base.edges.map((edge) => ({ ...edge, requiresApproval: edge.requiresApproval !== false })),
  }

  /** @param {(next: Board) => void} change */
  function update(change, graph = false) {
    const next = structuredClone(state)
    change(next)
    if (graph) {
      if (next.revision === Number.MAX_SAFE_INTEGER) failure('capacity', '画布版本达到上限。')
      next.revision++
    }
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

  /** @param {Order} item @param {Roster} roster */
  function retainedGrant(item, roster, approval) {
    const edge = state.edges.find((entry) => entry.id === item.edgeId && entry.from === item.from && entry.to === item.to)
    return valid(edge, roster) && (approval === undefined || edge.requiresApproval === approval)
  }

  /** @param {{from:string,to:string,text:string}} input @param {Roster} roster */
  function createOrder({ from, to, text }, roster, allowDirect, checkDirect = () => {}) {
    const edge = state.edges.find((entry) => entry.from === from && entry.to === to)
    if (!valid(edge, roster)) failure('no-edge', '没有当前有效的定向授权。')
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) failure('text', '工单正文为空或超出长度限制。')
    if (!edge.requiresApproval) {
      if (!allowDirect) failure('state', '当前授权不使用人工审批路径。')
      checkDirect()
    }
    const id = makeId()
    const fingerprint = createHash('sha256').update(JSON.stringify([id, edge.id, from, to, text])).digest('hex')
    const time = now()
    const item = /** @type {Order} */ ({ id, edgeId: edge.id, from, to, text, fingerprint,
      status: edge.requiresApproval ? 'draft' : 'sending', createdAt: time, updatedAt: time })
    update((next) => {
      if (next.orders.length >= MAX_ORDERS) failure('capacity', '工单已达到保留上限；未删除历史工单，也未创建新工单。')
      next.orders.push(item)
    })
    return structuredClone(item)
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

  /** @param {Roster} roster */
  function projectGrants(roster) {
    return state.edges.map((edge) => ({ ...edge, stale: !valid(edge, roster) }))
  }

  return {
    snapshot() { return structuredClone(state) },
    projectGrants,
    /** @param {Roster} roster */
    project(roster) {
      const { positions, revision, ...publicState } = state
      return { state: { ...structuredClone(publicState), edges: projectGrants(roster) },
        canvas: { positions: projectPositions(positions, roster), revision } }
    },
    /** @param {Roster} roster */
    command(command, roster) {
      validateCommand(command)
      if (command.revision !== state.revision) failure('conflict', '画布已更新，请刷新后重新操作。')
      update((next) => changeCanvas(next, command, roster, makeId, now), true)
    },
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
      }, true)
    },
    /** Internal legacy/manual fixture seam; never exposed as a Host operation. @param {string} from @param {string} to @param {Roster} roster */
    grant(from, to, roster) {
      const source = available(roster, from)
      const target = available(roster, to)
      if (!source || !target || from === to) failure('endpoint', '不能授权给不可用会话或会话自己。')
      const old = state.edges.find((edge) => edge.from === from && edge.to === to)
      if (valid(old, roster)) return structuredClone(old)
      if (old) failure('stale', '会话归属已变更；请撤销旧授权后再连线。')
      const edge = { id: makeId(), from, to, fromWorkspace: source.workspaceId, toWorkspace: target.workspaceId, requiresApproval: true }
      update((next) => { next.edges.push(edge) }, true)
      return structuredClone(edge)
    },
    /** @param {string} edgeId */
    revoke(edgeId) {
      if (!state.edges.some((entry) => entry.id === edgeId)) failure('unknown', '未找到该授权。')
      update((next) => revokeGrants(next, new Set([edgeId]), now), true)
    },
    /** @param {{from: string, to: string, text: string}} input @param {Roster} roster */
    draft(input, roster) { return createOrder(input, roster, false) },
    /** @param {{from: string, to: string, text: string}} input @param {Roster} roster @param {() => void} checkDirect */
    prepareSend(input, roster, checkDirect) { return createOrder(input, roster, true, checkDirect) },
    /** @param {Roster} roster */
    assertReviewable(id, roster) {
      assertCurrent()
      const item = order(id)
      if (item.status !== 'draft') failure('state', '该工单已不在待审状态。')
      if (!retainedGrant(item, roster, true)) failure('no-edge', '授权已撤销，或会话状态已经变更。')
    },
    /** @param {Roster} roster */
    approve(id, fingerprint, roster) {
      const item = order(id)
      if (item.fingerprint !== fingerprint) failure('stale', '预览内容不匹配，请重新打开工单。')
      if (!retainedGrant(item, roster, true)) failure('no-edge', '授权已撤销，或会话状态已经变更。')
      return transition(id, ['draft'], 'approved', undefined)
    },
    reject(id) { return transition(id, ['draft', 'approved'], 'rejected', undefined) },
    failBeforeSubmission(id, result) { return transition(id, ['approved'], 'failed', result) },
    /** @param {Roster} roster */
    claim(id, roster) {
      const item = order(id)
      if (item.status !== 'approved') failure('state', '该工单没有可用的人工放行。')
      if (!retainedGrant(item, roster, true)) failure('no-edge', '授权已撤销，或会话状态已经变更。')
      return transition(id, ['approved'], 'sending', undefined)
    },
    /** @param {Roster} roster */
    mayDeliver(id, roster) {
      const item = order(id)
      assertCurrent()
      return item.status === 'sending' && retainedGrant(item, roster)
    },
    /** @param {'done'|'failed'|'uncertain'} status */
    finish(id, status, result) { return transition(id, ['sending'], status, result) },
    /** @param {Roster} roster */
    mayReturn(id, roster) {
      assertCurrent()
      const item = state.orders.find((entry) => entry.id === id)
      return Boolean(item) && item.status === 'done' && retainedGrant(item, roster)
    },
  }
}
