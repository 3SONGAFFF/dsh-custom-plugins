import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createDispatchBoard } from '../lib/approved-dispatch-board.js'
import { createApprovedDispatchRunner } from '../lib/approved-dispatch-runner.js'
import { DISPATCH_REQUEST_PREFIX, RECEIPT_REQUEST_PREFIX } from '../lib/dispatch-turn.js'

const from = 'session-chief-123'
const to = 'session-worker-456'
const rows = new Map([[from, { workspaceId: 'one' }], [to, { workspaceId: 'two' }]])
function fixture() {
  const board = createDispatchBoard({ load: () => undefined, save: () => {} })
  const edge = board.grant(from, to, rows)
  const card = board.draft({ from, to, text: 'exact text' }, rows)
  const submitted = []
  const runner = createApprovedDispatchRunner({
    board, roster: async () => ({ rows }),
    prompt: async (request) => { submitted.push(request); return { accepted: true } },
    notice: () => '工单已完成',
  })
  const status = () => board.snapshot().orders[0].status
  const review = (ask) => runner.review(card.id, from, new AbortController().signal, ask)
  const complete = () => {
    runner.observe(to, { type: 'turn/start', data: { turn: 7 } })
    runner.observe(to, { type: 'user/message', data: { source: { kind: 'user', rpcId: DISPATCH_REQUEST_PREFIX + card.id }, content: [{ type: 'text', text: card.text }] } })
    runner.observe(to, { type: 'assistant/message', data: { turn: 7, message: { content: [{ type: 'text', text: 'result' }] } } })
    runner.observe(to, { type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } })
  }
  return { board, card, edge, runner, review, status, submitted, complete }
}

test('no target traffic without one native decision, and no third-party return', async (t) => {
  const f = fixture()
  t.after(() => f.runner.dispose())
  assert.equal(f.submitted.length, 0)
  assert.equal(await f.review(() => 'unavailable'), 'rejected')
  assert.equal(f.status(), 'rejected')
  assert.equal(f.submitted.length, 0)
})

test('an approval sends once; matching result is returned to the original sender', async (t) => {
  const f = fixture()
  t.after(() => f.runner.dispose())
  await assert.rejects(f.runner.review(f.card.id, to, new AbortController().signal, () => 'allowed-once'), { code: 'board/state' })
  assert.equal(await f.review((card) => {
    assert.equal(card.text, 'exact text')
    return 'allowed-once'
  }), 'approved')
  await setImmediate()
  assert.equal(f.submitted.length, 1)
  assert.equal(f.submitted[0].content[0].text, 'exact text')
  await assert.rejects(f.review(() => 'allowed-once'), { code: 'board/state' })
  f.complete()
  await setImmediate()
  assert.equal(f.status(), 'done')
  assert.equal(f.submitted.length, 2)
  assert.equal(f.submitted[1].sessionId, from)
  assert.equal(f.submitted[1].requestId, RECEIPT_REQUEST_PREFIX + f.card.id)
})

test('revocation before approval blocks admission and revocation after admission suppresses receipt', async (t) => {
  const before = fixture()
  const after = fixture()
  t.after(() => { before.runner.dispose(); after.runner.dispose() })
  await assert.rejects(before.review(() => { before.board.revoke(before.edge.id); return 'allowed-once' }), { code: 'board/no-edge' })
  assert.equal(before.submitted.length, 0)
  await after.review(() => 'allowed-once')
  await setImmediate()
  after.board.revoke(after.edge.id)
  after.board.grant(from, to, rows)
  after.complete()
  await setImmediate()
  assert.equal(after.submitted.length, 1)
  assert.equal(after.board.snapshot().orders[0].result, 'result')
})
