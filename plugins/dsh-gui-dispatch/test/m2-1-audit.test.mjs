import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AuditLog, AUDIT_MAX_BYTES } from '../lib/core.js'

/**
 * M2-1: 审计台账
 *
 * 每次 send / receipt / timeout / error 追加一行 JSON 到
 * `$DSH_HOME/gui-dispatch/audit.jsonl`：
 *   { ts, dispatchId, action, caller, target, status, elapsedMs, hop }
 *
 * 约束：
 *  - 只追加，不改写已有行
 *  - 超过 10MB 滚动为 audit.jsonl.1
 *  - 写入失败不得影响主流程（审计是旁路）
 */

function tmpFile() {
  const dir = mkdtempSync(join(tmpdir(), 'gd-audit-'))
  return { dir, file: join(dir, 'audit.jsonl') }
}

test('M2-1 正常派单产生 send + receipt 两行', () => {
  const { dir, file } = tmpFile()
  try {
    const log = new AuditLog(file)
    log.record({
      dispatchId: 'd-1',
      action: 'send',
      caller: 'session-caller0001',
      target: 'session-target0002',
      status: 'accepted',
      elapsedMs: 5,
      hop: 0,
    })
    log.record({
      dispatchId: 'd-1',
      action: 'receipt',
      caller: 'session-caller0001',
      target: 'session-target0002',
      status: 'done',
      elapsedMs: 1200,
      hop: 1,
    })

    const lines = readFileSync(file, 'utf8').trim().split('\n')
    assert.equal(lines.length, 2, '应恰好两行')

    const send = JSON.parse(lines[0])
    assert.equal(send.dispatchId, 'd-1')
    assert.equal(send.action, 'send')
    assert.equal(send.hop, 0)
    assert.equal(typeof send.ts, 'string')
    assert.ok(send.ts.includes('T'), 'ts 应为 ISO 时间戳')

    const receipt = JSON.parse(lines[1])
    assert.equal(receipt.action, 'receipt')
    assert.equal(receipt.hop, 1)
    assert.equal(receipt.status, 'done')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M2-1 只追加：后写入不覆盖先写入', () => {
  const { dir, file } = tmpFile()
  try {
    const log = new AuditLog(file)
    log.record({ dispatchId: 'a', action: 'send' })
    log.record({ dispatchId: 'b', action: 'send' })
    log.record({ dispatchId: 'c', action: 'timeout' })
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    assert.equal(lines.length, 3)
    assert.deepEqual(lines.map((l) => JSON.parse(l).dispatchId), ['a', 'b', 'c'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M2-1 超过 10MB 滚动为 .1', () => {
  const { dir, file } = tmpFile()
  try {
    // 预置一个超大文件
    writeFileSync(file, 'x'.repeat(AUDIT_MAX_BYTES + 100), 'utf8')
    assert.ok(statSync(file).size > AUDIT_MAX_BYTES)

    const log = new AuditLog(file)
    log.record({ dispatchId: 'after-rotate', action: 'send' })

    assert.ok(existsSync(file + '.1'), '应产生 audit.jsonl.1')
    const rotated = readFileSync(file + '.1', 'utf8')
    assert.ok(rotated.length >= AUDIT_MAX_BYTES, '滚动文件保留旧内容')
    assert.equal(statSync(file).size < 1000, true, '新文件应只含新记录')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M2-1 写入失败不影响主流程（不抛出）', () => {
  // 指向一个不存在的深层目录，且 disabled 也不抛
  const log = new AuditLog(join(tmpdir(), 'gd-audit-nope', 'deep', 'audit.jsonl'))
  assert.doesNotThrow(() => log.record({ dispatchId: 'x', action: 'send' }))
})

test('M2-1 disabled 时不写文件', () => {
  const { dir, file } = tmpFile()
  try {
    const log = new AuditLog(file, { enabled: false })
    log.record({ dispatchId: 'x', action: 'send' })
    assert.equal(existsSync(file), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M2-1 记录含全部约定字段', () => {
  const { dir, file } = tmpFile()
  try {
    const log = new AuditLog(file)
    log.record({
      dispatchId: 'd-9',
      action: 'error',
      caller: 'session-c1',
      target: 'session-t2',
      status: 'dispatch/self',
      elapsedMs: 0,
      hop: 0,
    })
    const rec = JSON.parse(readFileSync(file, 'utf8').trim())
    for (const key of ['ts', 'dispatchId', 'action', 'caller', 'target', 'status', 'elapsedMs', 'hop']) {
      assert.ok(key in rec, `缺少字段 ${key}`)
    }
    assert.equal(rec.action, 'error')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// 关键：审计必须与真实 send 流程接线，不能只是一个孤立类
test('M2-1 审计与 send 流程接线：真实投递产生 send 行', async () => {
  // Isolate DSH_HOME so the test never writes the real audit trail.
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const sandbox = mkdtempSync(join(tmpdir(), 'gd-audit-live-'))
  // 通讯口授权闸要求双方在簿内且双向授权，否则 send 会先被拒。
  const { mkdirSync: mk } = await import('node:fs')
  mk(join(sandbox, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(sandbox, 'gui-dispatch', 'config.json'), JSON.stringify({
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
  const sessions = new Map([
    ['session-target0002', { id: 'session-target0002', log: [{ seq: 1, type: 'turn/end' }] }],
  ])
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
            const s = sessions.get(req.sessionId)
            const base = s.log.length
            s.log.push({ seq: base + 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ok' }] } } })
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
  await send.execute({ sessionId: 'session-target0002', text: 'hello', wait: false, callback: false }, {
    session: { id: 'session-caller0001' },
  })
  await new Promise((r) => setTimeout(r, 800))

  try {
    const auditPath = join(sandbox, 'gui-dispatch', 'audit.jsonl')
    if (!existsSync(auditPath)) {
      assert.fail('审计文件未生成：' + auditPath)
    }
    const actions = readFileSync(auditPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l).action)
    assert.ok(actions.includes('send'), '应记录 send，实际: ' + actions.join(','))
  } finally {
    try { dispose() } catch { /* ignore */ }
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(sandbox, { recursive: true, force: true })
  }
})
