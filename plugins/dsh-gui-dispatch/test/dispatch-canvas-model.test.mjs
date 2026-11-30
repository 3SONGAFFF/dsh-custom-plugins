import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CARD_HEIGHT, CARD_WIDTH, IN_PORT, OUT_PORT, connectionFeedback, freePlacement,
  projectDispatchCanvas, relationshipDirections, selectedDeletion,
} from '../lib/dispatch-canvas-model.js'

const row = (id, workspaceId = 'workspace-1', archived = false) => ({ id, workspaceId, title: `Name ${id}`, archived })
const grant = (from, to, extras = {}) => ({
  id: `${from}>${to}`, from, to, fromWorkspace: 'workspace-1', toWorkspace: 'workspace-1', requiresApproval: true, ...extras,
})
function makeSnapshot({ global = null, leads = [], edges = [], rows = [], positions = {}, available = true } = {}) {
  return {
    state: { global, workspaceLeads: leads, edges, orders: [] },
    roster: { available, rows, groups: [{ id: 'workspace-1', title: 'Main workspace' }] },
    canvas: { positions, revision: 5 },
  }
}
const byId = (graph, id) => graph.nodes.find((node) => node.id === id)
const gesture = (source, target, targetHandle = IN_PORT) => ({ source, target, sourceHandle: OUT_PORT, targetHandle })

test('projects only placed, connected and appointed nodes; preserves saved coordinates and orders fallback IDs deterministically', () => {
  const input = {
    global: 'global', leads: [{ sessionId: 'lead', workspaceId: 'workspace-1' }],
    rows: ['unplaced', 'global', 'lead', 'child', 'saved', 'child2'].map((id) => row(id)),
    edges: [grant('global', 'lead'), grant('lead', 'child'), grant('lead', 'child2')],
    positions: { saved: { x: -224, y: -12 } },
  }
  const graph = projectDispatchCanvas(makeSnapshot(input))
  const reversed = projectDispatchCanvas(makeSnapshot({ ...input, rows: [...input.rows].reverse(), edges: [...input.edges].reverse() }))
  assert.deepEqual(graph.nodes, reversed.nodes)
  assert.deepEqual(graph.nodes.map(({ id }) => id), ['child', 'child2', 'global', 'lead', 'saved'])
  assert.deepEqual(byId(graph, 'saved').position, input.positions.saved)
  assert.equal(byId(graph, 'global').role, 'global')
  assert.equal(byId(graph, 'lead').workspaceTitle, 'Main workspace')
  assert.ok(byId(graph, 'lead').position.x > byId(graph, 'global').position.x)
  assert.ok(byId(graph, 'child').position.x > byId(graph, 'lead').position.x)
  assert.ok(byId(graph, 'child2').position.y > byId(graph, 'child').position.y)
})

test('cycles do not displace saved nodes or overlap fallback placements', () => {
  const graph = projectDispatchCanvas(makeSnapshot({
    rows: ['a', 'b', 'c', 'fixed'].map((id) => row(id)),
    edges: [grant('a', 'b'), grant('b', 'c'), grant('c', 'a')],
    positions: { fixed: { x: 0, y: 0 } },
  }))
  for (const node of graph.nodes) {
    for (const other of graph.nodes) {
      if (other === node) continue
      assert.ok(Math.abs(node.position.x - other.position.x) >= CARD_WIDTH || Math.abs(node.position.y - other.position.y) >= CARD_HEIGHT)
    }
  }
  assert.deepEqual(freePlacement({ x: 1000, y: 1000 }, graph.nodes), { x: 1000, y: 1000 })
  const open = freePlacement({ x: 0, y: 0 }, graph.nodes)
  assert.ok(graph.nodes.every(({ position }) =>
    Math.abs(open.x - position.x) >= CARD_WIDTH || Math.abs(open.y - position.y) >= CARD_HEIGHT))
})

test('distinguishes stale authorization from a directory outage and keeps orphan endpoints visible', () => {
  const edges = [grant('a', 'b'), grant('b', 'c'), grant('c', 'missing'), grant('a', 'd', { stale: true })]
  const graph = projectDispatchCanvas(makeSnapshot({
    rows: [row('a'), row('b', 'workspace-2'), row('c', 'workspace-1', true), row('d')], edges,
  }))
  assert.deepEqual(graph.edges.map(({ status }) => status), ['stale', 'stale', 'stale', 'stale'])
  assert.equal(byId(graph, 'missing').endpoint, 'missing')
  assert.equal(byId(graph, 'missing').workspaceTitle, 'Main workspace')
  assert.equal(byId(graph, 'c').endpoint, 'archived')
  assert.deepEqual(projectDispatchCanvas(makeSnapshot({ available: false, edges })).edges.map(({ status }) => status),
    ['unknown', 'unknown', 'unknown', 'unknown'])
})

test('validates typed gestures and treats reciprocal authorization as independent', () => {
  const graph = projectDispatchCanvas(makeSnapshot({
    rows: [row('a'), row('b'), row('c')], edges: [grant('a', 'b'), grant('c', 'b', { stale: true })],
  }))
  assert.equal(connectionFeedback(gesture('a', 'b', OUT_PORT), graph), 'canvasInvalidPorts')
  assert.equal(connectionFeedback(gesture('a', 'a'), graph), 'canvasInvalidSelf')
  assert.equal(connectionFeedback(gesture('a', 'b'), graph), 'canvasInvalidDuplicate')
  assert.equal(connectionFeedback(gesture('c', 'b'), graph), 'canvasInvalidStale')
  assert.equal(connectionFeedback(gesture('b', 'c'), graph), null)
  const { ab, ba } = relationshipDirections(graph.edges, 'b', 'a')
  assert.equal(ab, undefined)
  assert.equal(ba?.id, 'a>b')
})

test('keeps a removal plan scoped to canvas IDs and reports incident links for confirmation', () => {
  const graph = projectDispatchCanvas(makeSnapshot({ edges: [grant('a', 'b'), grant('b', 'a'), grant('b', 'c')] }))
  assert.deepEqual(selectedDeletion(graph.nodes, graph.edges, new Set(['a', 'missing']), new Set(['b>c', 'unknown'])), {
    sessionIds: ['a'], edgeIds: ['b>c'], incidentEdgeIds: ['a>b', 'b>a'],
  })
})
