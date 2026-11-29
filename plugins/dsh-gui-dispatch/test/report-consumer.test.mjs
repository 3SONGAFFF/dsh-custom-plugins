import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createPersistentBuffer, enqueuePersistent, persistentSize } from '../lib/report-buffer-persist.js'
import { createReportConsumer, runConsumerOnce } from '../lib/report-consumer.js'
import { createRateLimiter, currentInterval, INITIAL_INTERVAL_MS } from '../lib/report-rate-limit.js'

const NOW = Date.parse('2026-10-23T19:00:00Z')

function harness(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rc-'))
  const buf = createPersistentBuffer({ file: join(dir, 'q.jsonl'), maxLength: options.maxLength ?? 100 })
  const sleeps = []
  const limiter = createRateLimiter({ intervalMs: options.intervalMs })
  const consumer = createReportConsumer({
    buffer: buf,
    limiter,
    send: options.send ?? (async () => ({ ok: true })),
    sleep: async (ms) => { sleeps.push(ms) },
    maxRetries: options.maxRetries ?? 2,
    timeoutMs: options.timeoutMs ?? 30000,
    backoffMs: options.backoffMs ?? 1000,
  })
  return {
    buf, consumer, sleeps, limiter,
    fill(count) {
      for (let i = 0; i < count; i += 1) {
        enqueuePersistent(buf, {
          sessionId: 'session-' + String(i).padStart(8, '0'),
          reportTo: 'boss', finishedAt: NOW + (i * 1000),
          summary: 'r' + i, text: 'R' + i,
        })
      }
    },
    cleanup() { rmSync(dir, { recursive: true, force: true }) },
  }
}

test('消费 空队列时什么都不做', async () => {
  const h = harness()
  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.sent, 0)
  } finally { h.cleanup() }
})

test('消费 严格串行且按完成时间顺序', async () => {
  const h = harness()
  try {
    h.fill(3)
    const order = []
    let inFlight = 0
    let maxInFlight = 0
    h.consumer.send = async (item) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      order.push(item.summary)
      await Promise.resolve()
      inFlight -= 1
      return { ok: true }
    }
    await runConsumerOnce(h.consumer)
    assert.deepEqual(order, ['r0', 'r1', 'r2'])
    assert.equal(maxInFlight, 1, '同一时刻只能有一条在飞')
    assert.equal(persistentSize(h.buf), 0, '成功后队列应清空')
  } finally { h.cleanup() }
})

test('消费 最终失败也出队，不阻塞后续', async () => {
  const h = harness({ maxRetries: 0 })
  try {
    h.fill(1)
    h.consumer.send = async () => ({ ok: false, reason: 'boom' })
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.failed.length, 1)
    assert.equal(persistentSize(h.buf), 0)
  } finally { h.cleanup() }
})

test('消费 重试后成功不记失败', async () => {
  const h = harness({ maxRetries: 2 })
  try {
    h.fill(1)
    let calls = 0
    h.consumer.send = async () => {
      calls += 1
      return calls >= 2 ? { ok: true } : { ok: false, reason: 'transient' }
    }
    const result = await runConsumerOnce(h.consumer)
    assert.equal(calls, 2)
    assert.equal(result.sent, 1)
    assert.equal(result.failed.length, 0)
  } finally { h.cleanup() }
})

test('消费 发送抛异常不炸穿', async () => {
  const h = harness({ maxRetries: 1 })
  try {
    h.fill(1)
    h.consumer.send = async () => { throw new Error('network down') }
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.failed.length, 1)
    assert.ok(String(result.failed[0].reason).includes('network down'))
  } finally { h.cleanup() }
})

test('消费 退避递增', async () => {
  const h = harness({ maxRetries: 3, backoffMs: 100 })
  try {
    h.fill(1)
    h.consumer.send = async () => ({ ok: false, reason: 'x' })
    await runConsumerOnce(h.consumer)
    const backoffs = h.sleeps.filter((ms) => ms !== INITIAL_INTERVAL_MS)
    assert.ok(backoffs.length >= 3, '应有 3 次退避，实际 ' + backoffs.join(','))
    assert.ok(backoffs[1] > backoffs[0], '退避应递增: ' + backoffs.join(','))
    assert.ok(backoffs[2] > backoffs[1], '退避应递增: ' + backoffs.join(','))
  } finally { h.cleanup() }
})

test('消费 两条之间按自适应间隔等待', async () => {
  const h = harness()
  try {
    h.fill(3)
    await runConsumerOnce(h.consumer)
    const gaps = h.sleeps.filter((ms) => ms === INITIAL_INTERVAL_MS)
    assert.equal(gaps.length, 2, '3 条应有 2 次间隔，实际 ' + gaps.join(','))
  } finally { h.cleanup() }
})

test('消费 限流错误抬高全局间隔', async () => {
  const h = harness({ maxRetries: 0 })
  try {
    h.fill(2)
    let first = true
    h.consumer.send = async () => {
      if (first) {
        first = false
        const err = /** @type {any} */ (new Error('rate limited'))
        err.code = 230020
        throw err
      }
      return { ok: true }
    }
    const before = currentInterval(h.limiter)
    await runConsumerOnce(h.consumer)
    const after = currentInterval(h.limiter)
    assert.ok(after > before, '限流后间隔应抬高: ' + before + ' -> ' + after)
  } finally { h.cleanup() }
})

test('消费 超时按失败处理', async () => {
  const h = harness({ maxRetries: 0, timeoutMs: 30 })
  try {
    h.fill(1)
    h.consumer.send = () => new Promise(() => {})
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.failed.length, 1)
    assert.ok(String(result.failed[0].reason).includes('timeout'))
  } finally { h.cleanup() }
})

test('消费 本次运行报告里带当前间隔', async () => {
  const h = harness()
  try {
    h.fill(1)
    const result = await runConsumerOnce(h.consumer)
    assert.equal(typeof result.intervalMs, 'number')
    assert.ok(result.intervalMs >= INITIAL_INTERVAL_MS)
  } finally { h.cleanup() }
})

test('消费 重启后未确认的条目会被继续投递', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rc-restart-'))
  try {
    const file = join(dir, 'q.jsonl')
    const buf1 = createPersistentBuffer({ file, maxLength: 10 })
    enqueuePersistent(buf1, { sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'a', text: 'A' })

    const buf2 = createPersistentBuffer({ file, maxLength: 10 })
    const sent = []
    const consumer = createReportConsumer({
      buffer: buf2,
      limiter: createRateLimiter(),
      send: async (item) => { sent.push(item.sessionId); return { ok: true } },
      sleep: async () => {},
    })
    await runConsumerOnce(consumer)
    assert.deepEqual(sent, ['s1'], '重启后应继续投递未确认条目')
    assert.equal(persistentSize(buf2), 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
