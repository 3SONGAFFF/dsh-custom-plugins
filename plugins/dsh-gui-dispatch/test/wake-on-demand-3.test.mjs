import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as pluginModule from '../lib/index.js'

import {
  createKeepAliveState,
  shouldWake,
  recordWakeAttempt,
  KEEPALIVE_MIN_INTERVAL_MS,
  KEEPALIVE_MAX_PER_DAY,
  KEEPALIVE_MAX_CONSECUTIVE_FAILURES,
} from '../lib/keepalive.js'

/**
 * 第三项：按需唤醒的保护阈值
 *
 * 用户要求保留三条：
 *   单会话每天最多 20 次
 *   同一会话 5 分钟内最多 1 次
 *   连续失败 2 次自动关闭该会话的自动唤醒
 *
 * 这些常量与判定函数已存在（keepalive.js），本项确认它们仍可用，
 * 并补上「达到阈值后按需唤醒必须被拒绝」的断言。
 */

const NOW = Date.parse('2026-10-24T04:00:00Z')

test('阈值-1 常量值正确', () => {
  assert.equal(KEEPALIVE_MIN_INTERVAL_MS, 5 * 60 * 1000, '应为 5 分钟')
  assert.equal(KEEPALIVE_MAX_PER_DAY, 20, '应为每天 20 次')
  assert.equal(KEEPALIVE_MAX_CONSECUTIVE_FAILURES, 2, '应为连续失败 2 次')
})

test('阈值-2 5 分钟内第二次唤醒被拒', () => {
  const state = createKeepAliveState()
  state.offlineSince.set('s1', (NOW - (10 * 60 * 1000)))
  state.sessions.s1 = {
    lastWakeAt: NOW - (60 * 1000),  // 1 分钟前
    dayCount: 1,
    dayKey: '2026-10-24',
    consecutiveFailures: 0,
  }

  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, false, '5 分钟内应拒绝')
  if (d.wake === false) {
    assert.equal(d.reason, 'throttled')
    assert.ok(Number(d.retryAfterMs) > 0, '应给出剩余等待时间')
  }
})

test('阈值-3 每天 20 次后拒绝', () => {
  const state = createKeepAliveState()
  state.offlineSince.set('s1', (NOW - (10 * 60 * 1000)))
  state.sessions.s1 = {
    lastWakeAt: (NOW - (10 * 60 * 1000)),
    dayCount: KEEPALIVE_MAX_PER_DAY,
    dayKey: '2026-10-24',
    consecutiveFailures: 0,
  }

  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, NOW)
  assert.equal(d.wake, false)
  if (d.wake === false) assert.equal(d.reason, 'daily-limit')
})

test('阈值-4 连续失败 2 次给出停用信号', () => {
  const state = createKeepAliveState()
  state.sessions.s1 = {
    lastWakeAt: (NOW - (10 * 60 * 1000)),
    dayCount: 1,
    dayKey: '2026-10-24',
    consecutiveFailures: 1,
  }

  const verdict = recordWakeAttempt(state, 's1', { ok: false, now: NOW })
  assert.equal(verdict.consecutiveFailures, 2)
  assert.equal(verdict.shouldDisable, true, '第 2 次失败应要求停用')
})

test('阈值-5 成功一次即清零失败计数', () => {
  const state = createKeepAliveState()
  state.sessions.s1 = {
    lastWakeAt: 0, dayCount: 1, dayKey: '2026-10-24', consecutiveFailures: 1,
  }
  const verdict = recordWakeAttempt(state, 's1', { ok: true, now: NOW })
  assert.equal(verdict.consecutiveFailures, 0)
  assert.equal(verdict.shouldDisable, false)
})

test('阈值-6 周末/跨天重置每日计数', () => {
  const state = createKeepAliveState()
  state.offlineSince.set('s1', NOW)
  state.sessions.s1 = {
    lastWakeAt: NOW, dayCount: 20, dayKey: '2026-10-23', consecutiveFailures: 0,
  }

  // 换一天
  const tomorrow = NOW + (24 * 60 * 60 * 1000)
  state.offlineSince.set('s1', tomorrow - (10 * 60 * 1000))
  const d = shouldWake(state, { sessionId: 's1', keepAlive: true, online: false }, tomorrow)
  // 应该不再报 daily-limit（可能因间隔被 throttled）
  if (d.wake === false) {
    assert.notEqual(d.reason, 'daily-limit', '跨天后不应再受当日上限限制')
  }
  assert.equal(state.sessions.s1.dayCount, 0, '跨天后计数应重置')
})

/* ---------------- 阈值必须约束按需唤醒路径 ---------------- */

test('阈值-7 按需唤醒受 5 分钟节流约束（不是只有定时路径才检查）', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  const home = mkdtempSync(join(tmpdir(), 'thr-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A', sessions: [
      { id: 'session-caller01', name: 'C', lines: { count: 1, enabled: true }, peers: ['session-target01'], acceptFrom: [], acceptExternal: false, isSupervisor: false, keepAlive: true },
      { id: 'session-target01', name: 'T', lines: { count: 1, enabled: true }, peers: [], acceptFrom: ['session-caller01'], acceptExternal: false, isSupervisor: false, keepAlive: true },
    ]}],
  }, null, 2))

  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const mod = pluginModule
  const routes = []
  const disposers = []
  const prompts = []
  const live = new Set()

  const ctx = {
    tools: { register: () => () => {} },
    get(k) {
      if (k === 'webServer') return { register: (r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: (id) => (live.has(id) ? { status: 'idle' } : undefined) }
      if (k === 'sessionPersistence') return { async list() { return [] } }
      if (k === 'sessionController') return {
        async prompt(req) {
          prompts.push(req)
          if (String(req.content?.[0]?.text ?? '').includes('[keepalive]')) { live.add(req.sessionId); return { accepted: true } }
          return { accepted: true }
        },
      }
      return undefined
    },
    on: () => () => {},
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(ctx, {})
  const route = routes.find((r) => r.path === '/api/gui-dispatch')

  const req = async (method, path, body) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const res = { status: 0, data: null, writeHead(c) { this.status = c }, end(t) { this.data = JSON.parse(t) } }
    await route.handler({ method, url: '/api/gui-dispatch' + path, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' }, async *[Symbol.asyncIterator]() { if (data) yield data } }, res)
    return res
  }

  try {
    // 第一次：离线 -> 唤醒 -> 上线 -> 投递成功
    await req('POST', '/dispatch', { sessionId: 'session-target01', text: 'a', wait: false, caller: 'session-caller01' })
    const wakeCount1 = prompts.filter((p) => String(p.content?.[0]?.text ?? '').includes('[keepalive]')).length
    assert.equal(wakeCount1, 1, '第一次应唤醒 1 次，实际 ' + wakeCount1)

    // 让目标重新离线
    live.delete('session-target01')

    // 第二次立刻再派：5 分钟内只允许 1 次唤醒 -> 应被节流
    await req('POST', '/dispatch', { sessionId: 'session-target01', text: 'b', wait: false, caller: 'session-caller01' })
    const wakeCount2 = prompts.filter((p) => String(p.content?.[0]?.text ?? '').includes('[keepalive]')).length
    assert.equal(wakeCount2, 1, '5 分钟内不应第二次唤醒，实际 ' + wakeCount2)
  } finally {
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})

/* ---------------- 停用动作已接线（结构性断言，配合阈值-4 已验证判定） ---------------- */

test('阈值-8 达到停用阈值时会真的写回 keepAlive=false', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')

  // 判定产生 shouldDisable 后，必须有一段真的把 keepAlive 改成 false 的写回
  assert.ok(
    src.includes("if (verdict.shouldDisable)"),
    '应检查 shouldDisable',
  )
  assert.ok(
    src.includes("hit.keepAlive = false"),
    '应真的把 keepAlive 写回 false',
  )
})
