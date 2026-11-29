import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 阶段一 · 交付3：授权闸接入三处入口
 *
 * 核心断言（硬约束）：授权闸必须在幂等缓存之前。
 * 若顺序错误，一次越权调用会被缓存，同 dispatchId 重放即可绕过授权。
 */

/** Build a sandbox DSH_HOME with a v2 config containing a and b. */
function sandbox() {
  const home = mkdtempSync(join(tmpdir(), 'comm-gate-'))
  const dir = join(home, 'gui-dispatch')
  writeFileSync
  return { home, dir }
}

/** Write a config with the given sessions into the sandbox. */
async function seedConfig(home, sessions) {
  const { mkdirSync } = await import('node:fs')
  const dir = join(home, 'gui-dispatch')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A组', sessions }],
  }, null, 2), 'utf8')
}

/** Build a fake ctx that feeds a fresh plugin instance. */
function ctxFor(tools, sessions, prompts, disposers) {
  const agents = new Map()
  const ctx = {
    tools: {
      register(/** @type {any} */ d) {
        tools.push(d)
        agents.set('x', { status: 'idle' })
        return () => {}
      },
    },
    get(/** @type {string} */ k) {
      if (k === 'tools') return ctx.tools
      if (k === 'webServer') return { register: () => () => {} }
      if (k === 'sessions') return { get: (/** @type {string} */ id) => sessions.get(id) }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionController') {
        return {
          async prompt(/** @type {any} */ req) {
            prompts.push(req)
            const s = sessions.get(req.sessionId)
            if (s) {
              const base = s.log.length
              // 必须带 requestId：waitForTurn 依赖它标记「本次投递的回合」
              s.log.push({ seq: base + 1, type: 'user/message', data: { requestId: req.requestId } })
              s.log.push({ seq: base + 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ok' }] } } })
              s.log.push({ seq: base + 3, type: 'turn/end' })
            }
            return { accepted: true }
          },
        }
      }
      return undefined
    },
    on: () => () => {},
    // 收集 disposer，测试结束统一释放（否则 comm 检测器的 setInterval 会吊住进程）
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  return ctx
}

/** Fresh plugin instance bound to the current DSH_HOME. */
async function boot() {
  // Import with a cache-busting query so each test gets a fresh module graph.
  const mod = pluginModule
  const tools = []
  const sessions = new Map()
  const prompts = []
  const routes = []
  /** @type {Array<() => void>} */
  const disposers = []
  const ctx = ctxFor(tools, sessions, prompts, disposers)
  ctx.get = new Proxy(ctx.get, {
    apply(target, thisArg, args) {
      if (args[0] === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      return Reflect.apply(target, thisArg, args)
    },
  })
  mod.apply(/** @type {any} */ (ctx), {})
  const send = /** @type {any} */ (tools.find((t) => t.name === 'gui_send'))
  return { send, sessions, prompts, routes, dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } } }
}

const SESSION_A = {
  id: 'session-aaaa1111', name: 'A', role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false,
}
const SESSION_B = {
  id: 'session-bbbb2222', name: 'B', role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false, isSupervisor: false,
}

test('闸-工具调用 未配置会话调用 -> comm/session-not-configured', async () => {
  const { home } = sandbox()
  const prev = process.env.DSH_HOME
  /** @type {() => void} */
  let dispose = () => {}
  try {
    process.env.DSH_HOME = home
    await seedConfig(home, [SESSION_A, SESSION_B])
    const { send, dispose: d0 } = await boot()
    dispose = d0
    await assert.rejects(
      () => send.execute({ sessionId: 'session-bbbb2222', text: 'hi', wait: false }, { session: { id: 'session-ghost9999' } }),
      (/** @type {any} */ e) => e.code === 'comm/session-not-configured',
    )
  } finally {
    try { dispose() } catch { /* ignore */ }
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})

test('闸-工具调用 无双边授权 -> comm/not-authorized-out', async () => {
  const { home } = sandbox()
  const prev = process.env.DSH_HOME
  /** @type {() => void} */
  let dispose = () => {}
  try {
    process.env.DSH_HOME = home
    await seedConfig(home, [SESSION_A, SESSION_B])
    const { send, dispose: d0 } = await boot()
    dispose = d0
    await assert.rejects(
      () => send.execute({ sessionId: 'session-bbbb2222', text: 'hi', wait: false }, { session: { id: 'session-aaaa1111' } }),
      (/** @type {any} */ e) => e.code === 'comm/not-authorized-out',
    )
  } finally {
    try { dispose() } catch { /* ignore */ }
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})

test('闸-工具调用 双边授权 -> 放行', async () => {
  const { home } = sandbox()
  const prev = process.env.DSH_HOME
  /** @type {() => void} */
  let dispose = () => {}
  try {
    process.env.DSH_HOME = home
    await seedConfig(home, [
      { ...SESSION_A, peers: ['session-bbbb2222'] },
      { ...SESSION_B, acceptFrom: ['session-aaaa1111'] },
    ])
    const { send, sessions, prompts, dispose: d0 } = await boot()
    dispose = d0
    sessions.set('session-bbbb2222', { id: 'session-bbbb2222', log: [{ seq: 1, type: 'turn/end' }] })
    const out = await send.execute({ sessionId: 'session-bbbb2222', text: 'hi', wait: false }, { session: { id: 'session-aaaa1111' } })
    assert.ok(String(out).startsWith('[dispatched]'), String(out))
    assert.equal(prompts.filter((pr) => pr.sessionId === 'session-bbbb2222').length, 1, '应恰好向 B 投递一次')
  } finally {
    try { dispose() } catch { /* ignore */ }
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})

/* ---------------- 硬约束：闸在幂等缓存之前 ---------------- */

test('闸-顺序 越权调用不被缓存，同 dispatchId 重放仍被拒', async () => {
  const { home } = sandbox()
  const prev = process.env.DSH_HOME
  /** @type {() => void} */
  let dispose = () => {}
  try {
    process.env.DSH_HOME = home
    await seedConfig(home, [SESSION_A, SESSION_B])
    const { send, sessions, prompts, dispose: d0 } = await boot()
    dispose = d0
    sessions.set('session-bbbb2222', { id: 'session-bbbb2222', log: [{ seq: 1, type: 'turn/end' }] })

    const args = { sessionId: 'session-bbbb2222', text: 'hi', wait: false, dispatchId: 'replay-key-1' }
    // 第一次：越权被拒
    await assert.rejects(
      () => send.execute(args, { session: { id: 'session-aaaa1111' } }),
      (/** @type {any} */ e) => e.code === 'comm/not-authorized-out',
    )
    // 第二次同 id：若闸在缓存之后，会命中缓存返回「成功」；正确实现必须仍拒绝
    await assert.rejects(
      () => send.execute(args, { session: { id: 'session-aaaa1111' } }),
      (/** @type {any} */ e) => e.code === 'comm/not-authorized-out',
    )
    assert.equal(prompts.length, 0, '越权调用绝不能真的投递')
  } finally {
    try { dispose() } catch { /* ignore */ }
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})

test('闸-顺序 先授权成功再撤销，同 id 重放应被授权闸拒绝而非回放', async () => {
  const { home } = sandbox()
  const prev = process.env.DSH_HOME
  /** @type {() => void} */
  let dispose = () => {}
  try {
    process.env.DSH_HOME = home
    await seedConfig(home, [
      { ...SESSION_A, peers: ['session-bbbb2222'] },
      { ...SESSION_B, acceptFrom: ['session-aaaa1111'] },
    ])
    const { send, sessions, prompts, routes, dispose: d0 } = await boot()
    dispose = d0
    sessions.set('session-bbbb2222', { id: 'session-bbbb2222', log: [{ seq: 1, type: 'turn/end' }] })

    const args = { sessionId: 'session-bbbb2222', text: 'hi', wait: false, dispatchId: 'revoke-key-1' }
    // 授权状态下成功
    await send.execute(args, { session: { id: 'session-aaaa1111' } })
    assert.equal(prompts.filter((pr) => pr.sessionId === 'session-bbbb2222').length, 1, '首次应投递')

    // 撤销授权后（重写 config 并让插件重载），同 id 必须被闸拒绝，而不是回放缓存
    await seedConfig(home, [
      { ...SESSION_A, peers: [], acceptFrom: [] },
      { ...SESSION_B, acceptFrom: [] },
    ])
    // 通过 POST /reload 让插件重读文件并重新编译规则
    const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))
    const res = { status: 0, body: null, writeHead(/** @type {number} */ c) { this.status = c }, end(/** @type {string} */ t) { this.body = JSON.parse(t) } }
    await route.handler({
      method: 'POST',
      url: '/api/gui-dispatch/reload',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
      async *[Symbol.asyncIterator]() {},
    }, res)
    assert.equal(res.status, 200, 'reload 应成功: ' + JSON.stringify(res.body))
    await assert.rejects(
      () => send.execute(args, { session: { id: 'session-aaaa1111' } }),
      (/** @type {any} */ e) => e.code === 'comm/not-authorized-out',
    )
    assert.equal(prompts.filter((pr) => pr.sessionId === 'session-bbbb2222').length, 1, '撤销后不得再投递')
  } finally {
    try { dispose() } catch { /* ignore */ }
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})
