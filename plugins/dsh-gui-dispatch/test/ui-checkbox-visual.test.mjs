import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents } from './helpers/components.mjs'

/**
 * 复选框视觉：未选不能像原生白块
 *
 * 用户实拍反馈：未选中是一个很亮的白圈，看起来像系统白块。
 * 要求：
 *  - 未选中：低对比度半透明描边，不能纯白，也不能依赖 button 的 UA 默认背景
 *  - 选中：品牌色实心 + 白色对勾，对比明确
 *  - 尺寸 16px，形状二选一（圆或圆角 4px），要清楚
 *  - 原生 input 已完全移除（本组件是 button，天然没有系统外观）
 */

const C = loadComponents()
const CheckMark = C.CheckMark

/** Render the control in one state and return its inline style. */
function styleOf(checked) {
  const el = CheckMark({ checked, onChange: () => {} })
  assert.ok(el, 'CheckMark 应返回元素')
  return el.props.style
}

test('复选框-视觉 未选中：中性半透明填充，不漏出白底', () => {
  const style = styleOf(false)
  const bg = String(style.background)
  // 浅色主题下 transparent 会透出页面白底，看起来就是一个白块，所以必须是填充色
  assert.notEqual(bg, 'transparent', '未选中应有中性填充，不能透明: ' + bg)
  assert.equal(style.backgroundColor, bg, 'backgroundColor 必须与 background 一致，压掉 UA 兜底')
  assert.equal(/#fff\b|#ffffff|rgb\(255,\s*255,\s*255\)/i.test(bg), false, '填充不得为纯白: ' + bg)
})

test('复选框-视觉 未选中：描边低对比度且半透明，不是纯白', () => {
  const style = styleOf(false)
  const border = String(style.border)

  // 不得出现纯白
  assert.equal(/#fff\b|#ffffff|rgb\(255,\s*255,\s*255\)/i.test(border), false, '未选中描边不得为纯白: ' + border)

  // 应使用三级文字色（最低对比度的那一档）
  assert.ok(border.includes('--dsw-alias-label-tertiary'), '未选中描边应使用 text-tertiary: ' + border)

  // 必须带透明度：用 rgba(...,<1) 的兜底或显式 opacity
  const hasRgbaAlpha = /rgba\([^)]*,\s*0?\.\d+\s*\)/.test(border)
  const hasOpacity = typeof style.opacity === 'number' && style.opacity < 1
  assert.ok(hasRgbaAlpha || hasOpacity, '未选中必须半透明（rgba alpha 或 opacity<1），实际: ' + border + ' opacity=' + style.opacity)
})

test('复选框-视觉 选中：品牌色实心 + 白色对勾', () => {
  const style = styleOf(true)
  assert.ok(String(style.background).includes('--dsw-alias-label'), '选中应为反转前景色实心: ' + style.background)

  const el = CheckMark({ checked: true, onChange: () => {} })
  const found = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (!n.$$element) return
    found.push(n)
    walk(n.props?.children)
  }
  walk(el)

  const polyline = found.find((n) => n.type === 'polyline')
  assert.ok(polyline, '选中态应有对勾（polyline）')
  assert.ok(String(polyline.props.stroke).includes('--dsw-alias-bg-base'), '对勾应使用页面色（反转），实际: ' + polyline.props.stroke)
})

test('复选框-视觉 尺寸 16px 且形状清楚', () => {
  const style = styleOf(false)
  assert.equal(style.width, 16, '宽度应为 16，实际 ' + style.width)
  assert.equal(style.height, 16, '高度应为 16，实际 ' + style.height)

  // 形状二选一：圆形 50%，或圆角 4px
  const radius = String(style.borderRadius)
  const isCircle = radius === '50%'
  const isRounded = radius === '4px'
  assert.ok(isCircle || isRounded, '形状应为圆形(50%)或圆角(4px)，实际 ' + radius)
})

test('复选框-视觉 不是原生 input（无系统白块来源）', () => {
  const el = CheckMark({ checked: false, onChange: () => {} })
  assert.equal(el.type, 'button', '应为自绘 button，而非 input')
  assert.equal(el.props.role, 'checkbox')
  assert.equal(el.props['aria-checked'], 'false')
})

test('复选框-视觉 选中/未选中视觉参数必须不同', () => {
  const off = styleOf(false)
  const on = styleOf(true)

  assert.notEqual(off.background, on.background, '背景应不同')
  assert.notEqual(off.border, on.border, '描边应不同')
})

test('复选框-视觉 两种状态都不使用纯白背景', () => {
  for (const checked of [false, true]) {
    const style = styleOf(checked)
    const bg = String(style.background)
    assert.equal(
      /^(#fff|#ffffff|white|rgb\(255,\s*255,\s*255\))$/i.test(bg),
      false,
      '背景不得为纯白 (checked=' + checked + '): ' + bg,
    )
  }
})
