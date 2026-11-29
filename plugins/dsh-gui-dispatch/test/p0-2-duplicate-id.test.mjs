import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * P0-2：跨工作区重复 session id 导致「看不见的授权」
 *
 * 审计实测（P-C）：同一 id 同时存在于 ws-a（peers 空）与 ws-b（peers 含 B）时，
 *   list() 保留【第一个】(ws-a，peers 空)，
 *   indexSessions() 保留【最后一个】(ws-b，peers 含 B)，
 *   UI 显示 peers 为空，但 /comm/probe 返回 ok:true。
 *
 * 后果：看不见的授权仍然生效；用户在 UI 上撤销授权无效。
 */

async function boot(sessionsByWorkspace) {
  const home = mkdtempSync(join(tmpdir(), 'p0-2-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: sessionsByWorkspace,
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

test('P0-2 新增会话时跨工作区重复 id 必须被拒绝', async () => {
  const s = await boot([
    { id: 'ws-a', name: 'A组', sessions: [{ ...BASE, id: 'session-dup00001', name: '甲' }] },
    { id: 'ws-b', name: 'B组', sessions: [] },
  ])
  try {
    const res = await s.req('POST', '/sessions', {
      workspaceId: 'ws-b',
      id: 'session-dup00001',
      name: '乙',
    })
    assert.equal(res.status, 400, '应拒绝跨工作区重复 id，实际状态 ' + res.status)
    assert.ok(
      String(res.data.error ?? '').includes('已存在') || String(res.data.error ?? '').includes('duplicate'),
      '错误信息应说明 id 重复: ' + JSON.stringify(res.data),
    )
  } finally { s.cleanup() }
})

test('P0-2 修改会话 id 时跨工作区重复也必须被拒绝', async () => {
  const s = await boot([
    { id: 'ws-a', name: 'A组', sessions: [{ ...BASE, id: 'session-dup00001', name: '甲' }] },
    { id: 'ws-b', name: 'B组', sessions: [{ ...BASE, id: 'session-bbbb2222', name: '乙' }] },
  ])
  try {
    const res = await s.req('PUT', '/sessions/session-bbbb2222', {
      workspaceId: 'ws-b',
      id: 'session-dup00001',
      name: '乙',
    })
    assert.equal(res.status, 400, '应拒绝改成已存在的 id，实际 ' + res.status)
  } finally { s.cleanup() }
})

test('P0-2 已存在的重复配置：list 与 canCall 必须读到同一条记录', async () => {
  // 模拟历史数据里已经存在跨工作区重复（旧版本允许写入）
  const s = await boot([
    {
      id: 'ws-a', name: 'A组',
      sessions: [{ ...BASE, id: 'session-dup00001', name: '甲', peers: [] }],
    },
    {
      id: 'ws-b', name: 'B组',
      sessions: [
        { ...BASE, id: 'session-dup00001', name: '甲（隐藏）', peers: ['session-bbbb2222'] },
        { ...BASE, id: 'session-bbbb2222', name: 'B', acceptFrom: ['session-dup00001'] },
      ],
    },
  ])
  try {
    const list = await s.req('GET', '/workspaces')
    const all = list.data.workspaces.flatMap((w) => w.sessions)
    const dups = all.filter((x) => x.id === 'session-dup00001')

    // list() 只显示一条（去重），且必须与实际生效的那条一致
    assert.equal(dups.length, 1, 'list() 应只投影一条同 id 记录，实际 ' + dups.length)

    // canCall 用同一索引：若显示 peers 为空，则不得允许呼叫
    const probe = await s.req('POST', '/comm/probe', {
      from: 'session-dup00001',
      to: 'session-bbbb2222',
    })
    const displayedPeers = dups[0].peers ?? []
    if (displayedPeers.length === 0) {
      assert.equal(probe.data.ok, false, 'UI 显示无授权时，实际也不得允许呼叫（当前审计说这里是 true）')
    }
  } finally { s.cleanup() }
})

test('P0-2 重复 id 必须被显式报告出来，不能悄悄藏掉', async () => {
  const s = await boot([
    { id: 'ws-a', name: 'A组', sessions: [{ ...BASE, id: 'session-dup00001', name: '甲' }] },
    { id: 'ws-b', name: 'B组', sessions: [{ ...BASE, id: 'session-dup00001', name: '乙' }] },
  ])
  try {
    const list = await s.req('GET', '/workspaces')
    // 冲突必须可见：要么顶层报 conflicts，要么每条带 conflict 标记
    const hasConflictField = 'conflicts' in list.data
    const marked = list.data.workspaces
      .flatMap((w) => w.sessions)
      .some((x) => x.duplicate === true || x.conflict === true)
    assert.ok(hasConflictField || marked, '重复 id 应被显式报告，当前被静默吞掉')
  } finally { s.cleanup() }
})
