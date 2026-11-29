import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, renderRowOpen, rowProps, findAll, textOf, realTranslator } from './helpers/components.mjs'

/**
 * B1：jsdom 真实渲染测试补齐 5 条要求
 *
 * 1 名字可见且宽度不为 0        -> 见 hotfix-render.test.mjs「名字-渲染」
 * 2 复选框点击触发 onChange     -> 见 c1-render / hotfix-render
 * 3 展开/收起                   -> 本文件
 * 4 保存后重新加载不回落        -> 本文件
 * 5 状态色随在线变化            -> 本文件
 */

const C = loadComponents()
const t = realTranslator('zh')

/* ---------------- 3 展开 / 收起 ---------------- */

test('B1-3 收起态：只有摘要行，没有编辑器与折叠区', () => {
  const row = C.SessionRow(rowProps({ t }))

  const editor = findAll(row, (n) => n.props?.['data-role'] === 'comm-editor')
  const folded = findAll(row, (n) => n.props?.['data-role'] === 'folded-badges')
  const chips = findAll(row, (n) => n.props?.['data-chip'])

  assert.equal(editor.length, 0, '收起态不应渲染通讯口编辑器')
  assert.equal(folded.length, 0, '收起态不应渲染折叠徽标区')
  assert.equal(chips.length, 0, '收起态不应渲染候选 chip')
})

test('B1-3 展开态：编辑器、折叠区、chip 都出现', () => {
  const row = renderRowOpen(C, rowProps({ t }))

  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'comm-editor').length, 1, '展开后应有编辑器')
  assert.equal(findAll(row, (n) => n.props?.['data-role'] === 'folded-badges').length, 1, '展开后应有折叠区')
  assert.ok(findAll(row, (n) => n.props?.['data-chip']).length >= 2, '展开后应有 peer 与 accept chip')
})

test('B1-3 通讯口按钮文案随展开状态切换', () => {
  const collapsed = C.SessionRow(rowProps({ t }))
  const expanded = renderRowOpen(C, rowProps({ t }))

  const collapsedLabels = findAll(collapsed, (n) => n.type === 'button').map((b) => textOf(b).trim())
  const expandedLabels = findAll(expanded, (n) => n.type === 'button').map((b) => textOf(b).trim())

  assert.ok(collapsedLabels.includes(t('commExpand')), '收起态按钮应显示「通讯口」，实际: ' + collapsedLabels.join(','))
  assert.ok(expandedLabels.includes(t('commCollapse')), '展开态按钮应显示「收起」，实际: ' + expandedLabels.join(','))
})

/* ---------------- 4 保存后不回落 ---------------- */

test('B1-4 后端已保存的通讯配置会出现在渲染出的行里（不回落默认值）', () => {
  // 用户在 UI 里把线数改成 3、勾选一个 peer、关闭 acceptExternal
  const saved = {
    lines: { count: 3, enabled: false },
    peers: ['session-bbbb2222'],
    acceptFrom: ['session-cccc3333'],
    acceptExternal: false,
    isSupervisor: false,
  }

  const row = renderRowOpen(C, rowProps({ t, session: { ...saved } }))

  // 线数下拉框应显示 3（不是默认 1）
  const selects = findAll(row, (n) => n.type === 'select')
  assert.equal(selects.length, 1, '应有一个线数下拉框')
  assert.equal(String(selects[0].props.value), '3', '线数应回显保存值 3，实际 ' + selects[0].props.value)

  // 通讯口关闭复选框应是非选中态
  const toggles = findAll(row, (n) => n.props?.['data-role'] === 'lines-enabled')
  assert.equal(toggles.length, 1)
  const checkbox = findAll(toggles[0], (n) => n.props?.role === 'checkbox' || (typeof n.type === 'function' && n.props && 'checked' in n.props))[0]
  const checked = checkbox.props.checked ?? checkbox.props['aria-checked'] === 'true'
  assert.equal(checked, false, 'lines.enabled=false 应回显为未勾选')

  // peers 里的候选应显示为已选
  const peerChips = findAll(row, (n) => n.props?.['data-chip'] === 'peer')
  const targetChip = peerChips.find((c) => textOf(c).includes('审查官'))
  assert.ok(targetChip, '应渲染审查官 chip')
  assert.ok(String(targetChip.props.style.border).includes('--dsw-alias-brand'), '已保存的 peer 应显示为选中态')

  // acceptFrom 里的候选也应显示为已选
  const acceptChips = findAll(row, (n) => n.props?.['data-chip'] === 'accept')
  const acceptTarget = acceptChips.find((c) => textOf(c).includes('插件管理'))
  assert.ok(acceptTarget, '应渲染插件管理 chip')
  assert.ok(String(acceptTarget.props.style.border).includes('--dsw-alias-brand'), '已保存的 acceptFrom 应显示为选中态')
})

test('B1-4 渲染不修改传入的 session（只读投影）', () => {
  const session = {
    ...rowProps().session,
    lines: { count: 5, enabled: true },
    peers: ['session-bbbb2222'],
  }
  const before = JSON.stringify(session)
  renderRowOpen(C, rowProps({ t, session }))
  assert.equal(JSON.stringify(session), before, '渲染不应改动入参')
})

/* ---------------- 5 状态色随在线变化 ---------------- */

test('B1-5 green 边 -> 状态点绿色', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green' }],
  }))
  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')[0]
  assert.equal(dot.props['data-state'], 'green')
  assert.ok(String(dot.props.style.background).includes('--dsw-alias-state-success'), '应为成功色')
})

test('B1-5 目标离线（边为 grey）-> 状态点转警示色', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { online: false },
    commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'grey', reason: 'target-offline' }],
  }))
  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')[0]
  assert.equal(dot.props['data-state'], 'amber', '目标离线时为 amber')
  assert.ok(String(dot.props.style.background).includes('--dsw-alias-state-warning'), '应为警示色')
})

test('B1-5 通讯口关闭 -> 灰色', () => {
  const row = renderRowOpen(C, rowProps({
    t,
    session: { lines: { count: 1, enabled: false } },
    commEdges: [],
  }))
  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')[0]
  assert.equal(dot.props['data-state'], 'grey')
})

test('B1-5 未配置通讯口 -> 无色', () => {
  // 显式把 lines 设为 undefined，模拟「未配置通讯口」的会话
  const session = { ...rowProps().session, lines: undefined }
  const row = renderRowOpen(C, rowProps({ t, session }))
  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')[0]
  assert.equal(dot.props['data-state'], 'none')
  assert.equal(dot.props.style.background, 'transparent', '未配置应为无色')
})

test('B1-5 online 标记随会话在线状态变化', () => {
  const online = renderRowOpen(C, rowProps({ t, session: { online: true } }))
  const offline = renderRowOpen(C, rowProps({ t, session: { online: false } }))

  const dotOn = findAll(online, (n) => n.props?.['data-role'] === 'comm-state')[0]
  const dotOff = findAll(offline, (n) => n.props?.['data-role'] === 'comm-state')[0]

  assert.equal(dotOn.props['data-online'], 'true')
  assert.equal(dotOff.props['data-online'], 'false')
})

/* ---------------- keepAlive 开关 ---------------- */

// 2026-10-24 需求变更：取消定时心跳，改为「派活时自动唤醒」，默认开启。
test('B1-C keepAlive 开关存在且默认开启', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const toggle = findAll(row, (n) => n.props?.['data-role'] === 'keepalive')
  assert.equal(toggle.length, 1, '应有 keepAlive 开关，实际 ' + toggle.length)

  const boxes = findAll(toggle[0], (n) => n.props?.role === 'checkbox' || (typeof n.type === 'function' && n.props && 'checked' in n.props))
  assert.ok(boxes.length >= 1, '开关内应有复选框')
  const checked = boxes[0].props.checked ?? boxes[0].props['aria-checked'] === 'true'
  assert.equal(checked, true, '默认应为开启（派活时自动唤醒）')
})

test('B1-C 已开启 keepAlive 的会话回显为勾选', () => {
  const row = renderRowOpen(C, rowProps({ t, session: { keepAlive: true } }))
  const toggle = findAll(row, (n) => n.props?.['data-role'] === 'keepalive')[0]
  const boxes = findAll(toggle, (n) => n.props?.role === 'checkbox' || (typeof n.type === 'function' && n.props && 'checked' in n.props))
  const checked = boxes[0].props.checked ?? boxes[0].props['aria-checked'] === 'true'
  assert.equal(checked, true, '已开启应回显为勾选')
})

test('B1-C keepAlive 开关带成本说明（间隔与上限）', () => {
  const row = renderRowOpen(C, rowProps({ t }))
  const toggle = findAll(row, (n) => n.props?.['data-role'] === 'keepalive')[0]
  const hint = String(toggle.props.title ?? '')
  assert.ok(hint.includes('5 分钟'), '说明应给出最小间隔: ' + hint)
  assert.ok(hint.includes('20'), '说明应给出每日上限: ' + hint)
  assert.ok(hint.includes('2'), '说明应给出失败停用阈值: ' + hint)
})
