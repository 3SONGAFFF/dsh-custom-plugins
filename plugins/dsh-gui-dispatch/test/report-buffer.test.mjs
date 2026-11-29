import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createReportBuffer,
  enqueueReport,
  peekReport,
  dequeueReport,
  drainReportBuffer,
  bufferSize,
  shouldDrop,
} from '../lib/report-buffer.js'

/**
 * 三级缓冲 —— 核心队列（第一级：内存队列）
 *
 * 目标：多个会话同时完成时，不并发直发；按完成时间先后串行送达。
 * 本文件只测队列本身的内存行为，不涉及投递。
 */

const NOW = Date.parse('2026-10-23T15:00:00Z')

test('缓冲-核心 空队列初始状态', () => {
  const buf = createReportBuffer({ maxLength: 10 })
  assert.equal(bufferSize(buf), 0)
  assert.equal(peekReport(buf), null)
  assert.equal(dequeueReport(buf), null)
})

test('缓冲-核心 入队后可按完成时间顺序取出', () => {
  const buf = createReportBuffer({ maxLength: 10 })
  enqueueReport(buf, { sessionId: 's-b', finishedAt: NOW + 2000, summary: 'B' })
  enqueueReport(buf, { sessionId: 's-a', finishedAt: NOW + 1000, summary: 'A' })
  enqueueReport(buf, { sessionId: 's-c', finishedAt: NOW + 3000, summary: 'C' })

  assert.equal(bufferSize(buf), 3)
  assert.equal(peekReport(buf).sessionId, 's-a', '队首应是最早完成的')

  assert.equal(dequeueReport(buf).sessionId, 's-a')
  assert.equal(dequeueReport(buf).sessionId, 's-b')
  assert.equal(dequeueReport(buf).sessionId, 's-c')
})

test('缓冲-核心 相同完成时间按入队顺序（稳定排序）', () => {
  const buf = createReportBuffer({ maxLength: 10 })
  enqueueReport(buf, { sessionId: 'first', finishedAt: NOW, summary: '1' })
  enqueueReport(buf, { sessionId: 'second', finishedAt: NOW, summary: '2' })

  assert.equal(dequeueReport(buf).sessionId, 'first', '同一时刻应保持入队顺序')
  assert.equal(dequeueReport(buf).sessionId, 'second')
})

test('缓冲-核心 超过上限时丢弃最旧的（保新弃旧）', () => {
  const buf = createReportBuffer({ maxLength: 3 })
  for (let i = 0; i < 5; i += 1) {
    enqueueReport(buf, { sessionId: 's' + i, finishedAt: NOW + (i * 1000), summary: 'x' + i })
  }

  assert.equal(bufferSize(buf), 3, '队列长度应被限制在 3')

  const remaining = drainReportBuffer(buf).map((x) => x.sessionId)
  assert.deepEqual(remaining, ['s2', 's3', 's4'], '应保留最新的三条，丢弃 s0/s1')
})

test('缓冲-核心 丢弃条目必须可被取出用于审计', () => {
  const buf = createReportBuffer({ maxLength: 2 })
  enqueueReport(buf, { sessionId: 'old', finishedAt: NOW, summary: '旧' })
  enqueueReport(buf, { sessionId: 'mid', finishedAt: NOW + 1000, summary: '中' })
  enqueueReport(buf, { sessionId: 'new', finishedAt: NOW + 2000, summary: '新' })

  const dropped = drainDropped(buf)
  assert.equal(dropped.length, 1, '应记录 1 条被丢弃')
  assert.equal(dropped[0].sessionId, 'old')
  assert.ok(dropped[0].droppedAt > 0, '应带丢弃时间戳')
  assert.equal(dropped[0].reason, 'overflow')
})

test('缓冲-核心 丢弃记录取走后清空（避免重复审计）', () => {
  const buf = createReportBuffer({ maxLength: 1 })
  enqueueReport(buf, { sessionId: 'a', finishedAt: NOW, summary: '1' })
  enqueueReport(buf, { sessionId: 'b', finishedAt: NOW + 1000, summary: '2' })

  assert.equal(drainDropped(buf).length, 1)
  assert.equal(drainDropped(buf).length, 0, '第二次取应为空')
})

test('缓冲-核心 条目带完整字段', () => {
  const buf = createReportBuffer({ maxLength: 10 })
  enqueueReport(buf, {
    sessionId: 'session-aaaa1111',
    sessionName: '执行官',
    reportTo: 'session-bbbb2222',
    finishedAt: NOW,
    summary: '本轮完成',
    outboxPath: '/tmp/x.md',
  })

  const item = peekReport(buf)
  assert.equal(item.sessionId, 'session-aaaa1111')
  assert.equal(item.sessionName, '执行官')
  assert.equal(item.reportTo, 'session-bbbb2222')
  assert.equal(item.finishedAt, NOW)
  assert.equal(item.summary, '本轮完成')
  assert.equal(item.outboxPath, '/tmp/x.md')
  assert.ok(item.enqueuedAt > 0, '应有入队时间')
  assert.ok(item.attempts === 0, '初始重试次数应为 0')
})

test('缓冲-核心 shouldDrop 反映容量状态', () => {
  const buf = createReportBuffer({ maxLength: 2 })
  assert.equal(shouldDrop(buf), false, '空队列不应丢')
  enqueueReport(buf, { sessionId: 'a', finishedAt: NOW, summary: '1' })
  assert.equal(shouldDrop(buf), false, '未满不丢')
  enqueueReport(buf, { sessionId: 'b', finishedAt: NOW + 1, summary: '2' })
  assert.equal(shouldDrop(buf), true, '已满时再来一条就要丢')
})

test('缓冲-核心 drainReportBuffer 清空队列', () => {
  const buf = createReportBuffer({ maxLength: 10 })
  enqueueReport(buf, { sessionId: 'a', finishedAt: NOW, summary: '1' })
  const all = drainReportBuffer(buf)
  assert.equal(all.length, 1)
  assert.equal(bufferSize(buf), 0)
})

test('缓冲-核心 最大长度配置被夹到合法范围', () => {
  const tiny = createReportBuffer({ maxLength: 0 })
  assert.equal(tiny.maxLength, 1, '下限为 1')

  const neg = createReportBuffer({ maxLength: -5 })
  assert.equal(neg.maxLength, 1)

  const normal = createReportBuffer({ maxLength: 50 })
  assert.equal(normal.maxLength, 50)
})

/**
 * Read and clear the dropped list.
 *
 * @param {any} buf buffer
 * @returns {any[]} dropped entries
 */
function drainDropped(buf) {
  const out = buf.dropped.slice()
  buf.dropped.length = 0
  return out
}
