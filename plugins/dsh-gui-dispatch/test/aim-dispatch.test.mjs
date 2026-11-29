import { test } from 'node:test'
import assert from 'node:assert/strict'

import { routeEnvelope, ACTION_FOR_KIND } from '../lib/aim-router.js'
import { makeEnvelope } from '../lib/aim-envelope.js'

/**
 * 接收端分流与拒收
 *
 * 硬规则:
 *   kind=report   -> 只读存档，【不触发任何动作】
 *   kind=question -> 提示（需要回应）
 *   kind=blocked  -> 提示（阻塞，优先级更高）
 *   kind=ack      -> 只确认
 * 非法信封直接丢弃并写审计 receipt-rejected
 */

const BASE = {
  inReplyTo: 'dispatch-abc',
  from: 'session-aaaa1111',
  to: 'session-bbbb2222',
  kind: 'report',
  status: 'ok',
  summary: '三处校验已补齐。',
  elapsedMs: 100,
}

test('分流 report 只读存档，不产生任何动作', () => {
  const env = makeEnvelope(BASE)
  const routed = routeEnvelope(env)
  assert.equal(routed.ok, true)
  assert.equal(routed.action, 'archive-only')
  assert.equal(routed.notify, false, 'report 不应触发提示')
  assert.equal(routed.rejected, false)
})

test('分流 question 触发提示', () => {
  const env = makeEnvelope({ ...BASE, kind: 'question', summary: '是否需要改 im-connect。' })
  const routed = routeEnvelope(env)
  assert.equal(routed.action, 'ask')
  assert.equal(routed.notify, true)
})

test('分流 blocked 触发提示且优先级高于 question', () => {
  const env = makeEnvelope({ ...BASE, kind: 'blocked', status: 'failed', summary: '规则冲突未裁定。' })
  const routed = routeEnvelope(env)
  assert.equal(routed.action, 'alert')
  assert.equal(routed.notify, true)
  assert.ok(routed.priority > routeEnvelope(makeEnvelope({ ...BASE, kind: 'question' })).priority)
})

test('分流 ack 只确认', () => {
  const env = makeEnvelope({ ...BASE, kind: 'ack', summary: '已收到。' })
  const routed = routeEnvelope(env)
  assert.equal(routed.action, 'confirm')
  assert.equal(routed.notify, false)
})

test('分流 含「请」的信封被拒（reason 可见）', () => {
  const env = makeEnvelope(BASE)
  const routed = routeEnvelope({ ...env, summary: '已完成，请确认。' })
  assert.equal(routed.ok, false)
  assert.equal(routed.rejected, true)
  assert.equal(routed.reason, 'imperative-in-summary')
  assert.equal(routed.notify, false, '拒收不应触发任何提示')
})

test('分流 缺字段的信封被拒', () => {
  const env = makeEnvelope(BASE)
  const broken = { ...env }
  delete broken.summary
  const routed = routeEnvelope(broken)
  assert.equal(routed.ok, false)
  assert.equal(routed.rejected, true)
  assert.equal(routed.reason, 'missing-field')
})

test('分流 非对象被拒', () => {
  assert.equal(routeEnvelope(null).rejected, true)
  assert.equal(routeEnvelope('text').rejected, true)
})

test('分流 每种 kind 都有明确动作映射', () => {
  assert.equal(ACTION_FOR_KIND.report, 'archive-only')
  assert.equal(ACTION_FOR_KIND.question, 'ask')
  assert.equal(ACTION_FOR_KIND.blocked, 'alert')
  assert.equal(ACTION_FOR_KIND.ack, 'confirm')
})

test('分流 report 即使 needs 非空也不触发动作', () => {
  // 结构上 needs 只能进 needs[]，但 report 本身仍不产生动作
  const env = makeEnvelope({ ...BASE, needs: [{ type: 'info', ask: '补充说明' }] })
  const routed = routeEnvelope(env)
  assert.equal(routed.action, 'archive-only')
  assert.equal(routed.notify, false)
})
