import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  normalizeSessionId,
  truncate,
  findTarget,
  turnEndSeq,
  lastAssistantText,
  compileParameters,
  isReceiptText,
  buildReceipt,
  normalizeWorkspace,
  loadConfig,
  saveConfig,
  RECEIPT_MARK,
  FALLBACK_MAX_CHARS,
} from '../lib/core.js'

/* ---------------- normalizeSessionId ---------------- */

test('normalizeSessionId 接受 session-uuid', () => {
  const id = 'session-a6431db8-4407-4de0-b0d9-5d297cf8e7ec'
  assert.equal(normalizeSessionId(id), id)
})

test('normalizeSessionId 接受 im: 前缀会话', () => {
  assert.ok(normalizeSessionId('im:feishu_7132408b7971:dm:1:oc_y'))
  assert.ok(normalizeSessionId('im:weixin_cea9a7a54b31:dm:1792701013754:o9cq80_e@im.wechat'))
})

test('normalizeSessionId 去除首尾空白', () => {
  assert.equal(normalizeSessionId('  session-abcdef12  '), 'session-abcdef12')
})

test('normalizeSessionId 拒绝空串', () => {
  assert.equal(normalizeSessionId(''), null)
  assert.equal(normalizeSessionId('   '), null)
})

test('normalizeSessionId 拒绝非法字符与命令注入', () => {
  assert.equal(normalizeSessionId('rm -rf /'), null)
  assert.equal(normalizeSessionId('session-abc; rm -rf /'), null)
  assert.equal(normalizeSessionId('../../etc/passwd'), null)
  assert.equal(normalizeSessionId('session-'), null)
})

test('normalizeSessionId 拒绝非字符串', () => {
  assert.equal(normalizeSessionId(null), null)
  assert.equal(normalizeSessionId(undefined), null)
  assert.equal(normalizeSessionId(123), null)
  assert.equal(normalizeSessionId({}), null)
})

/* ---------------- truncate ---------------- */

test('truncate 不超限时原样返回', () => {
  assert.equal(truncate('hello', 10), 'hello')
})

test('truncate 超限时截断并标注', () => {
  const out = truncate('x'.repeat(100), 10)
  assert.ok(out.startsWith('x'.repeat(10)))
  assert.ok(out.includes('[truncated 90 chars]'))
})

test('truncate 缺省上限为 FALLBACK_MAX_CHARS', () => {
  const long = 'y'.repeat(FALLBACK_MAX_CHARS + 50)
  const out = truncate(long)
  assert.ok(out.length > FALLBACK_MAX_CHARS)
  assert.ok(out.includes('[truncated 50 chars]'))
})

test('truncate 非字符串返回空串', () => {
  assert.equal(truncate(null), '')
  assert.equal(truncate(undefined), '')
  assert.equal(truncate(42), '')
})

/* ---------------- findTarget ---------------- */

/** @type {any[]} */
const workspaces = [
  {
    id: 'ws-a',
    name: 'A 组',
    sessions: [
      { id: 'session-aaaa1111', name: '总管', role: '' },
      { id: 'session-aaaa2222', name: '审查官', role: '' },
    ],
  },
  { id: 'ws-empty', name: '空组', sessions: [] },
]

test('findTarget 按 sessionId 命中', () => {
  const hit = findTarget({ sessionId: 'session-aaaa1111' }, workspaces)
  assert.equal(hit.sessionId, 'session-aaaa1111')
  assert.equal(hit.workspace, null)
})

test('findTarget 按 name 命中所属工作区', () => {
  const hit = findTarget({ name: '审查官' }, workspaces)
  assert.equal(hit.sessionId, 'session-aaaa2222')
  assert.equal(hit.workspace.name, 'A 组')
})

test('findTarget 按 workspaceId 取第一个会话', () => {
  const hit = findTarget({ workspaceId: 'ws-a' }, workspaces)
  assert.equal(hit.sessionId, 'session-aaaa1111')
})

test('findTarget 非法 id 抛 session/invalid-id', () => {
  assert.throws(
    () => findTarget({ sessionId: 'not-a-session' }, workspaces),
    (/** @type {any} */ e) => e.code === 'session/invalid-id',
  )
})

test('findTarget 未知工作区抛 workspace/not-found', () => {
  assert.throws(
    () => findTarget({ workspaceId: 'nope' }, workspaces),
    (/** @type {any} */ e) => e.code === 'workspace/not-found',
  )
})

test('findTarget 空工作区抛 session/not-found', () => {
  assert.throws(
    () => findTarget({ workspaceId: 'ws-empty' }, workspaces),
    (/** @type {any} */ e) => e.code === 'session/not-found',
  )
})

test('findTarget 未知名字抛 session/not-found', () => {
  assert.throws(
    () => findTarget({ name: '不存在' }, workspaces),
    (/** @type {any} */ e) => e.code === 'session/not-found',
  )
})

test('findTarget 无参数抛 session/missing', () => {
  assert.throws(
    () => findTarget({}, workspaces),
    (/** @type {any} */ e) => e.code === 'session/missing',
  )
})

/* ---------------- session log helpers ---------------- */

test('turnEndSeq 返回最后一个 turn/end 的 seq', () => {
  const session = { log: [{ seq: 1, type: 'turn/end' }, { seq: 2, type: 'assistant/message' }, { seq: 3, type: 'turn/end' }] }
  assert.equal(turnEndSeq(session), 3)
})

test('turnEndSeq 无事件返回 0', () => {
  assert.equal(turnEndSeq({ log: [] }), 0)
  assert.equal(turnEndSeq(undefined), 0)
  assert.equal(turnEndSeq({}), 0)
})

test('lastAssistantText 取最后一条 assistant 文本', () => {
  const session = {
    log: [
      { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'old' }] } } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'new' }] } } },
    ],
  }
  assert.equal(lastAssistantText(session), 'new')
})

test('lastAssistantText 无内容返回空串', () => {
  assert.equal(lastAssistantText({ log: [] }), '')
  assert.equal(lastAssistantText(undefined), '')
})

/* ---------------- compileParameters ---------------- */

test('compileParameters 空参数仍产出 object 根', () => {
  const schema = /** @type {any} */ (compileParameters({}))
  assert.equal(schema.type, 'object')
  assert.deepEqual(schema.properties, {})
  assert.equal(schema.required, undefined)
})

test('compileParameters 提取 required 属性', () => {
  const schema = /** @type {any} */ (compileParameters({
    text: { type: 'string', required: true },
    wait: { type: 'boolean' },
  }))
  assert.deepEqual(schema.required, ['text'])
  assert.equal(schema.properties.text.type, 'string')
  assert.equal(schema.properties.text.required, undefined)
})

test('compileParameters 非对象输入降级为空 object', () => {
  assert.equal(compileParameters(null).type, 'object')
  assert.equal(compileParameters([]).type, 'object')
})

/* ---------------- receipts ---------------- */

test('isReceiptText 识别回执前缀', () => {
  assert.equal(isReceiptText(`${RECEIPT_MARK}目标=x`), true)
  assert.equal(isReceiptText('普通文本'), false)
  assert.equal(isReceiptText(null), false)
})

test('buildReceipt 单行且含状态与目标', () => {
  const receipt = buildReceipt({
    targetName: '审查官',
    targetId: 'session-aaaa2222',
    status: 'done',
    elapsedMs: 1234,
    text: '第一行\n第二行',
  })
  assert.ok(receipt.startsWith(RECEIPT_MARK))
  assert.ok(!receipt.includes('\n'))
  assert.ok(receipt.includes('状态=done'))
  assert.ok(receipt.includes('用时=1234ms'))
  assert.ok(receipt.includes('第一行 第二行'))
})

test('buildReceipt 空结果标注无输出', () => {
  const receipt = buildReceipt({ targetName: 'x', targetId: 'session-a1', status: 'timeout', elapsedMs: 5, text: '' })
  assert.ok(receipt.includes('（无输出）'))
})

/* ---------------- normalizeWorkspace ---------------- */

test('normalizeWorkspace 补齐缺省字段', () => {
  const ws = normalizeWorkspace({ name: '  组 A  ' })
  assert.equal(ws.name, '组 A')
  assert.ok(typeof ws.id === 'string' && ws.id.length > 0)
  assert.deepEqual(ws.sessions, [])
})

test('normalizeWorkspace 过滤无 id 的会话', () => {
  const ws = normalizeWorkspace({ name: 'g', sessions: [{ name: 'bad' }, { id: 'session-ok1234', name: 'good' }] })
  assert.equal(ws.sessions.length, 1)
  assert.equal(ws.sessions[0].id, 'session-ok1234')
})

test('normalizeWorkspace 非对象返回 null', () => {
  assert.equal(normalizeWorkspace(null), null)
  assert.equal(normalizeWorkspace('x'), null)
})

/* ---------------- config persistence (P0-7 将强化) ---------------- */

test('saveConfig + loadConfig 往返一致', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gd-cfg-'))
  const file = join(dir, 'nested', 'config.json')
  try {
    const config = /** @type {any} */ ({ version: 1, workspaces: [{ id: 'w1', name: '组', sessions: [] }] })
    saveConfig(config, file)
    const loaded = loadConfig(file)
    assert.equal(loaded.workspaces.length, 1)
    assert.equal(loaded.workspaces[0].name, '组')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig 文件不存在返回空配置', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gd-cfg-empty-'))
  try {
    const loaded = loadConfig(join(dir, 'config.json'))
    assert.deepEqual(loaded.workspaces, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
