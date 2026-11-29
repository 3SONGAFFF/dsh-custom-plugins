import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assertNotSelfDispatch } from '../lib/core.js'

/**
 * P0-3: 自派单死锁
 *
 * 若 target.sessionId === callerSession，`ctx.sessionController.prompt()` 会向
 * 「自己」投递一条用户消息。该会话正处在工具调用中（waitForTurn 会等它自己
 * 结束），于是形成死锁：它在等自己回复，而自己永远等不到工具返回。
 *
 * 必须在进入 promptResilient 之前就用 dispatch/self 拒绝。
 */

test('P0-3 目标是调用方自己 → dispatch/self', () => {
  assert.throws(
    () => assertNotSelfDispatch('session-aaaa1111', 'session-aaaa1111'),
    (/** @type {any} */ e) => e.code === 'dispatch/self',
  )
})

test('P0-3 不同会话可通过', () => {
  assert.doesNotThrow(() => assertNotSelfDispatch('session-aaaa1111', 'session-bbbb2222'))
})

test('P0-3 无调用方信息时放行（不为未知情况编造错误）', () => {
  assert.doesNotThrow(() => assertNotSelfDispatch('session-aaaa1111', null))
  assert.doesNotThrow(() => assertNotSelfDispatch('session-aaaa1111', undefined))
  assert.doesNotThrow(() => assertNotSelfDispatch('session-aaaa1111', ''))
})

test('P0-3 调用方 id 带空白也判为自派单（先 trim 再比较）', () => {
  assert.throws(
    () => assertNotSelfDispatch('session-aaaa1111', '  session-aaaa1111  '),
    (/** @type {any} */ e) => e.code === 'dispatch/self',
  )
})
