import { test } from 'node:test'
import assert from 'node:assert/strict'

import { canCall, compileRules, diffRules } from '../lib/comm-core.js'

/**
 * 阶段一 · 交付2：comm-core 三个纯函数
 *
 * canCall 的 7 条判定分支（顺序即优先级）：
 *   1 comm/session-not-configured  (from 不在簿)
 *   2 comm/session-not-configured  (to 不在簿)
 *   3 comm/lines-disabled          (from.lines.enabled !== true)
 *   4 comm/lines-invalid           (count 越界)
 *   5 comm/not-authorized-out      (from.peers 不含 to，且无有效通配)
 *   6 comm/not-authorized-in       (to.acceptFrom 不含 from)
 *   7 comm/stale-rule              (运行时规则未覆盖这条边)
 */

function book(overrides = {}) {
  return {
    version: 2,
    workspaces: [
      {
        id: 'ws-a',
        name: 'A组',
        reportBuffer: { maxLength: 100, timeoutMs: 30000, maxRetries: 2, minIntervalMs: 1200 },
        sessions: [
          {
            id: 'session-a', name: 'A', role: '', createdAt: 1,
            lines: { count: 1, enabled: true },
            peers: ['session-b'], acceptFrom: [], acceptExternal: false, isSupervisor: false,
            ...(overrides.a ?? {}),
          },
          {
            id: 'session-b', name: 'B', role: '', createdAt: 1,
            lines: { count: 1, enabled: true },
            peers: [], acceptFrom: ['session-a'], acceptExternal: false, isSupervisor: false,
            ...(overrides.b ?? {}),
          },
          {
            id: 'session-boss', name: '总管', role: '', createdAt: 1,
            lines: { count: 1, enabled: true },
            peers: ['*'], acceptFrom: ['session-a', 'session-b'], acceptExternal: false, isSupervisor: true,
            ...(overrides.boss ?? {}),
          },
        ],
      },
    ],
  }
}

/* ---------------- 分支 1 / 2：会话未配置 ---------------- */

test('comm-canCall-1 发出方未在簿内 -> session-not-configured', () => {
  const r = canCall('session-ghost', 'session-b', book())
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/session-not-configured')
  assert.match(r.reason, /发出方|from/)
})

test('comm-canCall-2 目标方未在簿内 -> session-not-configured', () => {
  const r = canCall('session-a', 'session-ghost', book())
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/session-not-configured')
  assert.match(r.reason, /目标|to/)
})

/* ---------------- 分支 3：通讯口关闭 ---------------- */

test('comm-canCall-3 发出方通讯口关闭 -> lines-disabled', () => {
  const r = canCall('session-a', 'session-b', book({ a: { lines: { count: 1, enabled: false } } }))
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/lines-disabled')
})

/* ---------------- 分支 4：line count 非法 ---------------- */

test('comm-canCall-4 lines.count 越界 -> lines-invalid', () => {
  const r = canCall('session-a', 'session-b', book({ a: { lines: { count: 0, enabled: true } } }))
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/lines-invalid')
})

test('comm-canCall-4b lines.count 超过上限 10 -> lines-invalid', () => {
  const r = canCall('session-a', 'session-b', book({ a: { lines: { count: 11, enabled: true } } }))
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.code, 'comm/lines-invalid')
})

/* ---------------- 分支 5：出站未授权 ---------------- */

test('comm-canCall-5 发出方 peers 不含目标 -> not-authorized-out', () => {
  const r = canCall('session-a', 'session-boss', book())
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/not-authorized-out')
})

/* ---------------- 分支 6：入站未授权 ---------------- */

test('comm-canCall-6 目标 acceptFrom 不含发出方 -> not-authorized-in', () => {
  const b = book()
  // A 授权呼叫 B，但把 B 的 acceptFrom 清空
  b.workspaces[0].sessions[1].acceptFrom = []
  const r = canCall('session-a', 'session-b', b)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/not-authorized-in')
})

/* ---------------- 分支 7：运行时规则过期 ---------------- */

test('comm-canCall-7 运行时规则未覆盖该边 -> stale-rule', () => {
  const b = book()
  const sets = compileRules(b)
  // 用一个空的运行时规则集模拟「UI 改了但没同步」
  /** @type {any} */
  const staleRuntime = { edges: new Set(), wildcardSessions: [], sessionIds: [], compiledAt: new Date().toISOString(), hash: 'x', diagnostics: [] }
  const r = canCall('session-a', 'session-b', b, staleRuntime)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/stale-rule')
  // 用正确的规则集则应通过
  const ok = canCall('session-a', 'session-b', b, sets)
  assert.equal(ok.ok, true, JSON.stringify(ok))
})

/* ---------------- 通过路径 ---------------- */

test('comm-canCall-0 双边授权 -> ok', () => {
  const b = book()
  const r = canCall('session-a', 'session-b', b, compileRules(b))
  assert.equal(r.ok, true)
})

/* ---------------- 决断 5：通配授权 ---------------- */

test('comm-wildcard 总管类会话 peers=["*"] 可呼叫任意已登记会话', () => {
  const b = book()
  b.workspaces[0].sessions[2].acceptFrom = ['session-a', 'session-b'] // boss 接受 A/B
  const r = canCall('session-boss', 'session-a', b, compileRules(b))
  // A 的 acceptFrom 为空，所以入站仍被拒 —— 证明通配只解决出站
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/not-authorized-in')
})

test('comm-wildcard 通配在 compileRules 里展开为具体边', () => {
  const b = book()
  b.workspaces[0].sessions[0].acceptFrom = ['session-boss']
  const rules = compileRules(b)
  assert.equal(rules.edges.has('session-boss->session-a'), true, '通配应展开成具体边')
})

test('comm-wildcard 非总管会话配 "*" 视为无效，不产生边', () => {
  const b = book({ a: { peers: ['*'], isSupervisor: false } })
  const rules = compileRules(b)
  assert.equal(rules.edges.has('session-a->session-b'), false, '非总管不得通配')
  assert.ok(
    rules.diagnostics.some((d) => d.code === 'invalid-wildcard' && d.sessionId === 'session-a'),
    '应记录 invalid-wildcard 诊断',
  )
})

test('comm-wildcard 检测器标出通配权限', () => {
  const b = book()
  const rules = compileRules(b)
  assert.equal(rules.wildcardSessions.includes('session-boss'), true)
  assert.equal(rules.wildcardSessions.includes('session-a'), false)
})

/* ---------------- 决断 1：外部调用 ---------------- */

test('comm-external 无 caller 且目标未开 acceptExternal -> external-forbidden', () => {
  const b = book()
  const r = canCall(null, 'session-b', b, compileRules(b))
  assert.equal(r.ok, false)
  assert.equal(r.code, 'comm/external-forbidden')
})

test('comm-external 目标显式 acceptExternal=true -> 允许', () => {
  const b = book({ b: { acceptExternal: true } })
  const rules = compileRules(b)
  // compileRules 必须为开放外部调用的会话产出 __external__ 边
  assert.equal(rules.edges.has('__external__->session-b'), true, '应产出外部边')
  const r = canCall(null, 'session-b', b, rules)
  assert.equal(r.ok, true, JSON.stringify(r))
})

/* ---------------- compileRules ---------------- */

test('comm-compileRules 产出 hash / compiledAt / edges / wildcardSessions', () => {
  const rules = compileRules(book())
  assert.equal(typeof rules.hash, 'string')
  assert.ok(rules.hash.length > 0)
  assert.equal(typeof rules.compiledAt, 'string')
  assert.ok(rules.edges instanceof Set)
  assert.ok(Array.isArray(rules.wildcardSessions))
  assert.ok(Array.isArray(rules.diagnostics))
})

test('comm-compileRules 只统计双向配对的边', () => {
  const b = book()
  const rules = compileRules(b)
  // A->B：A.peers 含 B，B.acceptFrom 含 A
  assert.equal(rules.edges.has('session-a->session-b'), true)
  // B->A：B.peers 为空
  assert.equal(rules.edges.has('session-b->session-a'), false)
})

test('comm-compileRules 引用不存在的会话记 dangling-peer 诊断', () => {
  const b = book({ a: { peers: ['session-deleted'] } })
  const rules = compileRules(b)
  assert.ok(
    rules.diagnostics.some((d) => d.code === 'dangling-peer' && d.targetId === 'session-deleted'),
    '应记录悬空引用',
  )
})

/* ---------------- diffRules ---------------- */

test('comm-diffRules 相同配置无差异', () => {
  const b = book()
  const a = compileRules(b)
  const bb = compileRules(book())
  const diff = diffRules(a, bb)
  assert.equal(diff.inSync, true)
  assert.deepEqual(diff.added, [])
  assert.deepEqual(diff.removed, [])
})

test('comm-diffRules 新增授权 -> added 含该边', () => {
  const before = compileRules(book())
  const b2 = book()
  b2.workspaces[0].sessions[1].peers = ['session-a']   // B 现在想呼叫 A
  b2.workspaces[0].sessions[0].acceptFrom = ['session-b'] // A 接受 B
  const after = compileRules(b2)
  const diff = diffRules(before, after)
  assert.equal(diff.inSync, false)
  assert.ok(diff.added.includes('session-b->session-a'), JSON.stringify(diff.added))
})

test('comm-diffRules 取消授权 -> removed 含该边', () => {
  const before = compileRules(book())
  const b2 = book()
  b2.workspaces[0].sessions[0].peers = []
  const after = compileRules(b2)
  const diff = diffRules(before, after)
  assert.equal(diff.inSync, false)
  assert.ok(diff.removed.includes('session-a->session-b'), JSON.stringify(diff.removed))
})

test('comm-diffRules 通配变化也能被检出', () => {
  const before = compileRules(book())
  const b2 = book()
  b2.workspaces[0].sessions[2].peers = []
  b2.workspaces[0].sessions[2].isSupervisor = false
  const after = compileRules(b2)
  const diff = diffRules(before, after)
  assert.equal(diff.inSync, false)
  assert.equal(diff.wildcardChanged, true, '通配权限变化应单独标出')
})
