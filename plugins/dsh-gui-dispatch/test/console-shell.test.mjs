import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clientSource, loadComponents, findAll, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 大总管控制台 —— 合并入口 + 五类分级筛选
 *
 * 验收：
 *  1 设置侧栏只剩一个入口「大总管控制台」
 *  2 五类筛选 chips，选中后只显示该类
 *  3 分区可折叠，头部有 aria-expanded
 *  4 二级筛选：会话与通讯按工作区；汇报与审计按会话+动作；待确认按会话
 */

const t = realTranslator('zh')

const SRC = clientSource()

const CATEGORIES = ['overview', 'sessions', 'reports', 'pending', 'tools']

/** Fake api covering every endpoint the console touches. */
function fakeApi() {
  return {
    call: async (path) => {
      if (path === '/workspaces') {
        return {
          workspaces: [{
            id: 'w1',
            name: 'A组',
            sessions: [
              { id: 'session-aaaa1111', name: '甲', label: '甲', online: true, archive: true, reportTo: 'session-bbbb2222', peers: ['session-bbbb2222'], acceptFrom: [] },
              { id: 'session-bbbb2222', name: '乙', label: '乙', online: false, archive: false, peers: [], acceptFrom: ['session-aaaa1111'] },
            ],
          }],
        }
      }
      if (path === '/comm/state') return { greenCount: 1, greyCount: 0, edges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green', reason: null }] }
      if (path === '/report-buffer') return { pending: 0, sent: 3, failed: 0, unconfirmed: 0, dropped: 0, lastFailureAt: null }
      if (path.startsWith('/report-suppressed')) return { count: 0, items: [] }
      if (path.startsWith('/audit')) return { items: [{ ts: '2026-10-25T06:00:00.000Z', action: 'send', status: 'accepted', target: 'session-bbbb2222' }] }
      if (path === '/report-buffer/unconfirmed') return { items: [] }
      if (path === '/keepalive/state') return { status: {} }
      if (path === '/version') return { version: '0.2.0', commit: 'abc1234' }
      return { ok: true }
    },
  }
}

/** Mount the console with its own hook instances. */
async function mount(opts = {}) {
  const runtime = createStatefulRuntime()
  const C = loadComponents({ react: runtime.react })
  const tree = await runtime.act(runtime.createElement(C.ConsolePage, {
    t,
    api: opts.api || fakeApi(),
    disableMs: 0,
    timers: { setInterval: () => 0, clearInterval: () => {} },
    ...opts.props,
  }))
  return { runtime, C, tree }
}

/** Expand one section so its body renders. */
async function openSection(runtime, id) {
  const header = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'console-section-header' && n.props['data-category'] === id)[0]
  if (header && header.props['aria-expanded'] !== 'true') {
    await runtime.act(async () => { await header.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  }
}

/** Find a section by category id. */
function sectionOf(tree, id) {
  return findAll(tree, (n) => n.props?.['data-role'] === 'console-section' && n.props['data-category'] === id)[0]
}

/* ---------------- 1. 入口唯一 ---------------- */

test('控制台-1 设置侧栏只有一个入口，id 与 label 正确', () => {
  const registrations = SRC.match(/ctx\.slots\.register\(\{[\s\S]*?\}\)/g) || []
  assert.equal(registrations.length, 1, '应只有一次 slot 注册，实际 ' + registrations.length)

  const one = registrations[0]
  assert.ok(one.includes("id: 'gui-dispatch-console'"), 'id 应为 gui-dispatch-console: ' + one)
  assert.ok(one.includes('大总管控制台'), 'label 应为「大总管控制台」')
  assert.equal(one.includes('gui-dispatch-cockpit'), false, '旧的 cockpit 入口不应再注册')
})

/* ---------------- 2. 五类筛选 ---------------- */

test('控制台-2 顶部有「全部」+ 五个分类 chips', async () => {
  const { tree } = await mount()
  const chips = findAll(tree, (n) => n.props?.['data-role'] === 'console-chip')
  assert.equal(chips.length, 6, '应有「全部」+5 类，实际 ' + chips.length)

  const ids = chips.map((c) => c.props['data-category'])
  for (const id of ['', ...CATEGORIES]) {
    assert.ok(ids.includes(id), '缺少分类 chip: ' + id)
  }
})

test('控制台-3 选中某一类后只显示该类分区', async () => {
  const { runtime, tree } = await mount()
  const chip = findAll(tree, (n) => n.props?.['data-role'] === 'console-chip' && n.props['data-category'] === 'reports')[0]
  assert.ok(chip, '应有「汇报与审计」chip')

  await runtime.act(async () => { await chip.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  const after = runtime.tree()

  const visible = findAll(after, (n) => n.props?.['data-role'] === 'console-section').map((s) => s.props['data-category'])
  assert.deepEqual(visible, ['reports'], '只应显示 reports 分区，实际 ' + visible.join(','))
})

test('控制台-4 全部模式下五个分区都在', async () => {
  const { tree } = await mount()
  const visible = findAll(tree, (n) => n.props?.['data-role'] === 'console-section').map((s) => s.props['data-category'])
  for (const id of CATEGORIES) assert.ok(visible.includes(id), '缺少分区: ' + id)
})

/* ---------------- 3. 折叠 ---------------- */

test('控制台-5 默认只展开总览，其余折叠', async () => {
  const { tree } = await mount()
  for (const id of CATEGORIES) {
    const header = findAll(tree, (n) => n.props?.['data-role'] === 'console-section-header' && n.props['data-category'] === id)[0]
    assert.ok(header, '缺少分区头: ' + id)
    const expected = id === 'overview' ? 'true' : 'false'
    assert.equal(header.props['aria-expanded'], expected, id + ' 的 aria-expanded 应为 ' + expected)
  }
})

test('控制台-6 点标题切换折叠状态', async () => {
  const { runtime, tree } = await mount()
  const header = findAll(tree, (n) => n.props?.['data-role'] === 'console-section-header' && n.props['data-category'] === 'sessions')[0]
  assert.equal(header.props['aria-expanded'], 'false')

  await runtime.act(async () => { await header.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  const opened = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'console-section-header' && n.props['data-category'] === 'sessions')[0]
  assert.equal(opened.props['aria-expanded'], 'true', '点击后应展开')

  await runtime.act(async () => { await opened.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  const closed = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'console-section-header' && n.props['data-category'] === 'sessions')[0]
  assert.equal(closed.props['aria-expanded'], 'false', '再点应收起')
})

test('控制台-7 分区头是 button 且可聚焦（键盘可达）', async () => {
  const { tree } = await mount()
  const header = findAll(tree, (n) => n.props?.['data-role'] === 'console-section-header')[0]
  assert.equal(header.type, 'button', '分区头应是 button')
  assert.equal(header.props.type, 'button', '应显式声明 type=button')
})

/* ---------------- 4. 二级筛选 ---------------- */

test('控制台-8 汇报与审计分区有「按会话」「按动作」两个筛选器', async () => {
  const { runtime } = await mount()
  await openSection(runtime, 'reports')
  const sec = sectionOf(runtime.tree(), 'reports')
  assert.ok(sec, '应有汇报与审计分区')

  assert.equal(findAll(sec, (n) => n.props?.['data-role'] === 'report-filter-session').length, 1, '应有按会话筛选')
  assert.equal(findAll(sec, (n) => n.props?.['data-role'] === 'report-filter-action').length, 1, '应有按动作筛选')
})

test('控制台-9 待确认分区有「按会话」筛选器', async () => {
  const { runtime } = await mount()
  await openSection(runtime, 'pending')
  const sec = sectionOf(runtime.tree(), 'pending')
  assert.ok(sec, '应有待确认分区')
  assert.equal(findAll(sec, (n) => n.props?.['data-role'] === 'pending-filter-session').length, 1, '应有按会话筛选')
})

test('控制台-10 会话与通讯分区嵌入设置页（按工作区筛选由它承担）', async () => {
  const { runtime } = await mount({ props: { ctx: fakeCtx() } })
  await openSection(runtime, 'sessions')
  const tree = runtime.tree()
  const sec = sectionOf(tree, 'sessions')
  assert.ok(sec, '应有会话与通讯分区')
  // 工作区选择器在 SettingsPage 内部；它自己取数，所以这里只断言嵌入成功。
  assert.equal(findAll(sec, (n) => n.props?.['data-role'] === 'console-sessions').length, 1, '应嵌入设置页容器')
})

/** Minimal ctx stand-in for SettingsPage. */
function fakeCtx() {
  return {
    get: () => undefined,
    slots: { inject: () => {}, register: () => {} },
  }
}
