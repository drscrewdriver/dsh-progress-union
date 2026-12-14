/**
 * 真源：src/client/locales.ts —— 中英两份文案字典。
 * 钉住「键集/占位符/非空」三条跨语言不变量（缺一条就是设置页或面板里露英文键名）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClientModule } from './lib/client-module.mjs'

const { zh, en } = await loadClientModule('src/client/locales.ts')

function placeholders(text) {
  return [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
}

test('zh / en 键集完全一致且规模对得上', () => {
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.ok(zhKeys.length >= 300, '字典规模缩水说明有键被删：' + zhKeys.length)
  assert.deepEqual(enKeys, zhKeys, '两语言必须一一对应（差集见上一行）')
})

test('两语言没有空串/非字符串值（空串会让界面留白）', () => {
  for (const dict of [
    ['zh', zh],
    ['en', en],
  ]) {
    for (const [key, value] of Object.entries(dict[1])) {
      assert.equal(typeof value, 'string', dict[0] + '.' + key + ' 必须是字符串')
      assert.ok(value.trim().length > 0, dict[0] + '.' + key + ' 不得为空')
    }
  }
})

test('同键占位符集合一致（{n}/{v} 之类漏译会导致 replace 无效）', () => {
  for (const key of Object.keys(zh)) {
    assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), '占位符不一致：' + key)
  }
})

test('状态与设置面的关键键在英文里真的被翻译过，不是中文副本', () => {
  for (const key of ['nav', 'statusDoing', 'setOpsEnabled', 'setObserverDetail', 'opsLocalTag']) {
    assert.ok(typeof zh[key] === 'string', '缺中文键：' + key)
    assert.notEqual(en[key], zh[key], '英文值仍是中文原文：' + key)
  }
  assert.equal(zh.nav, '进度板')
  assert.ok(en.nav.length > 0)
})
