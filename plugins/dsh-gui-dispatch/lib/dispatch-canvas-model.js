// Presentation only. The Host validates command intent, endpoint bindings and revisions.
export const CARD_WIDTH = 212
export const CARD_HEIGHT = 106
const COL = CARD_WIDTH + 104
const ROW = CARD_HEIGHT + 34
export const OUT_PORT = 'dispatch-out'
export const IN_PORT = 'reply-in'

const text = (value) => typeof value === 'string' && value.length > 0
const idOrder = (a, b) => a < b ? -1 : a > b ? 1 : 0
const point = (value) => Number.isFinite(value?.x) && Number.isFinite(value?.y)
const pairKey = (a, b) => JSON.stringify(a < b ? [a, b] : [b, a])

function positionIndex(rectangles = []) {
  const cells = new Map()
  const cellKey = (x, y) => `${x}:${y}`
  function add({ x, y }) {
    const key = cellKey(Math.floor(x / COL), Math.floor(y / ROW))
    const cell = cells.get(key) ?? []
    cell.push({ x, y })
    cells.set(key, cell)
  }
  function clear({ x, y }) {
    const col = Math.floor(x / COL)
    const row = Math.floor(y / ROW)
    for (let i = col - 1; i <= col + 1; i += 1) {
      for (let j = row - 1; j <= row + 1; j += 1) {
        if (cells.get(cellKey(i, j))?.some((p) =>
          Math.abs(x - p.x) < CARD_WIDTH + 16 && Math.abs(y - p.y) < CARD_HEIGHT + 16)) return false
      }
    }
    return true
  }
  for (const rectangle of rectangles) add(rectangle)
  return { add, clear }
}

/** Start close to the viewport center for keyboard/click placement; avoid covering a displayed card. */
export function freePlacement(origin, nodes) {
  const occupied = positionIndex(nodes.map((node) => node.position))
  if (occupied.clear(origin)) return origin
  for (let ring = 1; ; ring += 1) {
    for (let dy = -ring; dy <= ring; dy += 1) {
      for (let dx = -ring; dx <= ring; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
        const candidate = { x: origin.x + (dx * COL), y: origin.y + (dy * ROW) }
        if (occupied.clear(candidate)) return candidate
      }
    }
  }
}

/** Prefer appointed roots, then source roots; cycles fall back to a stable session-ID seed. */
function arrange(nodes, arcs, globalId, leadIds, saved) {
  const incoming = new Set()
  const outgoing = new Map(nodes.map(({ id }) => [id, []]))
  for (const { from, to } of arcs) {
    outgoing.get(from).push(to)
    incoming.add(to)
  }
  for (const children of outgoing.values()) children.sort(idOrder)

  const depth = new Map()
  function visit(seeds) {
    const queue = []
    function add(id, level) {
      if (outgoing.has(id) && !depth.has(id)) {
        depth.set(id, level)
        queue.push(id)
      }
    }
    for (const [id, level] of seeds) add(id, level)
    for (let i = 0; i < queue.length; i += 1) {
      const parent = queue[i]
      for (const child of outgoing.get(parent)) add(child, depth.get(parent) + 1)
    }
  }
  visit([[globalId, 0], ...leadIds.map((id) => [id, globalId ? 1 : 0])])
  visit(nodes.filter(({ id }) => !incoming.has(id)).map(({ id }) => [id, 0]))
  for (const { id } of nodes) if (!depth.has(id)) visit([[id, 0]])

  const occupied = positionIndex([...saved.values()])
  const nextRow = new Map()
  const positions = new Map(saved)
  for (const [id, level] of depth) {
    if (positions.has(id)) continue
    let y = nextRow.get(level) ?? 0
    const x = level * COL
    while (!occupied.clear({ x, y })) y += ROW
    const position = { x, y }
    occupied.add(position)
    positions.set(id, position)
    nextRow.set(level, y + ROW)
  }
  return positions
}

export function projectDispatchCanvas(snapshot) {
  const { state, roster, canvas } = snapshot ?? {}
  const available = roster?.available === true
  const rows = new Map((roster?.rows ?? []).filter((row) => text(row?.id)).map((row) => [row.id, row]))
  const groups = new Map((roster?.groups ?? []).map(({ id, title }) => [id, title]))
  const saved = new Map(Object.entries(canvas?.positions ?? {}).filter(([id, value]) => text(id) && value && point(value)))
  const globalId = text(state?.global) ? state.global : null
  const workspaceLeads = new Map((state?.workspaceLeads ?? [])
    .filter(({ sessionId }) => text(sessionId)).map(({ sessionId, workspaceId }) => [sessionId, workspaceId]))
  const edges = (state?.edges ?? []).filter((edge) => text(edge?.id) && text(edge.from) && text(edge.to))
  const ids = new Set([...saved.keys(), ...workspaceLeads.keys()])
  if (globalId) ids.add(globalId)
  const fallbackWorkspaces = new Map(workspaceLeads)
  const byPair = new Map()
  for (const { from, to, fromWorkspace, toWorkspace } of edges) {
    ids.add(from)
    ids.add(to)
    if (!fallbackWorkspaces.has(from)) fallbackWorkspaces.set(from, fromWorkspace)
    if (!fallbackWorkspaces.has(to)) fallbackWorkspaces.set(to, toWorkspace)
  }
  const nodes = [...ids].sort(idOrder).map((id) => {
    const row = rows.get(id)
    const workspaceId = row ? row.workspaceId : (fallbackWorkspaces.get(id) ?? null)
    return {
      id, workspaceId, workspaceTitle: groups.get(workspaceId) ?? workspaceId,
      title: row?.title || id,
      role: id === globalId ? 'global' : workspaceLeads.has(id) ? 'workspace' : 'normal',
      endpoint: !available ? 'unknown' : !row ? 'missing' : row.archived === true ? 'archived' : 'live',
      moved: available && workspaceLeads.has(id) && workspaceLeads.get(id) !== workspaceId,
    }
  })
  const edgeViews = edges.map((edge) => {
    const from = rows.get(edge.from)
    const to = rows.get(edge.to)
    // Without a directory the Host fails closed and can report every grant as
    // stale. Show those as unverified, not as confirmed workspace moves.
    const stale = (edge.from === edge.to) || (available && (
      edge.stale === true || !from || !to || from.archived === true || to.archived === true ||
      from.workspaceId !== edge.fromWorkspace || to.workspaceId !== edge.toWorkspace
    ))
    const key = pairKey(edge.from, edge.to)
    const pairEdges = byPair.get(key) ?? []
    const view = { ...edge, pairKey: key, status: stale ? 'stale' : available ? 'active' : 'unknown' }
    pairEdges.push(view)
    byPair.set(key, pairEdges)
    return view
  })
  const layout = arrange(nodes, edgeViews.filter((edge) => edge.status !== 'stale'), globalId, [...workspaceLeads.keys()].sort(idOrder), saved)
  return {
    available, rows, groups, byPair, edges: edgeViews,
    nodes: nodes.map((node) => ({ ...node, position: layout.get(node.id) })),
  }
}

export function relationshipDirections(edges, a, b) {
  return {
    ab: edges.find((edge) => edge.from === a && edge.to === b),
    ba: edges.find((edge) => edge.from === b && edge.to === a),
  }
}

/** Checks gesture shape only; endpoint and grant authority remain on the Host. */
export function connectionFeedback(connection, graph) {
  const { source, target, sourceHandle, targetHandle } = connection ?? {}
  if (sourceHandle !== OUT_PORT || targetHandle !== IN_PORT || !source || !target) return 'canvasInvalidPorts'
  if (source === target) return 'canvasInvalidSelf'
  const pair = graph.byPair.get(pairKey(source, target)) ?? []
  if (relationshipDirections(pair, source, target).ab?.status === 'stale') return 'canvasInvalidStale'
  if (relationshipDirections(pair, source, target).ab) return 'canvasInvalidDuplicate'
  return null
}

export function selectedDeletion(nodes, edges, nodeIds, edgeIds) {
  const sessionIds = nodes.filter(({ id }) => nodeIds.has(id)).map(({ id }) => id)
  const explicitEdges = edges.filter(({ id }) => edgeIds.has(id)).map(({ id }) => id)
  const selected = new Set(sessionIds)
  const incidentEdgeIds = edges.filter(({ from, to }) => selected.has(from) || selected.has(to)).map(({ id }) => id)
  return { sessionIds, edgeIds: explicitEdges, incidentEdgeIds }
}
