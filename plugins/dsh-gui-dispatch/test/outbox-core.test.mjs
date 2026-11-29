import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  decideOutboxAction,
  findSessionEntry,
  sessionKeyOf,
  timestampKey,
  outboxFilePath,
  renderOutboxDocument,
  writeFileAtomic,
  appendIndex,
  isArchived,
  pruneSessionDir,
  OUTBOX_MAX_FILES_PER_SESSION,
} from '../lib/outbox-core.js'

/**
 * 落盘守卫 · 判定链与纯函数（对应设计文档「验收」1-6 的底层能力）
 */

const book = {
  workspaces: [
    {
      id: 'ws-a',
      name: 'A组',
      sessions: [
        { id: 'session-arch', name: '执行官', archive: true, reportTo: 'session-boss' },
        { id: 'session-noreport', name: '审查官', archive: true, reportTo: null },
        { id: 'session-off', name: '计划官', archive: false, reportTo: 'session-boss' },
        { id: 'session-absent-field', name: '未设字段' },
      ],
    },
  ],
}

test('落盘-1 findSessionEntry 命中会话并带回所属工作区', () => {
  const hit = findSessionEntry(book, 'session-arch')
  assert.equal(hit.session.name, '执行官')
  assert.equal(hit.workspace.name, 'A组')
})

test('落盘-3 未登记会话 -> skip(session-not-registered)', () => {
  const d = decideOutboxAction(book, 'session-wild-not-in-book')
  assert.equal(d.action, 'skip')
  assert.equal(d.reason, 'session-not-registered')
})

test('落盘-4 archive=false -> skip(archive-disabled)', () => {
  const d = decideOutboxAction(book, 'session-off')
  assert.equal(d.action, 'skip')
  assert.equal(d.reason, 'archive-disabled')
})

test('落盘-4b archive 字段缺省视为 false -> skip', () => {
  const d = decideOutboxAction(book, 'session-absent-field')
  assert.equal(d.action, 'skip')
  assert.equal(d.reason, 'archive-disabled')
})

test('落盘-5 archive=true + reportTo=null -> archive 且 reportTo 为 null（落盘不通知）', () => {
  const d = decideOutboxAction(book, 'session-noreport')
  assert.equal(d.action, 'archive')
  assert.equal(d.reportTo, null)
})

test('落盘-5b archive=true + reportTo 有值 -> archive 且带 reportTo', () => {
  const d = decideOutboxAction(book, 'session-arch')
  assert.equal(d.action, 'archive')
  assert.equal(d.reportTo, 'session-boss')
})

test('落盘-2 两会话的目录键互不相同（防串台）', () => {
  const a = sessionKeyOf('执行官', 'session-arch')
  const b = sessionKeyOf('审查官', 'session-noreport')
  assert.notEqual(a, b)
  // 即使显示名相同，session id 不同也必须分开
  assert.notEqual(sessionKeyOf('同名', 'session-x1'), sessionKeyOf('同名', 'session-x2'))
})

test('落盘-2b 目录键去除 Windows 非法字符', () => {
  const key = sessionKeyOf('a/b\\c:d*e?f"g<h>i|j', 'session-a1')
  assert.equal(/[<>:"/\\|?*]/.test(key), false, key)
})

test('落盘 timestampKey 形如 yyyyMMdd-HHmmss', () => {
  const key = timestampKey(new Date(2026, 9, 23, 18, 5, 7))
  assert.equal(key, '20261023-180507')
})

test('落盘 outboxFilePath 分层为 <ws>/<session>/<ts>-turnN.md', () => {
  const path = outboxFilePath('ROOT', { id: 'ws-a', name: 'A组' }, { id: 'session-arch', name: '执行官' }, 7, new Date(2026, 9, 23, 18, 5, 7))
  assert.ok(path.endsWith('turn7.md'), path)
  assert.ok(path.includes('20261023-180507'), path)
  assert.ok(path.includes('ROOT'), path)
})

test('落盘 renderOutboxDocument 含元信息与正文', () => {
  const doc = renderOutboxDocument({
    workspaceName: 'A组',
    sessionName: '执行官',
    sessionId: 'session-arch',
    turn: 3,
    text: '最终回复内容',
    ts: '2026-10-23T10:00:00.000Z',
  })
  assert.ok(doc.includes('# 执行官'))
  assert.ok(doc.includes('session: session-arch'))
  assert.ok(doc.includes('turn: 3'))
  assert.ok(doc.includes('最终回复内容'))
})

test('落盘-1b writeFileAtomic 写出内容且无残留 .tmp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ob-'))
  try {
    const file = join(dir, 'deep', 'nested', 'a.md')
    const bytes = writeFileAtomic(file, 'hello')
    assert.equal(bytes, 5)
    assert.equal(readFileSync(file, 'utf8'), 'hello')
    assert.equal(readdirSync(join(dir, 'deep', 'nested')).some((n) => n.endsWith('.tmp')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('落盘-6 同 turn 幂等：isArchived 识别已写记录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ob-idx-'))
  try {
    const index = join(dir, 'index.jsonl')
    assert.equal(isArchived(index, 'session-arch', 3), false, '索引不存在时应为 false')
    appendIndex(index, { sessionId: 'session-arch', turn: 3, path: 'x.md' })
    assert.equal(isArchived(index, 'session-arch', 3), true)
    assert.equal(isArchived(index, 'session-arch', 4), false, '不同 turn 不应互相影响')
    assert.equal(isArchived(index, 'session-other', 3), false, '不同会话不应互相影响')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('落盘-6b 索引末尾残行不影响判断', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ob-torn-'))
  try {
    const index = join(dir, 'index.jsonl')
    appendIndex(index, { sessionId: 's1', turn: 1 })
    appendIndex(index, { sessionId: 's1', turn: 2 })
    // 模拟写入中断留下的半行
    writeFileAtomic(index, readFileSync(index, 'utf8') + '{"sessionId":"s1","tu')
    assert.equal(isArchived(index, 's1', 1), true)
    assert.equal(isArchived(index, 's1', 3), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('落盘 修剪只保留最新 N 份', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ob-prune-'))
  try {
    const total = OUTBOX_MAX_FILES_PER_SESSION + 5
    for (let i = 0; i < total; i += 1) {
      writeFileAtomic(join(dir, `2026010${String(i).padStart(2, '0')}-000000-turn${i}.md`), 'x')
    }
    const removed = pruneSessionDir(dir)
    assert.equal(removed, 5)
    assert.equal(readdirSync(dir).filter((n) => n.endsWith('.md')).length, OUTBOX_MAX_FILES_PER_SESSION)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
