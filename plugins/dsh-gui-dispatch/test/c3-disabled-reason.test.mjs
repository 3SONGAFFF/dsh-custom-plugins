import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * C3：不可用/需注意的候选要有原因提示，不能只给一个灰点让人猜。
 */

const C = loadComponents()
const t = realTranslator('zh')

test('C3 带原因的候选 chip 把原因渲染为 title', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const chips = findAll(row, (n) => n.props?.['data-chip'] === 'peer')
  assert.ok(chips.length >= 1, '应渲染 peer chip')

  const withReason = chips.filter((c) => String(c.props.title ?? '').includes('工作区'))
  assert.equal(withReason.length, 1, '跨工作区候选应带原因 title，实际 ' + chips.length + ' 个 chip')
})

test('C3 带原因的 chip 显示可见提示图标', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const chips = findAll(row, (n) => n.props?.['data-chip'] === 'peer')
  const withReason = chips.filter((c) => String(c.props.title ?? '').includes('工作区'))
  assert.ok(textOf(withReason[0]).includes('ⓘ'), '应有可见的 ⓘ 图标')
})

test('C3 普通候选不带多余提示', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const chips = findAll(row, (n) => n.props?.['data-chip'] === 'peer')
  const normal = chips.find((c) => textOf(c).includes('审查官'))
  assert.ok(normal, '应渲染审查官 chip')
  assert.equal(textOf(normal).includes('ⓘ'), false, '无问题的候选不应显示提示图标')
})

test('C3 已选中的 chip 用品牌色边框，未选中的不用', () => {
  // 样例会话的 peers 含 session-bbbb2222，acceptFrom 为空，
  // 因此同一候选在两类 chip 里选中态相反，可直接对比。
  const row = renderRowOpen(C, rowProps({ t }))
  const peerChips = findAll(row, (n) => n.props?.['data-chip'] === 'peer')
  const acceptChips = findAll(row, (n) => n.props?.['data-chip'] === 'accept')
  assert.ok(peerChips.length >= 1 && acceptChips.length >= 1, '两类 chip 都应渲染')

  const checkedBorder = String(peerChips[0].props.style.border)
  const uncheckedBorder = String(acceptChips[0].props.style.border)

  assert.ok(checkedBorder.includes('--dsw-alias-brand'), '已选中应用品牌色边框，实际: ' + checkedBorder)
  assert.equal(uncheckedBorder.includes('--dsw-alias-brand'), false, '未选中不应使用品牌色，实际: ' + uncheckedBorder)
  assert.notEqual(checkedBorder, uncheckedBorder, '两种状态视觉必须可区分')
})
