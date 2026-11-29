import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isAgentIdle } from '../lib/core.js'

/**
 * P0-2: gui_wait 空转
 *
 * 旧行为: gui_wait 无条件进入 waitForTurn 轮询，直到 timeoutMs 用尽。
 *   但若目标 agent 根本不存在（冷会话）或已 idle，它不可能再产生新的
 *   turn/end —— 轮询注定空转到超时，既浪费 180s 也让调用方误以为在等。
 *
 * 新行为: 进入轮询前先判 idle；idle 或 agent 不存在时立即返回
 *   { ended: true, via: 'idle' }。
 */

test('P0-2 agent 不存在（冷会话）视为 idle', () => {
  assert.equal(isAgentIdle(undefined), true)
  assert.equal(isAgentIdle(null), true)
})

test('P0-2 status=idle 视为 idle', () => {
  assert.equal(isAgentIdle({ status: 'idle' }), true)
})

test('P0-2 status=running 不算 idle（需要等）', () => {
  assert.equal(isAgentIdle({ status: 'running' }), false)
})

test('P0-2 未知 status 保守判为「不空闲」（宁可等，不误报完成）', () => {
  assert.equal(isAgentIdle({ status: undefined }), false)
  assert.equal(isAgentIdle({ status: 'thinking' }), false)
  assert.equal(isAgentIdle({}), false)
})
