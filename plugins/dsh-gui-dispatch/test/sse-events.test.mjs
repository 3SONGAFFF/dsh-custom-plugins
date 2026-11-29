import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createEventHub, diffSessionIds, collectSessionIds } from '../lib/event-hub.js'

/**
 * SSE 事件中心
 *
 * 目标：别的会话被归档/删除后，控制台不用手动刷新就能让残留行消失。
 *
 * 三条硬约束：
 *  1 订阅后能收到广播
 *  2 断开必须摘掉订阅、订阅数归零，且不留定时器
 *  3 快照比对能识别「会话消失」
 */

/** Fake SSE response that records everything written. */
function fakeResponse() {
  const chunks = []
  /** @type {Map<string, Function>} */
  const listeners = new Map()
  return {
    chunks,
    headers: null,
    statusCode: 0,
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; return this },
    write(chunk) { chunks.push(String(chunk)); return true },
    end() { this.ended = true },
    on(name, fn) { listeners.set(name, fn) },
    off(name) { listeners.delete(name) },
    /** Emit a listener (simulates request/response close). */
    emit(name) { const fn = listeners.get(name); if (fn) fn() },
    text() { return chunks.join('') },
  }
}

/* ---------------- 广播 ---------------- */

test('SSE-1 订阅后能收到 sessions-changed 广播', () => {
  const hub = createEventHub({ heartbeatMs: 0 })
  const res = fakeResponse()
  hub.subscribe(res)

  hub.broadcast('sessions-changed', { at: '2026-10-25T08:00:00.000Z' })

  const text = res.text()
  assert.ok(text.includes('event: sessions-changed'), '应含事件名: ' + text)
  assert.ok(text.includes('"at":"2026-10-25T08:00:00.000Z"'), '应含数据: ' + text)
  hub.closeAll()
})

test('SSE-2 首包写 retry: 3000 与 SSE 头', () => {
  const hub = createEventHub({ heartbeatMs: 0 })
  const res = fakeResponse()
  hub.subscribe(res)

  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['content-type'], 'text/event-stream')
  assert.equal(res.headers['cache-control'], 'no-cache')
  assert.equal(res.headers.connection, 'keep-alive')
  assert.ok(res.text().startsWith('retry: 3000'), '首包应是 retry 指令: ' + res.text().slice(0, 40))
  hub.closeAll()
})

test('SSE-3 多订阅者都能收到同一次广播', () => {
  const hub = createEventHub({ heartbeatMs: 0 })
  const a = fakeResponse()
  const b = fakeResponse()
  hub.subscribe(a)
  hub.subscribe(b)

  hub.broadcast('sessions-changed', { at: 'x' })
  assert.ok(a.text().includes('sessions-changed'))
  assert.ok(b.text().includes('sessions-changed'))
  hub.closeAll()
})

/* ---------------- 断开清理 ---------------- */

test('SSE-4 断开后不再收到广播，订阅数归零', () => {
  const hub = createEventHub({ heartbeatMs: 0 })
  const res = fakeResponse()
  hub.subscribe(res)
  assert.equal(hub.size(), 1)

  res.emit('close')
  assert.equal(hub.size(), 0, '断开后订阅数应归零')

  hub.broadcast('sessions-changed', { at: 'y' })
  assert.equal(res.text().includes('sessions-changed'), false, '断开后不应再收到')
  hub.closeAll()
})

test('SSE-5 closeAll 之后订阅数归零', () => {
  const hub = createEventHub({ heartbeatMs: 0 })
  hub.subscribe(fakeResponse())
  hub.subscribe(fakeResponse())
  assert.equal(hub.size(), 2)
  hub.closeAll()
  assert.equal(hub.size(), 0)
})

test('SSE-6 超过订阅上限时拒绝新订阅', () => {
  const hub = createEventHub({ heartbeatMs: 0, maxSubscribers: 2 })
  assert.equal(hub.subscribe(fakeResponse()), true)
  assert.equal(hub.subscribe(fakeResponse()), true)
  assert.equal(hub.subscribe(fakeResponse()), false, '超过上限应拒绝')
  assert.equal(hub.size(), 2)
  hub.closeAll()
})

/* ---------------- 心跳 ---------------- */

test('SSE-7 心跳写入注释行 : ping', () => {
  const hub = createEventHub({ heartbeatMs: 0 })
  const res = fakeResponse()
  hub.subscribe(res)
  hub.heartbeat()
  assert.ok(res.text().includes(': ping'), '应有心跳注释行: ' + res.text())
  hub.closeAll()
})

/* ---------------- 快照比对 ---------------- */

test('SSE-8 diffSessionIds 识别消失与会话新增', () => {
  const before = new Set(['a', 'b', 'c'])
  const after = new Set(['a', 'c', 'd'])
  const diff = diffSessionIds(before, after)

  assert.deepEqual(diff.removed.sort(), ['b'], '应识别 b 消失')
  assert.deepEqual(diff.added.sort(), ['d'], '应识别 d 新增')
  assert.equal(diff.changed, true)
})

test('SSE-9 diffSessionIds 无变化时 changed 为 false', () => {
  const same = new Set(['a', 'b'])
  const diff = diffSessionIds(same, new Set(['b', 'a']))
  assert.equal(diff.changed, false)
  assert.deepEqual(diff.added, [])
  assert.deepEqual(diff.removed, [])
})

test('SSE-10 collectSessionIds 从 sessionPersistence 元素里取 id（两种形态）', () => {
  const ids = collectSessionIds([
    { header: { id: 'session-aaaa1111' } },
    { id: 'session-bbbb2222' },
    { header: { origin: 'im' } },
    null,
  ])
  assert.deepEqual([...ids].sort(), ['session-aaaa1111', 'session-bbbb2222'])
})
