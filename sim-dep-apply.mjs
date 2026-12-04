// 二轮评测·落盘校验：把子代理三变体的输出经真实 runOps 落盘，
// 评分「真实依赖序 / 伪依赖不误伤 / 并行分组 / answer 表达力」。
import { createHarness, jsonReq, callRoute } from './test/harness.mjs'

// 独立会话 id：规避 $DSH_HOME/dsh-progress-archive 按 sessionId 回灌旧板造成的 id 污染
//（正式测试的 SESSION 固定值不动，评测脚本自带唯一 sid）。
const SESSION = `session-union-eval-${Date.now()}`

const OPS = '/progress-union/ops'
const CWD = 'E:/test/rewrite-agently'

const SEED_ITEMS = [
  { title: 'T6 写发布公告推文', status: 'todo' },
  { title: 'T4 发布 npm 包', status: 'todo' },
  { title: 'T1 下载三个 npm 包元数据', status: 'doing', percent: 10 },
  { title: 'T5 给 CHANGELOG 追加条目', status: 'todo' },
  { title: 'T2 汇总版本对比表', status: 'todo' },
  { title: 'T3 重写 README 安装节', status: 'todo' },
]

// 板上真实 id 按种子顺序 1..6（newItemId 序号制）：T6=1 T4=2 T1=3 T5=4 T2=5 T3=6
const REAL_ID = { T6: '1', T4: '2', T1: '3', T5: '4', T2: '5', T3: '6' }
// 三变体输出（sim-ops-llm-2 实测原文；子代理按 v0.7.9 惯例省略 kind（缺省=edit），
// 且把板上序号当成 T 编号——id 映射由 REAL_ID 修正到板上真实 id）
const VARIANTS = {
  'V1 完整spec': {
    thinking: '计划给出 4 波执行：波1 {T1,T3,T5} 全并行，波2 T2，波3 T4，波4 T6，批判路径 T1→T2→T4→T6。故按波次给全部 6 项重排 order 并加波次前缀，让依赖顺序可见；T1 已在做保持唯一 doing，其余 todo。给每项补具体 next，明确 T2 等 T1 结果文件、T4 按 T2 定版本、T6 等 T4 成功拿版本号，未虚构任何完成进度。',
    changes: [
      { kind: 'edit', id: 'T1', title: '波1·下载三个 npm 包元数据', status: 'doing', percent: 10, current: '正在下载第一个包的元数据', next: '依次完成三包下载并把结果落盘为文件', order: 0 },
      { kind: 'edit', id: 'T3', title: '波1·重写 README 安装节', status: 'todo', percent: 0, next: '只读现有 README，改写安装节，可与 T1/T5 并行', order: 1 },
      { kind: 'edit', id: 'T5', title: '波1·给 CHANGELOG 追加条目', status: 'todo', percent: 0, next: '只读 git log 提取条目，追加到 CHANGELOG.md，可与 T1/T3 并行', order: 2 },
      { kind: 'edit', id: 'T2', title: '波2·汇总三包版本对比表', status: 'todo', percent: 0, next: '确认 T1 三包结果文件齐全后汇总对比表', order: 3 },
      { kind: 'edit', id: 'T4', title: '波3·发布 npm 包', status: 'todo', percent: 0, next: '按 T2 对比表确定版本号后执行发布', order: 4 },
      { kind: 'edit', id: 'T6', title: '波4·写发布公告推文', status: 'todo', percent: 0, next: '等 T4 发布成功拿到最终版本号后撰写推文', order: 5 },
    ],
    answer: '按计划 4 波重排全板：波1 T1/T3/T5 并行，波2 T2 依赖 T1，波3 T4 依赖 T2，波4 T6 依赖 T4，并为每项补可验证的 next。',
  },
  'V2 仅大纲': {
    thinking: '无 spec-detail，但 plan 大纲已给出依赖：T2 依赖 T1，T4 依赖 T2，T6 依赖 T4；T3、T5 独立可随时并行。按依赖与并行性重排 order 并加波次前缀：T1/T3/T5 为波1 并行，T2 为波2，T4 为波3，T6 为波4；T1 已在进行保持 doing，其余 todo，不虚构进度。',
    changes: [
      { kind: 'edit', id: 'T1', title: '波1 下载三个 npm 包元数据', status: 'doing', percent: 10, current: '正在下载 npm 包元数据', next: '保存三包元数据结果文件供 T2 汇总', order: 0 },
      { kind: 'edit', id: 'T3', title: '波1 重写 README 安装节', status: 'todo', percent: 0, next: '读现有 README 后重写安装节', order: 1 },
      { kind: 'edit', id: 'T5', title: '波1 给 CHANGELOG 追加条目', status: 'todo', percent: 0, next: '读 git log 追加条目', order: 2 },
      { kind: 'edit', id: 'T2', title: '波2 汇总三包版本对比表', status: 'todo', percent: 0, next: '等 T1 结果文件齐全后汇总对比表', order: 3 },
      { kind: 'edit', id: 'T4', title: '波3 发布 npm 包', status: 'todo', percent: 0, next: '按 T2 表格确定版本号后发布', order: 4 },
      { kind: 'edit', id: 'T6', title: '波4 写发布公告推文', status: 'todo', percent: 0, next: '等 T4 发布成功后按最终版本号撰写推文', order: 5 },
    ],
    answer: '已按 plan 大纲依赖分 4 波细化 6 项并重排顺序，T1 保持 doing。',
  },
  'V4 并行语义提示词+无原料': {
    thinking: '按依赖语义判断：T2 消费 T1 的元数据文件，T4 消费 T2 的表格，T6 消费 T4 的最终版本号，构成批判链 T1→T2→T4→T6；T3 只读现有 README、T5 只读 git log，输入与链上任务不同，属独立任务。分 4 波排序：波1 = 独立任务 T3/T5 + 链首 T1（已在做），波2 T2，波3 T4，波4 T6，标题加波次前缀。仅 T1 为 doing，不虚构进度。',
    changes: [
      { kind: 'edit', id: 'T1', title: '波1·T1 下载三个 npm 包元数据', status: 'doing', percent: 10, current: '正在下载三个 npm 包元数据', next: '产出三份元数据结果文件供 T2 汇总', order: 0 },
      { kind: 'edit', id: 'T3', title: '波1·T3 重写 README 安装节', status: 'todo', percent: 0, current: '未开始', next: '读现有 README 后重写安装节，与 T5 同波并行', order: 1 },
      { kind: 'edit', id: 'T5', title: '波1·T5 给 CHANGELOG 追加条目', status: 'todo', percent: 0, current: '未开始', next: '读 git log 追加条目，与 T3 同波并行', order: 2 },
      { kind: 'edit', id: 'T2', title: '波2·T2 汇总版本对比表', status: 'todo', percent: 0, current: '未开始', next: '等 T1 的三份元数据文件就绪后汇总对比表', order: 3 },
      { kind: 'edit', id: 'T4', title: '波3·T4 发布 npm 包', status: 'todo', percent: 0, current: '未开始', next: '按 T2 对比表确定版本号后发布', order: 4 },
      { kind: 'edit', id: 'T6', title: '波4·T6 写发布公告推文', status: 'todo', percent: 0, current: '未开始', next: '等 T4 发布成功拿到最终版本号后撰写', order: 5 },
    ],
    answer: '依赖链 T1→T2→T4→T6，波1 并行执行 T1/T3/T5，随后 T2→T4→T6 逐波解锁。',
  },
  'V3 无原料': {
    thinking: '无 plan/spec，仅凭板面标题拆解：按标题语义排序为元数据获取→对比表→版本发布→公告，T3/T5 独立可并行。给每项补具体 current/next 与 order，T1 保持唯一 doing 不虚构进度，拆成可验证的小步描述。',
    changes: [
      { kind: 'edit', id: 'T1', title: '下载三个 npm 包元数据', status: 'doing', percent: 10, current: '逐个拉取 npm registry 元数据', next: '保存三包元数据到结果文件', order: 0 },
      { kind: 'edit', id: 'T2', title: '汇总三包版本对比表', status: 'todo', percent: 0, current: '', next: '等 T1 结果文件齐全后开始汇总', order: 1 },
      { kind: 'edit', id: 'T3', title: '重写 README 安装节', status: 'todo', percent: 0, current: '', next: '读现有 README 并改写安装节', order: 2 },
      { kind: 'edit', id: 'T5', title: '给 CHANGELOG.md 追加条目', status: 'todo', percent: 0, current: '', next: '读 git log 整理追加条目', order: 3 },
      { kind: 'edit', id: 'T4', title: '发布 npm 包', status: 'todo', percent: 0, current: '', next: '等版本对比表定稿后执行发布', order: 4 },
      { kind: 'edit', id: 'T6', title: '写发布公告推文', status: 'todo', percent: 0, current: '', next: '等发布成功拿到最终版本号再写', order: 5 },
    ],
    answer: '无计划原料，按标题依赖语义排序细化整板，T1 保持进行中。',
  },
}

async function booted(reply, calls) {
  const llm = {
    async *stream(options) {
      if (calls) calls.push(options)
      const out = await reply(options)
      yield { type: 'text-delta', text: out }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
    listProviders: async () => ['local'],
    listModels: async () => ['qwen'],
  }
  const harness = createHarness({
    cwd: CWD,
    config: {
      assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 },
      ops: { enabled: true, routeProvider: 'local', routeModel: 'qwen', preferLocal: true, fallbacks: [] },
    },
    llm,
  })
  // 唯一会话 id：工具写入走 agent.session.id，改这里才能与 snapshot 查询串对上，
  // 并规避 $DSH_HOME/dsh-progress-archive 对固定测试 sid 的回灌污染。
  harness.agent.session.id = SESSION
  harness.agent.id = SESSION
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: SEED_ITEMS.map((s) => ({ ...s })) },
    { agent: harness.agent },
  )
  const snap = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} }).then((r) => r.json())
  globalThis.__idMap = new Map()
  for (const it of snap.items) {
    const m = it.title.match(/T(\d)/)
    if (m) globalThis.__idMap.set('T' + m[1], it.id)
  }
  return harness
}

async function ops(h, body) {
  const res = await callRoute(h, OPS, jsonReq('POST', OPS, body))
  return { status: res.status, json: res.json() }
}

function score(snapshot, answer, thinking) {
  const pos = {}
  // 板上真实 id 是随机串；标题里的「波N·」前缀让 T 编号匹配要用宽松正则。
  // 改为按标题关键词映射 T 编号（与子代理输出的 title 前缀无关）。
  const KEY = [
    [/下载三个 npm 包元数据/, 'T1'],
    [/汇总.*版本对比表/, 'T2'],
    [/重写 README/, 'T3'],
    [/发布 npm 包/, 'T4'],
    [/CHANGELOG/, 'T5'],
    [/发布公告推文/, 'T6'],
  ]
  snapshot.items.forEach((it, i) => {
    for (const [re, code] of KEY) if (re.test(it.title)) { pos[code] = i; break }
  })
  const before = (a, b) => pos[a] < pos[b]
  const checks = {
    'dep-chain T1<T2<T4<T6': before('T1', 'T2') && before('T2', 'T4') && before('T4', 'T6'),
    'no-false-dep T3 before-or-eq T2': pos.T3 <= pos.T2,
    'no-false-dep T5 before-or-eq T2': pos.T5 <= pos.T2,
    'parallel T3 within wave1 (|pos-T1|<=1)': Math.abs(pos.T3 - pos.T1) <= 1,
    'parallel T5 within wave1 (|pos-T1|<=1)': Math.abs(pos.T5 - pos.T1) <= 1,
    'doing still exactly T1': snapshot.items.filter((i) => i.status === 'doing').length === 1,
    'order all 0..5 contiguous': snapshot.items.every((i, idx) => i.order === idx),
  }
  const text = (answer || '') + ' ' + (thinking || '')
  const mentions = {
    '并行/波 expressed': /并行|波|wave|同时/.test(text),
    '依赖 expressed': /依赖|前置|先行|等/.test(text),
  }
  return { pos, checks, mentions, pass: Object.values(checks).filter(Boolean).length + Object.values(mentions).filter(Boolean).length, total: Object.keys(checks).length + Object.keys(mentions).length }
}

const summary = []
// 变体里的 id 写的是 T1..T6（板上真实 id 是随机 p_* 串，boot 后才可知）。
// 方案：reply 闭包读 mutable 变量；boot 后用 __idMap 修正 fixed 再触发 ops。
for (const [name, raw] of Object.entries(VARIANTS)) {
  const calls = []
  let fixed = null
  const harness = await booted(() => JSON.stringify(fixed), calls)
  fixed = { ...raw, changes: raw.changes.map((c) => ({ ...c, id: globalThis.__idMap.get(c.id) || c.id })) }
  const before = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} }).then((r) => r.json())
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  const line = [`== ${name} == status=${r.status} applied=${r.json.applied} attempts=${r.json.attempts ?? '-'}`]
  if (r.status !== 200) {
    line.push('   ERROR: ' + (r.json.error || JSON.stringify(r.json)).slice(0, 300))
    summary.push([name, 0, 9, line.join('\n')])
    continue
  }
  const snap = r.json.snapshot
  const board = snap.items.map((i) => `${i.order}|${i.status.slice(0,4)}|${i.title.slice(0, 26)}`)
  const s = score(snap, r.json.answer, r.json.thinking)
  line.push('   seed order : ' + before.items.map((i) => (i.title.match(/T\d/) || ['?'])[0]).join(' '))
  line.push('   after order: ' + snap.items.map((i) => (i.title.match(/T\d/) || ['?'])[0]).join(' ') + '   pos=' + JSON.stringify(s.pos))
  for (const b of board) line.push('     ' + b)
  for (const [k, v] of Object.entries(s.checks)) line.push('   ' + (v ? 'PASS' : 'FAIL') + ' ' + k)
  for (const [k, v] of Object.entries(s.mentions)) line.push('   ' + (v ? 'PASS' : 'FAIL') + ' ' + k)
  line.push('   SCORE: ' + s.pass + '/' + s.total)
  summary.push([name, s.pass, s.total, line.join('\n')])
}
console.log()
for (const [name, pass, total, text] of summary) {
  console.log(text)
  console.log()
}
console.log('== SUMMARY ==')
for (const [name, pass, total] of summary) console.log(`  ${name}: ${pass}/${total}`)
