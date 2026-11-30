import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createDispatchBoard } from './approved-dispatch-board.js'
import { bounded, createApprovedDispatchRunner } from './approved-dispatch-runner.js'
import { loadDispatchRoster } from './dispatch-roster.js'
import { availableEndpoint, boardFailure, validateCommand } from './dispatch-canvas-state.js'
import { createDispatchOriginTracker } from './dispatch-turn.js'

/** @param {string} file Board path, never the legacy configuration. */
export function openDispatchBoard(file) {
  function read() {
    try { return readFileSync(file, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return undefined
      throw error
    }
  }
  let previous = read()
  function assertCurrent() {
    // Neither a stale writer nor its uncoupled receipt may survive a newer board.
    if (read() !== previous) boardFailure('concurrent-write', '工单文件已在其他位置更新。')
  }
  return createDispatchBoard({
    load: () => previous === undefined ? undefined : JSON.parse(previous),
    assertCurrent,
    save(state) {
      assertCurrent()
      mkdirSync(dirname(file), { recursive: true })
      const temp = `${file}.${randomUUID()}.tmp`
      const next = JSON.stringify(state) + '\n'
      try {
        writeFileSync(temp, next, { flag: 'wx', mode: 0o600, flush: true })
        renameSync(temp, file)
        previous = next
      } catch (error) {
        try { unlinkSync(temp) } catch { /* leave prior board unchanged */ }
        throw error
      }
    },
  })
}

// The native headline folds whitespace. Quote as a single-line JSON literal
// so line breaks and repeated spacing remain distinguishable without a custom card.
function quotePreview(value) {
  return JSON.stringify(value).replace(/ {2,}|[\u0085\u00a0\u2028-\u202e\u2066-\u2069]/g, (run) =>
    [...run].map((char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')).join(''))
}

export function legacyExplicitEdges(workspaces) {
  const entries = new Map()
  for (const workspace of workspaces) {
    for (const item of workspace.sessions ?? []) {
      if (!entries.has(item.id)) entries.set(item.id, item)
    }
  }
  const edges = []
  for (const [from, item] of entries) {
    if (item.lines?.enabled !== true) continue
    for (const to of new Set(item.peers ?? [])) {
      if (from !== to && to !== '*' && entries.get(to)?.acceptFrom?.includes(from)) edges.push({ from, to })
    }
  }
  return edges
}

/** @param {{ctx:any,file:string,legacy:() => any,changed:() => void,waitMs:number}} opts */
export function createApprovedDispatchHost({ ctx, file, legacy, changed, waitMs }) {
  const board = openDispatchBoard(file)
  const lifetime = new AbortController()
  const origins = createDispatchOriginTracker()
  /** @param {AbortSignal} [signal] */
  function roster(signal = lifetime.signal) {
    const scope = AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(5_000)])
    return bounded(scope, () => loadDispatchRoster(ctx.get('workspaceRegistry'), ctx.get('sessionController'), scope))
  }
  const runner = createApprovedDispatchRunner({
    board, roster, changed, waitMs,
    prompt(request, signal) {
      const controller = ctx.get('sessionController')
      if (typeof controller?.prompt !== 'function') throw new Error('sessionController unavailable')
      return controller.prompt(request, signal)
    },
    // The destination's prose is untrusted; deliver a pointer, not a new task.
    notice: (item) => `【派单结果】工单 ${item.id} 已完成。发起会话：${item.from}；接单会话：${item.to}。结果正文保留在接单会话。此消息只是回执，无须重新派单。`,
    log: (error) => console.warn('gui-dispatch: approved-order transition', error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unavailable'),
  })

  async function directory() {
    try { return { available: true, ...await roster() } } catch {
      // An unavailable directory closes grants but cannot prevent revocation by
      // durable edge ID; nothing is implicitly reauthorized from the old roster.
      return { available: false, groups: [], rows: /** @type {Awaited<ReturnType<typeof loadDispatchRoster>>['rows']} */ (new Map()) }
    }
  }

  function snapshot({ available, groups, rows }) {
    return { enabled: true, ...board.project(rows), roster: { available, groups, rows: [...rows.values()] }, legacyEdges: legacyExplicitEdges(legacy().workspaces) }
  }

  return {
    observe(sessionId, event) {
      if (lifetime.signal.aborted) return
      origins.observe(sessionId, event)
      runner.observe(sessionId, event)
    },
    forgetOrigin: origins.forget,
    dispose() { lifetime.abort(); origins.clear(); return runner.dispose() },
    async snapshot() { return snapshot(await directory()) },
    async relations(sessionId) {
      const catalog = await directory()
      const { groups, rows } = catalog
      if (!catalog.available || !availableEndpoint(rows, sessionId)) return { enabled: true, available: false, rows: [] }
      const peerRelations = new Map()
      const groupsById = new Map(groups.map(({ id, title }) => /** @type {[string,string]} */ ([id, title])))
      for (const { from, to, fromWorkspace, toWorkspace, requiresApproval, stale } of board.projectGrants(rows)) {
        if (from !== sessionId && to !== sessionId) continue
        const outgoing = from === sessionId
        const peerId = outgoing ? to : from
        const peer = rows.get(peerId)
        const workspace = peer ? peer.workspaceId : (outgoing ? toWorkspace : fromWorkspace)
        const entry = peerRelations.get(peerId) ?? { peerId, title: peer?.title ?? peerId,
          workspaceTitle: groupsById.get(workspace) ?? workspace ?? '', outgoing: null, incoming: null }
        entry[outgoing ? 'outgoing' : 'incoming'] = { requiresApproval, stale }
        peerRelations.set(peerId, entry)
      }
      return { enabled: true, available: true, rows: [...peerRelations.values()] }
    },
    async command(body) {
      validateCommand(body)
      const catalog = await directory()
      lifetime.signal.throwIfAborted()
      // Tightening and deletion are possible even during a directory outage.
      if (!catalog.available && !(body.type === 'delete' || (body.type === 'approval' && body.required))) {
        boardFailure('directory-unavailable', '宿主会话目录暂不可用。')
      }
      board.command(body, catalog.rows)
      return snapshot(catalog)
    },
    async edit(operation, body) {
      lifetime.signal.throwIfAborted()
      if (operation === 'revoke') return board.revoke(body.edgeId)
      const { rows } = await roster()
      lifetime.signal.throwIfAborted()
      if (operation === 'assign') return board.assign(body.scope, body.sessionId, rows)
      throw new Error('unknown board operation')
    },
    async targets(from, signal) {
      const { rows } = await roster(signal)
      // The agent sees only reachable targets, never the complete graph.
      return board.projectGrants(rows).filter((edge) => edge.from === from && !edge.stale)
        .map((edge) => ({ ...rows.get(edge.to), requiresApproval: edge.requiresApproval }))
    },
    async send(from, to, text, exec) {
      const signal = exec?.signal ?? lifetime.signal
      return runner.send({ from, to, text }, signal, () => {
        if (exec?.agent?.id !== from || !origins.permits(from)) {
          boardFailure('origin', '无法确认是独立的用户回合，派单/回执驱动的回合不能继续直发。')
        }
      })
    },
    async review(id, from, exec) {
      const signal = exec?.signal ?? lifetime.signal
      const agent = exec?.agent ?? ctx.get('agents')?.get(from)
      const approval = ctx.get('approval')
      return runner.review(id, from, signal, (item, rows, requestSignal) => {
        const source = rows.get(from)
        const target = rows.get(item.to)
        if (!source || source.archived || !target || target.archived || !agent || agent.id !== from || typeof approval?.request !== 'function') {
          return 'unavailable'
        }
        const label = /** @type {any} */ (target).title ?? item.to
        return approval.request({ agent, toolName: 'gui_request_dispatch_review', signal: requestSignal,
          reason: `放行 GUI 派单 ${item.id}｜发起：${item.from}｜目标：${item.to} ${quotePreview(label)}｜正文（JSON 字符串）：${quotePreview(item.text)}` })
      })
    },
  }
}
