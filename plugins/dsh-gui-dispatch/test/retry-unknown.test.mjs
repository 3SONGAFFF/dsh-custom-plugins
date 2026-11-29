import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createPersistentBuffer, enqueuePersistent, persistentSize } from '../lib/report-buffer-persist.js'
import { createReportConsumer, runConsumerOnce } from '../lib/report-consumer.js'
import { createRateLimiter } from '../lib/report-rate-limit.js'
import { createUnconfirmedStore, unconfirmedSize, listUnconfirmed } from '../lib/report-unconfirmed.js'

/**
 * 超时不得重试 —— 修「同一条汇报刷屏」
 *
 * 实测问题：report-unconfirmed.jsonl 里出现 "attempts":3
 * 说明超时后又重试了 2 次，每次重试都真的发了一遍，
 * 用户看到同一条内容三次。
 *
 * 原则：超时属于「结果未知 = 可能已送达」，重发就是重复推送，
 * 比漏发更烦人。所以：
 *   超时 / 网络错误 / 连接中断 -> 一律不重试，直接进待确认区，attempts=1
 *   限流码 / 明确 reject       -> 才重试
 */

const NOW = Date.parse('2026-10-24T02:00:00Z')

function harness(sendImpl, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'retry-'))
  const queue = createPersistentBuffer({ file: join(dir, 'q.jsonl'), maxLength: 10 })
  const unconfirmed = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
  enqueuePersistent(queue, {
    sessionId: 'session-aaaa1111', reportTo: 'boss',
    finishedAt: NOW, summary: '本轮完成', text: '正文',
  })
  const consumer = createReportConsumer({
    buffer: queue,
    limiter: createRateLimiter(),
    unconfirmed,
    send: sendImpl,
    sleep: async () => {},
    maxRetries: options.maxRetries ?? 2,
    timeoutMs: options.timeoutMs ?? 5000,
  })
  return {
    queue, unconfirmed, consumer,
    cleanup() { rmSync(dir, { recursive: true, force: true }) },
  }
}

/* ---------------- 要求 1：超时不重试 ---------------- */

test('超时-1 超时只发送 1 次，不重试', async () => {
  let calls = 0
  const h = harness(() => {
    calls += 1
    return new Promise(() => {})  // 永不 resolve -> 超时
  }, { timeoutMs: 30, maxRetries: 2 })

  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(calls, 1, '超时只应发送 1 次，实际 ' + calls + ' 次（会刷屏）')
    assert.equal(result.unknown.length, 1, '应记为 unknown')
    assert.equal(result.failed.length, 0, '不应记为失败（失败会诱使重试）')
  } finally { h.cleanup() }
})

test('超时-2 超时条目直接进待确认区，attempts 为 1', async () => {
  const h = harness(() => new Promise(() => {}), { timeoutMs: 30, maxRetries: 2 })
  try {
    await runConsumerOnce(h.consumer)
    assert.equal(unconfirmedSize(h.unconfirmed), 1, '应进待确认区')

    const items = listUnconfirmed(h.unconfirmed)
    assert.equal(items[0].attempts, 1, 'attempts 应记 1（不是 3），实际 ' + items[0].attempts)
    assert.ok(String(items[0].reason).includes('timeout'), '原因应为超时: ' + items[0].reason)
    assert.equal(persistentSize(h.queue), 0, '应从队列移除')
  } finally { h.cleanup() }
})

/* ---------------- 要求 3：其他未知类错误也不重试 ---------------- */

test('未知-1 网络错误不重试', async () => {
  let calls = 0
  const h = harness(() => {
    calls += 1
    const err = /** @type {any} */ (new Error('ECONNRESET'))
    err.code = 'ECONNRESET'
    throw err
  }, { maxRetries: 2 })

  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(calls, 1, '网络错误只应发送 1 次，实际 ' + calls)
    assert.equal(result.unknown.length, 1, '应归入未知')
    assert.equal(unconfirmedSize(h.unconfirmed), 1, '应进待确认区')
  } finally { h.cleanup() }
})

test('未知-2 连接中断不重试', async () => {
  let calls = 0
  const h = harness(() => {
    calls += 1
    const err = /** @type {any} */ (new Error('socket hang up'))
    err.code = 'ECONNABORTED'
    throw err
  }, { maxRetries: 2 })

  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(calls, 1, '连接中断只应发送 1 次，实际 ' + calls)
    assert.equal(result.unknown.length, 1)
  } finally { h.cleanup() }
})

/* ---------------- 要求 2：明确失败才重试 ---------------- */

test('限流-1 限流码会重试', async () => {
  let calls = 0
  const h = harness(async () => {
    calls += 1
    if (calls < 2) {
      const err = /** @type {any} */ (new Error('rate limited'))
      err.code = 230020
      throw err
    }
    return { ok: true }
  }, { maxRetries: 2 })

  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(calls, 2, '限流应重试，实际 ' + calls + ' 次')
    assert.equal(result.sent, 1, '重试后应成功')
    assert.equal(unconfirmedSize(h.unconfirmed), 0, '成功不应进待确认区')
  } finally { h.cleanup() }
})

test('限流-2 明确 reject 会重试', async () => {
  let calls = 0
  const h = harness(async () => {
    calls += 1
    if (calls < 2) return { ok: false, rejected: true, reason: 'rejected by server' }
    return { ok: true }
  }, { maxRetries: 2 })

  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(calls, 2, '明确 reject 应重试，实际 ' + calls)
    assert.equal(result.sent, 1)
  } finally { h.cleanup() }
})

test('限流-3 明确 reject 重试耗尽记 failed，不进待确认区', async () => {
  const h = harness(async () => ({ ok: false, rejected: true, reason: 'always rejected' }), { maxRetries: 1 })
  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.failed.length, 1, '应记为失败')
    assert.equal(result.unknown.length, 0, '明确失败不是未知')
    assert.equal(unconfirmedSize(h.unconfirmed), 0, '明确失败不进待确认区（可安全重试）')
  } finally { h.cleanup() }
})

/* ---------------- 回归：成功路径不变 ---------------- */

test('回归-成功 首次成功不重试', async () => {
  let calls = 0
  const h = harness(async () => { calls += 1; return { ok: true } })
  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(calls, 1)
    assert.equal(result.sent, 1)
  } finally { h.cleanup() }
})
