import test from 'node:test'
import assert from 'node:assert/strict'

const mod = await import('../lib/index.js')
const { describeWakeFailure } = mod.__test

test('唤醒失败：线全忙时直接报 line-saturated，不再伪装成离线', () => {
  const r = describeWakeFailure('该会话的 2 条对话线全部忙碌（comm/line-saturated），请稍后重试', 2)
  assert.equal(r.code, 'comm/line-saturated')
  assert.match(r.message, /2 条对话线全部忙碌/)
  assert.doesNotMatch(r.message, /离线/)
})

test('唤醒失败：真正的唤醒失败保留离线说明', () => {
  const r = describeWakeFailure('timeout', 5)
  assert.equal(r.code, 'comm/wake-failed')
  assert.match(r.message, /离线且自动唤醒失败/)
})

test('唤醒失败：原因缺失时按 timeout 处理', () => {
  const r = describeWakeFailure(undefined, 3)
  assert.equal(r.code, 'comm/wake-failed')
  assert.match(r.message, /timeout/)
})
