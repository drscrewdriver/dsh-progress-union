/**
 * 真源：src/host/util.ts —— host/ 下的通用守卫与标量工具。
 * 回退即红：把 isObject 的数组判断去掉、或让 text 不 trim，下面第一条/第三条立刻失败。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { isObject, clone, text, finiteNumber } = await import('../host/util.js')

test('isObject：只认普通对象，数组/null/函数/标量一律否', () => {
  assert.equal(isObject({}), true)
  assert.equal(isObject({ a: 1 }), true)
  assert.equal(isObject([]), false, '数组不算普通对象（板域写入口径 ）')
  assert.equal(isObject(null), false)
  assert.equal(isObject(undefined), false)
  assert.equal(isObject(() => {}), false, '函数不算')
  assert.equal(isObject('x'), false)
  assert.equal(isObject(0), false)
})

test('clone：JSON 深拷贝，改副本不回写源', () => {
  const source = { a: { b: 1 }, list: [1, 2], flag: true }
  const copy = clone(source)
  assert.notEqual(copy, source)
  assert.notEqual(copy.a, source.a, '嵌套对象必须换引用')
  copy.a.b = 99
  copy.list.push(3)
  copy.flag = false
  assert.deepEqual(source, { a: { b: 1 }, list: [1, 2], flag: true })
  assert.deepEqual(copy, { a: { b: 99 }, list: [1, 2, 3], flag: false })
})

test('text：只裁字符串，tirm 后截断，非字符串给 undefined', () => {
  assert.equal(text('  abc  ', 10), 'abc')
  assert.equal(text('abcdefgh', 4), 'abcd')
  assert.equal(text(42, 4), undefined, '数字不转字符串')
  assert.equal(text(null, 4), undefined)
  assert.equal(text(undefined, 4), undefined)
  assert.equal(text({}, 4), undefined)
})

test('finiteNumber：NaN/Infinity 一律 undefined，0 与负数照收', () => {
  assert.equal(finiteNumber(0), 0, '0 是有限数，不许当缺省')
  assert.equal(finiteNumber(-3.5), -3.5)
  assert.equal(finiteNumber(Number.NaN), undefined)
  assert.equal(finiteNumber(Number.POSITIVE_INFINITY), undefined)
  assert.equal(finiteNumber(Number.NEGATIVE_INFINITY), undefined)
  assert.equal(finiteNumber('7'), undefined, '不把字符串数字当数字')
})
