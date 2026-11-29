/**
 * dsh-gui-dispatch — pure core functions.
 *
 * Everything here is side-effect-light and independently unit-testable:
 * no ctx, no network, no timers. `lib/index.js` assembles these into the
 * plugin. Kept separate so `node --test` can exercise the logic directly.
 *
 * @module gui-dispatch/core
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, statSync, appendFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'

export const CONFIG_VERSION = 2
export const FALLBACK_MAX_CHARS = 2000
export const FALLBACK_WAIT_MS = 180000
export const DEFAULT_RECEIPT_CHARS = 800

/** Default per-session phone-line block (阶段一: 只做校验，实际仍单线). */
export const DEFAULT_LINES = { count: 1, enabled: true }

/** Hard ceiling on lines per session — the UI cannot exceed this. */
export const MAX_LINE_COUNT = 10

/** Default report-buffer parameters (阶段三 使用；阶段一 仅落盘). */
export const DEFAULT_REPORT_BUFFER = {
  maxLength: 100,
  timeoutMs: 30000,
  maxRetries: 2,
  minIntervalMs: 1200,
}

/**
 * Set when the on-disk config was unreadable. While true, saveConfig refuses
 * to write, so a corrupt-but-recoverable file is never silently overwritten by
 * an empty config.
 * @type {boolean}
 */
let configReadOnly = false

/** @returns {boolean} whether config writes are currently blocked */
export function isConfigReadOnly() {
  return configReadOnly
}

/** Clear the read-only guard (used after a successful load and by tests). */
export function resetConfigReadOnly() {
  configReadOnly = false
}

/**
 * @typedef {{ count: number, enabled: boolean }} LinesBlock
 * @typedef {{
 *   id: string, name: string, role: string, createdAt: number,
 *   archive?: boolean, reportTo?: string|null,
 *   avatar?: string,
 *   directSend?: boolean,
 *   lines: LinesBlock, peers: string[], acceptFrom: string[],
 *   acceptExternal: boolean, isSupervisor: boolean, keepAlive: boolean,
 * }} SessionEntry
 * @typedef {{ maxLength: number, timeoutMs: number, maxRetries: number, minIntervalMs: number }} ReportBuffer
 * @typedef {{
 *   id: string, name: string, sessions: SessionEntry[], reportBuffer: ReportBuffer,
 *   createdAt: number, updatedAt: number,
 * }} Workspace
 * @typedef {{ version: number, workspaces: Workspace[] }} DispatchConfig
 * @typedef {{
 *   type?: string,
 *   properties?: Record<string, unknown>,
 *   required?: string[],
 *   additionalProperties?: boolean,
 *   description?: string,
 * }} JsonSchemaNode
 * @typedef {{ log?: { seq?: number, type?: string, data?: any }[] }} LoggedSession
 */

/** Matches real session ids only: `session-<8+ chars>` or `im:<platform>:...`. */
const SESSION_ID_RE = /^session-[A-Za-z0-9-]{6,}$/
const IM_SESSION_ID_RE = /^im:[A-Za-z0-9_.-]+:.*$/

/**
 * Normalize a session id, returning null for anything that is not a real id.
 * Accepts both GUI sessions (`session-<uuid>`) and IM channel sessions
 * (`im:<channel>:...`) which the workspace also stores.
 *
 * @param {unknown} value candidate id
 * @returns {string|null} trimmed id, or null when unacceptable
 */
export function normalizeSessionId(value) {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (id === '') return null
  if (SESSION_ID_RE.test(id)) return id
  if (IM_SESSION_ID_RE.test(id)) return id
  return null
}

/**
 * Truncate text to `maxChars`, appending a marker when it was shortened.
 *
 * @param {unknown} text source text
 * @param {number} [maxChars] limit (defaults to FALLBACK_MAX_CHARS)
 * @returns {string} possibly truncated text
 */
export function truncate(text, maxChars) {
  if (typeof text !== 'string') return ''
  const limit = Number.isFinite(maxChars) && maxChars > 0
    ? Math.floor(maxChars)
    : FALLBACK_MAX_CHARS
  if (text.length <= limit) return text
  return text.slice(0, limit) + `\n…[truncated ${text.length - limit} chars]`
}

/**
 * Sequence number of the last `turn/end` event in a session log (0 if none).
 *
 * @param {LoggedSession|undefined} session live session
 * @returns {number} last turn-end sequence
 */
export function turnEndSeq(session) {
  const log = session && Array.isArray(session.log) ? session.log : null
  if (!log) return 0
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const event = log[i]
    if (event && event.type === 'turn/end') return event.seq ?? i
  }
  return 0
}

/**
 * Text of the most recent assistant message in a session log.
 *
 * @param {LoggedSession|undefined} session live session
 * @param {number} [fromSeq] ignore messages at or before this sequence
 * @returns {string} concatenated text blocks
 */
export function lastAssistantText(session, fromSeq = 0) {
  const log = session && Array.isArray(session.log) ? session.log : null
  if (!log) return ''
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const event = log[i]
    if (!event || event.type !== 'assistant/message') continue
    if ((event.seq ?? i) < fromSeq) continue
    const blocks = event?.data?.message?.content ?? event?.data?.content
    if (!Array.isArray(blocks)) continue
    const text = blocks
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
    if (text !== '') return text
  }
  return ''
}

/**
 * Sequence number of the user message carrying `requestId`, or 0 when absent.
 *
 * A dispatch marks its own turn by the request id it sent, so a stale
 * `turn/end` from earlier history is never mistaken for the new turn.
 *
 * @param {LoggedSession|undefined} session live session
 * @param {string} requestId request id used for this dispatch
 * @returns {number} matched user-message sequence, or 0
 */
export function userMessageSeq(session, requestId) {
  const log = session && Array.isArray(session.log) ? session.log : null
  if (!log || typeof requestId !== 'string' || requestId === '') return 0
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const event = log[i]
    if (!event) continue
    const data = event.data
    const hit = data?.requestId === requestId
      || data?.message?.requestId === requestId
      || data?.message?.metadata?.requestId === requestId
    if (hit) return event.seq ?? i
  }
  return 0
}

/**
 * Resolve DSH_HOME (`$DSH_HOME`, else `~/.dsh`).
 *
 * @returns {string} home directory
 */
export function resolveHome() {
  const home = process.env.DSH_HOME
  if (typeof home === 'string' && home.trim() !== '') return home
  return join(homedir(), '.dsh')
}

/**
 * Path of the persisted workspace/session config file.
 *
 * @returns {string} absolute config path
 */
export function configPath() {
  return join(resolveHome(), 'gui-dispatch', 'config.json')
}

/**
 * Coerce one raw workspace record into the canonical shape.
 *
 * @param {unknown} raw stored record
 * @returns {Workspace|null} normalized workspace, or null when unusable
 */
export function normalizeWorkspace(raw) {
  if (!raw || typeof raw !== 'object') return null
  /** @type {Record<string, any>} */
  const record = raw
  const id = typeof record.id === 'string' && record.id ? record.id : randomUUID()
  const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : 'Workspace'
  const sessions = Array.isArray(record.sessions)
    ? record.sessions
      .filter((s) => s && typeof s === 'object' && typeof s.id === 'string')
      .map((s) => normalizeSessionEntry(s))
    : []
  return {
    id,
    name,
    sessions,
    reportBuffer: normalizeReportBuffer(record.reportBuffer),
    createdAt: typeof record.createdAt === 'number' ? record.createdAt : Date.now(),
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : Date.now(),
  }
}

/**
 * Normalize one session entry, preserving every legacy field and adding the
 * 通讯口 (phone-line) block with safe defaults.
 *
 * Legacy fields (`archive`, `reportTo`) are copied through verbatim: an
 * earlier version silently dropped them, which disabled the outbox for every
 * saved session.
 *
 * New fields default to the CLOSED state — a session that predates 通讯口 gets
 * no calling rights, matching "UI is the only rule source".
 *
 * @param {Record<string, any>} s raw session entry
 * @returns {SessionEntry} normalized entry
 */
export function normalizeSessionEntry(s) {
  const id = /** @type {string} */ (s.id)
  /** @type {SessionEntry} */
  const entry = {
    id,
    name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : id,
    role: typeof s.role === 'string' ? s.role : '',
    createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now(),
    // ---- 通讯口: closed by default ----
    lines: normalizeLines(s.lines),
    peers: normalizeIdList(s.peers),
    acceptFrom: normalizeIdList(s.acceptFrom),
    acceptExternal: s.acceptExternal === true,
    isSupervisor: s.isSupervisor === true,
    // 探活与唤醒：默认关闭，必须显式开启才会被心跳唤醒。
    keepAlive: s.keepAlive === true,
  }
  // ---- legacy: outbox guard (only when actually present) ----
  // 直发飞书：缺省关闭，只有显式 true 才开（保持既有安装行为不变）。
  if (typeof s.directSend === 'boolean') entry.directSend = s.directSend
  // 头像：可选字符串（路径或 data URI），归一阶段只保留有意义的字符串。
  if (typeof s.avatar === 'string' && s.avatar.trim() !== '') entry.avatar = s.avatar.trim()
  if (typeof s.archive === 'boolean') entry.archive = s.archive
  if (typeof s.reportTo === 'string' || s.reportTo === null) entry.reportTo = s.reportTo
  return entry
}

/**
 * Clamp a lines block into the legal range.
 *
 * @param {unknown} raw stored value
 * @returns {{count: number, enabled: boolean}} sanitized block
 */
export function normalizeLines(raw) {
  /** @type {Record<string, any>} */
  const record = raw && typeof raw === 'object' ? /** @type {Record<string, any>} */ (raw) : {}
  const rawCount = Number(record.count)
  const count = Number.isFinite(rawCount)
    ? Math.min(MAX_LINE_COUNT, Math.max(1, Math.floor(rawCount)))
    : DEFAULT_LINES.count
  return { count, enabled: record.enabled !== false }
}

/**
 * Normalize a peer/accept list: strings only, de-duplicated, order preserved.
 *
 * @param {unknown} raw stored value
 * @returns {string[]} sanitized ids
 */
export function normalizeIdList(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (id === '' || out.includes(id)) continue
    out.push(id)
  }
  return out
}

/**
 * Normalize the report-buffer parameters.
 *
 * @param {unknown} raw stored value
 * @returns {{maxLength: number, timeoutMs: number, maxRetries: number, minIntervalMs: number}} params
 */
export function normalizeReportBuffer(raw) {
  /** @type {Record<string, any>} */
  const record = raw && typeof raw === 'object' ? /** @type {Record<string, any>} */ (raw) : {}
  const pick = (key, fallback, min) => {
    const value = Number(record[key])
    return Number.isFinite(value) && value >= min ? Math.floor(value) : fallback
  }
  return {
    maxLength: pick('maxLength', DEFAULT_REPORT_BUFFER.maxLength, 1),
    timeoutMs: pick('timeoutMs', DEFAULT_REPORT_BUFFER.timeoutMs, 1),
    maxRetries: pick('maxRetries', DEFAULT_REPORT_BUFFER.maxRetries, 0),
    minIntervalMs: pick('minIntervalMs', DEFAULT_REPORT_BUFFER.minIntervalMs, 0),
  }
}

/**
 * Migrate a freshly parsed config document to the current version.
 *
 * Pure and idempotent: running it twice changes nothing. Missing fields are
 * filled with closed-state defaults, so an old file keeps its old behaviour.
 *
 * @param {any} raw parsed config document
 * @returns {DispatchConfig} migrated config
 */
export function migrateConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const workspaces = Array.isArray(source.workspaces)
    ? source.workspaces.map(normalizeWorkspace).filter(Boolean)
    : []
  return { version: CONFIG_VERSION, workspaces }
}

/**
 * Read the config file, returning an empty config on any problem.
 *
 * @param {string} [file] config path override (tests)
 * @returns {DispatchConfig} config
 */
export function loadConfig(file = configPath()) {
  if (!existsSync(file)) {
    configReadOnly = false
    return { version: CONFIG_VERSION, workspaces: [] }
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    // v1 files are migrated in place (pure, idempotent): legacy fields are
    // preserved and 通讯口 fields default to the closed state.
    configReadOnly = false
    return migrateConfig(parsed)
  } catch (error) {
    // P0-7: never silently drop the user's workspaces. Preserve the damaged
    // file under a timestamped name and refuse further writes until a human
    // resolves it.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = file + '.bak-' + stamp
    try {
      renameSync(file, backup)
      console.error('gui-dispatch: config unreadable, preserved as ' + backup, error)
    } catch (renameError) {
      console.error('gui-dispatch: config unreadable AND could not be preserved', renameError)
    }
    configReadOnly = true
    return { version: CONFIG_VERSION, workspaces: [] }
  }
}

/**
 * Persist the config atomically (temp file + rename).
 *
 * @param {DispatchConfig} config config to save
 * @param {string} [file] config path override (tests)
 * @returns {void}
 */
export function saveConfig(config, file = configPath()) {
  // P0-7: a corrupt config left the store read-only; refuse rather than
  // overwrite the user's recoverable data with an empty snapshot.
  if (configReadOnly) {
    throw Object.assign(
      new Error('配置处于只读状态（原文件已损坏并已备份），请人工确认后再写入 / config is read-only after a corrupt load'),
      { code: 'config/read-only' },
    )
  }
  const dir = join(file, '..')
  mkdirSync(dir, { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8')
  renameSync(tmp, file)
}

/**
 * Resolve a dispatch target from an explicit id, a configured name, or a
 * workspace id (first session).
 *
 * @param {object} params lookup parameters
 * @param {string} [params.sessionId] explicit session id
 * @param {string} [params.name] configured session name
 * @param {string} [params.workspaceId] workspace id
 * @param {Workspace[]} [workspaces] configured workspaces
 * @returns {{sessionId: string, workspace: Workspace|null}} resolved target
 * @throws {Error} with `code` when the target cannot be resolved
 */
export function findTarget({ sessionId, name, workspaceId }, workspaces = []) {
  const fail = (code, message) => {
    throw Object.assign(new Error(message), { code })
  }
  if (sessionId) {
    const target = normalizeSessionId(sessionId)
    if (!target) fail('session/invalid-id', `invalid session id: ${sessionId}`)
    return /** @type {{sessionId: string, workspace: Workspace|null}} */ ({ sessionId: target, workspace: null })
  }
  if (name) {
    for (const workspace of workspaces) {
      const hit = workspace.sessions.find((s) => s.name === name)
      if (hit) return { sessionId: hit.id, workspace }
    }
    return fail('session/not-found', `no configured session named "${name}"`)
  }
  if (workspaceId) {
    const workspace = workspaces.find((w) => w.id === workspaceId)
    if (!workspace) fail('workspace/not-found', `unknown workspace: ${workspaceId}`)
    const first = workspace.sessions[0]
    if (!first) fail('session/not-found', `workspace "${workspace.name}" has no sessions`)
    return { sessionId: first.id, workspace }
  }
  return fail('session/missing', 'provide sessionId, name, or workspaceId')
}

/**
 * Normalize an author-facing parameter map into the object-rooted JSON Schema
 * the tool registry requires. A missing/empty map still yields `type: "object"`.
 *
 * @param {unknown} spec per-property parameter definitions
 * @returns {JsonSchemaNode} object-rooted JSON Schema
 */
export function compileParameters(spec) {
  /** @type {Record<string, any>} */
  const source = (spec && typeof spec === 'object' && !Array.isArray(spec)) ? /** @type {Record<string, any>} */ (spec) : {}
  /** @type {Record<string, unknown>} */
  const properties = {}
  /** @type {string[]} */
  const required = []
  for (const [key, node] of Object.entries(source)) {
    if (!node || typeof node !== 'object') continue
    const { required: isRequired, ...rest } = node
    properties[key] = rest
    if (isRequired === true) required.push(key)
  }
  return {
    type: 'object',
    properties,
    additionalProperties: true,
    ...(required.length > 0 ? { required } : {}),
  }
}

/** Marker prefix identifying a dispatch receipt message. */
export const RECEIPT_MARK = '【gui-dispatch 回执】'

/**
 * Whether text is a dispatch receipt (receipts never trigger receipts).
 *
 * @param {unknown} text candidate text
 * @returns {boolean} true when it is a receipt
 */
export function isReceiptText(text) {
  return typeof text === 'string' && text.startsWith(RECEIPT_MARK)
}

/**
 * Decide whether a dispatch should send a receipt for its target's result.
 *
 * Written as explicit branches because the original one-liner
 * `!fwd && cb !== undefined ? Boolean(cb) : (wait === false)` parses as
 * `(!fwd && cb !== undefined) ? ... : ...` (`&&` binds tighter than `?:`), so
 * `wait:false` with an explicit `callback:false` wrongly sent a receipt.
 *
 * @param {object} params dispatch options
 * @param {boolean} params.forwardingReceipt this dispatch is itself a receipt
 * @param {boolean} [params.callback] explicit caller preference
 * @param {boolean} [params.wait] whether the caller waits synchronously
 * @returns {boolean} true when a receipt should be sent
 */
export function shouldSendReceipt({ forwardingReceipt, callback, wait }) {
  // A receipt is never re-dispatched, so it never produces another receipt.
  if (forwardingReceipt) return false
  // An explicit caller preference always wins.
  if (callback !== undefined) return Boolean(callback)
  // Default: a synchronous caller already has the text; fire-and-forget needs one.
  return wait === false
}

/**
 * Build the single-line receipt injected back into the calling session.
 *
 * @param {object} params receipt fields
 * @param {string} params.targetName display name of the target session
 * @param {string} params.targetId target session id
 * @param {'done'|'timeout'|'error'} params.status outcome status
 * @param {number} params.elapsedMs elapsed milliseconds
 * @param {string} params.text result text
 * @returns {string} receipt line
 */
export function buildReceipt({ targetName, targetId, status, elapsedMs, text }) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  const body = truncate(flat, DEFAULT_RECEIPT_CHARS)
  return `${RECEIPT_MARK}目标=${targetName}[${targetId}] 状态=${status} 用时=${elapsedMs}ms 结果=${body || '（无输出）'}`
}

/**
 * Refuse dispatching a task to the session that is issuing it.
 *
 * A self-dispatch would append a user message to the very session that is
 * currently blocked inside a tool call; the turn can never end, so the caller
 * waits on itself until the timeout. This must be rejected before any prompt
 * is sent.
 *
 * @param {string} targetSessionId resolved target session
 * @param {string|null|undefined} callerSessionId calling session, when known
 * @returns {void}
 * @throws {Error} code `dispatch/self` when the target is the caller
 */
export function assertNotSelfDispatch(targetSessionId, callerSessionId) {
  if (typeof callerSessionId !== 'string' || callerSessionId.trim() === '') return
  if (targetSessionId !== callerSessionId.trim()) return
  throw Object.assign(
    new Error(`不能向当前会话自己投递任务（会死锁）: ${targetSessionId} / cannot dispatch to the calling session`),
    { code: 'dispatch/self' },
  )
}

/**
 * Render a dispatch outcome for the model.
 *
 * Three distinct shapes so a caller can tell apart a successful fire-and-forget
 * from a wait that timed out — the old code printed `[dispatched]` for both,
 * hiding the timeout.
 *
 * @param {object} result dispatch result
 * @param {string} result.sessionId target session
 * @param {boolean} [result.accepted] controller accepted the prompt
 * @param {boolean} [result.wait] caller asked to wait
 * @param {boolean} [result.turnEnded] target turn finished in time
 * @param {string} [result.via] completion channel reported by the watcher
 * @param {string} [result.text] final assistant text
 * @param {boolean} [result.truncated] text was shortened
 * @param {number} [result.elapsedMs] elapsed milliseconds
 * @param {{to: string, status: string}|null} [result.receipt] scheduled receipt
 * @param {string} [result.dispatchId] dispatch identity (shown on replay)
 * @param {boolean} [result.idempotentReplay] true when this result is a replay
 * @returns {string} model-facing one-liner
 */
export function formatSendResult(result) {
  const { sessionId, accepted, wait, turnEnded, via, text, truncated, elapsedMs, receipt, dispatchId, idempotentReplay } = result

  // A replay is NOT a fresh delivery: say so up front, otherwise the caller
  // cannot tell a cached answer from a second dispatch.
  if (idempotentReplay === true) {
    const body = turnEnded && typeof text === 'string' && text !== ''
      ? ` result=${text}${truncated ? ' [truncated]' : ''}`
      : ''
    return `[replayed] session=${sessionId} dispatchId=${dispatchId ?? '(unknown)'}${body}`
  }

  // Finished with text: report the target's answer.
  if (turnEnded && typeof text === 'string' && text !== '') {
    return `[session ${sessionId}] ${text}${truncated ? '\n[truncated]' : ''}`
  }

  // Waiting but the turn never ended: this is a timeout, not a delivery.
  if (wait !== false && !turnEnded) {
    const receiptNote = receipt ? ` receipt=${receipt.status}->${receipt.to}` : ''
    return `[timeout] session=${sessionId} turnEnded=false via=${via ?? 'timeout'} elapsed=${elapsedMs}ms${receiptNote}`
  }

  // Fire-and-forget: delivery acknowledged, result arrives later as a receipt.
  const receiptNote = receipt ? ` receipt=${receipt.status}->${receipt.to}` : ''
  return `[dispatched] session=${sessionId} accepted=${accepted} elapsed=${elapsedMs}ms${receiptNote}`
}

/**
 * Whether a live agent has nothing left to do.
 *
 * A missing agent means a cold session: nothing is running, so waiting for a
 * new turn/end would spin until the timeout. Only `status === 'idle'` and an
 * absent agent count as idle; an unknown status waits (never report a false
 * completion).
 *
 * @param {{status?: string}|null|undefined} agent live agent
 * @returns {boolean} true when no work is pending
 */
export function isAgentIdle(agent) {
  if (agent === null || agent === undefined) return true
  return agent.status === 'idle'
}

/** Default receipt-guard entry lifetime (10 minutes). */
export const RECEIPT_TTL_MS = 600_000

/**
 * Bookkeeping for receipt delivery.
 *
 * Two independent concerns, both keyed by dispatch id and both TTL-bounded so
 * long-running hosts never accumulate entries:
 *
 *  1. "already sent" — one receipt per dispatch, ever.
 *  2. "suppressed"  — this dispatch is itself a receipt in flight, so it must
 *     not trigger another one.
 *
 * The previous implementation keyed suppression by `replyTo`, which made two
 * concurrent dispatches to the same recipient cancel each other's receipt.
 */
export class ReceiptGuard {
  /**
   * @param {{ttlMs?: number}} [options] guard options
   */
  constructor(options = {}) {
    this.ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : RECEIPT_TTL_MS
    /** @type {Map<string, number>} dispatchId → expiry deadine */
    this.sent = new Map()
    /** @type {Map<string, number>} dispatchId → expiry deadline */
    this.suppressed = new Map()
  }

  /**
   * Drop entries older than the TTL.
   *
   * @param {number} now current epoch ms
   * @returns {void}
   */
  sweep(now) {
    for (const [key, expiresAt] of this.sent) {
      if (expiresAt <= now) this.sent.delete(key)
    }
    for (const [key, expiresAt] of this.suppressed) {
      if (expiresAt <= now) this.suppressed.delete(key)
    }
  }

  /**
   * Whether this dispatch may still emit a receipt.
   *
   * @param {string} dispatchId dispatch identity
   * @param {number} [now] current epoch ms
   * @returns {boolean} true when no receipt was recorded within the TTL
   */
  canSend(dispatchId, now = Date.now()) {
    this.sweep(now)
    const expiresAt = this.sent.get(dispatchId)
    return expiresAt === undefined
  }

  /**
   * Record that a receipt was sent for this dispatch.
   *
   * @param {string} dispatchId dispatch identity
   * @param {number} [now] current epoch ms
   * @returns {void}
   */
  markSent(dispatchId, now = Date.now()) {
    this.sweep(now)
    this.sent.set(dispatchId, now + this.ttlMs)
  }

  /**
   * Mark a dispatch as a receipt in flight.
   *
   * @param {string} dispatchId dispatch identity
   * @param {number} [now] current epoch ms
   * @returns {void}
   */
  markSuppressed(dispatchId, now = Date.now()) {
    this.sweep(now)
    this.suppressed.set(dispatchId, now + this.ttlMs)
  }

  /**
   * Release the suppression for one dispatch only.
   *
   * @param {string} dispatchId dispatch identity
   * @returns {void}
   */
  clearSuppressed(dispatchId) {
    this.suppressed.delete(dispatchId)
  }

  /**
   * Whether this dispatch is a receipt currently in flight.
   *
   * @param {string} dispatchId dispatch identity
   * @param {number} [now] current epoch ms
   * @returns {boolean} true while suppression is live
   */
  isSuppressed(dispatchId, now = Date.now()) {
    this.sweep(now)
    return this.suppressed.has(dispatchId)
  }

  /**
   * Total tracked entries (observability for the no-unbounded-growth claim).
   *
   * @returns {number} sent + suppressed entries
   */
  size() {
    return this.sent.size + this.suppressed.size
  }
}

/** Rotate the audit trail once it exceeds this size (10 MiB). */
export const AUDIT_MAX_BYTES = 10 * 1024 * 1024

/**
 * Append-only audit trail for dispatches.
 *
 * One JSON object per line, never rewritten. When the file would exceed
 * {@link AUDIT_MAX_BYTES} it is rolled to `<file>.1` first (single-generation
 * rotation), so the trail stays bounded without losing the previous window.
 *
 * Audit is a side channel: a write failure is logged and swallowed so it can
 * never break the dispatch it was recording.
 */
export class AuditLog {
  /**
   * @param {string} file audit file path
   * @param {{enabled?: boolean}} [options] log options
   */
  constructor(file, options = {}) {
    this.file = file
    this.enabled = options.enabled !== false
    this.lastSize = 0
  }

  /**
   * Roll the current file to `.1` when it is at or over the size cap.
   *
   * @returns {void}
   */
  rotateIfNeeded() {
    try {
      if (!existsSync(this.file)) {
        this.lastSize = 0
        return
      }
      const size = statSync(this.file).size
      this.lastSize = size
      if (size < AUDIT_MAX_BYTES) return
      try {
        renameSync(this.file, this.file + '.1')
      } catch {
        // A failed rotation must not block appends; the file simply keeps growing.
      }
      this.lastSize = 0
    } catch {
      // ignore: audit is best-effort
    }
  }

  /**
   * Append one audit record.
   *
   * @param {object} entry record fields
   * @param {string} entry.dispatchId dispatch identity
   * @param {'send'|'receipt'|'timeout'|'error'|'report-suppressed'|'unconfirmed-confirm'|'unconfirmed-discard'|'direct-send-ok'|'direct-send-timeout'|'direct-send-unavailable'|'direct-send-fallback'} entry.action what happened
   * @param {string|null} [entry.caller] calling session
   * @param {string|null} [entry.target] target session
   * @param {string|null} [entry.status] outcome status
   * @param {number} [entry.elapsedMs] elapsed milliseconds
   * @param {number} [entry.hop] receipt hop depth (0 = original dispatch)
   * @param {string|null} [entry.flag] extra marker such as `im-receipt`
 * @param {boolean} [entry.self] receipt target is the dispatching session itself
   * @returns {void}
   */
  record(entry) {
    if (!this.enabled) return
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      dispatchId: entry.dispatchId,
      action: entry.action,
      caller: entry.caller ?? null,
      target: entry.target ?? null,
      status: entry.status ?? null,
      elapsedMs: entry.elapsedMs ?? 0,
      hop: entry.hop ?? 0,
      ...(entry.flag ? { flag: entry.flag } : {}),
      ...(entry.self !== undefined ? { self: entry.self } : {}),
    })
    try {
      // Roll before appending so the trail never exceeds the cap by much.
      this.rotateIfNeeded()
      mkdirSync(dirname(this.file), { recursive: true })
      appendFileSync(this.file, line + '\n', 'utf8')
    } catch (error) {
      console.error('gui-dispatch: audit write failed (ignored)', String(error?.message ?? error))
    }
  }
}

/**
 * Whether a session id belongs to a GUI session rather than an IM channel.
 *
 * GUI sessions are `session-…`; IM channels are `im:<platform>:…`.
 *
 * @param {unknown} sessionId candidate session id
 * @returns {boolean} true for GUI sessions
 */
export function isGuiSession(sessionId) {
  return typeof sessionId === 'string' && sessionId.startsWith('session-')
}

/**
 * Refuse delivering a receipt into an IM channel unless explicitly allowed.
 *
 * A receipt is internal bookkeeping. Sending one to an IM session wakes that
 * channel and can surface an empty assistant message to the user's WeChat or
 * Feishu — observed as `助手消息为空` lines in the IM gateway log.
 *
 * The dispatch originator always gets its own receipt back — even when that
 * originator is an IM channel. Only a THIRD-PARTY IM session needs the explicit
 * `allowImReceipt` opt-in, because that is the case that can surprise a user.
 *
 * @param {string|null|undefined} replyTo intended receipt target
 * @param {boolean|undefined} allowImReceipt explicit opt-in for third-party IM
 * @param {string|null|undefined} [caller] session that issued the dispatch
 * @returns {void}
 * @throws {Error} code `dispatch/im-receipt-blocked` for a blocked IM target
 */
export function assertReplyTargetAllowed(replyTo, allowImReceipt, caller) {
  if (replyTo === null || replyTo === undefined || replyTo === '') return
  if (isGuiSession(replyTo)) return
  // Replying to whoever dispatched this is never a surprise: it is the answer
  // they are waiting for. This keeps IM-originated dispatches able to report.
  if (isSelfReply(replyTo, caller)) return
  if (allowImReceipt === true) return
  throw Object.assign(
    new Error(
      `拒绝向第三方 IM 会话发送回执: ${replyTo} / refusing a third-party IM receipt target; pass allowImReceipt:true to override`,
    ),
    { code: 'dispatch/im-receipt-blocked' },
  )
}

/**
 * Whether a receipt goes back to the session that issued the dispatch.
 *
 * @param {string|null|undefined} replyTo receipt target
 * @param {string|null|undefined} caller dispatch originator
 * @returns {boolean} true when the target is the originator itself
 */
export function isSelfReply(replyTo, caller) {
  if (typeof replyTo !== 'string' || replyTo === '') return false
  if (typeof caller !== 'string' || caller === '') return false
  return replyTo === caller
}

/**
 * Audit marker for a receipt target: `im-receipt` for IM channels, else null.
 *
 * @param {string|null|undefined} replyTo receipt target
 * @returns {string|null} audit flag
 */
export function replyTargetFlag(replyTo) {
  if (typeof replyTo !== 'string' || replyTo === '') return null
  return isGuiSession(replyTo) ? null : 'im-receipt'
}

/**
 * Whether a session id belongs to an IM channel (`im:<platform>:…`).
 *
 * @param {unknown} sessionId candidate session id
 * @returns {boolean} true for IM channel sessions
 */
export function isImSession(sessionId) {
  return typeof sessionId === 'string' && sessionId.startsWith('im:')
}

/** How long a completed dispatch result stays replayable (10 minutes). */
export const DISPATCH_CACHE_TTL_MS = 600_000

/**
 * Idempotency cache for dispatches.
 *
 * Callers retry — network blips, tool re-entry, a model repeating itself. Each
 * retry used to append another user message to the target and produce another
 * turn plus another receipt. Keying by `dispatchId` makes a repeat within the
 * TTL return the original result instead of delivering again.
 *
 * Only settled results are cached: an in-flight dispatch is tracked separately
 * so concurrent duplicates wait rather than racing.
 */
export class DispatchCache {
  /**
   * @param {{ttlMs?: number}} [options] cache options
   */
  constructor(options = {}) {
    this.ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : DISPATCH_CACHE_TTL_MS
    /** @type {Map<string, {result: object, expiresAt: number}>} */
    this.settled = new Map()
    /** @type {Map<string, Promise<object>>} in-flight dispatches */
    this.inflight = new Map()
  }

  /**
   * Drop settled entries past their TTL.
   *
   * @param {number} now current epoch ms
   * @returns {void}
   */
  sweep(now) {
    for (const [key, entry] of this.settled) {
      if (entry.expiresAt <= now) this.settled.delete(key)
    }
  }

  /**
   * Return a previously settled result for this id, if still fresh.
   *
   * @param {string} dispatchId dispatch identity
   * @param {number} [now] current epoch ms
   * @returns {object|null} cached result, or null when absent/expired
   */
  get(dispatchId, now = Date.now()) {
    this.sweep(now)
    const entry = this.settled.get(dispatchId)
    return entry ? entry.result : null
  }

  /**
   * Record a settled result so later retries replay it.
   *
   * @param {string} dispatchId dispatch identity
   * @param {object} result dispatch result
   * @param {number} [now] current epoch ms
   * @returns {void}
   */
  set(dispatchId, result, now = Date.now()) {
    this.sweep(now)
    this.settled.set(dispatchId, { result, expiresAt: now + this.ttlMs })
  }

  /**
   * The in-flight promise for this id, if a duplicate arrived meanwhile.
   *
   * @param {string} dispatchId dispatch identity
   * @returns {Promise<object>|undefined} pending dispatch promise
   */
  pending(dispatchId) {
    return this.inflight.get(dispatchId)
  }

  /**
   * Track an in-flight dispatch.
   *
   * @param {string} dispatchId dispatch identity
   * @param {Promise<object>} promise the dispatch promise
   * @returns {Promise<object>} the same promise, for chaining
   */
  track(dispatchId, promise) {
    this.inflight.set(dispatchId, promise)
    const clear = () => { this.inflight.delete(dispatchId) }
    promise.then(clear, clear)
    return promise
  }

  /**
   * Number of tracked entries (observability for the bounded-growth claim).
   *
   * @returns {number} settled + in-flight entries
   */
  size() {
    return this.settled.size + this.inflight.size
  }
}
