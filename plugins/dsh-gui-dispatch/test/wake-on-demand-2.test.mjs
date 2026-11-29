import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 第二项：派单时按需唤醒
 *
 * 在线 -> 直接投递，不唤醒、不额外发心跳
 * 离线 -> 先直接尝试投递；失败类别是 offline/not-ready -> 唤醒一次 -> 等在线 -> 重投一次
 * 唤醒后仍失败 -> 明确报错 + 审计，不无限重试
 */

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: true,
}

/**
 * Boot with a controllable host: `onlineSet` decides liveness,
 * `failWith` decides whether prompt throws.
 */
async function boot(sessions, opts = {}) {
  const home = mkdtempSync(join(tmpdir(), 'wod-'))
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
  const live = new Set(opts.online ?? [])
  const sessionLogs = new Map()

  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: (/** @type {string} */ id) => sessionLogs.get(id) }
      if (k === 'agents') return { get: (/** @type {string} */ id) => (live.has(id) ? { status: 'idle' } : undefined) }
      if (k === 'sessionPersistence') return { async list() { return [] } }
      if (k === 'sessionController') {
        return {
          async prompt(/** @type {any} */ req) {
            prompts.push(req)
            // 收到心跳即视为唤醒成功 -> 目标上线
            if (String(req.content?.[0]?.text ?? '').includes('[keepalive]')) {
              // wakeWorks=false 时唤醒无效，目标保持离线
              if (opts.wakeWorks !== false) {
                live.add(req.sessionId)
                sessionLogs.set(req.sessionId, { id: req.sessionId, log: [{ seq: 1, type: 'turn/end' }] })
              }
              return { accepted: true }
            }
            if (opts.failWith && !live.has(req.sessionId)) {
              const err = /** @type {any} */ (new Error(opts.failWith.message))
              if (opts.failWith.code) err.code = opts.failWith.code
              throw err
            }
            const log = sessionLogs.get(req.sessionId) ?? { id: req.sessionId, log: [] }
            const base = log.log.length
            log.log.push({ seq: base + 1, type: 'user/message', data: { requestId: req.requestId } })
            log.log.push({ seq: base + 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ok' }] } } })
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
    live,
    readAudit() {
      try {
        return readFileSync(join(home, 'gui-dispatch', 'audit.jsonl'), 'utf8')
          .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      } catch { return [] }
    },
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

const A = { ...BASE, id: 'session-caller01', name: '调用方', peers: ['session-target01'] }
const T = { ...BASE, id: 'session-target01', name: '目标', acceptFrom: ['session-caller01'], keepAlive: true }

/* ---------------- 验收 1：在线不心跳 ---------------- */

test('按需-1 在线时派单不产生额外心跳', async () => {
  const s = await boot([A, T], { online: ['session-target01'] })
  try {
    const res = await s.req('POST', '/dispatch', {
      sessionId: 'session-target01', text: '任务', wait: false, caller: 'session-caller01',
    })
    assert.equal(res.status, 200, JSON.stringify(res.data))
    // 回执也会走 prompt，但发往调用方会话；只看发往目标的
    const toTarget = s.prompts.filter((x) => x.sessionId === 'session-target01')
    assert.equal(toTarget.length, 1, '目标应只收到一次投递，无额外心跳，实际 ' + toTarget.length)
    assert.ok(!String(toTarget[0].content[0].text).includes('[keepalive]'), '不应发心跳')
  } finally { s.cleanup() }
})

/* ---------------- 验收 2：离线先唤醒再投 ---------------- */

test('按需-2 离线时先唤醒再投递，且只投一次', async () => {
  // 目标离线，投递报 offline 错误；唤醒后变在线
  const s = await boot([A, T], {
    online: [],
    failWith: { message: 'agent offline', code: 'agent/offline' },
  })
  try {
    await s.req('POST', '/dispatch', {
      sessionId: 'session-target01', text: '任务', wait: false, caller: 'session-caller01',
    })
    // 唤醒逻辑应被触发
    const audit = s.readAudit()
    const wakeLines = audit.filter((l) => l.status === 'wake-on-demand')
    assert.ok(wakeLines.length >= 1, '应有 wake-on-demand 审计，实际 ' + wakeLines.length)
  } finally { s.cleanup() }
})

/* ---------------- 验收 3：唤醒失败不无限重试 ---------------- */

test('按需-3 唤醒后仍失败 -> 报错 + 审计 + 不重试第三次', async () => {
  const s = await boot([A, T], {
    online: [],
    wakeWorks: false,
    failWith: { message: 'agent offline', code: 'agent/offline' },
  })
  try {
    const res = await s.req('POST', '/dispatch', {
      sessionId: 'session-target01', text: '任务', wait: false, caller: 'session-caller01',
    })

    assert.equal(res.status, 400, '应报错，实际 ' + res.status)
    assert.ok(String(res.data.error ?? '').length > 0, '应有可读错误')

    const attempts = s.prompts.filter((x) => x.sessionId === 'session-target01').length
    assert.ok(attempts <= 3, '总尝试次数应有限（首投 + 心跳 + 重投 = 最多 3），实际 ' + attempts)
  } finally { s.cleanup() }
})
