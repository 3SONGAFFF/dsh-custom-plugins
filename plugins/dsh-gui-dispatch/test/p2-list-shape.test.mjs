import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * sessionPersistence.list() 的元素形状归一
 *
 * 实测问题：真实宿主返回的元素是嵌套形态 {header:{id:...}}，
 * 而校验只比对 element.id，导致所有嵌套形态被判「不存在」，
 * 于是任何 reportTo 都存不进去 —— 功能等于不可用。
 *
 * 宿主自己的实现（dsh-config-manager/src/index.ts:800 normalizeListedSession）：
 *   若 element.header 是对象且 header.id 是非空字符串 -> 用 header.id
 *   否则用 element.id
 *   两者都取不到 -> 解析失败
 * 整批元素一个都认不出 -> shape-unknown（按服务不可用拒绝，不报「不存在」）
 */

const BOSS_ID = 'im:feishu_7132408b7971:dm:1792732790917:oc_39123c3d7148cd29fd59a877fef26cc8'

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
}

/** Boot with a sessionPersistence stub returning a chosen element shape. */
async function boot(sessions, listImpl) {
  const home = mkdtempSync(join(tmpdir(), 'shape-'))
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
      if (k === 'sessionPersistence') return { list: listImpl }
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

const A = { ...BASE, id: 'session-aaaa1111', name: '插件管理' }

test('形状-嵌套 {header:{id}} 形态应放行（真实宿主形态）', async () => {
  // 真实宿主返回的就是这种嵌套形态
  const s = await boot([A], async () => [
    { header: { id: BOSS_ID, origin: 'im' } },
  ])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', archive: true, reportTo: BOSS_ID,
    })
    assert.equal(res.status, 200, '嵌套形态必须能存进去，实际: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('形状-扁平 {id} 形态应放行（legacy）', async () => {
  const s = await boot([A], async () => [{ id: BOSS_ID }])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', archive: true, reportTo: BOSS_ID,
    })
    assert.equal(res.status, 200, '扁平形态必须能存进去，实际: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('形状-混合形态共存时应能识别出目标', async () => {
  const s = await boot([A], async () => [
    { header: { id: 'session-zzzz9999' } },
    { id: BOSS_ID },
    { header: { id: BOSS_ID } },
  ])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: BOSS_ID,
    })
    assert.equal(res.status, 200, '混合形态应能识别，实际: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('形状-一个都认不出 -> 服务不可用，不说「不存在」', async () => {
  const s = await boot([A], async () => [
    { totally: 'unknown' },
    { something: 123 },
  ])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: BOSS_ID,
    })
    assert.equal(res.status, 400)
    const msg = String(res.data.error ?? '')
    assert.ok(/不可用|稍后|重试|unavailable/.test(msg), '一整个都认不出应报服务不可用，实际: ' + msg)
    assert.equal(/不存在/.test(msg), false, '不应误导为「不存在」，实际: ' + msg)
  } finally { s.cleanup() }
})

test('形状-空列表时仍报「不存在」（本机确实没有会话）', async () => {
  const s = await boot([A], async () => [])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: BOSS_ID,
    })
    assert.equal(res.status, 400)
    assert.ok(/不存在/.test(String(res.data.error ?? '')), '空列表应报不存在: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('形状-嵌套但 header 里没有 id -> 回落元素自身 id', async () => {
  const s = await boot([A], async () => [
    { header: { origin: 'im' }, id: BOSS_ID },
  ])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: BOSS_ID,
    })
    assert.equal(res.status, 200, '应回落元素自身 id，实际: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})
