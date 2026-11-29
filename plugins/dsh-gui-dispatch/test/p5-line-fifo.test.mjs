import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 多对话线队列 —— 验收 3 与 4
 *
 *  3 同一条线上两个任务 -> 严格按派单顺序完成
 *  4 wait:true 只等自己那一单，不被同会话其他单拖长
 */

const BASE = {
  role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
}

/** Boot with a fake prompt that records invocation order and timing. */
async function boot(sessions, delayFor = (/** @type {string} */ _t) => 50) {
  const home = mkdtempSync(join(tmpdir(), 'fifo-'))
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
  /** @type {Array<{text: string, at: number, sessionId: string}>} */
  const calls = []
  const sessionLogs = new Map()

  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: (/** @type {string} */ id) => sessionLogs.get(id) }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionPersistence') return { async list() { return [] } }
      if (k === 'sessionController') {
        return {
          async prompt(/** @type {any} */ req) {
            const text = req.content[0].text
            // 回执会发往调用方会话，不应计入目标会话的投递序列
            calls.push({ text, at: Date.now(), sessionId: req.sessionId })
            const delay = delayFor(text)
            await new Promise((r) => setTimeout(r, delay))
            const log = sessionLogs.get(req.sessionId) ?? { id: req.sessionId, log: [] }
            const base = log.log.length
            log.log.push({ seq: base + 1, type: 'user/message', data: { requestId: req.requestId } })
            log.log.push({ seq: base + 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
            log.log.push({ seq: base + 3, type: 'turn/end' })
            sessionLogs.set(req.sessionId, log)
            return { accepted: true }
          },
        }
      }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(/** @type {any} */ (ctx), {})
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    calls,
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

function pair(lineCount) {
  return [
    { ...BASE, id: 'session-caller01', name: '调用方', peers: ['session-target01'] },
    { ...BASE, id: 'session-target01', name: '目标', lines: { count: lineCount, enabled: true }, acceptFrom: ['session-caller01'] },
  ]
}

/* ---------------- 验收 3：占位互斥，无队列 ---------------- */

test('多线-3 单线被占用时第二次派单被饱和拒绝（无队列）', async () => {
  const s = await boot(pair(1))
  try {
    // 第一条占住唯一的线（慢任务）
    const first = s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'first', wait: false, caller: 'session-caller01' })
    await new Promise((r) => setTimeout(r, 50))

    // 第二条：无线可用，必须被拒，而不是排队
    const second = await s.req('POST', '/dispatch', {
      sessionId: 'session-target01', text: 'second', wait: false, caller: 'session-caller01',
    })
    assert.equal(second.status, 400, '单线被占时应拒绝，实际 ' + second.status)
    assert.equal(second.data.code, 'comm/line-saturated', '应为饱和错误: ' + JSON.stringify(second.data))

    await first
    await new Promise((r) => setTimeout(r, 200))

    // 关键：第二条从未被执行（证明没有排队）
    const toTarget = s.calls.filter((c) => c.sessionId === 'session-target01')
    assert.equal(toTarget.length, 1, '只应有第一条被执行，第二条不得排队后补跑，实际 ' + toTarget.length)
    assert.equal(toTarget[0].text, 'first')
  } finally { s.cleanup() }
})

test('多线-3b 有两条线时第二次派单走另一条空闲线', async () => {
  const s = await boot(pair(2))
  try {
    const first = s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'first', wait: false, caller: 'session-caller01' })
    await new Promise((r) => setTimeout(r, 50))

    // 第二条应走 line 1，被接受
    const second = await s.req('POST', '/dispatch', {
      sessionId: 'session-target01', text: 'second', wait: false, caller: 'session-caller01',
    })
    assert.equal(second.status, 200, '第二条应走空闲线被接受: ' + JSON.stringify(second.data))

    await Promise.all([first, second])
    await new Promise((r) => setTimeout(r, 300))

    const texts = s.calls.filter((c) => c.sessionId === 'session-target01').map((c) => c.text)
    assert.ok(texts.includes('first') && texts.includes('second'), '两条都应执行，实际: ' + texts.join(','))
  } finally { s.cleanup() }
})

/* ---------------- 验收 4：wait:true 只等自己 ---------------- */

test('多线-4 wait:true 不被同会话其他单拖长', async () => {
  // 慢任务 600ms，快任务 50ms
  const s = await boot(pair(3), (text) => (text === 'slow' ? 600 : 50))
  try {
    // 先占一条线跑慢任务
    const slow = s.req('POST', '/dispatch', { sessionId: 'session-target01', text: 'slow', wait: false, caller: 'session-caller01' })
    await new Promise((r) => setTimeout(r, 50))

    // 再派一个 wait:true 的快任务，走另一条线
    const startedAt = Date.now()
    const fast = await s.req('POST', '/dispatch', {
      sessionId: 'session-target01', text: 'fast', wait: true, caller: 'session-caller01', timeoutMs: 3000,
    })
    const elapsed = Date.now() - startedAt

    assert.equal(fast.status, 200, '快任务应成功: ' + JSON.stringify(fast.data))
    assert.ok(elapsed < 500, 'wait:true 不应等慢任务的 600ms，实际耗时 ' + elapsed + 'ms')

    await slow
  } finally { s.cleanup() }
})
