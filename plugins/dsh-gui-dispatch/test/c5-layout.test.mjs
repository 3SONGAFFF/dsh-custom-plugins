import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * C5：行按钮排版
 *
 * 真实渲染 SessionRow，检查按钮的样式与顺序，而不是搜源码。
 */

const C = loadComponents()
const t = realTranslator('zh')

function row() {
  return C.SessionRow(rowProps({ t }))
}

test('C5 三个行按钮都禁止换行与收缩', () => {
  const buttons = findAll(row(), (n) => n.type === 'button')
  assert.ok(buttons.length >= 3, '至少三个按钮，实际 ' + buttons.length)

  for (const b of buttons) {
    const style = b.props.style ?? {}
    assert.equal(style.whiteSpace, 'nowrap', '按钮文字不应换行: ' + textOf(b))
    assert.equal(style.flexShrink, 0, '按钮不应被压缩: ' + textOf(b))
  }
})

test('C5 按钮按 编辑 -> 删除 -> 通讯口 顺序出现', () => {
  const buttons = findAll(row(), (n) => n.type === 'button')
  const labels = buttons.map((b) => textOf(b).trim())
  const edit = labels.indexOf(t('edit'))
  const remove = labels.indexOf(t('remove'))
  const comm = labels.indexOf(t('commExpand'))

  assert.ok(edit >= 0, '应有编辑按钮，实际: ' + labels.join(','))
  assert.ok(remove > edit, '删除应在编辑之后')
  assert.ok(comm > remove, '通讯口应在删除之后')
})

test('C5 按钮容器不换行且不参与压缩', () => {
  // 找到包含这三个按钮的父容器
  const tree = row()
  const containers = findAll(tree, (n) => {
    const kids = n.props?.children
    const arr = Array.isArray(kids) ? kids : [kids]
    const btnCount = arr.filter((c) => c && c.$$element && c.type === 'button').length
    return btnCount >= 3
  })
  assert.equal(containers.length, 1, '应有一个包含三个按钮的容器，实际 ' + containers.length)
  const style = containers[0].props.style
  assert.equal(style.flexWrap, 'nowrap', '容器不应换行')
  assert.equal(style.flex, 'none', '容器不应参与压缩')
})
