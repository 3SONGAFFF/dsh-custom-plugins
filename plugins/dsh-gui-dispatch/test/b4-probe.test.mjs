import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * B4：实测层
 *
 * 用户质疑「点一下变绿、不点变灰，但不点是不是也能传话」。
 * 事实上授权闸已生效（不配置就是传不了），但状态要更硬：
 * 每条已配置边提供「测试连通」按钮，真实探测一次 canCall + 目标 agent 可达，
 * 返回成功/失败与原因，并记录最近一次成功时间。
 */

async function bootSandbox(sessions, online = []) {
  const home = mkdtempSync(join(tmpdir(), 'probe-'))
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
      if (k === 'agents') return { get: (/** @type {string} */ id) => (online.includes(id) ? { status: 'idle' } : undefined) }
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

const BASE = { role: '', createdAt: 1, lines: { count: 1, enabled: true }, peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false }
const A = { ...BASE, id: 'session-aaaa1111', name: 'A' }
const B = { ...BASE, id: 'session-bbbb2222', name: 'B' }

test('B4 测试连通：授权且在线 -> ok', async () => {
  const s = await bootSandbox([
    { ...A, peers: ['session-bbbb2222'] },
    { ...B, acceptFrom: ['session-aaaa1111'] },
  ], ['session-bbbb2222'])
  try {
    const res = await req(s.route, 'POST', '/comm/probe', {
      from: 'session-aaaa1111', to: 'session-bbbb2222',
    })
    assert.equal(res.status, 200, JSON.stringify(res.data))
    assert.equal(res.data.ok, true, JSON.stringify(res.data))
    assert.equal(res.data.reachable, true, '目标应可达')
    assert.equal(typeof res.data.checkedAt, 'string', '应记录探测时间')
  } finally { s.cleanup() }
})

test('B4 测试连通：目标离线 -> 失败且给原因', async () => {
  const s = await bootSandbox([
    { ...A, peers: ['session-bbbb2222'] },
    { ...B, acceptFrom: ['session-aaaa1111'] },
  ], []) // B 离线
  try {
    const res = await req(s.route, 'POST', '/comm/probe', {
      from: 'session-aaaa1111', to: 'session-bbbb2222',
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.ok, false)
    assert.equal(res.data.reachable, false)
    assert.ok(String(res.data.reason).length > 0, '应给出原因: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('B4 测试连通：未授权边 -> 失败并给出 comm 错误码', async () => {
  const s = await bootSandbox([A, B], ['session-bbbb2222'])
  try {
    const res = await req(s.route, 'POST', '/comm/probe', {
      from: 'session-aaaa1111', to: 'session-bbbb2222',
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.ok, false)
    assert.ok(String(res.data.code || '').startsWith('comm/'), '应返回 comm 错误码: ' + JSON.stringify(res.data))
  } finally { s.cleanup() }
})

test('B4 最近一次成功时间被记录', async () => {
  const s = await bootSandbox([
    { ...A, peers: ['session-bbbb2222'] },
    { ...B, acceptFrom: ['session-aaaa1111'] },
  ], ['session-bbbb2222'])
  try {
    await req(s.route, 'POST', '/comm/probe', { from: 'session-aaaa1111', to: 'session-bbbb2222' })
    const state = await req(s.route, 'GET', '/comm/state')
    const edge = (state.data.edges || []).find((e) => e.from === 'session-aaaa1111' && e.to === 'session-bbbb2222')
    assert.ok(edge, '边应存在')
    assert.ok(edge.lastOkAt, '应记录最近一次成功时间: ' + JSON.stringify(edge))
  } finally { s.cleanup() }
})

test('B4 探测失败不覆盖上次成功时间', async () => {
  const s = await bootSandbox([
    { ...A, peers: ['session-bbbb2222'] },
    { ...B, acceptFrom: ['session-aaaa1111'] },
  ], ['session-bbbb2222'])
  try {
    await req(s.route, 'POST', '/comm/probe', { from: 'session-aaaa1111', to: 'session-bbbb2222' })
    const first = await req(s.route, 'GET', '/comm/state')
    const before = (first.data.edges || []).find((e) => e.to === 'session-bbbb2222')?.lastOkAt
    // 目标掉线后再探测
    await req(s.route, 'POST', '/comm/probe', { from: 'session-ghost9999', to: 'session-bbbb2222' })
    const after = await req(s.route, 'GET', '/comm/state')
    const edge = (after.data.edges || []).find((e) => e.to === 'session-bbbb2222')
    assert.equal(edge.lastOkAt, before, '失败探测不应清空上次成功时间')
  } finally { s.cleanup() }
})
