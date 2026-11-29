import { test } from 'node:test'
import assert from 'node:assert/strict'

import { formatSendResult } from '../lib/core.js'

/**
 * P0-4: 超时语义
 *
 * 旧行为: `!turnEnded && text === ''` 一律返回
 *   `[dispatched] session=... accepted=... elapsed=...ms`
 * 这把「等待超时」伪装成了「已投递成功」。调用方无法区分：
 *   - wait:false 的 fire-and-forget（确实不该等）
 *   - wait:true 但目标迟迟没结束（超时，需要警告）
 *
 * 新行为: 两者分开。
 *   - 未等待 (wait:false) → [dispatched]
 *   - 等待但超时        → [timeout] session=... turnEnded=false via=... elapsed=...ms
 */

test('P0-4 wait:false 已投递 → [dispatched]', () => {
  const out = formatSendResult({
    sessionId: 'session-aaaa1111',
    accepted: true,
    wait: false,
    turnEnded: false,
    text: '',
    elapsedMs: 3,
  })
  assert.ok(out.startsWith('[dispatched]'), out)
  assert.ok(out.includes('session=session-aaaa1111'))
})

test('P0-4 wait:true 超时 → [timeout]，不得伪装成 dispatched', () => {
  const out = formatSendResult({
    sessionId: 'session-aaaa1111',
    accepted: true,
    wait: true,
    turnEnded: false,
    via: 'timeout',
    text: '',
    elapsedMs: 180000,
  })
  assert.ok(out.startsWith('[timeout]'), out)
  assert.equal(out.includes('[dispatched]'), false, '超时不得出现 dispatched 字样')
  assert.ok(out.includes('turnEnded=false'))
  assert.ok(out.includes('via=timeout'))
  assert.ok(out.includes('elapsed=180000ms'))
})

test('P0-4 正常完成返回会话文本', () => {
  const out = formatSendResult({
    sessionId: 'session-aaaa1111',
    accepted: true,
    wait: true,
    turnEnded: true,
    text: '已完成',
    elapsedMs: 1200,
  })
  assert.equal(out, '[session session-aaaa1111] 已完成')
})

test('P0-4 截断时附加标记', () => {
  const out = formatSendResult({
    sessionId: 'session-aaaa1111',
    accepted: true,
    wait: true,
    turnEnded: true,
    text: '长文本',
    truncated: true,
    elapsedMs: 10,
  })
  assert.ok(out.includes('[truncated]'))
})
