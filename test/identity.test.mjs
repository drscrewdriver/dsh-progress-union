import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  IDENTITY_MAX_TITLE,
  normalizeTitle,
  titleTag,
  fnv1a,
  deriveKey,
  titleSimilarity,
  findItemCandidates,
  suggestSimilar,
} from '../identity.js'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const itemsOf = (name) => fixture(name).record.items

test('normalizeTitle 折叠空白：措辞里的空白差异不构成新任务', () => {
  const a = 'B5 main 打 tag + GitHub Release'
  const b = '  B5   main 打\t tag + GitHub\nRelease  '
  assert.equal(normalizeTitle(a), normalizeTitle(b))
  assert.equal(normalizeTitle(a), 'B5 main 打 tag + GitHub Release')
  assert.equal(normalizeTitle(''), '')
  assert.equal(normalizeTitle(null), '')
})

test('normalizeTitle 截断：超过上限的尾部差异不改变身份', () => {
  const head = 'B12 ' + '很长的标题'.repeat(45)
  const long1 = head + '尾巴一'
  const long2 = head + '尾巴二'
  assert.ok(long1.length > IDENTITY_MAX_TITLE)
  assert.equal(normalizeTitle(long1).length, IDENTITY_MAX_TITLE)
  assert.equal(normalizeTitle(long1), normalizeTitle(long2))
  assert.equal(deriveKey({ title: long1 }), deriveKey({ title: long2 }))
})

test('deriveKey 三类 key：plan / tag / 归一标题指纹', () => {
  assert.equal(deriveKey({ planTaskId: 'B9', title: '随便写' }), 'plan:b9')
  assert.equal(deriveKey({ planTaskId: 'plan:task_12', title: '' }), 'plan:task_12')
  assert.equal(deriveKey({ title: 'C2-1 镜像预算改状态优先' }), 'tag:c2-1')
  assert.equal(deriveKey({ title: 'J6/V-4 dsh-media-lens 适配' }), 'tag:j6/v-4')
  const loose = deriveKey({ title: '整理镜像格式与回环解析' })
  assert.match(loose, /^t:[0-9a-f]{8}$/)
  assert.equal(loose, `t:${fnv1a(normalizeTitle('整理镜像格式与回环解析'))}`)
  // plan 优先于 tag
  assert.equal(deriveKey({ planTaskId: 'B9', title: 'C2-1 某条' }), 'plan:b9')
})

test('titleTag 只认标题开头且带分隔的任务号', () => {
  assert.equal(titleTag('B9 全量校验 Actions'), 'b9')
  assert.equal(titleTag('C2-1 镜像预算'), 'c2-1')
  assert.equal(titleTag('正文里提到 B9 但开头不是编号'), '')
  assert.equal(titleTag('T1是连着的'), '')
})

test('改名不改 key：落库一次后按 key 仍命中同一项', () => {
  const item = { id: 'p_1', title: 'C3-2 旧标题', key: deriveKey({ title: 'C3-2 旧标题' }), order: 0 }
  item.title = 'C3-2 新标题（改过）'
  const found = findItemCandidates([item], { key: 'tag:c3-2' })
  assert.equal(found.item, item)
  // 归一标题兜底也能命中
  assert.equal(findItemCandidates([item], { title: '  C3-2   新标题（改过） ' }).item, item)
})

test('findItemCandidates：id → key（含 keyAliases）→ 归一标题', () => {
  const items = [
    { id: 'p_1', title: 'C2-1 甲', key: 'tag:c2-1', order: 0 },
    { id: 'p_2', title: '整理 乙', key: 't:00000002', keyAliases: ['tag:b7'], order: 1 },
  ]
  assert.equal(findItemCandidates(items, { id: 'p_1' }).item, items[0])
  assert.equal(findItemCandidates(items, { key: 'tag:c2-1' }).item, items[0])
  assert.equal(findItemCandidates(items, { key: 'tag:b7' }).item, items[1])
  assert.equal(findItemCandidates(items, { title: '整理   乙' }).item, items[1])
  // id 给了但板上没有 → 继续用 key / title 兜底
  assert.equal(findItemCandidates(items, { id: 'nope', key: 'tag:c2-1' }).item, items[0])
  assert.equal(findItemCandidates(items, { id: 'nope' }).item, undefined)
})

test('findItemCandidates：标题多义返回 item:null + 全部候选，不静默取第一个', () => {
  const items = [
    { id: 'p_1', title: 'C2-1 甲', key: 'tag:c2-1', order: 0 },
    { id: 'p_2', title: ' C2-1  甲 ', key: 'tag:c2-1-2', order: 1 },
  ]
  const found = findItemCandidates(items, { title: 'C2-1 甲' })
  assert.equal(found.item, null)
  assert.deepEqual(found.candidates.map((c) => c.id), ['p_1', 'p_2'])
  assert.equal(found.candidates[0].key, 'tag:c2-1')
})

test('suggestSimilar：同任务号的不同措辞互为高相似候选（≥0.6）', () => {
  const items = [
    { id: 'p_1', title: 'B5 main 打 tag + GitHub Release', key: 'tag:b5', order: 1 },
    { id: 'p_2', title: 'B5 推送 main（16 仓 ahead）', key: 'tag:b5-2', order: 2 },
    { id: 'p_3', title: 'C2-1 镜像预算改状态优先', key: 'tag:c2-1', order: 3 },
  ]
  const hits = suggestSimilar(items, 'B5 打 tag 推送 main', 3)
  assert.deepEqual(hits.slice(0, 2).map((h) => h.id), ['p_1', 'p_2'])
  assert.ok(hits[1].sim >= 0.6, `sim=${hits[1].sim}`)
  assert.ok(!hits.some((h) => h.id === 'p_3'))
})

test('suggestSimilar：按相似度降序、同分按 order、受 k/threshold 约束', () => {
  const items = [
    { id: 'a', title: '镜像预算 改状态优先', key: 't:a', order: 5 },
    { id: 'b', title: '镜像预算 改状态优先', key: 't:b', order: 2 },
    { id: 'c', title: '完全无关的一件事', key: 't:c', order: 0 },
  ]
  const hits = suggestSimilar(items, '镜像预算 改状态优先', 2)
  assert.deepEqual(hits.map((h) => h.id), ['b', 'a'])
  assert.equal(hits[0].sim, 1)
  assert.equal(suggestSimilar(items, '镜像预算 改状态优先', 3, { threshold: 0.99 }).length, 2)
})

test('fixture 取证素材：f4a3 88 项且 B9 在 order 55；ea8965ab 106 项', () => {
  const f4 = itemsOf('board-f4a3.json')
  assert.equal(f4.length, 88)
  const b9 = f4.filter((item) => /^B9/.test(item.title))
  assert.equal(b9.length, 1)
  assert.equal(b9[0].order, 55)
  assert.equal(itemsOf('board-ea8965ab.json').length, 106)
})
