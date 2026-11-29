import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'
import { loadComponents, renderRowOpen, rowProps, findAll, realTranslator } from './helpers/components.mjs'

/**
 * 两个实测问题：
 *  1 宿主里已归档/删除的会话仍留在界面（投影里没有「还在不在」的字段）
 *  2 唤醒按钮只在汇报与审计表格里，而该分类默认折叠 —— 找不到
 */

const t = realTranslator('zh')
const C = loadComponents()

const SESSION = (id, name, extra = {}) => ({
  id, name, role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
  ...extra,
})

/**
 * Boot with a controllable persistence snapshot.
 *
 * @param {object[]} sessions config sessions
 * @param {{listed?: string[], archived?: string[], noPersistence?: boolean}} host host-side facts
 */
async function boot(sessions, host = {}) {
  const home = mkdtempSync(join(tmpdir(), 'exists-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A组', sessions }],
  }, null, 2), 'utf8')

  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const routes = []
  const disposers = []

  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionPersistence') {
        // noPersistence：模拟宿主没挂这个服务，快照永远建立不起来。
        if (host.noPersistence === true) return undefined
        return { async list() { return (host.listed || []).map((id) => ({ header: { id } })) } }
      }
      if (k === 'workspaceRegistry') {
        if (host.archived === undefined) return undefined
        return { archivedSessionIds: host.archived }
      }
      if (k === 'sessionController') return { async prompt() { return { accepted: true } } }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }

  pluginModule.apply(/** @type {any} */ (ctx), /** @type {any} */ ({ suppress: { quietHours: { start: '00:00', end: '00:00' } } }))
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    async list() {
      const res = { status: 0, data: null, writeHead(/** @type {number} */ c) { this.status = c }, end(/** @type {string} */ s) { this.data = JSON.parse(s) } }
      await route.handler({
        method: 'GET',
        url: '/api/gui-dispatch/workspaces',
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
        async *[Symbol.asyncIterator]() { /* no body */ },
      }, res)
      return res.data
    },
    cleanup() {
      for (const d of disposers) { try { d() } catch { /* ignore */ } }
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    },
  }
}

function sessionOf(data, id) {
  return data.workspaces[0].sessions.find((x) => x.id === id)
}

/* ---------------- 服务端：exists ---------------- */

test('存在-1 宿主里还在的会话 exists=true', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲')], { listed: ['session-aaaa1111'] })
  try {
    // 首轮快照需要一次轮询；这里靠 list 后的显式快照
    await h.list()
    const data = await h.list()
    assert.equal(sessionOf(data, 'session-aaaa1111').exists, true, '仍在宿主里应 exists=true')
  } finally { h.cleanup() }
})

test('存在-2 宿主里没有的会话 exists=false（字段必须存在）', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲'), SESSION('session-bbbb2222', '乙')], { listed: ['session-aaaa1111'] })
  try {
    await h.list()
    const data = await h.list()
    const gone = sessionOf(data, 'session-bbbb2222')
    assert.ok(gone, '已消失的会话仍应在投影里（由客户端决定隐藏）')
    assert.equal(gone.exists, false, '宿主里没有应 exists=false')
  } finally { h.cleanup() }
})

test('存在-3 服务不可用（快照建不起来）时不编造 exists', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲')], { noPersistence: true })
  try {
    const data = await h.list()
    assert.equal(sessionOf(data, 'session-aaaa1111').exists, undefined, '服务不可用时应省略字段而不是猜 false')
  } finally { h.cleanup() }
})

/* ---------------- 服务端：archived ---------------- */

test('归档-1 有归档信息时给出 archived=true/false', async () => {
  const h = await boot(
    [SESSION('session-aaaa1111', '甲'), SESSION('session-bbbb2222', '乙')],
    { listed: ['session-aaaa1111', 'session-bbbb2222'], archived: ['session-bbbb2222'] },
  )
  try {
    await h.list()
    const data = await h.list()
    assert.equal(sessionOf(data, 'session-aaaa1111').archived, false)
    assert.equal(sessionOf(data, 'session-bbbb2222').archived, true)
  } finally { h.cleanup() }
})

test('归档-2 拿不到归档信息时省略 archived（不瞎猜）', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲')], { listed: ['session-aaaa1111'] })
  try {
    await h.list()
    const data = await h.list()
    assert.equal(sessionOf(data, 'session-aaaa1111').archived, undefined, '没有归档来源就不该出现该字段')
  } finally { h.cleanup() }
})

/* ---------------- 客户端：隐藏 ---------------- */

test('隐藏-1 会话行 exists=false 时不渲染', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { exists: false, name: '甲' } }))
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'session-name').length, 0, '已消失的会话不应渲染行')
})

test('隐藏-2 exists=true 或未知时照常渲染', () => {
  const shown = renderRowOpen(C, rowProps({ t, session: { exists: true, name: '甲' } }))
  assert.equal(findAll(shown, (n) => n.props?.['data-role'] === 'session-name').length, 1)
  const unknown = renderRowOpen(C, rowProps({ t, session: { name: '甲' } }))
  assert.equal(findAll(unknown, (n) => n.props?.['data-role'] === 'session-name').length, 1, '字段缺失时不应隐藏')
})

/* ---------------- 客户端：唤醒按钮 ---------------- */

test('唤醒行-1 会话行操作区有唤醒按钮', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { name: '甲', keepAlive: true } }))
  const btn = findAll(row, (n) => n.props?.['data-role'] === 'row-wake')
  assert.equal(btn.length, 1, '会话行应有唤醒按钮，实际 ' + btn.length)
})

test('唤醒行-2 点击触发一次 onWakeNow', () => {
  /** @type {any[]} */
  const calls = []
  const row = renderRowOpen(C, rowProps({
    t,
    session: { name: '甲', keepAlive: true },
    props: { onWakeNow: (id, sid) => calls.push({ id, sid }) },
  }))
  const btn = findAll(row, (n) => n.props?.['data-role'] === 'row-wake')[0]
  btn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  assert.equal(calls.length, 1, '应只触发一次，实际 ' + calls.length)
})

test('唤醒行-3 达上限时禁用并给 aria-disabled 与 title 原因', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { name: '甲', keepAlive: true },
    wakeStatus: { dayCount: 20, dailyLimit: 20, disabled: false, enabled: true },
  }))
  const btn = findAll(row, (n) => n.props?.['data-role'] === 'row-wake')[0]
  assert.equal(btn.props.disabled, true, '应禁用')
  assert.equal(String(btn.props['aria-disabled']), 'true', '应有 aria-disabled')
  assert.ok(String(btn.props.title || '').length > 0, 'title 应说明原因')
  assert.ok(/20/.test(String(btn.props.title)), 'title 应含上限: ' + btn.props.title)
})

test('唤醒行-4 被自动关闭时也禁用并说明', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { name: '甲', keepAlive: true },
    wakeStatus: { dayCount: 3, dailyLimit: 20, disabled: true, enabled: false },
  }))
  const btn = findAll(row, (n) => n.props?.['data-role'] === 'row-wake')[0]
  assert.equal(btn.props.disabled, true)
  assert.ok(String(btn.props.title || '').length > 0)
})
