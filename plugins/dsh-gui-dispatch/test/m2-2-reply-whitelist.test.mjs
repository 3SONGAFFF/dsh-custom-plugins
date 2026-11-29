import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isGuiSession, assertReplyTargetAllowed, replyTargetFlag } from '../lib/core.js'

/**
 * M2-2: 回执目标白名单（防内部回执冒到用户聊天）
 *
 * 问题: 若 replyTo 是 IM 会话（im:weixin:... / im:feishu:...），回执会被
 * `sessionController.prompt()` 当成一条真实用户消息投进那个 IM 会话，
 * 进而触发 IM 网关向用户的微信/飞书发出消息。
 *
 * 实证: `$DSH_HOME/dsh-im-connect/gateway.log` 中有 100 条
 *   `[feishu_7132408b7971] 助手消息为空 im:feishu...`
 * 这正是回执唤醒 IM 会话、IM 侧又无内容可发所留下的痕迹。
 *
 * 要求:
 *  - 默认只允许 GUI 会话（`session-` 前缀）作为 replyTo
 *  - IM 会话需显式 allowImReceipt: true
 *  - 允许时在审计里标 im-receipt
 */

test('M2-2 session- 前缀判为 GUI 会话', () => {
  assert.equal(isGuiSession('session-a6431db8-4407-4de0-b0d9-5d297cf8e7ec'), true)
  assert.equal(isGuiSession('session-aaaa1111'), true)
})

test('M2-2 im: 前缀判为非 GUI 会话', () => {
  assert.equal(isGuiSession('im:feishu_7132408b7971:dm:1:oc_y'), false)
  assert.equal(isGuiSession('im:weixin_cea9a7a54b31:dm:1792701013754:o9@im.wechat'), false)
})

test('M2-2 非字符串/null 不算 GUI 会话', () => {
  assert.equal(isGuiSession(null), false)
  assert.equal(isGuiSession(undefined), false)
  assert.equal(isGuiSession(''), false)
  assert.equal(isGuiSession(123), false)
})

test('M2-2 默认拒绝 IM 回执目标 → dispatch/im-receipt-blocked', () => {
  assert.throws(
    () => assertReplyTargetAllowed('im:feishu_x:dm:1:oc_y', false),
    (/** @type {any} */ e) => e.code === 'dispatch/im-receipt-blocked',
  )
})

test('M2-2 显式 allowImReceipt 放行 IM 回执', () => {
  assert.doesNotThrow(() => assertReplyTargetAllowed('im:feishu_x:dm:1:oc_y', true))
})

test('M2-2 GUI 会话无论是否 allowImReceipt 都放行', () => {
  assert.doesNotThrow(() => assertReplyTargetAllowed('session-aaaa1111', false))
  assert.doesNotThrow(() => assertReplyTargetAllowed('session-aaaa1111', true))
})

test('M2-2 无 replyTo（null）放行', () => {
  assert.doesNotThrow(() => assertReplyTargetAllowed(null, false))
  assert.doesNotThrow(() => assertReplyTargetAllowed(undefined, false))
})

test('M2-2 审计标记：IM 回执标 im-receipt，GUI 回执无标记', () => {
  assert.equal(replyTargetFlag('im:feishu_x:dm:1:oc_y'), 'im-receipt')
  assert.equal(replyTargetFlag('session-aaaa1111'), null)
  assert.equal(replyTargetFlag(null), null)
})

/* ---------------- 修正语义：回执回给 caller 自身始终允许 ---------------- */

/**
 * 原实现把 replyTo 一律限定为 GUI 会话，但派单方（例如大总管）本身就是 IM 会话，
 * 导致它收不到回执、汇报断链。
 *
 * 正确语义：
 *  - replyTo === caller（回给自己派活的那个会话）→ 始终允许，不论是否 IM
 *  - replyTo 是第三方 IM 会话（≠ caller）→ 仍需 allowImReceipt: true
 */

const FEISHU_CALLER = 'im:feishu_7132408b7971:dm:1792732790917:oc_39123c3d7148cd29fd59a877fef26cc8'
const WEIXIN_OTHER = 'im:weixin_cea9a7a54b31:dm:1792701013754:o9cq80_e@im.wechat'

test('M2-2修正 caller 是 IM、replyTo 同值 → 允许', () => {
  assert.doesNotThrow(() => assertReplyTargetAllowed(FEISHU_CALLER, false, FEISHU_CALLER))
})

test('M2-2修正 caller 是 IM、replyTo 换成另一个 IM → 拒绝', () => {
  assert.throws(
    () => assertReplyTargetAllowed(WEIXIN_OTHER, false, FEISHU_CALLER),
    (/** @type {any} */ e) => e.code === 'dispatch/im-receipt-blocked',
  )
})

test('M2-2修正 caller 是 IM、replyTo 是第三方 IM 但显式授权 → 允许', () => {
  assert.doesNotThrow(() => assertReplyTargetAllowed(WEIXIN_OTHER, true, FEISHU_CALLER))
})

test('M2-2修正 caller 是 GUI、replyTo 是 IM → 仍拒绝（回到原默认）', () => {
  assert.throws(
    () => assertReplyTargetAllowed(FEISHU_CALLER, false, 'session-caller0001'),
    (/** @type {any} */ e) => e.code === 'dispatch/im-receipt-blocked',
  )
})

test('M2-2修正 无 caller 信息时，IM replyTo 仍需授权', () => {
  assert.throws(
    () => assertReplyTargetAllowed(FEISHU_CALLER, false, null),
    (/** @type {any} */ e) => e.code === 'dispatch/im-receipt-blocked',
  )
})

test('M2-2修正 GUI replyTo 无论 caller 如何都放行', () => {
  assert.doesNotThrow(() => assertReplyTargetAllowed('session-aaaa1111', false, FEISHU_CALLER))
  assert.doesNotThrow(() => assertReplyTargetAllowed('session-aaaa1111', false, null))
})

test('M2-2修正 审计 self 标记', () => {
  const isSelf = (replyTo, caller) => typeof caller === 'string' && caller !== '' && replyTo === caller
  assert.equal(isSelf(FEISHU_CALLER, FEISHU_CALLER), true)
  assert.equal(isSelf(WEIXIN_OTHER, FEISHU_CALLER), false)
  assert.equal(isSelf('session-a1', null), false)
})
