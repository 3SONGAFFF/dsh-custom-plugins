import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * commit 1：写路径打通
 *
 * 问题：archive / reportTo 只有读路径通（list() 会投影），
 * 写路径断了 —— updateSessionComm 白名单没有这两个字段，
 * PUT /sessions/:id/comm 也没透传。
 * 结果：界面就算加了控件，保存也会被白名单静默丢弃。
 */

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
}

async function boot(sessions) {
  const home = mkdtempSync(join(tmpdir(), 'w1-'))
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
      // commit 2 起 reportTo 会走存在性校验，桩需报告已知会话
      if (k === 'sessionPersistence') return { async list() { return [{ id: 'session-bbbb2222' }] } }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(/** @type {any} */ (ctx), {})
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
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

test('写路径 archive 能被写入并在读回时保持一致', async () => {
  const s = await boot([A, B])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', archive: true,
    })
    assert.equal(res.status, 200, '保存应成功: ' + JSON.stringify(res.data))

    const list = await s.req('GET', '/workspaces')
    const got = list.data.workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    assert.equal(got.archive, true, 'archive 应被写入并读回为 true')
  } finally { s.cleanup() }
})

test('写路径 reportTo 能被写入并在读回时保持一致', async () => {
  const s = await boot([A, B])
  try {
    const res = await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', reportTo: 'session-bbbb2222',
    })
    assert.equal(res.status, 200, JSON.stringify(res.data))

    const list = await s.req('GET', '/workspaces')
    const got = list.data.workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    assert.equal(got.reportTo, 'session-bbbb2222', 'reportTo 应被写入并读回')
  } finally { s.cleanup() }
})

test('写路径 archive + reportTo 同时写入，落盘文件也一致', async () => {
  const s = await boot([A, B])
  try {
    await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a',
      archive: true,
      reportTo: 'session-bbbb2222',
    })

    const disk = s.readConfig().workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    assert.equal(disk.archive, true, '磁盘上应有 archive')
    assert.equal(disk.reportTo, 'session-bbbb2222', '磁盘上应有 reportTo')

    const list = await s.req('GET', '/workspaces')
    const got = list.data.workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    assert.equal(got.archive, disk.archive, '投影与磁盘一致')
    assert.equal(got.reportTo, disk.reportTo, '投影与磁盘一致')
  } finally { s.cleanup() }
})

test('写路径 未传的字段不应被清空（增量更新语义）', async () => {
  const s = await boot([{ ...A, archive: true, reportTo: 'session-bbbb2222' }, B])
  try {
    // 只改 keepAlive，不传 archive/reportTo
    await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', keepAlive: true,
    })

    const got = s.readConfig().workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    assert.equal(got.archive, true, '未传 archive 不应被清空')
    assert.equal(got.reportTo, 'session-bbbb2222', '未传 reportTo 不应被清空')
    assert.equal(got.keepAlive, true, '本次传的 keepAlive 应生效')
  } finally { s.cleanup() }
})

test('写路径 archive=false 可以显式关闭', async () => {
  const s = await boot([{ ...A, archive: true }, B])
  try {
    await s.req('PUT', '/sessions/session-aaaa1111/comm', {
      workspaceId: 'ws-a', archive: false,
    })
    const got = s.readConfig().workspaces[0].sessions.find((x) => x.id === 'session-aaaa1111')
    assert.equal(got.archive, false, 'archive 应被关闭')
  } finally { s.cleanup() }
})
