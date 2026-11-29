/**
 * Shared probe: pull the plugin's REAL components out of its browser bundle.
 *
 * The bundle only exports { name, apply, inject }, so tests inject a probe hook
 * that re-exports the component functions. Nothing here reimplements a
 * component — the functions under test are the ones the host actually runs.
 *
 * @module test/helpers/components
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

const CLIENT_PATH = new URL('../../lib/client.js', import.meta.url)
const PROBE_MARK = "exports.inject = ['slots', 'locale']"

/** Read the client source (for the probe injection only, not for assertions). */
export function clientSource() {
  return readFileSync(CLIENT_PATH, 'utf8')
}

/**
 * Load the bundle and return its internal components.
 *
 * @returns {Record<string, Function>} component functions keyed by name
 */
export function loadComponents(options = {}) {
  const source = clientSource()
  const probe = source.replace(
    PROBE_MARK,
    `${PROBE_MARK}\n    exports.__probe = { SessionRow, WorkspaceTable, SettingsPage, CheckMark, SupervisorPanel, OverviewBar, ReportFlow, AuditTail, ActionButton, BlockShell, UnconfirmedQueue, CommMatrix, WakeButton, ConsolePage, ConsoleSection }`,
  )
  assert.notEqual(probe, source, 'probe hook 注入失败：找不到 exports.inject 行')

  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  const window = dom.window
  let captured = null
  window.__ModuleLoader__ = { load: (e) => { captured = e } }

  const createElement = (type, props, ...children) => ({
    $$element: true,
    type,
    props: {
      ...(props ?? {}),
      children: children.length === 1 ? children[0] : children.length > 1 ? children : (props?.children ?? undefined),
    },
  })

  // Minimal React whose useState can be forced open so editor-only widgets
  // render. Only the FIRST falsy state is forced — SessionRow's `open`.
  // 可注入：带真实 state/effect 的 React 供有状态组件测试使用。
  const react = options.react || {
    createElement,
    Fragment: Symbol('Fragment'),
    useState: (init) => {
      const value = typeof init === 'function' ? init() : init
      if (value === false && globalThis.__FORCE_OPEN__ && globalThis.__FIRST_USE__ !== false) {
        globalThis.__FIRST_USE__ = false
        return [true, () => {}]
      }
      return [value, () => {}]
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
  }

  const prevWindow = globalThis.window
  globalThis.window = window
  try {
    window.eval(probe)
  } finally {
    globalThis.window = prevWindow
  }

  if (!captured) throw new Error('bundle 未注册模块')
  const exp = /** @type {any} */ (captured).factory((spec) => {
    if (spec === 'react') return react
    throw new Error('unexpected require: ' + spec)
  })
  assert.ok(exp.__probe, '未能取得组件探针')
  return exp.__probe
}

/**
 * Walk an element tree, calling `visit` on every HOST element.
 *
 * Function components are actually INVOKED so their output is inspected —
 * this is what makes assertions behavioural rather than textual.
 *
 * @param {any} node element / array / primitive
 * @param {(n: any) => void} visit callback per host element
 */
export function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const c of node) walk(c, visit); return }
  if (!node.$$element) return
  if (typeof node.type === 'function') {
    try {
      walk(node.type(node.props), visit)
    } catch { /* 组件可能依赖宿主状态，跳过 */ }
    return
  }
  visit(node)
  const kids = node.props?.children
  if (Array.isArray(kids)) for (const c of kids) walk(c, visit)
  else walk(kids, visit)
}

/**
 * Find all host elements matching a predicate.
 *
 * @param {any} tree element tree
 * @param {(n: any) => boolean} pred predicate
 * @returns {any[]} matches
 */
export function findAll(tree, pred) {
  const out = []
  walk(tree, (n) => { if (pred(n)) out.push(n) })
  return out
}

/**
 * Concatenate every text node reachable from a node.
 *
 * @param {any} node element tree
 * @returns {string} visible text
 */
export function textOf(node) {
  let out = ''
  const collect = (n) => {
    if (n === null || n === undefined) return
    if (Array.isArray(n)) { n.forEach(collect); return }
    if (typeof n === 'string' || typeof n === 'number') { out += String(n); return }
    if (n.$$element) {
      if (typeof n.type === 'function') {
        try { collect(n.type(n.props)) } catch { /* ignore */ }
        return
      }
      collect(n.props?.children)
    }
  }
  collect(node)
  return out
}

/**
 * Render SessionRow in the EXPANDED state.
 *
 * The comm editor (chips, folded badges) only exists when the row is open, so
 * any assertion about those widgets must run expanded.
 *
 * @param {object} components `loadComponents()` result
 * @param {object} props SessionRow props
 * @returns {any} element tree
 */
export function renderRowOpen(components, props) {
  const prev = globalThis.__FORCE_OPEN__
  const prevFirst = globalThis.__FIRST_USE__
  globalThis.__FORCE_OPEN__ = true
  globalThis.__FIRST_USE__ = true
  try {
    return components.SessionRow(props)
  } finally {
    globalThis.__FORCE_OPEN__ = prev
    globalThis.__FIRST_USE__ = prevFirst
  }
}

/** A representative session used across UI tests. */
export const SAMPLE_SESSION = {
  id: 'session-aaaa1111',
  name: '执行官',
  role: '执行',
  online: true,
  label: '执行官',
  workspaceId: 'ws-a',
  workspaceName: 'A组',
  lines: { count: 1, enabled: true },
  peers: ['session-bbbb2222'],
  acceptFrom: [],
  acceptExternal: false,
  isSupervisor: false,
}

/** Two candidates: one clean, one with a reason hint. */
export const SAMPLE_CANDIDATES = [
  { id: 'session-bbbb2222', label: '审查官', hint: null },
  { id: 'session-cccc3333', label: 'B组 · 插件管理', hint: '该会话在另一个工作区（仍可呼叫，请确认对象正确）' },
]

/**
 * Build SessionRow props with sane defaults.
 *
 * @param {object} [overrides] prop overrides
 * @returns {object} props
 */
export function rowProps(overrides = {}) {
  return {
    // `t` may be supplied at the top level (a real translator) or defaulted.
    t: overrides.t ?? ((/** @type {string} */ k) => k),
    session: { ...SAMPLE_SESSION, ...(overrides.session ?? {}) },
    candidates: overrides.candidates ?? SAMPLE_CANDIDATES,
    commEdges: overrides.commEdges ?? [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green' }],
    fieldErrors: overrides.fieldErrors,
    lineUsage: overrides.lineUsage,
    wakeStatus: overrides.wakeStatus,
    wakeResult: overrides.wakeResult,
    onWakeNow: () => {},
    onEdit: () => {},
    onRemove: () => {},
    onCommChange: () => {},
    ...overrides.props,
  }
}

/**
 * Real translator built from the bundle's own DICT.
 *
 * Using the actual dictionary means assertions test what a user would read,
 * not what a stub returns. The DICT is read out of the bundle via a second
 * probe so there is still only one source of copy.
 *
 * @param {'zh'|'en'} [locale] which dictionary
 * @returns {(key: string) => string} translator
 */
export function realTranslator(locale = 'zh') {
  const source = clientSource()
  const probe = source.replace(
    PROBE_MARK,
    `${PROBE_MARK}\n    exports.__dict = DICT`,
  )
  assert.notEqual(probe, source, 'probe hook 注入失败')

  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  const window = dom.window
  let captured = null
  window.__ModuleLoader__ = { load: (e) => { captured = e } }

  const createElement = (type, props, ...children) => ({
    $$element: true,
    type,
    props: { ...(props ?? {}), children: children.length === 1 ? children[0] : children },
  })

  const prevWindow = globalThis.window
  globalThis.window = window
  try {
    window.eval(probe)
  } finally {
    globalThis.window = prevWindow
  }

  if (!captured) throw new Error('bundle 未注册模块')
  const exp = /** @type {any} */ (captured).factory((spec) => {
    if (spec === 'react') return { createElement, Fragment: Symbol('Fragment') }
    throw new Error('unexpected require: ' + spec)
  })
  const dict = exp.__dict[locale]
  assert.ok(dict, '未找到词典 ' + locale)

  /**
   * Translate a key, substituting {name} placeholders.
   *
   * @param {string} key dictionary key
   * @param {Record<string, any>} [vars] interpolation values
   * @returns {string} copy
   */
  return (key, vars) => {
    const template = dict[key] ?? key
    return String(template).replace(/\{(\w+)\}/g, (_, k) => (vars && k in vars ? String(vars[k]) : `{${k}}`))
  }
}
