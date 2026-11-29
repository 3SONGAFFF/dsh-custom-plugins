import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * commit 2：reportTo 服务端校验（三档，一律严格）
 *
 * 汇报对象配错是「静默丢消息」的错 —— 配错了收不到汇报还查不出原因，
 * 比当场拦住恶劣得多。所以三档全部拒绝，不做「存进去再警告」。
 *
 *  1 格式：session- 或 im: 开头，否则拒
 *  2 存在性：sessionPersistence.list() 查不到，拒
 *  3 list() 自身失败：拒（服务不可用，稍后重试）
 */

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
}

/**
 * Boot the plugin with a controllable sessionPersistence stub.
 *
 * @param {object[]} sessions workspace sessions
 * @param {{mode: 'ok'|'fail'|'missing', known?: string[]}} persistence behaviour
 */
async function boot(sessions, persistence = { mode: 'ok', known: [] }) {
  const home = mkdtempSync(join(tmpdir(), 'v2-'))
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
  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionController') return { async prompt() { return { accepted: true } } }
      if (k === 'sessionPersistence') {
        return {
          async list() {
            if (persistence.mode === 'fail') throw new Error('service down')
            return (persistence.known ?? []).map((id) => ({ id }))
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

const A = { ...BASE, id: 'session-aaaa1111', name: 'A' }
const B = { ...BASE, id: 'session-bbbb2222', name: 'B' }

/* ---------------- 第 1 档：格式 ---------------- */

test('校验-格式 不含 session- / im: 前缀 -> 拒绝', async () => {
  const s = await boot([A, B], { mode: 'ok', known: ['session-bbbb2222'] })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: '随便填的东西',
    })
    assert.equal(res.status, 400, '格式不合规应拒绝，实际 ' + res.status)
    assert.ok(String(res.data.error ?? '').length > 0, '应给出可读错误')
  } finally { s.cleanup() }
})

test('校验-格式 空字符串表示清空，应放行', async () => {
  const s = await boot([{ ...A, reportTo: 'session-bbbb2222' }, B], { mode: 'ok', known: [] })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: '',
    })
    assert.equal(res.status, 200, '空字符串是清空语义，应放行: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

/* ---------------- 第 2 档：存在性 ---------------- */

test('校验-存在 session- 前缀且存在 -> 放行', async () => {
  const s = await boot([A, B], { mode: 'ok', known: ['session-bbbb2222'] })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: 'session-bbbb2222',
    })
    assert.equal(res.status, 200, '存在的会话应放行: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('校验-存在 查不到该会话 -> 拒绝并说明可能已归档', async () => {
  const s = await boot([A, B], { mode: 'ok', known: ['session-zzzz9999'] })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: 'session-bbbb2222',
    })
    assert.equal(res.status, 400, '不存在的会话应拒绝，实际 ' + res.status)
    const msg = String(res.data.error ?? '')
    assert.ok(msg.length > 0, '应给出可读错误')
    assert.ok(/不存在|未登记|归档/.test(msg), '错误应说明目标不存在，实际: ' + msg)
  } finally { s.cleanup() }
})

test('校验-存在 im: 前缀的会话也能被校验', async () => {
  const bossId = 'im:feishu_7132408b7971:dm:1792732790917:oc_39123c3d7148cd29fd59a877fef26cc8'
  const s = await boot([A, B], { mode: 'ok', known: [bossId] })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: bossId,
    })
    assert.equal(res.status, 200, '存在的 im 会话应放行: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

/* ---------------- 第 3 档：服务不可用 ---------------- */

test('校验-服务 list() 抛错 -> 拒绝并提示稍后重试', async () => {
  const s = await boot([A, B], { mode: 'fail' })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: 'session-bbbb2222',
    })
    assert.equal(res.status, 400, '服务不可用时应拒绝，实际 ' + res.status)
    const msg = String(res.data.error ?? '')
    assert.ok(/不可用|稍后|重试|unavailable/i.test(msg), '错误应说明服务不可用，实际: ' + msg)
  } finally { s.cleanup() }
})

/* ---------------- 不影响其他字段 ---------------- */

test('校验 只改 archive 时不触发 reportTo 校验', async () => {
  const s = await boot([A, B], { mode: 'fail' })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', archive: true,
    })
    assert.equal(res.status, 200, '只改 archive 不应被 reportTo 校验拦住: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('校验 校验失败时配置不应被改动', async () => {
  const s = await boot([A, B], { mode: 'ok', known: [] })
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', archive: true, reportTo: 'session-bbbb2222',
    })
    assert.equal(res.status, 400)

    const list = await s.req('GET', '/workspaces')
    const got = list.data.workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    assert.notEqual(got.archive, true, '校验失败时 archive 不应被写入')
    assert.equal(got.reportTo, undefined, '校验失败时 reportTo 不应被写入')
  } finally { s.cleanup() }
})
