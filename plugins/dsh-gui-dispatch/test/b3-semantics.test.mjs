import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * B3：通讯口启用开关的语义说明 + 折叠区的三个状态标识
 *
 * 真实渲染 SessionRow（展开态），检查用户实际能看到什么。
 */

const C = loadComponents()
// 用真实词典，断言用户实际读到的文案
const t = realTranslator('zh')

test('B3 启用开关带 hover 说明，且说明覆盖「不发出」与「不接收」', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const toggle = findAll(row, (n) => n.props?.['data-role'] === 'lines-enabled')
  assert.equal(toggle.length, 1, '应有一个通讯口启用开关')

  const hint = String(toggle[0].props.title ?? '')
  assert.ok(hint.length > 0, '开关必须有 title 说明')
  assert.ok(hint.includes('发出') || hint.includes('发送'), '说明应提到发出: ' + hint)
  assert.ok(hint.includes('接收'), '说明应提到接收: ' + hint)
  assert.ok(hint.includes('停用'), '说明应点明等效后果: ' + hint)
})

test('B3 三个状态标识渲染在折叠区', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const folded = findAll(row, (n) => n.props?.['data-role'] === 'folded-badges')
  assert.equal(folded.length, 1, '展开后应有折叠区')

  const text = textOf(folded[0])
  // 用真实词典时这些标识显示为中文
  for (const word of ['在册', '在线', '已授权']) {
    assert.ok(text.includes(word), '折叠区应包含「' + word + '」，实际: ' + text)
  }
})

test('B3 三个标识各带解释性 title', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const folded = findAll(row, (n) => n.props?.['data-role'] === 'folded-badges')[0]
  const titled = findAll(folded, (n) => typeof n.props?.title === 'string' && n.props.title.length > 0)
  const titles = titled.map((n) => String(n.props.title))
  assert.ok(titles.some((t) => t.includes('登记')), '在册标识应有登记说明: ' + titles.join(' | '))
  assert.ok(titles.length >= 3, '三个标识都应有说明，实际 ' + titles.length)
})

test('B3 收起态下折叠区完全不渲染', () => {
  const row = C.SessionRow(rowProps({ t }))
  const folded = findAll(row, (n) => n.props?.['data-role'] === 'folded-badges')
  assert.equal(folded.length, 0, '收起态不应渲染折叠区')
})
