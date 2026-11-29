import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, realTranslator } from './helpers/components.mjs'

/**
 * 会话头像 —— 前端渲染
 *
 * 20x20 圆角，放在名字左侧。没配 avatar 就不渲染、不占位。
 */

const C = loadComponents()
const t = realTranslator('zh')

const URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test('头像UI-1 配了头像时渲染 img，20x20 圆角', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { avatarDataUri: URI } }))
  const img = findAll(row, (n) => n.props?.['data-role'] === 'session-avatar')
  assert.equal(img.length, 1, '应渲染头像，实际 ' + img.length)

  const props = img[0].props
  assert.equal(props.src, URI, 'src 应是 data URI')
  assert.equal(props.width, 20, '宽度应为 20')
  assert.equal(props.height, 20, '高度应为 20')
  assert.ok(String(props.style.borderRadius).includes('50%') || String(props.style.borderRadius).includes('10'), '应是圆角: ' + props.style.borderRadius)
})

test('头像UI-2 没配头像时不渲染、不占位', () => {
  const row = renderRowOpen(C, rowProps({ t, session: {} }))
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'session-avatar').length, 0, '不应渲染头像')
})

test('头像UI-3 avatarDataUri 为空串时不渲染', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { avatarDataUri: '' } }))
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'session-avatar').length, 0)
})

test('头像UI-4 头像在名字左侧（同一行内先于名字）', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { avatarDataUri: URI, name: '甲' } }))

  // 找到同时含头像与名字的容器，断言子元素顺序是 头像 在 名字 之前
  let checked = false
  for (const n of findAll(row, () => true)) {
    const kids = Array.isArray(n.props?.children) ? n.props.children : [n.props?.children]
    const avatarAt = kids.findIndex((c) => c && c.$$element && c.props?.['data-role'] === 'session-avatar')
    const nameAt = kids.findIndex((c) => c && c.$$element && c.props?.['data-role'] === 'session-name')
    if (avatarAt >= 0 && nameAt >= 0) {
      assert.ok(avatarAt < nameAt, '头像应在名字之前，实际 avatar=' + avatarAt + ' name=' + nameAt)
      checked = true
    }
  }
  assert.equal(checked, true, '应能找到一个同时含头像与名字的容器')
})

test('头像UI-5 头像不影响会话名与开关渲染', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { avatarDataUri: URI, name: '甲', keepAlive: true } }))
  const text = findAll(row, () => true).length
  assert.ok(text > 0)
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'keepalive').length, 1, '开关仍应渲染')
})
