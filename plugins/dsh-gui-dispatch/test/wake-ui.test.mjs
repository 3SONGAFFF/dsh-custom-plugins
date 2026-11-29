import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * 按需唤醒 UI 收尾（三件事）
 *
 * 1 开关改名「派活时自动唤醒」，默认开，说明文字讲清只在派单离线时才唤醒
 * 2 「立即唤醒」按钮：点击发一次心跳，结果就近显示，并写审计
 * 3 显示唤醒状态：是否开启 / 今日次数 / 上限 20 / 是否被自动关闭（给出恢复）
 */

const C = loadComponents()
const t = realTranslator('zh')

test('UI-1 开关改名为「派活时自动唤醒」', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const box = findAll(row, (n) => n.props?.['data-role'] === 'keepalive')
  assert.equal(box.length, 1, '应有唤醒开关，实际 ' + box.length)
  const text = textOf(box[0])
  assert.ok(text.includes('派活时自动唤醒'), '文案应为「派活时自动唤醒」，实际: ' + text)
})

test('UI-2 说明文字写明「只在派单且目标离线时才唤醒」', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const hint = findAll(row, (n) => n.props?.['data-role'] === 'keepalive-hint')
  assert.equal(hint.length, 1, '应有说明文字')
  const text = textOf(hint[0])
  assert.ok(/派单|派活/.test(text), '应说明触发条件: ' + text)
  assert.ok(/离线/.test(text), '应说明只对离线: ' + text)
  assert.ok(/空闲|不消耗|取消定时/.test(text), '应说明空闲不消耗: ' + text)
})

test('UI-3 开关默认开启（keepAlive !== false 即视为开）', () => {
  const on = renderRowOpen(C, rowProps({ t, session: { keepAlive: true } }))
  const box = findAll(on, (n) => n.props?.['data-role'] === 'keepalive')[0]
  const marks = findAll(box, (n) => n.props?.role === 'checkbox' || (typeof n.type === 'function' && n.props && 'checked' in n.props))
  assert.ok(marks.length >= 1, '应有勾选控件')
  const checked = marks[0].props.checked ?? marks[0].props['aria-checked'] === 'true'
  assert.equal(checked, true, '已开启应回显为勾选')
})

test('UI-4 有「立即唤醒」按钮', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const btn = findAll(row, (n) => n.props?.['data-role'] === 'wake-now')
  assert.equal(btn.length, 1, '应有立即唤醒按钮，实际 ' + btn.length)
  assert.ok(textOf(btn[0]).includes('立即唤醒'), '按钮文案: ' + textOf(btn[0]))
})

test('UI-5 点立即唤醒会触发回调', () => {
  /** @type {any[]} */
  const calls = []
  const row = renderRowOpen(C, rowProps({
    t,
    props: { onWakeNow: (id, sessionId) => calls.push({ id, sessionId }) },
  }))

  const btn = findAll(row, (n) => n.props?.['data-role'] === 'wake-now')[0]
  btn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  assert.equal(calls.length, 1, '应触发一次回调，实际 ' + calls.length)
})

test('UI-6 唤醒结果显示在按钮旁', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    wakeResult: { ok: true, text: '已唤醒' },
  }))
  const box = findAll(row, (n) => n.props?.['data-role'] === 'wake-result')
  assert.equal(box.length, 1, '应显示唤醒结果')
  assert.ok(textOf(box[0]).includes('已唤醒'), '应显示结果文字: ' + textOf(box[0]))
})

test('UI-7 唤醒失败时显示失败原因', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    wakeResult: { ok: false, text: '目标已在 5 分钟内唤醒过' },
  }))
  const box = findAll(row, (n) => n.props?.['data-role'] === 'wake-result')
  assert.equal(box.length, 1)
  assert.ok(textOf(box[0]).includes('5 分钟内'), '应显示具体原因: ' + textOf(box[0]))
})

test('UI-8 显示今日唤醒次数与上限', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    wakeStatus: { enabled: true, dayCount: 3, dailyLimit: 20, disabled: false },
  }))
  const box = findAll(row, (n) => n.props?.['data-role'] === 'wake-status')
  assert.equal(box.length, 1, '应显示唤醒状态')
  const text = textOf(box[0])
  assert.ok(text.includes('3'), '应显示今日次数: ' + text)
  assert.ok(text.includes('20'), '应显示上限: ' + text)
})

test('UI-9 达到上限时按钮禁用并说明原因', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    wakeStatus: { enabled: true, dayCount: 20, dailyLimit: 20, disabled: false },
  }))
  const btn = findAll(row, (n) => n.props?.['data-role'] === 'wake-now')[0]
  assert.equal(btn.props.disabled, true, '达到上限应禁用')

  const why = findAll(row, (n) => n.props?.['data-role'] === 'wake-limit-reason')
  assert.equal(why.length, 1, '应说明禁用原因')
  assert.ok(/上限|20/.test(textOf(why[0])), '应说明达到上限: ' + textOf(why[0]))
})

test('UI-10 被自动关闭时给出恢复按钮', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    wakeStatus: { enabled: false, dayCount: 5, dailyLimit: 20, disabled: true },
  }))
  const btn = findAll(row, (n) => n.props?.['data-role'] === 'wake-restore')
  assert.equal(btn.length, 1, '被自动关闭时应给出恢复按钮')
})
