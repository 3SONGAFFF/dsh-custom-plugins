import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, textOf, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 面板二期 · 第三件：测试连通可选目标
 *
 * 旧行为：只能选一个会话，对端固定取 peers[0]。
 * 新行为：先选源会话，再从【该会话的 peers】里选目标；
 *         请求体 {from: 源, to: 目标} 必须是所选的两个会话。
 * 结果：成功 / 失败原因 / 耗时。
 */

const t = realTranslator('zh')

const WORKSPACES = {
  workspaces: [{
    id: 'w1',
    name: 'A组',
    sessions: [
      { id: 'session-aaaa1111', name: '甲', label: '甲', online: true, peers: ['session-bbbb2222', 'session-cccc3333'], archive: true, reportTo: 'session-bbbb2222' },
      { id: 'session-bbbb2222', name: '乙', label: '乙', online: true, peers: [], archive: false },
      { id: 'session-cccc3333', name: '丙', label: '丙', online: true, peers: [], archive: false },
    ],
  }],
}

/** Fake api that records full call arguments. */
function fakeApi(opts = {}) {
  const calls = []
  return {
    calls,
    call: async (path, init) => {
      const body = init && init.body ? JSON.parse(init.body) : null
      calls.push({ path, body })
      if (path === '/workspaces') return WORKSPACES
      if (path === '/comm/state') return { greenCount: 2, greyCount: 0 }
      if (path === '/report-buffer') return { pending: 0, sent: 1, failed: 0, unconfirmed: 0, dropped: 0 }
      if (path.startsWith('/report-suppressed')) return { count: 0, items: [] }
      if (path.startsWith('/audit')) return { items: [] }
      if (path === '/comm/probe') {
        if (opts.failProbe) return { ok: false, reachable: false, reason: '目标没有活跃 agent' }
        return { ok: true, reachable: true, checkedAt: new Date().toISOString() }
      }
      return { ok: true }
    },
  }
}

async function mount(api) {
  const runtime = createStatefulRuntime()
  const C = loadComponents({ react: runtime.react })
  const tree = await runtime.act(runtime.createElement(C.SupervisorPanel, {
    t,
    api,
    disableMs: 0,
    timers: { setInterval: () => 0, clearInterval: () => {} },
  }))
  return { runtime, C, tree }
}

/** Read the option values offered by one select. */
function optionsOf(node) {
  return findAll(node, (n) => n.type === 'option').map((n) => String(n.props.value ?? ''))
}

test('连通-1 源会话与目标会话各有一个下拉', async () => {
  const api = fakeApi()
  const { tree } = await mount(api)

  assert.equal(findAll(tree, (n) => n.props?.['data-role'] === 'edge-source').length, 1, '应有源会话下拉')
  assert.equal(findAll(tree, (n) => n.props?.['data-role'] === 'edge-target').length, 1, '应有目标会话下拉')
})

test('连通-2 目标候选只来自所选源会话的 peers', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const source = findAll(tree, (n) => n.props?.['data-role'] === 'edge-source')[0]
  await runtime.act(async () => { await source.props.onChange({ target: { value: 'session-aaaa1111' } }) })

  const after = runtime.tree()
  const target = findAll(after, (n) => n.props?.['data-role'] === 'edge-target')[0]
  const values = optionsOf(target).filter((v) => v !== '')

  assert.deepEqual(values.sort(), ['session-bbbb2222', 'session-cccc3333'].sort(), '目标候选应为甲的 peers，实际 ' + values.join(','))
})

test('连通-3 请求体里的 from/to 是所选的两个会话', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const source = findAll(tree, (n) => n.props?.['data-role'] === 'edge-source')[0]
  await runtime.act(async () => { await source.props.onChange({ target: { value: 'session-aaaa1111' } }) })

  const target = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'edge-target')[0]
  await runtime.act(async () => { await target.props.onChange({ target: { value: 'session-cccc3333' } }) })

  const btn = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'action-btn' && n.props['data-action'] === t('cockpitTestEdge'))[0]
  assert.ok(btn, '应有测试连通按钮')
  await runtime.act(async () => { await btn.props.onClick({ preventDefault() {} }) })

  const probe = api.calls.filter((c) => c.path === '/comm/probe')
  assert.equal(probe.length, 1, '应发一次探测，实际 ' + probe.length)
  assert.equal(probe[0].body.from, 'session-aaaa1111', '源会话应对')
  assert.equal(probe[0].body.to, 'session-cccc3333', '目标会话应对')
})

test('连通-4 成功时显示成功与耗时', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const source = findAll(tree, (n) => n.props?.['data-role'] === 'edge-source')[0]
  await runtime.act(async () => { await source.props.onChange({ target: { value: 'session-aaaa1111' } }) })
  const target = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'edge-target')[0]
  await runtime.act(async () => { await target.props.onChange({ target: { value: 'session-bbbb2222' } }) })

  const btn = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'action-btn' && n.props['data-action'] === t('cockpitTestEdge'))[0]
  await runtime.act(async () => { await btn.props.onClick({ preventDefault() {} }) })

  const result = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'action-result' && n.props['data-action'] === t('cockpitTestEdge'))[0]
  assert.ok(result, '应有结果')
  const text = textOf(result)
  assert.ok(text.includes(t('cockpitTestOk')), '应显示成功: ' + text)
  assert.ok(/\d+\s*ms/.test(text), '应显示耗时: ' + text)
})

test('连通-5 失败时显示失败原因', async () => {
  const api = fakeApi({ failProbe: true })
  const { runtime, tree } = await mount(api)

  const source = findAll(tree, (n) => n.props?.['data-role'] === 'edge-source')[0]
  await runtime.act(async () => { await source.props.onChange({ target: { value: 'session-aaaa1111' } }) })
  const target = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'edge-target')[0]
  await runtime.act(async () => { await target.props.onChange({ target: { value: 'session-bbbb2222' } }) })

  const btn = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'action-btn' && n.props['data-action'] === t('cockpitTestEdge'))[0]
  await runtime.act(async () => { await btn.props.onClick({ preventDefault() {} }) })

  const result = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'action-result' && n.props['data-action'] === t('cockpitTestEdge'))[0]
  assert.ok(result, '应有结果')
  assert.ok(textOf(result).includes('没有活跃 agent'), '应显示真实失败原因: ' + textOf(result))
})

test('连通-6 未选目标时点按钮给出明确提示而不是发请求', async () => {
  const api = fakeApi()
  const { runtime, tree } = await mount(api)

  const btn = findAll(tree, (n) => n.props?.['data-role'] === 'action-btn' && n.props['data-action'] === t('cockpitTestEdge'))[0]
  await runtime.act(async () => { await btn.props.onClick({ preventDefault() {} }) })

  assert.equal(api.calls.filter((c) => c.path === '/comm/probe').length, 0, '未选目标不应发请求')
  const result = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'action-result' && n.props['data-action'] === t('cockpitTestEdge'))[0]
  assert.ok(result, '应有提示')
})
