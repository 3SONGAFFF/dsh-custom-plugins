import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { JSDOM } from 'jsdom'

/**
 * C1：复选框选中态必须真实可见
 *
 * 之前的版本断言「源码里有没有 CheckMark 这个字符串」，所以一个永远点不动、
 * 永远显示空圈的实现在 5 个绿灯测试下上线了。
 *
 * 现在用 jsdom 挂载真实 bundle：组件函数真的被执行，返回的元素树真的被检查。
 */

const SRC = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/**
 * 从 bundle 内部取出 CheckMark 组件。
 *
 * bundle 的导出面只有 { name, apply, inject }，所以用一段探针代码在
 * bundle 的作用域里拿到组件函数本身——不是重新实现一份。
 */
function getCheckMark() {
  // 在 bundle 作用域内注入一个导出钩子
  const injected = SRC
    .replace(
      "exports.inject = ['slots', 'locale']",
      "exports.inject = ['slots', 'locale']\n    exports.__test = { CheckMark }",
    )
  assert.notEqual(injected, SRC, '未找到注入点')

  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  const window = dom.window
  let captured = null
  window.__ModuleLoader__ = { load: (e) => { captured = e } }

  const createElement = (type, props, ...children) => ({
    $$element: true,
    type,
    props: {
      ...(props ?? {}),
      children: children.length === 1 ? children[0] : children.length > 1 ? children : (props?.children ?? undefined),
    },
  })
  // The bundle references a bare ; make the jsdom one global first.
  const prevWindow = globalThis.window
  globalThis.window = window
  window.eval(injected)
  const prev = prevWindow
  if (!captured) throw new Error("bundle did not register")
  const exp = /** @type {any} */ (captured).factory((spec) => {
    if (spec === 'react') return { createElement, Fragment: Symbol('Fragment') }
    throw new Error('unexpected: ' + spec)
  })
  globalThis.window = prev
  dom.window.close()

  assert.ok(exp.__test && exp.__test.CheckMark, '未能取出 CheckMark 组件')
  return exp.__test.CheckMark
}

const CheckMark = getCheckMark()

test('C1 不再使用原生 input[type=checkbox]', () => {
  assert.equal(/type:\s*'checkbox'/.test(SRC), false, '原生 checkbox 应全部替换为自绘控件')
})

test('C1 自绘控件是 role=checkbox 且暴露 aria-checked', () => {
  const el = CheckMark({ checked: true, onChange: () => {} })
  assert.equal(el.props.role, 'checkbox')
  assert.equal(el.props['aria-checked'], 'true')
})

test('C1 选中态：品牌色实心 + 对勾', () => {
  const el = CheckMark({ checked: true, onChange: () => {} })
  assert.equal(el.props['data-checked'], 'true')
  assert.ok(String(el.props.style.background).includes('--dsw-alias-label'), '选中应为反转配色实心')
  assert.ok(String(el.props.style.background) !== 'transparent')
  assert.equal(el.props.style.border.includes('--dsw-alias-label'), true, '选中边框应使用反转前景色')
})

test('C1 未选态：中性填充、不透明', () => {
  const el = CheckMark({ checked: false, onChange: () => {} })
  assert.equal(el.props['data-checked'], 'false')
  // 浅色主题下 transparent 会透出页面白底像白块，必须给中性填充
  assert.notEqual(el.props.style.background, 'transparent')
})

test('C1 点击真的会回调 onChange（不是只画不响应）', () => {
  /** @type {boolean[]} */
  const seen = []
  const off = CheckMark({ checked: false, onChange: (v) => seen.push(v) })
  off.props.onClick({ preventDefault() {}, stopPropagation() {} })

  const on = CheckMark({ checked: true, onChange: (v) => seen.push(v) })
  on.props.onClick({ preventDefault() {}, stopPropagation() {} })

  assert.deepEqual(seen, [true, false], '点击应在 true/false 之间正确切换')
})

test('C1 自绘控件不得有 pointer-events:none（点不动的根因）', () => {
  const el = CheckMark({ checked: true, onChange: () => {} })
  assert.equal('pointerEvents' in el.props.style, false, '不得设置 pointerEvents')
  assert.equal(el.props.style.cursor, 'pointer', '应显示可点击光标')
})
