import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const raw = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

// 根因约定：品牌色在某些主题下可能是近白（深色主题）或近黑（浅色主题），
// 因此「品牌色实心 + 写死白色文字」一定会有一边变成空白/黑块。
// 选中态统一用：品牌色描边 + 品牌色淡底(color-mix) + 品牌色文字。
test('主题：禁止写死白色文字', () => {
  assert.equal(/#ffffff|#fff\b/i.test(src), false, '不应出现写死的 #ffffff')
})

test('主题：禁止把品牌色当实心底色', () => {
  const offenders = src.match(/background:\s*[^,\n]*\bT\.brand\b(?!\s*\d)/g) || []
  assert.deepEqual(offenders, [], '品牌色只能用于描边/文字/淡底，不能当实心底色：' + offenders.join(' | '))
})

test('主题：品牌色选中态必须带淡底', () => {
  assert.match(src, /color-mix\(in srgb,/, '应使用 color-mix 生成品牌淡底')
})
