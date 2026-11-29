import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createDispatchBoard } from './approved-dispatch-board.js'
import { bounded, createApprovedDispatchRunner } from './approved-dispatch-runner.js'
import { loadDispatchRoster } from './dispatch-roster.js'

/** @param {string} file Board path, never the legacy configuration. */
export function openDispatchBoard(file) {
  function read() {
    try { return readFileSync(file, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return undefined
      throw error
    }
  }
  let previous = read()
  return createDispatchBoard({
    load: () => previous === undefined ? undefined : JSON.parse(previous),
    save(state) {
      // A stale in-process writer or external edit must not overwrite a newer board.
      if (read() !== previous) throw Object.assign(new Error('工单文件已在其他位置更新。'), { code: 'board/concurrent-write' })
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
    notice: (item) => `【派单结果】工单 ${item.id} 已完成。发起会话：${item.from}；接单会话：${item.to}。结果正文见设置 → 大总管控制台 → 会话与通讯 → 显式派单授权 → 工单。此消息只是回执，无须重新派单。`,
    log: (error) => console.warn('gui-dispatch: approved-order transition', error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unavailable'),
  })

  return {
    observe: runner.observe,
    dispose() { lifetime.abort(); return runner.dispose() },
    async snapshot() {
      let directory
      try {
        const { groups, rows } = await roster()
        directory = { available: true, groups, rows: [...rows.values()] }
      } catch {
        // Directory failure must close grants, never remove the user's ability
        // to revoke an existing edge using its durable identity.
        directory = { available: false, groups: [], rows: [] }
      }
      return { enabled: true, state: board.snapshot(), roster: directory, legacyEdges: legacyExplicitEdges(legacy().workspaces) }
    },
    async edit(operation, body) {
      lifetime.signal.throwIfAborted()
      if (operation === 'revoke') return board.revoke(body.edgeId)
      const { rows } = await roster()
      lifetime.signal.throwIfAborted()
      if (operation === 'grant') return board.grant(body.from, body.to, rows)
      if (operation === 'assign') return board.assign(body.scope, body.sessionId, rows)
      throw new Error('unknown board operation')
    },
    async targets(from, signal) {
      const { rows } = await roster(signal)
      const sender = rows.get(from)
      // Agent sees only reachable targets; the authenticated setting operator
      // has the global directory via snapshot(), independently of dispatch.
      return board.snapshot().edges.filter((edge) => {
        const target = rows.get(edge.to)
        return edge.from === from && sender && target && !sender.archived && !target.archived &&
          sender.workspaceId === edge.fromWorkspace && target.workspaceId === edge.toWorkspace
      }).map((edge) => rows.get(edge.to))
    },
    async draft(from, to, text, signal) {
      const { rows } = await roster(signal)
      lifetime.signal.throwIfAborted()
      signal?.throwIfAborted()
      const item = board.draft({ from, to, text }, rows)
      changed()
      return item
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
