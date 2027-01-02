/**
 * 宿主半边的纯运行时工具（0.26.0 Phase 14 从 index.ts 的模块级段搬出）。
 *
 * 这些函数不碰 apply() 闭包：状态常量（UNIT_NAME / STALE_MS / SWEEP_MS …）、
 * 状态词表归一（normalizeStatus）、观察块显著性门（dlBucketOf / obsFacts /
 * salienceOf）、$DSH_HOME 进度文件与统计样本读写（parseProgressFile /
 * readFileTasks / loadStats / recordSamples / flushStats）、标题与阶段猜测。
 * 全部是「给数据就给结果」的纯函数或只操作模块级缓存（stats/read 回退），
 * 迁移前后逐字一致；index.ts 用同名 import 接回，行为零变化。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ANCHOR_ROUTES } from '../anchor.js'
import { STATUSES } from './board.js'

export const ANCHOR_ROUTE = ANCHOR_ROUTES.anchor
export const SNAPSHOT_ROUTE = ANCHOR_ROUTES.snapshot
export const UNIT_NAME = 'progress_union'
export const STALE_MS = 10 * 60 * 1000
// 0.13.0：辅助 LLM 的超时预算分档默认值（未显式配置 assistant.timeoutMs 时使用）。
// 本地路由的 35B 级模型一次 review 远超 20s，远端 API 通常 30s 内可完成。
export const ASSISTANT_TIMEOUT_LOCAL_MS = 90_000
export const ASSISTANT_TIMEOUT_REMOTE_MS = 30_000
export const KICKOFF_COOLDOWN_MS = 60 * 1000

// —— v0.5.0：plan 文档（codeplan 的 spec/tasks/checklist）——
export const PLAN_FILES = ['tasks.md', 'checklist.md', 'spec.md']
// 候选目录判定只用勾选类文件：只有 spec.md 的计划还没拆任务，既无可喂也没法回勾。
// 状态别名归一：PTC 通道（run_code 内 tools.progress_update）**不经过工具 schema**，
// 模型会按官方 todo 词表传 pending/in_progress/completed——旧版直接抛「未知状态」，
// 整批 changes 全灭（session-1969 实测）。这里只做词表归一，不猜语义。
export const STATUS_ALIASES = new Map([
  ['todo', 'todo'], ['pending', 'todo'], ['open', 'todo'], ['not-started', 'todo'],
  ['doing', 'doing'], ['in_progress', 'doing'], ['in-progress', 'doing'], ['inprogress', 'doing'],
  ['running', 'doing'], ['active', 'doing'], ['started', 'doing'], ['wip', 'doing'],
  ['done', 'done'], ['completed', 'done'], ['complete', 'done'], ['finished', 'done'],
  ['blocked', 'blocked'], ['blocker', 'blocked'], ['failed', 'blocked'], ['error', 'blocked'],
  ['stuck', 'blocked'], ['waiting', 'blocked'],
])
export function normalizeStatus(raw: any) {
  if (typeof raw !== 'string') return undefined
  const key = raw.trim().toLowerCase()
  if (!key) return undefined
  if (STATUSES.has(key)) return key
  return STATUS_ALIASES.get(key)
}

/** 板结构指纹：只看每项 id 与 status（排序后拼串），非数组按空板处理。 */
export function boardShapeSig(items: any): string {
  return (Array.isArray(items) ? items : [])
    .map((it) => `${String(it && it.id || '')}:${String(it && it.status || '')}`)
    .sort().join('|')
}

// —— 0.10.0 观察块显著性门（salience gate）：确定性纯函数，无 Date.now / 随机 / 异步，保同态 ——
// 兜底静默上限 = refreshMs × 此倍数（默认 100s×3=300s），防假阴性让模型长时间看不到板。
export const OBS_SILENCE_CEIL_MULT = 3
// 下载进度收敛成档（0→<25→<50→<75→<100→满）：跨档才算显著，同档内抖字节不算。
export function dlBucketOf(percent: any) {
  if (percent === null || percent === undefined) return 'none'
  const n = Number(percent)
  if (!Number.isFinite(n)) return 'none'
  if (n < 25) return 'a'
  if (n < 50) return 'b'
  if (n < 75) return 'c'
  if (n < 100) return 'd'
  return 'e'
}
// 从观察者事实态 + 下载视图抽出「会抖动的软行」指纹（板 done/blocked/结构变更属硬触发，不在此）。
export function obsFacts(o: any, dl: any) {
  const lastTool = o.tools[o.tools.length - 1]
  const err = o.lastToolError
  return {
    toolErrSig: err ? `${err.name} ${String(err.message || '').slice(0, 48)}` : '',
    noteSig: String(o.assistantNote || ''),
    dlBucket: dl && dl.active ? dlBucketOf(dl.percent) : '',
    toolSig: lastTool ? `${lastTool.name}|${lastTool.brief || ''}` : '',
  }
}
// 加权显著分（0..1）：工具失败 0.8 > 助手结论 0.5 > 下载跨档 0.4 > 动作漂移 0.3。同输入同分。
export function salienceOf(prev: any, cur: any) {
  if (!prev) return 1
  let s = 0
  if (cur.toolErrSig && cur.toolErrSig !== prev.toolErrSig) s += 0.8
  if (cur.noteSig && cur.noteSig !== prev.noteSig) s += 0.5
  if (cur.dlBucket !== prev.dlBucket) s += 0.4
  if (cur.toolSig && cur.toolSig !== prev.toolSig) s += 0.3
  return Math.min(1, s)
}

// 0.18.1 R2：抢占白名单——只有用户消息可以打断并暂停目标。后台任务完成（tool-jobs）、
// 指令注入（agent-instructions）、插件回声、未知来源一律不得把 goal.phase 打成 paused。
export const PREEMPT_SOURCE_KINDS = new Set(['user'])
// /progress-goal 的其余常量（GOAL_PHASES / GOAL_SOURCE_KIND / PAUSE_REASONS /
// GOAL_BLOCK_STREAK / GOAL_TAG / GOAL_KICK_DELAY_MS）随 goal 域搬进 src/host/goal.ts。


// —— widget 侧时间与统计（DSH_HOME 与鲸程共文件，样本不迁移）——
export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
export const PROGRESS_DATA_DIR = path.join(DSH_HOME, 'dsh-progress')
export const PROGRESS_DIR = PROGRESS_DATA_DIR
/** 旧版根级单文件:只读回退来源,首次读到即复制到新根。 */
export const LEGACY_PROGRESS_FILE = path.join(DSH_HOME, 'dsh-progress.json')
export const LEGACY_STATS_FILE = path.join(DSH_HOME, 'dsh-progress-stats.json')
export const PROGRESS_FILE = path.join(PROGRESS_DATA_DIR, 'progress.json')
export const PROGRESS_DIR_KEEP_MS = 24 * 60 * 60 * 1000
export const STATS_FILE = path.join(PROGRESS_DATA_DIR, 'stats.json')
export const STATS_MAX = 400
/** 本插件自有文件(不是鲸程会话上报),目录扫描/清理必须跳过。 */
export const RESERVED_PROGRESS_FILES = new Set(['board.json', 'progress.json', 'stats.json'])

/** 旧根单文件存在而新根文件不存在时,一次性复制到新根(不改旧文件)。 */
export function promoteLegacyFile(next: string, legacy: string): void {
  try {
    if (fs.existsSync(next) || !fs.existsSync(legacy)) return
    fs.mkdirSync(path.dirname(next), { recursive: true })
    fs.copyFileSync(legacy, next)
  } catch (_err) {}
}
export const IDLE_END_MS = 10 * 60 * 1000 // 兜底：turn 打开但 10 分钟无活动视为卡死结束
export const FILE_STALE_MS = 2 * 60 * 1000 // 上报/板数据 2 分钟未更新视为陈旧
export const SWEEP_MS = 4000
export const BAD_READ_GRACE_MS = 2000

// ============================================================================
// 通用工具（board fork）
// ============================================================================

// 0.26.0：isObject / clone / text / finiteNumber 统一用 src/host/util.js（同实现）；
// 0.23.0 起本文件里一直重复声明了一份，0.26.0 类型收口时收敛为单一真源。

export function readCapped(file: any, maxBytes: any) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size <= 0) return ''
    const cap = Math.max(4096, Number(maxBytes) || 48 * 1024)
    if (st.size <= cap) return readJsonText(file)
    // 超大文件只读前 cap 字节（勾选表头通常在前部；截断由上层标注）
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(cap)
      const read = fs.readSync(fd, buf, 0, cap, 0)
      return buf.subarray(0, read).toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch (_err) {
    return ''
  }
}


// ============================================================================
// 时间引擎工具（widget fork；仅 board 关闭的回落路径才用关键词猜测）
// ============================================================================

export function readJsonText(file: any) {
  // 去 BOM：PowerShell 5.1 写出的 efbbbf 会让 JSON.parse 直接抛——表现为"文件明明在读不到"。
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
}

export const lastGoodByKey = new Map()
export let lastGoodAt = 0

export function parseProgressFile(file: any, key: any) {
  try {
    const parsed = JSON.parse(readJsonText(file))
    if (parsed && typeof parsed === 'object' && typeof parsed.task === 'string' && Array.isArray(parsed.stages)) {
      // v0.5.0：可选 steps（步骤名数组，与 stages 同义但更贴近任务表）与 group 透传，
      // 供迷你条按步骤渲染；老上报没有这两个字段时保持原形状，零迁移成本。
      if (!Array.isArray(parsed.steps) && Array.isArray(parsed.stages)) parsed.steps = parsed.stages
      if (typeof parsed.group !== 'string') parsed.group = ''
      lastGoodByKey.set(key, parsed)
      lastGoodAt = Date.now()
      return parsed
    }
  } catch (err) {
    // 只在"文件存在但读坏了"时兜底；文件被删要立刻消失（与鲸程行为一致）
    if (err && (err as any).code !== 'ENOENT') {
      const prev = lastGoodByKey.get(key)
      if (prev && Date.now() - lastGoodAt < BAD_READ_GRACE_MS) return prev
    }
    lastGoodByKey.delete(key)
  }
  return null
}

// 鲸程兼容层：读 $DSH_HOME/dsh-progress/<sid>.json 上报（板关闭时的增强层）。
// activeSids：调用方传入的活跃会话集合（本函数在模块级，不能直接引用 apply 闭包里的
// states/taskMap——那次越界引用会让 /dsh-progress/status 整条路由抛错）。
export function readFileTasks(activeSids: any) {
  const out = []
  const active = activeSids instanceof Set ? activeSids : new Set()
  let names: any[]
  try {
    names = fs.readdirSync(PROGRESS_DIR).filter((n) => n.endsWith('.json') && !RESERVED_PROGRESS_FILES.has(n))
  } catch (_err) {
    names = []
  }
  for (const name of names) {
    const full = path.join(PROGRESS_DIR, name)
    const parsed = parseProgressFile(full, full)
    if (parsed) out.push({ ...parsed, reportId: parsed.session ? String(parsed.session) : name.replace(/\.json$/, ''), source: 'dir' })
  }
  // 24 小时未更新的分文件顺手清理（活跃会话个位数，逐次 stat 可忽略）
  // v0.5.0 修正：**不得删掉还在跑的会话的上报文件**。旧逻辑只看 mtime，把「常驻
  // 会话超过 24h 没更新进度文件」与「过期垃圾」混为一谈——那次清理会直接顶掉
  // 用户正看着的任务条。现在只有「文件里声明的 session 不在活跃集合里」才允许删。
  for (const name of names) {
    const full = path.join(PROGRESS_DIR, name)
    try {
      const st = fs.statSync(full)
      if (Date.now() - st.mtimeMs <= PROGRESS_DIR_KEEP_MS) continue
      const parsed = parseProgressFile(full, full)
      const declared = parsed && parsed.session ? String(parsed.session) : ''
      const stem = name.replace(/\.json$/, '')
      if ((declared && active.has(declared)) || active.has(stem)) continue
      fs.unlinkSync(full)
      lastGoodByKey.delete(full)
    } catch (_err) {}
  }
  promoteLegacyFile(PROGRESS_FILE, LEGACY_PROGRESS_FILE)
  const legacy = parseProgressFile(PROGRESS_FILE, PROGRESS_FILE)
  if (legacy) out.push({ ...legacy, reportId: legacy.session ? String(legacy.session) : 'legacy', source: 'legacy' })
  return out
}

export const TITLE_MAP = [
  [/修|bug|报错|错误|不行|失败|坏了|出问题|异常|打不开/, '问题修复'],
  [/开发|实现|做|写|加一个|新增|功能|插件|脚本|搭|改|修改|优化|完善/, '功能开发'],
  [/为什么|原因|分析|查|排查|看看|看一下/, '问题分析'],
  [/整理|分类|移动|清理|重命名|归档|归纳/, '文件整理'],
  [/安装|部署|配置|接入/, '安装部署'],
  [/测试|验证|检查|试用/, '测试验证'],
  [/总结|回顾|复盘/, '总结'],
  [/方案|建议|怎么办|怎么弄|如何|怎么处理|给点/, '方案咨询'],
  [/\b(fix|bug|error|broken|crash|fail(ed|ure)?)\b/i, '问题修复'],
  [/\b(implement|add|build|create|feature|write|refactor)\b/i, '功能开发'],
  [/\b(why|analy[sz]e|investigate|check|debug|look into|figure out)\b/i, '问题分析'],
  [/\b(clean|organi[sz]e|sort|move|rename|archive)\b/i, '文件整理'],
  [/\b(install|deploy|setup|configure|migrate)\b/i, '安装部署'],
  [/\b(test|verify|validate|smoke)\b/i, '测试验证'],
  [/\b(summary|summari[sz]e|retro|retrospective|review)\b/i, '总结'],
  [/\b(plan|proposal|approach|options|how (do|to))\b/i, '方案咨询'],
]

export function summarizeTitle(text: any) {
  const raw = String(text || '').trim()
  if (!raw) return '新任务'
  for (const [re, label] of TITLE_MAP) {
    if ((re as RegExp).test(raw)) return label
  }
  let t = raw
  t = t.replace(/^(请你帮我|请你|帮我|麻烦你|麻烦|请|帮我一下|帮忙|能不能|可不可以|你给我|你帮我|你来|给我|你觉得|你怎么|你告诉我|那你|那你觉得|我想|我要)/, '')
  t = t.replace(/[。！!？?\s,，]+$/, '')
  t = t.trim()
  if (!t) return '新任务'
  const stop = t.search(/[。！!？?]/)
  if (stop > 0) t = t.slice(0, stop)
  if (t.length > 20) {
    if (/^[\x20-\x7E]*$/.test(t)) {
      const cut = t.slice(0, 20)
      const sp = cut.lastIndexOf(' ')
      t = (sp > 8 ? cut.slice(0, sp) : cut).trim() + '…'
    } else {
      t = t.slice(0, 20) + '…'
    }
  }
  return t
}

// 子智能体任务名不走 TITLE_MAP 归类（否则全叫"问题修复"分不清谁是谁），优先派发 label。
export function summarizeSubTitle(text: any) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim()
  if (!raw) return '子任务'
  let t = raw.replace(/^(请你帮我|请你|帮我|麻烦你|麻烦|请|帮我一下|帮忙|能不能|可不可以|你给我|你帮我|你来|给我)/, '').trim()
  const stop = t.search(/[。！!？?\n]/)
  if (stop > 0) t = t.slice(0, stop)
  if (t.length > 24) t = t.slice(0, 24) + '…'
  return t || '子任务'
}

// 自动阶段模板：仅 board 关闭时兜底显示（标注"自动估计"），锚点不吃这条。
export function guessStages(text: any) {
  const t = String(text || '')
  if (/修|bug|报错|错误|不行|失败|异常|打不开/.test(t)) return ['定位问题', '实施修复', '验证结果']
  if (/开发|实现|功能|插件|脚本|新增|搭建/.test(t)) return ['实现', '验证', '收尾']
  if (/为什么|原因|分析|排查|查|看看/.test(t)) return ['收集信息', '分析原因', '给出结论']
  if (/整理|分类|清理|移动|归档|归纳/.test(t)) return ['盘点现状', '分类处理', '校验交付']
  if (/方案|建议|怎么办|怎么弄|如何/.test(t)) return ['分析需求', '拟定方案', '交付方案']
  if (/安装|部署|配置|接入/.test(t)) return ['准备', '执行安装', '验证生效']
  return ['处理中', '收尾']
}

// 内置先验：1481 个真实 turn 实测，"跑到第 N 步时之后通常还要多久（秒）"。
export const ETA_PRIOR = [
  [1, 2, 66, 234],
  [2, 3, 55, 240],
  [3, 5, 60, 300],
  [5, 10, 72, 294],
  [10, 16, 66, 306],
  [16, 26, 138, 618],
  [26, Infinity, 186, 618],
]

export function priorFor(step: any) {
  const s = Math.max(1, Math.floor(Number(step) || 1))
  for (const r of ETA_PRIOR) if (s >= r[0] && s < r[1]) return { p50: r[2], p75: r[3] }
  return { p50: 180, p75: 900 }
}

export let statsCache: any = null
export let statsDirty = false
export let statsLastWrite = 0

export function loadStats() {
  if (statsCache) return statsCache
  try {
    promoteLegacyFile(STATS_FILE, LEGACY_STATS_FILE)
    const p = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'))
    statsCache = p && Array.isArray(p.samples)
      ? p.samples.filter((x: any) => x && isFinite(x.s) && isFinite(x.r)).slice(-STATS_MAX)
      : []
  } catch (_err) {
    statsCache = []
  }
  return statsCache
}

// 本机样本够 20 条/桶就用本机分位数，否则退回内置先验。
export function learnedFor(step: any) {
  try {
    const s = Math.max(1, Math.floor(Number(step) || 1))
    const bucket = ETA_PRIOR.find((r) => s >= r[0] && s < r[1])
    if (!bucket) return null
    const arr = loadStats()
      .filter((x: any) => x.s >= bucket[0] && x.s < bucket[1])
      .map((x: any) => x.r)
      .sort((a: any, b: any) => a - b)
    if (arr.length < 20) return null
    return { p50: arr[Math.floor(arr.length * 0.5)], p75: arr[Math.floor(arr.length * 0.75)], n: arr.length }
  } catch (_err) {
    return null
  }
}

export function recordSamples(rows: any) {
  if (!Array.isArray(rows) || !rows.length) return
  const all = loadStats()
  for (const r of rows) all.push(r)
  while (all.length > STATS_MAX) all.shift()
  statsCache = all
  statsDirty = true
}

export function flushStats() {
  if (!statsDirty) return
  const now = Date.now()
  if (now - statsLastWrite < 15000) return
  statsLastWrite = now
  statsDirty = false
  try {
    fs.mkdirSync(PROGRESS_DATA_DIR, { recursive: true })
    const tmp = STATS_FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: now, samples: statsCache }))
    fs.renameSync(tmp, STATS_FILE)
  } catch (_err) {}
}
