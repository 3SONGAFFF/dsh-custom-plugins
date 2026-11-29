import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ReceiptGuard } from '../lib/core.js'

/**
 * P0-6: 回执去重与 TTL
 *
 * 旧实现:
 *   - `receiptSentFor` 是永久 Set，dispatchId 永不清理 → 无界增长
 *   - `receiptSuppressed` 按 replyTo 记录，且只在投递期间短暂持有；
 *     并发两次投递到同一 replyTo 时，第二个会被误判为「正在抑制」而丢回执
 *
 * 新实现 ReceiptGuard:
 *   - 按 dispatchId 记录，带 TTL（默认 10 分钟）自动过期
 *   - 抑制按 dispatchId 记录，不再与 replyTo 挂钩（并发同 replyTo 不互相干扰）
 *   - 提供 size() 便于观测无界增长
 */

const T0 = 1_000_000

test('P0-6 同一 dispatchId 只允许回执一次', () => {
  const g = new ReceiptGuard({ ttlMs: 600_000 })
  assert.equal(g.canSend('d1', T0), true)
  g.markSent('d1', T0)
  assert.equal(g.canSend('d1', T0 + 1), false, '重复回执必须被拒')
})

test('P0-6 不同 dispatchId 互不影响', () => {
  const g = new ReceiptGuard({ ttlMs: 600_000 })
  g.markSent('d1', T0)
  assert.equal(g.canSend('d2', T0), true)
})

test('P0-6 TTL 到期后可再次发送（记录被清理）', () => {
  const g = new ReceiptGuard({ ttlMs: 1000 })
  g.markSent('d1', T0)
  assert.equal(g.canSend('d1', T0 + 500), false)
  assert.equal(g.canSend('d1', T0 + 1001), true, '超过 TTL 应视为已过期')
})

test('P0-6 过期记录会被清扫，size 不会无界增长', () => {
  const g = new ReceiptGuard({ ttlMs: 1000 })
  for (let i = 0; i < 100; i += 1) g.markSent('d' + i, T0)
  assert.equal(g.size(), 100)
  // 1 秒后再写入一条，触发清扫
  g.markSent('late', T0 + 2000)
  assert.equal(g.size(), 1, '过期记录应被清除，只保留新记录')
})

test('P0-6 抑制按 dispatchId：并发同 replyTo 不互相丢回执', () => {
  const g = new ReceiptGuard({ ttlMs: 600_000 })
  // 两个 dispatch 同时向同一个 replyTo 投递
  g.markSuppressed('d1', T0)
  g.markSuppressed('d2', T0)
  // d1 完成时解除自己的抑制，不应影响 d2
  g.clearSuppressed('d1')
  assert.equal(g.isSuppressed('d2', T0), true, 'd2 的抑制不应被 d1 清除')
  assert.equal(g.isSuppressed('d1', T0), false)
})

test('P0-6 抑制也会 TTL 过期', () => {
  const g = new ReceiptGuard({ ttlMs: 1000 })
  g.markSuppressed('d1', T0)
  assert.equal(g.isSuppressed('d1', T0 + 500), true)
  assert.equal(g.isSuppressed('d1', T0 + 1001), false)
})
