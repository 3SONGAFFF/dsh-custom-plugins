/**
 * 汇报缓冲区 — level 1 (persistent): append-only jsonl queue.
 *
 * The in-memory queue lost everything on reload, which the audit called out:
 * "重载后队列直接没了，那就还是丢". So the queue of record is a jsonl file:
 *
 *   {"type":"enqueue","item":{...},"at":123}   a report waiting to be delivered
 *   {"type":"drop","item":{...},"at":123}      a report dropped for overflow
 *   {"type":"ack","id":"..."}                  a report successfully delivered
 *
 * Recovery replays the file: enqueue adds, ack removes. **A report is only
 * removed when it has actually been delivered** — that is the whole point.
 *
 * The file is compacted (atomically rewritten, keeping only live entries) once
 * the dead-line ratio gets high, so it cannot grow forever.
 *
 * @module gui-dispatch/report-buffer-persist
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DEFAULT_REPORT_BUFFER } from './core.js'

/** Rewrite the file once dead lines outnumber live ones by this factor. */
const COMPACT_FACTOR = 2

/**
 * @typedef {{
 *   file: string,
 *   queue: any[],
 *   maxLength: number,
 *   lines: number,
 *   deadLines: number,
 *   seq: number,
 * }} PersistentBuffer
 */

/**
 * Create (or open) a persistent queue.
 *
 * @param {{file: string, maxLength?: number}} params wiring
 * @returns {PersistentBuffer} buffer handle
 */
export function createPersistentBuffer(params) {
  mkdirSync(dirname(params.file), { recursive: true })
  const requested = Number(params.maxLength)
  const maxLength = Number.isFinite(requested)
    ? Math.max(1, Math.floor(requested))
    : DEFAULT_REPORT_BUFFER.maxLength
  return { file: params.file, queue: [], maxLength, lines: 0, deadLines: 0, seq: 0 }
}

/**
 * Append one record to the file.
 *
 * @param {PersistentBuffer} buf buffer
 * @param {any} record record to append
 * @returns {void}
 */
function append(buf, record) {
  appendFileSync(buf.file, JSON.stringify(record) + '\n', 'utf8')
  buf.lines += 1
}

/**
 * Replay the file into memory, skipping torn/corrupt lines.
 *
 * A half-written line at crash time must not poison the whole queue.
 *
 * @param {PersistentBuffer} buf buffer
 * @returns {any[]} recovered live entries (oldest completion first)
 */
export function recoverPersistent(buf) {
  if (!existsSync(buf.file)) {
    buf.queue = []
    return []
  }

  const raw = readFileSync(buf.file, 'utf8')
  /** @type {Map<string, any>} */
  const live = new Map()
  let lines = 0

  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    lines += 1
    let record
    try {
      record = JSON.parse(line)
    } catch {
      // 崩溃时写了一半的行：跳过，不影响其余条目。
      continue
    }
    if (!record || typeof record !== 'object') continue

    if (record.type === 'enqueue' && record.item && typeof record.item.id === 'string') {
      live.set(record.item.id, record.item)
    } else if (record.type === 'ack' && typeof record.id === 'string') {
      live.delete(record.id)
    } else if (record.type === 'drop') {
      // drop 记录只是审计，不需要从 live 里删（它本来就没进去）
    }
  }

  let recovered = sortByCompletion([...live.values()])
  // 恢复时也要遵守上限：文件可能来自旧配置，maxLength 变小了就要裁剪，
  // 同样保新弃旧。
  if (recovered.length > buf.maxLength) {
    recovered = recovered.slice(recovered.length - buf.maxLength)
  }
  buf.queue = recovered
  buf.lines = lines
  buf.deadLines = Math.max(0, lines - buf.queue.length)
  return buf.queue.slice()
}

/**
 * Order by completion time, then by insertion sequence.
 *
 * @param {any[]} items entries
 * @returns {any[]} sorted copy
 */
function sortByCompletion(items) {
  return items.slice().sort((a, b) => {
    const byTime = (a.finishedAt ?? 0) - (b.finishedAt ?? 0)
    if (byTime !== 0) return byTime
    return (a.seq ?? 0) - (b.seq ?? 0)
  })
}

/**
 * Current queue length.
 *
 * @param {PersistentBuffer} buf buffer
 * @returns {number} size
 */
export function persistentSize(buf) {
  return buf.queue.length
}

/**
 * Look at the next report without removing it.
 *
 * @param {PersistentBuffer} buf buffer
 * @returns {any|null} head
 */
export function peekPersistent(buf) {
  return buf.queue[0] ?? null
}

/**
 * Enqueue one report; writes to disk BEFORE returning.
 *
 * @param {PersistentBuffer} buf buffer
 * @param {any} report payload
 * @returns {{accepted: boolean, dropped: any|null}} outcome
 */
export function enqueuePersistent(buf, report) {
  buf.seq += 1
  const item = {
    ...report,
    id: report.id ?? randomUUID(),
    enqueuedAt: Date.now(),
    attempts: 0,
    seq: buf.seq,
  }

  let dropped = null
  if (buf.queue.length >= buf.maxLength) {
    // 保新弃旧；被丢弃的也要落盘，审计不能只活在内存里。
    const oldest = buf.queue.shift()
    if (oldest) {
      dropped = oldest
      append(buf, { type: 'drop', item: oldest, at: Date.now(), reason: 'overflow' })
    }
  }

  buf.queue.push(item)
  buf.queue = sortByCompletion(buf.queue)
  append(buf, { type: 'enqueue', item, at: Date.now() })

  maybeCompact(buf)
  return { accepted: true, dropped }
}

/**
 * Acknowledge delivery: the report is removed permanently.
 *
 * **Only call this after the report actually reached the recipient.**
 *
 * @param {PersistentBuffer} buf buffer
 * @param {any} item delivered entry
 * @returns {boolean} whether it was present
 */
export function ackPersistent(buf, item) {
  if (!item || typeof item.id !== 'string') return false
  const index = buf.queue.findIndex((x) => x.id === item.id)
  if (index < 0) return false

  buf.queue.splice(index, 1)
  append(buf, { type: 'ack', id: item.id, at: Date.now() })
  buf.deadLines += 1
  maybeCompact(buf)
  return true
}

/**
 * Atomically rewrite the file keeping only live entries.
 *
 * @param {PersistentBuffer} buf buffer
 * @returns {void}
 */
export function compactPersistent(buf) {
  const tmp = buf.file + '.tmp'
  const lines = buf.queue.map((item) => JSON.stringify({ type: 'enqueue', item, at: Date.now() }))
  writeFileSync(tmp, lines.length > 0 ? lines.join('\n') + '\n' : '', 'utf8')
  renameSync(tmp, buf.file)
  buf.lines = buf.queue.length
  buf.deadLines = 0
}

/**
 * Compact only when dead lines dominate, so we are not rewriting on every ack.
 *
 * @param {PersistentBuffer} buf buffer
 * @returns {void}
 */
function maybeCompact(buf) {
  if (buf.deadLines <= Math.max(16, buf.queue.length * COMPACT_FACTOR)) return
  try {
    compactPersistent(buf)
  } catch {
    // 压缩失败不影响队列正确性，下次再试。
  }
}
