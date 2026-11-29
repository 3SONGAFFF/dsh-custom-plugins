import test from 'node:test'
import assert from 'node:assert/strict'

const mod = await import('../lib/index.js')

test('sleep：没有 signal 时按永不取消处理（HTTP 路由回归）', async () => {
  const started = Date.now()
  await mod.__test.sleep(20, undefined)
  assert.ok(Date.now() - started >= 10, '应当真的等待')
})

test('sleep：signal 已取消时立即拒绝', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(() => mod.__test.sleep(50, controller.signal), /abort/i)
})

test('sleep：等待中被取消会提前结束', async () => {
  const controller = new AbortController()
  const started = Date.now()
  setTimeout(() => controller.abort(), 20)
  await assert.rejects(() => mod.__test.sleep(5000, controller.signal), /abort/i)
  assert.ok(Date.now() - started < 2000, '不应等满 5 秒')
})
