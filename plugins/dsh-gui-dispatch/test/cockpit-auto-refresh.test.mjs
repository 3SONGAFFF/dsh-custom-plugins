import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, textOf, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 面板二期 · 第二件：数据自动刷新
 *
 * 要求：
 *   - 每 30 秒刷新三个区块，提供开关（默认开）
 *   - 刷新失败【不清空已有数据】，只在区块上标记失败原因
 *   - 关掉开关立即停；组件卸载必须清理定时器，不许残留
 *
 * 时钟与定时器全部注入，测试不真等 30 秒。
 */

const t = realTranslator('zh')

/** Deterministic timer harness:手动 tick 驱动。 */
function fakeTimers() {
  let nextId = 1
  /** @type {Map<number, {fn: Function, ms: number}>} */
  const tasks = new Map()
  return {
    setInterval(fn, ms) {
      const id = nextId
      nextId += 1
      tasks.set(id, { fn, ms })
      return id
    },
    clearInterval(id) { tasks.delete(id) },
    /** Fire every timer registered with this period once. */
    tick(ms) {
      for (const task of [...tasks.values()]) {
        if (task.ms === ms) task.fn()
      }
    },
    size() { return tasks.size },
  }
}

/** A fake api that records calls and can start failing on demand. */
function fakeApi() {
  const calls = []
  let failing = false
  return {
    calls,
    failNext(value) { failing = value },
    get count() { return calls.length },
    call: async (path) => {
      calls.push(path)
      if (failing && path.startsWith('/audit')) throw new Error('刷新失败：mock')
      if (path === '/workspaces') return { workspaces: [{ id: 'w1', name: 'A', sessions: [{ id: 's1', name: '甲', label: '甲', online: true, archive: true, reportTo: 's2' }] }] }
      if (path === '/comm/state') return { greenCount: 1, greyCount: 0 }
      if (path === '/report-buffer') return { pending: 0, sent: 1, failed: 0, unconfirmed: 0, dropped: 0 }
      if (path.startsWith('/report-suppressed')) return { count: 0, items: [] }
      if (path.startsWith('/audit')) return { items: [{ ts: '2026-10-24T06:00:00.000Z', action: 'send', status: 'accepted', target: 's1' }] }
      return { ok: true }
    },
  }
}

/**
 * Find the glyph checkbox inside the auto-refresh toggle container.
 *
 * The toggle is a CheckMark (role=checkbox with a boolean onChange), NOT a
 * native input — the design forbids native checkboxes so the control cannot
 * turn into a white box on dark/brand themes.
 */
function toggleInner(tree) {
  const wrap = findAll(tree, (n) => n.props?.['data-role'] === 'auto-refresh')[0]
  return wrap ? findAll(wrap, (n) => n.props?.role === 'checkbox')[0] : undefined
}

/** Mount SupervisorPanel with injected timers. */
async function mount(api, opts = {}) {
  const runtime = createStatefulRuntime()
  const C = loadComponents({ react: runtime.react })
  const tree = await runtime.act(runtime.createElement(C.SupervisorPanel, {
    t,
    api,
    disableMs: 0,
    timers: opts.timers,
    refreshMs: opts.refreshMs ?? 30000,
    autoRefreshDefault: opts.autoRefreshDefault,
  }))
  return { runtime, C, tree }
}

/* ---------------- 定时刷新 ---------------- */

test('刷新-1 默认开启，注册一个 30 秒定时器', async () => {
  const timers = fakeTimers()
  const api = fakeApi()
  await mount(api, { timers })
  assert.equal(timers.size(), 1, '应注册且仅注册一个定时器，实际 ' + timers.size())
})

test('刷新-2 推进 30 秒后重新拉取三个区块', async () => {
  const timers = fakeTimers()
  const api = fakeApi()
  const mounted = await mount(api, { timers })

  const before = api.calls.filter((p) => p.startsWith('/audit')).length
  assert.equal(before, 1, '初次加载应请求审计一次')

  // tick 只把 reloadKey +1；需要再渲染一次让 effect 重跑。
  // 用 runtime.act 包住，等价于 React 在 setState 后的重新渲染。
  await mounted.runtime.act(async () => { await timers.tick(30000) })
  const after = api.calls.filter((p) => p.startsWith('/audit')).length
  assert.equal(after, before + 1, '推进 30 秒应再请求一次审计，实际 ' + after)
})

/* ---------------- 开关 ---------------- */

test('刷新-3 关掉开关后定时器被清理', async () => {
  const timers = fakeTimers()
  const api = fakeApi()
  const { runtime, tree } = await mount(api, { timers })

  const toggle = toggleInner(tree)
  assert.ok(toggle, '应有自动刷新开关')

  await runtime.act(async () => { await toggle.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  assert.equal(timers.size(), 0, '关掉后不应有残留定时器，实际 ' + timers.size())
})

test('刷新-4 重新打开后定时器恢复', async () => {
  const timers = fakeTimers()
  const api = fakeApi()
  const { runtime, tree } = await mount(api, { timers })

  let toggle = toggleInner(tree)
  await runtime.act(async () => { await toggle.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  assert.equal(timers.size(), 0)

  toggle = toggleInner(runtime.tree())
  await runtime.act(async () => { await toggle.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  assert.equal(timers.size(), 1, '重新打开应恢复一个定时器')
})

/* ---------------- 卸载清理 ---------------- */

test('刷新-5 卸载后不残留定时器', async () => {
  const timers = fakeTimers()
  const api = fakeApi()
  const { runtime } = await mount(api, { timers })
  assert.equal(timers.size(), 1)

  runtime.unmount()
  assert.equal(timers.size(), 0, '卸载必须清理定时器，实际残留 ' + timers.size() + ' 个')
})

/* ---------------- 刷新失败保留旧数据 ---------------- */

test('刷新-6 刷新失败保留旧数据并标记失败原因', async () => {
  const timers = fakeTimers()
  const api = fakeApi()
  const { runtime, tree } = await mount(api, { timers })

  // 初次加载成功：审计应有 1 行
  assert.equal(findAll(tree, (n) => n.props?.['data-role'] === 'audit-row').length, 1)

  // 让刷新失败，然后推进定时器触发刷新
  api.failNext(true)
  await runtime.act(async () => { await timers.tick(30000) })

  const after = runtime.tree()
  // 旧数据仍在
  assert.equal(findAll(after, (n) => n.props?.['data-role'] === 'audit-row').length, 1, '刷新失败不应清空已有数据')
  // 有失败标记
  const mark = findAll(after, (n) => n.props?.['data-role'] === 'refresh-error')
  assert.ok(mark.length >= 1, '应有刷新失败标记，实际 ' + mark.length)
  assert.ok(textOf(mark[0]).includes('刷新失败'), '标记应含失败原因: ' + textOf(mark[0]))
})
