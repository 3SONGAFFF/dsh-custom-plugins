import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * 汇报对象输入框不能边打字边校验
 *
 * 隐患（大总管指出）：输入框原来 onChange 每次按键都触发保存+校验，
 * 打字打到一半就会弹「目标会话不存在」。必须改成失焦或点保存时再校验。
 */

const C = loadComponents()
const t = realTranslator('zh')

test('输入框 键入只更新本地草稿，不立即提交', () => {
  /** @type {any[]} */
  const changes = []
  const row = renderRowOpen(C, rowProps({
    t,
    props: { onCommChange: (id, patch) => changes.push({ id, patch }) },
  }))

  const input = findAll(row, (n) => n.props?.['data-role'] === 'report-to')[0]
  assert.ok(input, '应有输入框')

  // 模拟逐字符输入
  input.props.onChange({ target: { value: 's' } })
  input.props.onChange({ target: { value: 'se' } })
  input.props.onChange({ target: { value: 'ses' } })

  assert.equal(changes.length, 0, '键入过程中不得提交，实际提交了 ' + changes.length + ' 次')
})

test('输入框 失焦时才提交一次', () => {
  /** @type {any[]} */
  const changes = []
  const row = renderRowOpen(C, rowProps({
    t,
    props: { onCommChange: (id, patch) => changes.push({ id, patch }) },
  }))

  const input = findAll(row, (n) => n.props?.['data-role'] === 'report-to')[0]
  input.props.onChange({ target: { value: 'session-aaaa1111' } })
  assert.equal(changes.length, 0, '键入时不应提交')

  input.props.onBlur({ target: { value: 'session-aaaa1111' } })
  assert.equal(changes.length, 1, '失焦时应提交一次，实际 ' + changes.length)
  assert.equal(changes[0].patch.reportTo, 'session-aaaa1111', '应提交完整值')
})

test('输入框 值没变化时失焦不重复提交', () => {
  /** @type {any[]} */
  const changes = []
  const row = renderRowOpen(C, rowProps({
    t,
    session: { archive: true, reportTo: 'session-bbbb2222' },
    props: { onCommChange: (id, patch) => changes.push({ id, patch }) },
  }))

  const input = findAll(row, (n) => n.props?.['data-role'] === 'report-to')[0]
  input.props.onBlur({ target: { value: 'session-bbbb2222' } })
  assert.equal(changes.length, 0, '值未变化不应提交')
})

test('输入框 回车也提交（等价于失焦）', () => {
  /** @type {any[]} */
  const changes = []
  const row = renderRowOpen(C, rowProps({
    t,
    props: { onCommChange: (id, patch) => changes.push({ id, patch }) },
  }))

  const input = findAll(row, (n) => n.props?.['data-role'] === 'report-to')[0]
  input.props.onChange({ target: { value: 'session-cccc3333' } })
  input.props.onKeyDown({ key: 'Enter', target: { value: 'session-cccc3333' }, preventDefault() {} })

  assert.equal(changes.length, 1, '回车应提交一次，实际 ' + changes.length)
  assert.equal(changes[0].patch.reportTo, 'session-cccc3333')
})

test('输入框 有错误提示时仍显示在控件旁', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    fieldErrors: { reportTo: '目标会话不存在：session-zzzz' },
  }))
  const err = findAll(row, (n) => n.props?.['data-role'] === 'report-to-error')
  assert.equal(err.length, 1)
  assert.ok(textOf(err[0]).includes('目标会话不存在'))
})
