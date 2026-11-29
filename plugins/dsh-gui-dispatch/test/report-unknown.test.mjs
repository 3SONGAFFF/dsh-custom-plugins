import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createReportBuffer, enqueueReport, bufferSize } from '../lib/report-buffer.js'
import { recordUnknownOnStartup } from '../lib/report-consumer.js'

/**
 * 三级缓冲 —— 重载留痕
 *
 * 队列是内存态，插件重载会丢。丢掉的条目不能静默消失：
 * 启动时若有残留（这里指上一次运行留下的标记），必须记 report-unknown，
 * 且【不自动重发】（避免重复送达）。
 */

const NOW = Date.parse('2026-10-23T17:00:00Z')

test('重载 无残留时不产生任何纪录', () => {
  const recorded = []
  const result = recordUnknownOnStartup({
    leftover: [],
    record: (entry) => recorded.push(entry),
  })
  assert.equal(result.unknown, 0)
  assert.equal(recorded.length, 0)
})

test('重载 有残留时逐条记 report-unknown', () => {
  const recorded = []
  const leftover = [
    { sessionId: 'session-aaaa1111', reportTo: 'session-boss0001', finishedAt: NOW, summary: 'A' },
    { sessionId: 'session-bbbb2222', reportTo: 'session-boss0001', finishedAt: NOW + 1000, summary: 'B' },
  ]
  const result = recordUnknownOnStartup({
    leftover,
    record: (entry) => recorded.push(entry),
  })

  assert.equal(result.unknown, 2)
  assert.equal(recorded.length, 2)
  for (const entry of recorded) {
    assert.equal(entry.action, 'report-unknown', 'action 应为 report-unknown')
  }
  assert.equal(recorded[0].sessionId, 'session-aaaa1111')
  assert.equal(recorded[1].sessionId, 'session-bbbb2222')
})

test('重载 不自动重发：不调用任何 send', () => {
  const sent = []
  recordUnknownOnStartup({
    leftover: [{ sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'x' }],
    record: () => {},
    send: (item) => { sent.push(item); return Promise.resolve({ ok: true }) },
  })
  assert.equal(sent.length, 0, '重载后不得自动重发')
})

test('重载 纪录含入队时间与摘要，便于人工补发', () => {
  const recorded = []
  recordUnknownOnStartup({
    leftover: [{
      sessionId: 'session-aaaa1111',
      reportTo: 'session-boss0001',
      finishedAt: NOW,
      enqueuedAt: NOW + 500,
      summary: '本轮完成',
      attempts: 1,
    }],
    record: (entry) => recorded.push(entry),
  })

  const entry = recorded[0]
  assert.equal(entry.sessionId, 'session-aaaa1111')
  assert.equal(entry.enqueuedAt, NOW + 500, '应保留入队时间')
  assert.equal(entry.summary, '本轮完成', '应保留摘要便于人工补发')
  assert.equal(entry.attempts, 1, '应保留最后尝试次数')
})

test('重载 队列残留可被枚举用于留痕', () => {
  const buf = createReportBuffer({ maxLength: 10 })
  enqueueReport(buf, { sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'x' })
  enqueueReport(buf, { sessionId: 's2', reportTo: 'boss', finishedAt: NOW + 1, summary: 'y' })
  assert.equal(bufferSize(buf), 2)
  // 重载前的现场快照就是这些条目
  const snapshot = buf.queue.slice()
  assert.equal(snapshot.length, 2)
  assert.equal(snapshot[0].sessionId, 's1')
})
