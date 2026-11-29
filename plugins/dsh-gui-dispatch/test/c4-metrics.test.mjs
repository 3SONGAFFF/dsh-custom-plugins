import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * C4：顶部「在线边」计数与列表「已授权」看起来矛盾
 *
 * 真实渲染 SettingsPage 与 SessionRow，验证两处口径能对上。
 */

const C = loadComponents()
const t = realTranslator('zh')

test('C4 统计徽标明确标注单位是「条边」', () => {
  const unit = t('commEdgesUnit')
  assert.equal(unit, '条边', '单位文案应为「条边」，实际: ' + unit)
})

test('C4 口径说明文字解释「边」与「会话」为何不同', () => {
  const hint = t('commMetricsHint')
  assert.ok(hint.length > 0, '应有口径说明')
  assert.ok(hint.includes('边'), '说明应提到边: ' + hint)
  assert.ok(hint.includes('会话'), '说明应提到会话: ' + hint)
})

test('C4 边计数文案与灰边解释同时存在', () => {
  for (const key of ['commEdges', 'commEdgesUnit', 'commLegendGreen', 'commLegendGrey']) {
    const value = t(key)
    assert.notEqual(value, key, '缺少文案: ' + key)
    assert.ok(value.length > 0)
  }
})

test('C4 行内「已授权」标识由真实边状态推导，而非恒真', () => {
  // 有 green 边 -> 折叠区显示已授权（蓝色）
  const withGreen = renderRowOpen(C, rowProps({
    t,
    commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green' }],
  }))
  const folded1 = findAll(withGreen, (n) => n.props?.['data-role'] === 'folded-badges')[0]
  const badge1 = findAll(folded1, (n) => textOf(n) === t('badgeRuleHit'))
  assert.ok(badge1.length >= 1, '应有「已授权」标识')
  const color1 = String(badge1[0].props.style.color)
  assert.ok(color1.includes('--dsw-alias-brand'), '有 green 边时应为品牌色，实际: ' + color1)

  // 边全灰 -> 同一标识应变为警示色
  const allGrey = renderRowOpen(C, rowProps({
    t,
    commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'grey' }],
  }))
  const folded2 = findAll(allGrey, (n) => n.props?.['data-role'] === 'folded-badges')[0]
  const badge2 = findAll(folded2, (n) => textOf(n) === t('badgeRuleHit'))
  const color2 = String(badge2[0].props.style.color)
  assert.ok(color2.includes('--dsw-alias-state-warning'), '边全灰时应为警示色，实际: ' + color2)
})

test('C4 会话状态点与折叠区标识同源（都看边）', () => {
  const connEdges = [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'grey' }]
  const row = renderRowOpen(C, rowProps({ t, commEdges: connEdges }))

  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')[0]
  assert.equal(dot.props['data-state'], 'amber', '边全灰时状态点应为 amber')

  const folded = findAll(row, (n) => n.props?.['data-role'] === 'folded-badges')[0]
  const badge = findAll(folded, (n) => textOf(n) === t('badgeRuleHit'))[0]
  assert.ok(String(badge.props.style.color).includes('--dsw-alias-state-warning'), '折叠区「已授权」应同步为警示色')
})
