import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * 多对话线 —— 设置页展示
 *
 * 要求：显示「N 条线，M 条忙」，并标注「排队位，非并行」。
 */

const C = loadComponents()
const t = realTranslator('zh')

test('多线-UI 显示线数与忙碌数', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { lines: { count: 3, enabled: true } },
    lineUsage: { total: 3, busy: 1, idle: 2, saturatedLast5m: 0 },
  }))

  const host = findAll(row, (n) => n.props?.['data-role'] === 'line-usage')
  assert.equal(host.length, 1, '应有线占用显示，实际 ' + host.length)

  const text = textOf(host[0])
  assert.ok(text.includes('3'), '应显示总线条数: ' + text)
  assert.ok(text.includes('1'), '应显示忙碌数: ' + text)
})

test('多线-UI 标注「排队位，非并行」', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { lines: { count: 2, enabled: true } },
    lineUsage: { total: 2, busy: 0, idle: 2, saturatedLast5m: 0 },
  }))

  const hint = findAll(row, (n) => n.props?.['data-role'] === 'line-usage-hint')
  assert.equal(hint.length, 1, '应有「排队位，非并行」标注')
  const text = textOf(hint[0])
  assert.ok(/排队位/.test(text), '应含「排队位」: ' + text)
  assert.ok(/非并行/.test(text), '应含「非并行」: ' + text)
})

test('多线-UI 无 lineUsage 时也能渲染（降级不报错）', () => {
  const row = renderRowOpen(C, rowProps({ t, lineUsage: undefined }))
  const host = findAll(row, (n) => n.props?.['data-role'] === 'line-usage')
  assert.ok(host.length <= 1, '无占用数据时不应崩溃')
})

test('多线-UI 有饱和记录时给出提示', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { lines: { count: 1, enabled: true } },
    lineUsage: { total: 1, busy: 1, idle: 0, saturatedLast5m: 5 },
  }))

  const text = textOf(row)
  assert.ok(text.includes('拥塞') || text.includes('饱和') || text.includes('满'), '有饱和记录时应提示用户可加线: ' + text.slice(0, 200))
})
