import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

/**
 * 热修自测：八项要求逐项做真实渲染验证。
 *
 * 这里加载真实的 lib/client.js bundle，取出真实组件函数，
 * 检查它们渲染出的元素树——不是比对源码字符串。
 */

const SRC = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/** Load the bundle and expose internal components through a probe hook. */
function loadInternals() {
  const inject = SRC.replace(
    "exports.inject = ['slots', 'locale']",
    "exports.inject = ['slots', 'locale']\n    exports.__t = { SessionRow, WorkspaceTable, SettingsPage, CheckMark }",
  )
  assert.notEqual(inject, SRC, 'probe hook 未注入')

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

  const prevWindow = globalThis.window
  globalThis.window = window
  window.eval(inject)
  if (!captured) throw new Error('bundle 未注册')
  const exp = /** @type {any} */ (captured).factory((spec) => {
    if (spec === 'react') {
      return {
        createElement,
        Fragment: Symbol('Fragment'),
        // SessionRow 的展开状态默认 false。自测展开态时把第一个 useState
        // （即 open）的初值改成 true，其余保持原样。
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
    }
    throw new Error('unexpected require: ' + spec)
  })
  globalThis.window = prevWindow
  dom.window.close()
  return exp.__t
}

const { SessionRow, CheckMark } = loadInternals()

/* ---------------- 工具：遍历元素树 ---------------- */

function walk(/** @type {any} */ node, /** @type {(n: any) => void} */ visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const c of node) walk(c, visit); return }
  if (!node.$$element) return
  visit(node)
  const kids = node.props?.children
  if (Array.isArray(kids)) for (const c of kids) walk(c, visit)
  else walk(kids, visit)
}

function findAll(/** @type {any} */ tree, /** @type {(n: any) => boolean} */ pred) {
  const out = []
  walk(tree, (n) => { if (pred(n)) out.push(n) })
  return out
}

/** Flatten a node's text content. */
function textOf(/** @type {any} */ node) {
  let out = ''
  walk(node, () => {})
  const collect = (n) => {
    if (n === null || n === undefined) return
    if (Array.isArray(n)) { n.forEach(collect); return }
    if (typeof n === 'string' || typeof n === 'number') { out += String(n); return }
    if (n.$$element) collect(n.props?.children)
  }
  collect(node)
  return out
}

const SESSION = {
  id: 'session-aaaa1111', name: '执行官', role: '执行', online: true,
  label: '执行官', workspaceId: 'ws-a', workspaceName: 'A组',
  lines: { count: 1, enabled: true },
  peers: ['session-bbbb2222'], acceptFrom: [], acceptExternal: false, isSupervisor: false,
}

const CANDIDATES = [
  { id: 'session-bbbb2222', label: '审查官', hint: null },
  { id: 'session-cccc3333', label: 'B组 · 插件管理', hint: '该会话在另一个工作区（仍可呼叫，请确认对象正确）' },
]

/** Render the row with its comm editor EXPANDED (chips only exist when open). */
function renderRowOpen(overrides = {}) {
  const prev = globalThis.__FORCE_OPEN__
  const prevFirst = globalThis.__FIRST_USE__
  globalThis.__FORCE_OPEN__ = true
  globalThis.__FIRST_USE__ = true
  try {
    return renderRow(overrides)
  } finally {
    globalThis.__FORCE_OPEN__ = prev
    globalThis.__FIRST_USE__ = prevFirst
  }
}

function renderRow(overrides = {}) {
  return SessionRow({
    t: (k) => k,
    session: { ...SESSION, ...(overrides.session ?? {}) },
    candidates: CANDIDATES,
    commEdges: overrides.commEdges ?? [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green' }],
    onEdit: () => {},
    onRemove: () => {},
    onCommChange: () => {},
  })
}

/* ================= 第 1 项：复选框真实可点 ================= */

test('自测1 复选框是 role=checkbox 且点击真的切换', () => {
  /** @type {boolean[]} */
  const seen = []
  const el = CheckMark({ checked: false, onChange: (v) => seen.push(v) })
  assert.equal(el.props.role, 'checkbox')
  assert.equal(el.props['aria-checked'], 'false')
  el.props.onClick({ preventDefault() {}, stopPropagation() {} })
  assert.deepEqual(seen, [true], '点击后应回调 true')
})

test('自测1b 会话行里的 peers 复选框绑定到当前值', () => {
  const row = renderRowOpen()
  // chip 渲染的是 CheckMark 组件元素，其 props.checked 即当前勾选值
  const boxes = findAll(row, (n) => typeof n.type === 'function' && n.props && 'checked' in n.props)
  assert.ok(boxes.length >= 1, '会话行应含自绘复选框，实际 ' + boxes.length)
  // 执行官已勾选 session-bbbb2222
  const checkedOnes = boxes.filter((b) => b.props.checked === true)
  assert.ok(checkedOnes.length >= 1, '已配置的 peers 应显示为选中，实际 ' + JSON.stringify(boxes.map((b) => b.props.checked)))
})

/* ================= 第 2 项：acceptFrom 有标签 ================= */

test('自测2 acceptFrom chip 有可见文字标签', () => {
  const row = renderRowOpen()
  const chips = findAll(row, (n) => n.props?.['data-chip'] === 'accept')
  assert.ok(chips.length >= 1, '应渲染 accept chip')
  for (const chip of chips) {
    const text = textOf(chip)
    assert.ok(text.trim().length > 0, 'accept chip 不得空白，实际: ' + JSON.stringify(text))
    assert.ok(/审查官|插件管理/.test(text), 'chip 应显示候选名，实际: ' + text)
  }
})

/* ================= 第 3 项：灰选项有原因 ================= */

test('自测3 有原因的 chip 带 title 与提示图标', () => {
  const row = renderRowOpen()
  const chips = findAll(row, (n) => n.props?.['data-chip'] === 'peer')
  const withHint = chips.filter((c) => String(c.props.title).includes('工作区'))
  assert.ok(withHint.length >= 1, '跨工作区候选应带原因 title')
  const text = textOf(withHint[0])
  assert.ok(text.includes('ⓘ'), '应显示提示图标，实际: ' + text)
})

/* ================= 第 4 项：口径一致 ================= */

test('自测4 有 green 边时通讯状态色为绿', () => {
  const row = renderRow({ commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'green' }] })
  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')
  assert.equal(dot.length, 1, '应有且仅有一个通讯状态点')
  assert.equal(dot[0].props['data-state'], 'green')
  assert.ok(String(dot[0].props.style.background).includes('--dsw-alias-state-success'))
})

test('自测4b 无可用边时为黄（不再是恒真的「已授权」）', () => {
  const row = renderRow({ commEdges: [{ from: 'session-aaaa1111', to: 'session-bbbb2222', state: 'grey' }] })
  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')
  assert.equal(dot[0].props['data-state'], 'amber', '有边但全灰应为 amber')
})

test('自测4c 通讯口关闭时状态为灰', () => {
  const row = renderRow({ session: { lines: { count: 1, enabled: false } } })
  const dot = findAll(row, (n) => n.props?.['data-role'] === 'comm-state')
  assert.equal(dot[0].props['data-state'], 'grey')
})

/* ================= 第 5 项：按钮不换行 ================= */

test('自测5 行按钮禁止换行与收缩', () => {
  const row = renderRow()
  const buttons = findAll(row, (n) => n.type === 'button' && n.props?.style?.whiteSpace === 'nowrap')
  assert.ok(buttons.length >= 3, '收起/编辑/删除都应有 nowrap，实际 ' + buttons.length)
  for (const b of buttons) assert.equal(b.props.style.flexShrink, 0, '按钮不应收缩')
})

/* ================= 第 6 项：版本 ================= */

test('画布大迭代独立标记为 0.3.0', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.version, '0.3.0')
})

/* ================= 第 7 项：名字不被挤成零宽 ================= */

test('自测7 会话名容器有 flex 与 minWidth:0（防零宽）', () => {
  const row = renderRow()
  const nameEl = findAll(row, (n) => n.props?.['data-role'] === 'session-name')
  assert.equal(nameEl.length, 1, '应有一个会话名元素')
  const style = nameEl[0].props.style
  assert.equal(style.minWidth, 0, '名字必须有 minWidth:0，否则会被挤成零宽')
  assert.ok(String(style.flex).includes('1'), '名字应可伸缩，实际 flex=' + style.flex)
  assert.equal(textOf(nameEl[0]), '执行官')
})

/* ================= 第 8 项：行极简 ================= */

test('自测8 摘要行只有 在线点 + 名字 + 状态色，不含三个徽标', () => {
  const row = renderRowOpen()
  // 摘要行是树里第一个 host div
  const found = findAll(row, (n) => n.props?.['data-role'] === 'session-summary')
  assert.equal(found.length, 1, '应存在唯一摘要行，实际 ' + found.length)
  const summaryHost = found[0]

  const roles = []
  walk(summaryHost, (n) => { if (n.props?.['data-role']) roles.push(n.props['data-role']) })
  assert.ok(roles.includes('session-name'), '摘要行应有会话名')
  assert.ok(roles.includes('comm-state'), '摘要行应有通讯状态色（单点表意）')
  assert.equal(roles.includes('online-dot'), false, '不再单独放在线点，在线与否已并入状态色')
  assert.ok(roles.includes('btn-edit') && roles.includes('btn-remove') && roles.includes('btn-comm'), '三个按钮应在行内')

  const summaryText = textOf(summaryHost)
  assert.equal(summaryText.includes('badgeRegistered'), false, '摘要行不应再出现在册徽标')
  assert.equal(summaryText.includes('badgeOnline'), false, '摘要行不应再出现在线徽标')
  assert.equal(summaryText.includes('badgeRuleHit'), false, '摘要行不应再出现已授权徽标')
})

test('自测8b 收起状态下不渲染三个徽标（折叠生效）', () => {
  const row = renderRow()
  const folded = findAll(row, (n) => n.props?.['data-role'] === 'folded-badges')
  assert.equal(folded.length, 0, '未展开时不应渲染折叠区')
})

/* ---------------- 名字零宽：真实渲染断言 ---------------- */

test('名字-渲染 会话名文本可见且样式保证宽度不为 0', () => {
  const row = renderRow()
  const nameEl = findAll(row, (n) => n.props?.['data-role'] === 'session-name')
  assert.equal(nameEl.length, 1, '应有一个会话名元素')

  const node = nameEl[0]
  // 1) 文本真的渲染出来了
  assert.equal(textOf(node), '执行官', '名字文本应可见')

  // 2) 样式保证它不会被压成 0：flex 可伸缩 + minWidth:0 + 不换行省略
  const style = node.props.style
  assert.equal(style.minWidth, 0, '必须 minWidth:0，否则 flex 项会被压到 0')
  assert.ok(String(style.flex).startsWith('1'), '名字应占据剩余空间，实际 flex=' + style.flex)
  assert.equal(style.whiteSpace, 'nowrap', '名字不应换行')
  assert.equal(style.overflow, 'hidden', '溢出应隐藏并省略')
  assert.equal(style.textOverflow, 'ellipsis', '溢出应显示省略号')

  // 3) 父容器同样不能是无下限的 flex 项
  const parent = findAll(row, (n) => {
    const kids = n.props?.children
    const arr = Array.isArray(kids) ? kids : [kids]
    return arr.some((c) => c && c.$$element && c.props?.['data-role'] === 'session-name')
  })
  assert.ok(parent.length >= 1, '应找到名字的父容器')
  assert.equal(parent[0].props.style.minWidth, 0, '父容器也必须 minWidth:0')
})

test('名字-渲染 状态色点在名字之前（左侧）', () => {
  const row = renderRow()
  const found = findAll(row, (n) => n.props?.['data-role'] === 'session-summary')
  const summaryHost = found[0]

  // 收集摘要行第一格里 host 元素的出现顺序
  const order = []
  walk(summaryHost, (n) => {
    const role = n.props?.['data-role']
    if (role === 'comm-state' || role === 'session-name') order.push(role)
  })
  assert.deepEqual(order, ['comm-state', 'session-name'], '状态点应在名字左侧，实际顺序: ' + order.join(','))
})

test('名字-渲染 点击复选框触发父级 onCommChange', () => {
  /** @type {any[]} */
  const changes = []
  // 复选框在通讯口展开区里，故需要在展开态渲染
  const prevOpen = globalThis.__FORCE_OPEN__
  const prevFirst = globalThis.__FIRST_USE__
  globalThis.__FORCE_OPEN__ = true
  globalThis.__FIRST_USE__ = true
  const row = SessionRow({
    t: (k) => k,
    session: { ...SESSION, peers: [] },
    candidates: CANDIDATES,
    commEdges: [],
    onEdit: () => {},
    onRemove: () => {},
    onCommChange: (id, patch) => changes.push({ id, patch }),
  })
  globalThis.__FORCE_OPEN__ = prevOpen
  globalThis.__FIRST_USE__ = prevFirst

  // 找到第一个 chip 里的复选框组件元素，模拟点击
  const boxes = findAll(row, (n) => typeof n.type === 'function' && n.props && 'checked' in n.props && typeof n.props.onChange === 'function')
  assert.ok(boxes.length >= 1, '应存在可交互的复选框')

  const box = boxes[0]
  const rendered = box.type(box.props) // 真的执行组件，拿到 button
  rendered.props.onClick({ preventDefault() {}, stopPropagation() {} })

  assert.equal(changes.length, 1, '点击应触发一次 onCommChange')
  assert.ok(changes[0].patch, '应带出 patch: ' + JSON.stringify(changes[0]))
})
