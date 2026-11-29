import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/**
 * 第一项：周期性唤醒路径必须下线
 *
 * 用户已批准取消定时心跳，改成「派活时才拉起睡眠会话」。
 * 旧的 setInterval 每 30 秒探活 + 可能唤醒，空闲也在消耗。
 */

const SRC = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')

test('下线 不再有 keepalive 周期性定时器', () => {
  // 旧实现在 ctx.effect 里 setInterval(tick, PROBE_INTERVAL_MS)
  const hasKeepaliveTimer = /setInterval\(tick,\s*PROBE_INTERVAL_MS\)/.test(SRC)
  assert.equal(hasKeepaliveTimer, false, 'keepalive 定时器应已删除')
})

test('下线 不再 import PROBE_INTERVAL_MS', () => {
  assert.equal(
    /^\s*PROBE_INTERVAL_MS,\s*$/m.test(SRC),
    false,
    '不再需要探活间隔常量',
  )
})

test('下线 keepalive 依赖的定时探活包裹已移除', () => {
  assert.equal(
    SRC.includes("'gui-dispatch: keepalive'"),
    false,
    'keepalive 定时器 effect 应已删除',
  )
})
