import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * P0-6：「检测器 + 同步按钮」在逻辑上不可能进入 stale
 *
 * 审计实测：recompileComm() 只编译【内存里的 config】，
 * 检测器比的是「内存 rules」vs「用同一份内存 config 重新编译」，
 * 两者恒等，所以永远 inSync。外部手改 config.json 永不生效。
 */

async function boot(sessions) {
  const home = mkdtempSync(join(tmpdir(), 'p0-6-'))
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
  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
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
    cfgPath,
    /** Simulate an external edit that bypasses the plugin (hand-edited file). */
    handEdit(mutator) {
      const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
      mutator(cfg)
      writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8')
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

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false,
}

const A = { ...BASE, id: 'session-aaaa1111', name: 'A' }
const B = { ...BASE, id: 'session-bbbb2222', name: 'B' }

test('P0-6 初始状态应为 inSync', async () => {
  const s = await boot([A, B])
  try {
    const state = await s.req('GET', '/comm/state')
    assert.equal(state.data.inSync, true)
  } finally { s.cleanup() }
})

test('P0-6 外部手改 config.json 后，检测器必须报 stale（当前恒绿）', async () => {
  const s = await boot([A, B])
  try {
    // 手改：给 A 加一条 peers 授权（绕过插件，直接写盘）
    s.handEdit((cfg) => {
      cfg.workspaces[0].sessions[0].peers = ['session-bbbb2222']
      cfg.workspaces[0].sessions[1].acceptFrom = ['session-aaaa1111']
    })

    const state = await s.req('GET', '/comm/state')
    assert.equal(state.data.inSync, false, '磁盘与运行时不一致时必须报 stale')
    assert.ok(
      Array.isArray(state.data.added) && state.data.added.length > 0,
      '应报出磁盘上有、运行时没有的边: ' + JSON.stringify(state.data.added),
    )
  } finally { s.cleanup() }
})

test('P0-6 点同步后应读盘生效，且状态回到 inSync', async () => {
  const s = await boot([A, B])
  try {
    s.handEdit((cfg) => {
      cfg.workspaces[0].sessions[0].peers = ['session-bbbb2222']
      cfg.workspaces[0].sessions[1].acceptFrom = ['session-aaaa1111']
    })

    const before = await s.req('POST', '/comm/probe', { from: 'session-aaaa1111', to: 'session-bbbb2222' })
    assert.equal(before.data.ok, false, '同步前不应有授权')

    const sync = await s.req('POST', '/comm/sync')
    assert.equal(sync.status, 200, JSON.stringify(sync.data))

    const after = await s.req('POST', '/comm/probe', { from: 'session-aaaa1111', to: 'session-bbbb2222' })
    assert.equal(after.data.ok, true, '同步后磁盘上的授权应生效: ' + JSON.stringify(after.data))

    const state = await s.req('GET', '/comm/state')
    assert.equal(state.data.inSync, true, '同步后应回到 inSync')
  } finally { s.cleanup() }
})

test('P0-6 同步时磁盘配置损坏应报错且不改运行时', async () => {
  const s = await boot([A, B])
  try {
    writeFileSync(s.cfgPath, '{ not valid json', 'utf8')

    const sync = await s.req('POST', '/comm/sync')
    assert.equal(sync.status, 400, '损坏配置应返回错误，实际 ' + sync.status)

    // 运行时规则不应被清空
    const state = await s.req('GET', '/comm/state')
    assert.equal(state.status, 200, '运行时仍可用')
  } finally { s.cleanup() }
})
