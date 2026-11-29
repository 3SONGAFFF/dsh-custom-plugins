/**
 * Real DOM render harness for the settings page.
 *
 * The previous UI tests asserted on source strings (`SRC.includes('...')`),
 * which is how a checkbox that could never be clicked shipped green.
 *
 * This harness executes the plugin's ACTUAL component functions and turns the
 * returned element tree into real jsdom nodes, so assertions describe behaviour:
 * what is on screen, and what happens when a user clicks it.
 *
 * It deliberately does not depend on react-dom: the components are plain
 * functions returning `React.createElement` trees, and a minimal tree-to-DOM
 * renderer is enough to prove click behaviour.
 *
 * @module test/helpers/render-harness
 */
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'

const CLIENT_PATH = new URL('../../lib/client.js', import.meta.url)

/**
 * Minimal React-element replacement.
 *
 * Supports function components, fragments, arrays, strings, numbers and null.
 * State lives in the harness (`stateStore`) so a click can be re-rendered.
 */
function createMiniReact() {
  const Fragment = Symbol('Fragment')

  const createElement = (type, props, ...children) => ({
    $$element: true,
    type,
    props: {
      ...(props ?? {}),
      children: children.length === 1 ? children[0] : children.length > 1 ? children : (props?.children ?? undefined),
    },
  })

  return { createElement, Fragment }
}

/**
 * Render one element tree into a real DOM node.
 *
 * @param {any} node element / array / primitive
 * @param {any} doc jsdom document
 * @returns {any} DOM node or null
 */
function renderNode(node, doc) {
  if (node === null || node === undefined || node === false || node === true) return null
  if (Array.isArray(node)) {
    const frag = doc.createDocumentFragment()
    for (const child of node) {
      const rendered = renderNode(child, doc)
      if (rendered) frag.appendChild(rendered)
    }
    return frag
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return doc.createTextNode(String(node))
  }
  if (!node.$$element) return null

  const { type, props } = node

  // ---- function component ----
  if (typeof type === 'function') {
    const rendered = type(props)
    return renderNode(rendered, doc)
  }
  // ---- fragment ----
  if (type === Symbol.for('Fragment') || type === undefined) {
    return renderNode(props.children, doc)
  }
  // ---- host element ----
  const el = doc.createElement(String(type))
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children') continue
    if (value === undefined || value === null || value === false) continue
    if (key === 'style') {
      // Inline styles are what the plugin uses exclusively (no <style> tags).
      for (const [prop, cssValue] of Object.entries(value)) {
        if (cssValue === undefined || cssValue === null) continue
        const name = String(prop)
          .replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
        el.style.setProperty(name, String(cssValue))
      }
      continue
    }
    if (key === 'checked') continue // handled by the clip component below
    if (key.startsWith('on') && typeof value === 'function') {
      const eventName = key.slice(2).toLowerCase()
      el.addEventListener(eventName, value)
      continue
    }
    if (key === 'className') { el.setAttribute('class', String(value)); continue }
    if (key === 'value') { el.setAttribute('value', String(value)); continue }
    el.setAttribute(key, String(value))
  }
  const children = renderNode(props.children, doc)
  if (children) el.appendChild(children)
  return el
}

/**
 * Load the plugin bundle and expose its registered factory.
 *
 * @returns {{exports: any, window: any, document: any}} bundle handle
 */
export function loadBundle() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const { window } = dom

  let captured = null
  window.__ModuleLoader__ = { load: (entry) => { captured = entry } }

  const miniReact = createMiniReact()
  const requireStub = (spec) => {
    if (spec === 'react') return miniReact
    throw new Error('unexpected require: ' + spec)
  }

  // The bundle references a bare `window`; give it the jsdom one.
  const previousWindow = globalThis.window
  globalThis.window = window
  const source = readFileSync(CLIENT_PATH, 'utf8')
  try {
    window.eval(source)
  } finally {
    globalThis.window = previousWindow
  }
  if (!captured) throw new Error('bundle did not register a module')

  const exports = captured.factory(requireStub)
  return { exports, window, document: window.document, react: miniReact }
}

/**
 * Mount a component into the jsdom document with a stubbed fetch.
 *
 * @param {any} Component component function
 * @param {object} props component props
 * @param {{routes?: Record<string, any>}} [options] canned API responses
 * @returns {Promise<Mount>} mount handle
 */
export async function mount(Component, props, options = {}) {
  const bundle = loadBundle()
  const api = new StubApi(options.routes ?? {})
  bundle.window.fetch = api.fetch

  // Swap document/fetch for the duration of the render.
  const previousDocument = globalThis.document
  globalThis.document = bundle.document
  const previousFetch = globalThis.fetch
  globalThis.fetch = api.fetch

  const container = bundle.document.getElementById('root')

  const handle = {
    ...bundle,
    api,
    container,
    /** Re-render with the same props (used after state changes). */
    render(/** @type {any} */ el) {
      container.innerHTML = ''
      const node = renderNode(bundle.react.createElement(el.type, el.props), bundle.document)
      if (node) container.appendChild(node)
      return container
    },
    /** Query helper: first element matching a text fragment. */
    byText(/** @type {string} */ text) {
      return [...container.querySelectorAll('*')].find(
        (el) => el.children.length === 0 && (el.textContent ?? '').includes(text),
      ) ?? null
    },
    /** All elements whose own text equals the given string. */
    allByText(/** @type {string} */ text) {
      return [...container.querySelectorAll('*')].filter(
        (el) => el.children.length === 0 && (el.textContent ?? '').trim() === text,
      )
    },
    unmount() {
      globalThis.document = previousDocument
      globalThis.fetch = previousFetch
      bundle.window.close()
    },
  }

  handle.render(bundle.react.createElement(Component, props))
  return handle
}

/** Minimal fetch replacement that records calls and serves canned JSON. */
export class StubApi {
  constructor(/** @type {Record<string, any>} */ routes) {
    /** @type {Array<{url: string, method: string, body: any}>} */
    this.calls = []
    this.routes = routes
    this.fetch = this.fetch.bind(this)
  }

  set(/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ payload) {
    this.routes[method + ' ' + path] = payload
  }

  async fetch(/** @type {string} */ url, /** @type {any} */ init = {}) {
    const method = (init.method ?? 'GET').toUpperCase()
    const clean = String(url).split('?')[0]
    this.calls.push({ url: clean, method, body: init.body ? JSON.parse(init.body) : null })
    const key = method + ' ' + clean
    const payload = this.routes[key]
    if (payload === undefined) {
      return { ok: false, status: 404, json: async () => ({ ok: false, error: 'no stub for ' + key }) }
    }
    const resolve = typeof payload === 'function' ? payload(init) : payload
    return { ok: true, status: 200, json: async () => resolve }
  }
}

/**
 * Simulate a real user click.
 *
 * @param {any} element DOM element
 * @returns {void}
 */
export function click(element) {
  if (!element) throw new Error('click: element is null')
  const win = element.ownerDocument.defaultView
  element.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }))
}
