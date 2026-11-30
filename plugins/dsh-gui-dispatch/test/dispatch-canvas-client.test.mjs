import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const hostSession = 'session-current-01'
const peerSession = 'session-peer-01'

/** @param {import('node:test').TestContext} t */
async function harness(t) {
  const { JSDOM, VirtualConsole } = await import('jsdom')
  const React = (await import('react')).default
  const reactDom = (await import('react-dom')).default
  const jsxRuntime = await import('react/jsx-runtime')
  const { createRoot } = await import('react-dom/client')
  // jsdom's CSS parser does not implement the Chromium @scope rule used by the bundle.
  const virtualConsole = new VirtualConsole()
  const dom = new JSDOM('<!doctype html><html lang="zh"><body><main></main></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole })
  const { window } = dom
  // jsdom does not implement dialog top-layer placement, but the confirm state
  // and the click/refresh sequence still run through the real component.
  Object.assign(window.HTMLDialogElement.prototype, {
    /** @this {HTMLDialogElement} */
    showModal() { this.setAttribute('open', '') },
    /** @this {HTMLDialogElement} */
    close() { this.removeAttribute('open') },
  })
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true }
  const saved = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const mount = window.document.querySelector('main')
  assert.ok(mount)
  const root = createRoot(mount)
  t.after(async () => {
    await React.act(async () => root.unmount())
    window.close()
    for (const [key, previous] of Object.entries(saved)) {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  const definitions = []
  const requests = []
  const streams = []
  const registrations = new Map()
  const imports = new Set()
  const file = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).exports['./client'].default
  let currentBoard = {
    ok: true, enabled: true, canvas: { revision: 17, positions: {} },
    roster: { available: true, rows: [{ id: hostSession, title: '自己的会话', workspaceId: 'ws-a', archived: false }], groups: [{ id: 'ws-a', title: '运维' }] },
    state: { global: null, workspaceLeads: [], edges: [], orders: [{ id: 'order-1', from: hostSession, to: peerSession, text: '历史正文', status: 'done' }] },
  }
  let relations = [{ peerId: peerSession, title: '同伴', workspaceTitle: '支持', outgoing: { requiresApproval: true, stale: false }, incoming: { requiresApproval: false, stale: true } }]
  Object.assign(window, {
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    EventSource: class {
      url
      handlers = new Map()
      closed = false
      constructor(url) { this.url = url; streams.push(this) }
      addEventListener(name, fn) { this.handlers.set(name, fn) }
      close() { this.closed = true }
      emit(name) { this.handlers.get(name)?.() }
    },
    fetch: async (path, { method = 'GET', body = undefined } = {}) => {
      const parsed = body === undefined ? undefined : JSON.parse(body)
      requests.push({ path, method, body: parsed })
      if (path === '/api/gui-dispatch/board/command') {
        assert.equal(parsed.revision, currentBoard.canvas.revision)
        const positions = { ...currentBoard.canvas.positions }
        if (parsed.type === 'place') positions[parsed.sessionId] = { x: parsed.x, y: parsed.y }
        if (parsed.type === 'delete') for (const id of parsed.sessionIds) delete positions[id]
        currentBoard = { ...currentBoard, canvas: { revision: parsed.revision + 1, positions } }
      }
      const data = path.startsWith('/api/gui-dispatch/board/relations?')
        ? { ok: true, enabled: true, available: true, rows: relations }
        : currentBoard
      return { ok: true, status: 200, json: async () => data }
    },
    __ModuleLoader__: {
      load({ id, factory }) {
        assert.equal(id, 'dsh-gui-dispatch')
        const client = factory((name) => {
          imports.add(name)
          if (name === 'react') return React
          if (name === 'react-dom') return reactDom
          if (name === 'react/jsx-runtime') return jsxRuntime
          throw new Error(`Unexpected dependency ${name}`)
        })
        assert.ok(client.inject.includes('sidebarRightTabs'))
        client.apply({
          sidebarRightTabs: { register(definition) { definitions.push(definition); return () => {} } },
          effect: (fn) => fn(),
          slots: {
            inject(_name, fn) { return fn() },
            register(options, render) { registrations.set(options.name, { ...options, render }); return () => {} },
          },
        })
      },
    },
  })
  window.eval(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'))
  async function render(slot, props = {}) {
    await React.act(async () => root.render(React.createElement(registrations.get(slot).render, props)))
  }
  async function click(lookup) {
    const control = [...mount.querySelectorAll('button')].find(lookup)
    assert.ok(control, 'expected button is present')
    await React.act(async () => control.click())
  }
  return { mount, imports, definitions, registrations, requests, streams, render, click, React,
    updateRows: (rows) => { relations = rows }, updateBoard: (edit) => { currentBoard = edit(currentBoard) } }
}

test('the actual packaged DSH factory registers the canvas and saves a roster placement as a versioned Host command', async (t) => {
  const app = await harness(t)
  assert.deepEqual([...app.imports].sort(), ['react', 'react-dom', 'react/jsx-runtime'])
  assert.equal(app.registrations.get('settings.section').id, 'gui-dispatch-console')
  await app.render('settings.section')
  assert.match(app.mount.textContent, /会话关系画布/)
  assert.equal(app.mount.querySelectorAll('.react-flow').length, 1)
  assert.equal(app.mount.querySelector('[data-role="approved-dispatch"]'), null)
  assert.equal([...app.mount.querySelectorAll('button')].some((b) => b.textContent === '工单'), false)
  assert.doesNotMatch(app.mount.textContent, /历史正文|order-1/)
  await app.click((b) => b.getAttribute('aria-label')?.startsWith('添加 自己的会话'))
  const posted = app.requests.filter(({ method }) => method === 'POST')
  assert.equal(posted.length, 1)
  assert.equal(posted[0].path, '/api/gui-dispatch/board/command')
  assert.equal(posted[0].body.type, 'place')
  assert.equal(posted[0].body.sessionId, hostSession)
  assert.equal(posted[0].body.revision, 17)
  assert.ok(Number.isFinite(posted[0].body.x) && Number.isFinite(posted[0].body.y))
})

test('a refreshed incident grant invalidates the displayed deletion confirmation', async (t) => {
  const app = await harness(t)
  const edge = (id, from, to) => ({ id, from, to, fromWorkspace: 'ws-a', toWorkspace: 'ws-a', requiresApproval: true })
  app.updateBoard((s) => ({ ...s,
    roster: { ...s.roster, rows: [...s.roster.rows, { id: peerSession, title: '同伴会话', workspaceId: 'ws-a', archived: false }] },
    state: { ...s.state, edges: [edge('edge-out', hostSession, peerSession)] },
  }))
  await app.render('settings.section')
  await app.click((b) => b.getAttribute('aria-label') === '编辑 自己的会话')
  await app.click((b) => b.textContent === '从画布移除会话')
  assert.match(app.mount.textContent, /1 条连线/)
  app.updateBoard((s) => ({ ...s, canvas: { ...s.canvas, revision: 18 }, state: { ...s.state, edges: [...s.state.edges, edge('edge-in', peerSession, hostSession)] } }))
  await app.React.act(async () => app.streams[0].emit('sessions-changed'))
  await app.click((b) => b.textContent === '确认移除')
  assert.equal(app.requests.some(({ method }) => method === 'POST'), false)
  assert.match(app.mount.textContent, /2 条连线/)
  await app.click((b) => b.textContent === '确认移除')
  const posted = app.requests.filter(({ method }) => method === 'POST')
  assert.equal(posted.length, 1)
  assert.equal(posted[0].body.revision, 18)
  assert.deepEqual(posted[0].body.sessionIds, [hostSession])
})

test('the right sidebar requests its own read-only projection and releases its refresh stream when hidden', async (t) => {
  const app = await harness(t)
  const slot = 'sidebar.right.pane.tab'
  assert.equal(app.definitions[0].id, app.registrations.get(slot).key)
  const useTabInfo = () => ({ tab: { visible: true } })
  await app.render(slot, { sessionId: hostSession, useTabInfo })
  assert.match(app.mount.textContent, /同伴/)
  assert.match(app.mount.textContent, /逐单审批/)
  assert.match(app.mount.textContent, /已失效/)
  assert.doesNotMatch(app.mount.textContent, /历史正文/)
  assert.ok(app.requests.every((request) => request.method === 'GET' && request.path === `/api/gui-dispatch/board/relations?sessionId=${hostSession}`))
  app.updateRows([])
  await app.React.act(async () => app.streams[0].emit('sessions-changed'))
  assert.match(app.mount.textContent, /没有已授权的直接关系/)
  await app.render(slot, { sessionId: hostSession, useTabInfo: () => ({ tab: { visible: false } }) })
  assert.equal(app.mount.childElementCount, 0)
  assert.equal(app.streams[0].closed, true)
})
