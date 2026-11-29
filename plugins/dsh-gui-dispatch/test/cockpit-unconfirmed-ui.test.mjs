import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, textOf, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 待确认队列区块
 *
 * 要求：
 *   - 每行：时间 / 会话 / 轮次 / 摘要（截断）/ 失败原因
 *   - 空态显示「没有待确认」
 *   - 确认：一次请求，成功后行消失
 *   - 丢弃：【必须二次确认】，未确认不发请求
 *   - 动作失败：显示原因，行保留
 */

const t = realTranslator('zh')

const ITEMS = [
  { id: 'r1', sessionId: 'session-aaaa1111', turn: 5, summary: '第一条摘要', reason: 'timeout after 30000ms', attempts: 1, movedAt: Date.parse('2026-10-24T06:00:00.000Z') },
  { id: 'r2', sessionId: 'session-bbbb2222', turn: 6, summary: '第二条摘要', reason: 'ECONNRESET', attempts: 1, movedAt: Date.parse('2026-10-24T06:01:00.000Z') },
  { id: 'r3', sessionId: 'session-aaaa1111', turn: 7, summary: '第三条摘要', reason: 'quiet-hours', attempts: 2, movedAt: Date.parse('2026-10-24T06:02:00.000Z') },
]

/** Fake api: records calls; can be told to fail a given action. */
function fakeApi(opts = {}) {
  const calls = []
  return {
    calls,
    call: async (path, init) => {
      calls.push({ path, init })
      if (opts.failPath && path.includes(opts.failPath)) throw new Error('接口失败：mock')
      if (path.endsWith('/confirm')) return { ok: true, confirmed: true }
      if (path.endsWith('/discard')) return { ok: true, discarded: true }
      return { ok: true }
    },
  }
}

/** Mount the queue with a fixed dataset. */
async function mount(api, props = {}) {
  const runtime = createStatefulRuntime()
  const C = loadComponents({ react: runtime.react })
  const tree = await runtime.act(runtime.createElement(C.UnconfirmedQueue, {
    t,
    api,
    data: { items: ITEMS },
    loading: false,
    error: null,
    ...props,
  }))
  return { runtime, C, tree }
}

/* ---------------- 渲染 ---------------- */

test('待确认UI-1 有数据渲染 3 行，含时间/会话/轮次/摘要/原因', async () => {
  const { tree } = await mount(fakeApi())
  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-row')
  assert.equal(rows.length, 3, '应渲染 3 行，实际 ' + rows.length)

  const text = textOf(rows[0])
  assert.ok(text.includes('session-aaaa1111'), '应含会话: ' + text)
  assert.ok(text.includes('5'), '应含轮次: ' + text)
  assert.ok(text.includes('第一条摘要'), '应含摘要: ' + text)
  assert.ok(text.includes('timeout'), '应含失败原因: ' + text)
})

test('待确认UI-2 空态显示「没有待确认」', async () => {
  const { tree } = await mount(fakeApi(), { data: { items: [] } })
  const empty = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-empty')
  assert.equal(empty.length, 1, '应有空态')
  assert.ok(textOf(empty[0]).includes('没有待确认'), '空态文案: ' + textOf(empty[0]))
})

test('待确认UI-3 摘要过长时截断', async () => {
  const long = '长'.repeat(200)
  const { tree } = await mount(fakeApi(), { data: { items: [{ ...ITEMS[0], summary: long }] } })
  const row = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-row')[0]
  const text = textOf(row)
  assert.ok(text.length < 200, '长摘要应被截断，实际长度 ' + text.length)
  assert.ok(text.includes('…'), '截断应有省略号')
})

/* ---------------- 确认 ---------------- */

test('待确认UI-4 点确认只发一次请求，成功后该行消失', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-row')
  const confirmBtn = findAll(rows[0], (n) => n.props?.['data-role'] === 'confirm-btn')[0]
  assert.ok(confirmBtn, '应有确认按钮')

  await runtime.act(async () => { await confirmBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  const confirmCalls = api.calls.filter((c) => c.path.includes('/confirm'))
  assert.equal(confirmCalls.length, 1, '应只发一次确认请求，实际 ' + confirmCalls.length)
  assert.ok(confirmCalls[0].path.includes('/r1'), '请求应指向该行 id: ' + confirmCalls[0].path)

  const after = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'unconfirmed-row')
  assert.equal(after.length, 2, '成功后该行应消失，剩余 ' + after.length)
  assert.equal(textOf(runtime.tree()).includes('第一条摘要'), false, '不应再出现该行内容')
})

/* ---------------- 丢弃：二次确认 ---------------- */

test('待确认UI-5 点丢弃不立即发请求，先出二次确认', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-row')
  const discardBtn = findAll(rows[0], (n) => n.props?.['data-role'] === 'discard-btn')[0]
  assert.ok(discardBtn, '应有丢弃按钮')

  await runtime.act(async () => { await discardBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  assert.equal(api.calls.filter((c) => c.path.includes('/discard')).length, 0, '二次确认前不得发请求')

  const ask = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'discard-confirm')
  assert.equal(ask.length, 1, '应出现二次确认')
  const askText = textOf(ask[0])
  assert.ok(askText.includes('丢弃'), '确认文案应说明后果: ' + askText)
})

test('待确认UI-6 二次确认后发一次请求并移除该行', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-row')
  const discardBtn = findAll(rows[0], (n) => n.props?.['data-role'] === 'discard-btn')[0]
  await runtime.act(async () => { await discardBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  const yes = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'discard-yes')[0]
  assert.ok(yes, '应有确认丢弃按钮')
  await runtime.act(async () => { await yes.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  assert.equal(api.calls.filter((c) => c.path.includes('/discard')).length, 1, '应发一次丢弃请求')
  const after = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'unconfirmed-row')
  assert.equal(after.length, 2, '丢弃后应移除该行')
})

test('待确认UI-7 二次确认点取消则不发请求且行保留', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-row')
  const discardBtn = findAll(rows[0], (n) => n.props?.['data-role'] === 'discard-btn')[0]
  await runtime.act(async () => { await discardBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  const no = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'discard-no')[0]
  assert.ok(no, '应有取消按钮')
  await runtime.act(async () => { await no.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  assert.equal(api.calls.filter((c) => c.path.includes('/discard')).length, 0, '取消不得发请求')
  assert.equal(findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'unconfirmed-row').length, 3, '行应保留')
})

/* ---------------- 失败 ---------------- */

test('待确认UI-8 接口失败显示原因且行保留', async () => {
  const api = fakeApi({ failPath: '/confirm' })
  const { runtime, tree } = await mount(api)

  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'unconfirmed-row')
  const confirmBtn = findAll(rows[0], (n) => n.props?.['data-role'] === 'confirm-btn')[0]
  await runtime.act(async () => { await confirmBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  const after = runtime.tree()
  assert.equal(findAll(after, (n) => n.props?.['data-role'] === 'unconfirmed-row').length, 3, '失败时行应保留')

  const err = findAll(after, (n) => n.props?.['data-role'] === 'unconfirmed-row-error')
  assert.ok(err.length >= 1, '应显示错误')
  assert.ok(textOf(err[0]).includes('接口失败'), '应显示真实原因: ' + textOf(err[0]))
})
