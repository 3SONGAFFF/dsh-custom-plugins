import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 批次 A1：list() 投影必须补全会话字段
 *
 * 症状：UI 上线数改不成、可呼叫点不动、选中变白。
 * 根因：list() 只返回 id/name/role/online，通讯口字段全丢；
 *       UI 拿不到当前值，保存后 load() 又刷回默认。
 */

async function bootSandbox(sessions) {
  const home = mkdtempSync(join(tmpdir(), 'list-proj-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A组', sessions }],
  }, null, 2), 'utf8')
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const mod = pluginModule
  const tools = []
  const routes = []
  const disposers = []
  const ctx = {
    tools: { register(/** @type {any} */ d) { tools.push(d); return () => {} } },
    get(/** @type {string} */ k) {
      if (k === 'tools') return ctx.tools
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: (/** @type {string} */ id) => (id === 'session-bbbb2222' ? { status: 'idle' } : undefined) }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(/** @type {any} */ (ctx), {})
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))
  return {
    home,
    route,
    readConfig: () => JSON.parse(readFileSync(join(home, 'gui-dispatch', 'config.json'), 'utf8')),
    cleanup() {
      for (const d of disposers) { try { d() } catch { /* ignore */ } }
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    },
  }
}

async function req(route, method, path, body) {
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
}

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false,
}
const S1 = { ...BASE, id: 'session-aaaa1111', name: 'A' }
const S2 = { ...BASE, id: 'session-bbbb2222', name: 'B' }

test('A1 list 投影包含全部通讯口字段', async () => {
  const s = await bootSandbox([S1, S2])
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    const session = res.data.workspaces[0].sessions[0]
    for (const key of ['id', 'name', 'role', 'online', 'lines', 'peers', 'acceptFrom', 'acceptExternal', 'isSupervisor']) {
      assert.ok(key in session, 'list() 缺少字段: ' + key)
    }
  } finally { s.cleanup() }
})

test('A1 list 投影包含落盘守卫字段 archive / reportTo', async () => {
  const s = await bootSandbox([
    { ...S1, archive: true, reportTo: 'session-bbbb2222' },
    S2,
  ])
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    const session = res.data.workspaces[0].sessions[0]
    assert.equal(session.archive, true, 'archive 必须投影出来')
    assert.equal(session.reportTo, 'session-bbbb2222', 'reportTo 必须投影出来')
  } finally { s.cleanup() }
})

test('A1 验收：线数改 3 后重新加载仍为 3', async () => {
  const s = await bootSandbox([S1, S2])
  try {
    await req(s.route, 'PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', lines: { count: 3, enabled: true },
    })
    // 模拟 UI 保存后重新加载
    const res = await req(s.route, 'GET', '/workspaces')
    assert.equal(res.data.workspaces[0].sessions[0].lines.count, 3, '重新加载后线数应仍为 3')
  } finally { s.cleanup() }
})

test('A1 验收：勾选可呼叫后重新加载仍勾选', async () => {
  const s = await bootSandbox([S1, S2])
  try {
    await req(s.route, 'PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', peers: ['session-bbbb2222'],
    })
    const res = await req(s.route, 'GET', '/workspaces')
    assert.deepEqual(res.data.workspaces[0].sessions[0].peers, ['session-bbbb2222'], '重新加载后 peers 应保留')
  } finally { s.cleanup() }
})

test('A1 验收：acceptFrom 与 enabled=false 也能读回', async () => {
  const s = await bootSandbox([S1, S2])
  try {
    await req(s.route, 'PUT', '/sessions/session-bbbb2222/comm', {
      workspaceId: 'ws-a', acceptFrom: ['session-aaaa1111'], lines: { count: 2, enabled: false },
    })
    const res = await req(s.route, 'GET', '/workspaces')
    const b = res.data.workspaces[0].sessions[1]
    assert.deepEqual(b.acceptFrom, ['session-aaaa1111'])
    assert.equal(b.lines.count, 2)
    assert.equal(b.lines.enabled, false)
  } finally { s.cleanup() }
})

test('A1 验收：isSupervisor 与通配 peers 反映到投影', async () => {
  const s = await bootSandbox([S1, { ...S2, isSupervisor: true }])
  try {
    await req(s.route, 'PUT', '/sessions/session-bbbb2222/comm', {
      workspaceId: 'ws-a', peers: ['*'],
    })
    const res = await req(s.route, 'GET', '/workspaces')
    const b = res.data.workspaces[0].sessions[1]
    assert.equal(b.isSupervisor, true)
    assert.deepEqual(b.peers, ['*'])
  } finally { s.cleanup() }
})

test('A1 online 仍来自 liveAgent（未知会话为 false）', async () => {
  const s = await bootSandbox([S1, S2])
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    assert.equal(res.data.workspaces[0].sessions[0].online, false, 'A 未注册 agent')
    assert.equal(res.data.workspaces[0].sessions[1].online, true, 'B 已注册 agent')
  } finally { s.cleanup() }
})
