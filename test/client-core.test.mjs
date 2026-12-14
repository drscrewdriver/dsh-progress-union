/**
 * 真源：src/client/core.ts —— 面板常量、广播、token/费用估算与文案格式化。
 * 用 esbuild 打出真源模块后直调（不经产物，锁的是行为不是打包格式）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClientModule } from './lib/client-module.mjs'

const core = await loadClientModule('src/client/core.ts')

test('formatTokens / formatCny：千分位/M 分级，0 与负数给 ¥0', () => {
  assert.equal(core.formatTokens(999), '999')
  assert.equal(core.formatTokens(1234), '1.2k')
  assert.equal(core.formatTokens(123456), '123k')
  assert.equal(core.formatTokens(1234567), '1.23M')
  assert.equal(core.formatTokens(12345678), '12M')
  assert.equal(core.formatCny(0), '¥0')
  assert.equal(core.formatCny(-1), '¥0')
  assert.equal(core.formatCny(0.005), '¥0.0050', '小额保留 4 位')
  assert.equal(core.formatCny(1.234), '¥1.23')
})

test('usageTotals：四路 token 归一到 total；estimateCost 按峰/谷价与缓存写=输入价计费', () => {
  const totals = core.usageTotals({ uncachedInputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 2, outputTokens: 3 })
  assert.deepEqual(totals, { input: 10, cacheRead: 5, cacheWrite: 2, output: 3, total: 20 })
  assert.deepEqual(core.usageTotals(null), { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 })
  const million = { input: 1e6, cacheRead: 0, cacheWrite: 0, output: 0 }
  assert.equal(core.estimateCost(million, 'deepseek-flash', true), 2, '峰值输入 2 元/百万')
  assert.equal(core.estimateCost(million, 'deepseek-flash', false), 1, '谷时半价')
  assert.equal(core.estimateCost({ input: 0, cacheRead: 0, cacheWrite: 1e6, output: 0 }, 'deepseek-flash', true), 2, '缓存写按输入价计')
  assert.equal(core.estimateCost(million, 'no-such-model', true), core.estimateCost(million, 'deepseek-flash', true), '未知模型退回 fallback 价表')
})

test('usageSummary：非 deepseek 路由只报 token 不给价，deepseek 给价与显示名', () => {
  const usage = { uncachedInputTokens: 1e6, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
  const other = core.usageSummary({ usage, model: 'deepseek-flash', provider: 'openai' })
  assert.equal(other.priced, false)
  assert.equal(other.cost, null, '不是这张价表的路由宁可没有价，也不给错的')
  assert.equal(other.total, 1e6)
  const deepseek = core.usageSummary({ usage, model: 'deepseek-flash', provider: 'deepseek' })
  assert.equal(deepseek.priced, true)
  assert.equal(typeof deepseek.cost, 'number')
  assert.equal(deepseek.displayName, 'DeepSeek-V4.1-Flash')
  assert.equal(core.usageSummary({ usage: { outputTokens: 0 } }), null, '零用量不给摘要')
  assert.equal(core.usageSummary({}), null)
})

test('isPeakNow：北京时间工作日 9–12 / 14–18 为峰，周末与其余时段为谷', () => {
  assert.equal(core.isPeakNow(new Date('2024-01-01T02:00:00Z')), true, '周一 10:00')
  assert.equal(core.isPeakNow(new Date('2024-01-01T05:00:00Z')), false, '周一 13:00 午休')
  assert.equal(core.isPeakNow(new Date('2024-01-01T06:00:00Z')), true, '周一 14:00 开工')
  assert.equal(core.isPeakNow(new Date('2024-01-01T09:00:00Z')), true, '周一 17:00')
  assert.equal(core.isPeakNow(new Date('2024-01-01T10:00:00Z')), false, '周一 18:00 收工')
  assert.equal(core.isPeakNow(new Date('2024-01-06T02:00:00Z')), false, '周六 10:00 谷时')
})

test('makeT / statusLabel / errorText：翻译回退到内置中文，状态键走 STATUS_LABEL', () => {
  assert.equal(core.makeT({ t: (key) => 'T:' + key })('nav'), 'T:nav')
  assert.equal(core.makeT({ t: () => '' })('nav'), '进度板', 'provide 的 t 给空串时退回内置中文')
  assert.equal(core.makeT({})('nav'), '进度板')
  assert.equal(core.statusLabel((key) => key, 'doing'), 'statusDoing')
  assert.equal(core.statusLabel((key) => key, 'unknown'), 'unknown', '未知状态原样透出')
  assert.equal(core.errorText(new Error('boom')), 'boom')
  assert.equal(core.errorText('plain'), 'plain')
})

test('formatMirrorLine / formatTidyLine / usageLabel / usageTooltip：面板行文案与占位替换', () => {
  const t = (key) => key
  assert.equal(core.formatMirrorLine(null, t), '')
  assert.equal(core.formatMirrorLine({ listed: 10, hidden: 0 }, t), '', '没有隐藏项不占行')
  const line = core.formatMirrorLine({ listed: 10, hidden: 2, hiddenByStatus: { done: 2 } }, t)
  assert.ok(line.includes('mirrorTag 10/12'), line)
  assert.ok(line.includes('mirrorHidden 2：done 2'), line)
  const evicted = core.formatMirrorLine({ listed: 10, hidden: 3, hiddenByStatus: {}, evictedTotal: 2, evicted: [{ title: '甲' }] }, t)
  assert.ok(evicted.includes('mirrorEvicted 2 +1：甲'), evicted)
  const withN = (key) => key.replace('{n}', '3')
  assert.equal(core.formatTidyLine({ pendingCount: 2, auto: true }, t), 'tidyAutoHint')
  assert.equal(core.formatTidyLine({ pendingCount: 2, auto: false }, withN), 'tidyPendingHint')
  assert.equal(core.formatTidyLine({ pendingCount: 0, undoable: 1 }, t), 'tidyUndoHint')
  assert.equal(core.formatTidyLine(null, t), '')
  assert.equal(core.usageLabel(null), '')
  assert.equal(core.usageLabel({ total: 1234567, cost: 1.5 }), '1.23M tok · ≈¥1.50')
  assert.equal(core.usageLabel({ total: 10, cost: null }), '10 tok', '没价只报 token')
  assert.equal(core.usageTooltip(null, t), 'usageHint')
})

test('broadcastProgress：向 window 派 progress-union:changed 自定义事件（无 window 时静默）', () => {
  const dispatched = []
  const savedWindow = globalThis.window
  const savedCustomEvent = globalThis.CustomEvent
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail } }
  globalThis.window = { dispatchEvent: (event) => dispatched.push(event) }
  try {
    core.broadcastProgress('s1', { revision: 4 })
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, core.PROGRESS_EVENT)
    assert.deepEqual(dispatched[0].detail, { sessionId: 's1', snapshot: { revision: 4 } })
    core.broadcastProgress('s1', null)
    assert.equal(dispatched.length, 1, '空快照不广播')
  } finally {
    globalThis.window = savedWindow
    globalThis.CustomEvent = savedCustomEvent
  }
})
