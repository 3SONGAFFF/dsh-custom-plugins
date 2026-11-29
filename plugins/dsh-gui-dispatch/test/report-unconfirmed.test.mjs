import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createUnconfirmedStore,
  moveToUnconfirmed,
  listUnconfirmed,
  confirmDelivery,
  isUnconfirmed,
  unconfirmedSize,
  pruneUnconfirmed,
} from '../lib/report-unconfirmed.js'

/**
 * 第三级：待确认区
 *
 * 需求（大总管）：发送超时/结果未知的条目不能直接丢，
 * 移到待确认区；重试前先查本地记录防重复。
 *
 * 与「最终失败」的区别：
 *  - 明确失败（对方拒绝、抛错）：可以重试，重试耗尽后按失败处理
 *  - 结果未知（超时、进程中断）：可能已经送到，重发会造成重复
 *    -> 必须进待确认区，重试前先查记录
 */

const NOW = Date.parse('2026-10-24T00:00:00Z')

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'unconf-'))
}

test('待确认 初始为空', () => {
  const dir = tmpDir()
  try {
    const store = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
    assert.equal(unconfirmedSize(store), 0)
    assert.deepEqual(listUnconfirmed(store), [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 移入后即写盘', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'u.jsonl')
    const store = createUnconfirmedStore({ file })
    moveToUnconfirmed(store, {
      id: 'r1', sessionId: 'session-aaaa1111', reportTo: 'boss',
      summary: '本轮完成', text: '正文', reason: 'timeout',
    })

    assert.equal(existsSync(file), true, '应立即落盘')
    assert.equal(unconfirmedSize(store), 1)

    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    const rec = JSON.parse(lines[0])
    assert.equal(rec.type, 'unconfirmed')
    assert.equal(rec.item.id, 'r1')
    assert.equal(rec.item.reason, 'timeout')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 重启后仍能读到（不会因重启丢失）', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'u.jsonl')
    const s1 = createUnconfirmedStore({ file })
    moveToUnconfirmed(s1, { id: 'r1', sessionId: 's1', reportTo: 'boss', summary: 'x', text: 'X', reason: 'timeout' })

    // 重启
    const s2 = createUnconfirmedStore({ file })
    const list = listUnconfirmed(s2)
    assert.equal(list.length, 1, '重启后应仍能读到待确认项')
    assert.equal(list[0].id, 'r1')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 重试前先查记录：已确认的不再重发', () => {
  const dir = tmpDir()
  try {
    const store = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
    moveToUnconfirmed(store, { id: 'r1', sessionId: 's1', reportTo: 'boss', summary: 'x', text: 'X', reason: 'timeout' })

    assert.equal(isUnconfirmed(store, 'r1'), true, '应先查到这条待确认')

    // 确认送达后，再查应为 false（防重复）
    confirmDelivery(store, 'r1')
    assert.equal(isUnconfirmed(store, 'r1'), false, '已确认的不该再被重发')
    assert.equal(unconfirmedSize(store), 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 确认后重启不再出现', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'u.jsonl')
    const s1 = createUnconfirmedStore({ file })
    moveToUnconfirmed(s1, { id: 'r1', sessionId: 's1', reportTo: 'boss', summary: 'x', text: 'X', reason: 'timeout' })
    confirmDelivery(s1, 'r1')

    const s2 = createUnconfirmedStore({ file })
    assert.equal(listUnconfirmed(s2).length, 0, '确认过的重启后不应出现')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 未确认的条目保留原因与重试次数', () => {
  const dir = tmpDir()
  try {
    const store = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
    moveToUnconfirmed(store, {
      id: 'r1', sessionId: 's1', reportTo: 'boss',
      summary: 'x', text: 'X', reason: 'timeout', attempts: 3,
    })
    const item = listUnconfirmed(store)[0]
    assert.equal(item.reason, 'timeout')
    assert.equal(item.attempts, 3)
    assert.equal(item.text, 'X', '正文必须保留，便于重发或人工处理')
    assert.ok(item.movedAt > 0, '应带移入时间')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 同一 id 重复移入不产生重复项', () => {
  const dir = tmpDir()
  try {
    const store = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
    moveToUnconfirmed(store, { id: 'r1', sessionId: 's1', reportTo: 'boss', summary: 'x', text: 'X', reason: 'timeout' })
    moveToUnconfirmed(store, { id: 'r1', sessionId: 's1', reportTo: 'boss', summary: 'x', text: 'X', reason: 'timeout' })

    assert.equal(unconfirmedSize(store), 1, '同一 id 只应有一条')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 可与新条目的 id 区分（不同条目都保留）', () => {
  const dir = tmpDir()
  try {
    const store = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
    moveToUnconfirmed(store, { id: 'r1', sessionId: 's1', reportTo: 'boss', summary: 'a', text: 'A', reason: 'timeout' })
    moveToUnconfirmed(store, { id: 'r2', sessionId: 's2', reportTo: 'boss', summary: 'b', text: 'B', reason: 'unknown' })
    assert.equal(unconfirmedSize(store), 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 可按时间清理过期项（避免无限增长）', () => {
  const dir = tmpDir()
  try {
    const store = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
    moveToUnconfirmed(store, {
      id: 'old', sessionId: 's1', reportTo: 'boss', summary: 'x', text: 'X',
      reason: 'timeout', movedAt: NOW - (40 * 24 * 60 * 60 * 1000),
    })
    moveToUnconfirmed(store, {
      id: 'fresh', sessionId: 's2', reportTo: 'boss', summary: 'y', text: 'Y',
      reason: 'timeout', movedAt: NOW - 1000,
    })

    const removed = pruneUnconfirmed(store, { olderThanMs: 30 * 24 * 60 * 60 * 1000, now: NOW })
    assert.equal(removed, 1, '超过 30 天的应被清理')
    assert.deepEqual(listUnconfirmed(store).map((x) => x.id), ['fresh'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('待确认 文件损坏时跳过坏行不崩', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'u.jsonl')
    const store = createUnconfirmedStore({ file })
    moveToUnconfirmed(store, { id: 'good', sessionId: 's1', reportTo: 'boss', summary: 'x', text: 'X', reason: 'timeout' })

    appendFileSync(file, '{"type":"unconfirmed","item":{"id":"brok\n', 'utf8')

    const s2 = createUnconfirmedStore({ file })
    assert.equal(listUnconfirmed(s2).length, 1, '坏行跳过，好行仍可读')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ---------------- 与消费者的集成 ---------------- */

import { createPersistentBuffer, enqueuePersistent, persistentSize } from '../lib/report-buffer-persist.js'
import { createReportConsumer, runConsumerOnce } from '../lib/report-consumer.js'
import { createRateLimiter } from '../lib/report-rate-limit.js'

function integrationHarness(sendImpl, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'unconf-int-'))
  const queue = createPersistentBuffer({ file: join(dir, 'q.jsonl'), maxLength: 10 })
  const unconfirmed = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })
  enqueuePersistent(queue, {
    sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'x', text: 'X',
  })
  const consumer = createReportConsumer({
    buffer: queue,
    limiter: createRateLimiter(),
    unconfirmed,
    send: sendImpl,
    sleep: async () => {},
    maxRetries: 0,
    timeoutMs: options.timeoutMs ?? 5000,
  })
  return {
    queue, unconfirmed, consumer,
    cleanup() { rmSync(dir, { recursive: true, force: true }) },
  }
}

test('待确认-集成 超时（结果未知）进待确认区而不是失败列表', async () => {
  const h = integrationHarness(() => new Promise(() => {}), { timeoutMs: 30 })
  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.failed.length, 0, '超时不应算作明确失败')
    assert.equal(result.unknown.length, 1, '应进入 unknown 列表')
    assert.equal(unconfirmedSize(h.unconfirmed), 1, '应移入待确认区')
    assert.equal(persistentSize(h.queue), 0, '已从队列移走')
    assert.ok(String(result.unknown[0].reason).includes('timeout'))
  } finally { h.cleanup() }
})

test('待确认-集成 明确失败不进待确认区（可以安全重试）', async () => {
  const h = integrationHarness(async () => ({ ok: false, reason: 'rejected' }))
  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.failed.length, 1)
    assert.equal(unconfirmedSize(h.unconfirmed), 0, '明确失败不应占用待确认区')
  } finally { h.cleanup() }
})

test('待确认-集成 成功送达不进待确认区', async () => {
  const h = integrationHarness(async () => ({ ok: true }))
  try {
    const result = await runConsumerOnce(h.consumer)
    assert.equal(result.sent, 1)
    assert.equal(unconfirmedSize(h.unconfirmed), 0)
  } finally { h.cleanup() }
})

test('待确认-集成 已在待确认区的条目不会被重复发送', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unconf-dup-'))
  try {
    const queue = createPersistentBuffer({ file: join(dir, 'q.jsonl'), maxLength: 10 })
    const unconfirmed = createUnconfirmedStore({ file: join(dir, 'u.jsonl') })

    enqueuePersistent(queue, { sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'x', text: 'X' })
    const item = queue.queue[0]
    // 预置：这条已经在待确认区（上一次尝试可能已送达）
    moveToUnconfirmed(unconfirmed, { ...item, reason: 'timeout' })

    let sendCount = 0
    const consumer = createReportConsumer({
      buffer: queue,
      limiter: createRateLimiter(),
      unconfirmed,
      send: async () => { sendCount += 1; return { ok: true } },
      sleep: async () => {},
    })

    const result = await runConsumerOnce(consumer)
    assert.equal(sendCount, 0, '已在待确认区的绝不能重发')
    assert.equal(result.unconfirmedSkipped.length, 1, '应记录为跳过')
    assert.equal(persistentSize(queue), 0, '应从队列移除')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
