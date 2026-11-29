import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * commit 2：界面控件
 *
 * 会话卡片通讯口区加两个控件：
 *  - 落盘归档开关（archive）
 *  - 汇报对象输入框（reportTo），带说明文字
 */

const C = loadComponents()
const t = realTranslator('zh')

test('界面 归档开关存在，默认关闭', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const toggle = findAll(row, (n) => n.props?.['data-role'] === 'archive')
  assert.equal(toggle.length, 1, '应有归档开关，实际 ' + toggle.length)

  const boxes = findAll(toggle[0], (n) => n.props?.role === 'checkbox' || (typeof n.type === 'function' && n.props && 'checked' in n.props))
  assert.ok(boxes.length >= 1, '开关内应有复选框')
  assert.equal(boxes[0].props.checked ?? boxes[0].props['aria-checked'] === 'true', false, '默认应关闭')
})

test('界面 已归档的会话开关回显为开', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { archive: true } }))
  const toggle = findAll(row, (n) => n.props?.['data-role'] === 'archive')[0]
  const boxes = findAll(toggle, (n) => n.props?.role === 'checkbox' || (typeof n.type === 'function' && n.props && 'checked' in n.props))
  assert.equal(boxes[0].props.checked ?? boxes[0].props['aria-checked'] === 'true', true, '已归档应回显为开')
})

test('界面 汇报对象输入框存在且回显当前值', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { archive: true, reportTo: 'session-bbbb2222' },
  }))
  const inputs = findAll(row, (n) => n.props?.['data-role'] === 'report-to')
  assert.equal(inputs.length, 1, '应有汇报对象输入框，实际 ' + inputs.length)
  assert.equal(inputs[0].props.value, 'session-bbbb2222', '应回显已保存的值')
})

test('界面 汇报对象为空时输入框为空', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const inputs = findAll(row, (n) => n.props?.['data-role'] === 'report-to')
  assert.equal(inputs[0].props.value, '', '未配置时应为空')
})

test('界面 汇报对象说明文字含格式示例', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const hint = findAll(row, (n) => n.props?.['data-role'] === 'report-to-hint')
  assert.equal(hint.length, 1, '应有说明文字')
  const text = textOf(hint[0])
  assert.ok(text.includes('session-') || text.includes('im:'), '说明应给出格式示例: ' + text)
})

test('界面 归档控件带说明（关闭时不影响落盘守卫）', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const toggle = findAll(row, (n) => n.props?.['data-role'] === 'archive')[0]
  const hint = String(toggle.props.title ?? '')
  assert.ok(hint.length > 0, '归档开关应有 title 说明')
})

test('界面 收起态不渲染这两个控件', () => {
  const row = C.SessionRow(rowProps({ t }))
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'archive').length, 0)
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'report-to').length, 0)
})
