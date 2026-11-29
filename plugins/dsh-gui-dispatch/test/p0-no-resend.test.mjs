import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createPersistentBuffer, enqueuePersistent, persistentSize } from '../lib/report-buffer-persist.js'
import { createReportConsumer, runConsumerOnce } from '../lib/report-consumer.js'
import { createRateLimiter } from '../lib/report-rate-limit.js'
import { createUnconfirmedStore, unconfirmedSize } from '../lib/report-unconfirmed.js'

/**
 * P0：一条队列项只能发送一次
 *
 * 实测缺陷：审计里 90 秒内出现 6 条 send，间隔整 2 秒，
 * dispatchId 各不相同。队列却只有 1 条 enqueue + 1 条 ack。
 *
 * 根因：定时器每 2 秒触发一轮排空，而一次投递（prompt 注入）
 * 可能超过 2 秒。没有互斥时，后一轮在前一轮 ack 之前
 * 重新取到同一条，于是并发重复投递。
 */

const NOW = Date.parse('2026-10-24T03:00:00Z')

function makeConsumer(dir, sendImpl, options = {}) {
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
    maxRetries: options.maxRetries ?? 0,
    timeoutMs: options.timeoutMs ?? 30000,
  })
  return { queue, unconfirmed, consumer }
}

test('不重发-1 定时器重叠触发时，一条只发送一次', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'once-'))
  try {
    let sends = 0
    // 投递耗时 5 秒，模拟真实 prompt 注入
    const { consumer } = makeConsumer(dir, async () => {
      sends += 1
      await new Promise((r) => setTimeout(r, 5000))
      return { ok: true }
    })

    // 模拟 6 轮 2 秒定时器（重叠触发）
    const runs = []
    for (let i = 0; i < 6; i += 1) {
      runs.push(runConsumerOnce(consumer))
      await new Promise((r) => setTimeout(r, 2000))
    }
    await Promise.all(runs)

    assert.equal(sends, 1, '重叠触发下也只应发送 1 次，实际 ' + sends + ' 次')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('不重发-2 成功 ack 后，后续多轮不再发送', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'once2-'))
  try {
    let sends = 0
    const { queue, consumer } = makeConsumer(dir, async () => { sends += 1; return { ok: true } })

    await runConsumerOnce(consumer)
    assert.equal(sends, 1)
    assert.equal(persistentSize(queue), 0, 'ack 后队列应为空')

    // 再跑 10 轮
    for (let i = 0; i < 10; i += 1) await runConsumerOnce(consumer)
    assert.equal(sends, 1, '已 ack 的条目不得再发送，实际 ' + sends + ' 次')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('不重发-3 超时只发送一次并进待确认区', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'once3-'))
  try {
    let sends = 0
    const { unconfirmed, consumer } = makeConsumer(
      dir,
      () => { sends += 1; return new Promise(() => {}) },
      { timeoutMs: 30, maxRetries: 2 },
    )

    await runConsumerOnce(consumer)
    assert.equal(sends, 1, '超时只应发送 1 次，实际 ' + sends)
    assert.equal(unconfirmedSize(unconfirmed), 1, '应进待确认区')

    // 再跑几轮也不能重发
    for (let i = 0; i < 5; i += 1) await runConsumerOnce(consumer)
    assert.equal(sends, 1, '已进待确认区的不得重发，实际 ' + sends)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('不重发-4 并发调用 runConsumerOnce 时串行化', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'once4-'))
  try {
    let sends = 0
    const { consumer } = makeConsumer(dir, async () => {
      sends += 1
      await new Promise((r) => setTimeout(r, 100))
      return { ok: true }
    })

    // 同时发起 5 轮
    const results = await Promise.all([
      runConsumerOnce(consumer),
      runConsumerOnce(consumer),
      runConsumerOnce(consumer),
      runConsumerOnce(consumer),
      runConsumerOnce(consumer),
    ])

    assert.equal(sends, 1, '并发调用也只应发送 1 次，实际 ' + sends)
    // 被互斥挡住的轮次应返回 skipped 标记
    const skipped = results.filter((r) => r.skipped === 'already-running').length
    assert.equal(skipped, 4, '应有 4 轮被互斥挡住，实际 ' + skipped)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
