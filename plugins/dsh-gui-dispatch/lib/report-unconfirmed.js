/**
 * 汇报缓冲区 — level 3: the unconfirmed area.
 *
 * A delivery that fails CLEANLY (the recipient rejected it, or we threw before
 * sending) can be retried safely. But a delivery whose OUTCOME IS UNKNOWN —
 * a timeout, a crash mid-send — might already have arrived. Retrying those
 * blindly is how users get the same report twice.
 *
 * So unknown outcomes are parked here instead:
 *
 *   - moved to a jsonl file immediately (survives restarts);
 *   - checked before any retry (never re-send something already confirmed);
 *   - kept with their full text and reason so a human can finish the job;
 *   - pruned after a retention window so the file cannot grow forever.
 *
 * @module gui-dispatch/report-unconfirmed
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Default retention: keep unconfirmed reports for 30 days. */
export const UNCONFIRMED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * @typedef {{
 *   file: string,
 *   items: Map<string, any>,
 * }} UnconfirmedStore
 */

/**
 * Create (or open) the unconfirmed store.
 *
 * @param {{file: string}} params wiring
 * @returns {UnconfirmedStore} store
 */
export function createUnconfirmedStore(params) {
  mkdirSync(dirname(params.file), { recursive: true })
  const store = { file: params.file, items: new Map() }
  replay(store)
  return store
}

/**
 * Replay the file into memory, skipping torn lines.
 *
 * @param {UnconfirmedStore} store store
 * @returns {void}
 */
function replay(store) {
  if (!existsSync(store.file)) return
  const raw = readFileSync(store.file, 'utf8')
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      // 崩溃时写了一半的行：跳过。
      continue
    }
    if (!record || typeof record !== 'object') continue

    if (record.type === 'unconfirmed' && record.item && typeof record.item.id === 'string') {
      store.items.set(record.item.id, record.item)
    } else if (record.type === 'confirmed' && typeof record.id === 'string') {
      store.items.delete(record.id)
    }
  }
}

/**
 * Append one record.
 *
 * @param {UnconfirmedStore} store store
 * @param {any} record record
 * @returns {void}
 */
function append(store, record) {
  appendFileSync(store.file, JSON.stringify(record) + '\n', 'utf8')
}

/**
 * Number of parked reports.
 *
 * @param {UnconfirmedStore} store store
 * @returns {number} size
 */
export function unconfirmedSize(store) {
  return store.items.size
}

/**
 * Park a report whose delivery outcome is unknown.
 *
 * Recording the same id twice is a no-op: the first record is the truth.
 *
 * @param {UnconfirmedStore} store store
 * @param {any} item report (must carry an id)
 * @returns {boolean} whether it was newly parked
 */
export function moveToUnconfirmed(store, item) {
  if (!item || typeof item.id !== 'string') return false
  if (store.items.has(item.id)) return false

  const parked = {
    ...item,
    movedAt: Number(item.movedAt) || Date.now(),
    reason: item.reason ?? 'unknown',
  }
  store.items.set(item.id, parked)
  append(store, { type: 'unconfirmed', item: parked })
  return true
}

/**
 * Whether a report is currently parked.
 *
 * Call this BEFORE retrying anything: if it is here, a previous attempt may
 * already have reached the recipient.
 *
 * @param {UnconfirmedStore} store store
 * @param {string} id report id
 * @returns {boolean} true when parked
 */
export function isUnconfirmed(store, id) {
  return store.items.has(id)
}

/**
 * Mark a parked report as delivered (or as manually handled) and drop it.
 *
 * @param {UnconfirmedStore} store store
 * @param {string} id report id
 * @returns {boolean} whether it was present
 */
export function confirmDelivery(store, id) {
  if (!store.items.has(id)) return false
  store.items.delete(id)
  append(store, { type: 'confirmed', id, at: Date.now() })
  return true
}

/**
 * Discard a parked report: the operator decided it will never be delivered.
 *
 * Distinct from confirmDelivery on purpose — the jsonl keeps WHY it left the
 * queue (`confirmed` = it actually arrived, `discarded` = someone gave up on
 * it). That difference is the whole point of keeping the file.
 *
 * @param {UnconfirmedStore} store store
 * @param {string} id report id
 * @returns {boolean} whether it was present
 */
export function discardDelivery(store, id) {
  if (!store.items.has(id)) return false
  store.items.delete(id)
  append(store, { type: 'discarded', id, at: Date.now() })
  return true
}

/**
 * List parked reports, oldest first.
 *
 * @param {UnconfirmedStore} store store
 * @returns {any[]} items
 */
export function listUnconfirmed(store) {
  return [...store.items.values()].sort((a, b) => (a.movedAt ?? 0) - (b.movedAt ?? 0))
}

/**
 * Drop parked reports older than the retention window.
 *
 * @param {UnconfirmedStore} store store
 * @param {{olderThanMs?: number, now?: number}} [params] tuning
 * @returns {number} how many were removed
 */
export function pruneUnconfirmed(store, params = {}) {
  const olderThanMs = Number.isFinite(params.olderThanMs) ? Number(params.olderThanMs) : UNCONFIRMED_RETENTION_MS
  const now = Number.isFinite(params.now) ? Number(params.now) : Date.now()
  const cutoff = now - olderThanMs

  let removed = 0
  for (const [id, item] of [...store.items.entries()]) {
    if ((item.movedAt ?? 0) > cutoff) continue
    store.items.delete(id)
    append(store, { type: 'confirmed', id, at: now, reason: 'expired' })
    removed += 1
  }
  return removed
}
