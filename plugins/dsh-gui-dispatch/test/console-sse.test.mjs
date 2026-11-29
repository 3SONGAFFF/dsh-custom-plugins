import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loadComponents, findAll, realTranslator } from './helpers/components.mjs'
import { createStatefulRuntime } from './helpers/stateful-react.mjs'

/**
 * 控制台订阅 SSE
 *
 * 收到 sessions-changed -> 重新拉会话与边状态；
 * 新列表里不存在的会话必须【立刻消失】，不等下一次全量刷新。
 *
 * EventSource 不可用时不能报错，退化为现有的 30 秒轮询。
 */

const t = realTranslator('zh')

/** A fake EventSource that lets the test fire events. */
function fakeEventSourceFactory() {
  const created = []
  class FakeES {
    constructor(url) {
      this.url = url
      this.closed = false
      /** @type {Record<string, Function[]>} */
      this.handlers = {}
      created.push(this)
    }

    addEventListener(name, fn) {
      const list = this.handlers[name] ?? []
      list.push(fn)
      this.handlers[name] = list
    }

    close() { this.closed = true }

    /** Fire one event at every listener. */
    emit(name, data) {
      for (const fn of this.handlers[name] ?? []) fn({ data: JSON.stringify(data) })
    }
  }
  return { created, EventSource: FakeES }
}

/** Two sessions initially; after deletion only one remains. */
function fakeApi() {
  let deleted = false
  const calls = []
  return {
    calls,
    deleteSession() { deleted = true },
    call: async (path) => {
      calls.push(path)
      if (path === '/workspaces') {
        const sessions = deleted
          ? [{ id: 'session-bbbb2222', name: '乙', label: '乙', online: true, archive: false, peers: [], acceptFrom: [] }]
          : [
            { id: 'session-aaaa1111', name: '甲', label: '甲', online: true, archive: true, reportTo: 'session-bbbb2222', peers: [], acceptFrom: [] },
            { id: 'session-bbbb2222', name: '乙', label: '乙', online: true, archive: false, peers: [], acceptFrom: [] },
          ]
        return { workspaces: [{ id: 'w1', name: 'A组', sessions }] }
      }
      if (path === '/comm/state') return { greenCount: 1, greyCount: 0, edges: [] }
      if (path === '/report-buffer') return { pending: 0, sent: 0, failed: 0, unconfirmed: 0, dropped: 0 }
      if (path.startsWith('/report-suppressed')) return { count: 0, items: [] }
      if (path.startsWith('/audit')) return { items: [] }
      if (path === '/report-buffer/unconfirmed') return { items: [] }
      if (path === '/keepalive/state') return { status: {} }
      if (path === '/version') return { version: '0.2.0', commit: 'abc' }
      return { ok: true }
    },
  }
}

async function mount(opts = {}) {
  const runtime = createStatefulRuntime()
  const C = loadComponents({ react: runtime.react })
  const props = {
    t,
    api: opts.api || fakeApi(),
    disableMs: 0,
    timers: opts.timers || { setInterval: () => 0, clearInterval: () => {} },
    ...opts.props,
  }
  const tree = await runtime.act(runtime.createElement(C.ConsolePage, props))
  return { runtime, C, tree, api: props.api }
}

/** Expand one console section so its body renders. */
async function openSection(runtime, id) {
  const header = findAll(runtime.tree(), (n) => n.props?.['data-role'] === 'console-section-header' && n.props['data-category'] === id)[0]
  if (header && header.props['aria-expanded'] !== 'true') {
    await runtime.act(async () => { await header.props.onClick({ preventDefault() {}, stopPropagation() {} }) })
  }
}

/** Session ids currently rendered in the report flow table. */
function renderedSessionIds(tree) {
  return findAll(tree, (n) => n.props?.['data-role'] === 'flow-row').map((r) => r.props['data-session'])
}

/* ---------------- 订阅 ---------------- */

test('SSE客户端-1 挂载时建立 EventSource 连接', async () => {
  const fake = fakeEventSourceFactory()
  const { runtime } = await mount({ props: { eventSourceFactory: fake.EventSource } })

  assert.equal(fake.created.length, 1, '应建立一个连接')
  assert.ok(String(fake.created[0].url).includes('/events'), 'URL 应指向 /events: ' + fake.created[0].url)
  runtime.unmount()
})

test('SSE客户端-2 收到 sessions-changed 后消失的会话行被移除', async () => {
  const fake = fakeEventSourceFactory()
  const api = fakeApi()
  const { runtime } = await mount({ api, props: { eventSourceFactory: fake.EventSource } })
  await openSection(runtime, 'reports')

  const before = renderedSessionIds(runtime.tree())
  assert.ok(before.includes('session-aaaa1111'), '初始应有甲，实际 ' + before.join(','))

  // 甲在别处被删掉，然后服务端广播
  api.deleteSession()
  await runtime.act(async () => { fake.created[0].emit('sessions-changed', { at: '2026-10-25T09:00:00.000Z' }) })

  const after = renderedSessionIds(runtime.tree())
  assert.equal(after.includes('session-aaaa1111'), false, '甲应从界面移除，实际 ' + after.join(','))
  assert.ok(after.includes('session-bbbb2222'), '乙应还在')
  runtime.unmount()
})

test('SSE客户端-3 收到事件会重新拉取会话与边状态', async () => {
  const fake = fakeEventSourceFactory()
  const api = fakeApi()
  const { runtime } = await mount({ api, props: { eventSourceFactory: fake.EventSource } })

  const wsBefore = api.calls.filter((p) => p === '/workspaces').length
  const commBefore = api.calls.filter((p) => p === '/comm/state').length

  await runtime.act(async () => { fake.created[0].emit('sessions-changed', { at: 'x' }) })

  assert.ok(api.calls.filter((p) => p === '/workspaces').length > wsBefore, '应重新拉 /workspaces')
  assert.ok(api.calls.filter((p) => p === '/comm/state').length > commBefore, '应重新拉 /comm/state')
  runtime.unmount()
})

/* ---------------- 降级与清理 ---------------- */

test('SSE客户端-4 EventSource 不可用时不报错，并保留定时刷新', async () => {
  const timers = { ids: [], setInterval(fn, ms) { this.ids.push(ms); return 1 }, clearInterval() {} }
  const { runtime, tree } = await mount({
    timers,
    props: { eventSourceFactory: undefined },
  })

  // 没崩，页面仍然渲染
  assert.ok(findAll(tree, (n) => n.props?.['data-role'] === 'console-section').length >= 1, '页面应正常渲染')
  assert.ok(timers.ids.includes(30000), '应仍注册 30 秒轮询，实际 ' + timers.ids.join(','))
  runtime.unmount()
})

test('SSE客户端-5 卸载时 close 连接，不泄漏', async () => {
  const fake = fakeEventSourceFactory()
  const { runtime } = await mount({ props: { eventSourceFactory: fake.EventSource } })

  assert.equal(fake.created[0].closed, false, '卸载前应打开')
  runtime.unmount()
  assert.equal(fake.created[0].closed, true, '卸载时必须 close')
})
