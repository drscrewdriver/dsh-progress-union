/**
 * Phase 4 验收：恢复链（head → head-1 → null degraded）+ 契约面（HTTP 三路由 / 锚点 archive 字段）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { archiveDir, archiveVersionPath, writeArchiveVersion, readIndex, isArchive } from '../archive.js'
import { isAnchor } from '../anchor.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'union-restore-'))
const { SESSION, createHarness, getReq, fakeRes } = await import('./harness.mjs')

function makeEntry(rev, over = {}) {
  return {
    version: 1, sessionId: SESSION, seq: 0, revision: rev, at: Date.now(), reason: 'turn',
    task: { title: '恢复测试', goal: { objective: '恢复目标', phase: 'active', roundsStarted: 0 } },
    board: { enabled: true, summary: { total: 1, done: 1, doing: 0, todo: 0, blocked: 0, percent: 100 }, items: [] },
    handoff: { objective: '恢复目标', doneSoFar: ['甲'], inFlight: [], nextItems: [], filesTouched: [], openUnits: [], lastTurn: { turn: rev, startSeq: 0, endSeq: 0, summary: '' }, generatedBy: 'rules' },
    truncated: false,
    ...over,
  }
}

function seedVersions(root, revs) {
  const d = archiveDir(root, SESSION)
  fs.rmSync(d, { recursive: true, force: true })
  const seqs = revs.map((rev) => writeArchiveVersion(d, makeEntry(rev)).seq)
  return { dir: d, seqs }
}

async function boot(root) {
  const harness = createHarness({ config: { archiveRoot: root } })
  await harness.run()
  return harness
}

async function get(harness, url) {
  const route = harness.routes.get(new URL(url, 'http://x').pathname)
  const res = fakeRes()
  await route.handler(getReq(url), res)
  return res
}

test('head 正常：/archive/latest 返回 head 且 degraded=false', async () => {
  const root = path.join(TMP, 'normal')
  const { seqs } = seedVersions(root, [11, 12])
  const harness = await boot(root)
  const res = await get(harness, '/progress-union/archive/latest?sessionId=' + SESSION)
  assert.equal(res.status, 200)
  const body = res.json()
  assert.equal(body.ok, true)
  assert.equal(body.degraded, false)
  assert.equal(isArchive(body.archive), true, 'GET 返回体通过 isArchive')
  assert.equal(body.archive.seq, seqs.at(-1))
  assert.equal(body.archive.handoff.objective, '恢复目标')
})

test('head 坏（checksum 不匹配）→ 自动回退 head-1 且 degraded=true', async () => {
  const root = path.join(TMP, 'head-broken')
  const { dir, seqs } = seedVersions(root, [21, 22])
  const headFile = archiveVersionPath(dir, seqs.at(-1))
  const parsed = JSON.parse(fs.readFileSync(headFile, 'utf8'))
  parsed.board.summary.percent = 7
  fs.writeFileSync(headFile, JSON.stringify(parsed))
  const harness = await boot(root)
  const body = (await get(harness, '/progress-union/archive/latest?sessionId=' + SESSION)).json()
  assert.equal(body.ok, true)
  assert.equal(body.degraded, true)
  assert.equal(body.archive.seq, seqs.at(-2), '回退到 head-1')
})

test('head 与 head-1 都坏 → 返回 null + degraded（绝不当作从零开始）', async () => {
  const root = path.join(TMP, 'both-broken')
  const { dir, seqs } = seedVersions(root, [31, 32])
  for (const seq of seqs) {
    const file = archiveVersionPath(dir, seq)
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    parsed.reason = 'tampered'
    fs.writeFileSync(file, JSON.stringify(parsed))
  }
  const harness = await boot(root)
  const body = (await get(harness, '/progress-union/archive/latest?sessionId=' + SESSION)).json()
  assert.equal(body.ok, false)
  assert.equal(body.degraded, true)
  assert.equal(body.archive, undefined)
})

test('目录不存在 → ok=false、degraded=false、reason=missing（没有归档 ≠ 坏版）', async () => {
  const harness = await boot(path.join(TMP, 'no-dir'))
  const body = (await get(harness, '/progress-union/archive/latest?sessionId=' + SESSION)).json()
  assert.equal(body.ok, false)
  assert.equal(body.degraded, false)
  assert.equal(body.reason, 'missing')
})

test('路由契约：非 GET → 405；缺 sessionId → 400；versions 倒序且 limit 生效', async () => {
  const root = path.join(TMP, 'routes')
  const { seqs } = seedVersions(root, [41, 42, 43])
  const harness = await boot(root)

  const post = await get(harness, '/progress-union/archive/latest?sessionId=' + SESSION)
  assert.equal(post.status, 200) // GET 正常
  const route = harness.routes.get('/progress-union/archive/latest')
  const res405 = fakeRes()
  await route.handler({ method: 'POST', url: '/progress-union/archive/latest', headers: {} }, res405)
  assert.equal(res405.status, 405)

  const res400 = await get(harness, '/progress-union/archive/latest')
  assert.equal(res400.status, 400)

  const versions = (await get(harness, '/progress-union/archive/versions?sessionId=' + SESSION + '&limit=2')).json()
  assert.equal(versions.ok, true)
  assert.equal(versions.headSeq, seqs.at(-1))
  assert.deepEqual(versions.versions.map((v) => v.seq), [seqs[2], seqs[1]])

  const one = (await get(harness, '/progress-union/archive/version?sessionId=' + SESSION + '&seq=' + seqs[0])).json()
  assert.equal(one.ok, true)
  assert.equal(one.archive.seq, seqs[0])

  const badSeq = await get(harness, '/progress-union/archive/version?sessionId=' + SESSION + '&seq=abc')
  assert.equal(badSeq.status, 400)
})

test('锚点面：isAnchor 对新增 archive 字段仍 true；archive.handoff 可读；ANCHOR_VERSION 不变', async () => {
  const root = path.join(TMP, 'anchor')
  seedVersions(root, [51])
  const harness = await boot(root)
  const anchor = harness.provided.get('progressAnchor').get(SESSION)
  assert.equal(isAnchor(anchor), true)
  assert.equal(anchor.version, 1)
  assert.equal(anchor.archive.seq, 1)
  assert.equal(anchor.archive.handoff.objective, '恢复目标')
  assert.equal(harness.provided.get('progressAnchor').handoff(SESSION).objective, '恢复目标')
  assert.equal(harness.provided.get('progressAnchor').archive('no-such-session'), null)
})