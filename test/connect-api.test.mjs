/**
 * connect-api.js 纯逻辑：provider 家族 / 异常与豁免码 / attempt stream 提取 / 阻塞原因文案。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CONNECT_API_EXEMPT_CODES,
  CONNECT_PROVIDER_FAMILIES,
  connectApiBlockReason,
  connectApiLabel,
  extractAttemptFailure,
  isConnectApiAnomaly,
  isConnectProvider,
  normalizeFailureCode,
  normalizeProvider,
} from '../host/connect-api.js'

const finishError = (failure, extra = {}) => ({
  chunk: { type: 'finish', reason: { kind: 'error', failure }, ...extra },
})

test('provider 家族：全量变体命中，非家族不命中', () => {
  for (const id of ['trae', 'trae-enterprise', 'trae-global', 'trae-solo-cn', 'trae-solo', 'workbuddy', 'workbuddy-global']) {
    assert.equal(isConnectProvider(id), true, `${id} 必须判为 connect 家族`)
  }
  for (const id of ['deepseek-official', 'deepseek-account', 'opencode-go', 'traeuser', 'workbuddy2', '']) {
    assert.equal(isConnectProvider(id), false, `${id} 不得判为 connect 家族`)
  }
  assert.equal(isConnectProvider(undefined), false)
  assert.equal(isConnectProvider(null), false)
})

test('provider 归一：大小写与空白不改变判定', () => {
  assert.equal(normalizeProvider(' Trae-Global '), 'trae-global')
  assert.equal(isConnectProvider(' WORKBUDDY '), true)
})

test('异常码矩阵与豁免码矩阵', () => {
  for (const code of ['RATE_LIMIT', 'AUTH', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'QUOTA', 'UNKNOWN']) {
    assert.equal(isConnectApiAnomaly('trae', { code }), true, `${code} 必须判异常`)
  }
  for (const code of CONNECT_API_EXEMPT_CODES) {
    assert.equal(isConnectApiAnomaly('workbuddy-global', { code: code.toLowerCase() }), false, `${code} 必须豁免`)
  }
  assert.equal(isConnectApiAnomaly('deepseek-official', { code: 'RATE_LIMIT' }), false)
  assert.equal(normalizeFailureCode({ code: ' auth ' }), 'AUTH')
})

test('extractAttemptFailure：真实 stream 形状（带 chunk 包装）', () => {
  const f = extractAttemptFailure([
    { chunk: { type: 'start' } },
    { chunk: { type: 'text', text: 'hi' } },
    finishError({ code: 'RATE_LIMIT', status: 429, message: 'Trae throttled the SOLO channel' }),
  ])
  assert.deepEqual(f, { code: 'RATE_LIMIT', status: 429, message: 'Trae throttled the SOLO channel' })
})

test('extractAttemptFailure：多个 finish 取最后一次失败', () => {
  const f = extractAttemptFailure([
    finishError({ code: 'TIMEOUT' }),
    { chunk: { type: 'finish', reason: { kind: 'stop' } } },
    finishError({ code: 'AUTH', status: 403 }),
  ])
  assert.equal(f.code, 'AUTH')
  assert.equal(f.status, 403)
})

test('extractAttemptFailure：无 finish / 非 error / 非数组 → null（fail-open）', () => {
  assert.equal(extractAttemptFailure([{ chunk: { type: 'text', text: 'x' } }]), null)
  assert.equal(extractAttemptFailure([{ chunk: { type: 'finish', reason: { kind: 'stop' } } }]), null)
  assert.equal(extractAttemptFailure(undefined), null)
  assert.equal(extractAttemptFailure({}), null)
  assert.equal(extractAttemptFailure('nope'), null)
})

test('extractAttemptFailure：code 缺失回落 UNKNOWN，status 非数字不写入', () => {
  const f = extractAttemptFailure([{ chunk: { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } } }])
  assert.equal(f.code, 'UNKNOWN')
  assert.equal(f.message, 'boom')
  assert.equal(Object.prototype.hasOwnProperty.call(f, 'status'), false)
})

test('blockReason：≤200 字且含 provider 与 code', () => {
  const r = connectApiBlockReason('trae', { code: 'RATE_LIMIT', message: 'x'.repeat(400) })
  assert.ok(r.length <= 200, `blockedReason 必须 ≤200，实际 ${r.length}`)
  assert.match(r, /trae:RATE_LIMIT/)
  assert.match(r, /\/progress-goal resume/)
  assert.ok(!r.includes('xxxx'))
  assert.equal(connectApiLabel(' WorkBuddy-Global ', { code: 'auth' }), 'workbuddy-global:AUTH')
  assert.equal(connectApiLabel('trae', {}), 'trae:UNKNOWN')
})

test('家族与豁免常量是对外契约', () => {
  assert.deepEqual([...CONNECT_PROVIDER_FAMILIES], ['trae', 'workbuddy'])
  assert.deepEqual([...CONNECT_API_EXEMPT_CODES].sort(), ['ABORTED', 'CONTEXT_WINDOW_EXCEEDED', 'IMAGE_OFFLOAD_REQUIRED'])
})
