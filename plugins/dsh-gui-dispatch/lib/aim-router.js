/**
 * AIM v1 —— receiver-side routing.
 *
 * The whole point of the envelope is that the receiver decides what to do based
 * on `kind`, never on prose. A `report` is archived and NOTHING else happens;
 * only `question` / `blocked` raise a prompt; `ack` just confirms.
 *
 * Invalid envelopes are rejected outright — never "best-effort parsed" — and the
 * caller records a `receipt-rejected` audit line.
 *
 * @module gui-dispatch/aim-router
 */

import { validateEnvelope } from './aim-envelope.js'

/**
 * Action taken for each envelope kind.
 *
 * Kept as an explicit table so that adding a kind forces a conscious decision
 * here instead of silently inheriting "notify".
 */
export const ACTION_FOR_KIND = {
  report: 'archive-only',
  question: 'ask',
  blocked: 'alert',
  ack: 'confirm',
}

/**
 * Notification priority per action (higher wins when several land together).
 */
const PRIORITY_FOR_ACTION = {
  'archive-only': 0,
  confirm: 10,
  ask: 20,
  alert: 30,
}

/**
 * Route one envelope.
 *
 * @param {unknown} envelope candidate envelope
 * @returns {{
 *   ok: boolean,
 *   rejected: boolean,
 *   reason?: string,
 *   detail?: string,
 *   action?: string,
 *   notify?: boolean,
 *   priority?: number,
 *   kind?: string,
 *   summary?: string,
 *   needs?: object[],
 * }} routing verdict
 */
export function routeEnvelope(envelope) {
  const verdict = validateEnvelope(envelope)
  if (verdict.ok !== true) {
    // Rejection is terminal: the message is dropped and an audit line written.
    // Deliberately does not notify — a malformed message must not become a
    // prompt, or the envelope would be a way to bypass the "no instructions"
    // rule by being broken on purpose.
    return {
      ok: false,
      rejected: true,
      reason: String(verdict.reason ?? 'invalid'),
      detail: String(verdict.detail ?? ''),
      notify: false,
    }
  }

  const env = /** @type {any} */ (envelope)
  const kind = String(env.kind)
  const action = ACTION_FOR_KIND[kind] ?? 'archive-only'

  return {
    ok: true,
    rejected: false,
    action,
    notify: action !== 'archive-only' && action !== 'confirm',
    priority: PRIORITY_FOR_ACTION[action] ?? 0,
    kind,
    summary: String(env.summary ?? ''),
    needs: Array.isArray(env.needs) ? env.needs : [],
  }
}
