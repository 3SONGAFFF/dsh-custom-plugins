import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, textOf, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 面板内唤醒按钮（ReportFlow 每行右侧）
 *
 * - 点击发一次请求（经由 onWake 回调）
 * - 成功/失败结果就近显示
 * - busy 态防连点
 * - 今日次数达上限则禁用并说明
 */

const t = realTranslator('zh')

const DATA = {
  workspaces: {
    workspaces: [{
      id: 'w1',
      name: 'A组',
      sessions: [
        { id: 'session-aaaa1111', name: '甲', label: '甲', archive: true, reportTo: 'session-bbbb2222' },
        { id: 'session-bbbb2222', name: '乙', label: '乙', archive: false },
      ],
    }],
  },
}

/** Mount ReportFlow with an injected wake handler. */
async function mount(props = {}) {
  const runtime = createStatefulRuntime()
  const C = loadComponents({ react: runtime.react })
  const calls = []
  const tree = await runtime.act(runtime.createElement(C.ReportFlow, {
    t,
    loading: false,
    error: null,
    data: DATA,
    suppressed: { items: [] },
    onWake: async (sessionId) => { calls.push(sessionId); return '已唤醒' },
    ...props,
  }))
  return { runtime, C, tree, calls }
}

/** Find the wake button of one session row. */
function wakeBtnOf(tree, sessionId) {
  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'flow-row' && n.props['data-session'] === sessionId)
  if (rows.length === 0) return undefined
  return findAll(rows[0], (n) => n.props?.['data-role'] === 'wake-btn')[0]
}

test('唤醒-1 每行有唤醒按钮', async () => {
  const { tree } = await mount()
  assert.ok(wakeBtnOf(tree, 'session-aaaa1111'), '甲应有唤醒按钮')
  assert.ok(wakeBtnOf(tree, 'session-bbbb2222'), '乙应有唤醒按钮')
})

test('唤醒-2 点一次只发一次请求，结果显示在行内', async () => {
  const { runtime, tree, calls } = await mount()
  const btn = wakeBtnOf(tree, 'session-aaaa1111')
  await runtime.act(async () => { await btn.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  assert.equal(calls.length, 1, '应只发一次，实际 ' + calls.length)
  assert.equal(calls[0], 'session-aaaa1111', '请求应指向该行会话')

  const result = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'wake-result' && n.props['data-session'] === 'session-aaaa1111')
  assert.equal(result.length, 1, '应有结果')
  assert.ok(textOf(result[0]).includes('已唤醒'), '成功文案: ' + textOf(result[0]))
})

test('唤醒-3 失败时显示原因', async () => {
  const { runtime, tree } = await mount({
    onWake: async () => { throw new Error('目标会话离线且自动唤醒失败') },
  })
  const btn = wakeBtnOf(tree, 'session-aaaa1111')
  await runtime.act(async () => { await btn.props.onClick({ preventDefault() {}, stopPropagation() {} }) })

  const result = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'wake-result' && n.props['data-session'] === 'session-aaaa1111')
  assert.equal(result.length, 1, '失败也应有反馈')
  assert.ok(textOf(result[0]).includes('唤醒失败'), '应含失败字样: ' + textOf(result[0]))
  assert.ok(textOf(result[0]).includes('离线'), '应含真实原因: ' + textOf(result[0]))
})

test('唤醒-4 达到每日上限时按钮禁用并说明', async () => {
  const { tree } = await mount({
    wakeStatusBySession: {
      'session-aaaa1111': { dayCount: 20, dailyLimit: 20, disabled: false, enabled: true },
    },
  })
  const btn = wakeBtnOf(tree, 'session-aaaa1111')
  assert.equal(btn.props.disabled, true, '达上限应禁用')

  const why = findAll(tree, (n) => n.props?.['data-role'] === 'wake-limit' && n.props['data-session'] === 'session-aaaa1111')
  assert.equal(why.length, 1, '应说明禁用原因')
  assert.ok(/20/.test(textOf(why[0])), '原因应含上限数: ' + textOf(why[0]))
})

test('唤醒-5 被自动关闭时也禁用', async () => {
  const { tree } = await mount({
    wakeStatusBySession: {
      'session-aaaa1111': { dayCount: 5, dailyLimit: 20, disabled: true, enabled: false },
    },
  })
  const btn = wakeBtnOf(tree, 'session-aaaa1111')
  assert.equal(btn.props.disabled, true, '被自动关闭应禁用')
})

test('唤醒-6 另一行不受本行状态影响', async () => {
  const { tree } = await mount({
    wakeStatusBySession: {
      'session-aaaa1111': { dayCount: 20, dailyLimit: 20, disabled: false, enabled: true },
    },
  })
  const other = wakeBtnOf(tree, 'session-bbbb2222')
  assert.equal(other.props.disabled, false, '乙未达上限，不应被禁用')
})
