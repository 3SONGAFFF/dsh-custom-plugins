import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, textOf, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 面板二期 · 第一件：审计尾按会话筛选
 *
 * 筛选在前端做，后端接口不变。
 * 默认「全部」；选中某会话后只显示该会话（target）的审计。
 */

const t = realTranslator('zh')

const AUDIT = {
  items: [
    { ts: '2026-10-24T06:00:00.000Z', action: 'send', status: 'accepted', target: 'session-aaaa1111' },
    { ts: '2026-10-24T06:01:00.000Z', action: 'report-suppressed', status: 'short-turn', target: 'session-bbbb2222' },
    { ts: '2026-10-24T06:02:00.000Z', action: 'send', status: 'accepted', target: 'session-aaaa1111' },
  ],
}

const SESSIONS = [
  { id: 'session-aaaa1111', label: '甲' },
  { id: 'session-bbbb2222', label: '乙' },
]

/** Mount AuditTail with its own hook state. */
async function mountAudit(props = {}) {
  const runtime = createStatefulRuntime()
  const C = loadComponents({ react: runtime.react })
  const tree = await runtime.act(runtime.createElement(C.AuditTail, {
    t,
    loading: false,
    error: null,
    data: AUDIT,
    limit: 20,
    sessions: SESSIONS,
    ...props,
  }))
  return { runtime, C, tree }
}

test('筛选-1 默认显示全部 3 条', async () => {
  const { tree } = await mountAudit()
  const rows = findAll(tree, (n) => n.props?.['data-role'] === 'audit-row')
  assert.equal(rows.length, 3, '默认应显示全部，实际 ' + rows.length)
})

test('筛选-2 选中会话后只显示该会话的记录', async () => {
  const { runtime, tree } = await mountAudit()
  const select = findAll(tree, (n) => n.props?.['data-role'] === 'audit-filter')[0]
  assert.ok(select, '应有会话筛选控件')

  await runtime.act(async () => {
    await select.props.onChange({ target: { value: 'session-aaaa1111' } })
  })
  const after = runtime.tree()
  const rows = findAll(after, (n) => n.props?.['data-role'] === 'audit-row')
  assert.equal(rows.length, 2, '甲会话应有 2 条，实际 ' + rows.length)
  for (const row of rows) {
    assert.ok(textOf(row).includes('甲'), '不应混入其他会话: ' + textOf(row))
  }
})

test('筛选-3 切回「全部」恢复 3 条', async () => {
  const { runtime, tree } = await mountAudit()
  const select = findAll(tree, (n) => n.props?.['data-role'] === 'audit-filter')[0]

  await runtime.act(async () => { await select.props.onChange({ target: { value: 'session-bbbb2222' } }) })
  assert.equal(findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'audit-row').length, 1)

  const select2 = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'audit-filter')[0]
  await runtime.act(async () => { await select2.props.onChange({ target: { value: '' } }) })
  assert.equal(findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'audit-row').length, 3, '应恢复全部')
})

test('筛选-4 筛出空结果时显示空态而不是白块', async () => {
  const { runtime, tree } = await mountAudit({
    data: { items: [{ ts: '2026-10-24T06:00:00.000Z', action: 'send', status: 'accepted', target: 'session-aaaa1111' }] },
  })
  const select = findAll(tree, (n) => n.props?.['data-role'] === 'audit-filter')[0]
  await runtime.act(async () => { await select.props.onChange({ target: { value: 'session-bbbb2222' } }) })

  const after = runtime.tree()
  assert.equal(findAll(after, (n) => n.props?.['data-role'] === 'audit-row').length, 0)
  assert.equal(findAll(after, (n) => n.props?.['data-role'] === 'audit-empty').length, 1, '应有空态占位')
})

test('筛选-5 无 sessions 属性时从审计记录里推导候选', async () => {
  const { tree } = await mountAudit({ sessions: undefined })
  const select = findAll(tree, (n) => n.props?.['data-role'] === 'audit-filter')[0]
  assert.ok(select, '仍应有筛选控件')
  const options = findAll(select, (n) => n.type === 'option')
  assert.ok(options.length >= 3, '应有「全部」+ 两个会话，实际 ' + options.length)
})
