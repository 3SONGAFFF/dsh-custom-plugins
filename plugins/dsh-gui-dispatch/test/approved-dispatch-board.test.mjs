import test from 'node:test'
import assert from 'node:assert/strict'
import { createDispatchBoard } from '../lib/approved-dispatch-board.js'

/** @type {Map<string, {workspaceId: string, archived?: boolean}>} */
const roster = new Map([
  ['session-chief', { workspaceId: 'ws-a' }],
  ['session-worker', { workspaceId: 'ws-b' }],
])
const options = { from: 'session-chief', to: 'session-worker', text: 'Check the build.' }
function fixture() {
  let value
  const reopen = () => createDispatchBoard({ load: () => value, save: (state) => { value = structuredClone(state) } })
  return { board: reopen(), reopen }
}
function grant(board, rows = roster) { return board.grant(options.from, options.to, rows) }
function draft(board, rows = roster) { return board.draft(options, rows) }

test('role assignment does not authorize either direction', () => {
  const { board } = fixture()
  board.assign('global', options.from, roster)
  board.assign('workspace', options.to, roster)
  assert.throws(() => draft(board), { code: 'board/no-edge' })
  grant(board)
  assert.throws(() => board.draft({ ...options, from: options.to, to: options.from }, roster), { code: 'board/no-edge' })
  assert.equal(draft(board).status, 'draft')
})

test('approval binds one immutable card; claim requires it and is single-use', () => {
  const { board } = fixture()
  grant(board)
  const card = draft(board)
  assert.throws(() => board.claim(card.id, roster), { code: 'board/state' })
  assert.throws(() => board.approve(card.id, 'incorrect', roster), { code: 'board/stale' })
  assert.equal(board.approve(card.id, card.fingerprint, roster).status, 'approved')
  assert.throws(() => board.approve(card.id, card.fingerprint, roster), { code: 'board/state' })
  assert.equal(board.claim(card.id, roster).text, options.text)
  assert.throws(() => board.claim(card.id, roster), { code: 'board/state' })
})

test('revocation blocks approved cards; granting again cannot revive them', () => {
  const { board } = fixture()
  const first = grant(board)
  const card = draft(board)
  board.approve(card.id, card.fingerprint, roster)
  board.revoke(first.id)
  const second = grant(board)
  assert.notEqual(first.id, second.id)
  assert.equal(board.snapshot().orders[0].status, 'revoked')
  assert.throws(() => board.claim(card.id, roster), { code: 'board/state' })
})

test('completed results stay in the board when grant or live workspace binding changes', () => {
  const { board } = fixture()
  const edge = grant(board)
  const card = draft(board)
  board.approve(card.id, card.fingerprint, roster)
  board.claim(card.id, roster)
  board.finish(card.id, 'done', 'Build passes.')
  assert.equal(board.mayReturn(card.id, roster), true)
  const moved = new Map(roster).set(options.to, { workspaceId: 'ws-c' })
  assert.equal(board.mayReturn(card.id, moved), false)
  board.revoke(edge.id)
  grant(board)
  assert.equal(board.mayReturn(card.id, roster), false)
  assert.equal(board.snapshot().orders[0].result, 'Build passes.')
})

test('restart never replays a claim or in-progress submission', () => {
  const { board, reopen } = fixture()
  grant(board)
  const card = draft(board)
  board.approve(card.id, card.fingerprint, roster)
  board.claim(card.id, roster)
  const resumed = reopen()
  assert.equal(resumed.snapshot().orders[0].status, 'uncertain')
  assert.throws(() => resumed.claim(card.id, roster), { code: 'board/state' })
})

const command = (board, body, rows = roster) => board.command({ revision: board.snapshot().revision, ...body }, rows)
const direction = (ab, ba) => ({ type: 'directions', a: options.from, b: options.to, ab, ba })

test('legacy ledger keeps IDs, facts, history, and manual policy across canvas writes', () => {
  const id = 'old-edge'
  const oldCard = { id: 'old-draft', edgeId: id, fingerprint: 'exact-legacy-fingerprint', ...options, status: /** @type {const} */ ('draft'), createdAt: 1, updatedAt: 2 }
  const writes = []
  const legacy = { version: /** @type {const} */ (1), global: options.from, workspaceLeads: [{ workspaceId: 'ws-b', sessionId: options.to }],
    edges: [{ id, from: options.from, to: options.to, fromWorkspace: 'ws-a', toWorkspace: 'ws-b' }], orders: [oldCard] }
  const board = createDispatchBoard({ load: () => legacy, save: (value) => { writes.push(value) } })
  assert.deepEqual(board.project(roster).canvas, { revision: 0, positions: {} })
  assert.equal(board.snapshot().edges[0].requiresApproval, true)
  assert.equal(writes.length, 0)
  command(board, { type: 'move', positions: [{ sessionId: options.from, x: 4, y: -5 }] })
  const [saved] = writes
  assert.deepEqual(saved.positions, [{ sessionId: options.from, workspaceId: 'ws-a', x: 4, y: -5 }])
  assert.deepEqual(saved.orders, [oldCard])
  assert.deepEqual(saved.edges, [{ ...legacy.edges[0], requiresApproval: true }])
  assert.deepEqual(saved.workspaceLeads, legacy.workspaceLeads)
  assert.equal(board.approve(oldCard.id, oldCard.fingerprint, roster).status, 'approved')
})

test('bidirectional grants preserve untouched policy/identity; reversal is atomic', () => {
  const { board, reopen } = fixture()
  const manual = grant(board)
  const card = draft(board)
  board.approve(card.id, card.fingerprint, roster)
  command(board, direction(true, true))
  const [ab, ba] = board.snapshot().edges
  assert.deepEqual(ab, manual)
  assert.equal(ba.requiresApproval, false)
  command(board, direction(false, true))
  assert.deepEqual(reopen().snapshot().edges, [ba])
  assert.equal(board.snapshot().orders[0].status, 'revoked')
  assert.throws(() => board.claim(card.id, roster), { code: 'board/state' })
  assert.throws(() => board.prepareSend(options, roster, () => {}), { code: 'board/no-edge' })
})

test('policy change rotates only the changed direction, even after toggling back', () => {
  const { board } = fixture()
  const manual = grant(board)
  const card = draft(board)
  command(board, direction(true, true))
  const reverse = board.snapshot().edges[1]
  command(board, { type: 'approval', edgeId: manual.id, required: true })
  assert.deepEqual(board.snapshot().edges[0], manual)
  command(board, { type: 'approval', edgeId: manual.id, required: false })
  const [direct] = board.snapshot().edges
  const order = board.prepareSend(options, roster, () => {})
  assert.equal(order.status, 'sending')
  command(board, { type: 'approval', edgeId: direct.id, required: true })
  assert.notEqual(board.snapshot().edges[0].id, manual.id)
  assert.deepEqual(board.snapshot().edges[1], reverse)
  assert.equal(board.snapshot().orders.find((item) => item.id === card.id).status, 'revoked')
  assert.equal(board.mayDeliver(order.id, roster), false)
  board.finish(order.id, 'done', 'Board only.')
  assert.equal(board.mayReturn(order.id, roster), false)
})

test('layout uses native workspace bindings; deletion of offline fallback nodes is atomic', () => {
  const { board } = fixture()
  const manual = grant(board)
  const card = draft(board)
  board.assign('global', options.from, roster)
  board.assign('workspace', options.to, roster)
  command(board, { type: 'move', positions: [{ sessionId: options.from, x: 3, y: 5 }] })
  const moved = new Map(roster).set(options.from, { workspaceId: 'ws-c' })
  assert.deepEqual(board.project(moved).canvas.positions, {})
  assert.equal(board.project(moved).state.edges[0].stale, true)
  command(board, { type: 'move', positions: [{ sessionId: options.from, x: 7, y: 8 }] }, moved)
  assert.deepEqual(board.project(moved).canvas.positions, { [options.from]: { x: 7, y: 8 } })
  assert.equal(board.project(moved).state.edges[0].stale, true)
  assert.equal(board.snapshot().edges[0].id, manual.id)
  const previous = board.snapshot()
  assert.throws(() => command(board, { type: 'delete', sessionIds: [options.from], edgeIds: ['missing'] }, new Map()), { code: 'board/stale' })
  assert.deepEqual(board.snapshot(), previous)
  command(board, { type: 'delete', sessionIds: [options.from, options.to], edgeIds: [] }, new Map())
  const snapshot = board.snapshot()
  assert.equal(snapshot.global, null)
  assert.deepEqual(snapshot.workspaceLeads, [])
  assert.deepEqual(snapshot.edges, [])
  assert.deepEqual(snapshot.positions, [])
  assert.equal(snapshot.orders.find((entry) => entry.id === card.id).status, 'revoked')
})

test('an archived, vanished or moved endpoint is not approved', () => {
  const { board } = fixture()
  grant(board)
  const card = draft(board)
  for (const changed of [
    new Map(roster).set(options.from, { workspaceId: 'ws-a', archived: true }),
    new Map([[options.from, roster.get(options.from)]]),
    new Map(roster).set(options.to, { workspaceId: 'ws-new' }),
  ]) assert.throws(() => board.approve(card.id, card.fingerprint, changed), { code: 'board/no-edge' })
})
