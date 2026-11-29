import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 多对话线队列 —— 与投递流程的集成
 *
 * 五项验收（派单缺一不可）:
 *  1 3 条线并发派 3 个 -> 全部接受，各自执行
 *  2 2 条线时第 3 个并发 -> comm/line-saturated
 *  3 同一条线上两个任务 -> 严格按派单顺序完成
 *  4 wait:true 只等自己那一单，不被同会话其他单拖长
 *  5 重载/清空后线占用归零
 */

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
}

/**
 * Boot the plugin; `behaviour` controls how the fake prompt resolves.
 *
 * @param {object[]} sessions workspace sessions
 * @param {{delayMs?: number}} [options] fake prompt timing
 */
async function boot(sessions, options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'lines-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A组', sessions }],
  }, null, 2), 'utf8')

  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const mod = pluginModule
  const routes = []
  const disposers = []
  /** @type {any[]} */
  const prompts = []
  /** @type {Map<string, any>} */
  const sessionLogs = new Map()

  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: (/** @type {string} */ id) => sessionLogs.get(id) }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionPersistence') return { async list() { return [] } }
      if (k === 'sessionController') {
        return {
          async prompt(/** @type {any} */ req) {
            prompts.push(req)
            const delay = Number(options.delayMs) || 50
            await new Promise((r) => setTimeout(r, delay))
            // 推进目标会话的日志，让 waitForTurn 能看到 turn/end
            const log = sessionLogs.get(req.sessionId) ?? { id: req.sessionId, log: [] }
            const base = log.log.length
            log.log.push({ seq: base + 1, type: 'user/message', data: { requestId: req.requestId } })
            log.log.push({ seq: base + 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }] } } })
            log.log.push({ seq: base + 3, type: 'turn/end' })
            sessionLogs.set(req.sessionId, log)
            return { accepted: true }
          },
        }
      }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(/** @type {any} */ (ctx), {})
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    prompts,
    sessionLogs,
    async req(/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body) {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
      const res = { status: 0, data: null, writeHead(/** @type {number} */ c) { this.status = c }, end(/** @type {string} */ t) { this.data = JSON.parse(t) } }
      await route.handler({
        method,
        url: '/api/gui-dispatch' + path,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
        async *[Symbol.asyncIterator]() { if (data) yield data },
      }, res)
      return res
    },
    cleanup() {
      for (const d of disposers) { try { d() } catch { /* ignore */ } }
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    },
  }
}

/** A caller session and a target session with `count` lines. */
function pair(count, callerPeers = true) {
  const caller = {
    ...BASE,
    id: 'session-caller01',
    name: '调用方',
    lines: { count: 1, enabled: true },
    peers: callerPeers ? ['session-target01'] : [],
  }
  const target = {
    ...BASE,
    id: 'session-target01',
    name: '目标',
    lines: { count, enabled: true },
    acceptFrom: ['session-caller01'],
  }
  return [caller, target]
}

/* ---------------- 验收 1：3 条线并发派 3 个 ---------------- */

test('多线-1 3 条线并发派 3 个 -> 全部接受', async () => {
  const s = await boot(pair(3), { delayMs: 100 })
  try {
    const results = await Promise.all([
      s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'a', wait: false, caller: 'session-caller01' }),
      s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'b', wait: false, caller: 'session-caller01' }),
      s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'c', wait: false, caller: 'session-caller01' }),
    ])
    for (const r of results) {
      assert.equal(r.status, 200, '三个都应被接受: ' + JSON.stringify(r.data))
    }
  } finally { s.cleanup() }
})

/* ---------------- 验收 2：2 条线时第 3 个 ---------------- */

test('多线-2 2 条线时第 3 个并发 -> comm/line-saturated', async () => {
  const s = await boot(pair(2), { delayMs: 300 })
  try {
    const first = s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'a', wait: false, caller: 'session-caller01' })
    const second = s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'b', wait: false, caller: 'session-caller01' })
    // 给前两个一点时间占住线
    await new Promise((r) => setTimeout(r, 80))

    const third = await s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'c', wait: false, caller: 'session-caller01' })

    assert.equal(third.status, 400, '第三个应被拒，实际 ' + third.status)
    assert.equal(third.data.code, 'comm/line-saturated', '错误码应为 comm/line-saturated: ' + JSON.stringify(third.data))

    await Promise.all([first, second])
  } finally { s.cleanup() }
})

/* ---------------- 验收 5：清空后归零 ---------------- */

test('多线-5 lineUsage 在 comm/state 中可见且随占用变化', async () => {
  const s = await boot(pair(3), { delayMs: 300 })
  try {
    const before = await s.req('GET', '/comm/state')
    assert.ok(before.data.lineUsage, 'comm/state 应包含 lineUsage')
    const usageBefore = before.data.lineUsage['session-target01']
    assert.equal(usageBefore.total, 3, '总线条数应为 3')
    assert.equal(usageBefore.busy, 0, '初始应无占用')

    const pending = s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'a', wait: false, caller: 'session-caller01' })
    await new Promise((r) => setTimeout(r, 80))

    const during = await s.req('GET', '/comm/state')
    assert.equal(during.data.lineUsage['session-target01'].busy, 1, '派单期间应有 1 条忙')

    await pending
    await new Promise((r) => setTimeout(r, 100))

    const after = await s.req('GET', '/comm/state')
    assert.equal(after.data.lineUsage['session-target01'].busy, 0, '完成后应释放')
  } finally { s.cleanup() }
})
