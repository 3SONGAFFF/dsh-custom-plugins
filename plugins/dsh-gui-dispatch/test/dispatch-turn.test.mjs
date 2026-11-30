import test from 'node:test'
import assert from 'node:assert/strict'
import { createTurnCapture } from '../lib/dispatch-turn.js'

const start = (turn) => ({ type: 'turn/start', data: { turn } })
const end = (turn) => ({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
const input = (rpcId, text = 'expected') => ({ type: 'user/message', data: { source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] } })
const output = (turn, text) => ({ type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text }] } } })

test('only the turn containing the exact native RPC anchor may return text', () => {
  const capture = createTurnCapture('request-a', 'expected')
  for (const event of [start(1), input('unrelated'), output(1, 'private'), end(1)]) assert.equal(capture.observe(event), undefined)
  for (const event of [start(2), input('request-a'), output(1, 'private'), output(2, 'own draft'), output(2, 'own final')]) assert.equal(capture.observe(event), undefined)
  assert.deepEqual(capture.observe(end(2)), { status: 'done', text: 'own final' })
})

test('a shared turn never returns text, even after the matched input', () => {
  const capture = createTurnCapture('request-a', 'expected')
  for (const event of [start(1), input('request-a'), output(1, 'belongs to order'), input('other-request'), output(1, 'private')]) capture.observe(event)
  const result = capture.observe(end(1))
  assert.equal(result?.status, 'uncertain')
  assert.doesNotMatch(result?.text ?? '', /private|belongs/)
})

test('editing a queued message preserves its native anchor but must not return a result', () => {
  const capture = createTurnCapture('request-a', 'expected')
  for (const event of [start(1), input('request-a', 'edited'), output(1, 'different work')]) capture.observe(event)
  const result = capture.observe(end(1))
  assert.equal(result?.status, 'uncertain')
  assert.doesNotMatch(result?.text ?? '', /different work/)
})

const recallSource = { kind: 'plugin:openviking-memory', plugin: 'openviking-memory', form: 'recall' }
const extra = (source) => ({ type: 'user/message', data: { source, content: [{ type: 'text', text: '<openviking-context>mock</openviking-context>' }] } })

test('OpenViking recall metadata does not make an exact dispatch turn mixed', () => {
  for (const entries of [[extra(recallSource), input('request-a')], [input('request-a'), extra(recallSource)]]) {
    const capture = createTurnCapture('request-a', 'expected')
    for (const event of [start(1), ...entries, output(1, 'ok')]) capture.observe(event)
    assert.deepEqual(capture.observe(end(1)), { status: 'done', text: 'ok' })
  }
})

test('recall-like text, other metadata and any additional RPC still block result capture', () => {
  for (const source of [
    { kind: 'user' }, { ...recallSource, form: 'other' }, { ...recallSource, plugin: 'other' },
    { ...recallSource, kind: 'plugin:other' }, { ...recallSource, rpcId: 'another-request' },
    { ...recallSource, rpcId: 'request-a' },
  ]) {
    const capture = createTurnCapture('request-a', 'expected')
    for (const event of [start(1), input('request-a'), extra(source), output(1, 'private')]) capture.observe(event)
    const result = capture.observe(end(1))
    assert.equal(result?.status, 'uncertain')
    assert.doesNotMatch(result?.text ?? '', /private/)
  }
})

test('a native runtime-context event is not a second user input', () => {
  const capture = createTurnCapture('request-a', 'expected')
  for (const event of [start(1), input('request-a'), { type: 'user/message', data: { source: { kind: 'runtime-context' } } }, output(1, 'ok')]) capture.observe(event)
  assert.deepEqual(capture.observe(end(1)), { status: 'done', text: 'ok' })
})
