/**
 * Audit trail reader —— tail-only, bounded.
 *
 * The audit file grows forever (with rotation). The cockpit panel needs the last
 * few dozen lines, so this reads BACKWARDS from the end in fixed chunks and never
 * loads the whole file — a 50 MB log costs the same as a 5 KB one.
 *
 * Decoding: chunks are collected as Buffers and concatenated BEFORE decoding, so
 * a multi-byte UTF-8 character split across a chunk boundary is still decoded
 * correctly. Decoding each chunk separately would corrupt it.
 *
 * @module gui-dispatch/audit-reader
 */

import { closeSync, openSync, readSync, statSync } from 'node:fs'

/** Bytes per backwards read. */
const CHUNK_BYTES = 8 * 1024

/** Hard ceiling on returned lines, regardless of what the caller asks for. */
export const MAX_TAIL_LINES = 500

/**
 * Read the last `limit` JSON records from a JSONL audit file.
 *
 * Returns lines in chronological order (oldest first), which is what a UI list
 * wants to render top-to-bottom. Unparseable lines are skipped rather than
 * failing the whole read — a torn tail write must not blank the panel.
 *
 * @param {string} file audit file path
 * @param {number} [limit] how many records to return
 * @returns {object[]} parsed records, oldest first
 */
export function readAuditTail(file, limit = 50) {
  const want = clampLimit(limit)
  const raw = readTailLines(file, want)
  const out = []
  for (const line of raw) {
    const text = line.trim()
    if (text === '') continue
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') out.push(parsed)
    } catch {
      // Skip torn / hand-edited lines; they must not break the panel.
    }
  }
  return out
}

/**
 * Collect the last `want` non-empty lines of a file without loading it whole.
 *
 * @param {string} file file path
 * @param {number} want line count
 * @returns {string[]} lines, oldest first
 */
function readTailLines(file, want) {
  let size
  try {
    size = statSync(file).size
  } catch {
    return []
  }
  if (size === 0) return []

  let fd
  try {
    fd = openSync(file, 'r')
    /** @type {Buffer[]} */
    const chunks = []
    let pos = size
    let newlines = 0
    let reachedStart = false

    // Read backwards until we have enough line breaks (or hit the file start).
    while (pos > 0 && newlines <= want) {
      const len = Math.min(CHUNK_BYTES, pos)
      pos -= len
      const buf = Buffer.alloc(len)
      readSync(fd, buf, 0, len, pos)
      chunks.unshift(buf)
      for (const byte of buf) {
        if (byte === 10) newlines += 1
      }
      if (pos === 0) reachedStart = true
    }

    // Decode once, after concatenation, so multi-byte chars survive.
    const text = Buffer.concat(chunks).toString('utf8')
    const lines = text.split('\n')

    // If we did not reach the start, the first line is a fragment — drop it.
    if (!reachedStart && lines.length > 0) lines.shift()

    const nonEmpty = lines.filter((l) => l.trim() !== '')
    return nonEmpty.slice(Math.max(0, nonEmpty.length - want))
  } catch {
    return []
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
}

/**
 * Clamp a caller-supplied limit into a sane range.
 *
 * @param {unknown} value candidate limit
 * @returns {number} safe limit
 */
function clampLimit(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 50
  return Math.min(MAX_TAIL_LINES, Math.floor(n))
}

/**
 * Parse a `turn=N tools=M` audit flag.
 *
 * @param {unknown} flag raw flag string
 * @returns {number|null} turn number when present
 */
export function turnFromFlag(flag) {
  if (typeof flag !== 'string') return null
  const m = /(?:^|\s)turn=(\d+)/.exec(flag)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) ? n : null
}

/**
 * Filter audit records down to suppressed reports inside a time window.
 *
 * @param {object[]} records audit records (any order)
 * @param {number} minutes window size in minutes
 * @param {number} [now] epoch ms, injectable for tests
 * @returns {{count: number, items: Array<{ts: string, sessionId: string, turn: number|null, reason: string}>}} filtered
 */
export function filterSuppressed(records, minutes, now = Date.now()) {
  const windowMs = Math.max(1, Number(minutes) || 10) * 60 * 1000
  const floor = now - windowMs
  const items = []

  for (const record of records) {
    if (!record || record.action !== 'report-suppressed') continue
    const at = Date.parse(String(record.ts ?? ''))
    if (!Number.isFinite(at) || at < floor) continue
    items.push({
      ts: String(record.ts ?? ''),
      sessionId: String(record.target ?? ''),
      turn: turnFromFlag(record.flag),
      reason: String(record.status ?? 'suppressed'),
    })
  }

  items.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
  return { count: items.length, items }
}
