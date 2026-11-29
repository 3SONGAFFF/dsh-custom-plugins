import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  compileRules,
  diffRules,
  writeCommState,
  readCommState,
  commStatePath,
} from '../lib/comm-core.js'

/**
 * 阶段一 · 交付4：检测器 + comm-state.json
 *
 * 检测器比对「UI 配置编译结果」与「运行时规则表」；状态是缓存，不是规则源。
 */

function tmpRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'comm-state-'))
  return { dir, file: join(dir, 'comm-state.json') }
}

function sampleBook(auth = true) {
  return {
    version: 2,
    workspaces: [{
      id: 'ws-a',
      name: 'A组',
      sessions: [
        { id: 'session-aaaa1111', name: 'A', lines: { count: 1, enabled: true }, peers: auth ? ['session-bbbb2222'] : [], acceptFrom: [], acceptExternal: false, isSupervisor: false },
        { id: 'session-bbbb2222', name: 'B', lines: { count: 1, enabled: true }, peers: [], acceptFrom: auth ? ['session-aaaa1111'] : [], acceptExternal: false, isSupervisor: false },
        { id: 'session-boss9999', name: '总管', lines: { count: 2, enabled: true }, peers: ['*'], acceptFrom: [], acceptExternal: false, isSupervisor: true },
      ],
    }],
  }
}

test('检测器 commStatePath 指向 gui-dispatch/comm-state.json', () => {
  const p = commStatePath('C:/example/dsh-profile')
  assert.ok(p.endsWith('comm-state.json'), p)
  assert.ok(p.includes('gui-dispatch'), p)
})

test('检测器 写入后可读回，字段完整', () => {
  const { dir, file } = tmpRoot()
  try {
    const rules = compileRules(sampleBook())
    writeCommState(file, rules)
    const state = readCommState(file)
    assert.equal(state.configHash, rules.hash, "状态用 configHash 字段名")
    assert.deepEqual(state.wildcardSessions, rules.wildcardSessions)
    assert.equal(typeof state.compiledAt, 'string')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('检测器 状态文件不存在时返回 null，不抛错', () => {
  const { dir, file } = tmpRoot()
  try {
    assert.equal(readCommState(file), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('检测器 损坏状态文件返回 null，不抛错', () => {
  const { dir, file } = tmpRoot()
  try {
    writeFileSync(file, '{ not json', 'utf8')
    assert.equal(readCommState(file), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('检测器 记录通配会话，供 UI 标徽标（决断5）', () => {
  const { dir, file } = tmpRoot()
  try {
    const rules = compileRules(sampleBook())
    writeCommState(file, rules)
    const state = readCommState(file)
    assert.ok(state.wildcardSessions.includes('session-boss9999'), JSON.stringify(state.wildcardSessions))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('检测器 授权变化时 diffRules 报不同步', () => {
  const before = compileRules(sampleBook(true))
  const after = compileRules(sampleBook(false))
  const diff = diffRules(before, after)
  assert.equal(diff.inSync, false)
  assert.ok(diff.removed.length > 0, JSON.stringify(diff.removed))
})

test('检测器 状态是可重建缓存：删掉不影响 compileRules 结果', () => {
  const { dir, file } = tmpRoot()
  try {
    const book = sampleBook()
    const rules1 = compileRules(book)
    writeCommState(file, rules1)
    rmSync(file, { force: true })
    const rules2 = compileRules(book)
    assert.equal(rules1.hash, rules2.hash, '规则来源是 config，不是状态文件')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('检测器 状态文件只含缓存字段，不含规则明文', () => {
  const { dir, file } = tmpRoot()
  try {
    const rules = compileRules(sampleBook())
    writeCommState(file, rules)
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    // 边集合不应被完整写进状态文件（大且易腐）
    assert.equal('edges' in raw, false, '状态文件不应包含 edges 全集')
    assert.ok(Array.isArray(raw.wildcardSessions))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('检测器 写入是原子的：不留下 .tmp', () => {
  const { dir, file } = tmpRoot()
  try {
    writeCommState(file, compileRules(sampleBook()))
    assert.equal(existsSync(file + '.tmp'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
