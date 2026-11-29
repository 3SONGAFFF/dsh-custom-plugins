import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

test('总管面板：t 必须是按 zh 绑定的函数，不能把 tr 直接透传', () => {
  // 曾经的 bug：h(SupervisorPanel, { t: tr }) —— tr(locale, key) 被当成 t(key) 调用，
  // 结果 58 处标签全部渲染成 undefined。
  // 入口已合并为 ConsolePage，规则不变：必须绑定 zh 之后再传。
  assert.doesNotMatch(src, /h\(ConsolePage,\s*\{[^}]*t:\s*tr\s*[,}]/, '不允许直接把 tr 作为 t 透传')
  assert.match(src, /h\(ConsolePage,\s*\{[^}]*t:\s*\(key, vars\)\s*=>\s*tr\('zh', key, vars\)/, '必须以 zh 绑定后传入')
})

test('总管面板：中文词典覆盖面板用到的键', () => {
  for (const key of ['cockpitTitle', 'cockpitOverview', 'cockpitReportFlow', 'cockpitAudit', 'cockpitSync']) {
    assert.ok(src.includes(key + ":"), '词典里应有 ' + key)
  }
})
