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
