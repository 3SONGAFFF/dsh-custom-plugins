/**
 * Build identity — which code is actually running.
 *
 * A stale bundle looks exactly like a logic bug ("my fix did nothing"), so the
 * settings page shows what is live. Everything here is best-effort: a missing
 * git checkout or an unreadable package.json must never break the plugin.
 *
 * @module gui-dispatch/build-info
 */
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

/** Absolute path of this package root (two levels up from lib/). */
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Absolute path of the plugin entry file. */
const ENTRY_FILE = join(PACKAGE_ROOT, 'lib', 'index.js')

/**
 * Read the package version, tolerating a broken package.json.
 *
 * @returns {string} semver or 'unknown'
 */
function readVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Short git commit of the working tree, or null when git is unavailable.
 *
 * @returns {string|null} abbreviated hash
 */
function readCommit() {
  try {
    const out = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const trimmed = out.trim()
    return trimmed === '' ? null : trimmed
  } catch {
    return null
  }
}

/**
 * Last modification time of the plugin entry file — a proxy for "build time".
 *
 * @returns {string|null} ISO timestamp
 */
function readBuiltAt() {
  try {
    return statSync(ENTRY_FILE).mtime.toISOString()
  } catch {
    return null
  }
}

/**
 * Describe the running code.
 *
 * @returns {{version: string, commit: string, commitKnown: boolean, builtAt: string|null, entry: string}} identity
 */
export function readBuildInfo() {
  const commit = readCommit()
  return {
    version: readVersion(),
    commit: commit ?? 'unknown',
    commitKnown: commit !== null,
    builtAt: readBuiltAt(),
    entry: ENTRY_FILE,
  }
}
