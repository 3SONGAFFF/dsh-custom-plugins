import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 三级缓冲 —— 第三级：与落盘守卫接线
 *
 * 目标：落盘汇报不再直接发，而是进队列由串行消费者发送。
 * 这样多会话同时完成时，IM 侧看到的是有先后、有间隔的序列，
 * 而不是一串并发请求。
 */

async function bootFull(sessions) {
  const home = mkdtempSync(join(tmpdir(), 'buf-e2e-'))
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
  /** @type {any[]} */
  const prompts = []
  /** @type {Map<string, any>} */
  const handlers = new Map()

  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionController') return {
        async prompt(/** @type {any} */ req) {
          prompts.push({ ...req, at: Date.now() })
          return { accepted: true }
        },
      }
      return undefined
    },
    on(/** @type {string} */ name, /** @type {any} */ fn) {
      handlers.set(name, fn)
      return () => handlers.delete(name)
    },
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }

  // 显式关闭夜间静默，否则测试在 23:00-08:00 之间跑会被抑制而误红。
  mod.apply(/** @type {any} */ (ctx), /** @type {any} */ ({ suppress: { quietHours: { start: "00:00", end: "00:00" } } }))
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    home,
    prompts,
    async fire(session, event) {
      const handler = handlers.get('session/event')
      if (!handler) throw new Error('未订阅 session/event')
      handler(session, event)
      await new Promise((r) => setTimeout(r, 300))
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
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
}

function finished(id, text) {
  return {
    id,
    log: [
      { seq: 1, type: 'user/message', data: {} },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } },
      { seq: 3, type: 'turn/end', data: {} },
    ],
  }
}

test('缓冲-接线 汇报进队列，由消费者统一送出', async () => {
  const A = { ...BASE, id: 'session-aaaa1111', name: 'A', archive: true, reportTo: 'session-boss0001' }
  const B = { ...BASE, id: 'session-bbbb2222', name: 'B', archive: true, reportTo: 'session-boss0001' }
  const BOSS = { ...BASE, id: 'session-boss0001', name: '总管' }

  const s = await bootFull([A, B, BOSS])
  try {
    // 两个会话同时完成
    await Promise.all([
      s.fire(finished('session-aaaa1111', 'A 完成'), { type: 'turn/end', seq: 3 }),
      s.fire(finished('session-bbbb2222', 'B 完成'), { type: 'turn/end', seq: 3 }),
    ])

    // 手动排空（不等 2 秒定时器，测试要快且确定）
    await s.req('POST', '/report-buffer/drain', {})

    const toBoss = s.prompts.filter((p) => p.sessionId === 'session-boss0001')
    assert.equal(toBoss.length, 2, '两个会话的汇报都应送达，实际 ' + toBoss.length)
  } finally { s.cleanup() }
})

test('缓冲-接线 暴露队列状态与手动排空接口', async () => {
  const A = { ...BASE, id: 'session-aaaa1111', name: 'A', archive: true, reportTo: 'session-boss0001' }
  const BOSS = { ...BASE, id: 'session-boss0001', name: '总管' }

  const s = await bootFull([A, BOSS])
  try {
    const state = await s.req('GET', '/report-buffer')
    assert.equal(state.status, 200, JSON.stringify(state.data))
    assert.equal(typeof state.data.pending, 'number', '应报告队列长度')
    assert.equal(typeof state.data.sent, 'number', '应报告已发送数')
    assert.equal(typeof state.data.failed, 'number', '应报告失败数')
    assert.equal(typeof state.data.dropped, 'number', '应报告丢弃数')
  } finally { s.cleanup() }
})

test('缓冲-接线 汇报顺序与完成时间一致', async () => {
  const A = { ...BASE, id: 'session-aaaa1111', name: 'A', archive: true, reportTo: 'session-boss0001' }
  const B = { ...BASE, id: 'session-bbbb2222', name: 'B', archive: true, reportTo: 'session-boss0001' }
  const BOSS = { ...BASE, id: 'session-boss0001', name: '总管' }

  const s = await bootFull([A, B, BOSS])
  try {
    await s.fire(finished('session-aaaa1111', '先完成'), { type: 'turn/end', seq: 3 })
    await new Promise((r) => setTimeout(r, 120))
    await s.fire(finished('session-bbbb2222', '后完成'), { type: 'turn/end', seq: 3 })
    await s.req('POST', '/report-buffer/drain', {})

    const toBoss = s.prompts.filter((p) => p.sessionId === 'session-boss0001')
    assert.equal(toBoss.length, 2)
    // 后完成的报告里应带 B 的名字
    assert.ok(String(toBoss[1].content[0].text).includes('B'), '第二条应为 B 的汇报')
  } finally { s.cleanup() }
})
