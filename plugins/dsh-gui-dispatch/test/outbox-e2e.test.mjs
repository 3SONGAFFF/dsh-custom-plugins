import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { installOutbox } from '../lib/outbox.js'

/**
 * 落盘守卫 · 端到端验收（设计文档「验收」1-6）
 *
 * 用真实的 installOutbox + 假的 ctx.on 事件总线驱动，不依赖宿主。
 */

/** Build a minimal ctx that records the session/event handler. */
function makeBus() {
  let handler = null
  const ctx = {
    on(/** @type {string} */ name, /** @type {any} */ fn) {
      if (name === 'session/event') handler = fn
      return () => { handler = null }
    },
  }
  return {
    ctx,
    /** Fire one session event and wait for its async work. */
    async fire(/** @type {any} */ session, /** @type {any} */ event) {
      handler(session, event)
      // archiveTurn is fire-and-forget; give it a tick to finish.
      await new Promise((r) => setTimeout(r, 30))
    },
    get bound() { return handler !== null },
  }
}

/** A fake live session whose log ends with one assistant message. */
function sessionWith(id, text) {
  return {
    id,
    log: [
      { seq: 1, type: 'user/message', data: {} },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } },
      { seq: 3, type: 'turn/end', data: {} },
    ],
  }
}

/** Workspace book with two archiving sessions reporting to different bosses. */
function book() {
  return {
    workspaces: [
      {
        id: 'ws-a',
        name: 'A组',
        sessions: [
          { id: 'session-exec', name: '执行官', archive: true, reportTo: 'session-boss-exec' },
          { id: 'session-review', name: '审查官', archive: true, reportTo: null },
          { id: 'session-plan', name: '计划官', archive: false, reportTo: 'session-boss-plan' },
        ],
      },
    ],
  }
}

/** Read the final assistant text from a fake session. */
const readFinalText = (session) => {
  for (let i = session.log.length - 1; i >= 0; i -= 1) {
    const e = session.log[i]
    if (e.type !== 'assistant/message') continue
    const blocks = e.data?.message?.content ?? []
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('')
    if (text) return text
  }
  return ''
}

function setup(notify) {
  const root = mkdtempSync(join(tmpdir(), 'outbox-e2e-'))
  const bus = makeBus()
  const notes = []
  const dispose = installOutbox({
    ctx: bus.ctx,
    getConfig: book,
    root,
    readFinalText,
    notify: notify ?? (async (p) => { notes.push(p) }),
  })
  return { root, bus, notes, dispose }
}

/** All .md files under the outbox root. */
function mdFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, name.name)
      if (name.isDirectory()) walk(full)
      else if (name.name.endsWith('.md')) out.push(full)
    }
  }
  if (existsSync(root)) walk(root)
  return out
}

test('验收1 单会话一轮 -> 文件生成且内容一致', async () => {
  const { root, bus, dispose } = setup()
  try {
    await bus.fire(sessionWith('session-review', '审查结论：通过'), { type: 'turn/end', seq: 3 })
    const files = mdFiles(root)
    assert.equal(files.length, 1, '应恰好生成 1 个文件')
    const content = readFileSync(files[0], 'utf8')
    assert.ok(content.includes('审查结论：通过'), '文件应包含最终回复原文')
    assert.ok(content.includes('session: session-review'))
    assert.ok(content.includes('turn: 3'))
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收2 两会话并发 -> 各自目录各自文件，无覆盖', async () => {
  const { root, bus, dispose } = setup()
  try {
    await Promise.all([
      bus.fire(sessionWith('session-exec', '执行官输出'), { type: 'turn/end', seq: 3 }),
      bus.fire(sessionWith('session-review', '审查官输出'), { type: 'turn/end', seq: 3 }),
    ])
    const files = mdFiles(root)
    assert.equal(files.length, 2, '两个会话应各自生成文件')
    const contents = files.map((f) => readFileSync(f, 'utf8'))
    assert.ok(contents.some((c) => c.includes('执行官输出')), '应有执行官的文件')
    assert.ok(contents.some((c) => c.includes('审查官输出')), '应有审查官的文件')
    // 目录必须不同（防串台）
    const dirs = new Set(files.map((f) => join(f, '..')))
    assert.equal(dirs.size, 2, '两个会话必须落在不同目录')
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收3 未登记会话 -> 不产文件、不通知', async () => {
  const { root, bus, notes, dispose } = setup()
  try {
    await bus.fire(sessionWith('session-wild-unknown', '野会话内容'), { type: 'turn/end', seq: 3 })
    assert.equal(mdFiles(root).length, 0)
    assert.equal(notes.length, 0)
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收4 archive=false -> 不产文件、不通知', async () => {
  const { root, bus, notes, dispose } = setup()
  try {
    await bus.fire(sessionWith('session-plan', '计划官内容'), { type: 'turn/end', seq: 3 })
    assert.equal(mdFiles(root).length, 0)
    assert.equal(notes.length, 0)
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收5 reportTo=null -> 落盘但无通知', async () => {
  const { root, bus, notes, dispose } = setup()
  try {
    await bus.fire(sessionWith('session-review', '只落盘不汇报'), { type: 'turn/end', seq: 3 })
    assert.equal(mdFiles(root).length, 1, '应落盘')
    assert.equal(notes.length, 0, 'reportTo 为 null 时不得通知')
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收5b reportTo 有值 -> 落到该会话自己的上级，且只带摘要与路径', async () => {
  const { root, bus, notes, dispose } = setup()
  try {
    const longText = '长内容'.repeat(200)
    await bus.fire(sessionWith('session-exec', longText), { type: 'turn/end', seq: 3 })
    assert.equal(notes.length, 1, '应通知一次')
    const note = notes[0]
    assert.equal(note.reportTo, 'session-boss-exec', '只能通知自己的上级')
    assert.notEqual(note.reportTo, 'session-boss-plan', '绝不能冒到别人的上级')
    assert.ok(note.path.endsWith('.md'))
    // 通知正文由调用方组装，这里校验摘要长度受限、未携带全文
    assert.ok(String(note.text).length <= 2000, '不应把全文塞进通知')
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收6 同 turn 重复触发 -> 只写一次', async () => {
  const { root, bus, dispose } = setup()
  try {
    const session = sessionWith('session-review', '重复触发内容')
    await bus.fire(session, { type: 'turn/end', seq: 3 })
    await bus.fire(session, { type: 'turn/end', seq: 3 })
    await bus.fire(session, { type: 'turn/end', seq: 3 })
    assert.equal(mdFiles(root).length, 1, '同 session+turn 只能写一次')
    const index = readFileSync(join(root, 'index.jsonl'), 'utf8').trim().split('\n')
    assert.equal(index.length, 1, '索引也只能有一条')
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收6b 不同 turn 各自落盘', async () => {
  const { root, bus, dispose } = setup()
  try {
    await bus.fire(sessionWith('session-review', '第一轮'), { type: 'turn/end', seq: 3 })
    const s2 = sessionWith('session-review', '第二轮')
    s2.log[2].seq = 7
    await bus.fire(s2, { type: 'turn/end', seq: 7 })
    assert.equal(mdFiles(root).length, 2)
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收 非 turn/end 事件一律忽略', async () => {
  const { root, bus, dispose } = setup()
  try {
    await bus.fire(sessionWith('session-review', '内容'), { type: 'assistant/message', seq: 2 })
    assert.equal(mdFiles(root).length, 0)
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收 空回复不产生空文件', async () => {
  const { root, bus, dispose } = setup()
  try {
    const empty = { id: 'session-review', log: [{ seq: 1, type: 'turn/end', data: {} }] }
    await bus.fire(empty, { type: 'turn/end', seq: 1 })
    assert.equal(mdFiles(root).length, 0)
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('验收 索引记录可被 loadConfig 之外的读取方解析', async () => {
  const { root, bus, dispose } = setup()
  try {
    await bus.fire(sessionWith('session-exec', '索引校验'), { type: 'turn/end', seq: 3 })
    const lines = readFileSync(join(root, 'index.jsonl'), 'utf8').trim().split('\n')
    const rec = JSON.parse(lines[0])
    for (const key of ['ts', 'sessionId', 'workspace', 'turn', 'path', 'bytes']) {
      assert.ok(key in rec, '索引缺少字段 ' + key)
    }
    assert.equal(rec.sessionId, 'session-exec')
    assert.equal(rec.turn, 3)
    assert.ok(rec.bytes > 0)
  } finally {
    dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
