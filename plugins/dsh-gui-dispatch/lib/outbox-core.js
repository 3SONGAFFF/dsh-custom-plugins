/**
 * Outbox (落盘守卫) — pure decision and persistence helpers.
 *
 * Chat delivery can fail (one IM message carries the whole report); the outbox
 * keeps the content on disk so a lost message never loses the work. Every turn
 * end is written to a per-session file, and optionally announced to the
 * session's own reporter.
 *
 * Everything here is pure or file-local: no ctx, no timers, so the whole
 * decision chain is unit-testable.
 *
 * @module gui-dispatch/outbox-core
 */
import { mkdirSync, existsSync, writeFileSync, renameSync, readFileSync, appendFileSync, statSync, readdirSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'

/**
 * Replace every character that is unsafe in a Windows path segment.
 *
 * Whitelist-based on purpose: forbidding a character list invites leaking a
 * control character through, and a deny list of control chars trips linters.
 *
 * @param {string} value raw segment
 * @returns {string} safe segment
 */
function sanitizeSegment(value) {
  return value.replace(/[^A-Za-z0-9._一-鿿-]/g, '_')
}

/** Maximum turns archived per session before the oldest are pruned. */
export const OUTBOX_MAX_FILES_PER_SESSION = 200

/**
 * Find a session entry in the workspace book.
 *
 * @param {{workspaces: Array<{id: string, name: string, sessions: Array<object>}>}|null|undefined} config
 *   workspace book
 * @param {unknown} sessionId session to look up
 * @returns {{workspace: object, session: object}|null} owning workspace and entry
 */
export function findSessionEntry(config, sessionId) {
  if (!config || !Array.isArray(config.workspaces)) return null
  if (typeof sessionId !== 'string' || sessionId === '') return null
  for (const workspace of config.workspaces) {
    if (!workspace || !Array.isArray(workspace.sessions)) continue
    const session = workspace.sessions.find((entry) => entry && entry.id === sessionId)
    if (session) return { workspace, session }
  }
  return null
}

/**
 * The outbox decision chain.
 *
 * 1. session not in the book        -> skip (wild sessions are never archived)
 * 2. `archive !== true`             -> skip
 * 3. archive, and report only when `reportTo` names a session
 *
 * @param {{workspaces: object[]}|null|undefined} config workspace book
 * @param {unknown} sessionId session whose turn ended
 * @returns {{action: 'skip', reason: string} | {action: 'archive', workspace: object, session: object, reportTo: string|null}}
 *   what to do for this turn
 */
export function decideOutboxAction(config, sessionId) {
  const hit = findSessionEntry(config, sessionId)
  if (!hit) return { action: 'skip', reason: 'session-not-registered' }
  if (hit.session.archive !== true) return { action: 'skip', reason: 'archive-disabled' }
  const raw = hit.session.reportTo
  const reportTo = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null
  return { action: 'archive', workspace: hit.workspace, session: hit.session, reportTo }
}

/**
 * Make one path segment safe on Windows while staying stable per session.
 *
 * Distinct sessions must never collide, so characters that Windows forbids are
 * replaced and the (already unique) session id is always appended.
 *
 * @param {string} name display name
 * @param {string} sessionId session identity
 * @returns {string} safe directory key
 */
export function sessionKeyOf(name, sessionId) {
  const safeName = sanitizeSegment(String(name ?? '').replace(/\s+/g, '-'))
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 40)
  const safeId = sanitizeSegment(String(sessionId ?? 'unknown'))
  return safeName ? `${safeName}__${safeId}` : safeId
}

/**
 * Format a timestamp as `yyyyMMdd-HHmmss` in local time.
 *
 * @param {Date} [date] moment to format
 * @returns {string} compact timestamp
 */
export function timestampKey(date = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0')
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('')
}

/**
 * Absolute path for one archived turn.
 *
 * @param {string} root outbox root directory
 * @param {{id: string, name: string}} workspace owning workspace
 * @param {{id: string, name: string}} session owning session entry
 * @param {number} turn turn sequence
 * @param {Date} [date] moment of the turn end
 * @returns {string} file path
 */
export function outboxFilePath(root, workspace, session, turn, date = new Date()) {
  return join(
    root,
    sessionKeyOf(workspace.name, workspace.id),
    sessionKeyOf(session.name, session.id),
    `${timestampKey(date)}-turn${turn}.md`,
  )
}

/**
 * Render the archived markdown document for one turn.
 *
 * @param {object} params document fields
 * @param {string} params.workspaceName workspace display name
 * @param {string} params.sessionName session display name
 * @param {string} params.sessionId session identity
 * @param {number} params.turn turn sequence
 * @param {string} params.text final assistant text
 * @param {string} [params.ts] ISO timestamp
 * @returns {string} markdown body
 */
export function renderOutboxDocument({ workspaceName, sessionName, sessionId, turn, text, ts }) {
  return [
    `# ${sessionName}`,
    '',
    `- workspace: ${workspaceName}`,
    `- session: ${sessionId}`,
    `- turn: ${turn}`,
    `- saved: ${ts ?? new Date().toISOString()}`,
    '',
    '---',
    '',
    text,
    '',
  ].join('\n')
}

/**
 * Write a file atomically (temp file + rename) and report the byte size.
 *
 * @param {string} file destination path
 * @param {string} content file content
 * @returns {number} bytes written
 */
export function writeFileAtomic(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, file)
  return Buffer.byteLength(content, 'utf8')
}

/**
 * Append one JSON line to the global index.
 *
 * @param {string} indexPath index file path
 * @param {object} entry index entry
 * @returns {void}
 */
export function appendIndex(indexPath, entry) {
  mkdirSync(dirname(indexPath), { recursive: true })
  appendFileSync(indexPath, JSON.stringify(entry) + '\n', 'utf8')
}

/**
 * Whether this session+turn was already archived (idempotency guard).
 *
 * Reads the index rather than listing the directory so a renamed timestamp
 * cannot cause a double write.
 *
 * @param {string} indexPath index file path
 * @param {string} sessionId session identity
 * @param {number} turn turn sequence
 * @returns {boolean} true when already archived
 */
export function isArchived(indexPath, sessionId, turn) {
  if (!existsSync(indexPath)) return false
  let raw
  try {
    raw = readFileSync(indexPath, 'utf8')
  } catch {
    return false
  }
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    try {
      const record = JSON.parse(line)
      if (record && record.sessionId === sessionId && record.turn === turn) return true
    } catch {
      // A torn last line must not block future writes.
    }
  }
  return false
}

/**
 * Prune the oldest archives for one session directory, keeping the newest
 * {@link OUTBOX_MAX_FILES_PER_SESSION} files.
 *
 * @param {string} sessionDir session archive directory
 * @returns {number} number of files removed
 */
export function pruneSessionDir(sessionDir) {
  if (!existsSync(sessionDir)) return 0
  let names
  try {
    names = readdirSync(sessionDir)
  } catch {
    return 0
  }
  const archives = names.filter((name) => name.endsWith('.md')).sort()
  if (archives.length <= OUTBOX_MAX_FILES_PER_SESSION) return 0
  const excess = archives.slice(0, archives.length - OUTBOX_MAX_FILES_PER_SESSION)
  let removed = 0
  for (const name of excess) {
    try {
      unlinkSync(join(sessionDir, name))
      removed += 1
    } catch {
      // Pruning is best-effort; never fail an archive because of it.
    }
  }
  return removed
}

/** Size of a written archive, for tests and diagnostics. */
export function fileSize(file) {
  return statSync(file).size
}
