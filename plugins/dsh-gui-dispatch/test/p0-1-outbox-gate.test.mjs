import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * P0-1：落盘守卫的汇报被通讯授权闸静默拦截
 *
 * 审计实测（P-B）：archive:true + reportTo 的会话触发 turn/end 后，
 * notify 抛 `comm/external-forbidden`，被 catch 成一行日志，
 * 主流程无感，PROMPTS_TO_TARGET = 0。
 *
 * 本测试跑【完整插件】：真实的 outbox 订阅、真实的 service.send、
 * 真实的授权闸，只把宿主换成桩，证明汇报真的送达目标会话。
 */

/** Boot the full plugin and expose the session/event bus. */
async function bootFull(sessions) {
  const home = mkdtempSync(join(tmpdir(), 'p0-1-'))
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
        async prompt(/** @type {any} */ req) { prompts.push(req); return { accepted: true } },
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
    /** Force one buffer drain (reports are queued now, not sent inline). */
    async drain() {
      const res = { status: 0, data: null, writeHead() {}, end(t) { this.data = JSON.parse(t) } }
      await route.handler({
        method: 'POST',
        url: '/api/gui-dispatch/report-buffer/drain',
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
        async *[Symbol.asyncIterator]() {},
      }, res)
      return res.data
    },
    /** Fire one session/event through the real subscription. */
    async fire(session, event) {
      const handler = handlers.get('session/event')
      if (!handler) throw new Error('插件未订阅 session/event')
      handler(session, event)
      // outbox 是 fire-and-forget，给它时间完成异步投递
      await new Promise((r) => setTimeout(r, 200))
    },
    outboxFiles() {
      const dir = join(home, 'gui-dispatch', 'outbox')
      if (!existsSync(dir)) return []
      const out = []
      const walk = (d) => {
        for (const n of readdirSync(d)) {
          const full = join(d, n)
          if (statSync(full).isDirectory()) walk(full)
          else if (n.endsWith('.md')) out.push(full)
        }
      }
      walk(dir)
      return out
    },
    auditLines() {
      try {
        return readFileSync(join(home, 'gui-dispatch', 'audit.jsonl'), 'utf8')
          .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      } catch { return [] }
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

/** A live session whose log ends with one assistant message. */
function finishedSession(id, text) {
  return {
    id,
    log: [
      { seq: 1, type: 'user/message', data: {} },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } },
      { seq: 3, type: 'turn/end', data: {} },
    ],
  }
}

test('P0-1 落盘汇报真的投递到 reportTo（完整插件链路）', async () => {
  // 执行官归档并汇报给总管；两者之间【没有】任何 peers/acceptFrom 授权
  const EMPLOYEE = { ...BASE, id: 'session-aaaa1111', name: '执行官', archive: true, reportTo: 'session-bbbb2222' }
  const BOSS = { ...BASE, id: 'session-bbbb2222', name: '总管' }

  const s = await bootFull([EMPLOYEE, BOSS])
  try {
    await s.fire(finishedSession('session-aaaa1111', '本轮完成：审计四条 P0'), { type: 'turn/end', seq: 3 })
    // 汇报先进缓冲队列，需要排空才会真正送出
    await s.drain()

    // 1) 内容确实落盘
    assert.equal(s.outboxFiles().length, 1, '应生成一份存档')

    // 2) 汇报真的发到了总管（这就是审计说缺失的一环）
    const toBoss = s.prompts.filter((p) => p.sessionId === 'session-bbbb2222')
    assert.equal(toBoss.length, 1, '应向总管投递 1 次汇报，实际 ' + toBoss.length)
    assert.ok(String(toBoss[0].content[0].text).includes('落盘'), '汇报内容应含落盘摘要')
  } finally {
    s.cleanup()
  }
})

test('P0-1 reportTo 指向未授权会话时也必须能送达', async () => {
  // 即便目标没开 acceptExternal，内部汇报也不该被外部调用规则拦住
  const A = { ...BASE, id: 'session-aaaa1111', name: 'A', archive: true, reportTo: 'session-bbbb2222' }
  const B = { ...BASE, id: 'session-bbbb2222', name: 'B', acceptExternal: false }

  const s = await bootFull([A, B])
  try {
    await s.fire(finishedSession('session-aaaa1111', '内容'), { type: 'turn/end', seq: 3 })
    await s.drain()
    const toB = s.prompts.filter((p) => p.sessionId === 'session-bbbb2222')
    assert.equal(toB.length, 1, '内部汇报不应受 acceptExternal 限制，实际 ' + toB.length)
  } finally {
    s.cleanup()
  }
})

test('P0-1 内部汇报不得绕过「自派单」与「回执循环」防护', async () => {
  // reportTo 指向自己：应被拒，不能自己给自己发
  const A = { ...BASE, id: 'session-aaaa1111', name: 'A', archive: true, reportTo: 'session-aaaa1111' }
  const s = await bootFull([A])
  try {
    await s.fire(finishedSession('session-aaaa1111', '内容'), { type: 'turn/end', seq: 3 })
    const self = s.prompts.filter((p) => p.sessionId === 'session-aaaa1111')
    assert.equal(self.length, 0, '不得向自己汇报')
  } finally {
    s.cleanup()
  }
})
