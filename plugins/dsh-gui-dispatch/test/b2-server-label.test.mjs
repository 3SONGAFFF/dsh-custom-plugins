import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * B2（服务端规范化版）：list() 负责算 label / 去重 / 带工作区信息
 *
 * 决断：规则源在配置，展示名也由服务端算，避免前后端各算一套以后对不上。
 * client 只渲染后端给的 label，不再自己拼。
 */

async function bootSandbox(workspaces) {
  const home = mkdtempSync(join(tmpdir(), 'srv-label-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces,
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
      if (k === 'agents') return { get: () => undefined }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(/** @type {any} */ (ctx), {})
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))
  return {
    route,
    cleanup() {
      for (const d of disposers) { try { d() } catch { /* ignore */ } }
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    },
  }
}

async function req(route, method, path) {
  const res = { status: 0, data: null, writeHead(/** @type {number} */ c) { this.status = c }, end(/** @type {string} */ t) { this.data = JSON.parse(t) } }
  await route.handler({
    method,
    url: '/api/gui-dispatch' + path,
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
    async *[Symbol.asyncIterator]() {},
  }, res)
  return res
}

const BASE = { role: '', createdAt: 1, lines: { count: 1, enabled: true }, peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false }

/** A book with both collision shapes: same name/different id, same id across workspaces. */
const BOOK = [
  {
    id: 'ws-a', name: 'A组',
    sessions: [
      { ...BASE, id: 'session-aaaa1111', name: 'A' },
      { ...BASE, id: 'session-dup00001', name: '插件管理' },
      { ...BASE, id: 'session-same00001', name: '插件管理' },
    ],
  },
  {
    id: 'ws-b', name: 'B组',
    sessions: [
      // 同一 id 跨工作区重复
      { ...BASE, id: 'session-dup00001', name: '插件管理' },
      { ...BASE, id: 'session-bbbb2222', name: 'B' },
    ],
  },
]

test('B2-服务端 list() 每条会话带 workspaceId 与 workspaceName', async () => {
  const s = await bootSandbox(BOOK)
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    for (const ws of res.data.workspaces) {
      for (const session of ws.sessions) {
        assert.equal(session.workspaceId, ws.id, 'workspaceId 应等于所属工作区')
        assert.equal(session.workspaceName, ws.name, 'workspaceName 应等于所属工作区名')
      }
    }
  } finally { s.cleanup() }
})

test('B2-服务端 list() 同一 id 只出现一次（跨工作区保留第一条）', async () => {
  const s = await bootSandbox(BOOK)
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    const all = res.data.workspaces.flatMap((w) => w.sessions)
    const ids = all.map((x) => x.id)
    assert.equal(new Set(ids).size, ids.length, 'list() 内存在重复 id: ' + JSON.stringify(ids))
    const dup = all.find((x) => x.id === 'session-dup00001')
    assert.equal(dup.workspaceId, 'ws-a', '重复 id 应保留第一次出现的工作区')
  } finally { s.cleanup() }
})

test('B2-服务端 每条会话带 label；无重名时 label 等于会话名', async () => {
  const s = await bootSandbox(BOOK)
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    const all = res.data.workspaces.flatMap((w) => w.sessions)
    for (const session of all) assert.ok(session.label, '缺少 label: ' + session.id)
    const b = all.find((x) => x.id === 'session-bbbb2222')
    assert.equal(b.label, 'B')
    const a = all.find((x) => x.id === 'session-aaaa1111')
    assert.equal(a.label, 'A')
  } finally { s.cleanup() }
})

test('B2-服务端 全簿同名时 label 带工作区名', async () => {
  const s = await bootSandbox(BOOK)
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    const all = res.data.workspaces.flatMap((w) => w.sessions)
    const dupes = all.filter((x) => x.name === '插件管理')
    assert.equal(dupes.length, 2, '去重后应有两个「插件管理」: ' + JSON.stringify(dupes.map((d) => d.id)))
    for (const d of dupes) {
      assert.ok(d.label.includes(d.workspaceName), 'label 应带工作区名: ' + d.label)
      assert.ok(d.label.includes('·'), 'label 应用 · 分隔: ' + d.label)
    }
  } finally { s.cleanup() }
})

test('B2-服务端 整体数量正确（5 条原始记录，去重后 4 条）', async () => {
  const s = await bootSandbox(BOOK)
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    const all = res.data.workspaces.flatMap((w) => w.sessions)
    assert.equal(all.length, 4, '实际: ' + JSON.stringify(all.map((x) => x.id)))
  } finally { s.cleanup() }
})

test('B2-服务端 乱码名被清洗', async () => {
  const s = await bootSandbox([{
    id: 'w', name: 'W',
    sessions: [
      { ...BASE, id: 'session-aaaa1111', name: 'A' },
      { ...BASE, id: 'session-bad00001', name: '乱\uFFFD码' },
    ],
  }])
  try {
    const res = await req(s.route, 'GET', '/workspaces')
    const bad = res.data.workspaces[0].sessions.find((x) => x.id === 'session-bad00001')
    const hasBad = Array.from(bad.label).some((ch) => (ch.codePointAt(0) || 0) === 0xfffd)
    assert.equal(hasBad, false, 'label 不应含替换字符: ' + JSON.stringify(bad.label))
  } finally { s.cleanup() }
})

test('B2-服务端 client 不再包含自拼 label 的实现', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal(src.includes('collectCandidates'), false, 'client 不应再有 collectCandidates')
  assert.equal(src.includes('function cleanLabel'), false, 'client 不应再有 cleanLabel')
})
