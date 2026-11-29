/**
 * Outbox (落盘守卫) — the event-wired half.
 *
 * Subscribes to `session/event` and, on every `turn/end`, archives that
 * session's final assistant text to a per-session file. No polling: the host
 * pushes the event, we decide, we write.
 *
 * Multi-session safety:
 *  - the target session is taken ONLY from the event's own session object;
 *  - each session writes into its own directory derived from
 *    `<workspace name>__<workspace id>/<session name>__<session id>`, so two
 *    concurrent sessions can never collide or overwrite each other;
 *  - an optional report goes to that session's own `reportTo`, never to a
 *    global/supervisor session.
 *
 * @module gui-dispatch/outbox
 */
import { join } from 'node:path'
import {
  decideOutboxAction,
  outboxFilePath,
  renderOutboxDocument,
  writeFileAtomic,
  appendIndex,
  isArchived,
  pruneSessionDir,
  fileSize,
} from './outbox-core.js'

/**
 * Install the outbox subscription.
 *
 * @param {object} deps wiring supplied by the plugin entry
 * @param {any} deps.ctx Cordis context (for `ctx.on` and `ctx.effect`)
 * @param {() => {workspaces: object[]}} deps.getConfig live workspace book
 * @param {string} deps.root outbox root directory
 * @param {(session: any) => string} deps.readFinalText final assistant text reader
 * @param {(params: object) => Promise<void>} [deps.notify] announcement sink
 * @param {(message: string, detail?: unknown) => void} [deps.log] diagnostic logger
 * @returns {() => void} disposer (also registered as an effect by the caller)
 */
export function installOutbox({ ctx, getConfig, root, readFinalText, notify, log }) {
  const indexPath = join(root, 'index.jsonl')
  /** @type {(message: string, detail?: unknown) => void} */
  const say = typeof log === 'function' ? log : () => {}

  /**
   * Archive one finished turn.
   *
   * @param {any} session live session the event belongs to
   * @param {{type?: string, seq?: number}} event the session event
   * @returns {Promise<void>} archive completion (never rejects)
   */
  async function archiveTurn(session, event) {
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '') return

    const decision = decideOutboxAction(getConfig(), sessionId)
    if (decision.action === 'skip') {
      // Wild sessions and archive-disabled sessions produce nothing at all.
      return
    }

    const turn = typeof event?.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0
    // Idempotency: the same session+turn is archived exactly once.
    if (isArchived(indexPath, sessionId, turn)) {
      say('outbox: already archived', { sessionId, turn })
      return
    }

    const text = readFinalText(session)
    if (typeof text !== 'string' || text.trim() === '') {
      // Nothing to preserve; do not create empty files or false reports.
      say('outbox: empty final text, skipped', { sessionId, turn })
      return
    }

    const file = outboxFilePath(root, decision.workspace, decision.session, turn)
    const document = renderOutboxDocument({
      workspaceName: decision.workspace.name,
      sessionName: decision.session.name,
      sessionId,
      turn,
      text,
    })
    const bytes = writeFileAtomic(file, document)

    appendIndex(indexPath, {
      ts: new Date().toISOString(),
      sessionId,
      workspace: decision.workspace.name,
      workspaceId: decision.workspace.id,
      sessionName: decision.session.name,
      turn,
      path: file,
      bytes,
    })

    try {
      pruneSessionDir(join(root, ...relativeSegments(root, file)))
    } catch {
      // Pruning is housekeeping only.
    }

    say('outbox: archived', { sessionId, turn, bytes, file })

    // Announce only when this session has its own reporter; never a global one.
    if (decision.reportTo && typeof notify === 'function') {
      try {
        await notify({
          reportTo: decision.reportTo,
          sessionId,
          sessionName: decision.session.name,
          workspaceName: decision.workspace.name,
          turn,
          path: file,
          bytes: fileSize(file),
          text,
        })
      } catch (error) {
        say('outbox: notify failed (ignored)', String(error?.message ?? error))
      }
    }
  }

  // A context without an event bus (unit tests, minimal harness) simply has no
  // outbox: degrade to a no-op instead of throwing during plugin apply.
  if (typeof ctx.on !== 'function') {
    say('outbox: ctx.on unavailable, disabled')
    return () => {}
  }

  const dispose = ctx.on('session/event', (session, event) => {
    if (!event || event.type !== 'turn/end') return
    // Fire-and-forget: a slow disk must never stall the host's event pump.
    archiveTurn(session, event).catch((error) => {
      say('outbox: archive failed (ignored)', String(error?.message ?? error))
    })
  })

  return typeof dispose === 'function' ? dispose : () => {}
}

/**
 * Segments of `file` below `root`, for rebuilding the session directory.
 *
 * @param {string} root outbox root
 * @param {string} file archive file path
 * @returns {string[]} `[workspaceDir, sessionDir]`
 */
function relativeSegments(root, file) {
  const normalizedRoot = root.replace(/[\\/]+$/, '')
  const rest = file.slice(normalizedRoot.length + 1)
  const parts = rest.split(/[\\/]/)
  return parts.slice(0, Math.max(0, parts.length - 1))
}
