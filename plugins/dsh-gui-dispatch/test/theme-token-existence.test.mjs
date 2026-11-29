import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const raw = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
// 注释里会提到历史 token 名，扫描前先剥掉注释，避免误报。
const src = raw
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

// 已在本机 DSH 0.2.1-rc.3 的样式表里逐个核对存在的 token。
// 未在白名单里的 --dsw-alias-* 一律视为「可能不存在」，禁止使用：
// 之前用了不存在的 bg-page，兜底又是写死的深色，浅色主题下就成了一块黑。
const KNOWN = new Set([
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-brand-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warning-primary',
  '--dsw-alias-state-error-primary',
])

test('主题 token：只使用经核对存在的 --dsw-alias-* 变量', () => {
  const used = [...new Set(src.match(/--dsw-alias-[a-z0-9-]+/g) || [])]
  const unknown = used.filter((t) => !KNOWN.has(t))
  assert.deepEqual(unknown, [], '使用了未核对存在的 token：' + unknown.join(', '))
})

test('主题 token：禁止再出现不存在的 bg-page', () => {
  assert.equal(src.includes('--dsw-alias-bg-page'), false)
})

test('选中态：不写死实心底色，改用品牌色淡底 + 品牌色文字', () => {
  assert.match(src, /color-mix\(in srgb,/, '选中态应使用品牌色淡底')
  assert.doesNotMatch(src, /background:\s*accent\s*\?\s*T\.label/, '不应再用前景色实心块当选中态')
})
