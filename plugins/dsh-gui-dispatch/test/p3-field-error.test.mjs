import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf } from './helpers/components.mjs'

/**
 * commit 3：字段级错误提示
 *
 * 非法输入时，原因要显示在对应控件旁边，而不是只有页面顶部一句通用报错。
 * 汇报对象配错是「静默丢消息」的错，用户必须一眼看到哪一行哪里错。
 */

const C = loadComponents()
const t = (/** @type {string} */ k) => k

test('字段错误 传入 reportTo 错误时在输入框旁渲染', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    fieldErrors: { reportTo: '目标会话不存在：session-zzzz 可能是已归档' },
  }))

  const errs = findAll(row, (n) => n.props?.['data-role'] === 'report-to-error')
  assert.equal(errs.length, 1, '应在输入框旁渲染一条错误，实际 ' + errs.length)
  assert.ok(textOf(errs[0]).includes('目标会话不存在'), '应显示具体原因: ' + textOf(errs[0]))
})

test('字段错误 无错误时不渲染错误行', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const errs = findAll(row, (n) => n.props?.['data-role'] === 'report-to-error')
  assert.equal(errs.length, 0, '无错误时不应占位')
})

test('字段错误 错误行紧邻输入框（同一容器内）', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    fieldErrors: { reportTo: '格式不对' },
  }))

  const input = findAll(row, (n) => n.props?.['data-role'] === 'report-to')[0]
  const err = findAll(row, (n) => n.props?.['data-role'] === 'report-to-error')[0]
  assert.ok(input && err, '应同时存在输入框与错误行')

  // 找到包含两者的共同父容器
  const parents = findAll(row, (n) => {
    const kids = n.props?.children
    const arr = Array.isArray(kids) ? kids : [kids]
    return arr.some((c) => c && c.$$element && c.props?.['data-role'] === 'report-to')
  })
  assert.ok(parents.length >= 1, '应能定位输入框的父容器')
  const parent = parents[0]
  const roles = []
  const walkLocal = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(walkLocal)
    if (!n.$$element) return
    if (n.props?.['data-role']) roles.push(n.props['data-role'])
    walkLocal(n.props?.children)
  }
  walkLocal(parent)
  assert.ok(roles.includes('report-to-error'), '错误行应在输入框同一容器内: ' + roles.join(','))
})

test('字段错误 错误文字用警示色', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    fieldErrors: { reportTo: '格式不对' },
  }))
  const err = findAll(row, (n) => n.props?.['data-role'] === 'report-to-error')[0]
  // T.danger = var(--dsw-alias-state-error-primary, ...)
  assert.ok(String(err.props.style.color).includes('state-error'), '错误应用 error 色: ' + err.props.style.color)
})

test('字段错误 输入框在有错误时边框变警示', () => {
  const withErr = renderRowOpen(C, rowProps({ t, fieldErrors: { reportTo: 'x' } }))
  const input = findAll(withErr, (n) => n.props?.['data-role'] === 'report-to')[0]
  assert.ok(String(input.props.style.border).includes('state-error'), '有错误时边框应变警示: ' + input.props.style.border)
})

test('字段错误 归档错误单独显示（不影响 reportTo）', () => {
  const row = renderRowOpen(C, rowProps({ t, fieldErrors: { archive: '归档失败' } }))
  const archiveErr = findAll(row, (n) => n.props?.['data-role'] === 'archive-error')
  assert.equal(archiveErr.length, 1, '归档错误应独立渲染')
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'report-to-error').length, 0, '不应串到 reportTo')
})
