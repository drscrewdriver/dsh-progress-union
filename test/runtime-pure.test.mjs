/**
 * 真源：src/host/runtime-pure.ts —— 状态词表归一、观察块显著性门、标题/阶段猜测、
 * 内置 ETA 先验与 $DSH_HOME 统计样本读写（全部纯函数或只碰模块级缓存）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-runtime-pure-'))
const rp = await import('../host/runtime-pure.js')

test('normalizeStatus：别名归一，未知值给 undefined（不猜语义）', () => {
  assert.equal(rp.normalizeStatus('pending'), 'todo')
  assert.equal(rp.normalizeStatus('in_progress'), 'doing')
  assert.equal(rp.normalizeStatus('WIP'), 'doing', '大小写归一')
  assert.equal(rp.normalizeStatus('  blocked '), 'blocked', '两侧空白不影响')
  assert.equal(rp.normalizeStatus('error'), 'blocked')
  assert.equal(rp.normalizeStatus('no-such-status'), undefined)
  assert.equal(rp.normalizeStatus(42), undefined, '非字符串给 undefined')
})

test('dlBucketOf：下载百分比收敛成 5 档，跨档才算显著', () => {
  assert.equal(rp.dlBucketOf(null), 'none')
  assert.equal(rp.dlBucketOf('abc'), 'none')
  assert.equal(rp.dlBucketOf(0), 'a')
  assert.equal(rp.dlBucketOf(24.9), 'a')
  assert.equal(rp.dlBucketOf(25), 'b', '边界进下一档')
  assert.equal(rp.dlBucketOf(50), 'c')
  assert.equal(rp.dlBucketOf(75), 'd')
  assert.equal(rp.dlBucketOf(99.9), 'd')
  assert.equal(rp.dlBucketOf(100), 'e')
})

test('salienceOf：失败 > 结论 > 下载跨档 > 动作漂移，同输入同分且封顶 1', () => {
  const base = { toolErrSig: '', noteSig: '', dlBucket: '', toolSig: '' }
  assert.equal(rp.salienceOf(null, base), 1, '无基线 → 满分（必发）')
  assert.equal(rp.salienceOf(base, { ...base }), 0, '全同 → 0')
  assert.equal(rp.salienceOf(base, { ...base, toolErrSig: 'E boom' }), 0.8)
  assert.equal(rp.salienceOf(base, { ...base, noteSig: '结论' }), 0.5)
  assert.equal(rp.salienceOf(base, { ...base, dlBucket: 'c' }), 0.4)
  assert.equal(rp.salienceOf(base, { ...base, toolSig: 'bash|ls' }), 0.3)
  const all = rp.salienceOf(base, { toolErrSig: 'E x', noteSig: 'n', dlBucket: 'c', toolSig: 't' })
  assert.equal(all, 1, '四路全变封顶 1')
})

test('obsFacts：抽出会抖动的软行指纹（工具失败截断 48 字）', () => {
  const facts = rp.obsFacts(
    { tools: [{ name: 'bash' }, { name: 'read', brief: 'a.ts' }], lastToolError: { name: 'E', message: 'x'.repeat(80) }, assistantNote: '结论' },
    { active: true, percent: 60 },
  )
  assert.equal(facts.toolSig, 'read|a.ts', '取最后一个工具')
  assert.equal(facts.toolErrSig.length, 'E '.length + 48)
  assert.equal(facts.noteSig, '结论')
  assert.equal(facts.dlBucket, 'c')
  const idle = rp.obsFacts({ tools: [] }, { active: false, percent: 90 })
  assert.equal(idle.toolSig, '')
  assert.equal(idle.dlBucket, '', '下载不活跃时不产生档位')
})

test('summarizeTitle：先按词表归类，再裁掉客套前缀并限长', () => {
  assert.equal(rp.summarizeTitle(''), '新任务')
  assert.equal(rp.summarizeTitle('   '), '新任务')
  assert.equal(rp.summarizeTitle('修复登录按钮报错'), '问题修复')
  assert.equal(rp.summarizeTitle('给侧栏加一个配置页'), '功能开发')
  assert.equal(rp.summarizeTitle('帮我总结一下本周进展'), '总结')
  const long = rp.summarizeTitle('嗯这个字串非常长而且没有任何归类词请把它直接截断成短标题')
  assert.ok(long.length <= 22, '中文超长标题截断后带省略号，长度 ' + long.length)
  assert.ok(long.endsWith('…'), '截断必须有省略号：' + long)
  const ascii = rp.summarizeTitle('a very long english sentence about reorganizing the folders for the deliverable')
  assert.ok(ascii.endsWith('…'))
})

test('summarizeSubTitle / guessStages：子代理标题不走归类词表，阶段表按语义固定', () => {
  assert.equal(rp.summarizeSubTitle(''), '子任务')
  assert.equal(rp.summarizeSubTitle('  帮我  修复 build 报错  '), '修复 build 报错', '空白折叠 + 去客套')
  assert.equal(rp.summarizeSubTitle('x'.repeat(40)).length, 25, '24 字 + 省略号')
  assert.deepEqual(rp.guessStages('修复登录 bug'), ['定位问题', '实施修复', '验证结果'])
  assert.deepEqual(rp.guessStages('给插件加个新功能'), ['实现', '验证', '收尾'])
  assert.deepEqual(rp.guessStages('随便聊聊'), ['处理中', '收尾'], '认不出时给通用两段')
})

test('priorFor：内置先验按步数分桶，越界走最后一桶', () => {
  assert.deepEqual(rp.priorFor(0), { p50: 66, p75: 234 }, '0 步按 1 步算')
  assert.deepEqual(rp.priorFor(1), { p50: 66, p75: 234 })
  assert.deepEqual(rp.priorFor(3), { p50: 60, p75: 300 })
  assert.deepEqual(rp.priorFor(30), { p50: 186, p75: 618 })
  assert.equal(rp.priorFor(16).p50, 138)
})

test('readJsonText / readCapped：去 BOM、大文件只读前 4096 字节', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-rp-files-'))
  const bom = path.join(dir, 'bom.json')
  fs.writeFileSync(bom, '\uFEFF' + JSON.stringify({ ok: 1 }), 'utf8')
  assert.deepEqual(JSON.parse(rp.readJsonText(bom)), { ok: 1 }, 'BOM 不剥会让 JSON.parse 直接抛')
  const big = path.join(dir, 'big.txt')
  fs.writeFileSync(big, 'a'.repeat(5000), 'utf8')
  assert.equal(rp.readCapped(big, 4096).length, 4096)
  assert.equal(rp.readCapped(path.join(dir, 'missing.txt'), 4096), '', '读不到给空串而不是抛')
  const small = path.join(dir, 'small.txt')
  fs.writeFileSync(small, 'tiny', 'utf8')
  assert.equal(rp.readCapped(small, 4096), 'tiny')
})

test('recordSamples / loadStats：样本窗口封顶 400，按追加顺序丢最旧', () => {
  assert.deepEqual(rp.loadStats(), [], '没有统计文件时是空样本')
  const rows = []
  for (let i = 0; i < 450; i += 1) rows.push({ s: 2, r: i })
  rp.recordSamples(rows)
  const kept = rp.loadStats()
  assert.equal(kept.length, 400, 'STATS_MAX 窗口')
  assert.equal(kept[kept.length - 1].r, 449, '保留最新样本')
  assert.equal(kept[0].r, 50, '最旧的 50 条被丢弃')
  rp.recordSamples([])
  assert.equal(rp.loadStats().length, 400, '空数组不改变窗口')
})
