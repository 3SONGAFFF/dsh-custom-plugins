import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * P0-8：会话行「已授权」徽标是假信号
 *
 * 审计证据：client.js:318 的 ruleHit 写的是
 *   lines.enabled !== false && session.isSupervisor !== undefined
 * 而 normalizeSessionEntry 永远设置 isSupervisor，所以它等价于「通讯口开着」，
 * 与真实授权毫无关系：一个没有任何 peers/acceptFrom 的会话也显示「已授权」。
 *
 * 修复后该徽标必须由真实边集合推导。
 */

const C = loadComponents()
const t = realTranslator('zh')

/** Render a row and read the colour of the 「已授权」 badge. */
function badgeColor(props) {
  const row = renderRowOpen(C, props)
  const folded = findAll(row, (n) => n.props?.['data-role'] === 'folded-badges')
  assert.equal(folded.length, 1, '展开后应有折叠区')
  const badges = findAll(folded[0], (n) => textOf(n) === t('badgeRuleHit'))
  assert.ok(badges.length >= 1, '应有已授权徽标')
  return String(badges[0].props.style.color)
}

test('P0-8 无任何边时「已授权」不得显示为已授权（当前恒为真）', () => {
  // 通讯口开着，但没有任何边（peers/acceptFrom 都空）
  const color = badgeColor(rowProps({
    t,
    session: { lines: { count: 1, enabled: true }, peers: [], acceptFrom: [] },
    commEdges: [],
  }))
  assert.equal(
    color.includes('--dsw-alias-brand'),
    false,
    '没有任何边时不应显示为已授权（品牌色），实际: ' + color,
  )
})

test('P0-8 有 green 边时才显示已授权（品牌色）', () => {
  const color = badgeColor(rowProps({
    t,
    commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green' }],
  }))
  assert.ok(color.includes('--dsw-alias-brand'), '有 green 边时应为品牌色，实际: ' + color)
})

test('P0-8 边存在但全灰时不算已授权', () => {
  const color = badgeColor(rowProps({
    t,
    commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'grey' }],
  }))
  assert.equal(color.includes('--dsw-alias-brand'), false, '全灰边不应算已授权，实际: ' + color)
})

test('P0-8 只统计「自己参与」的边（作为 from 或 to）', () => {
  // 边与本会话无关：属于别人之间的授权
  const color = badgeColor(rowProps({
    t,
    commEdges: [{ from: 'session-bbbb2222', to: 'session-cccc3333', state: 'green' }],
  }))
  assert.equal(
    color.includes('--dsw-alias-brand'),
    false,
    '与本会话无关的边不应让它显示已授权，实际: ' + color,
  )
})

test('P0-8 作为接收方（to）的 green 边也应算已授权', () => {
  const color = badgeColor(rowProps({
    t,
    commEdges: [{ from: 'session-bbbb2222', to: 'session-aaaa1111', state: 'green' }],
  }))
  assert.ok(color.includes('--dsw-alias-brand'), '作为接收方的 green 边也应算，实际: ' + color)
})
