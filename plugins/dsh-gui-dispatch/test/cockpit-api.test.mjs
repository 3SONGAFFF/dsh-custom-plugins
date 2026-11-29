import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 总管面板一期 —— 两个只读接口
 *
 *   GET /audit?limit=N              倒读 audit.jsonl 尾部
 *   GET /report-suppressed?minutes=M 从审计里筛出被抑制的汇报
 *
 * 两者都必须【尾部读】，不许整文件加载。
 */

/** Build a temp DSH_HOME with a pre-seeded audit file. */
function makeHome(lines) {
  const home = mkdtempSync(join(tmpdir(), 'cockpit-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{
      id: 'ws-a',
      name: 'A组',
      sessions: [
        { id: 'session-aaaa1111', name: '甲', role: '', createdAt: 1, lines: { count: 1, enabled: true }, peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false, keepAlive: false, archive: true, reportTo: 'session-bbbb2222' },
        { id: 'session-bbbb2222', name: '乙', role: '', createdAt: 1, lines: { count: 1, enabled: true }, peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false, keepAlive: false },
      ],
    }],
  }, null, 2), 'utf8')
  if (lines && lines.length > 0) {
    writeFileSync(
      join(home, 'gui-dispatch', 'audit.jsonl'),
      lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
      'utf8',
    )
  }
  return home
}

/** Boot the plugin against a prepared home and expose the route. */
async function boot(home) {
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const routes = []
  const disposers = []
  /** @type {any[]} */
  const prompts = []

  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionPersistence') return { async list() { return [] } }
      if (k === 'sessionController') return {
        async prompt(/** @type {any} */ req) {
          prompts.push(req)
          return { accepted: true }
        },
      }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  pluginModule.apply(/** @type {any} */ (ctx), /** @type {any} */ ({
    suppress: { quietHours: { start: '00:00', end: '00:00' } },
  }))
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    prompts,
    async get(/** @type {string} */ path) {
      const res = { status: 0, data: null, writeHead(/** @type {number} */ c) { this.status = c }, end(/** @type {string} */ t) { this.data = JSON.parse(t) } }
      await route.handler({
        method: 'GET',
        url: '/api/gui-dispatch' + path,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
        async *[Symbol.asyncIterator]() { /* no body */ },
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

// 时间戳相对当前时刻，避免固定时间随日历漂到窗口外。
const T0 = new Date(Date.now() - (3 * 60 * 1000)).toISOString()
const T1 = new Date(Date.now() - (2 * 60 * 1000)).toISOString()
const T2 = new Date(Date.now() - (1 * 60 * 1000)).toISOString()

const SEED = [
  { ts: T0, dispatchId: 'd1', action: 'send', caller: null, target: 'session-bbbb2222', status: 'accepted', elapsedMs: 5, hop: 0 },
  { ts: T1, dispatchId: 'report-suppressed', action: 'report-suppressed', caller: null, target: 'session-aaaa1111', status: 'short-turn', elapsedMs: 1200, hop: 0, flag: 'turn=7 tools=0' },
  { ts: T2, dispatchId: 'd2', action: 'send', caller: null, target: 'session-bbbb2222', status: 'accepted', elapsedMs: 6, hop: 0 },
]

/* ---------------- /audit ---------------- */

test('审计接口 返回尾部 N 条，顺序为时间正序', async () => {
  const home = makeHome(SEED)
  const h = await boot(home)
  try {
    const res = await h.get('/audit?limit=2')
    assert.equal(res.status, 200)
    assert.ok(Array.isArray(res.data.items), 'items 应为数组')
    assert.equal(res.data.items.length, 2, '应取尾部 2 条')
    assert.equal(res.data.items[0].dispatchId, 'report-suppressed', '应是倒数第二条')
    assert.equal(res.data.items[1].dispatchId, 'd2', '最后一条应排在最末')
  } finally { h.cleanup() }
})

test('审计接口 空文件返回空数组而不是报错', async () => {
  const home = makeHome([])
  const h = await boot(home)
  try {
    const res = await h.get('/audit?limit=10')
    assert.equal(res.status, 200)
    assert.deepEqual(res.data.items, [])
  } finally { h.cleanup() }
})

test('审计接口 limit 非法时回落到默认值', async () => {
  const home = makeHome(SEED)
  const h = await boot(home)
  try {
    for (const bad of ['0', '-5', 'abc', '99999']) {
      const res = await h.get('/audit?limit=' + bad)
      assert.equal(res.status, 200, 'limit=' + bad + ' 不应报错')
      assert.ok(Array.isArray(res.data.items))
      assert.ok(res.data.items.length <= 50, 'limit=' + bad + ' 应回落到有界值')
    }
  } finally { h.cleanup() }
})

test('审计接口 坏行被跳过而不是整体失败', async () => {
  const home = makeHome(SEED)
  // 追加一行坏 JSON
  writeFileSync(join(home, 'gui-dispatch', 'audit.jsonl'), 'not-json\n', { flag: 'a' })
  const h = await boot(home)
  try {
    const res = await h.get('/audit?limit=10')
    assert.equal(res.status, 200)
    assert.ok(res.data.items.length >= 1, '好行应被读出来')
    for (const item of res.data.items) {
      assert.equal(typeof item, 'object', '坏行不应传成字符串')
      assert.ok(item !== null)
    }
  } finally { h.cleanup() }
})

/* ---------------- /report-suppressed ---------------- */

test('抑制接口 只返回 report-suppressed 且字段齐备', async () => {
  const home = makeHome(SEED)
  const h = await boot(home)
  try {
    const res = await h.get('/report-suppressed?minutes=10')
    assert.equal(res.status, 200)
    assert.equal(res.data.count, 1, '应只有一条被抑制记录')
    const item = res.data.items[0]
    assert.equal(item.sessionId, 'session-aaaa1111')
    assert.equal(item.reason, 'short-turn')
    assert.equal(item.turn, 7, '轮次应从 flag 里解析出来')
    assert.equal(item.ts, T1)
  } finally { h.cleanup() }
})

test('抑制接口 minutes 过滤掉窗口外记录', async () => {
  const old = new Date(Date.now() - (60 * 60 * 1000)).toISOString()
  const home = makeHome([
    { ts: old, dispatchId: 'report-suppressed', action: 'report-suppressed', caller: null, target: 'session-aaaa1111', status: 'short-turn', elapsedMs: 1, hop: 0, flag: 'turn=1 tools=0' },
    { ts: new Date().toISOString(), dispatchId: 'report-suppressed', action: 'report-suppressed', caller: null, target: 'session-aaaa1111', status: 'empty-turn', elapsedMs: 1, hop: 0, flag: 'turn=2 tools=0' },
  ])
  const h = await boot(home)
  try {
    const res = await h.get('/report-suppressed?minutes=10')
    assert.equal(res.data.count, 1, '一小时前的应被过滤掉')
    assert.equal(res.data.items[0].reason, 'empty-turn')
  } finally { h.cleanup() }
})

test('抑制接口 空审计返回 count=0', async () => {
  const home = makeHome([])
  const h = await boot(home)
  try {
    const res = await h.get('/report-suppressed?minutes=10')
    assert.equal(res.status, 200)
    assert.equal(res.data.count, 0)
    assert.deepEqual(res.data.items, [])
  } finally { h.cleanup() }
})

/* ---------------- 只读性 ---------------- */

test('两个接口都不发起任何回合', async () => {
  const home = makeHome(SEED)
  const h = await boot(home)
  try {
    await h.get('/audit?limit=10')
    await h.get('/report-suppressed?minutes=10')
    assert.equal(h.prompts.length, 0, '只读接口不得触发 prompt')
  } finally { h.cleanup() }
})
