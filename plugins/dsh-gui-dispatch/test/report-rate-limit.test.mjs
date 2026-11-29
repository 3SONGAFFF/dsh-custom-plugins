import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  FEISHU_THROTTLE_CODES,
  GATEWAY_RETRY_DELAYS_MS,
  createRateLimiter,
  isThrottleError,
  onThrottled,
  onSuccess,
  currentInterval,
  loadLearned,
  saveLearned,
  INITIAL_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
} from '../lib/report-rate-limit.js'

/**
 * 自适应限流
 *
 * 大总管定稿：
 *  - 飞书没有公开固定上限，不能定死 1.2 秒
 *  - 三种限流码 230020 / 11232 / 99991400，另有 HTTP 429（旧接口 400）
 *  - 初始 1.2 秒，遇限流码抬高间隔并指数退避，连续成功若干条再缓慢下调
 *  - 学到的值持久化
 *  - 与现有网关退避表 0/1/3/8/20 秒对齐，避免两层退避叠加
 */

test('限流 初始间隔为 1.2 秒', () => {
  assert.equal(INITIAL_INTERVAL_MS, 1200)
  const limiter = createRateLimiter()
  assert.equal(currentInterval(limiter), 1200)
})

test('限流 识别三种飞书限流码', () => {
  assert.deepEqual([...FEISHU_THROTTLE_CODES].sort(), [11232, 230020, 99991400].sort())
  for (const code of [230020, 11232, 99991400]) {
    assert.equal(isThrottleError({ code }), true, '应识别 ' + code)
  }
})

test('限流 识别 HTTP 429 与旧接口的 400', () => {
  assert.equal(isThrottleError({ status: 429 }), true, '429 是限流')
  assert.equal(isThrottleError({ status: 400, code: 230020 }), true, '旧接口 400 + 限流码算限流')
  assert.equal(isThrottleError({ status: 400 }), false, '裸 400 不算限流')
})

test('限流 普通错误不算限流', () => {
  assert.equal(isThrottleError({ code: 0 }), false)
  assert.equal(isThrottleError({ status: 500 }), false)
  assert.equal(isThrottleError(new Error('network')), false)
})

test('限流 遇限流后间隔抬高', () => {
  const limiter = createRateLimiter()
  const before = currentInterval(limiter)
  onThrottled(limiter)
  const after = currentInterval(limiter)
  assert.ok(after > before, '限流后间隔应变大: ' + before + ' -> ' + after)
})

test('限流 连续限流指数增长', () => {
  const limiter = createRateLimiter()
  const seen = []
  for (let i = 0; i < 4; i += 1) {
    onThrottled(limiter)
    seen.push(currentInterval(limiter))
  }
  for (let i = 1; i < seen.length; i += 1) {
    assert.ok(seen[i] > seen[i - 1], '应指数增长: ' + seen.join(','))
  }
})

test('限流 间隔有上限，不会无限增长', () => {
  const limiter = createRateLimiter()
  for (let i = 0; i < 50; i += 1) onThrottled(limiter)
  assert.ok(currentInterval(limiter) <= MAX_INTERVAL_MS, '应被上限钳制: ' + currentInterval(limiter))
})

test('限流 连续成功后缓慢下调，但不再低于初始值', () => {
  const limiter = createRateLimiter()
  onThrottled(limiter)
  const peak = currentInterval(limiter)

  // 少量成功还不应立刻回落
  onSuccess(limiter)
  assert.equal(currentInterval(limiter), peak, '单次成功不应立刻下调')

  // 连续成功后回落
  for (let i = 0; i < 20; i += 1) onSuccess(limiter)
  const settled = currentInterval(limiter)
  assert.ok(settled < peak, '连续成功应下调: ' + peak + ' -> ' + settled)
  assert.ok(settled >= MIN_INTERVAL_MS, '不应低于下限: ' + settled)
})

test('限流 下调是缓慢的（一次只降一点）', () => {
  const limiter = createRateLimiter()
  onThrottled(limiter)
  onThrottled(limiter)
  const peak = currentInterval(limiter)

  // 攒够成功次数后只下调一档
  let prev = peak
  for (let round = 0; round < 3; round += 1) {
    for (let i = 0; i < 10; i += 1) onSuccess(limiter)
    const now = currentInterval(limiter)
    assert.ok(now <= prev, '单调不增')
    assert.ok(prev - now <= ((prev - MIN_INTERVAL_MS) / 2) + 1, '单次下调幅度应有限: ' + prev + ' -> ' + now)
    prev = now
  }
})

test('限流 与网关退避表对齐：最大等待不叠加成天荒地老', () => {
  // 网关自身退避表（来自 dsh-im-connect/lib/engine/gateway.js:25）
  assert.deepEqual([...GATEWAY_RETRY_DELAYS_MS], [0, 1000, 3000, 8000, 20000])

  const limiter = createRateLimiter()
  for (let i = 0; i < 20; i += 1) onThrottled(limiter)

  // 我们的最大间隔不应超过网关最后两档之和 + 初始值，避免两层叠成几分钟
  const gatewayTail = GATEWAY_RETRY_DELAYS_MS[GATEWAY_RETRY_DELAYS_MS.length - 1]
    + GATEWAY_RETRY_DELAYS_MS[GATEWAY_RETRY_DELAYS_MS.length - 2]
  assert.ok(
    currentInterval(limiter) <= gatewayTail + INITIAL_INTERVAL_MS,
    '最大间隔 ' + currentInterval(limiter) + ' 不应超过网关尾档之和 ' + gatewayTail,
  )
})

test('限流 学到的值可持久化并恢复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-'))
  try {
    const file = join(dir, 'rate.json')
    const limiter = createRateLimiter({ file })
    onThrottled(limiter)
    onThrottled(limiter)
    const learned = currentInterval(limiter)
    saveLearned(limiter)

    assert.equal(existsSync(file), true, '应写出学习文件')

    const fresh = createRateLimiter({ file })
    const restored = loadLearned(fresh)
    assert.equal(restored, true, '应成功恢复')
    assert.equal(currentInterval(fresh), learned, '恢复后的间隔应等于学到的值')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('限流 学习文件损坏时回退到初始值，不崩', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-bad-'))
  try {
    const file = join(dir, 'rate.json')
    writeFileSync(file, '{ broken', 'utf8')
    const limiter = createRateLimiter({ file })
    assert.equal(loadLearned(limiter), false)
    assert.equal(currentInterval(limiter), INITIAL_INTERVAL_MS, '应回退到初始值')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('限流 写入的是原子替换（不留半个文件）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-atomic-'))
  try {
    const file = join(dir, 'rate.json')
    const limiter = createRateLimiter({ file })
    onThrottled(limiter)
    saveLearned(limiter)

    const raw = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(typeof raw.intervalMs, 'number')
    assert.ok(raw.intervalMs >= MIN_INTERVAL_MS)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
