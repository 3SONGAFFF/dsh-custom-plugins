import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_SUPPRESS_CONFIG,
  createSuppressState,
  decideSuppress,
  recordReport,
  isQuietHour,
  parseHHMM,
  resolveSuppressConfig,
} from '../lib/report-suppress.js'

/**
 * 汇报抑制规则（入队前判定，不是发送后过滤）
 *
 * 目标是「不打扰」：
 *   1 短回合（<30s 且无工具调用）不报 —— 确认类、闲聊类
 *   2 空回合（无 assistant 文本）不报
 *   3 同会话 10 分钟已报满 3 条 → 后续合并成一条汇总，每 10 分钟最多 1 条
 *   4 夜间 23:00-08:00 只报 failed / blocked
 *
 * 时钟全部注入，不许真等时间。
 */

/** 固定基准时刻：2026-10-24 14:00 本地时间（白天）。 */
const DAY = new Date(2026, 9, 24, 14, 0, 0, 0).getTime()
/** 夜间时刻：2026-10-24 23:30 本地时间。 */
const NIGHT = new Date(2026, 9, 24, 23, 30, 0, 0).getTime()

/** 一个普通「值得报」的回合：60 秒、有工具调用、有文本、成功。 */
function normalTurn(overrides = {}) {
  return {
    sessionId: 'session-aaaa1111',
    turn: 1,
    durationMs: 60000,
    toolCalls: 2,
    hasText: true,
    status: 'done',
    kind: 'report',
    ...overrides,
  }
}

/* ---------------- 缺省配置 ---------------- */

test('抑制-配置 缺省值符合规格', () => {
  assert.equal(DEFAULT_SUPPRESS_CONFIG.shortTurnMs, 30000)
  assert.equal(DEFAULT_SUPPRESS_CONFIG.perSession10min, 3)
  assert.equal(DEFAULT_SUPPRESS_CONFIG.quietHours.start, '23:00')
  assert.equal(DEFAULT_SUPPRESS_CONFIG.quietHours.end, '08:00')
})

test('抑制-配置 部分覆盖时用缺省补齐', () => {
  const cfg = resolveSuppressConfig({ shortTurnMs: 10000 })
  assert.equal(cfg.shortTurnMs, 10000)
  assert.equal(cfg.perSession10min, 3, '未指定的应是缺省')
  assert.equal(cfg.quietHours.start, '23:00')
})

/* ---------------- 规则 1：短回合 ---------------- */

test('抑制-1 20 秒且无工具调用 -> 不报，原因 short-turn', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ durationMs: 20000, toolCalls: 0 }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, true)
  assert.equal(verdict.reason, 'short-turn')
})

test('抑制-1b 60 秒且有工具调用 -> 报', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(state, normalTurn(), DEFAULT_SUPPRESS_CONFIG, DAY)
  assert.equal(verdict.suppress, false)
})

test('抑制-1c 短但【有】工具调用 -> 报（工具说明真干活了）', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ durationMs: 5000, toolCalls: 3 }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, false, '有工具调用就不算闲聊')
})

test('抑制-1d 长但无工具调用 -> 报（不是短回合）', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ durationMs: 45000, toolCalls: 0 }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, false)
})

/* ---------------- 规则 2：空回合 ---------------- */

test('抑制-2 空回合（无 assistant 文本）-> 不报', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ hasText: false }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, true)
  assert.equal(verdict.reason, 'empty-turn')
})

test('抑制-2b 空白文本也算空回合', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ hasText: false, text: '   \n  ' }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, true)
  assert.equal(verdict.reason, 'empty-turn')
})

/* ---------------- 规则 3：频率上限 ---------------- */

test('抑制-3 前 3 条正常报，第 4 条合并为一条汇总', () => {
  const state = createSuppressState()
  const cfg = DEFAULT_SUPPRESS_CONFIG
  const sid = 'session-aaaa1111'

  // 前三条：正常
  for (let i = 0; i < 3; i += 1) {
    const v = decideSuppress(state, normalTurn({ turn: i + 1 }), cfg, DAY + (i * 1000))
    assert.equal(v.suppress, false, '第 ' + (i + 1) + ' 条应正常报')
    recordReport(state, sid, DAY + (i * 1000))
  }

  // 第 4 条：合并（产出汇总，不单独报）
  const fourth = decideSuppress(state, normalTurn({ turn: 4 }), cfg, DAY + 4000)
  assert.equal(fourth.suppress, false, '第 4 条不丢弃，转成汇总')
  assert.equal(fourth.merge, true, '第 4 条应被合并')

  recordReport(state, sid, DAY + 4000)

  // 第 5 条：10 分钟内已有汇总 -> 抑制
  const fifth = decideSuppress(state, normalTurn({ turn: 5 }), cfg, DAY + 5000)
  assert.equal(fifth.suppress, true)
  assert.equal(fifth.reason, 'rate-limited')
})

test('抑制-3b 10 分钟窗口过后恢复单独上报', () => {
  const state = createSuppressState()
  const cfg = DEFAULT_SUPPRESS_CONFIG
  const sid = 'session-aaaa1111'

  for (let i = 0; i < 3; i += 1) recordReport(state, sid, DAY + (i * 1000))
  const merged = decideSuppress(state, normalTurn({ turn: 4 }), cfg, DAY + 4000)
  assert.equal(merged.merge, true)
  recordReport(state, sid, DAY + 4000)

  // 11 分钟之后：窗口清了，应恢复正常
  const later = decideSuppress(state, normalTurn({ turn: 5 }), cfg, DAY + 4000 + (11 * 60 * 1000))
  assert.equal(later.suppress, false)
  assert.equal(later.merge, false, '窗口过后不再合并')
})

test('抑制-3c 不同会话互不影响', () => {
  const state = createSuppressState()
  const cfg = DEFAULT_SUPPRESS_CONFIG
  const a = 'session-aaaa1111'
  for (let i = 0; i < 3; i += 1) recordReport(state, a, DAY + (i * 1000))

  const other = decideSuppress(
    state,
    normalTurn({ sessionId: 'session-bbbb2222' }),
    cfg,
    DAY + 4000,
  )
  assert.equal(other.suppress, false, '别的会话不该被牵连')
})

/* ---------------- 规则 4：夜间静默 ---------------- */

test('抑制-4 夜间成功类 -> 不报', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(state, normalTurn(), DEFAULT_SUPPRESS_CONFIG, NIGHT)
  assert.equal(verdict.suppress, true)
  assert.equal(verdict.reason, 'quiet-hours')
})

test('抑制-4b 夜间失败类 -> 报', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ status: 'failed' }),
    DEFAULT_SUPPRESS_CONFIG,
    NIGHT,
  )
  assert.equal(verdict.suppress, false, '失败必须报，夜间也报')
})

test('抑制-4c 夜间 blocked -> 报', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ kind: 'blocked', status: 'failed' }),
    DEFAULT_SUPPRESS_CONFIG,
    NIGHT,
  )
  assert.equal(verdict.suppress, false)
})

test('抑制-4d 夜间 timeout（未知）-> 不报（不是明确的失败）', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ status: 'timeout' }),
    DEFAULT_SUPPRESS_CONFIG,
    NIGHT,
  )
  assert.equal(verdict.suppress, true, '未知状态夜间不报，避免噪音')
  assert.equal(verdict.reason, 'quiet-hours')
})

test('抑制-4e 白天成功类 -> 报', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(state, normalTurn(), DEFAULT_SUPPRESS_CONFIG, DAY)
  assert.equal(verdict.suppress, false)
})

/* ---------------- 夜间区间判定（跨午夜） ---------------- */

test('抑制-区间 解析 HH:MM', () => {
  assert.equal(parseHHMM('23:00'), 23 * 60)
  assert.equal(parseHHMM('08:00'), 8 * 60)
  assert.equal(parseHHMM('bad'), null)
  assert.equal(parseHHMM('99:99'), null)
})

test('抑制-区间 23:00-08:00 跨午夜判定', () => {
  const cfg = DEFAULT_SUPPRESS_CONFIG
  const at = (h, m) => new Date(2026, 9, 24, h, m, 0, 0).getTime()

  assert.equal(isQuietHour(at(23, 0), cfg), true, '23:00 应静默')
  assert.equal(isQuietHour(at(23, 59), cfg), true)
  assert.equal(isQuietHour(at(0, 0), cfg), true, '午夜应静默')
  assert.equal(isQuietHour(at(7, 59), cfg), true)
  assert.equal(isQuietHour(at(8, 0), cfg), false, '08:00 应结束静默')
  assert.equal(isQuietHour(at(12, 0), cfg), false)
  assert.equal(isQuietHour(at(22, 59), cfg), false, '22:59 还没到静默')
})

test('抑制-区间 非跨午夜区间也能正确判定', () => {
  const cfg = resolveSuppressConfig({ quietHours: { start: '01:00', end: '05:00' } })
  const at = (h) => new Date(2026, 9, 24, h, 0, 0, 0).getTime()
  assert.equal(isQuietHour(at(1), cfg), true)
  assert.equal(isQuietHour(at(3), cfg), true)
  assert.equal(isQuietHour(at(5), cfg), false)
  assert.equal(isQuietHour(at(23), cfg), false)
})

/* ---------------- 规则优先级 ---------------- */

test('抑制-优先级 空回合优先于短回合', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ hasText: false, durationMs: 1000, toolCalls: 0 }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.reason, 'empty-turn', '空回合是最根本的理由')
})

test('抑制-优先级 失败回合不被短回合规则吞掉', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ durationMs: 1000, toolCalls: 0, status: 'failed' }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, false, '失败必须报，哪怕回合很短')
})

/* ---------------- 回合统计（时长 + 工具调用） ---------------- */

import {
  createTurnStats,
  noteEvent,
  latestTurnStats,
  forgetSession,
} from '../lib/turn-stats.js'

test('统计 turn/start -> tool/call x2 -> turn/end 得出时长与工具数', () => {
  const stats = createTurnStats()
  const sid = 'session-aaaa1111'
  noteEvent(stats, sid, { type: 'turn/start' }, DAY)
  noteEvent(stats, sid, { type: 'tool/call' }, DAY + 1000)
  noteEvent(stats, sid, { type: 'tool/call' }, DAY + 2000)
  noteEvent(stats, sid, { type: 'turn/end' }, DAY + 5000)

  const got = latestTurnStats(stats, sid)
  assert.equal(got.durationMs, 5000)
  assert.equal(got.toolCalls, 2)
})

test('统计 未见过 turn/start 的回合时长记 0（不臆造）', () => {
  const stats = createTurnStats()
  const sid = 'session-aaaa1111'
  noteEvent(stats, sid, { type: 'turn/end' }, DAY)
  const got = latestTurnStats(stats, sid)
  assert.equal(got.durationMs, 0, '冷启动/重放不臆造时长')
  assert.equal(got.toolCalls, 0)
})

test('统计 新一轮重置工具计数', () => {
  const stats = createTurnStats()
  const sid = 'session-aaaa1111'
  noteEvent(stats, sid, { type: 'turn/start' }, DAY)
  noteEvent(stats, sid, { type: 'tool/call' }, DAY + 100)
  noteEvent(stats, sid, { type: 'turn/end' }, DAY + 1000)
  assert.equal(latestTurnStats(stats, sid).toolCalls, 1)

  noteEvent(stats, sid, { type: 'turn/start' }, DAY + 2000)
  noteEvent(stats, sid, { type: 'turn/end' }, DAY + 3000)
  assert.equal(latestTurnStats(stats, sid).toolCalls, 0, '新回合应从 0 开始')
})

test('统计 会话之间互不干扰', () => {
  const stats = createTurnStats()
  noteEvent(stats, 'session-aaaa1111', { type: 'turn/start' }, DAY)
  noteEvent(stats, 'session-bbbb2222', { type: 'turn/start' }, DAY + 5000)
  noteEvent(stats, 'session-bbbb2222', { type: 'tool/call' }, DAY + 6000)
  noteEvent(stats, 'session-bbbb2222', { type: 'turn/end' }, DAY + 9000)

  assert.equal(latestTurnStats(stats, 'session-bbbb2222').durationMs, 4000)
  assert.equal(latestTurnStats(stats, 'session-bbbb2222').toolCalls, 1)
  assert.equal(latestTurnStats(stats, 'session-aaaa1111').durationMs, 0, 'A 还没结束')
})

test('统计 未知事件与非法输入被忽略', () => {
  const stats = createTurnStats()
  assert.doesNotThrow(() => {
    noteEvent(stats, '', { type: 'turn/start' }, DAY)
    noteEvent(stats, 's', null, DAY)
    noteEvent(stats, 's', { type: 123 }, DAY)
    noteEvent(stats, 's', { type: 'whatever' }, DAY)
  })
})

test('统计 清除会话', () => {
  const stats = createTurnStats()
  noteEvent(stats, 's', { type: 'turn/end' }, DAY)
  forgetSession(stats, 's')
  assert.equal(latestTurnStats(stats, 's').durationMs, 0)
})

/* ---------------- 时长未知时不套用短回合规则 ---------------- */

test('抑制-短回合 时长未知（未观测）-> 不抑制，避免静默吞掉', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ durationMs: 0, toolCalls: 0, durationKnown: false }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, false, '没有证据就假设「短」会吞掉该报的汇报')
})

test('抑制-短回合 时长已知且确实短 -> 仍抑制', () => {
  const state = createSuppressState()
  const verdict = decideSuppress(
    state,
    normalTurn({ durationMs: 0, toolCalls: 0, durationKnown: true }),
    DEFAULT_SUPPRESS_CONFIG,
    DAY,
  )
  assert.equal(verdict.suppress, true)
  assert.equal(verdict.reason, 'short-turn')
})

test('统计 observed 标记：没见过 turn/start 为 false', () => {
  const stats = createTurnStats()
  const sid = 'session-aaaa1111'
  assert.equal(latestTurnStats(stats, sid).observed, false)

  noteEvent(stats, sid, { type: 'turn/end' }, DAY)
  assert.equal(latestTurnStats(stats, sid).observed, false, '重放回合不应声称观测到')

  noteEvent(stats, sid, { type: 'turn/start' }, DAY + 1000)
  noteEvent(stats, sid, { type: 'turn/end' }, DAY + 3000)
  assert.equal(latestTurnStats(stats, sid).observed, true)
  assert.equal(latestTurnStats(stats, sid).durationMs, 2000)
})
