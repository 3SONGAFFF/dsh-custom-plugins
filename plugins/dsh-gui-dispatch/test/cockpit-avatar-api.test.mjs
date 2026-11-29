import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pluginModule from '../lib/index.js'

/**
 * 会话头像 —— 服务端读取并转 data URI
 *
 * 为什么在服务端读：前端没有本地文件读取权限。把文件读成 data URI 塞进投影，
 * 前端只管渲染。
 *
 * 校验：只允许 png/jpg/jpeg/webp，单文件 ≤512KB；超限一律忽略（不报错）。
 */

const SESSION = (id, name, extra = {}) => ({
  id, name, role: '', createdAt: 1,
  lines: { count: 1, enabled: true },
  peers: [], acceptFrom: [], acceptExternal: false,
  isSupervisor: false, keepAlive: false,
  ...extra,
})

/** 1x1 PNG（最小合法 PNG 字节）。 */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function writePng(path) {
  writeFileSync(path, Buffer.from(PNG_BASE64, 'base64'))
}

/**
 * Boot with sessions that may carry an `avatar` path.
 *
 * @param {object[]} sessions session entries
 * @param {(home: string) => void} [seed] extra file seeding
 */
async function boot(sessions, seed) {
  const home = mkdtempSync(join(tmpdir(), 'avatar-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
    version: 2,
    workspaces: [{ id: 'ws-a', name: 'A组', sessions }],
  }, null, 2), 'utf8')

  if (typeof seed === 'function') seed(home)

  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const routes = []
  const disposers = []
  const ctx = {
    tools: { register: () => () => {} },
    get(/** @type {string} */ k) {
      if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
      if (k === 'sessions') return { get: () => undefined }
      if (k === 'agents') return { get: () => ({ status: 'idle' }) }
      if (k === 'sessionPersistence') return { async list() { return [] } }
      if (k === 'sessionController') return { async prompt() { return { accepted: true } } }
      return undefined
    },
    on: () => () => {},
    effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
  }
  pluginModule.apply(/** @type {any} */ (ctx), /** @type {any} */ ({ suppress: { quietHours: { start: '00:00', end: '00:00' } } }))
  const route = /** @type {any} */ (routes.find((r) => r.path === '/api/gui-dispatch'))

  return {
    home,
    async list() {
      const res = { status: 0, data: null, writeHead(/** @type {number} */ c) { this.status = c }, end(/** @type {string} */ t) { this.data = JSON.parse(t) } }
      await route.handler({
        method: 'GET',
        url: '/api/gui-dispatch/workspaces',
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
        async *[Symbol.asyncIterator]() { /* no body */ },
      }, res)
      return res.data
    },
    cleanup() {
      for (const d of disposers) { try { d() } catch { /* ignore */ } }
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    },
  }
}

function sessionOf(data, id) {
  return data.workspaces[0].sessions.find((x) => x.id === id)
}

/* ---------------- 正常路径 ---------------- */

test('头像-1 配了 avatar 的会话返回 data URI', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲', { avatar: 'me.png' })], (home) => {
    writePng(join(home, 'me.png'))
  })
  try {
    const data = await h.list()
    const s = sessionOf(data, 'session-aaaa1111')
    assert.ok(typeof s.avatarDataUri === 'string', '应返回 avatarDataUri')
    assert.ok(s.avatarDataUri.startsWith('data:image/png;base64,'), '应是 png data URI: ' + String(s.avatarDataUri).slice(0, 40))
  } finally { h.cleanup() }
})

test('头像-2 绝对路径也能读', async () => {
  let abs = ''
  const h = await boot([SESSION('session-aaaa1111', '甲')], (home) => {
    abs = join(home, 'abs.png')
    writePng(abs)
    // 配置里写绝对路径：需要在 boot 之后才知道路径，所以这里直接改 config
    writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({
      version: 2,
      workspaces: [{ id: 'ws-a', name: 'A组', sessions: [SESSION('session-aaaa1111', '甲', { avatar: abs })] }],
    }, null, 2), 'utf8')
  })
  try {
    const data = await h.list()
    const s = sessionOf(data, 'session-aaaa1111')
    assert.ok(String(s.avatarDataUri || '').startsWith('data:image/png;base64,'), '绝对路径应可读: ' + String(s.avatarDataUri).slice(0, 30))
  } finally { h.cleanup() }
})

/* ---------------- 容错 ---------------- */

test('头像-3 没配 avatar 时不返回 avatarDataUri', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲')])
  try {
    const s = sessionOf(await h.list(), 'session-aaaa1111')
    assert.equal(s.avatarDataUri, undefined, '没配就不应出现该字段')
    assert.equal(s.name, '甲', '其它字段不受影响')
  } finally { h.cleanup() }
})

test('头像-4 文件不存在时忽略，不影响其它字段', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲', { avatar: 'missing.png' })])
  try {
    const s = sessionOf(await h.list(), 'session-aaaa1111')
    assert.equal(s.avatarDataUri, undefined, '缺失文件应忽略')
    assert.equal(s.name, '甲')
    assert.equal(s.id, 'session-aaaa1111')
  } finally { h.cleanup() }
})

test('头像-5 非图片扩展名被忽略', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲', { avatar: 'secret.txt' })], (home) => {
    writeFileSync(join(home, 'secret.txt'), 'not an image')
  })
  try {
    const s = sessionOf(await h.list(), 'session-aaaa1111')
    assert.equal(s.avatarDataUri, undefined, '非图片扩展名应忽略')
  } finally { h.cleanup() }
})

test('头像-6 超过 512KB 被忽略', async () => {
  const h = await boot([SESSION('session-aaaa1111', '甲', { avatar: 'big.png' })], (home) => {
    // 513KB 的假 PNG（扩展名合法，体积超限）
    const buf = Buffer.alloc(513 * 1024, 0x41)
    writeFileSync(join(home, 'big.png'), buf)
  })
  try {
    const s = sessionOf(await h.list(), 'session-aaaa1111')
    assert.equal(s.avatarDataUri, undefined, '超 512KB 应忽略')
  } finally { h.cleanup() }
})

test('头像-7 单会话头像失败不影响其他会话', async () => {
  const h = await boot([
    SESSION('session-aaaa1111', '甲', { avatar: 'missing.png' }),
    SESSION('session-bbbb2222', '乙', { avatar: 'ok.png' }),
  ], (home) => {
    writePng(join(home, 'ok.png'))
  })
  try {
    const data = await h.list()
    assert.equal(sessionOf(data, 'session-aaaa1111').avatarDataUri, undefined, '甲的应忽略')
    assert.ok(String(sessionOf(data, 'session-bbbb2222').avatarDataUri || '').startsWith('data:image/png'), '乙的应正常')
  } finally { h.cleanup() }
})

test('头像-8 归一阶段保留 avatar，非字符串/空串被丢弃', async () => {
  const { normalizeSessionEntry } = await import('../lib/core.js')

  // 配置写入会经过归一器；avatar 若在这里被丢掉，投影再怎么读也读不到。
  const kept = normalizeSessionEntry({ id: 'session-aaaa1111', name: '甲', avatar: ' me.png ' })
  assert.equal(kept.avatar, 'me.png', '应保留并 trim')

  const absent = normalizeSessionEntry({ id: 'session-aaaa1111', name: '甲' })
  assert.equal(absent.avatar, undefined, '未配不应凭空造字段')

  const bad = normalizeSessionEntry({ id: 'session-aaaa1111', name: '甲', avatar: 123 })
  assert.equal(bad.avatar, undefined, '非字符串应丢弃')

  const empty = normalizeSessionEntry({ id: 'session-aaaa1111', name: '甲', avatar: '   ' })
  assert.equal(empty.avatar, undefined, '空白串应丢弃')
})
