import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * 通讯矩阵（B 区块）
 *
 * 行=源会话，列=目标会话。
 * 格子：绿=可呼叫，灰=不可达，空=无授权。
 * 悬停 title 写明原因（来自 evaluateEdges 的 reason）。
 */

const C = loadComponents()
const t = realTranslator('zh')

const SESSIONS = [
  { id: 'session-aaaa1111', label: '甲' },
  { id: 'session-bbbb2222', label: '乙' },
  { id: 'session-cccc3333', label: '丙' },
]

const EDGES = [
  { from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green', reason: null },
  { from: 'session-aaaa1111', to: 'session-cccc3333', state: 'grey', reason: 'target-offline' },
]

function render(props = {}) {
  return C.CommMatrix({ t, loading: false, error: null, sessions: SESSIONS, edges: EDGES, ...props })
}

/** Find the cell for a from→to pair. */
function cellOf(node, from, to) {
  return findAll(node, (n) => n.props?.['data-role'] === 'matrix-cell'
    && n.props['data-from]'] === undefined
    && n.props['data-from'] === from
    && n.props['data-to'] === to)[0]
}

test('矩阵-1 3 会话 2 条边：绿色可呼叫格子正确', () => {
  const node = render()
  const cell = cellOf(node, 'session-aaaa1111', 'session-bbbb2222')
  assert.ok(cell, '应有该格子')
  assert.equal(cell.props['data-state'], 'green', '状态应为 green')
})

test('矩阵-2 灰色格子带原因 title', () => {
  const node = render()
  const cell = cellOf(node, 'session-aaaa1111', 'session-cccc3333')
  assert.ok(cell, '应有该格子')
  assert.equal(cell.props['data-state'], 'grey', '状态应为 grey')
  assert.ok(String(cell.props.title || '').length > 0, '悬停应有原因')
  assert.ok(String(cell.props.title).includes('target-offline'), '原因应来自 evaluateEdges: ' + cell.props.title)
})

test('矩阵-3 无授权的格子为空态', () => {
  const node = render()
  const cell = cellOf(node, 'session-bbbb2222', 'session-aaaa1111')
  assert.ok(cell, '格子应渲染（空态）')
  assert.equal(cell.props['data-state'], 'empty', '无授权应为 empty')
})

test('矩阵-4 有图例且只有一句', () => {
  const node = render()
  const legend = findAll(node, (n) => n.props?.['data-role'] === 'matrix-legend')
  assert.equal(legend.length, 1, '应有一行图例')
})

test('矩阵-5 超过 8 个会话时省略无通讯配置的并注明数量', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: 'session-' + String(i).padStart(8, '0'), label: 'S' + i }))
  const node = render({
    sessions: many,
    edges: [{ from: 'session-00000000', to: 'session-00000001', state: 'green', reason: null }],
  })
  const note = findAll(node, (n) => n.props?.['data-role'] === 'matrix-omitted')
  assert.equal(note.length, 1, '应有省略提示')
  const text = textOf(note[0])
  assert.ok(/\d+/.test(text), '省略提示应含数量: ' + text)
})

test('矩阵-6 完全没有任何边时显示占位', () => {
  const node = render({ edges: [] })
  const empty = findAll(node, (n) => n.props?.['data-role'] === 'matrix-empty')
  assert.equal(empty.length, 1, '应显示占位')
})

test('矩阵-7 行列表头渲染会话名', () => {
  const node = render()
  const text = textOf(node)
  for (const s of SESSIONS) assert.ok(text.includes(s.label), '应含会话名 ' + s.label)
})
