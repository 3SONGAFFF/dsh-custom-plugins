/**
 * 通讯口 (phone lines) — pure authorization and compilation rules.
 *
 * The plugin settings UI (`config.json`) is the ONLY rule source. This module
 * turns that document into a runtime rule table and answers one question:
 * "may session A call session B right now?"
 *
 * Everything here is pure: no ctx, no fs, no timers, so all seven decision
 * branches are unit-testable.
 *
 * @module gui-dispatch/comm-core
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, renameSync, existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { MAX_LINE_COUNT } from './core.js'

/** Wildcard peer entry: call any registered session. Supervisors only. */
export const WILDCARD = '*'

/**
 * @typedef {{count: number, enabled: boolean}} LinesBlock
 * @typedef {{
 *   id: string, name: string, role?: string,
 *   lines?: LinesBlock, peers?: string[], acceptFrom?: string[],
 *   acceptExternal?: boolean, isSupervisor?: boolean,
 * }} CommSession
 * @typedef {{id: string, name: string, sessions: CommSession[]}} CommWorkspace
 * @typedef {{workspaces: CommWorkspace[]}} CommBook
 * @typedef {{code: string, sessionId?: string, targetId?: string, detail?: string}} CommDiagnostic
 * @typedef {{
 *   edges: Set<string>,
 *   wildcardSessions: string[],
 *   sessionIds: string[],
 *   hash: string,
 *   compiledAt: string,
 *   diagnostics: CommDiagnostic[],
 * }} CommRules
 */

/** Build the canonical edge key for one directed call. */
function edgeKey(/** @type {string} */ from, /** @type {string} */ to) {
  return from + '->' + to
}

/**
 * Index every session in the book by id.
 *
 * @param {CommBook|null|undefined} book workspace book
 * @returns {Map<string, CommSession>} id → session
 */
export function indexSessions(book) {
  const byId = new Map()
  if (!book || !Array.isArray(book.workspaces)) return byId
  for (const workspace of book.workspaces) {
    if (!workspace || !Array.isArray(workspace.sessions)) continue
    for (const session of workspace.sessions) {
      if (!session || typeof session.id !== 'string') continue
      // P0-2: FIRST record wins, matching list().
      // Previously this used set() unconditionally, so the LAST duplicate won,
      // while the UI showed the FIRST — the displayed grants and the enforced
      // grants silently diverged. Both sides must agree on one rule.
      if (byId.has(session.id)) continue
      byId.set(session.id, session)
    }
  }
  return byId
}

/**
 * Compile the UI configuration into a runtime rule table.
 *
 * An edge exists only when BOTH sides agree: `from.peers` names `to` (or `from`
 * is a supervisor using the wildcard) AND `to.acceptFrom` names `from`. Requiring
 * both directions is what keeps a one-sided edit from granting a call.
 *
 * @param {CommBook|null|undefined} book workspace book
 * @returns {CommRules} compiled rules
 */
export function compileRules(book) {
  const byId = indexSessions(book)
  const sessionIds = [...byId.keys()].sort()
  /** @type {CommDiagnostic[]} */
  const diagnostics = []
  /** @type {string[]} */
  const wildcardSessions = []
  const edges = new Set()

  for (const sessionId of sessionIds) {
    const session = /** @type {CommSession} */ (byId.get(sessionId))
    const peers = Array.isArray(session.peers) ? session.peers : []
    const wantsWildcard = peers.includes(WILDCARD)

    // Decision #5: the wildcard is a supervisor-only privilege.
    let wildcard = false
    if (wantsWildcard) {
      if (session.isSupervisor === true) {
        wildcard = true
        wildcardSessions.push(sessionId)
      } else {
        diagnostics.push({
          code: 'invalid-wildcard',
          sessionId,
          detail: '只有 isSupervisor 会话可以使用 peers:["*"]',
        })
      }
    }

    for (const peer of peers) {
      if (typeof peer !== 'string' || peer === '' || peer === WILDCARD) continue
      if (!byId.has(peer)) {
        diagnostics.push({ code: 'dangling-peer', sessionId, targetId: peer })
        continue
      }
      const target = /** @type {CommSession} */ (byId.get(peer))
      const acceptFrom = Array.isArray(target.acceptFrom) ? target.acceptFrom : []
      if (!acceptFrom.includes(sessionId)) continue
      edges.add(edgeKey(sessionId, peer))
    }

    // A wildcard grants outbound reach to every session that accepts us.
    if (wildcard) {
      for (const otherId of sessionIds) {
        if (otherId === sessionId) continue
        const other = /** @type {CommSession} */ (byId.get(otherId))
        const acceptFrom = Array.isArray(other.acceptFrom) ? other.acceptFrom : []
        if (acceptFrom.includes(sessionId)) edges.add(edgeKey(sessionId, otherId))
      }
    }
  }

  // Decision #1: a session that opted into external HTTP calls gets an edge
  // from the reserved __external__ caller, so branch 7 can verify it too.
  for (const sessionId of sessionIds) {
    const session = /** @type {CommSession} */ (byId.get(sessionId))
    if (session.acceptExternal === true) edges.add(edgeKey('__external__', sessionId))
  }

  const hash = createHash('sha256')
    .update(JSON.stringify({ edges: [...edges].sort(), wildcardSessions }))
    .digest('hex')

  return {
    edges,
    wildcardSessions,
    sessionIds,
    hash: 'sha256:' + hash,
    compiledAt: new Date().toISOString(),
    diagnostics,
  }
}

/**
 * Check whether `fromId` may dispatch to `toId`.
 *
 * Order matters: the cheapest and most specific reasons come first so the UI
 * can show an accurate cause instead of a generic denial.
 *
 * @param {string|null|undefined} fromId calling session (null = HTTP/external)
 * @param {string|null|undefined} toId target session
 * @param {CommBook|null|undefined} book workspace book (the UI source of truth)
 * @param {CommRules|null|undefined} [runtime] compiled runtime rules
 * @returns {{ok: true} | {ok: false, code: string, reason: string}} verdict
 */
export function canCall(fromId, toId, book, runtime) {
  const byId = indexSessions(book)
  const external = typeof fromId !== 'string' || fromId === ''

  if (typeof toId !== 'string' || toId === '') {
    return { ok: false, code: 'comm/session-not-configured', reason: '目标会话 id 为空' }
  }

  // Decision #1: external callers are denied unless explicitly allowed.
  if (external) {
    const target = byId.get(toId)
    if (!target) {
      return { ok: false, code: 'comm/session-not-configured', reason: `目标会话未在 UI 配置: ${toId}` }
    }
    if (target.acceptExternal !== true) {
      return {
        ok: false,
        code: 'comm/external-forbidden',
        reason: `HTTP 外部调用默认禁止；${toId} 未开启 acceptExternal`,
      }
    }
    return checkRuntimeEdge('__external__', toId, runtime)
  }

  const from = byId.get(/** @type {string} */ (fromId))
  // Branch 1
  if (!from) {
    return { ok: false, code: 'comm/session-not-configured', reason: `发出方会话未在 UI 配置: ${fromId}` }
  }
  // Branch 2
  const to = byId.get(toId)
  if (!to) {
    return { ok: false, code: 'comm/session-not-configured', reason: `目标会话未在 UI 配置: ${toId}` }
  }
  // Branch 3
  if (!from.lines || from.lines.enabled !== true) {
    return { ok: false, code: 'comm/lines-disabled', reason: `发出方通讯口已关闭: ${fromId}` }
  }
  // Branch 4
  const count = from.lines.count
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 1 || count > MAX_LINE_COUNT) {
    return {
      ok: false,
      code: 'comm/lines-invalid',
      reason: `对话线数量非法（须在 1..${MAX_LINE_COUNT}）: ${String(count)}`,
    }
  }
  // Branch 5 (outbound): explicit peer, or a valid supervisor wildcard.
  const peers = Array.isArray(from.peers) ? from.peers : []
  const wildcardOk = from.isSupervisor === true && peers.includes(WILDCARD)
  if (!peers.includes(toId) && !wildcardOk) {
    return {
      ok: false,
      code: 'comm/not-authorized-out',
      reason: `发出方未授权呼叫该会话: ${fromId} -> ${toId}`,
    }
  }
  // Branch 6 (inbound)
  const acceptFrom = Array.isArray(to.acceptFrom) ? to.acceptFrom : []
  if (!acceptFrom.includes(/** @type {string} */ (fromId))) {
    return {
      ok: false,
      code: 'comm/not-authorized-in',
      reason: `目标会话未接受来自该会话的呼叫: ${toId} <- ${fromId}`,
    }
  }
  // Branch 7: UI says yes, but is the runtime table in sync?
  return checkRuntimeEdge(/** @type {string} */ (fromId), toId, runtime)
}

/**
 * Branch 7: verify the compiled runtime table actually contains this edge.
 *
 * @param {string} fromId caller
 * @param {string} toId target
 * @param {CommRules|null|undefined} runtime compiled rules
 * @returns {{ok: true} | {ok: false, code: string, reason: string}} verdict
 */
function checkRuntimeEdge(fromId, toId, runtime) {
  if (!runtime || !(runtime.edges instanceof Set)) {
    return { ok: false, code: 'comm/stale-rule', reason: '运行时规则未加载，请点击同步' }
  }
  if (!runtime.edges.has(edgeKey(fromId, toId))) {
    return {
      ok: false,
      code: 'comm/stale-rule',
      reason: `运行时规则未覆盖该授权（UI 已改但未同步）: ${fromId} -> ${toId}`,
    }
  }
  return { ok: true }
}

/**
 * Compare two compiled rule sets.
 *
 * @param {CommRules|null|undefined} before runtime rules currently in memory
 * @param {CommRules|null|undefined} after rules freshly compiled from UI config
 * @returns {{inSync: boolean, added: string[], removed: string[], wildcardChanged: boolean}} diff
 */
export function diffRules(before, after) {
  const beforeEdges = new Set(before && before.edges instanceof Set ? before.edges : [])
  const afterEdges = new Set(after && after.edges instanceof Set ? after.edges : [])

  const added = [...afterEdges].filter((edge) => !beforeEdges.has(edge)).sort()
  const removed = [...beforeEdges].filter((edge) => !afterEdges.has(edge)).sort()

  const beforeWild = [...((before && before.wildcardSessions) || [])].sort()
  const afterWild = [...((after && after.wildcardSessions) || [])].sort()
  const wildcardChanged = JSON.stringify(beforeWild) !== JSON.stringify(afterWild)

  return {
    inSync: added.length === 0 && removed.length === 0 && !wildcardChanged,
    added,
    removed,
    wildcardChanged,
  }
}

/* ------------------------------------------------------------------ *
 * detector state (a cache, never a rule source)
 * ------------------------------------------------------------------ */

/**
 * Path of the detector's state cache.
 *
 * @param {string} dshHome DSH_HOME directory
 * @returns {string} absolute path
 */
export function commStatePath(dshHome) {
  return join(dshHome, 'gui-dispatch', 'comm-state.json')
}

/**
 * Persist the detector snapshot atomically.
 *
 * Only cache fields are written: the rule edges live in `config.json` and are
 * recompiled from it, so this file may be deleted at any time without changing
 * behaviour.
 *
 * @param {string} file target path
 * @param {CommRules} rules freshly compiled rules
 * @returns {void}
 */
export function writeCommState(file, rules) {
  mkdirSync(dirname(file), { recursive: true })
  // Only fields that are actually consumed downstream live here.
  // `inSync` was always written as true (never recomputed) and `sessionIds`
  // had zero readers, so both were dropped rather than left as fake state.
  const payload = {
    configHash: rules.hash,
    compiledAt: rules.compiledAt,
    wildcardSessions: [...(rules.wildcardSessions || [])],
    diagnostics: [...(rules.diagnostics || [])],
    checkedAt: new Date().toISOString(),
  }
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
  renameSync(tmp, file)
}

/**
 * Read the detector snapshot; a missing or damaged file reads as `null`.
 *
 * @param {string} file state path
 * @returns {Record<string, any>|null} snapshot, or null
 */
export function readCommState(file) {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Verdict for one communication edge.
 *
 * @typedef {{
 *   from: string, to: string,
 *   state: 'green'|'grey',
 *   reason: string|null,
 *   wildcard: boolean,
 * }} CommEdgeState
 */

/**
 * Evaluate every compiled edge against live runtime facts.
 *
 * Three checks, all required for green:
 *   1. configuration: the edge exists in the compiled rules (it is passed in,
 *      so by construction this holds — the check is really "runtime saw it");
 *   2. membership: both endpoints are still in the book;
 *   3. liveness: the target has a live agent.
 *
 * A grey edge carries a machine-readable `reason` so the UI can explain itself
 * instead of showing a dead switch.
 *
 * @param {CommRules|null|undefined} rules compiled runtime rules
 * @param {CommBook|null|undefined} book workspace book
 * @param {(sessionId: string) => boolean} isOnline live-agent probe
 * @returns {{edges: CommEdgeState[], greenCount: number, greyCount: number, wildcardSessions: string[]}} report
 */
export function evaluateEdges(rules, book, isOnline) {
  const byId = indexSessions(book)
  const wildcardSessions = [...((rules && rules.wildcardSessions) || [])]
  /** @type {CommEdgeState[]} */
  const edges = []

  if (!rules || !(rules.edges instanceof Set)) {
    return { edges, greenCount: 0, greyCount: 0, wildcardSessions }
  }

  for (const key of [...rules.edges].sort()) {
    const parts = key.split('->')
    if (parts.length !== 2) continue
    const [from, to] = parts
    if (from === '__external__') continue

    const fromExists = byId.has(from)
    const toExists = byId.has(to)
    /** @type {'green'|'grey'} */
    let state = 'green'
    /** @type {string|null} */
    let reason = null

    if (!fromExists || !toExists) {
      state = 'grey'
      reason = 'endpoint-missing'
    } else if (isOnline(to) !== true) {
      state = 'grey'
      reason = 'target-offline'
    }

    edges.push({
      from,
      to,
      state,
      reason,
      wildcard: wildcardSessions.includes(from),
    })
  }

  const greenCount = edges.filter((e) => e.state === 'green').length
  return { edges, greenCount, greyCount: edges.length - greenCount, wildcardSessions }
}

/**
 * Strip characters that make a label unreadable (replacement chars, controls).
 *
 * A corrupted session name should show as a dash rather than as mojibake that
 * looks like a different session.
 *
 * @param {unknown} value raw name
 * @returns {string} cleaned label fragment
 */
export function sanitizeLabel(value) {
  const raw = typeof value === 'string' ? value : ''
  // Whitelist renderable characters: ASCII printable, CJK, CJK punctuation,
  // fullwidth forms. Anything else (replacement chars, controls) is dropped.
  const cleaned = Array.from(raw).filter((ch) => {
    const code = ch.codePointAt(0) || 0
    if (code >= 0x20 && code <= 0x7e) return true
    if (code >= 0x4e00 && code <= 0x9fff) return true
    if (code >= 0x3000 && code <= 0x303f) return true
    if (code >= 0xff00 && code <= 0xffef) return true
    return false
  }).join('').trim()
  return cleaned === '' ? '（未命名）' : cleaned
}

/**
 * Why a peer option may be unavailable, computed from the book alone.
 *
 * The UI used to render an unexplained grey dot; every unavailable reason is
 * named here so the chip can say "why" instead of leaving the user guessing.
 *
 * @typedef {{ pickable: boolean, reason: string|null, hint: string|null }} PeerOptionState
 */

/**
 * Decide whether a session can be picked as a peer target.
 *
 * @param {CommBook|null|undefined} book workspace book
 * @param {string} selfId the session being edited
 * @param {string} candidateId the session being offered
 * @param {string|null|undefined} [selfWorkspaceId] workspace of the edited session
 * @returns {PeerOptionState} pickability plus a human hint
 */
export function peerOptionState(book, selfId, candidateId, selfWorkspaceId) {
  const byId = indexSessions(book)
  const candidate = byId.get(candidateId)
  if (!candidate) {
    return { pickable: false, reason: 'not-registered', hint: '该会话不在会话簿内' }
  }
  if (candidateId === selfId) {
    return { pickable: false, reason: 'self', hint: '不能呼叫自身' }
  }
  if (candidate.lines && candidate.lines.enabled === false) {
    return { pickable: false, reason: 'comm-disabled', hint: '该会话的通讯口已关闭，无法接收' }
  }
  if (selfWorkspaceId) {
    let candidateWorkspace = null
    for (const workspace of book.workspaces || []) {
      if ((workspace.sessions || []).some((s) => s.id === candidateId)) {
        candidateWorkspace = workspace.id
        break
      }
    }
    if (candidateWorkspace && candidateWorkspace !== selfWorkspaceId) {
      // Cross-workspace calls work, but the user should know where it points.
      return { pickable: true, reason: 'cross-workspace', hint: '该会话在另一个工作区' }
    }
  }
  return { pickable: true, reason: null, hint: null }
}
