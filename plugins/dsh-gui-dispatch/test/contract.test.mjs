import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * D 组：契约一致性
 *
 * D1 四处口径一致：list() 投影 / comm-state / 边状态 / UI 渲染
 * D2 保存后重新加载不回落默认值
 */

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
}

async function boot(sessions, { online = [] } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'contract-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  const cfgPath = join(home, 'gui-dispatch', 'config.json')
  writeFileSync(cfgPath, JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A组', sessions }],
  }, null, 2), 'utf8')

  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const mod = pluginModule
  const routes = []
  const disposers = []
  const liveSet = new Set(online)
  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: (/** @type {string} */ id) => (liveSet.has(id) ? { status: 'idle' } : undefined) }
      if (k === 'sessionController') return { async prompt() { return { accepted: true } } }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(/** @type {any} */ (ctx), {})
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    home,
    readConfig: () => JSON.parse(readFileSync(cfgPath, 'utf8')),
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

/* ---------------- D2：保存后不回落 ---------------- */

test('D2-契约 保存的通讯配置在重新加载后完整保留', async () => {
  const s = await boot([A, B])
  try {
    const saved = {
      lines: { count: 4, enabled: false },
      peers: ['session-bbbb2222'],
      acceptFrom: ['session-bbbb2222'],
      acceptExternal: false,
      keepAlive: true,
    }
    const put = await s.req('PUT', '/sessions/session-aaaa1111/comm', { workspaceId: 'ws-a', ...saved })
    assert.equal(put.status, 200, JSON.stringify(put.data))

    // 重新加载
    const list = await s.req('GET', '/workspaces')
    const got = list.data.workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')

    assert.deepEqual(got.lines, saved.lines, 'lines 不得回落')
    assert.deepEqual(got.peers, saved.peers, 'peers 不得回落')
    assert.deepEqual(got.acceptFrom, saved.acceptFrom, 'acceptFrom 不得回落')
    assert.equal(got.keepAlive, true, 'keepAlive 不得回落')
  } finally { s.cleanup() }
})

test('D2-契约 落盘文件与投影一致', async () => {
  const s = await boot([A, B])
  try {
    await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', lines: { count: 2, enabled: true }, peers: ['session-bbbb2222'],
    })
    const disk = s.readConfig().workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    const list = await s.req('GET', '/workspaces')
    const proj = list.data.workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')

    assert.equal(disk.lines.count, 2, '磁盘应保存 2')
    assert.equal(proj.lines.count, 2, '投影应回显 2')
    assert.deepEqual(disk.peers, proj.peers, 'peers 磁盘与投影应一致')
  } finally { s.cleanup() }
})

/* ---------------- D1：四处口径一致 ---------------- */

test('D1-契约 list() 投影字段与 config 字段一一对应', async () => {
  const s = await boot([
    { ...A, peers: ['session-bbbb2222'], isSupervisor: true, keepAlive: true },
    B,
  ])
  try {
    const list = await s.req('GET', '/workspaces')
    const proj = list.data.workspaces[0].sessions[0]
    const disk = s.readConfig().workspaces[0].sessions[0]

    for (const key of ['lines', 'peers', 'acceptFrom', 'acceptExternal', 'isSupervisor', 'keepAlive']) {
      assert.deepEqual(proj[key], disk[key], key + ' 投影与磁盘不一致')
    }
  } finally { s.cleanup() }
})

test('D1-契约 comm/state 的边与会话状态同源（都用 liveAgent）', async () => {
  const s = await boot([
    { ...A, peers: ['session-bbbb2222'] },
    { ...B, acceptFrom: ['session-aaaa1111'] },
  ], { online: ['session-aaaa1111'] }) // B 离线
  try {
    const state = await s.req('GET', '/comm/state')
    const edge = state.data.edges.find((e) => e.from === 'session-aaaa1111' && e.to === 'session-bbbb2222')
    assert.ok(edge, '应存在该边')
    // B 离线 -> 边应为 grey，与 list() 里 online=false 一致
    assert.equal(edge.state, 'grey', 'B 离线时边应为 grey')
    assert.equal(edge.reason, 'target-offline')

    const list = await s.req('GET', '/workspaces')
    const b = list.data.workspaces[0].sessions.find((x) => x.id === 'session-bbbb2222')
    assert.equal(b.online, false, 'list() 里 B 也应显示离线')
  } finally { s.cleanup() }
})

test('D1-契约 探活结果与 comm/state 的在线判定一致', async () => {
  const s = await boot([
    { ...A, peers: ['session-bbbb2222'] },
    { ...B, acceptFrom: ['session-aaaa1111'] },
  ], { online: ['session-bbbb2222'] })
  try {
    const probe = await s.req('POST', '/probe', {})
    assert.equal(probe.data.online, 1, '探活应报告 1 个在线')

    const state = await s.req('GET', '/comm/state')
    const edge = state.data.edges.find((e) => e.to === 'session-bbbb2222')
    assert.equal(edge.state, 'green', '探活认为在线时，边应为 green')
  } finally { s.cleanup() }
})

test('D1-契约 边状态只有 green/grey 两值且 reason 与 state 绑定', async () => {
  const s = await boot([
    { ...A, peers: ['session-bbbb2222'] },
    { ...B, acceptFrom: ['session-aaaa1111'] },
  ], { online: [] })
  try {
    const state = await s.req('GET', '/comm/state')
    for (const edge of state.data.edges) {
      assert.ok(['green', 'grey'].includes(edge.state), '非法 state: ' + edge.state)
      if (edge.state === 'green') assert.equal(edge.reason, null, 'green 不应带 reason')
      if (edge.state === 'grey') assert.ok(edge.reason, 'grey 必须带 reason')
    }
  } finally { s.cleanup() }
})
