import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 汇报抑制 —— 与插件链路的接线
 *
 * 验证两件事：
 *   1 被抑制时【不入队】，且写审计 action=report-suppressed（带原因与轮次）
 *   2 值得报的回合照常入队
 *
 * 注意：ctx.on 在真实 Cordis 里是多监听器，所以这里的桩用数组，
 * 不能用单槽 Map——否则回合统计和落盘守卫会互相覆盖。
 */

async function bootWiring(sessionOverrides = {}) {
  const home = mkdtempSync(join(tmpdir(), 'sup-e2e-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{
      id: 'ws-a',
      name: 'A组',
      sessions: [
        { id: 'session-aaaa1111', name: '被观察', role: '', createdAt: 1, lines: { count: 1, enabled: true }, peers: ['session-bbbb2222'], acceptFrom: [], acceptExternal: false, isSupervisor: false, keepAlive: false, archive: true, reportTo: 'session-bbbb2222', ...sessionOverrides },
        { id: 'session-bbbb2222', name: '汇报对象', role: '', createdAt: 1, lines: { count: 1, enabled: true }, peers: [], acceptFrom: ['session-aaaa1111'], acceptExternal: false, isSupervisor: false, keepAlive: false },
      ],
    }],
  }, null, 2), 'utf8')

  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home

  const routes = []
  const disposers = []
  /** @type {Map<string, Function[]>} */
  const handlers = new Map()

  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionController') return { async prompt() { return { accepted: true } } }
      return undefined
    },
    on(/** @type {string} */ name, /** @type {any} */ fn) {
      const list = handlers.get(name) ?? []
      list.push(fn)
      handlers.set(name, list)
      return () => {
        const cur = handlers.get(name) ?? []
        handlers.set(name, cur.filter((x) => x !== fn))
      }
    },
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }

  // 关闭夜间静默：测试不应随运行时段变化而红。
  pluginModule.apply(/** @type {any} */ (ctx), /** @type {any} */ ({
    suppress: { quietHours: { start: '00:00', end: '00:00' } },
  }))

  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    home,
    /** Fire one session event at every registered listener. */
    async fire(session, event) {
      for (const fn of handlers.get('session/event') ?? []) fn(session, event)
      // 给落盘守卫与消费者一点时间
      await new Promise((r) => setTimeout(r, 250))
    },
    auditLines() {
      const f = join(home, 'gui-dispatch', 'audit.jsonl')
      if (!existsSync(f)) return []
      return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    },
    queueSize() {
      const f = join(home, 'gui-dispatch', 'report-queue.jsonl')
      if (!existsSync(f)) return 0
      // 数 enqueue 与 ack 的差，得到仍在队列里的条数
      const live = new Set()
      for (const line of readFileSync(f, 'utf8').trim().split('\n').filter(Boolean)) {
        let rec
        try { rec = JSON.parse(line) } catch { continue }
        if (rec.type === 'enqueue' && rec.item?.id) live.add(rec.item.id)
        else if (rec.type === 'ack' && typeof rec.id === 'string') live.delete(rec.id)
      }
      return live.size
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

/** A live-session stub that exposes one turn ending at `seq`. */
function sessionStub() {
  return {
    id: 'session-aaaa1111',
    log: [
      { seq: 1, type: 'user/message', data: { text: '做点事' } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好了' }] } } },
      { seq: 3, type: 'turn/end' },
    ],
  }
}

test('接线 短回合（无工具调用）-> 不入队，审计写 report-suppressed/short-turn', async () => {
  const h = await bootWiring()
  try {
    const session = sessionStub()
    // 先 turn/start，紧接着 turn/end：时长极短，且没有 tool/call
    await h.fire(session, { type: 'turn/start', seq: 0 })
    await h.fire(session, { type: 'turn/end', seq: 3 })

    const suppressed = h.auditLines().filter((l) => l.action === 'report-suppressed')
    assert.equal(suppressed.length, 1, '应写一条 report-suppressed 审计，实际 ' + suppressed.length)
    assert.equal(suppressed[0].status, 'short-turn', '原因应为 short-turn，实际 ' + suppressed[0].status)
    assert.equal(suppressed[0].target, 'session-aaaa1111')
    assert.ok(String(suppressed[0].flag ?? '').includes('turn=3'), '审计应带轮次，实际 ' + suppressed[0].flag)

    assert.equal(h.queueSize(), 0, '被抑制时不应入队')
  } finally { h.cleanup() }
})

test('接线 空回合 -> 不产生汇报（落盘守卫与抑制层双重兜底）', async () => {
  const h = await bootWiring()
  try {
    // assistant 消息为空文本
    const session = {
      id: 'session-aaaa1111',
      log: [
        { seq: 1, type: 'user/message', data: { text: '在吗' } },
        { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '   ' }] } } },
        { seq: 3, type: 'turn/end' },
      ],
    }
    await h.fire(session, { type: 'turn/start', seq: 0 })
    await h.fire(session, { type: 'turn/end', seq: 3 })

    // 空文本回合在落盘守卫那一层就不会产出汇报，因此到不了抑制层。
    // 这里断言的是【可观测结果】：无论哪一层拦住，都不该有东西进队列。
    // （空回合规则本身的判定由 test/report-suppress.test.mjs 的单测覆盖。）
    assert.equal(h.queueSize(), 0, '空回合不应入队')
    const queued = existsSync(join(h.home, 'gui-dispatch', 'report-queue.jsonl'))
    assert.equal(queued, false, '不应产生队列文件')
  } finally { h.cleanup() }
})

test('接线 有工具调用的长回合 -> 正常入队', async () => {
  const h = await bootWiring()
  try {
    const session = sessionStub()
    await h.fire(session, { type: 'turn/start', seq: 0 })
    // 有工具调用就不算闲聊
    await h.fire(session, { type: 'tool/call', seq: 1 })
    await h.fire(session, { type: 'turn/end', seq: 3 })

    const suppressed = h.auditLines().filter((l) => l.action === 'report-suppressed')
    assert.equal(suppressed.length, 0, '不该被抑制，实际写了 ' + suppressed.length + ' 条')

    // 消费者每 2 秒排空，这里只断言「入过队」：队列文件应存在且有 enqueue
    const f = join(h.home, 'gui-dispatch', 'report-queue.jsonl')
    assert.ok(existsSync(f), '应产生队列文件')
    const text = readFileSync(f, 'utf8')
    assert.ok(text.includes('"type":"enqueue"'), '应有入队记录')
  } finally { h.cleanup() }
})
