import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { apply, Config } from '../lib/index.js'
import { openDispatchBoard } from '../lib/approved-dispatch-host.js'

const A = 'session-aaaa1111'
const B = 'session-bbbb2222'

test('the production schema defaults to A without modifying an existing opt-out', () => {
  assert.equal(Config({}).explicitApproval, true)
  assert.equal(Config({ explicitApproval: false }).explicitApproval, false)
})

/** @param {import('node:test').TestContext} testContext */
function start(testContext) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-approval-test-'))
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const folder = join(home, 'gui-dispatch')
  mkdirSync(folder)
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ version: 2, workspaces: [{ id: 'legacy', name: 'Legacy', sessions: [
    { id: A, peers: ['*'], isSupervisor: true, lines: { enabled: true, count: 1 } },
    { id: B, acceptExternal: true, acceptFrom: [A], archive: true, reportTo: A },
  ] }] }))
  const tools = new Map()
  const events = []
  const disposers = []
  const submissions = []
  const decisions = []
  const peer = {}
  let handler
  let directoryOk = true
  let decision = 'allowed-once'
  const callers = new Map([[A, { id: A }], [B, { id: B }]])
  const services = {
    webServer: { register: (route) => { handler = route.handler; return () => {} } },
    workspaceRegistry: { list: () => [{ id: 'workspace', title: 'Project', sessionIds: [A, B] }], archivedSessionIds: [] },
    sessionController: {
      list: async () => {
        if (!directoryOk) throw new Error('directory temporarily unavailable')
        return { items: [{ sessionId: A }, { sessionId: B }] }
      },
      prompt: async (request) => { submissions.push(request); return { accepted: true } },
    },
    approval: { request: async (request) => { decisions.push(request); return decision } },
    connection: { browserPeer: peer, admit: (request) => request.headers.cookie === 'authenticated' ? { peer } : { rejection: 401 } },
  }
  apply({
    tools: { register: (definition) => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    get: (name) => services[name], on: (name, listener) => { if (name === 'session/event') events.push(listener); return () => {} },
    effect: (setup) => { const cleanup = setup(); if (typeof cleanup === 'function') disposers.push(cleanup) },
  }, { explicitApproval: true })
  testContext.after(async () => {
    for (const dispose of disposers.reverse()) await dispose()
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
    rmSync(home, { recursive: true, force: true })
  })
  return {
    tools, submissions, decisions, folder,
    breakDirectory() { directoryOk = false },
    setDecision(value) { decision = value },
    tool(name, params, from = A) { return tools.get(name).execute(params, { agent: callers.get(from), signal: new AbortController().signal }) },
    emit(sessionId, event) { for (const listener of events) listener({ id: sessionId }, event) },
    async request(method, path, body = undefined, authenticated = true) {
      let status
      /** @type {any} */
      let value
      await handler({ method, url: '/api/gui-dispatch' + path, headers: { host: '127.0.0.1', ...(authenticated ? { cookie: 'authenticated' } : {}) },
        socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)) },
      }, { writeHead(code) { status = code }, end(payload) { value = JSON.parse(payload) } })
      return { status, value }
    },
  }
}

test('strict Host separates settings, draft, native decision, delivery and result', async (t) => {
  const s = start(t)
  const send = { sessionId: B, text: 'Run the approved check.\nKeep  spacing.' }
  const edge = { from: A, to: B }
  assert.equal((await s.request('GET', '/board', undefined, false)).status, 403)
  assert.equal((await s.request('POST', '/board/grant', edge, false)).status, 403)
  assert.equal((await s.request('POST', '/board/approve', { id: 'x' })).status, 404)
  assert.equal((await s.request('POST', '/dispatch', send)).status, 409)
  assert.equal((await s.request('POST', '/keepalive/wake', { sessionId: B })).status, 409)
  assert.equal((await s.request('POST', '/report-buffer/drain')).status, 409)
  assert.equal(s.tools.has('gui_wait'), false)
  assert.deepEqual((await s.request('GET', '/board')).value.legacyEdges, [])
  await s.request('POST', '/board/assign', { scope: 'global', sessionId: A })
  await assert.rejects(s.tool('gui_send', send), { code: 'board/no-edge' })
  assert.equal((await s.request('POST', '/board/grant', edge)).status, 200)
  assert.deepEqual(JSON.parse(await s.tool('gui_workspaces_list', {}, B)), { targets: [] })
  const card = JSON.parse(await s.tool('gui_send', send))
  assert.equal(card.status, 'draft')
  assert.equal(s.submissions.length, 0)
  const requested = JSON.parse(await s.tool('gui_request_dispatch_review', { id: card.id }))
  assert.equal(requested.status, 'approved')
  await setImmediate()
  assert.match(s.decisions[0].reason, /目标：session-bbbb2222/)
  assert.equal(JSON.parse(s.decisions[0].reason.split('｜正文（JSON 字符串）：').at(-1)), send.text)
  assert.doesNotMatch(s.decisions[0].reason, /\n|Keep {2}spacing/)
  assert.equal(s.submissions.length, 1)
  const { requestId, mode } = s.submissions[0]
  assert.equal(mode, 'queue')
  s.emit(B, { type: 'turn/start', data: { turn: 1 } })
  s.emit(B, { type: 'user/message', data: { source: { kind: 'user', rpcId: requestId }, content: s.submissions[0].content } })
  s.emit(B, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'Passed.' }] } } })
  s.emit(B, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await setImmediate()
  assert.equal(s.submissions.length, 2)
  assert.equal(s.submissions[1].sessionId, A)
  assert.equal((await s.request('GET', '/board')).value.state.orders[0].result, 'Passed.')
})

test('strict Host cannot submit a draft if native approval is rejected', async (t) => {
  const s = start(t)
  await s.request('POST', '/board/grant', { from: A, to: B })
  const { id } = JSON.parse(await s.tool('gui_send', { sessionId: B, text: 'Pending.' }))
  s.setDecision('rejected')
  assert.equal(JSON.parse(await s.tool('gui_request_dispatch_review', { id })).status, 'rejected')
  assert.equal(s.submissions.length, 0)
})

test('directory failure refuses new grants but does not block revocation', async (t) => {
  const s = start(t)
  assert.equal((await s.request('POST', '/board/grant', { from: A, to: B })).status, 200)
  s.breakDirectory()
  const snapshot = await s.request('GET', '/board')
  assert.equal(snapshot.status, 200)
  assert.equal(snapshot.value.roster.available, false)
  assert.equal(snapshot.value.state.edges.length, 1)
  assert.equal((await s.request('POST', '/board/grant', { from: B, to: A })).status, 400)
  assert.equal((await s.request('POST', '/board/revoke', { edgeId: snapshot.value.state.edges[0].id })).status, 200)
  assert.deepEqual((await s.request('GET', '/board')).value.state.edges, [])
})

test('a stale in-process board cannot restore a revoked edge', async (t) => {
  const { folder } = start(t)
  const file = join(folder, 'alternate-board.json')
  const rows = new Map([[A, { workspaceId: 'a' }], [B, { workspaceId: 'b' }]])
  const writer = openDispatchBoard(file)
  const edge = writer.grant(A, B, rows)
  const stale = openDispatchBoard(file)
  writer.revoke(edge.id)
  assert.throws(() => stale.assign('global', A, rows), { code: 'board/concurrent-write' })
  assert.deepEqual(openDispatchBoard(file).snapshot().edges, [])
})
