import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, textOf, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 总管面板一期 —— 渲染与行为
 *
 * 必测：
 *  1 OverviewBar 数字渲染正确
 *  2 ReportFlow 四种状态（正常/归档关/无汇报对象/被抑制）
 *  3 AuditTail 空态与有数据
 *  4 区块独立性：一个接口 reject，其他区块仍渲染
 *  5 动作：点一次发一次请求；成功/失败文案就近显示
 */

// 纯渲染组件用无状态 runtime 即可。
const C = loadComponents()
// 有状态组件每个测试用【独立】runtime，否则 hook 状态会跨测试泄漏。
// 这是踩过的坑：共享 runtime 时第二个用例读到的是第一个用例留下的 error 状态。
const t = realTranslator('zh')

/** Render a PURE component directly (no hooks needed). */
function render(component, props) {
  return component(props)
}

/* ---------------- 1. OverviewBar ---------------- */

const OVERVIEW_DATA = {
  workspaces: {
    workspaces: [{
      id: 'w1',
      name: 'A组',
      sessions: [
        { id: 's1', name: '甲', online: true, archive: true, reportTo: 's2' },
        { id: 's2', name: '乙', online: true, archive: false },
        { id: 's3', name: '丙', online: false, archive: false },
      ],
    }],
  },
  comm: { greenCount: 4, greyCount: 2 },
  buffer: { pending: 3, sent: 11, failed: 1, unconfirmed: 2, dropped: 5, lastFailureAt: '2026-10-24T05:30:00.000Z' },
}

test('面板-1 OverviewBar 数字渲染正确', () => {
  const node = render(C.OverviewBar, { t, loading: false, error: null, data: OVERVIEW_DATA })
  const text = textOf(node)

  assert.ok(text.includes('3'), '会话数应为 3: ' + text)
  assert.ok(text.includes('2'), '在线数应为 2: ' + text)
  assert.ok(text.includes('4 / 2'), '边数应为 绿4/灰2: ' + text)
  assert.ok(text.includes('3 · 11 · 1 · 2 · 5'), '队列五项应为 3·11·1·2·5: ' + text)
  assert.ok(text.includes('2026-10-24 05:30'), '最近失败时间应显示: ' + text)
})

test('面板-1b OverviewBar 无失败时显示「从未」', () => {
  const data = { ...OVERVIEW_DATA, buffer: { ...OVERVIEW_DATA.buffer, lastFailureAt: null } }
  const node = render(C.OverviewBar, { t, loading: false, error: null, data })
  assert.ok(textOf(node).includes('从未'), '应显示从未失败')
})

/* ---------------- 2. ReportFlow 四态 ---------------- */

test('面板-2 ReportFlow 正常态：归档开 + 有汇报对象 + 已报数', () => {
  const data = {
    workspaces: {
      workspaces: [{
        id: 'w1',
        name: 'A组',
        sessions: [{ id: 's1', name: '甲', label: '甲', archive: true, reportTo: 's2', reportedLast10m: 2 }],
      }],
    },
  }
  const node = render(C.ReportFlow, { t, loading: false, error: null, data, suppressed: { items: [] } })
  const text = textOf(node)
  assert.ok(text.includes('甲'), '应显示会话名')
  assert.ok(text.includes('开'), '归档应为开')
  assert.ok(text.includes('s2'), '应显示汇报对象')
  assert.ok(text.includes('2'), '应显示已报数')
})

test('面板-2b ReportFlow 归档关', () => {
  const data = {
    workspaces: {
      workspaces: [{
        id: 'w1',
        name: 'A组',
        sessions: [{ id: 's1', name: '甲', label: '甲', archive: false }],
      }],
    },
  }
  const node = render(C.ReportFlow, { t, loading: false, error: null, data, suppressed: { items: [] } })
  assert.ok(textOf(node).includes('关'), '归档应显示为关')
})

test('面板-2c ReportFlow 无汇报对象', () => {
  const data = {
    workspaces: {
      workspaces: [{
        id: 'w1',
        name: 'A组',
        sessions: [{ id: 's1', name: '甲', label: '甲', archive: true }],
      }],
    },
  }
  const node = render(C.ReportFlow, { t, loading: false, error: null, data, suppressed: { items: [] } })
  assert.ok(textOf(node).includes('未配置'), '无 reportTo 应显示未配置')
})

test('面板-2d ReportFlow 被抑制原因', () => {
  const data = {
    workspaces: {
      workspaces: [{
        id: 'w1',
        name: 'A组',
        sessions: [{ id: 's1', name: '甲', label: '甲', archive: true, reportTo: 's2' }],
      }],
    },
  }
  const suppressed = {
    count: 2,
    items: [
      { ts: '2026-10-24T05:00:00.000Z', sessionId: 's1', turn: 3, reason: 'short-turn' },
      { ts: '2026-10-24T05:01:00.000Z', sessionId: 's1', turn: 4, reason: 'quiet-hours' },
    ],
  }
  const node = render(C.ReportFlow, { t, loading: false, error: null, data, suppressed })
  const text = textOf(node)
  assert.ok(text.includes('short-turn'), '应显示抑制原因: ' + text)
  assert.ok(text.includes('quiet-hours'), '应显示全部原因')
})

/* ---------------- 3. AuditTail ---------------- */

test('面板-3 AuditTail 空态显示占位', () => {
  const node = render(C.AuditTail, { t, loading: false, error: null, data: { items: [] } })
  const empty = findAll(node, (n) => n.props?.['data-role'] === 'audit-empty')
  assert.equal(empty.length, 1, '空态应有占位')
})

test('面板-3b AuditTail 有数据渲染 N 行', () => {
  const data = {
    items: [
      { ts: '2026-10-24T05:00:00.000Z', action: 'send', status: 'accepted', target: 's2' },
      { ts: '2026-10-24T05:01:00.000Z', action: 'report-suppressed', status: 'short-turn', target: 's1' },
    ],
  }
  const node = render(C.AuditTail, { t, loading: false, error: null, data, limit: 20 })
  const rows = findAll(node, (n) => n.props?.['data-role'] === 'audit-row')
  assert.equal(rows.length, 2, '应渲染 2 行，实际 ' + rows.length)
})

/* ---------------- 4. 区块独立性 ---------------- */

/** Build a fake api where selected paths reject. */
function fakeApi(failing = []) {
  const calls = []
  return {
    calls,
    call: async (path, init) => {
      calls.push({ path, init })
      if (failing.includes(path.split('?')[0])) throw new Error('mock fail: ' + path)
      if (path === '/workspaces') return { workspaces: [{ id: 'w1', name: 'A', sessions: [{ id: 's1', name: '甲', label: '甲', online: true, archive: true, reportTo: 's2' }] }] }
      if (path === '/comm/state') return { greenCount: 1, greyCount: 0 }
      if (path === '/report-buffer') return { pending: 0, sent: 1, failed: 0, unconfirmed: 0, dropped: 0 }
      if (path.startsWith('/report-suppressed')) return { count: 0, items: [] }
      if (path.startsWith('/audit')) return { items: [{ ts: '2026-10-24T05:00:00.000Z', action: 'send', status: 'accepted', target: 's2' }] }
      return { ok: true }
    },
  }
}

test('面板-4 审计接口失败时，总览与汇报流仍渲染', async () => {
  const api = fakeApi(['/audit'])
  const mounted = await mountPanel(api)
  const node = mounted.tree

  const errors = findAll(node, (n) => n.props?.['data-role'] === 'block-error')
  assert.equal(errors.length, 1, '只应有一个区块报错，实际 ' + errors.length)
  assert.equal(errors[0].props['data-block'], 'audit-tail', '报错的应是审计区块')

  // 其他两块照常渲染
  const metrics = findAll(node, (n) => n.props?.['data-role'] === 'overview-metrics')
  assert.equal(metrics.length, 1, '总览应仍渲染')
  const rows = findAll(node, (n) => n.props?.['data-role'] === 'flow-row')
  assert.ok(rows.length >= 1, '汇报流应仍渲染')
})

test('面板-4b 汇报流接口失败时，总览与审计仍渲染', async () => {
  const api = fakeApi(['/report-suppressed'])
  const mounted = await mountPanel(api)
  const node = mounted.tree

  const errors = findAll(node, (n) => n.props?.['data-role'] === 'block-error')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].props['data-block'], 'report-flow')

  assert.equal(findAll(node, (n) => n.props?.['data-role'] === 'overview-metrics').length, 1, '总览应仍渲染')
  assert.equal(findAll(node, (n) => n.props?.['data-role'] === 'audit-row').length, 1, '审计应仍渲染')
})

/* ---------------- 5. 动作 ---------------- */

test('面板-5 点同步规则发出一次请求并在旁显示成功', async () => {
  const api = fakeApi([])
  const mounted = await mountPanel(api)
  const node = mounted.tree

  const btn = findAll(node, (n) => n.props?.['data-role'] === 'action-btn' && n.props['data-action'] === '同步规则')[0]
  assert.ok(btn, '应有同步规则按钮')

  await mounted.runtime.act(async () => { await btn.props.onClick({ preventDefault() {} }) })
  const after = mounted.runtime.tree()

  const syncCalls = api.calls.filter((c) => c.path === '/comm/sync')
  assert.equal(syncCalls.length, 1, '应只发一次同步请求，实际 ' + syncCalls.length)

  const result = findAll(after, (n) => n.props?.['data-role'] === 'action-result' && n.props['data-action'] === '同步规则')
  assert.equal(result.length, 1, '应在按钮旁显示结果')
  assert.ok(textOf(result[0]).includes('已同步'), '成功文案: ' + textOf(result[0]))
})

test('面板-5b 动作失败时错误就近显示', async () => {
  const api = fakeApi(['/comm/sync'])
  const mounted = await mountPanel(api)
  const node = mounted.tree

  const btn = findAll(node, (n) => n.props?.['data-role'] === 'action-btn' && n.props['data-action'] === '同步规则')[0]
  await mounted.runtime.act(async () => { await btn.props.onClick({ preventDefault() {} }) })
  const after = mounted.runtime.tree()

  const result = findAll(after, (n) => n.props?.['data-role'] === 'action-result' && n.props['data-action'] === '同步规则')
  assert.equal(result.length, 1, '失败也应有反馈')
  assert.ok(textOf(result[0]).includes('mock fail'), '应显示真实错误: ' + textOf(result[0]))
})

test('面板-5c 探活按钮发出一次请求', async () => {
  const api = fakeApi([])
  const mounted = await mountPanel(api)
  const node = mounted.tree

  const btn = findAll(node, (n) => n.props?.['data-role'] === 'action-btn' && n.props['data-action'] === '探活')[0]
  await mounted.runtime.act(async () => { await btn.props.onClick({ preventDefault() {} }) })

  assert.equal(api.calls.filter((c) => c.path === '/probe').length, 1, '应发一次探活请求')
})


/**
 * Mount a fresh stateful SupervisorPanel with its own hook instances.
 *
 * @param {object} api fake api
 * @param {object} [opts] extra props
 * @returns {Promise<{runtime: any, S: any, tree: any}>} mounted harness
 */
async function mountPanel(api, opts = {}) {
  const runtime = createStatefulRuntime()
  const S = loadComponents({ react: runtime.react })
  const tree = await runtime.act(runtime.createElement(S.SupervisorPanel, {
    t,
    api,
    disableMs: opts.disableMs ?? 0,
    // 本文件不测自动刷新，注入空定时器：否则 SupervisorPanel 会注册真实的
    // 30 秒 setInterval，而这里从不卸载 —— 测试进程会被它挂住。
    timers: { setInterval: () => 0, clearInterval: () => {} },
  }))
  return { runtime, S, tree }
}
