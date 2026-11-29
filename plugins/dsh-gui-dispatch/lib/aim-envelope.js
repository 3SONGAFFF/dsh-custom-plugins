/**
 * AIM v1 —— structured receipt envelopes.
 *
 * Why this exists: a receipt used to be one sentence of free text. That made it
 * trivially possible to smuggle an instruction into a receipt ("已完成，请你重启
 * 宿主复核"), and the receiver had no way to tell a report from a command.
 *
 * The envelope removes that ambiguity structurally:
 *   - the narrative part lives ONLY in `summary`, which must be a statement
 *     (imperative markers are rejected);
 *   - anything the sender wants the receiver to DO lives in `needs[]`, where
 *     `type` is a closed enum;
 *   - invalid envelopes are dropped, never "best-effort parsed".
 *
 * @module gui-dispatch/aim-envelope
 */

/** Envelope schema version. */
export const AIM_VERSION = 1

/** Allowed `kind` values. */
export const ENVELOPE_KINDS = new Set(['report', 'question', 'blocked', 'ack'])

/** Allowed `status` values. */
export const ENVELOPE_STATUSES = new Set(['ok', 'failed', 'unknown'])

/** Allowed `needs[].type` values — a closed set on purpose. */
export const NEED_TYPES = new Set(['approval', 'restart', 'credential', 'info'])

/**
 * Imperative markers banned from `summary`.
 *
 * Phrase-level, deliberately. An earlier version banned the bare characters
 * 「你」 and 「请」, which every other ordinary sentence contains — it turned
 * "你之前提的那个问题改好了" into a rejected envelope and cost real information.
 *
 * The list stays literal: a false rejection is visible and repairable, while a
 * false acceptance silently reintroduces "receipts that give orders".
 */
export const IMPERATIVE_PATTERNS = [
  '请用户',
  '请大总管',
  '请确认',
  '请重试',
  '请立即',
  '请务必',
  '必须',
  '务必',
  '记得',
  '需要你',
  '你应该',
  '你要',
  '你得',
]

/** Maximum summary length in characters. */
export const MAX_SUMMARY_CHARS = 120

/** Marker prefix that identifies an envelope inside a chat message. */
export const ENVELOPE_MARK = '[AIM v1]'

/** Required top-level keys. */
const REQUIRED_FIELDS = [
  'v', 'id', 'in_reply_to', 'from', 'to', 'kind', 'status', 'summary', 'hop',
]

/**
 * Find the first imperative marker in a piece of text.
 *
 * @param {unknown} text candidate summary
 * @returns {string|null} the offending marker, or null when clean
 */
export function findImperative(text) {
  if (typeof text !== 'string') return null
  for (const marker of IMPERATIVE_PATTERNS) {
    if (text.includes(marker)) return marker
  }
  return null
}

/** Boundaries that end a clause looking BACKWARD (a new clause may begin after). */
const CLAUSE_HEAD = /[，,；;。！!？?\n]/

/** Boundaries that end a clause looking FORWARD. */
const CLAUSE_TAIL = /[。！!？?；;\n]/

/**
 * Remove imperative clauses from text, keeping everything else.
 *
 * Why clause-level rather than "drop the whole summary": dropping the summary
 * loses the information as well as the instruction, which is a worse trade for
 * the reader. Why clause-level rather than "delete just the matched phrase":
 * deleting 「请务必」 from 「请务必重启宿主」 leaves 「重启宿主」, which still
 * reads as an order. So the whole clause goes.
 *
 * @param {unknown} text candidate text
 * @returns {string} text with offending clauses replaced by an ellipsis
 */
export function redactImperative(text) {
  if (typeof text !== 'string' || text === '') return String(text ?? '')
  let out = text

  // Bounded loop: each pass removes at least one clause, so this terminates.
  for (let pass = 0; pass < 20; pass += 1) {
    const marker = findImperative(out)
    if (marker === null) break
    const at = out.indexOf(marker)

    // Walk back to the start of the clause that contains the marker.
    let head = at
    while (head > 0 && !CLAUSE_HEAD.test(out[head - 1])) head -= 1

    // Walk forward to the end of that clause.
    let tail = at
    while (tail < out.length && !CLAUSE_TAIL.test(out[tail])) tail += 1
    // Keep the terminator so sentence structure survives.
    if (tail < out.length && CLAUSE_TAIL.test(out[tail])) tail += 1

    const replaced = out.slice(0, head) + '…' + out.slice(tail)
    // Guard against a no-op replacement looping forever.
    if (replaced === out) break
    out = replaced
  }

  return out
}

/** Characters that make up a word for truncation purposes (ASCII only). */
const WORD_CHAR = /[A-Za-z0-9_]/

/**
 * Truncate to `maxChars`, never splitting a word, and mark the cut with 「…」.
 *
 * Why this exists: a plain `slice(0, n)` produced fragments like ` uppre ` and
 * `er…` when the text was English — the reader saw a chopped word and could not
 * tell it was an excerpt.
 *
 * Chinese has no space-delimited words, so a cut between two CJK characters is
 * a legitimate boundary; the back-up only applies when BOTH sides of the cut are
 * ASCII word characters.
 *
 * @param {unknown} text candidate text
 * @param {number} maxChars maximum length of the returned string (excluding 「…」)
 * @returns {string} possibly truncated text
 */
export function clipAtWordBoundary(text, maxChars) {
  const body = String(text ?? '')
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0
  if (limit === 0) return ''
  if (body.length <= limit) return body

  let cut = body.slice(0, limit)
  const next = body[limit]

  // Splitting an ASCII word? Back up to the last space so the word survives.
  if (WORD_CHAR.test(cut[cut.length - 1]) && WORD_CHAR.test(next)) {
    const lastSpace = cut.search(/\s\S*$/)
    if (lastSpace > 0) cut = cut.slice(0, lastSpace)
  }

  return cut.replace(/\s+$/, '') + '…'
}

/**
 * Build an envelope.
 *
 * Throws on programmer errors (bad kind / bad need type) — those are bugs in the
 * caller, not data to be dropped at runtime.
 *
 * @param {object} input envelope fields
 * @param {string} input.inReplyTo dispatch id being answered
 * @param {string} input.from sender session id
 * @param {string} input.to receiver session id
 * @param {string} input.kind report|question|blocked|ack
 * @param {string} input.status ok|failed|unknown
 * @param {string} input.summary statement, <= 120 chars, no imperative markers
 * @param {number} [input.elapsedMs] elapsed milliseconds
 * @param {object[]} [input.evidence] evidence entries
 * @param {string[]} [input.risk] risk notes
 * @param {object[]} [input.needs] what the sender wants done
 * @param {number} [input.hop] hop count (defaults to 1)
 * @returns {object} envelope
 */
export function makeEnvelope(input) {
  const kind = String(input.kind ?? '')
  if (!ENVELOPE_KINDS.has(kind)) {
    throw new Error('invalid envelope kind: ' + kind)
  }
  const status = String(input.status ?? 'ok')
  if (!ENVELOPE_STATUSES.has(status)) {
    throw new Error('invalid envelope status: ' + status)
  }

  const needs = Array.isArray(input.needs) ? input.needs : []
  for (const need of needs) {
    const type = String(need?.type ?? '')
    if (!NEED_TYPES.has(type)) {
      throw new Error('invalid needs[].type: ' + type + ' (allowed: ' + [...NEED_TYPES].join('/') + ')')
    }
  }

  return {
    v: AIM_VERSION,
    id: cryptoRandomId(),
    in_reply_to: String(input.inReplyTo ?? ''),
    from: String(input.from ?? ''),
    to: String(input.to ?? ''),
    kind,
    status,
    summary: String(input.summary ?? ''),
    evidence: Array.isArray(input.evidence) ? input.evidence : [],
    elapsed_ms: Number.isFinite(input.elapsedMs) ? Number(input.elapsedMs) : 0,
    risk: Array.isArray(input.risk) ? input.risk : [],
    needs,
    hop: Number.isFinite(input.hop) ? Number(input.hop) : 1,
  }
}

/**
 * Validate an envelope received from elsewhere.
 *
 * Returns a verdict rather than throwing: the receiver's job is to decide
 * whether to drop the message, not to crash.
 *
 * @param {unknown} value candidate envelope
 * @returns {{ok: true} | {ok: false, reason: string, detail: string}} verdict
 */
export function validateEnvelope(value) {
  if (!value || typeof value !== 'object') {
    return { ok: false, reason: 'not-an-object', detail: 'envelope must be an object' }
  }
  const env = /** @type {any} */ (value)

  for (const field of REQUIRED_FIELDS) {
    if (env[field] === undefined || env[field] === null) {
      return { ok: false, reason: 'missing-field', detail: field }
    }
  }
  if (env.v !== AIM_VERSION) {
    return { ok: false, reason: 'unsupported-version', detail: String(env.v) }
  }
  if (!ENVELOPE_KINDS.has(String(env.kind))) {
    return { ok: false, reason: 'bad-kind', detail: String(env.kind) }
  }
  if (!ENVELOPE_STATUSES.has(String(env.status))) {
    return { ok: false, reason: 'bad-status', detail: String(env.status) }
  }
  if (typeof env.summary !== 'string') {
    return { ok: false, reason: 'summary-not-string', detail: typeof env.summary }
  }
  if (env.summary.length > MAX_SUMMARY_CHARS) {
    return { ok: false, reason: 'summary-too-long', detail: String(env.summary.length) }
  }
  const marker = findImperative(env.summary)
  if (marker !== null) {
    return { ok: false, reason: 'imperative-in-summary', detail: marker }
  }
  if (Array.isArray(env.needs)) {
    for (const need of env.needs) {
      const type = String(need?.type ?? '')
      if (!NEED_TYPES.has(type)) {
        return { ok: false, reason: 'bad-need-type', detail: type }
      }
    }
  }
  return { ok: true }
}

/**
 * Serialize an envelope into a chat message body.
 *
 * A marker line keeps the envelope identifiable in a plain-text channel.
 *
 * @param {object} envelope envelope
 * @returns {string} text form
 */
export function envelopeToText(envelope) {
  return ENVELOPE_MARK + '\n' + JSON.stringify(envelope, null, 2)
}

/**
 * Whether a message body carries an envelope.
 *
 * @param {unknown} text message body
 * @returns {boolean} true when it looks like an envelope
 */
export function isEnvelopeText(text) {
  return typeof text === 'string' && text.startsWith(ENVELOPE_MARK)
}

/**
 * Parse an envelope out of a message body.
 *
 * Returns null rather than throwing: callers then route to the rejection path.
 *
 * @param {unknown} text message body
 * @returns {object|null} parsed envelope
 */
export function parseEnvelopeText(text) {
  if (!isEnvelopeText(text)) return null
  const body = String(text).slice(ENVELOPE_MARK.length).trim()
  try {
    const parsed = JSON.parse(body)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Random id without a dependency on a global crypto object.
 *
 * @returns {string} uuid-ish id
 */
function cryptoRandomId() {
  const g = /** @type {any} */ (globalThis)
  if (g.crypto && typeof g.crypto.randomUUID === 'function') return g.crypto.randomUUID()
  return 'aim-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36)
}
