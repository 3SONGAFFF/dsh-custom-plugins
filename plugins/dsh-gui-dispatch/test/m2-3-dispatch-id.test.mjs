import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isGuiSession, isImSession } from '../lib/core.js'

/**
 * M2-3: dispatchId 幂等
 *
 * 问题: 调用方重试（网络抖动、工具重入、模型重复调用）会重复投递同一条任务，
 *   目标会话收到两条相同用户消息，产生两个回合与两次回执。
 *
 * 要求:
 *  - send 接受可选 dispatchId
 *  - 同一 dispatchId 在 10 分钟内重复调用 → 直接返回上次结果，不重复投递
 *  - 默认内部生成（randomUUID）
 *  - 日志与审计记录同一个 id
 *
 * 本文件先锁定「会话类型判定」这一前置能力（M2-3 的幂等键需要区分来源），
 * 幂等逻辑本身在 core.DispatchCache 中测试。
 */

test('M2-3 会话类型判定：GUI 与 IM 互斥', () => {
  assert.equal(isGuiSession('session-aaaa1111'), true)
  assert.equal(isImSession('session-aaaa1111'), false)

  assert.equal(isGuiSession('im:weixin_x:dm:1:o'), false)
  assert.equal(isImSession('im:weixin_x:dm:1:o'), true)
})

test('M2-3 非字符串两种判定都为 false', () => {
  for (const v of [null, undefined, '', 123, {}]) {
    assert.equal(isGuiSession(v), false)
    assert.equal(isImSession(v), false)
  }
})

import { DispatchCache } from '../lib/core.js'

const T0 = 1_000_000

test('M2-3 DispatchCache 同一 id 返回上次结果', () => {
  const c = new DispatchCache({ ttlMs: 600_000 })
  assert.equal(c.get('d1', T0), null)
  c.set('d1', { ok: true, text: 'first' }, T0)
  const again = c.get('d1', T0 + 1)
  assert.equal(again.text, 'first')
})

test('M2-3 超过 10 分钟缓存失效，可再次投递', () => {
  const c = new DispatchCache({ ttlMs: 600_000 })
  c.set('d1', { text: 'first' }, T0)
  assert.equal(c.get('d1', T0 + 599_000).text, 'first')
  assert.equal(c.get('d1', T0 + 600_001), null, '超过 TTL 应失效')
})

test('M2-3 不同 id 互不影响', () => {
  const c = new DispatchCache()
  c.set('d1', { text: 'a' }, T0)
  c.set('d2', { text: 'b' }, T0)
  assert.equal(c.get('d1', T0).text, 'a')
  assert.equal(c.get('d2', T0).text, 'b')
})

test('M2-3 in-flight 去重：并发同 id 可拿到同一个 promise', async () => {
  const c = new DispatchCache()
  let calls = 0
  const job = async () => { calls += 1; await new Promise((r) => setTimeout(r, 20)); return { text: 'x' } }
  const p1 = c.track('d1', job())
  const p2 = c.pending('d1')
  assert.equal(p1, p2, '同一 id 的并发应复用同一个 promise')
  await p1
  assert.equal(calls, 1)
  assert.equal(c.pending('d1'), undefined, '完成后应清除 in-flight')
})

test('M2-3 缓存有界：过期条目被清扫', () => {
  const c = new DispatchCache({ ttlMs: 1000 })
  for (let i = 0; i < 50; i += 1) c.set('d' + i, { text: 'x' }, T0)
  assert.equal(c.size(), 50)
  c.set('late', { text: 'y' }, T0 + 2000)
  assert.equal(c.size(), 1, '过期条目应被清除')
})

// 端到端：同 dispatchId 调两次，目标只收到一次消息
test('M2-3 端到端：同 id 调两次只投递一次', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const sandbox = mkdtempSync(join(tmpdir(), 'gd-idem-'))
  const { mkdirSync: mk } = await import('node:fs')
  mk(join(sandbox, 'gui-dispatch'), { recursive: true })
  const { writeFileSync: wf } = await import('node:fs')
  wf(join(sandbox, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{
      id: 'ws-a', name: 'A组',
      sessions: [
        { id: 'session-target0002', name: 'T', lines: { count: 1, enabled: true }, peers: [], acceptFrom: ['session-caller0001'], acceptExternal: false, isSupervisor: false },
        { id: 'session-caller0001', name: 'C', lines: { count: 1, enabled: true }, peers: ['session-target0002'], acceptFrom: [], acceptExternal: false, isSupervisor: false },
      ],
    }],
  }, null, 2), 'utf8')
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = sandbox
  const mod = await import('../lib/index.js')
  const tools = []

  let promptCalls = 0
  const sessions = new Map([['session-target0002', { id: 'session-target0002', log: [{ seq: 1, type: 'turn/end' }] }]])
  const agents = new Map([['session-target0002', { status: 'idle' }]])

  /** @type {Array<() => void>} */
  const disposers = []
  const ctx = {
    tools: { register(/** @type {any} */ d) { tools.push(d); return () => {} } },
    get(/** @type {string} */ k) {
      if (k === 'tools') return ctx.tools
      if (k === 'webServer') return { register: () => () => {} }
      if (k === 'sessions') return { get: (/** @type {string} */ id) => sessions.get(id) }
      if (k === 'agents') return { get: (/** @type {string} */ id) => agents.get(id) }
      if (k === 'sessionController') {
        return {
          async prompt(/** @type {any} */ req) {
            promptCalls += 1
            const s = sessions.get(req.sessionId)
            const base = s.log.length
            s.log.push({ seq: base + 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }] } } })
            s.log.push({ seq: base + 2, type: 'turn/end' })
            return { accepted: true }
          },
        }
      }
      return undefined
    },
    // 收集 disposer，测试结束统一释放（否则 comm 检测器的 setInterval 会吊住进程）
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  mod.apply(/** @type {any} */ (ctx), {})
  const dispose = () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } }
  const send = /** @type {any} */ (tools.find((t) => t.name === 'gui_send'))

  try {
    const call = { sessionId: 'session-target0002', text: 'same task', wait: false, callback: false, dispatchId: 'idem-key-1' }
    await send.execute(call, { session: { id: 'session-caller0001' } })
    const second = await send.execute(call, { session: { id: 'session-caller0001' } })
    assert.equal(promptCalls, 1, '同一 dispatchId 只应投递一次，实际 ' + promptCalls)
    assert.ok(String(second).startsWith('[replayed]'), '回放输出应为 [replayed]，实际: ' + second)
    assert.ok(String(second).includes('dispatchId=idem-key-1'), '回放输出应带 dispatchId，实际: ' + second)
  } finally {
    try { dispose() } catch { /* ignore */ }
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(sandbox, { recursive: true, force: true })
  }
})

/* ---------------- 回放输出可辨识 ---------------- */

import { formatSendResult } from '../lib/core.js'

/**
 * 审计里已正确标记 idempotent-replay，但工具返回文本仍是
 * `[dispatched] session=... accepted=true`，调用方无法从返回内容判断这是回放。
 * 要求回放分支输出 `[replayed] session=... dispatchId=...`。
 */

test('M2-3 回放输出以 [replayed] 开头并带 dispatchId', () => {
  const out = formatSendResult({
    sessionId: 'session-target0002',
    accepted: true,
    wait: false,
    turnEnded: false,
    text: '',
    elapsedMs: 0,
    dispatchId: 'idem-key-1',
    idempotentReplay: true,
  })
  assert.ok(out.startsWith('[replayed]'), '实际输出: ' + out)
  assert.ok(out.includes('session=session-target0002'), out)
  assert.ok(out.includes('dispatchId=idem-key-1'), out)
  assert.equal(out.includes('[dispatched]'), false, '回放不得伪装成首次投递')
})

test('M2-3 非回放仍是 [dispatched]', () => {
  const out = formatSendResult({
    sessionId: 'session-target0002',
    accepted: true,
    wait: false,
    turnEnded: false,
    text: '',
    elapsedMs: 5,
    idempotentReplay: false,
  })
  assert.ok(out.startsWith('[dispatched]'), out)
})

test('M2-3 回放但已有结果文本时也标 [replayed]', () => {
  const out = formatSendResult({
    sessionId: 'session-target0002',
    accepted: true,
    wait: true,
    turnEnded: true,
    text: 'done',
    elapsedMs: 1200,
    dispatchId: 'idem-key-2',
    idempotentReplay: true,
  })
  assert.ok(out.startsWith('[replayed]'), out)
  assert.ok(out.includes('dispatchId=idem-key-2'), out)
  assert.ok(out.includes('done'), '回放也应带回上次结果')
})
