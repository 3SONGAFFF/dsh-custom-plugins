import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CONFIG_VERSION,
  normalizeWorkspace,
  loadConfig,
  saveConfig,
  DEFAULT_LINES,
  DEFAULT_REPORT_BUFFER,
  migrateConfig,
} from '../lib/core.js'

/**
 * 阶段一 · 交付1：config.json v1 → v2 迁移（纯新增字段，旧行为不变）
 */

function tmpConfig(initial) {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-v2-'))
  const file = join(dir, 'config.json')
  if (initial !== undefined) writeFileSync(file, JSON.stringify(initial, null, 2), 'utf8')
  return { dir, file }
}

test('迁移 v2 版本号为 2', () => {
  assert.equal(CONFIG_VERSION, 2)
})

test('迁移 旧会话字段全部保留（archive / reportTo 不被丢弃）', () => {
  const ws = normalizeWorkspace({
    id: 'ws-a',
    name: 'A组',
    sessions: [
      { id: 'session-1', name: '执行官', role: '执行', archive: true, reportTo: 'session-boss', createdAt: 111 },
    ],
  })
  const s = ws.sessions[0]
  assert.equal(s.archive, true, 'archive 必须保留')
  assert.equal(s.reportTo, 'session-boss', 'reportTo 必须保留')
  assert.equal(s.createdAt, 111, 'createdAt 必须保留')
})

test('迁移 新会话补齐通讯口默认值（默认关闭通讯）', () => {
  const ws = normalizeWorkspace({
    id: 'ws-a',
    name: 'A组',
    sessions: [{ id: 'session-1', name: '执行官' }],
  })
  const s = ws.sessions[0]
  assert.deepEqual(s.lines, DEFAULT_LINES)
  assert.deepEqual(s.peers, [])
  assert.deepEqual(s.acceptFrom, [])
  assert.equal(s.acceptExternal, false, '决断1：外部调用默认禁止')
  assert.equal(s.isSupervisor, false, '决断5：默认非总管')
})

test('迁移 DEFAULT_LINES 是 1 条且启用', () => {
  assert.equal(DEFAULT_LINES.count, 1)
  assert.equal(DEFAULT_LINES.enabled, true)
})

test('迁移 工作区补齐 reportBuffer 默认值', () => {
  const ws = normalizeWorkspace({ id: 'ws-a', name: 'A组', sessions: [] })
  assert.deepEqual(ws.reportBuffer, DEFAULT_REPORT_BUFFER)
  assert.equal(DEFAULT_REPORT_BUFFER.maxLength, 100)
  assert.equal(DEFAULT_REPORT_BUFFER.timeoutMs, 30000)
  assert.equal(DEFAULT_REPORT_BUFFER.maxRetries, 2)
  assert.equal(DEFAULT_REPORT_BUFFER.minIntervalMs, 1200)
})

test('迁移 已有通讯口字段不被覆盖', () => {
  const ws = normalizeWorkspace({
    id: 'ws-a',
    name: 'A组',
    sessions: [{
      id: 'session-1',
      name: '总管',
      lines: { count: 3, enabled: false },
      peers: ['*'],
      acceptFrom: ['session-2'],
      acceptExternal: true,
      isSupervisor: true,
    }],
  })
  const s = ws.sessions[0]
  assert.deepEqual(s.lines, { count: 3, enabled: false })
  assert.deepEqual(s.peers, ['*'])
  assert.deepEqual(s.acceptFrom, ['session-2'])
  assert.equal(s.acceptExternal, true)
  assert.equal(s.isSupervisor, true)
})

test('迁移 幂等：连续规范化两次结果一致', () => {
  const input = { id: 'ws-a', name: 'A组', sessions: [{ id: 'session-1', name: 'x', archive: true }] }
  const once = normalizeWorkspace(input)
  const twice = normalizeWorkspace(JSON.parse(JSON.stringify(once)))
  assert.deepEqual(twice, once)
})

test('迁移 v1 文件整体迁移后 version=2 且字段齐全', () => {
  const { dir, file } = tmpConfig({
    version: 1,
    workspaces: [{
      id: 'ws-old',
      name: '旧组',
      sessions: [{ id: 'session-old', name: '老会话', role: 'r', archive: true, reportTo: null }],
    }],
  })
  try {
    const cfg = loadConfig(file)
    assert.equal(cfg.version, 2)
    const s = cfg.workspaces[0].sessions[0]
    assert.equal(s.archive, true, '旧字段保留')
    assert.deepEqual(s.lines, DEFAULT_LINES, '新字段补齐')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('迁移 migrateConfig 对已是 v2 的配置零改动', () => {
  const v2 = {
    version: 2,
    workspaces: [{
      id: 'w',
      name: 'W',
      sessions: [{ id: 's', name: 'S', lines: { count: 2, enabled: true }, peers: [], acceptFrom: [] }],
      reportBuffer: { maxLength: 50, timeoutMs: 1000, maxRetries: 1, minIntervalMs: 100 },
    }],
  }
  const out = migrateConfig(JSON.parse(JSON.stringify(v2)))
  assert.equal(out.version, 2)
  assert.deepEqual(out.workspaces[0].sessions[0].lines, { count: 2, enabled: true })
  assert.equal(out.workspaces[0].reportBuffer.maxLength, 50)
})

test('迁移 保存后再读回，通讯口字段完整', () => {
  const { dir, file } = tmpConfig()
  try {
    saveConfig(/** @type {any} */ ({
      version: 2,
      workspaces: [{
        id: 'w',
        name: 'W',
        sessions: [{ id: 's', name: 'S', lines: { count: 5, enabled: true }, peers: ['session-x'], acceptFrom: [] }],
      }],
    }), file)
    const back = loadConfig(file)
    assert.equal(back.workspaces[0].sessions[0].lines.count, 5)
    assert.deepEqual(back.workspaces[0].sessions[0].peers, ['session-x'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
