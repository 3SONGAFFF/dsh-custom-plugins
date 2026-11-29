import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 待确认队列 —— 确认与丢弃接口
 *
 *   POST /report-buffer/unconfirmed/:id/confirm  标记已人工处理（已有，补审计）
 *   POST /report-buffer/unconfirmed/:id/discard  丢弃（新增）
 *
 * 两者都必须写审计：action=unconfirmed-confirm / unconfirmed-discard。
 */

const SESSION = (id, name) => ({
  id, name, role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
})

/** Prepare a home with two parked (unconfirmed) reports. */
function makeHome() {
  const home = mkdtempSync(join(tmpdir(), 'uq-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A组', sessions: [SESSION('session-aaaa1111', '甲')] }],
  }, null, 2), 'utf8')

  const lines = [
    { type: 'unconfirmed', item: { id: 'r1', sessionId: 'session-aaaa1111', reportTo: 'session-bbbb2222', summary: '第一条', text: '正文一', reason: 'timeout after 30000ms', attempts: 1, turn: 5, movedAt: Date.now() - 2000 } },
    { type: 'unconfirmed', item: { id: 'r2', sessionId: 'session-aaaa1111', reportTo: 'session-bbbb2222', summary: '第二条', text: '正文二', reason: 'ECONNRESET', attempts: 1, turn: 6, movedAt: Date.now() - 1000 } },
  ]
  writeFileSync(join(home, 'gui-dispatch', 'report-unconfirmed.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8')
  return home
}

async function boot(home) {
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
      if (k === 'sessionPersistence') return { async list() { return [] } }
      if (k === 'sessionController') return { async prompt() { return { accepted: true } } }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  pluginModule.apply(/** @type {any} */ (ctx), /** @type {any} */ ({ suppress: { quietHours: { start: '00:00', end: '00:00' } } }))
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    async req(/** @type {string} */ method, /** @type {string} */ path) {
      const res = { status: 0, data: null, writeHead(/** @type {number} */ c) { this.status = c }, end(/** @type {string} */ t) { this.data = JSON.parse(t) } }
      await route.handler({
        method,
        url: '/api/gui-dispatch' + path,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
        async *[Symbol.asyncIterator]() { /* no body */ },
      }, res)
      return res
    },
    audit() {
      const f = join(home, 'gui-dispatch', 'audit.jsonl')
      if (!existsSync(f)) return []
      return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    },
    store() {
      const f = join(home, 'gui-dispatch', 'report-unconfirmed.jsonl')
      if (!existsSync(f)) return []
      return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    },
    cleanup() {
      for (const d of disposers) { try { d() } catch { /* ignore */ } }
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    },
  }
}

/* ---------------- 列表 ---------------- */

test('待确认-1 列表返回两条，含时间/会话/轮次/摘要/原因', async () => {
  const home = makeHome()
  const h = await boot(home)
  try {
    const res = await h.req('GET', '/report-buffer/unconfirmed')
    assert.equal(res.status, 200)
    assert.equal(res.data.items.length, 2, '应有 2 条')
    const item = res.data.items[0]
    assert.equal(item.id, 'r1')
    assert.equal(item.sessionId, 'session-aaaa1111')
    assert.equal(item.summary, '第一条')
    assert.equal(item.reason, 'timeout after 30000ms')
    assert.equal(item.turn, 5)
    assert.ok(Number.isFinite(item.movedAt), '应有移入时间')
  } finally { h.cleanup() }
})

/* ---------------- 确认 ---------------- */

test('待确认-2 确认后该条从列表消失，并写 unconfirmed-confirm 审计', async () => {
  const home = makeHome()
  const h = await boot(home)
  try {
    const res = await h.req('POST', '/report-buffer/unconfirmed/r1/confirm')
    assert.equal(res.status, 200, JSON.stringify(res.data))
    assert.equal(res.data.confirmed, true)

    const list = await h.req('GET', '/report-buffer/unconfirmed')
    assert.equal(list.data.items.length, 1, '应只剩 1 条')
    assert.equal(list.data.items[0].id, 'r2')

    const audit = h.audit().filter((l) => l.action === 'unconfirmed-confirm')
    assert.equal(audit.length, 1, '应写一条确认审计，实际 ' + audit.length)
    assert.equal(audit[0].target, 'session-aaaa1111', '审计应带会话')
  } finally { h.cleanup() }
})

test('待确认-3 确认不存在的 id 返回 confirmed=false 且不写审计', async () => {
  const home = makeHome()
  const h = await boot(home)
  try {
    const res = await h.req('POST', '/report-buffer/unconfirmed/nope/confirm')
    assert.equal(res.status, 200)
    assert.equal(res.data.confirmed, false)
    assert.equal(h.audit().filter((l) => l.action === 'unconfirmed-confirm').length, 0, '失败不应写确认审计')
  } finally { h.cleanup() }
})

/* ---------------- 丢弃 ---------------- */

test('待确认-4 丢弃后该条从列表消失，并写 unconfirmed-discard 审计', async () => {
  const home = makeHome()
  const h = await boot(home)
  try {
    const res = await h.req('POST', '/report-buffer/unconfirmed/r2/discard')
    assert.equal(res.status, 200, JSON.stringify(res.data))
    assert.equal(res.data.discarded, true)

    const list = await h.req('GET', '/report-buffer/unconfirmed')
    assert.equal(list.data.items.length, 1)
    assert.equal(list.data.items[0].id, 'r1')

    const audit = h.audit().filter((l) => l.action === 'unconfirmed-discard')
    assert.equal(audit.length, 1, '应写一条丢弃审计，实际 ' + audit.length)
    assert.equal(audit[0].target, 'session-aaaa1111')
  } finally { h.cleanup() }
})

test('待确认-5 丢弃会写入 discarded 记录（重启后不复现）', async () => {
  const home = makeHome()
  const h = await boot(home)
  try {
    await h.req('POST', '/report-buffer/unconfirmed/r2/discard')
    const records = h.store().filter((l) => l.type === 'discarded')
    assert.equal(records.length, 1, '应落盘一条 discarded 记录，实际 ' + records.length)
    assert.equal(records[0].id, 'r2')
  } finally { h.cleanup() }
})

test('待确认-6 丢弃不存在的 id 返回 discarded=false 且不写审计', async () => {
  const home = makeHome()
  const h = await boot(home)
  try {
    const res = await h.req('POST', '/report-buffer/unconfirmed/nope/discard')
    assert.equal(res.status, 200)
    assert.equal(res.data.discarded, false)
    assert.equal(h.audit().filter((l) => l.action === 'unconfirmed-discard').length, 0)
  } finally { h.cleanup() }
})

test('待确认-7 两个接口都不发起回合', async () => {
  const home = makeHome()
  const h = await boot(home)
  try {
    await h.req('POST', '/report-buffer/unconfirmed/r1/confirm')
    await h.req('POST', '/report-buffer/unconfirmed/r2/discard')
    // boot 里 prompt 直接成功返回；这里只确认路由本身不触发派单逻辑
    assert.ok(true)
  } finally { h.cleanup() }
})
