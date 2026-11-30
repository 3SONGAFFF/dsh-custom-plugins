import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { apply, Config } from '../lib/index.js'
import { openDispatchBoard } from '../lib/approved-dispatch-host.js'
import { DISPATCH_REQUEST_PREFIX, RECEIPT_REQUEST_PREFIX } from '../lib/dispatch-turn.js'

const A = 'session-aaaa1111'
const B = 'session-bbbb2222'

test('the production schema defaults to A without modifying an existing opt-out', () => {
  assert.equal(Config({}).explicitApproval, true)
  assert.equal(Config({ explicitApproval: false }).explicitApproval, false)
})

/** @param {import('node:test').TestContext} testContext */
function start(testContext, destination = B) {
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
  const agentDisposals = []
  const disposers = []
  const submissions = []
  const decisions = []
  const peer = {}
  let handler
  let directoryOk = true
  let decision = 'allowed-once'
  let targetRunning = false
  let targetBlank = false
  let admissionError = false
  const callers = new Map([A, destination].map((id) => [id, { id }]))
  const services = {
    webServer: { register: (route) => { handler = route.handler; return () => {} } },
    workspaceRegistry: { list: () => [{ id: 'workspace', title: 'Project', sessionIds: [A, destination] }], archivedSessionIds: [] },
    sessionController: {
      list: async () => {
        if (!directoryOk) throw new Error('directory temporarily unavailable')
        const projections = { values: { sessionListMetadata: { blank: false } } }
        return { items: [{ sessionId: A, blank: false, projections }, { sessionId: destination, blank: targetBlank, projections, running: targetRunning }] }
      },
      prompt: async (request) => {
        submissions.push(request)
        if (admissionError) throw new Error('lost acknowledgement')
        return { accepted: true }
      },
    },
    approval: { request: async (request) => { decisions.push(request); return decision } },
    connection: { browserPeer: peer, admit: (request) => request.headers.cookie === 'authenticated' ? { peer }
      : request.headers.cookie === 'api' ? { peer: { principal: { kind: 'owner' } } } : { rejection: 401 } },
  }
  apply({
    tools: { register: (definition) => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    get: (name) => services[name], on: (name, listener) => {
      if (name === 'session/event') events.push(listener)
      if (name === 'agent/disposed') agentDisposals.push(listener)
      return () => {}
    },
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
    setRunning(value) { targetRunning = value },
    setBlank(value) { targetBlank = value },
    breakAdmission() { admissionError = true },
    tool(name, params, from = A) { return tools.get(name).execute(params, { agent: callers.get(from), signal: new AbortController().signal }) },
    emit(sessionId, event) { for (const listener of events) listener({ id: sessionId }, event) },
    beginUserTurn(sessionId = A, turn = 1) {
      this.emit(sessionId, { type: 'turn/start', data: { turn } })
      this.emit(sessionId, { type: 'user/message', data: { source: { kind: 'user' } } })
    },
    disposeAgent(sessionId) { for (const listener of agentDisposals) listener({ agent: callers.get(sessionId) }) },
    async command(body, revision = undefined) {
      const current = revision ?? (await this.request('GET', '/board')).value.canvas.revision
      return this.request('POST', '/board/command', { revision: current, ...body })
    },
    async manualGrant(from = A, to = B) {
      const { value } = await this.command({ type: 'directions', a: from, b: to, ab: true, ba: false })
      return this.command({ type: 'approval', edgeId: value.state.edges[0].id, required: true })
    },
    /** @param {boolean|string} authenticated */
    async request(method, path, body = undefined, authenticated = true) {
      let status
      /** @type {any} */
      let value
      await handler({ method, url: '/api/gui-dispatch' + path, headers: { host: '127.0.0.1', 'content-type': 'application/json', ...(authenticated ? { cookie: authenticated === true ? 'authenticated' : authenticated } : {}) },
        socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)) },
      }, { writeHead(code) { status = code }, end(payload) { value = JSON.parse(payload) } })
      return { status, value }
    },
  }
}

test('a preexisting edge cannot send to a blank target, and IDs are never rewritten', async (t) => {
  const s = start(t)
  assert.equal((await s.command({ type: 'directions', a: A, b: B, ab: true, ba: false })).status, 200)
  s.beginUserTurn()
  await assert.rejects(s.tool('gui_send', { sessionId: ` ${B} `, text: 'No ID rewriting' }), { code: 'board/no-edge' })
  s.setBlank(true)
  const { value } = await s.request('GET', '/board')
  assert.equal(value.state.edges[0].stale, true)
  assert.deepEqual(value.roster.rows.map(({ id }) => id), [A])
  assert.deepEqual(JSON.parse(await s.tool('gui_workspaces_list', {})).targets, [])
  await assert.rejects(s.tool('gui_send', { sessionId: B, text: 'Do not start a blank session' }), { code: 'board/no-edge' })
  assert.deepEqual(s.submissions, [])
})

test('explicit Feishu DM grant submits the original ID and returns a receipt to the originating session', async (t) => {
  const id = 'im:feishu_123abcd:dm:123456:oc_example'
  const s = start(t, id)
  s.beginUserTurn()
  assert.equal((await s.request('GET', '/board')).value.roster.rows.some((row) => row.id === id), true)
  await assert.rejects(s.tool('gui_send', { sessionId: id, text: 'No grant' }), { code: 'board/no-edge' })
  assert.equal((await s.command({ type: 'directions', a: A, b: id, ab: true, ba: false })).status, 200)
  assert.equal(JSON.parse(await s.tool('gui_workspaces_list', {})).targets[0].id, id)
  assert.equal(JSON.parse(await s.tool('gui_send', { sessionId: id, text: 'Test payload' })).status, 'submitted')
  assert.equal(s.submissions[0].sessionId, id)
  s.emit(id, { type: 'turn/start', data: { turn: 1 } })
  s.emit(id, { type: 'user/message', data: { source: { kind: 'user', rpcId: s.submissions[0].requestId }, content: s.submissions[0].content } })
  s.emit(id, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await setImmediate()
  assert.deepEqual(s.submissions.map((request) => request.sessionId), [id, A])
})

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
  assert.equal((await s.request('POST', '/board/grant', edge)).status, 404)
  assert.equal((await s.manualGrant()).status, 200)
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
  await s.manualGrant()
  const { id } = JSON.parse(await s.tool('gui_send', { sessionId: B, text: 'Pending.' }))
  s.setDecision('rejected')
  assert.equal(JSON.parse(await s.tool('gui_request_dispatch_review', { id })).status, 'rejected')
  assert.equal(s.submissions.length, 0)
})

test('directory failure refuses new grants but does not block revocation', async (t) => {
  const s = start(t)
  assert.equal((await s.manualGrant()).status, 200)
  s.breakDirectory()
  const snapshot = await s.request('GET', '/board')
  assert.equal(snapshot.status, 200)
  assert.equal(snapshot.value.roster.available, false)
  assert.equal(snapshot.value.state.edges[0].stale, true)
  assert.equal((await s.command({ type: 'directions', a: B, b: A, ab: true, ba: false })).status, 400)
  assert.equal((await s.command({ type: 'delete', sessionIds: [], edgeIds: [snapshot.value.state.edges[0].id] })).status, 200)
  assert.deepEqual((await s.request('GET', '/board')).value.state.edges, [])
})

test('owner-browser command returns a canonical snapshot, rejects peers, stale revisions and excess payload', async (t) => {
  const s = start(t)
  const place = { type: 'place', sessionId: A, x: -4, y: 18 }
  assert.equal((await s.request('POST', '/board/command', { revision: 0, ...place }, 'api')).status, 403)
  assert.equal((await s.request('GET', `/board/relations?sessionId=${A}`, undefined, 'api')).status, 403)
  assert.equal((await s.command({ ...place, workspaceId: 'forged' }, 0)).status, 400)
  assert.equal((await s.command({ ...place, sessionId: 'y'.repeat(70_000) }, 0)).status, 413)
  const placed = await s.command(place, 0)
  assert.equal(placed.status, 200)
  assert.deepEqual(placed.value.canvas, { revision: 1, positions: { [A]: { x: -4, y: 18 } } })
  assert.deepEqual(placed.value, (await s.request('GET', '/board')).value)
  assert.equal((await s.command({ ...place, x: 30 }, 0)).status, 409)
  assert.deepEqual(placed.value, (await s.request('GET', '/board')).value)
  await assert.rejects(s.tool('gui_send', { sessionId: B, text: 'No hidden grant.', approval: false }), { code: 'board/no-edge' })
})

test('read-only relations are directional, have no ledger, and hide unrelated or unknown IDs', async (t) => {
  const s = start(t)
  await s.manualGrant()
  await s.command({ type: 'directions', a: A, b: B, ab: true, ba: true })
  const { value } = await s.request('GET', `/board/relations?sessionId=${A}`)
  assert.deepEqual(value, { ok: true, enabled: true, available: true, rows: [{ peerId: B, title: B,
    workspaceTitle: 'Project', outgoing: { requiresApproval: true, stale: false }, incoming: { requiresApproval: false, stale: false } }] })
  const hidden = { ok: true, enabled: true, available: false, rows: [] }
  assert.deepEqual((await s.request('GET', '/board/relations?sessionId=session-unknown')).value, hidden)
  s.breakDirectory()
  assert.deepEqual((await s.request('GET', `/board/relations?sessionId=${A}`)).value, hidden)
})

test('direct tool persists exact admission, cannot be overridden or chained, and tightening suppresses return', async (t) => {
  const s = start(t)
  const { value } = await s.command({ type: 'directions', a: A, b: B, ab: true, ba: true })
  const { id: edgeId } = value.state.edges.find((edge) => edge.from === A)
  const body = { sessionId: B, text: 'Exact task.', requiresApproval: true, replyTo: B }
  s.beginUserTurn()
  const sent = JSON.parse(await s.tool('gui_send', body))
  assert.deepEqual(sent, { id: sent.id, status: 'submitted', submitted: true })
  assert.equal(s.decisions.length, 0)
  assert.equal(openFileOrder(s.folder, sent.id).status, 'sending')
  await assert.rejects(s.tool('gui_request_dispatch_review', { id: sent.id }), { code: 'board/state' })
  assert.equal(s.submissions.length, 1)
  const { requestId, content } = s.submissions[0]
  s.emit(B, { type: 'turn/start', data: { turn: 2 } })
  s.emit(B, { type: 'user/message', data: { source: { kind: 'user', rpcId: requestId }, content } })
  await assert.rejects(s.tool('gui_send', { sessionId: A, text: 'Bouncing forbidden.' }, B), { code: 'board/origin' })
  assert.equal((await s.command({ type: 'approval', edgeId, required: true })).status, 200)
  s.emit(B, { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: 'Board only.' }] } } })
  s.emit(B, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await setImmediate()
  assert.equal(s.submissions.length, 1)
  const orders = (await s.request('GET', '/board')).value.state.orders
  assert.deepEqual(orders.map(({ status, result }) => ({ status, result })), [{ status: 'done', result: 'Board only.' }])
  assert.equal(JSON.parse(await s.tool('gui_send', { ...body, requiresApproval: false })).status, 'draft')
  assert.equal(s.submissions.length, 1)
})

function openFileOrder(folder, id) {
  return JSON.parse(readFileSync(join(folder, 'approved-board-v1.json'), 'utf8')).orders.find((item) => item.id === id)
}

test('direct provenance rejects missed starts, mixed inputs, ended turns, and disposed agents', async (t) => {
  const s = start(t)
  await s.command({ type: 'directions', a: A, b: B, ab: true, ba: false })
  const fire = () => s.tool('gui_send', { sessionId: B, text: 'Fresh owner turn only.' })
  /** @param {string} [rpcId] */
  const input = (rpcId) => s.emit(A, { type: 'user/message', data: { source: { kind: 'user', rpcId } } })
  const deny = () => assert.rejects(fire(), { code: 'board/origin' })
  await deny() // No session/event feed or current turn yet.
  input() // Attach during an existing turn, without observing its opening.
  await deny()
  s.beginUserTurn(A, 2)
  input(RECEIPT_REQUEST_PREFIX + 'notice')
  await deny()
  s.emit(A, { type: 'turn/start', data: { turn: 3 } })
  input(DISPATCH_REQUEST_PREFIX + 'task')
  input()
  await deny() // Later human input cannot clear the forwarded marker.
  s.beginUserTurn(A, 4)
  s.emit(A, { type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } })
  await deny()
  s.beginUserTurn(A, 5)
  s.disposeAgent(A)
  await deny()
  assert.deepEqual(s.submissions, [])
  assert.deepEqual((await s.request('GET', '/board')).value.state.orders, [])
  s.beginUserTurn(A, 6)
  assert.equal(JSON.parse(await fire()).status, 'submitted')
  assert.equal(s.submissions.length, 1)
})

test('known busy target does not enqueue, unknown native acceptance is not replayed', async (t) => {
  const s = start(t)
  await s.command({ type: 'directions', a: A, b: B, ab: true, ba: false })
  const input = { sessionId: B, text: 'Once.' }
  s.beginUserTurn()
  s.setRunning(true)
  const busy = JSON.parse(await s.tool('gui_send', input))
  assert.equal(busy.submitted, false)
  assert.equal(busy.status, 'failed')
  assert.equal(s.submissions.length, 0)
  s.setRunning(false)
  s.breakAdmission()
  const unknown = JSON.parse(await s.tool('gui_send', input))
  assert.equal(unknown.submitted, null)
  assert.equal(unknown.status, 'uncertain')
  assert.equal(openFileOrder(s.folder, unknown.id).status, 'uncertain')
  await assert.rejects(s.tool('gui_request_dispatch_review', { id: unknown.id }), { code: 'board/state' })
  assert.equal(s.submissions.length, 1)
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
