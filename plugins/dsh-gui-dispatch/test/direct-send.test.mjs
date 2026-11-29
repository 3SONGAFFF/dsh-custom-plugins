import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  chatIdFromReportTo,
  parseFeishuChannel,
  shouldUseDirectSend,
  createDirectSender,
} from '../lib/direct-send.js'

/**
 * 汇报直发（飞书）
 *
 * 全部 mock：不打真实飞书接口，不取真实凭据。
 *
 * 八条测试对应方案文档：
 *  1 token 缓存命中不重复取
 *  2 401 / 99991663 -> 刷新一次并重试一次
 *  3 发送成功
 *  4 超时不重试（结果未知）
 *  5 同一 reportId 并发只发一次
 *  6 间隔 <1.2s 的第二次 -> 等待
 *  7 凭据解析失败 -> unavailable（调用方据此回退旧路径）
 *  8 directSend 缺省 false
 */

const TOKEN_URL = 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal'
const SEND_URL = 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id'

/** Build a fake http that records calls and answers by script. */
function fakeHttp(script) {
  const calls = []
  const http = async (url, init, timeoutMs) => {
    calls.push({ url, init, timeoutMs })
    return script(url, init, calls.length)
  }
  return { http, calls }
}

/** A sender wired to a fake http and a fixed clock. */
function makeSender(overrides = {}) {
  const fake = overrides.http || fakeHttp((url) => (
    url === TOKEN_URL
      ? { status: 200, body: { code: 0, tenant_access_token: 'tok-1', expire: 7200 } }
      : { status: 200, body: { code: 0, data: { message_id: 'om_1' } } }
  ))
  let clock = overrides.startAt ?? 1_000_000
  const sleeps = []
  const sender = createDirectSender({
    http: fake.http,
    loadCredentials: overrides.loadCredentials || (async () => ({ appId: 'cli_x', appSecret: 'sec' })),
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms) },
    minIntervalMs: 1200,
    timeoutMs: 10000,
  })
  return {
    sender,
    calls: fake.calls,
    sleeps,
    advance: (ms) => { clock += ms },
  }
}

/* ---------------- 纯函数 ---------------- */

test('直发-0 reportTo 最后一段作为 chat_id', () => {
  assert.equal(
    chatIdFromReportTo('im:feishu_7132408b7971:dm:1792732790917:oc_39123c3d7148cd29fd59a877fef26cc8'),
    'oc_39123c3d7148cd29fd59a877fef26cc8',
  )
  assert.equal(chatIdFromReportTo(''), null)
  assert.equal(chatIdFromReportTo(null), null)
})

test('直发-0b 从 channels.json 解析 feishu 通道的 appId 与 appSecretRef', () => {
  const json = {
    version: 2,
    channels: {
      feishu_abc: { id: 'feishu_abc', platform: 'feishu', config: { appId: 'cli_1', appSecret: 'plain', appSecretRef: 'ref_1' } },
      other: { id: 'other', platform: 'weixin', config: {} },
    },
  }
  const got = parseFeishuChannel(json, 'feishu_abc')
  assert.deepEqual(got, { appId: 'cli_1', appSecretRef: 'ref_1' })
  assert.equal(parseFeishuChannel(json, 'nope'), null)
  assert.equal(parseFeishuChannel(null, 'feishu_abc'), null)
})

test('直发-0c directSend 缺省 false，只有 true 才走直发', () => {
  assert.equal(shouldUseDirectSend({}), false)
  assert.equal(shouldUseDirectSend({ directSend: false }), false)
  assert.equal(shouldUseDirectSend({ directSend: 'true' }), false, '必须是布尔 true')
  assert.equal(shouldUseDirectSend({ directSend: true }), true)
  assert.equal(shouldUseDirectSend(null), false)
})

/* ---------------- 1. token 缓存 ---------------- */

test('直发-1 token 缓存命中不重复取', async () => {
  const h = makeSender()
  await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })
  await h.sender.send({ reportId: 'r2', reportTo: 'im:x:dm:u:chat2', text: 'b' })

  const tokenCalls = h.calls.filter((c) => c.url === TOKEN_URL)
  assert.equal(tokenCalls.length, 1, 'token 应只取一次，实际 ' + tokenCalls.length)
})

test('直发-1b token 临近过期会重新取', async () => {
  const h = makeSender()
  await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })
  // 7200s 有效，过期前 5 分钟 = 6900s
  h.advance(7000 * 1000)
  await h.sender.send({ reportId: 'r2', reportTo: 'im:x:dm:u:chat2', text: 'b' })

  const tokenCalls = h.calls.filter((c) => c.url === TOKEN_URL)
  assert.equal(tokenCalls.length, 2, '过期后应重新取 token，实际 ' + tokenCalls.length)
})

/* ---------------- 2. 401 刷新重试 ---------------- */

test('直发-2 401 刷新一次并重试一次', async () => {
  let sendAttempt = 0
  const h = makeSender({
    http: fakeHttp((url) => {
      if (url === TOKEN_URL) return { status: 200, body: { code: 0, tenant_access_token: 'tok-' + Date.now(), expire: 7200 } }
      sendAttempt += 1
      if (sendAttempt === 1) return { status: 401, body: { code: 99991663, msg: 'token invalid' } }
      return { status: 200, body: { code: 0, data: { message_id: 'om_1' } } }
    }),
  })
  const result = await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })

  assert.equal(result.ok, true, '重试后应成功')
  assert.equal(sendAttempt, 2, '应重试一次')
  assert.equal(h.calls.filter((c) => c.url === TOKEN_URL).length, 2, '应刷新 token 一次')
})

test('直发-2b 重试后仍失败则不再试第三次', async () => {
  let sendAttempt = 0
  const h = makeSender({
    http: fakeHttp((url) => {
      if (url === TOKEN_URL) return { status: 200, body: { code: 0, tenant_access_token: 'tok', expire: 7200 } }
      sendAttempt += 1
      return { status: 401, body: { code: 99991663, msg: 'still invalid' } }
    }),
  })
  const result = await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })
  assert.equal(result.ok, false)
  assert.equal(sendAttempt, 2, '最多两次，实际 ' + sendAttempt)
})

/* ---------------- 3. 成功 ---------------- */

test('直发-3 发送成功返回 ok，正文与 receive_id 正确', async () => {
  const h = makeSender()
  const result = await h.sender.send({
    reportId: 'r1',
    reportTo: 'im:feishu_x:dm:u:oc_chat1',
    text: '汇报正文',
  })
  assert.equal(result.ok, true)

  const sendCall = h.calls.find((c) => c.url === SEND_URL)
  assert.ok(sendCall, '应调用发送接口')
  const body = JSON.parse(sendCall.init.body)
  assert.equal(body.receive_id, 'oc_chat1', 'receive_id 应取最后一段')
  assert.equal(body.msg_type, 'text')
  assert.deepEqual(JSON.parse(body.content), { text: '汇报正文' })
})

/* ---------------- 4. 超时不重试 ---------------- */

test('直发-4 超时标记为未知且不重试', async () => {
  let attempts = 0
  const h = makeSender({
    http: fakeHttp((url) => {
      if (url === TOKEN_URL) return { status: 200, body: { code: 0, tenant_access_token: 'tok', expire: 7200 } }
      attempts += 1
      return { timedOut: true }
    }),
  })
  const result = await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })

  assert.equal(result.ok, false)
  assert.equal(result.unknown, true, '超时应标记结果未知')
  assert.equal(attempts, 1, '超时不得重试，实际 ' + attempts)
})

/* ---------------- 5. 同 reportId 单飞 ---------------- */

test('直发-5 同一 reportId 并发两次只发一次', async () => {
  let sendAttempt = 0
  const h = makeSender({
    http: fakeHttp(async (url) => {
      if (url === TOKEN_URL) return { status: 200, body: { code: 0, tenant_access_token: 'tok', expire: 7200 } }
      sendAttempt += 1
      await new Promise((r) => setTimeout(r, 20))
      return { status: 200, body: { code: 0, data: { message_id: 'om_1' } } }
    }),
  })

  const [a, b] = await Promise.all([
    h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' }),
    h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' }),
  ])

  assert.equal(sendAttempt, 1, '并发也只能发一次，实际 ' + sendAttempt)
  assert.equal(a.ok, true)
  assert.equal(b.ok, true, '第二个应拿到同一结果而不是报错')
})

/* ---------------- 6. 节流 ---------------- */

test('直发-6 间隔不足 1.2 秒时等待补足', async () => {
  const h = makeSender()
  await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chatA', text: 'a' })
  h.advance(300)
  await h.sender.send({ reportId: 'r2', reportTo: 'im:x:dm:u:chatA', text: 'b' })

  assert.equal(h.sleeps.length, 1, '应等待一次')
  assert.equal(h.sleeps[0], 900, '应补足 1200-300=900ms，实际 ' + h.sleeps[0])
})

test('直发-6b 不同目标不互相节流', async () => {
  const h = makeSender()
  await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chatA', text: 'a' })
  h.advance(100)
  await h.sender.send({ reportId: 'r2', reportTo: 'im:x:dm:u:chatB', text: 'b' })
  assert.equal(h.sleeps.length, 0, '不同目标不该等待')
})

/* ---------------- 7. 凭据不可用 ---------------- */

test('直发-7 凭据解析失败返回 unavailable 且不发送', async () => {
  const h = makeSender({ loadCredentials: async () => null })
  const result = await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })

  assert.equal(result.ok, false)
  assert.equal(result.unavailable, true, '应标记凭据不可用')
  assert.equal(h.calls.length, 0, '不应发任何请求')
})

test('直发-7b 凭据解析抛错也归为 unavailable', async () => {
  const h = makeSender({ loadCredentials: async () => { throw new Error('vault locked') } })
  const result = await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })
  assert.equal(result.unavailable, true)
})

/* ---------------- 限流 ---------------- */

test('直发-8 飞书限流码标记 throttled', async () => {
  const h = makeSender({
    http: fakeHttp((url) => {
      if (url === TOKEN_URL) return { status: 200, body: { code: 0, tenant_access_token: 'tok', expire: 7200 } }
      return { status: 200, body: { code: 230020, msg: 'rate limited' } }
    }),
  })
  const result = await h.sender.send({ reportId: 'r1', reportTo: 'im:x:dm:u:chat1', text: 'a' })
  assert.equal(result.ok, false)
  assert.equal(result.throttled, true, '应标记限流，调用方可据此退避')
})

/* ---------------- 收窄版新增：凭据工厂 / sendText / IM 闸 ---------------- */

import { createCredentialResolver } from '../lib/direct-send.js'

test('凭据工厂 正常解析出 appId 与明文密钥', async () => {
  const resolve = createCredentialResolver({
    readChannelsFile: () => JSON.stringify({
      channels: {
        feishu_a: { id: 'feishu_a', platform: 'feishu', config: { appId: 'cli_1', appSecretRef: 'ref_1' } },
      },
    }),
    resolveRef: async (ref) => (ref === 'ref_1' ? 'plain-secret' : undefined),
  })
  assert.deepEqual(await resolve(), { appId: 'cli_1', appSecret: 'plain-secret' })
})

test('凭据工厂 文件读不到 / 非 feishu / 密钥取不到 一律返回 null', async () => {
  const broken = createCredentialResolver({
    readChannelsFile: () => { throw new Error('ENOENT') },
    resolveRef: async () => 'x',
  })
  assert.equal(await broken(), null)

  const noFeishu = createCredentialResolver({
    readChannelsFile: () => JSON.stringify({ channels: { w: { id: 'w', platform: 'weixin', config: {} } } }),
    resolveRef: async () => 'x',
  })
  assert.equal(await noFeishu(), null)

  const noSecret = createCredentialResolver({
    readChannelsFile: () => JSON.stringify({
      channels: { f: { id: 'f', platform: 'feishu', config: { appId: 'cli_1', appSecretRef: 'ref_1' } } },
    }),
    resolveRef: async () => { throw new Error('vault locked') },
  })
  assert.equal(await noSecret(), null)
})

test('sendText 按 chatId 直接发一条文本', async () => {
  const h = makeSender()
  const result = await h.sender.sendText('oc_chat9', '直发正文')
  assert.equal(result.ok, true)

  const sendCall = h.calls.find((c) => c.url === SEND_URL)
  const body = JSON.parse(sendCall.init.body)
  assert.equal(body.receive_id, 'oc_chat9')
  assert.deepEqual(JSON.parse(body.content), { text: '直发正文' })
})

test('sendText chatId 为空时直接拒绝，不发请求', async () => {
  const h = makeSender()
  const result = await h.sender.sendText('', 'x')
  assert.equal(result.ok, false)
  assert.equal(h.calls.length, 0)
})
