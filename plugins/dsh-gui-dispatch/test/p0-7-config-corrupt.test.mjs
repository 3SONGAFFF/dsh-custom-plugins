import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadConfig, saveConfig, isConfigReadOnly, resetConfigReadOnly } from '../lib/core.js'

/**
 * P0-7: 配置损坏静默清空
 *
 * 旧行为: loadConfig 解析失败 → console.error → 返回空配置。
 *   下一次 addWorkspace/addSession 调用 saveConfig 时，**用一个空配置覆盖掉
 *   用户的整个工作区/会话簿**，且没有任何提示。
 *
 * 新行为:
 *   1) 坏文件改名为 config.json.bak-<时间戳>（保留证据，可人工恢复）
 *   2) 返回空配置，但置「只读」标志
 *   3) saveConfig 一旦看到该标志就拒绝写入并抛错（config/read-only）
 */

function makeBadDir() {
  const dir = mkdtempSync(join(tmpdir(), 'gd-bad-'))
  const file = join(dir, 'config.json')
  writeFileSync(file, '{ this is not valid json ', 'utf8')
  return { dir, file }
}

test('P0-7 坏 JSON: 返回空配置并置只读', () => {
  resetConfigReadOnly()
  const { dir, file } = makeBadDir()
  try {
    const loaded = loadConfig(file)
    assert.deepEqual(loaded.workspaces, [])
    assert.equal(isConfigReadOnly(), true, '损坏后必须进入只读')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    resetConfigReadOnly()
  }
})

test('P0-7 坏 JSON: 原文件被改名为 .bak-<时间戳> 保留', () => {
  resetConfigReadOnly()
  const { dir, file } = makeBadDir()
  try {
    loadConfig(file)
    const backups = readdirSync(dir).filter((n) => n.startsWith('config.json.bak-'))
    assert.equal(backups.length, 1, '应恰好产生一个备份')
    const content = readFileSync(join(dir, backups[0]), 'utf8')
    assert.match(content, /not valid json/, '备份必须保留原始损坏内容')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    resetConfigReadOnly()
  }
})

test('P0-7 只读状态下 saveConfig 抛 config/read-only 且不写盘', () => {
  resetConfigReadOnly()
  const { dir, file } = makeBadDir()
  try {
    loadConfig(file)
    assert.throws(
      () => saveConfig({ version: 1, workspaces: [] }, file),
      (/** @type {any} */ e) => e.code === 'config/read-only',
    )
    // 原位置不应出现一个「新」的 config.json
    const entries = readdirSync(dir)
    assert.equal(entries.includes('config.json'), false, '只读时不得写出新配置')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    resetConfigReadOnly()
  }
})

test('P0-7 正常文件不触发只读', () => {
  resetConfigReadOnly()
  const dir = mkdtempSync(join(tmpdir(), 'gd-good-'))
  const file = join(dir, 'config.json')
  try {
    saveConfig({ version: 1, workspaces: [] }, file)
    loadConfig(file)
    assert.equal(isConfigReadOnly(), false)
    // 正常状态下仍可写
    assert.doesNotThrow(() => saveConfig({ version: 1, workspaces: [] }, file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
    resetConfigReadOnly()
  }
})

test('P0-7 文件不存在不算损坏', () => {
  resetConfigReadOnly()
  const dir = mkdtempSync(join(tmpdir(), 'gd-none-'))
  try {
    const loaded = loadConfig(join(dir, 'config.json'))
    assert.deepEqual(loaded.workspaces, [])
    assert.equal(isConfigReadOnly(), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    resetConfigReadOnly()
  }
})

/**
 * 补充：saveConfig 失败时不得留下可观测的副作用。
 *
 * createService().mutate() 若「先改内存 → 再 saveConfig」，一旦抛错，
 * 内存配置已被改脏，后续 list() 会展示未落盘的工作区。
 */
test('P0-7 只读时 saveConfig 抛错，且磁盘无新文件', () => {
  resetConfigReadOnly()
  const { dir, file } = makeBadDir()
  try {
    loadConfig(file)                      // 触发损坏处理 → 只读
    const before = readdirSync(dir).sort()
    assert.throws(
      () => saveConfig(/** @type {any} */ ({ version: 1, workspaces: [{ id: 'w', name: 'ghost', sessions: [] }] }), file),
      (/** @type {any} */ e) => e.code === 'config/read-only',
    )
    const after = readdirSync(dir).sort()
    assert.deepEqual(after, before, '只读时磁盘不应有任何变化')
    assert.equal(after.includes('config.json'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    resetConfigReadOnly()
  }
})
