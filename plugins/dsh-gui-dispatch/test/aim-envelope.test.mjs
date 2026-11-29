import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  AIM_VERSION,
  makeEnvelope,
  validateEnvelope,
  findImperative,
  envelopeToText,
  isEnvelopeText,
  parseEnvelopeText,
  clipAtWordBoundary,
  redactImperative,
  NEED_TYPES,
  ENVELOPE_KINDS,
} from '../lib/aim-envelope.js'

/**
 * 回执结构化信封（AIM v1）
 *
 * 背景：回执原来是一句话文本，天然可以夹带「请你做 X」这种指令，
 * 接收端无法区分「汇报」和「命令」。改成结构化信封后：
 *   - 陈述部分只能在 summary（禁祈使句）
 *   - 要对方做什么只能进 needs[]，type 限枚举
 *   - 非法信封直接丢弃并写审计
 */

const BASE = {
  inReplyTo: 'dispatch-abc',
  from: 'session-aaaa1111',
  to: 'session-bbbb2222',
  kind: 'report',
  status: 'ok',
  summary: '三处校验已补齐，验证通过。',
  elapsedMs: 1234,
}

/* ---------------- 生成 ---------------- */

test('信封-生成 含全部必需字段', () => {
  const env = makeEnvelope(BASE)
  assert.equal(env.v, AIM_VERSION)
  assert.equal(typeof env.id, 'string')
  assert.ok(env.id.length > 0)
  assert.equal(env.in_reply_to, 'dispatch-abc')
  assert.equal(env.from, 'session-aaaa1111')
  assert.equal(env.to, 'session-bbbb2222')
  assert.equal(env.kind, 'report')
  assert.equal(env.status, 'ok')
  assert.equal(env.summary, '三处校验已补齐，验证通过。')
  assert.equal(env.elapsed_ms, 1234)
  assert.equal(env.hop, 1)
  assert.ok(Array.isArray(env.evidence))
  assert.ok(Array.isArray(env.risk))
  assert.ok(Array.isArray(env.needs))
})

test('信封-生成 每次 id 不同', () => {
  const a = makeEnvelope(BASE)
  const b = makeEnvelope(BASE)
  assert.notEqual(a.id, b.id)
})

test('信封-生成 可携带 evidence/risk/needs', () => {
  const env = makeEnvelope({
    ...BASE,
    kind: 'blocked',
    status: 'failed',
    evidence: [{ commit: 'abc123', command: 'npm run verify', result: '红' }],
    risk: ['可能重复推送'],
    needs: [{ type: 'approval', ask: '是否允许改 im-connect' }],
  })
  assert.equal(env.evidence.length, 1)
  assert.equal(env.evidence[0].commit, 'abc123')
  assert.deepEqual(env.risk, ['可能重复推送'])
  assert.equal(env.needs[0].type, 'approval')
})

test('信封-生成 needs 的 type 必须在枚举内', () => {
  assert.deepEqual([...NEED_TYPES].sort(), ['approval', 'credential', 'info', 'restart'])
  assert.throws(
    () => makeEnvelope({ ...BASE, needs: [{ type: 'do-it', ask: 'x' }] }),
    /needs|type/i,
  )
})

test('信封-生成 kind 必须在枚举内', () => {
  assert.deepEqual([...ENVELOPE_KINDS].sort(), ['ack', 'blocked', 'question', 'report'])
  assert.throws(() => makeEnvelope({ ...BASE, kind: 'command' }), /kind/i)
})

/* ---------------- 禁词 ---------------- */

test('禁词 短语级标记全部能被识别', () => {
  for (const phrase of [
    '请用户', '请大总管', '请确认', '请重试', '请立即', '请务必',
    '必须', '务必', '记得', '需要你', '你应该', '你要', '你得',
  ]) {
    assert.ok(findImperative('这里' + phrase + '做某事') !== null, phrase + ' 应被识别')
  }
})

test('禁词 单字「你」「请」不再误伤日常语句', () => {
  // 这是本次修正的核心：旧实现把单字列为禁词，普通句子也会被整段省略
  assert.equal(findImperative('你之前提的那个问题改好了。'), null)
  assert.equal(findImperative('请查收。'), null, '「请查收」不在短语表里，不应误伤')
  assert.equal(findImperative('三处校验已补齐，475 项测试全绿。'), null)
})

test('禁词 summary 含「请确认」的信封被拒', () => {
  const env = makeEnvelope(BASE)
  const bad = { ...env, summary: '已完成，请确认。' }
  const verdict = validateEnvelope(bad)
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason, 'imperative-in-summary')
  assert.ok(verdict.detail.includes('请确认'))
})

test('禁词 summary 含「你应该」被拒', () => {
  const env = makeEnvelope(BASE)
  const verdict = validateEnvelope({ ...env, summary: '这件事你应该先确认。' })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason, 'imperative-in-summary')
})

test('禁词 普通日常语句不再被拒（旧实现会误杀）', () => {
  const env = makeEnvelope(BASE)
  const verdict = validateEnvelope({ ...env, summary: '你之前提的那个问题改好了。' })
  assert.equal(verdict.ok, true, '这句话不是指令，不该被拒')
})

test('禁词 陈述句正常通过', () => {
  const env = makeEnvelope({ ...BASE, summary: '三处校验已补齐，475 项测试全绿。' })
  assert.equal(validateEnvelope(env).ok, true)
})

test('禁词 summary 超长（>120 字）被拒', () => {
  const env = makeEnvelope(BASE)
  const verdict = validateEnvelope({ ...env, summary: '一'.repeat(121) })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason, 'summary-too-long')
})

/* ---------------- 字段校验 ---------------- */

test('校验 缺字段被拒', () => {
  for (const field of ['v', 'id', 'in_reply_to', 'from', 'to', 'kind', 'status', 'summary', 'hop']) {
    const env = makeEnvelope(BASE)
    delete env[field]
    const verdict = validateEnvelope(env)
    assert.equal(verdict.ok, false, '缺 ' + field + ' 应被拒')
    assert.equal(verdict.reason, 'missing-field')
    assert.ok(String(verdict.detail).includes(field))
  }
})

test('校验 status 非法值被拒', () => {
  const env = makeEnvelope(BASE)
  const verdict = validateEnvelope({ ...env, status: 'maybe' })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason, 'bad-status')
})

test('校验 v 不是 1 被拒', () => {
  const env = makeEnvelope(BASE)
  const verdict = validateEnvelope({ ...env, v: 2 })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason, 'unsupported-version')
})

test('校验 合法信封通过', () => {
  const env = makeEnvelope(BASE)
  assert.equal(validateEnvelope(env).ok, true)
})

/* ---------------- 文本序列化 ---------------- */

test('序列化 可往返（含禁词检查）', () => {
  const env = makeEnvelope({ ...BASE, summary: '三处校验已补齐。' })
  const text = envelopeToText(env)
  assert.ok(isEnvelopeText(text), '应能以信封文本被识别')
  const parsed = parseEnvelopeText(text)
  assert.equal(parsed.summary, env.summary)
  assert.equal(parsed.kind, env.kind)
})

test('序列化 纯文本回执不被当成信封', () => {
  assert.equal(isEnvelopeText('【gui-dispatch 回执】目标=x 状态=done'), false)
})

/* ---------------- 净化（不整段丢弃） ---------------- */

test('净化 日常语句原样保留', () => {
  assert.equal(redactImperative('你之前提的那个问题改好了。'), '你之前提的那个问题改好了。')
  assert.equal(redactImperative('三处校验已补齐，475 项测试全绿。'), '三处校验已补齐，475 项测试全绿。')
})

test('净化 命中句被替换成省略号，其余上下文保留', () => {
  const got = redactImperative('已完成，请确认。')
  assert.equal(got, '已完成，…', '应保留「已完成」这个上下文')
  assert.ok(!got.includes('请确认'))
})

test('净化 整句都是指令时整句去掉（连着动词一起）', () => {
  // 只删「请务必」会留下「重启宿主复核」，那仍然是命令
  const got = redactImperative('请务必重启宿主复核。')
  assert.equal(got, '…')
  assert.ok(!got.includes('重启'))
})

test('净化 多句文本只去掉命中那一句', () => {
  const got = redactImperative('第一处好了。请重试第二步。第三处也好。')
  assert.ok(got.includes('第一处好了'), '未命中的句子应保留: ' + got)
  assert.ok(got.includes('第三处也好'), '未命中的句子应保留: ' + got)
  assert.ok(!got.includes('请重试'))
})

test('净化 净化后不再含禁词（可重复净化到收敛）', () => {
  const cases = [
    '已完成，请确认。',
    '请务必重启宿主复核。',
    '这件事你应该先确认。',
    'A 完成了。请你记得复查。B 也完成了。',
  ]
  for (const c of cases) {
    const once = redactImperative(c)
    assert.equal(findImperative(once), null, '净化后不应再命中: ' + once)
  }
})

test('净化 空串与非字符串安全', () => {
  assert.equal(redactImperative(''), '')
  assert.equal(redactImperative(null), '')
  assert.equal(redactImperative(undefined), '')
})


/* ---------------- 正常词不误拒 ---------------- */

test('禁词 「申请」「你的」这类正常词不被拒', () => {
  const words = [
    '已提交申请，等待审批。',
    '你的之前的意见已采纳。',
    '请查收附件。',
    '你的建议已采纳。',
    '申请与审批流程已走完。',
  ]
  // 注意：「这项需要你的确认」不在此列——它确实含禁词「需要你」，是要求对方确认，理应被拦。
  for (const summary of words) {
    const env = makeEnvelope({ ...BASE, summary })
    const verdict = validateEnvelope(env)
    if (verdict.ok !== true) {
      assert.fail('正常语句被误拒: ' + summary + ' -> ' + verdict.reason)
    }
  }
})

/* ---------------- 截断不切词 ---------------- */

test('截断 英文按词边界截断，不出半个词', () => {
  const got = clipAtWordBoundary('the quick brown fox jumps over the lazy dog', 12)
  assert.equal(got, 'the quick…', '应截到完整单词: ' + got)
})

test('截断 suppress 这类含 s 的词不被吃字母', () => {
  // 旧 bug（/s+/g）会把 suppress 变成 " uppre "
  const got = clipAtWordBoundary('suppress lines and retry now', 10)
  assert.equal(got, 'suppress…')
  assert.equal(got.includes(' uppre'), false, '不应出现半个词')
})

test('截断 中文按字截断并加省略号', () => {
  const got = clipAtWordBoundary('一二三四五六七八九十', 5)
  assert.equal(got, '一二三四五…')
})

test('截断 不超长时原样返回，不加省略号', () => {
  assert.equal(clipAtWordBoundary('short text', 20), 'short text')
  assert.equal(clipAtWordBoundary('一二三', 10), '一二三')
})

test('截断 无空格可退时硬截（宁可截断也不返回空）', () => {
  assert.equal(clipAtWordBoundary('nospacesatallhere', 5), 'nospa…')
})

test('截断 结果长度不超过上限加一个省略号', () => {
  /** @type {Array<[string, number]>} */
  const pairs = [['the quick brown fox', 10], ['abcdefghij', 4], ['一二三四五六七八', 3]]
  for (const [text, max] of pairs) {
    const got = clipAtWordBoundary(text, max)
    assert.ok(got.length <= max + 1, '超长: ' + JSON.stringify(got) + ' max=' + max)
  }
})

test('截断 空值与零上限安全', () => {
  assert.equal(clipAtWordBoundary('', 10), '')
  assert.equal(clipAtWordBoundary(null, 10), '')
  assert.equal(clipAtWordBoundary('abc', 0), '')
})

/* ---------------- 净化后仍不超 120 ---------------- */

test('摘要 summary 超长时按词边界截断后仍合法', () => {
  const long = 'the quick brown fox '.repeat(10)
  const clipped = clipAtWordBoundary(long, 100)
  const env = makeEnvelope({ ...BASE, summary: clipped })
  const verdict = validateEnvelope(env)
  if (verdict.ok !== true) {
    assert.fail('截断后的摘要应合法: ' + verdict.reason)
  } else {
    assert.ok(true)
  }
})
