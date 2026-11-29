/**
 * A tiny stateful React runtime for component tests.
 *
 * Why this exists: `loadComponents()` ships a deliberately minimal React whose
 * `useState` setter is a no-op and whose `useEffect` never runs. That is enough
 * for pure renderers, but the cockpit panel is STATEFUL — three blocks fetch on
 * mount, each with its own loading/error, and buttons carry their own busy and
 * result state. Asserting "one endpoint failing leaves the others rendered"
 * requires effects to actually run and setters to actually re-render.
 *
 * Scope, deliberately small:
 *   - one instance per component TYPE (each type appears once per tree here)
 *   - useState / useEffect / useCallback / useMemo / useRef / Fragment
 *   - act() flushes effects, awaits microtasks, and re-renders until stable
 *
 * It is NOT a general React: no keys reconciliation, no context, no cleanup
 * ordering. If a component needs those, this runtime is the wrong tool.
 */

/**
 * Create the runtime.
 *
 * @returns {{react: object, createElement: Function, act: Function, unmount: Function, tree: () => any}} runtime
 */
export function createStatefulRuntime() {
  /** @type {Map<any, {hooks: any[], deps: any[], cursor: number, cleanups: Array<Function|null>}>} */
  const instances = new Map()
  /** @type {Array<{fn: Function, inst: any, index: number}>} */
  let pendingEffects = []
  let currentInstance = null
  let dirty = false
  /** @type {any} */
  let renderedTree = null
  /** Element from the most recent mount; re-rendered by later act() calls. */
  /** @type {any} */
  let lastElement = null

  const createElement = (type, props, ...children) => ({
    $$element: true,
    type,
    props: {
      ...(props ?? {}),
      children: children.length === 1 ? children[0] : children.length > 1 ? children : (props?.children ?? undefined),
    },
  })

  function instanceOf(type) {
    let inst = instances.get(type)
    if (!inst) {
      inst = { hooks: [], deps: [], cursor: 0, cleanups: [] }
      instances.set(type, inst)
    }
    return inst
  }

  const react = {
    createElement,
    Fragment: Symbol('Fragment'),
    useState(init) {
      const inst = currentInstance
      const i = inst.cursor
      inst.cursor += 1
      if (i >= inst.hooks.length) {
        inst.hooks[i] = typeof init === 'function' ? init() : init
      }
      const set = (next) => {
        const value = typeof next === 'function' ? next(inst.hooks[i]) : next
        if (Object.is(value, inst.hooks[i])) return
        inst.hooks[i] = value
        dirty = true
      }
      return [inst.hooks[i], set]
    },
    useEffect(fn, deps) {
      const inst = currentInstance
      const i = inst.cursor
      inst.cursor += 1
      const prev = inst.deps[i]
      const changed = prev === undefined
        || !deps
        || deps.length !== prev.length
        || deps.some((d, k) => !Object.is(d, prev[k]))
      if (!changed) return
      inst.deps[i] = deps ? [...deps] : null
      pendingEffects.push({ fn, inst, index: i })
    },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(value) {
      const inst = currentInstance
      const i = inst.cursor
      inst.cursor += 1
      if (i >= inst.hooks.length) inst.hooks[i] = { current: value }
      return inst.hooks[i]
    },
  }

  /** Render (or re-render) one element tree, running function components. */
  function renderNode(node) {
    if (Array.isArray(node)) return node.map(renderNode)
    if (!node || typeof node !== 'object') return node
    if (!node.$$element) return node

    const { type, props } = node
    if (typeof type === 'function') {
      const inst = instanceOf(type)
      const saved = currentInstance
      currentInstance = inst
      inst.cursor = 0
      let out
      try {
        out = type(props)
      } finally {
        currentInstance = saved
      }
      return renderNode(out)
    }
    return { ...node, props: { ...props, children: renderNode(props.children) } }
  }

  /**
   * Settle effects and state updates.
   *
   * Accepts EITHER an element (mount) OR a callback (interaction), the same
   * two forms testing-library's act supports. Without the callback form a test
   * cannot click a button and observe the re-render, because the click's
   * setState needs a flush afterwards.
   *
   * @param {any} [input] element to mount, or an async callback to run
   * @returns {Promise<any>} final tree
   */
  async function act(input) {
    if (typeof input === 'function') {
      await input()
    } else if (input !== undefined) {
      lastElement = input
    }
    if (lastElement === null) return null
    renderedTree = renderNode(lastElement)
    for (let guard = 0; guard < 50; guard += 1) {
      // Let promise callbacks (fetches) land before running effects they queued.
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (pendingEffects.length === 0 && !dirty) break
      const batch = pendingEffects
      pendingEffects = []
      dirty = false
      for (const item of batch) {
        try {
          // Re-running an effect must dispose its previous subscription first,
          // otherwise every refresh would leak an interval.
          const prevCleanup = item.inst.cleanups[item.index]
          if (typeof prevCleanup === 'function') prevCleanup()
          const cleanup = item.fn()
          item.inst.cleanups[item.index] = typeof cleanup === 'function' ? cleanup : null
        } catch {
          // Component effects must not take down the harness.
        }
      }
      renderedTree = renderNode(lastElement)
    }
    // One final settle so state set by the last effect batch is visible.
    await new Promise((resolve) => setTimeout(resolve, 0))
    renderedTree = renderNode(lastElement)
    return renderedTree
  }

  /**
   * Unmount the tree: run every effect cleanup, as React does on unmount.
   *
   * Exists specifically so tests can assert "no timer left behind" — the whole
   * point of an interval cleanup is invisible unless something calls it.
   *
   * @returns {void}
   */
  function unmount() {
    for (const inst of instances.values()) {
      for (const cleanup of inst.cleanups) {
        if (typeof cleanup === 'function') {
          try { cleanup() } catch { /* ignore */ }
        }
      }
      inst.cleanups = []
      inst.deps = []
    }
    renderedTree = null
    lastElement = null
    pendingEffects = []
  }

  return {
    react,
    createElement,
    act,
    unmount,
    tree: () => renderedTree,
  }
}
