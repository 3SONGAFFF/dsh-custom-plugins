/**
 * Session avatar resolution —— read a local image into a data URI.
 *
 * Why the SERVER reads the file: the browser half of the plugin has no local
 * filesystem access. Resolving here keeps the client a pure renderer.
 *
 * Everything is best-effort and silent on failure: an avatar is decoration, so a
 * missing file, a huge file, or a video someone renamed to .png must never break
 * the session projection that drives the whole page.
 *
 * @module gui-dispatch/avatar
 */

import { readFileSync, statSync } from 'node:fs'
import { extname, isAbsolute, resolve } from 'node:path'

/** Largest avatar we will inline. Above this the data URI bloats every payload. */
export const MAX_AVATAR_BYTES = 512 * 1024

/** Extension → MIME. Deliberately a short allow-list. */
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

/**
 * Resolve an avatar path into a data URI.
 *
 * @param {unknown} raw configured avatar (relative or absolute path)
 * @param {string} baseDir directory relative paths resolve against
 * @returns {string|undefined} data URI, or undefined when unusable
 */
export function resolveAvatarDataUri(raw, baseDir) {
  if (typeof raw !== 'string') return undefined
  const path = raw.trim()
  if (path === '') return undefined

  const ext = extname(path).toLowerCase()
  const mime = MIME_BY_EXT[ext]
  if (!mime) return undefined

  const abs = isAbsolute(path) ? path : resolve(baseDir, path)
  try {
    const stat = statSync(abs)
    if (!stat.isFile()) return undefined
    if (stat.size > MAX_AVATAR_BYTES) return undefined
    if (stat.size === 0) return undefined
    const bytes = readFileSync(abs)
    return 'data:' + mime + ';base64,' + bytes.toString('base64')
  } catch {
    // Missing / unreadable / permission denied: no avatar, no noise.
    return undefined
  }
}
