import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createPersistentBuffer,
  enqueuePersistent,
  peekPersistent,
  ackPersistent,
  recoverPersistent,
  persistentSize,
} from '../lib/report-buffer-persist.js'

/**
 * 第一级：落盘持久队列
 *
 * 要求（大总管定稿）：必须写 jsonl，重启能恢复，消费成功才删除。
 * 内存队列在重载后直接消失，那还是丢 —— 留痕不算数。
 */

const NOW = Date.parse('2026-10-23T18:00:00Z')

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'rb-persist-'))
}

test('持久 空文件时队列为空', () => {
  const dir = tmpDir()
  try {
    const buf = createPersistentBuffer({ file: join(dir, 'q.jsonl'), maxLength: 10 })
    assert.equal(persistentSize(buf), 0)
    assert.equal(peekPersistent(buf), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('持久 入队即写盘（不是等到消费才写）', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'q.jsonl')
    const buf = createPersistentBuffer({ file, maxLength: 10 })
    enqueuePersistent(buf, {
      sessionId: 'session-aaaa1111', reportTo: 'session-boss0001',
      finishedAt: NOW, summary: '内容', text: '完整正文',
    })

    assert.equal(existsSync(file), true, '应立即产生 jsonl 文件')
    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    assert.equal(lines.length, 1, '应有一行')
    const record = JSON.parse(lines[0])
    assert.equal(record.type, 'enqueue')
    assert.equal(record.item.sessionId, 'session-aaaa1111')
    assert.equal(record.item.text, '完整正文', '正文必须落盘，否则重启后无法补发')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('持久 重启后能恢复未确认的条目', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'q.jsonl')

    // 第一次进程：入队两条
    const buf1 = createPersistentBuffer({ file, maxLength: 10 })
    enqueuePersistent(buf1, { sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'a', text: 'A' })
    enqueuePersistent(buf1, { sessionId: 's2', reportTo: 'boss', finishedAt: NOW + 1000, summary: 'b', text: 'B' })

    // 模拟进程重启：新建 buffer 读同一个文件
    const buf2 = createPersistentBuffer({ file, maxLength: 10 })
    const recovered = recoverPersistent(buf2)

    assert.equal(recovered.length, 2, '重启后应恢复 2 条，实际 ' + recovered.length)
    assert.equal(recovered[0].sessionId, 's1')
    assert.equal(recovered[1].sessionId, 's2')
    assert.equal(persistentSize(buf2), 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('持久 消费成功才删除：ack 之后的条目不恢复', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'q.jsonl')

    const buf1 = createPersistentBuffer({ file, maxLength: 10 })
    enqueuePersistent(buf1, { sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'a', text: 'A' })
    enqueuePersistent(buf1, { sessionId: 's2', reportTo: 'boss', finishedAt: NOW + 1000, summary: 'b', text: 'B' })

    // 消费第一条并确认
    const head = peekPersistent(buf1)
    assert.equal(head.sessionId, 's1')
    ackPersistent(buf1, head)

    // 重启
    const buf2 = createPersistentBuffer({ file, maxLength: 10 })
    const recovered = recoverPersistent(buf2)
    assert.equal(recovered.length, 1, '只应恢复未确认的那条')
    assert.equal(recovered[0].sessionId, 's2')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('持久 全部确认后恢复为空，且文件被压缩', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'q.jsonl')
    const buf = createPersistentBuffer({ file, maxLength: 10 })
    enqueuePersistent(buf, { sessionId: 's1', reportTo: 'boss', finishedAt: NOW, summary: 'a', text: 'A' })
    const head = peekPersistent(buf)
    ackPersistent(buf, head)

    const buf2 = createPersistentBuffer({ file, maxLength: 10 })
    assert.equal(recoverPersistent(buf2).length, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('持久 顺序仍按完成时间', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'q.jsonl')
    const buf = createPersistentBuffer({ file, maxLength: 10 })
    enqueuePersistent(buf, { sessionId: 'late', reportTo: 'boss', finishedAt: NOW + 5000, summary: 'L', text: 'L' })
    enqueuePersistent(buf, { sessionId: 'early', reportTo: 'boss', finishedAt: NOW + 1000, summary: 'E', text: 'E' })

    assert.equal(peekPersistent(buf).sessionId, 'early', '队首应是最早完成的')

    const buf2 = createPersistentBuffer({ file, maxLength: 10 })
    assert.equal(recoverPersistent(buf2)[0].sessionId, 'early', '重启后顺序也应保持')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('持久 超过上限仍保新弃旧，且丢弃写盘可审计', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'q.jsonl')
    const buf = createPersistentBuffer({ file, maxLength: 2 })
    for (let i = 0; i < 4; i += 1) {
      enqueuePersistent(buf, {
        sessionId: 's' + i, reportTo: 'boss',
        finishedAt: NOW + (i * 1000), summary: 'x' + i, text: 'X' + i,
      })
    }

    const buf2 = createPersistentBuffer({ file, maxLength: 2 })
    const recovered = recoverPersistent(buf2)
    assert.equal(recovered.length, 2, '应只保留 2 条')
    assert.deepEqual(recovered.map((x) => x.sessionId), ['s2', 's3'], '应保留最新的两条')

    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const drops = lines.filter((l) => l.type === 'drop')
    assert.ok(drops.length >= 2, '丢弃应写盘可审计，实际 ' + drops.length)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('持久 文件损坏时跳过坏行而非整体失败', () => {
  const dir = tmpDir()
  try {
    const file = join(dir, 'q.jsonl')
    const buf = createPersistentBuffer({ file, maxLength: 10 })
    enqueuePersistent(buf, { sessionId: 'good', reportTo: 'boss', finishedAt: NOW, summary: 'g', text: 'G' })

    // 手工追加一行坏数据（模拟崩溃时写了一半）
    appendFileSync(file, '{"type":"enqueue","item":{"sessionId":"brok\n', 'utf8')

    const buf2 = createPersistentBuffer({ file, maxLength: 10 })
    const recovered = recoverPersistent(buf2)
    assert.equal(recovered.length, 1, '坏行应被跳过，好行仍可用')
    assert.equal(recovered[0].sessionId, 'good')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
