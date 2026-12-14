/**
 * 真源：src/client/styles.ts —— 状态键/标签映射与面板 CSS 串。
 * CSS 必须真的覆盖每个状态键，否则面板会渲染出浏览器默认样式（注册事故 0.5.x）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClientModule } from './lib/client-module.mjs'

const styles = await loadClientModule('src/client/styles.ts')

test('STATUS_KEYS / STATUS_LABEL：四个状态键与标签一一对应', () => {
  assert.deepEqual(styles.STATUS_KEYS, ['todo', 'doing', 'done', 'blocked'])
  assert.deepEqual(Object.keys(styles.STATUS_LABEL).sort(), [...styles.STATUS_KEYS].sort())
  assert.equal(styles.STATUS_LABEL.todo, 'statusTodo')
  assert.equal(styles.STATUS_LABEL.blocked, 'statusBlocked')
  const labels = styles.STATUS_KEYS.map((key) => styles.STATUS_LABEL[key])
  assert.equal(new Set(labels).size, labels.length, '四个状态必须各有独立标签键，不能复用：' + labels.join(','))
})

test('CSS：根容器/清单/状态色都在，且用的是宿主主题令牌而不是硬编码颜色', () => {
  const css = styles.CSS
  assert.ok(css.length > 2000, 'CSS 串规模异常：' + css.length)
  assert.ok(css.includes('.pb-root'))
  assert.ok(css.includes('.pb-inner'))
  assert.ok(css.includes('.pb-status'))
  for (const key of ['doing', 'done', 'blocked']) {
    assert.ok(css.includes('.pb-status.pb-s-' + key), '缺状态色规则 .pb-s-' + key)
  }
  assert.ok(css.includes('var(--dsw-alias-'), '颜色必须走主题令牌')
  assert.equal(/color:\s*#/.test(css), false, '不得硬编码十六进制前景色')
  assert.equal(/background:\s*var\(--dsw-alias-bg-base\);\s*color:\s*var\(--dsw-alias-bg-base\)/.test(css), false)
})
