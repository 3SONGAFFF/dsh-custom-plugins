import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readBuildInfo } from '../lib/build-info.js'
import * as pluginModule from '../lib/index.js'

/**
 * C6：运行时版本戳
 *
 * 设置页底部显示当前加载的插件版本 + 构建时间（commit 短 hash），
 * 以后一眼能看出跑的是不是最新代码。
 */

test('C6 readBuildInfo 返回 version / commit / builtAt', () => {
  const info = readBuildInfo()
  assert.ok(info.version, '缺少 version')
  assert.ok('commit' in info, '缺少 commit')
  assert.ok('builtAt' in info, '缺少 builtAt')
})

test('C6 version 与 package.json 一致', async () => {
  const { readFileSync } = await import('node:fs')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const info = readBuildInfo()
  assert.equal(info.version, pkg.version)
})

test('C6 commit 是短 hash 或 unknown，不含换行', () => {
  const info = readBuildInfo()
  assert.equal(/[\r\n]/.test(String(info.commit)), false, 'commit 不应含换行')
  assert.ok(String(info.commit).length <= 40, 'commit 不应过长: ' + info.commit)
})

test('C6 builtAt 是可解析时间或 null', () => {
  const info = readBuildInfo()
  if (info.builtAt !== null) {
    assert.equal(Number.isNaN(Date.parse(info.builtAt)), false, 'builtAt 应为 ISO 时间: ' + info.builtAt)
  }
})

test('C6 后端暴露 GET /version', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ver-'))
  mkdirSync(join(home, 'gui-dispatch'), { recursive: true })
  writeFileSync(join(home, 'gui-dispatch', 'config.json'), JSON.stringify({ version: 2, workspaces: [] }), 'utf8')
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const mod = pluginModule
    const routes = []
    const disposers = []
    const ctx = {
      tools: { register: () => () => {} },
      get(/** @type {string} */ k) {
        if (k === 'webServer') return { register: (/** @type {any} */ r) => { routes.push(r); return () => {} } }
        if (k === 'sessions') return { get: () => undefined }
        if (k === 'agents') return { get: () => undefined }
        return undefined
      },
      on: () => () => {},
      effect(/** @type {any} */ fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
    }
    mod.apply(/** @type {any} */ (ctx), {})
    const route = routes.find((r) => r.path === '/api/gui-dispatch')
    const res = { status: 0, data: null, writeHead(c) { this.status = c }, end(t) { this.data = JSON.parse(t) } }
    await route.handler({
      method: 'GET',
      url: '/api/gui-dispatch/version',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:1', origin: 'dsh-app://app' },
      async *[Symbol.asyncIterator]() {},
    }, res)
    assert.equal(res.status, 200, JSON.stringify(res.data))
    assert.equal(res.data.version, readBuildInfo().version)
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(home, { recursive: true, force: true })
  }
})
