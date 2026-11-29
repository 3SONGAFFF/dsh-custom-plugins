import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { clientSource, findAll, textOf } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

const sender = 'session-sender'
const target = 'session-target'
const archived = 'session-archived'
const standalone = 'session-standalone'
const edge = { id: 'edge-1', from: sender, to: target, fromWorkspace: 'ws-a', toWorkspace: 'ws-b' }
const order = { id: 'order-1', from: sender, to: target, text: '复核\n这份工单 <script>仅文字</script>', status: 'draft', createdAt: 1, updatedAt: 1 }

function snapshot(overrides = {}) {
  return {
    ok: true, enabled: true,
    state: { global: null, workspaceLeads: [], edges: [], orders: [order], ...overrides },
    roster: {
      groups: [{ id: 'ws-a', title: '原生工作区甲' }, { id: 'ws-b', title: '原生工作区乙' }],
      rows: [
        { id: sender, workspaceId: 'ws-a', title: '甲会话', archived: false, running: false },
        { id: target, workspaceId: 'ws-b', title: '乙会话', archived: false, running: true },
        { id: archived, workspaceId: 'ws-a', title: '归档会话', archived: true, running: false },
        { id: standalone, workspaceId: null, title: '独立会话', archived: false, running: false },
      ],
    },
    legacyEdges: [{ from: target, to: sender }],
  }
}

async function openSettings(context) {
  const runtime = createStatefulRuntime()
  context.after(() => runtime.unmount())
  const requests = []
  const streams = []
  let readBoard = () => snapshot()
  let writeBoard = () => ({ ok: true })
  const loader = { bundle: null }
  class FakeEventSource {
    handlers = new Map()
    closed = false
    constructor(url) {
      assert.equal(url, '/api/gui-dispatch/events')
      streams.push(this)
    }
    addEventListener(name, fn) { this.handlers.set(name, fn) }
    emit(name) { this.handlers.get(name)?.() }
    close() { this.closed = true }
  }
  runInNewContext(clientSource(), {
    window: { __ModuleLoader__: { load(entry) { loader.bundle = entry.factory(() => runtime.react) } } },
    EventSource: FakeEventSource,
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: async (url, init) => {
      assert.ok(url.startsWith('/api/gui-dispatch/'), 'use the existing same-origin fetch path')
      const path = url.slice('/api/gui-dispatch'.length)
      const method = init.method ?? 'GET'
      const body = init.body === undefined ? undefined : JSON.parse(init.body)
      requests.push({ path, method, body })
      let data
      if (path === '/board' && method === 'GET') data = await readBoard()
      else if (path.startsWith('/board/')) {
        assert.equal(method, 'POST')
        assert.ok(['/board/assign', '/board/grant', '/board/revoke'].includes(path), 'only configuration POSTs are allowed')
        data = await writeBoard()
      } else {
        assert.equal(method, 'GET')
        data = path === '/workspaces' ? { workspaces: [] } : { ok: true }
      }
      return { ok: data?.ok !== false, status: data?.ok === false ? 503 : 200, json: async () => data }
    },
  })
  let view
  assert.ok(loader.bundle, 'client bundle registered')
  loader.bundle.apply({ slots: {
    inject(name, fn) { assert.equal(name, 'settings.section'); fn() },
    register(options, render) { assert.equal(options.id, 'gui-dispatch-console'); view = render() },
  } })
  await runtime.act(view)
  const board = () => findAll(runtime.tree(), (n) => n.props['data-role'] === 'approved-dispatch')[0]
  assert.equal(board(), undefined, 'existing collapsed settings behavior is preserved')
  assert.equal(requests.some((req) => req.path === '/board'), false)
  const open = () => runtime.act(() => findAll(runtime.tree(), (n) =>
    n.props['data-role'] === 'console-section-header' && n.props['data-category'] === 'sessions')[0].props.onClick({ preventDefault() {}, stopPropagation() {} }))
  const button = (label) => findAll(board(), (n) => n.type === 'button' && textOf(n) === label)[0]
  const select = (label) => {
    const wrapper = findAll(board(), (n) => n.type === 'label' && textOf(n).startsWith(label))[0]
    return findAll(wrapper, (n) => n.type === 'select')[0]
  }
  return {
    runtime, requests, streams, open, board, button, select,
    read(fn) { readBoard = fn }, write(fn) { writeBoard = fn },
    change: (label, value) => runtime.act(() => select(label).props.onChange({ target: { value } })),
    click: (label) => runtime.act(() => button(label).props.onClick()),
    refreshEvent: () => runtime.act(() => streams[0].emit('sessions-changed')),
  }
}

const optionsOf = (select) => findAll(select, (n) => n.type === 'option').map((n) => n.props.value)
const boardRequests = (app) => app.requests.filter((request) => request.path.startsWith('/board'))

test('设置原入口显示原生目录、只读旧授权及工单，并保留旧设置', async (context) => {
  const app = await openSettings(context)
  await app.open()
  const panel = app.board()
  const text = textOf(panel)
  assert.match(text, /发起会话的 DSH 原生审批卡放行/)
  assert.match(text, /旧直发、旧自动汇报和会触发唤醒的探活暂停；旧配置和落盘保留/)
  assert.match(text, /旧授权预览（只读，不会自动应用）/)
  assert.match(text, /乙会话 \(session-target\) → 原生工作区甲 · 甲会话 \(session-sender\)/)
  assert.match(text, /甲会话 \(session-sender\) → 原生工作区乙 · 乙会话 \(session-target\)/)
  assert.match(text, /待原生审批/)
  assert.match(text, /工单 ID：order-1/)
  assert.ok(text.includes(order.text), 'body is rendered as unmodified text')
  assert.equal(findAll(panel, (n) => n.type === 'script').length, 0)
  assert.doesNotMatch(text, /结果：/)
  assert.match(textOf(app.runtime.tree()), /通讯口规则已同步/)
  assert.deepEqual(findAll(panel, (n) => n.type === 'button').map(textOf), [
    '刷新显式派单', '指定主管', '新增定向授权',
  ])
  assert.deepEqual(boardRequests(app), [{ path: '/board', method: 'GET', body: undefined }])
})

test('显式单向写入只有 assign / grant / revoke；每次成功后重拉快照', async (context) => {
  const app = await openSettings(context)
  const state = { global: sender, workspaceLeads: [], edges: [] }
  app.read(() => snapshot(state))
  await app.open()
  assert.deepEqual(optionsOf(app.select('会话')), ['', sender, target, standalone])
  await app.change('会话', standalone)
  await app.click('指定主管')
  await app.change('主管配置', 'workspace')
  assert.deepEqual(optionsOf(app.select('会话')), ['', sender, target])
  assert.equal(app.button('指定主管').props.disabled, true)
  await app.change('会话', target)
  app.write(() => { state.workspaceLeads = [{ workspaceId: 'ws-b', sessionId: target }]; return { ok: true } })
  await app.click('指定主管')
  assert.match(textOf(app.board()), /工作区主管 · 原生工作区乙：原生工作区乙 · 乙会话/)

  await app.change('发起会话', sender)
  assert.deepEqual(optionsOf(app.select('接收会话')), ['', target, standalone])
  await app.change('接收会话', target)
  app.write(() => { state.edges = [edge]; return { ok: true } })
  // Guard against two clicks before React can render its disabled button.
  const grant = app.button('新增定向授权')
  await app.runtime.act(() => Promise.all([grant.props.onClick(), grant.props.onClick()]))
  assert.equal(app.button('新增定向授权').props.disabled, true)
  app.write(() => { state.edges = []; return { ok: true } })
  await app.click('撤销授权')
  assert.equal(app.button('撤销授权'), undefined)
  const calls = boardRequests(app)
  assert.deepEqual(calls.filter((item) => item.method === 'POST'), [
    { path: '/board/assign', method: 'POST', body: { scope: 'global', sessionId: standalone } },
    { path: '/board/assign', method: 'POST', body: { scope: 'workspace', sessionId: target } },
    { path: '/board/grant', method: 'POST', body: { from: sender, to: target } },
    { path: '/board/revoke', method: 'POST', body: { edgeId: edge.id } },
  ])
  assert.deepEqual(calls.map((item) => item.method), ['GET', 'POST', 'GET', 'POST', 'GET', 'POST', 'GET', 'POST', 'GET'])
})

test('现有 SSE 重新获取最新工单及结果，较慢的旧响应不得覆盖', async (context) => {
  const app = await openSettings(context)
  await app.open()
  let release
  const oldRead = new Promise((resolve) => { release = resolve })
  app.read(() => oldRead)
  await app.refreshEvent()
  assert.equal(app.button('指定主管').props.disabled, true)
  app.read(() => snapshot({ orders: [{ ...order, status: 'done', result: '已复核', updatedAt: 2 }] }))
  await app.refreshEvent()
  await app.runtime.act(() => { release(snapshot()) })
  assert.match(textOf(app.board()), /已完成[\s\S]*结果： 已复核/)
  assert.doesNotMatch(textOf(app.board()), /待原生审批/)
  assert.equal(boardRequests(app).length, 3)
  assert.equal(app.streams.length, 1, 'reuse the existing console SSE stream')
  app.runtime.unmount()
  assert.equal(app.streams[0].closed, true)
})

test('明确未启用、加载失败和目录未就绪分别显示；不降级为可写', async (context) => {
  const app = await openSettings(context)
  app.read(() => ({ ok: false, error: '目录连接失败' }))
  await app.open()
  assert.match(textOf(app.board()), /读取显式派单失败，已暂停变更.*目录连接失败/)
  assert.doesNotMatch(textOf(app.board()), /宿主未启用显式派单/)
  assert.equal(app.button('指定主管'), undefined)

  app.read(() => ({ ok: true, enabled: false }))
  await app.click('刷新显式派单')
  assert.match(textOf(app.board()), /宿主未启用显式派单/)
  assert.doesNotMatch(textOf(app.board()), /读取显式派单失败|指定主管/)

  app.read(() => snapshot({ edges: [edge] }))
  await app.refreshEvent()
  await app.change('会话', sender)
  await app.change('发起会话', target)
  await app.change('接收会话', sender)
  assert.equal(app.button('新增定向授权').props.disabled, false)
  app.read(() => ({ ...snapshot(), roster: null }))
  await app.refreshEvent()
  assert.match(textOf(app.board()), /读取显式派单失败，已暂停变更.*宿主返回的数据不完整/)
  assert.equal(app.button('指定主管').props.disabled, true)
  assert.equal(app.button('新增定向授权').props.disabled, true)
  assert.equal(app.button('撤销授权').props.disabled, true)
  assert.match(textOf(app.board()), /待原生审批/, 'last good snapshot remains read-only')
  await app.click('指定主管')
  await app.click('新增定向授权')
  await app.click('撤销授权')
  assert.ok(boardRequests(app).every((item) => item.method === 'GET'))
})

test('宿主明确报告目录不可用时仍显示最新工单和边，只允许撤销', async (context) => {
  const app = await openSettings(context)
  app.read(() => snapshot({ edges: [edge] }))
  await app.open()
  await app.change('会话', sender)
  await app.change('发起会话', target)
  await app.change('接收会话', sender)
  const oldAssign = app.button('指定主管').props.onClick
  const oldGrant = app.button('新增定向授权').props.onClick
  const next = snapshot({ edges: [edge], orders: [{ ...order, status: 'done', result: '目录不可用时仍可见' }] })
  app.read(() => ({ ...next, roster: { available: false, groups: [], rows: [] } }))
  await app.refreshEvent()
  const text = textOf(app.board())
  assert.match(text, /宿主会话目录暂不可用。仍可撤销已有授权/)
  assert.match(text, /session-sender → session-target/)
  assert.match(text, /工单 ID：order-1[\s\S]*目录不可用时仍可见/)
  assert.doesNotMatch(text, /读取显式派单失败|宿主未启用显式派单/)
  assert.equal(app.button('指定主管').props.disabled, true)
  assert.equal(app.button('新增定向授权').props.disabled, true)
  assert.equal(app.button('撤销授权').props.disabled, false)
  await app.runtime.act(() => Promise.all([oldAssign(), oldGrant()]))
  app.write(() => { next.state.edges = []; return { ok: true } })
  await app.click('撤销授权')
  assert.equal(app.button('撤销授权'), undefined)
  assert.deepEqual(boardRequests(app).slice(1), [
    { path: '/board', method: 'GET', body: undefined },
    { path: '/board/revoke', method: 'POST', body: { edgeId: edge.id } },
    { path: '/board', method: 'GET', body: undefined },
  ])
})

test('未收到明确成功的配置响应时显示错误，不伪造授权也不重发', async (context) => {
  const app = await openSettings(context)
  await app.open()
  await app.change('发起会话', sender)
  await app.change('接收会话', target)
  app.write(() => ({ ok: false, error: '该授权已无效' }))
  await app.click('新增定向授权')
  assert.match(textOf(app.board()), /显式派单设置未能保存.*该授权已无效/)
  assert.equal(app.button('撤销授权'), undefined)
  app.write(() => ({}))
  await app.click('新增定向授权')
  assert.match(textOf(app.board()), /显式派单设置未能保存.*宿主返回的数据不完整/)
  assert.deepEqual(boardRequests(app).map((item) => item.method), ['GET', 'POST', 'POST'])
})
