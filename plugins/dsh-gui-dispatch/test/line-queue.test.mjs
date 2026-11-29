import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createLinePool,
  acquireLine,
  releaseLine,
  lineUsageOf,
  resetLinePool,
} from '../lib/line-queue.js'

/**
 * 多对话线队列 —— 核心
 *
 * 语义（见 docs/多对话线队列语义.md）:
 *  - 对话线 = 出站排队位，不代表并行
 *  - 线内严格 FIFO；跨线无顺序保证
 *  - 选序号最小的空闲线；全忙返回 saturated，不排队等待
 *  - 纯内存态，重载清空
 */

test('线池 初始全部空闲', () => {
  const pool = createLinePool()
  const usage = lineUsageOf(pool, 'session-aaaa1111', 3)
  assert.equal(usage.total, 3)
  assert.equal(usage.busy, 0)
  assert.equal(usage.idle, 3)
})

test('线池 选序号最小的空闲线', () => {
  const pool = createLinePool()
  const first = acquireLine(pool, 'session-a1', 3)
  assert.equal(first.ok, true)
  if (first.ok) assert.equal(first.line, 0, '第一条应拿到 line 0')

  const second = acquireLine(pool, 'session-a1', 3)
  if (second.ok) assert.equal(second.line, 1, '第二条应拿到 line 1')

  const third = acquireLine(pool, 'session-a1', 3)
  if (third.ok) assert.equal(third.line, 2, '第三条应拿到 line 2')
})

test('线池 全忙时返回 saturated', () => {
  const pool = createLinePool()
  acquireLine(pool, 'session-a1', 2)
  acquireLine(pool, 'session-a1', 2)

  const third = acquireLine(pool, 'session-a1', 2)
  assert.equal(third.ok, false)
  assert.equal(third.reason, 'saturated')
})

test('线池 释放后可重新获取', () => {
  const pool = createLinePool()
  const a = acquireLine(pool, 'session-a1', 2)
  acquireLine(pool, 'session-a1', 2)

  // 全忙
  assert.equal(acquireLine(pool, 'session-a1', 2).ok, false)

  // 释放 line 0
  if (a.ok) releaseLine(pool, 'session-a1', a.line)

  const again = acquireLine(pool, 'session-a1', 2)
  assert.equal(again.ok, true)
  if (again.ok) assert.equal(again.line, 0, '应复用刚刚释放的 line 0')
})

test('线池 不同会话的线互不影响', () => {
  const pool = createLinePool()
  acquireLine(pool, 'session-a1', 1)
  acquireLine(pool, 'session-a1', 1) // 满了

  const other = acquireLine(pool, 'session-b2', 1)
  assert.equal(other.ok, true, '其他会话应仍有自己的线')
  if (other.ok) assert.equal(other.line, 0)
})

test('线池 usage 反映占用情况', () => {
  const pool = createLinePool()
  acquireLine(pool, 'session-a1', 3)
  acquireLine(pool, 'session-a1', 3)

  const usage = lineUsageOf(pool, 'session-a1', 3)
  assert.equal(usage.total, 3)
  assert.equal(usage.busy, 2)
  assert.equal(usage.idle, 1)
})

test('线池 统计最近 5 分钟饱和次数', () => {
  const pool = createLinePool()
  acquireLine(pool, 'session-a1', 1)
  // 触发饱和
  acquireLine(pool, 'session-a1', 1)
  acquireLine(pool, 'session-a1', 1)
  acquireLine(pool, 'session-a1', 1)

  const usage = lineUsageOf(pool, 'session-a1', 1)
  assert.equal(usage.saturatedLast5m, 3, '应记录 3 次满拒绝')
})

test('线池 线数变小时不强断已在跑的线', () => {
  const pool = createLinePool()
  acquireLine(pool, 'session-a1', 5)
  acquireLine(pool, 'session-a1', 5)
  acquireLine(pool, 'session-a1', 5)
  assert.equal(lineUsageOf(pool, 'session-a1', 5).busy, 3)

  // 配置从 5 改成 2：已占用的 3 条不被打断
  const usage = lineUsageOf(pool, 'session-a1', 2)
  assert.equal(usage.busy, 3, '统计口径要反映真实占用，不因改小而虚报')
  assert.equal(usage.idle, 0, '改到 2 时没有空闲线')

  // 新派单应被拒（因为 0..1 都被占）
  const next = acquireLine(pool, 'session-a1', 2)
  assert.equal(next.ok, false, '线数改小后新派单应被拒')
})

test('线池 清空后占用归零（模拟重载）', () => {
  const pool = createLinePool()
  acquireLine(pool, 'session-a1', 3)
  acquireLine(pool, 'session-b2', 2)
  assert.equal(lineUsageOf(pool, 'session-a1', 3).busy, 1)

  resetLinePool(pool)

  assert.equal(lineUsageOf(pool, 'session-a1', 3).busy, 0, '清空后应全空闲')
  assert.equal(lineUsageOf(pool, 'session-b2', 2).busy, 0)
})

test('线池 释放未占用的线是安全的（幂等）', () => {
  const pool = createLinePool()
  // 没获取就释放
  assert.doesNotThrow(() => releaseLine(pool, 'session-a1', 0))
  assert.equal(lineUsageOf(pool, 'session-a1', 1).busy, 0)
})

test('线池 线数下限 1 时单线工作正常', () => {
  const pool = createLinePool()
  const a = acquireLine(pool, 'session-a1', 1)
  assert.equal(a.ok, true)
  if (a.ok) assert.equal(a.line, 0)

  assert.equal(acquireLine(pool, 'session-a1', 1).ok, false)

  releaseLine(pool, 'session-a1', 0)
  assert.equal(acquireLine(pool, 'session-a1', 1).ok, true)
})
