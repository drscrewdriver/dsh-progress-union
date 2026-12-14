/**
 * 真源：src/host/inject-face.ts —— 注入面与回勾（观察块/检查点投影 + 板项 done → tasks.md 回勾）。
 * 这里只驱动回勾的三层护栏与两个纯投影：文件是用户资产，护栏错了就是改写别人的文件。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const { createInjectFace } = await import('../host/inject-face.js')

function faceOf({ cfg, state, plan }) {
  const base = {
    cfg,
    states: new Map([['s1', state]]),
    taskMap: new Map(),
    now: () => 1000,
    agentOfSession: new Map(),
    isEnabled: () => true,
    scanPlan: () => plan,
    invalidatePlan() {},
    persist() {},
    obsOf: () => ({}),
  }
  return createInjectFace(new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop]
      return () => undefined
    },
    has: () => true,
  }))
}

function tmpPlan(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-echo-'))
  fs.writeFileSync(path.join(dir, 'tasks.md'), lines.join('\n'), 'utf8')
  return dir
}

test('回勾：planSync=read 时一个字都不写（默认只读护栏）', () => {
  const dir = tmpPlan(['- [ ] task_1 标题'])
  const face = faceOf({
    cfg: { planSync: 'read' },
    state: { items: [{ status: 'done', title: 'task_1 标题', current: '跑通了' }] },
    plan: { dir, file: 'tasks.md', slug: 'p1', counts: { pending: 1 }, phases: [{ tasks: [{ id: 'task_1', checked: false, line: 1 }] }] },
  })
  assert.equal(face.maybeEchoBack('s1'), 0)
  assert.equal(fs.readFileSync(path.join(dir, 'tasks.md'), 'utf8'), '- [ ] task_1 标题', '文件保持未勾选')
})

test('回勾：sync + 板项 done 命中未勾行 → 只翻勾选态并追加 ✅ 证据，同 key 不重复写', () => {
  const dir = tmpPlan(['- [ ] task_1 标题'])
  const invalidated = []
  const cfg = { planSync: 'sync' }
  const state = { items: [{ status: 'done', title: 'task_1 标题', current: '验证通过' }] }
  const plan = { dir, file: 'tasks.md', slug: 'p1', counts: { pending: 1 }, phases: [{ tasks: [{ id: 'task_1', checked: false, line: 1 }] }] }
  const face = createInjectFace(new Proxy({
    cfg,
    states: new Map([['s1', state]]),
    taskMap: new Map(),
    now: () => 1000,
    agentOfSession: new Map(),
    isEnabled: () => true,
    scanPlan: () => plan,
    invalidatePlan: (sid) => { invalidated.push(sid) },
    persist() {},
    obsOf: () => ({}),
  }, {
    get(target, prop) {
      if (prop in target) return target[prop]
      return () => undefined
    },
    has: () => true,
  }))
  assert.equal(face.maybeEchoBack('s1'), 1)
  const text = fs.readFileSync(path.join(dir, 'tasks.md'), 'utf8')
  assert.ok(text.startsWith('- [x] task_1 标题'), '勾选态翻成 [x]，任务本体不被改写：' + text)
  assert.ok(/✅（验证：验证通过；\d{4}-\d{2}-\d{2}）/.test(text), '追加带日期的证据：' + text)
  assert.deepEqual(invalidated, ['s1'], '文件变了必须让计划缓存失效')
  assert.equal(face.maybeEchoBack('s1'), 0, '10 分钟内同 key 不重复回勾')
  assert.equal(fs.readFileSync(path.join(dir, 'tasks.md'), 'utf8'), text, '第二次不改文件')
})

test('观察块：observer.enabled=false 时投影为空串（不占 token）', () => {
  const face = faceOf({
    cfg: { planSync: 'off', observer: { enabled: false } },
    state: { items: [], enabled: true, revision: 1 },
    plan: null,
  })
  assert.equal(face.observerContext('s1'), '')
  assert.equal(face.observerNudgeContext('s1'), '')
})

test('planCheckedStats：按 phase 统计已勾/总数/整段完成；未绑计划或 sync=off 给 null', () => {
  const plan = {
    phases: [
      { tasks: [{ checked: true }, { checked: true }] },
      { tasks: [{ checked: true }, { checked: false }, { checked: false }] },
      { tasks: [] },
    ],
  }
  const face = faceOf({
    cfg: { planSync: 'read', observer: { enabled: false } },
    state: { planSlug: 'p1', items: [], enabled: true },
    plan,
  })
  assert.deepEqual(face.planCheckedStats('s1'), { checked: 3, total: 5, completedPhases: 1 })
  const unbound = faceOf({ cfg: { planSync: 'read', observer: { enabled: false } }, state: { planSlug: '', items: [] }, plan })
  assert.equal(unbound.planCheckedStats('s1'), null)
  const off = faceOf({ cfg: { planSync: 'off', observer: { enabled: false } }, state: { planSlug: 'p1', items: [] }, plan })
  assert.equal(off.planCheckedStats('s1'), null, 'planSync=off 不统计')
})

test('workSetOf：只算未完成项，status:title 排序后拼串（历史有用度门的指纹）', () => {
  const face = faceOf({ cfg: { planSync: 'off', observer: { enabled: false } }, state: { items: [] }, plan: null })
  assert.equal(face.workSetOf(null), '')
  assert.equal(
    face.workSetOf([
      { status: 'todo', title: 'b' },
      { status: 'done', title: '完成' },
      { status: 'doing', title: 'a' },
    ]),
    'doing:a|todo:b',
  )
})
