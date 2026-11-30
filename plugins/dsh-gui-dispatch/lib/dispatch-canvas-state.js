/** @typedef {{sessionId:string, workspaceId:string|null, x:number,y:number}} Position */
/** @typedef {import('./approved-dispatch-board.js').Board} Board */
/** @typedef {import('./approved-dispatch-board.js').Roster} Roster */

const MAX_ITEMS = 256
const MAX_COORDINATE = 1_000_000
export const MAX_COMMAND_BYTES = 64 * 1024

export function boardFailure(code, message) {
  throw Object.assign(new Error(message), { code: 'board/' + code })
}

export function availableEndpoint(roster, id) {
  const row = roster.get(id)
  return row && row.archived !== true ? row : undefined
}

/** @param {import('./approved-dispatch-board.js').Grant|undefined} edge @param {Roster} roster */
export function validGrant(edge, roster) {
  if (!edge || edge.from === edge.to) return false
  const from = availableEndpoint(roster, edge.from)
  const to = availableEndpoint(roster, edge.to)
  return Boolean(from) && Boolean(to) && from.workspaceId === edge.fromWorkspace && to.workspaceId === edge.toWorkspace
}

function id(value) { return typeof value === 'string' && value.length > 0 && value.length <= 256 }
function coordinate(value) { return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE }
function shape(value, fields) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key))
}

function list(value, validate, key = (entry) => entry) {
  return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(validate) && new Set(value.map(key)).size === value.length
}

export function validateCommand(command) {
  const { revision, type, sessionId, x, y, positions, sessionIds, edgeIds, a, b, ab, ba, edgeId, required, role } = command ?? {}
  const exact = (...fields) => shape(command, ['revision', 'type', ...fields])
  let valid = false
  if (type === 'place') valid = exact('sessionId', 'x', 'y') && id(sessionId) && coordinate(x) && coordinate(y)
  if (type === 'move') valid = exact('positions') && list(positions, (entry) => shape(entry, ['sessionId', 'x', 'y']) && id(entry.sessionId) && coordinate(entry.x) && coordinate(entry.y), (entry) => entry.sessionId) && positions.length > 0
  if (type === 'delete') valid = exact('sessionIds', 'edgeIds') && list(sessionIds, id) && list(edgeIds, id)
  if (type === 'directions') valid = exact('a', 'b', 'ab', 'ba') && id(a) && id(b) && a !== b && typeof ab === 'boolean' && typeof ba === 'boolean'
  if (type === 'approval') valid = exact('edgeId', 'required') && id(edgeId) && typeof required === 'boolean'
  if (type === 'role') valid = exact('sessionId', 'role') && id(sessionId) && ['global', 'workspace', 'normal'].includes(role)
  if (!valid || !Number.isSafeInteger(revision) || revision < 0) boardFailure('command', '画布命令字段或范围不正确。')
}

/** @param {Position[]} positions @param {Roster} roster */
export function projectPositions(positions, roster) {
  return Object.fromEntries(positions.filter((entry) => availableEndpoint(roster, entry.sessionId)?.workspaceId === entry.workspaceId)
    .map(({ sessionId, x, y }) => [sessionId, { x, y }]))
}

/** @param {Position[]} positions */
export function validPositions(positions) {
  return Array.isArray(positions) && new Set(positions.map((entry) => entry?.sessionId)).size === positions.length &&
    positions.every((entry) => id(entry?.sessionId) && (entry.workspaceId === null || id(entry.workspaceId)) && coordinate(entry.x) && coordinate(entry.y))
}

/** @param {Board} state @param {Set<string>} edgeIds */
function revokeOrders(state, edgeIds, now) {
  for (const item of state.orders) {
    if (edgeIds.has(item.edgeId) && (item.status === 'draft' || item.status === 'approved')) {
      item.status = 'revoked'
      item.updatedAt = now()
    }
  }
}

/** @param {Board} state @param {Set<string>} edgeIds */
export function revokeGrants(state, edgeIds, now) {
  state.edges = state.edges.filter((edge) => !edgeIds.has(edge.id))
  revokeOrders(state, edgeIds, now)
}

/** Apply exactly one validated command to the same copy of the graph and ledger. @param {Board} state @param {Roster} roster */
export function changeCanvas(state, command, roster, makeId, now) {
  function requireEndpoint(sessionId) {
    const row = availableEndpoint(roster, sessionId)
    if (!row) boardFailure('endpoint', '会话不存在、已归档或当前归属不明确。')
    return row
  }
  function graphNode(sessionId) {
    return state.global === sessionId || state.workspaceLeads.some((entry) => entry.sessionId === sessionId) ||
      state.edges.some((edge) => edge.from === sessionId || edge.to === sessionId)
  }
  function place(sessionId, workspaceId, x, y) {
    state.positions = state.positions.filter((entry) => entry.sessionId !== sessionId)
    state.positions.push({ sessionId, workspaceId, x, y })
  }
  switch (command.type) {
    case 'place': {
      const { sessionId, x, y } = command
      place(sessionId, requireEndpoint(sessionId).workspaceId, x, y)
      break
    }
    case 'move': {
      for (const { sessionId, x, y } of command.positions) {
        const { workspaceId } = requireEndpoint(sessionId)
        // Older ledgers had no coordinates; their visible edge/role nodes may
        // be dragged into an explicit, currently bound position.
        if (!graphNode(sessionId) && !state.positions.some((entry) => entry.sessionId === sessionId && entry.workspaceId === workspaceId)) {
          boardFailure('stale', '画布节点不存在或工作区归属已变更。')
        }
        place(sessionId, workspaceId, x, y)
      }
      break
    }
    case 'delete': {
      const ids = new Set(command.sessionIds)
      const remove = new Set(command.edgeIds)
      for (const sessionId of ids) {
        if (!graphNode(sessionId) && !state.positions.some((entry) => entry.sessionId === sessionId)) boardFailure('stale', '画布节点已移除。')
      }
      for (const edgeId of remove) {
        if (!state.edges.some((edge) => edge.id === edgeId)) boardFailure('stale', '授权已变更。')
      }
      for (const edge of state.edges) {
        if (ids.has(edge.from) || ids.has(edge.to)) remove.add(edge.id)
      }
      state.positions = state.positions.filter((entry) => !ids.has(entry.sessionId))
      if (ids.has(state.global)) state.global = null
      state.workspaceLeads = state.workspaceLeads.filter((entry) => !ids.has(entry.sessionId))
      revokeGrants(state, remove, now)
      break
    }
    case 'directions': {
      const remove = new Set()
      for (const [from, to, enabled] of [[command.a, command.b, command.ab], [command.b, command.a, command.ba]]) {
        const edge = state.edges.find((entry) => entry.from === from && entry.to === to)
        if (!enabled && edge) remove.add(edge.id)
        // Never interpret a graph refresh or a retained stale edge as consent to
        // bind it to a different workspace. Removal must commit separately.
        if (enabled && !edge) state.edges.push({ id: makeId(), from, to,
          fromWorkspace: requireEndpoint(from).workspaceId, toWorkspace: requireEndpoint(to).workspaceId, requiresApproval: false })
      }
      revokeGrants(state, remove, now)
      break
    }
    case 'approval': {
      const edge = state.edges.find((entry) => entry.id === command.edgeId)
      if (!edge) boardFailure('stale', '授权已变更。')
      if (edge.requiresApproval === command.required) break
      if (!command.required && !validGrant(edge, roster)) boardFailure('stale', '失效授权不能改为直发。')
      revokeOrders(state, new Set([edge.id]), now)
      // Rotating the ID also invalidates already-admitted orders' automatic notices.
      edge.id = makeId()
      edge.requiresApproval = command.required
      break
    }
    case 'role': {
      const { sessionId, role } = command
      const { workspaceId } = requireEndpoint(sessionId)
      if (role === 'workspace' && workspaceId === null) boardFailure('endpoint', '工作区主管必须属于一个工作区。')
      if (state.global === sessionId) state.global = null
      state.workspaceLeads = state.workspaceLeads.filter((entry) => entry.sessionId !== sessionId && !(role === 'workspace' && entry.workspaceId === workspaceId))
      if (role === 'global') state.global = sessionId
      if (role === 'workspace') state.workspaceLeads.push({ workspaceId, sessionId })
      break
    }
  }
}
