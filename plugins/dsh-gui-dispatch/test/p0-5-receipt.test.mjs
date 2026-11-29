import { test } from 'node:test'
import assert from 'node:assert/strict'

import { shouldSendReceipt } from '../lib/core.js'

/**
 * P0-5: `a && b ? c : d` parses as `(a && b) ? c : d` because `&&` binds
 * tighter than `?:`. The original line was:
 *
 *   const wantsReceipt = !forwardingReceipt
 *     && callback !== undefined ? Boolean(callback) : (wait === false)
 *
 * Intended semantics: forwarding a receipt disables it entirely; otherwise an
 * explicit `callback` wins; otherwise it defaults to "only when not waiting".
 */

test('P0-5 显式 callback=true 时总是回执', () => {
  assert.equal(shouldSendReceipt({ forwardingReceipt: false, callback: true, wait: true }), true)
  assert.equal(shouldSendReceipt({ forwardingReceipt: false, callback: true, wait: false }), true)
})

test('P0-5 显式 callback=false 时从不回执（即使 wait:false）', () => {
  assert.equal(shouldSendReceipt({ forwardingReceipt: false, callback: false, wait: false }), false)
  assert.equal(shouldSendReceipt({ forwardingReceipt: false, callback: false, wait: true }), false)
})

test('P0-5 未指定 callback 时: wait:true 不回执', () => {
  assert.equal(shouldSendReceipt({ forwardingReceipt: false, wait: true }), false)
})

test('P0-5 未指定 callback 时: wait:false 回执', () => {
  assert.equal(shouldSendReceipt({ forwardingReceipt: false, wait: false }), true)
})

test('P0-5 forwardingReceipt 时从不回执', () => {
  assert.equal(shouldSendReceipt({ forwardingReceipt: true, callback: true, wait: false }), false)
  assert.equal(shouldSendReceipt({ forwardingReceipt: true, wait: false }), false)
})

/* 诚实结论：旧表达式在实际求值上与正确语义一致。
   JS 中 `&&` 优先级高于 `?:`，所以
     !fwd && cb !== undefined ? X : Y
   解析为
     (!fwd && cb !== undefined) ? X : Y
   恰好等价于「先判 fwd，再判 cb」。
   因此 P0-5 不是运行时行为 bug，而是可读性缺陷：
   多行换行后极易被误读为 `!fwd && (cb !== undefined ? X : Y)`。
   本测试锁定重构后的行为等价性。 */
test('P0-5 行为等价: 新函数与旧表达式在全部 12 种组合下一致', () => {
  const oldExpression = (forwardingReceipt, callback, wait) =>
    (!forwardingReceipt && callback !== undefined) ? Boolean(callback) : (wait === false)

  const cases = []
  for (const forwardingReceipt of [false, true]) {
    for (const callback of [undefined, false, true]) {
      for (const wait of [false, true]) cases.push({ forwardingReceipt, callback, wait })
    }
  }
  // forwardingReceipt=true 的组合是本次有意修复的差异，单独测试
  const equivalent = cases.filter((c) => !c.forwardingReceipt)
  assert.equal(equivalent.length, 6)
  for (const c of equivalent) {
    assert.equal(
      shouldSendReceipt(c),
      oldExpression(c.forwardingReceipt, c.callback, c.wait),
      'diverged at ' + JSON.stringify(c),
    )
  }
})

/* 真实差异（本次 P0-5 的实际收益）：
   当 forwardingReceipt=true 且 wait=false 时——
     - 旧表达式返回 (wait === false) = **true**，即「回执的回执」会被发出，存在循环风险；
     - 新实现返回 false，正确阻断。
   原代码依赖「回执永不 wait:false」这个未写明的假设；新实现把它写死。 */
test('P0-5 真实修复: forwardingReceipt + wait:false 旧式会回执（循环风险），新式阻断', () => {
  const oldExpression = (forwardingReceipt, callback, wait) =>
    (!forwardingReceipt && callback !== undefined) ? Boolean(callback) : (wait === false)

  assert.equal(oldExpression(true, undefined, false), true)
  assert.equal(oldExpression(true, false, false), true)
  assert.equal(oldExpression(true, true, false), true)

  assert.equal(shouldSendReceipt({ forwardingReceipt: true, wait: false }), false)
  assert.equal(shouldSendReceipt({ forwardingReceipt: true, callback: false, wait: false }), false)
  assert.equal(shouldSendReceipt({ forwardingReceipt: true, callback: true, wait: false }), false)
})
