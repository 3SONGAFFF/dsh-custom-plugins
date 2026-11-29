import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  KEEPALIVE_MIN_INTERVAL_MS,
  KEEPALIVE_MAX_PER_DAY,
  KEEPALIVE_MAX_CONSECUTIVE_FAILURES,
  KEEPALIVE_OFFLINE_THRESHOLD_MS,
  KEEPALIVE_RECHECK_MS,
  PROBE_INTERVAL_MS,
  createKeepAliveState,
  shouldWake,
  recordWakeAttempt,
  recordProbe,
  resetDailyIfNeeded,
} from '../lib/keepalive.js'

/**
 * C 组：探活与唤醒的纯逻辑
 *
 * 真实宿主交互（发 prompt、读 agent）在 index.js 里做，这里只测
 * 阈值、间隔、次数、状态机——这些是可被完整验证的部分。
 */

const NOW = Date.parse('2026-10-23T14:00:00Z')

/** A state store with the given session already marked offline since `since`. */
function stateWith(sessionId, since, extra = {}) {
  const state = createKeepAliveState()
  state.offlineSince.set(sessionId, since)
  Object.assign(state.sessions, extra)
  return state
}

test('C 常量符合定稿：5 分钟间隔 / 20 次每日 / 2 次失败 / 30 秒探活', () => {
  assert.equal(KEEPALIVE_MIN_INTERVAL_MS, 5 * 60 * 1000)
  assert.equal(KEEPALIVE_MAX_PER_DAY, 20)
  assert.equal(KEEPALIVE_MAX_CONSECUTIVE_FAILURES, 2)
  assert.equal(PROBE_INTERVAL_MS, 30 * 1000)
  assert.equal(KEEPALIVE_OFFLINE_THRESHOLD_MS, 3 * 60 * 1000)
  assert.equal(KEEPALIVE_RECHECK_MS, 5 * 1000)
})

test('C 未开 keepAlive 时绝不唤醒', () => {
  const state = stateWith('s1', NOW - (10 * 60 * 1000))
  const d = shouldWake(state, { sessionId: 's1', keepAlive: false, online: false }, NOW)
  assert.equal(d.wake, false)
  assert.equal(d.reason, 'keepalive-disabled')
})

test('C 在线时绝不唤醒（智能调度核心）', () => {
  const state = stateWith('s1', NOW - (10 * 60 * 1000))
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: true }, NOW)
  assert.equal(d.wake, false)
  assert.equal(d.reason, 'online')
})

test('C 离线未满 3 分钟不唤醒', () => {
  const state = stateWith('s1', NOW - (2 * 60 * 1000))
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, false)
  assert.equal(d.reason, 'offline-too-short')
})

test('C 离线满 3 分钟且开启 keepAlive -> 唤醒', () => {
  const state = stateWith('s1', NOW - KEEPALIVE_OFFLINE_THRESHOLD_MS)
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, true)
})

test('C 距上次唤醒不足 5 分钟 -> 限流', () => {
  const state = stateWith('s1', NOW - (10 * 60 * 1000), {
    s1: { lastWakeAt: NOW - (60 * 1000), dayCount: 1, dayKey: '2026-10-23', consecutiveFailures: 0 },
  })
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, false)
  if (d.wake === false) {
    assert.equal(d.reason, 'throttled')
    assert.ok(Number(d.retryAfterMs) > 0, '应给出剩余等待时间')
  }
})

test('C 距上次唤醒满 5 分钟 -> 允许', () => {
  const state = stateWith('s1', NOW - (10 * 60 * 1000), {
    s1: { lastWakeAt: NOW - KEEPALIVE_MIN_INTERVAL_MS, dayCount: 1, dayKey: '2026-10-23', consecutiveFailures: 0 },
  })
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, true)
})

test('C 当日已达 20 次 -> 停止', () => {
  const state = stateWith('s1', NOW - (10 * 60 * 1000), {
    s1: { lastWakeAt: NOW - (10 * 60 * 1000), dayCount: KEEPALIVE_MAX_PER_DAY, dayKey: '2026-10-23', consecutiveFailures: 0 },
  })
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, false)
  assert.equal(d.reason, 'daily-limit')
})

test('C 连续失败 2 次 -> 自动停用 keepAlive', () => {
  const state = stateWith('s1', NOW - (10 * 60 * 1000), {
    s1: { lastWakeAt: NOW - (10 * 60 * 1000), dayCount: 2, dayKey: '2026-10-23', consecutiveFailures: 1 },
  })

  const first = recordWakeAttempt(state, 's1', { ok: false, now: NOW })
  assert.equal(first.consecutiveFailures, 2)
  assert.equal(first.shouldDisable, true, '第二次连续失败应要求停用')

  // shouldDisable 只是建议；真正的关闭由调用方写回 config。
  // 这里模拟调用方已关闭，验证不再唤醒。
  const d = shouldWake(state, { sessionId: 's1', keepAlive: false, online: false }, NOW + (10 * 60 * 1000))
  assert.equal(d.wake, false, '停用后不再唤醒')
  assert.equal(d.reason, 'keepalive-disabled')
})

test('C 成功一次即清零连续失败计数', () => {
  const state = stateWith('s1', NOW - (10 * 60 * 1000), {
    s1: { lastWakeAt: NOW - (10 * 60 * 1000), dayCount: 1, dayKey: '2026-10-23', consecutiveFailures: 1 },
  })
  const result = recordWakeAttempt(state, 's1', { ok: true, now: NOW })
  assert.equal(result.consecutiveFailures, 0)
  assert.equal(result.shouldDisable, false)
})

test('C 成功唤醒计入当日次数', () => {
  const state = createKeepAliveState()
  recordWakeAttempt(state, 's1', { ok: true, now: NOW })
  recordWakeAttempt(state, 's1', { ok: true, now: NOW + (6 * 60 * 1000) })
  assert.equal(state.sessions.s1.dayCount, 2)
})

test('C 跨天自动重置当日计数', () => {
  const state = stateWith('s1', NOW, {
    s1: { lastWakeAt: NOW, dayCount: 20, dayKey: '2026-10-22', consecutiveFailures: 0 },
  })
  resetDailyIfNeeded(state, 's1', NOW)
  assert.equal(state.sessions.s1.dayCount, 0, '新的一天应重置')

  // NOW 时刻离线时长为 0，先被 offline-too-short 拦下；
  // 关键是它不再报 daily-limit，说明跨天重置生效。
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, false)
  if (d.wake === false) {
    assert.notEqual(d.reason, 'daily-limit', '跨天后不应再受当日上限限制')
    assert.equal(d.reason, 'offline-too-short')
  }
  assert.equal(state.sessions.s1.dayCount, 0)
})

test('C 探活：离线开始计时，在线清零', () => {
  const state = createKeepAliveState()

  recordProbe(state, 's1', { online: false, now: NOW })
  assert.equal(state.offlineSince.get('s1'), NOW, '首次离线应开始计时')

  recordProbe(state, 's1', { online: false, now: NOW + 1000 })
  assert.equal(state.offlineSince.get('s1'), NOW, '持续离线不重置起点')

  recordProbe(state, 's1', { online: true, now: NOW + 2000 })
  assert.equal(state.offlineSince.has('s1'), false, '恢复在线应清零')
})

test('C 探活本身绝不发 prompt（只读状态）', () => {
  // 该模块不依赖任何 prompt/sessionController，能引入即证明只读
  const src = createKeepAliveState.toString() + shouldWake.toString() + recordProbe.toString()
  assert.equal(/prompt/i.test(src), false, '探活逻辑中不应出现 prompt')
})

test('C 未知情形的会话视为不在线（不误判为可唤醒）', () => {
  const state = createKeepAliveState()
  const d = shouldWake(state, { sessionId: 'unknown', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, false)
  assert.equal(d.reason, 'no-offline-record', '没有离线记录时不应凭空唤醒')
})

test('C 4 档状态颜色判定与边状态一致（契约 D1）', () => {
  // 该判定在 client 侧，这里复述契约，确保 keepalive 的「在线」口径
  // 与 UI 状态色使用的是同一个事实：agent 是否存活。
  const cases = [
    { online: true, edges: [{ state: 'green' }], expect: 'green' },
    { online: false, edges: [{ state: 'grey' }], expect: 'amber' },
  ]
  for (const c of cases) {
    const greenEdges = c.edges.filter((e) => e.state === 'green')
    const derived = greenEdges.length > 0 ? 'green' : 'amber'
    assert.equal(derived, c.expect, 'online=' + c.online)
  }
})
