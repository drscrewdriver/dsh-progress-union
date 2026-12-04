/**
 * 0.7.0 rc.3 验收：R3 侧边栏 LLM 任务操作。
 * validateBoard / validateProposal 纯函数 + /ops/providers + /ops 三操作
 * （refine/mutate/ask；validate 只留路由，面板不再放按钮）。
 * 0.7.9 硬约束：模型输出不符格式一律打回重问（最多三轮），绝不半应用；
 * 不新开顶级标签、零新增依赖；
 * origin='ops' 不得让主模型看起来「同步过板」（stepsSinceModel 不归零）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'union-test-'))
const { SESSION, createHarness, jsonReq, callRoute } = await import('./harness.mjs')
const { validateBoard, validateProposal } = await import('../index.js')

const OPS = '/progress-union/ops'

function llmMock(reply, calls) {
  return {
    async *stream(options) {
      if (calls) calls.push(options)
      yield { type: 'text-delta', text: typeof reply === 'function' ? reply() : reply }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

async function booted({ config = {}, reply = '{}', calls = [], providers = undefined } = {}) {
  const llm = { ...llmMock(reply, calls), ...(providers ? { listProviders: async () => providers } : {}) }
  const harness = createHarness({
    config: { assistant: { mode: 'registered', provider: 'local', model: 'qwen', minIntervalMs: 0 }, ...config },
    llm,
  })
  await harness.run()
  await callRoute(harness, '/progress-union/active', jsonReq('POST', '/progress-union/active', { sessionId: SESSION, active: true, source: 'command' }))
  await harness.toolMap.get('progress_update').definition.execute(
    { changes: [{ title: '接数据面', status: 'doing' }, { title: '写面板', percent: 30 }, { title: '补测试' }] },
    { agent: harness.agent },
  )
  return harness
}

async function snapshot(harness) {
  const res = await callRoute(harness, '/progress-union/snapshot', { method: 'GET', url: `/progress-union/snapshot?sessionId=${SESSION}`, headers: {} })
  return res.json()
}

async function ops(harness, body) {
  const res = await callRoute(harness, OPS, jsonReq('POST', OPS, body))
  return { status: res.status, json: res.json() }
}

// ── validateBoard（纯函数）──────────────────────────────────────────────

test('validateBoard：合法板通过，接受数组或 {items}', () => {
  const ok = validateBoard([{ id: 'a', title: '甲', status: 'doing', percent: 20, order: 0 }, { id: 'b', title: '乙', status: 'todo', order: 1 }])
  assert.equal(ok.ok, true, ok.errors.join('；'))
  assert.equal(ok.count, 2)
  assert.deepEqual(ok.warnings, [])
  assert.equal(validateBoard({ items: [{ title: '甲' }] }).ok, true)
})

test('validateBoard：硬错逐项拦下（项数/title/status 枚举/done⇒100/percent 越界）', () => {
  assert.equal(validateBoard('nope').ok, false, '非数组必须是硬错')
  const tooMany = validateBoard(Array.from({ length: 61 }, (_, i) => ({ title: 't' + i })))
  assert.match(tooMany.errors.join(' '), /项数 61 超过上限 60/)
  assert.match(validateBoard([{ status: 'doing' }]).errors.join(' '), /缺少 title/)
  assert.match(validateBoard([{ title: '很长的'.repeat(70) }]).errors.join(' '), /title 过长/)
  assert.match(validateBoard([{ title: '甲', status: 'pending-ish' }]).errors.join(' '), /status 非法/)
  assert.match(validateBoard([{ title: '甲', status: 'done', percent: 50 }]).errors.join(' '), /done 但 percent=50/)
  assert.match(validateBoard([{ title: '甲', percent: 140 }]).errors.join(' '), /percent 越界/)
  assert.match(validateBoard([{ title: '甲', order: 'x' }]).errors.join(' '), /order 不是数字/)
  assert.match(validateBoard(['nope']).errors.join(' '), /不是对象/)
})

test('validateBoard：可疑但可写的只进 warnings（空板/重复 title/order 重复/多 doing）', () => {
  const empty = validateBoard([])
  assert.equal(empty.ok, true)
  assert.match(empty.warnings.join(' '), /空板/)
  const dup = validateBoard([{ title: '甲', status: 'doing', order: 0 }, { title: '甲', status: 'doing', order: 0 }])
  assert.equal(dup.ok, true)
  assert.match(dup.warnings.join(' '), /title 与前面重复/)
  assert.match(dup.warnings.join(' '), /order 重复：0/)
  assert.match(dup.warnings.join(' '), /同时 doing 2 项/)
})

// ── validateProposal（模型输出格式门）────────────────────────────────

test('validateProposal：合规输出直接过；thinking 只是展示字段，缺了不打回', () => {
  const state = { items: [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }] }
  assert.equal(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', status: 'doing' }], answer: 'ok' }, 'refine').ok, true)
  assert.equal(validateProposal(state, { changes: [{ kind: 'add', title: '丙' }] }, 'mutate').ok, true, '无 thinking 也必须过')
  assert.equal(validateProposal(state, { board: { changes: [{ kind: 'remove', id: 'b' }] } }, 'mutate').ok, true, '兼容 {board:{changes}} 旧形状')
  assert.equal(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', status: 'done' }], answer: '完成' }, 'mutate').ok, true, 'done 不强制带 percent：落盘时由 applyOneChange 补 100')
})

test('validateProposal：吃不下的一律打回（非对象/缺 changes/kind 非枚举/幽灵 id/缺 title/edit 空转/percent 越界）', () => {
  const state = { items: [{ id: 'a', title: '甲' }] }
  const none = validateProposal(state, null, 'refine')
  assert.equal(none.ok, false)
  assert.match(none.errors[0], /不是可解析的 JSON 对象/)
  assert.match(validateProposal(state, { answer: 'x' }, 'refine').errors.join(' '), /缺少 changes 数组/)
  assert.match(validateProposal(state, { changes: ['nope'] }, 'refine').errors.join(' '), /不是对象/)
  assert.match(validateProposal(state, { changes: [{ kind: 'teleport', id: 'a' }] }, 'refine').errors.join(' '), /kind 非法/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'ghost', status: 'done' }] }, 'refine').errors.join(' '), /不在板上/)
  assert.match(validateProposal(state, { changes: [{ kind: 'remove', id: 'ghost' }] }, 'mutate').errors.join(' '), /不在板上/)
  assert.match(validateProposal(state, { changes: [{ kind: 'add', title: '  ' }] }, 'refine').errors.join(' '), /缺少 title/)
  assert.match(validateProposal(state, { changes: [{ kind: 'add', title: '很长的'.repeat(70) }] }, 'refine').errors.join(' '), /title 过长/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a' }] }, 'refine').errors.join(' '), /没有任何要改的字段/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', status: 'pending-ish' }] }, 'refine').errors.join(' '), /status 非法/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', percent: 140 }] }, 'refine').errors.join(' '), /percent 越界/)
  assert.match(validateProposal(state, { changes: [{ kind: 'edit', id: 'a', order: 'x' }] }, 'refine').errors.join(' '), /order 不是数字/)
})

test('validateProposal：条数超上限只截断不打回；ask 只硬要求 answer', () => {
  const state = { items: [{ id: 'a', title: '甲' }] }
  const many = { changes: Array.from({ length: 12 }, (_, i) => ({ kind: 'add', title: '拆项 ' + i })) }
  assert.equal(validateProposal(state, many, 'refine').ok, true, '超上限走截断（可部分交付），不因此烧 token 重问')
  assert.equal(validateProposal(state, { changes: [], answer: '  ' }, 'ask').ok, false, 'ask 没 answer 等于没回答')
  assert.equal(validateProposal(state, { changes: [{ kind: 'add', title: '丙' }], answer: '好' }, 'ask').ok, true, 'ask 硬塞 changes 由路由丢弃，不算格式错')
})

// ── /ops/providers ──────────────────────────────────────────────────────

test('providers：llm.listProviders 有值就列出来；服务缺失退回空数组不报错', async () => {
  const harness = await booted({ providers: [{ id: 'local', models: [{ id: 'qwen', label: 'Qwen 3' }, 'deepseek'] }, { name: 'other' }] })
  const res = await callRoute(harness, `${OPS}/providers`, { method: 'GET', url: `${OPS}/providers`, headers: {} })
  const json = res.json()
  assert.equal(json.ok, true)
  assert.equal(json.disabled, false, '默认开关下 providers 必须报 disabled=false')
  assert.deepEqual(json.providers.map((p) => p.id), ['local', 'other'])
  assert.deepEqual(json.providers[0].models.map((m) => m.id), ['qwen', 'deepseek'])
  assert.equal(json.default.provider, 'local', '无宿主默认选择时退回设置页')

  const bare = await booted({ reply: '{}' })
  const j2 = (await callRoute(bare, `${OPS}/providers`, { method: 'GET', url: `${OPS}/providers`, headers: {} })).json()
  assert.deepEqual(j2.providers, [], 'listProviders 不存在必须给空数组')
  assert.equal(j2.configured.mode, 'registered')

  const wrong = await callRoute(harness, `${OPS}/providers`, { method: 'POST', url: `${OPS}/providers`, headers: {} })
  assert.equal(wrong.status, 405)
})

test('ops.enabled=false：providers 报 disabled 且不枚举宿主、refine/mutate/ask 一律 403，validate 照常可用', async () => {
  let listed = 0
  const harness = await booted({
    config: { ops: { enabled: false } },
    providers: [{ id: 'local', models: ['qwen'] }],
  })
  const src = harness.ctx.get('llm')
  const origin = src.listProviders
  src.listProviders = async () => { listed += 1; return origin() }
  const prov = (await callRoute(harness, `${OPS}/providers`, { method: 'GET', url: `${OPS}/providers`, headers: {} })).json()
  assert.equal(prov.disabled, true, '开关关掉必须告知客户端，而不是只给空数组')
  assert.deepEqual(prov.providers, [])
  assert.equal(listed, 0, '关了就不再打宿主 listProviders')
  for (const op of ['refine', 'mutate', 'ask']) {
    const r = await ops(harness, { sessionId: SESSION, op, question: '拆一下' })
    assert.equal(r.status, 403, `${op} 在 ops.enabled=false 时必须 403`)
    assert.match(r.json.error, /关闭|ops\.enabled/)
  }
  const v = await ops(harness, { sessionId: SESSION, op: 'validate' })
  assert.equal(v.status, 200, 'validate 是零 token 的本地体检，不被开关封掉')
  assert.equal(v.json.ok, true)
})

// ── /ops validate：本地活，不进 LLM ────────────────────────────────────

test('op=validate 纯本地跑，一次 llm 调用都不发', async () => {
  const calls = []
  const harness = await booted({ reply: '{"changes":[]}', calls })
  const r = await ops(harness, { sessionId: SESSION, op: 'validate' })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.applied, false)
  assert.equal(r.json.validation.count, 3)
  assert.equal(calls.length, 0, 'validate 不得花 token')
})

// ── /ops refine / mutate：落盘 + 护栏 ──────────────────────────────────

test('op=refine 合规输出落盘 add+edit(order)：thinking / attempts / 自动体检一并回给客户端', async () => {
  let reply = '{}'
  const calls = []
  const harness = await booted({ calls, reply: () => reply })
  const before = await snapshot(harness)
  const target = before.items.find((i) => i.title === '写面板')
  assert.ok(target, '种子板必须有「写面板」项')
  reply = JSON.stringify({
    thinking: '「写面板」偏粗，拆成数据面与展示面两步',
    changes: [
      { kind: 'add', title: '拆：解析 tool/result', status: 'todo', percent: 0 },
      { kind: 'edit', id: target.id, status: 'doing', percent: 40 },
    ],
    answer: '已按数据面拆成两步',
  })
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.ok, true)
  assert.equal(r.json.applied, true)
  assert.equal(r.json.changes.length, 2)
  assert.equal(r.json.answer, '已按数据面拆成两步')
  assert.equal(r.json.thinking, '「写面板」偏粗，拆成数据面与展示面两步', '思考区要原样透出')
  assert.equal(r.json.attempts, 1, '一次就合规不应重试')
  assert.equal(r.json.validation.ok, true, '落盘后的体检结论随回执自动带回')
  assert.deepEqual(r.json.validation.errors, [])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'local')
  assert.equal(calls[0].model, 'qwen')
  const after = await snapshot(harness)
  assert.equal(after.items.length, before.items.length + 1)
  assert.equal(after.revision, before.revision + 1)
})

test('输出不符格式（幽灵 id + 空 title）→ 打回重问，第两轮合规才落盘', async () => {
  const seq = [
    JSON.stringify({ changes: [{ kind: 'edit', id: 'not-a-real-id', status: 'done' }, { kind: 'add', title: '' }], answer: 'x' }),
    JSON.stringify({ thinking: '上一条用了板上没有的 id', changes: [{ kind: 'add', title: '拆：校验回写' }], answer: '重新给一版' }),
  ]
  const calls = []
  const harness = await booted({ calls, reply: () => seq.shift() })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.applied, true)
  assert.equal(r.json.attempts, 2, '第一轮必须被打回')
  assert.equal(r.json.changes.length, 1)
  assert.equal(r.json.answer, '重新给一版')
  assert.equal(calls.length, 2, '打回要真的再问一次')
  const second = calls[1].messages[0].content[0].text
  assert.match(second, /不符合校验格式/, '打回时要把原提示与错误清单一起喂回')
  assert.match(second, /不在板上/)
  assert.match(second, /缺少 title/)
  const after = await snapshot(harness)
  assert.equal(after.revision, before.revision + 1, '不允许半应用：只在合规那一轮落盘')
})

test('三轮都不合规 → 502，一次板都未动', async () => {
  const calls = []
  const harness = await booted({ calls, reply: '{"changes":[{"kind":"teleport","id":"x"}]}' })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.status, 502)
  assert.match(r.json.error, /没有返回符合校验格式的输出/)
  assert.match(r.json.error, /kind 非法/)
  assert.equal(calls.length, 3, '一次原始 + 两次打回')
  assert.equal((await snapshot(harness)).revision, before.revision, '打回失败不许留痕')
})

test('op=ask 没给 answer 也算不合格，打回一轮后取到回答', async () => {
  const seq = ['{"changes":[]}', '{"thinking":"板上只有一项 doing","changes":[],"answer":"只有「接数据面」在做"}']
  const calls = []
  const harness = await booted({ calls, reply: () => seq.shift() })
  const r = await ops(harness, { sessionId: SESSION, op: 'ask', question: '现在卡在哪' })
  assert.equal(r.json.ok, true)
  assert.equal(r.json.attempts, 2)
  assert.match(r.json.answer, /只有「接数据面」/)
  assert.equal(r.json.thinking, '板上只有一项 doing')
  assert.equal(calls.length, 2)
})

test('op=mutate 能把指令翻成删除（只认板上真 id），并触发 R4 队列提醒', async () => {
  let reply = '{}'
  const harness = await booted({ reply: () => reply })
  const snap = await snapshot(harness)
  const last = snap.items.find((i) => i.title === '补测试')
  reply = JSON.stringify({ changes: [{ kind: 'remove', id: last.id }], answer: '删掉了' })
  const r = await ops(harness, { sessionId: SESSION, op: 'mutate', question: '把补测试删掉' })
  assert.equal(r.json.applied, true)
  assert.equal(r.json.attempts, 1, '只给板上真 id 就是一次过')
  assert.deepEqual(r.json.changes, [{ id: last.id, title: '补测试', removed: true }])
  const after = await snapshot(harness)
  assert.equal(after.items.some((i) => i.title === '补测试'), false)
  // R4：删除是结构性变更 → idle 走 followup 落队列
  const notice = harness.followups.at(-1)
  assert.ok(notice, '结构性变更必须落输入队列')
  assert.equal(notice.source.kind, 'user', 'isHumanSteer 只认 kind=user')
  assert.match(notice.content[0].text, /<progress-major-change rev="\d+">/)
  // 回执必须把「已落队列」告知客户端（/ops 与 /action 同一套门控语义）
  assert.equal(r.json.notified, true, 'ops 落盘的结构性变更必须回执 notified=true')
  assert.equal(r.json.noticeMerged, false)
  const before2 = harness.followups.length
  const other = after.items.find((i) => i.title !== '补测试')
  reply = JSON.stringify({ changes: [{ kind: 'remove', id: other.id }] })
  const r2 = await ops(harness, { sessionId: SESSION, op: 'mutate', question: '再删一项' })
  assert.equal(r2.json.applied, true)
  assert.equal(r2.json.notified, false, '同回合第二次 ops 改板被合并，不得假装新投了一条')
  assert.equal(r2.json.noticeMerged, true, '但必须让客户端知道“本回合已经提醒过”，否则它会另发 wake')
  assert.equal(harness.followups.length, before2, '同回合仍只一条队列消息')
})

test('op=mutate/ask 缺 question、未知 op、缺 sessionId 一律 400', async () => {
  const harness = await booted({ reply: '{"changes":[]}' })
  assert.equal((await ops(harness, { sessionId: SESSION, op: 'mutate' })).status, 400)
  assert.equal((await ops(harness, { sessionId: SESSION, op: 'ask' })).status, 400)
  assert.equal((await ops(harness, { sessionId: SESSION, op: 'teleport' })).status, 400)
  assert.equal((await ops(harness, { sessionId: '', op: 'validate' })).status, 400)
})

test('未配置辅助模型 → 400，且不落任何改动', async () => {
  const harness = await booted({ config: { assistant: { mode: '' } }, reply: '{"changes":[{"kind":"add","title":"x"}]}' })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /辅助模型未配置/)
  const after = await snapshot(harness)
  assert.equal(after.revision, before.revision, '拿不到模型就不许动板')
})

test('模型乱答（无 JSON）→ 三轮都拉不回来，502 且板不变', async () => {
  const calls = []
  const harness = await booted({ calls, reply: '我觉得可以拆成三步，你先看看代码' })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.status, 502)
  assert.match(r.json.error, /无法解析|没有返回|不是可解析/)
  assert.equal(calls.length, 3, '纯文本回答同样走打回，不是一次就放弃')
  assert.equal((await snapshot(harness)).revision, before.revision)
})

test('模型给超过 8 条改动只应用前 8 条', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ kind: 'add', title: '拆项 ' + i }))
  const harness = await booted({ reply: JSON.stringify({ changes: many, answer: 'ok' }) })
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.changes.length, 8)
  assert.equal((await snapshot(harness)).items.length, 3 + 8)
})

// ── ask：只回文本 ──────────────────────────────────────────────────────

test('op=ask 只回文本：模型硬塞 changes 也不落盘', async () => {
  const calls = []
  const harness = await booted({
    calls,
    reply: JSON.stringify({ changes: [{ kind: 'add', title: '不该出现' }], answer: '三项里只有「接数据面」在做' }),
  })
  const before = await snapshot(harness)
  const r = await ops(harness, { sessionId: SESSION, op: 'ask', question: '现在卡在哪' })
  assert.equal(r.json.ok, true)
  assert.equal(r.json.applied, false)
  assert.equal(r.json.changes.length, 0)
  assert.match(r.json.answer, /只有「接数据面」/)
  assert.equal(calls.length, 1)
  const after = await snapshot(harness)
  assert.equal(after.revision, before.revision, 'ask 绝不改板')
})

test('喂给模型的板必须带 id（否则它无法指认 edit/remove 哪一项）', async () => {
  const calls = []
  const harness = await booted({ calls, reply: '{"changes":[],"answer":"x"}' })
  const snap = await snapshot(harness)
  await ops(harness, { sessionId: SESSION, op: 'refine' })
  const user = calls[0].messages[0].content[0].text
  for (const item of snap.items) assert.ok(user.includes(item.id), `提示里必须含板上项 id ${item.id}`)
  assert.match(user, /<progress-board ids="true">/)
})

// ── origin='ops' 不冒充主模型 ──────────────────────────────────────────

test('ops 落盘不重置 stepsSinceModel：催办仍按原步数报滞后', async () => {
  const harness = await booted({ reply: JSON.stringify({ changes: [{ kind: 'add', title: '拆项' }], answer: 'ok' }) })
  for (let i = 0; i < 4; i += 1) harness.emit('step/start', {})
  const text = () => harness.contexts.get('progress-union-observer')()
  assert.match(text(), /synced="4 步前"/)
  const r = await ops(harness, { sessionId: SESSION, op: 'refine' })
  assert.equal(r.json.applied, true)
  assert.match(text(), /synced="4 步前"/, '侧边栏 LLM 操作不算「模型已同步」')
})
