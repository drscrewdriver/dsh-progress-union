/**
 * 下载语义 / 进度真值 / 工序人话（0.23.0 从 src/index.ts 抽出）。
 *
 * 这批函数原本是宿主入口里的模块级纯函数：只认词表与数字，不做语义推断——
 * 「认出这是下载」和「说出这步在干什么」共用同一批词表，避免两边各说各话。
 * 抽模块时**唯一的闭包依赖是 isObject**，改为从 ./util.js 导入；其余全部自带。
 * 真类型：host/ 下不允许整文件跳过类型检查，落型见各函数签名与下面三个结果接口。
 */

import { isObject } from './util.js'

/** 下载/安装动作的四种归类（与快照里的 sub.kind 同字面量）。 */
export type DownloadKind = 'install' | 'clone' | 'pull' | 'download'

/** classifyDownload 的命中结果：kind + 目标 + 是否后台 + 原命令。 */
export interface DownloadAction {
  kind: DownloadKind
  target: string
  background: boolean
  command: string
}

/** parseProgress 的回执：三者都可为 null（没抽到就不臆造）。 */
export interface ProgressReading {
  percent: number | null
  bytesDone: number | null
  bytesTotal: number | null
}

// 跑命令的工具名（跨宿主常见命名，大小写不敏感）。
export const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'terminal', 'terminal_send', 'terminal_exec', 'exec', 'execute', 'run', 'run_command', 'command', 'cmd', 'shell_exec', 'shell_run', 'run_shell', 'terminal_run'])
// 本身就是「把东西拉到本地」语义的工具名（非 shell 通道）。
export const FETCH_TOOL_NAMES = new Set(['download', 'download_file', 'fetch_file', 'git_clone'])
// 明确的后台执行器：走 shell 词表，但默认记为 background。
export const BACKGROUND_TOOL_NAMES = new Set(['background_exec', 'exec_background', 'shell_background', 'run_in_background', 'terminal_spawn'])
// 0.7.4 真机回灌：宿主会把「跑命令」的工具名直接报成解释器本身——Windows 上实测是
// `pwsh`（不是 `Bash`）。只列 bash/shell/terminal 家族的话 isShell=false，下载识别
// 与工序人话在第一道门就整体失效，UI 永远看不到子进度条。
export const SHELL_INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'ksh', 'dash', 'fish', 'nu', 'xonsh', 'busybox', 'pwsh', 'powershell', 'powershell_ise', 'cmd', 'command.com'])

/** 这个工具名是不是「跑一条命令」的通道（含后台执行器与解释器名形态）。 */
export function isShellToolName(raw: unknown): boolean {
  const key = String(raw || '').toLowerCase()
  if (!key) return false
  if (SHELL_TOOL_NAMES.has(key) || BACKGROUND_TOOL_NAMES.has(key)) return true
  const name = (key.split(/[\\/]/).pop() || '').replace(/\.(?:exe|cmd|bat|ps1)$/, '')
  return SHELL_INTERPRETERS.has(name)
}

// 包管理器 / 安装器的「动词」集合：只在这些动词后才是真正的下载/安装。
// 排除 test/list/status/run/show/freeze —— 它们不产生网络拉取（误判会把每次 npm test 当下载）。
export const INSTALLERS = new Map([
  ['npm', { verbs: new Set(['install', 'i', 'add', 'ci', 'isntall', 'link']), exclude: new Set(['test', 'run', 'ls', 'list', 'view', 'info', 'show', 'outdated', 'audit', 'doctor', 'prune', 'cache', 'exec', 'shell', 'start', 'stop', 'version', 'help']) }],
  ['pnpm', { verbs: new Set(['add', 'install', 'i', 'fetch', 'get']), exclude: new Set(['test', 'run', 'list', 'ls', 'why', 'store', 'server', 'deploy', 'exec', 'patch', 'remove', 'rm', 'uninstall']) }],
  ['yarn', { verbs: new Set(['add', 'install']), exclude: new Set(['test', 'run', 'remove', 'upgrade-interactive', 'info', 'why']) }],
  ['bun', { verbs: new Set(['add', 'install', 'i']), exclude: new Set(['test', 'run', 'x', 'remove']) }],
  ['pip', { verbs: new Set(['install', 'download', 'wheel']), exclude: new Set(['list', 'show', 'freeze', 'check', 'cache', 'index', 'search', 'uninstall']) }],
  ['pip3', { verbs: new Set(['install', 'download']), exclude: new Set(['list', 'show', 'freeze', 'cache', 'uninstall']) }],
  ['uv', { verbs: new Set(['pip', 'add', 'install', 'sync', 'tool']), exclude: new Set(['venv', 'run', 'clean', 'tree', 'cache']) }],
  ['poetry', { verbs: new Set(['add', 'install', 'update', 'lock']), exclude: new Set(['show', 'list', 'info', 'search', 'remove', 'env', 'run', 'build']) }],
  ['conda', { verbs: new Set(['install', 'create', 'update']), exclude: new Set(['list', 'info', 'search', 'env', 'remove', 'uninstall', 'run']) }],
  ['brew', { verbs: new Set(['install', 'upgrade', 'fetch']), exclude: new Set(['list', 'info', 'search', 'uninstall', 'update', 'services', 'tap']) }],
  ['cargo', { verbs: new Set(['install', 'add', 'fetch', 'update']), exclude: new Set(['build', 'run', 'test', 'check', 'tree', 'locate-project', 'metadata']) }],
  ['go', { verbs: new Set(['install', 'get', 'mod']), exclude: new Set(['run', 'build', 'test', 'vet', 'env', 'list', 'version']) }],
  ['dotnet', { verbs: new Set(['restore', 'tool']), exclude: new Set(['build', 'run', 'test', 'clean', 'list']) }],
  ['mix', { verbs: new Set(['deps']), exclude: new Set(['compile', 'test', 'run']) }],
  ['composer', { verbs: new Set(['install', 'require', 'update']), exclude: new Set(['dump-autoload', 'show', 'check']) }],
])

// 单一下载器：命令首词即意图，无需第二个动词。
// 后五个是 Windows 宿主实测形状：Bash 工具落 pwsh 时，模型常写
// `curl.exe -L -o …` 或 `Invoke-WebRequest -Uri …`，只认 POSIX 名的话整条漏识别。
export const DOWNLOADERS = new Set(['curl', 'wget', 'aria2c', 'axel', 'rsync', 'scp', 'aws', 'gcs', 'rclone',
  'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'start-bitstransfer'])

// 把 `act` 包装透传回内层工具（宿主侧 act 的入参形状就是 `{tool, input}`）。
// 只做一层，不递归展开嵌套 input：够用来避免「观察者把动作误记成 act」，不因此引入依赖。
export function unwrapAct(name: unknown, argsRaw: unknown): { name: string; argsRaw: any } {
  const n = String(name || '')
  if (n !== 'act' && n !== 'act-inner' && !n.startsWith('act-inner-')) return { name: n, argsRaw }
  let v: any
  try { v = JSON.parse(String(argsRaw || '{}')) } catch (_err) { return { name: n, argsRaw } }
  if (!isObject(v)) return { name: n, argsRaw }
  const inner = typeof v.tool === 'string' && v.tool ? v.tool : n
  let innerRaw: any = v.input === undefined ? (v.arguments === undefined ? '{}' : v.arguments) : v.input
  if (typeof innerRaw !== 'string') { try { innerRaw = JSON.stringify(innerRaw) } catch (_err) { innerRaw = '{}' } }
  return { name: inner, argsRaw: innerRaw }
}

// 命令切词：先按 shell 连接符断句，再取每段的「首词 + 词表」。
export function commandSegments(command: unknown): string[][] {
  return String(command || '')
    .split(/[\n;&|]+/)
    .map((seg) => seg.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length > 0)
}

// 跳过 env/时间/权限等前缀词，拿到真正的命令名。
export const COMMAND_PREFIX_WORDS = new Set(['sudo', 'env', 'time', 'nohup', 'doas', 'command', 'nice', 'setsid', 'noglob', 'cross-env', 'xargs'])
// 真下载藏在引号体里时的外层壳：`pwsh -Command "curl.exe …"` / `sh -c 'wget …'` / `cmd /c "…"`。
export const SHELL_WRAPPERS = /(?:^|[\s;&(])(?:pwsh|powershell|sh|bash|zsh|dash|cmd|wsl)(?:\.exe)?[\s]+(?:-{0,2}(?:command|c|file|login|noexit|nologo)[\s]*|\/c[\s]+)("[^"]*"|'[^']*'|`[^`]*`)/gi
/**
 * 首词归一（Windows 实测必修）：剥引号、取 basename、去 `.exe/.cmd/.bat/.ps1` 后缀。
 * 不这么做的话 `C:\Windows\System32\curl.exe`、`/mingw64/bin/git.exe` 全都认不出。
 */
export function normalizeHead(word: unknown): string {
  let w = String(word || '').toLowerCase().replace(/^['"`]+/, '').replace(/['"`;)]+$/, '')
  if (!w) return ''
  w = w.split(/[\\/]/).pop() || ''
  return w.replace(/\.(?:exe|cmd|bat|ps1)$/, '')
}
export function headWord(words: string[]): string {
  for (const w of words) {
    const key = normalizeHead(w)
    if (!key) continue
    if (COMMAND_PREFIX_WORDS.has(key) || w.trim().startsWith('-')) continue
    return key
  }
  return ''
}

// 把 shell 包层的引号体再切成段（只拆一层，不递归解嵌套引号——够用来补 Windows 漏识别）。
export function wrapperSegments(command: unknown): string[][] {
  const out = []
  SHELL_WRAPPERS.lastIndex = 0
  let m
  while ((m = SHELL_WRAPPERS.exec(String(command || '')))) out.push(...commandSegments(m[1]))
  return out
}

// 取第一个非 flag 词作为目标（包名 / 镜像 / URL）。
export function firstOperand(words: string[], from: number): string {
  for (let i = from; i < words.length; i++) {
    const w = words[i]
    if (/^(?:-o|-O|--output|--target|-t|--?outfile|-out-file|--filepath|-file|-destination|--url)$/i.test(w)) {
      const nxt = words[i + 1]
      if (nxt && !nxt.startsWith('-')) return nxt
      continue
    }
    if (w.startsWith('-')) continue
    return w
  }
  return ''
}

export function cleanTarget(raw: unknown): string {
  let s = String(raw || '').replace(/^['"`]|['"`]$/g, '').replace(/[),;]$/, '').trim()
  if (!s) return ''
  if (/\/|:/.test(s)) s = s.split('/').filter(Boolean).pop() || s // URL/路径取末段
  return s.slice(0, 90)
}

/**
 * 识别一次工具调用是否是「下载/安装」类动作。
 * @returns null | { kind: 'install'|'clone'|'pull'|'download', target: string, background: boolean, command: string }
 */
export function classifyDownload(name: unknown, argsRaw: unknown): DownloadAction | null {
  const u = unwrapAct(name, argsRaw)
  const toolKey = String(u.name || '').toLowerCase()
  let obj: any = null
  try { const v = JSON.parse(String(u.argsRaw || '')); if (isObject(v)) obj = v } catch (_err) {}
  if (!obj && typeof u.argsRaw === 'string') obj = { command: u.argsRaw }

  const command = typeof obj?.command === 'string' ? obj.command : (typeof obj?.cmd === 'string' ? obj.cmd : '')
  let background: boolean = BACKGROUND_TOOL_NAMES.has(toolKey)
    || obj?.background === true || obj?.detached === true || obj?.run_in_background === true

  if (FETCH_TOOL_NAMES.has(toolKey) && !command) {
    const target = cleanTarget(obj?.url || obj?.path || '')
    return target ? { kind: 'download', target, background, command: '' } : null
  }
  // 后台执行器也是跑命令的通道，否则 `exec_background({command:'wget …'})` 会漏识别。
  const isShell = isShellToolName(toolKey)
  if (!isShell || !command) return null

  // 后台线索：独立的一个 &（两侧不是另一个 &，且自成一词）、nohup、--detach、> log &
  if (/(?:^|\s)&(?!&)(?:\s|$)/.test(command) || /\bnohup\b|--detach\b|\bdetached\b/i.test(command)) background = true

  for (const words of commandSegments(command).concat(wrapperSegments(command))) {
    // `--dry-run` 只试跑不拉取：逐段判，不让同一条命令里的另一段背锅。
    if (/--dry-?run\b/i.test(words.join(' '))) continue
    const head = headWord(words)
    if (!head) continue
    const headIdx = words.findIndex((w) => normalizeHead(w) === head)

    if (head === 'git') {
      const sub = String(words[headIdx + 1] || '').toLowerCase()
      if (sub === 'clone' || sub === 'fetch' || sub === 'pull' || sub === 'submodule') {
        const url = words.slice(headIdx + 2).find((w) => (w.includes(':') || w.includes('/')) && !w.startsWith('-')) || words[headIdx + 2] || ''
        return { kind: 'clone', target: cleanTarget(url) || 'git ' + sub, background, command }
      }
      continue
    }
    if (head === 'docker' || head === 'podman' || head === 'nerdctl') {
      const sub = String(words[headIdx + 1] || '').toLowerCase()
      if (sub === 'pull' || sub === 'build') return { kind: 'pull', target: cleanTarget(firstOperand(words, headIdx + 2)) || sub, background, command }
      continue
    }
    if (head === 'npx' || head === 'dlx' || head === 'uvx' || head === 'pnpx') {
      return { kind: 'install', target: cleanTarget(firstOperand(words, headIdx + 1)) || head, background, command }
    }
    if (DOWNLOADERS.has(head)) {
      const out = cleanTarget(obj?.output || '') || cleanTarget(firstOperand(words, headIdx + 1))
      return { kind: 'download', target: out || head, background, command }
    }
    const inst = INSTALLERS.get(head)
    if (inst) {
      const sub = String(words[headIdx + 1] || '').toLowerCase()
      // uv/pipx 这类二级：`uv pip install x` 的动词在第二个位置
      const sub2 = String(words[headIdx + 2] || '').toLowerCase()
      const verb = inst.verbs.has(sub) ? sub : (inst.verbs.has(sub2) ? sub2 : '')
      if (!verb) continue
      if (inst.exclude.has(sub) || inst.exclude.has(sub2)) continue
      const verbIdx = words.findIndex((w, i) => i > headIdx && w.toLowerCase() === verb)
      const target = cleanTarget(firstOperand(words, verbIdx + 1)) || head
      return { kind: 'install', target, background, command }
    }
  }
  return null
}

// 体积单位 → 字节（SI 与二进制都收，按工具实际打印习惯）。
export const BYTE_UNITS = new Map([
  ['b', 1], ['kb', 1e3], ['mb', 1e6], ['gb', 1e9], ['tb', 1e12],
  ['ki', 1024], ['kib', 1024], ['mi', 1048576], ['mib', 1048576], ['gi', 1073741824], ['gib', 1073741824],
  // curl/wget/pip 习惯把单位写成一个字母（`12.3M`、`45.2k`），不补上就抽不到字节对。
  ['k', 1e3], ['m', 1e6], ['g', 1e9], ['t', 1e12],
])
export function bytesOf(numText: unknown, unitText: unknown): number | null {
  const n = Number(numText)
  if (!Number.isFinite(n) || n < 0) return null
  const unit = String(unitText || '').toLowerCase()
  const mult = unit ? BYTE_UNITS.get(unit.replace(/[^a-z]/g, '')) : 1
  if (!mult) return null
  return Math.round(n * mult)
}

// 字节 → 人读串（只用于快照的 bytes 字段；拿不到数字就给空串，不写「未知」占位）。
export function formatBytes(n: unknown): string {
  if (n === null || n === undefined) return ''
  const v = Number(n)
  if (!Number.isFinite(v) || v < 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let x = v
  while (x >= 1000 && i < units.length - 1) { x /= 1000; i += 1 }
  return (i === 0 ? String(Math.round(x)) : String(Math.round(x * 10) / 10)) + units[i]
}

/**
 * 从工具输出文本里抽真实进度（curl/wget/pip/uv/git clone/npm pnpm 进度行）。
 * 只取**末次**命中（进度是递增打印的），无任何命中返回 null。
 * @returns null | { percent: number|null, bytesDone: number|null, bytesTotal: number|null }
 */
export function parseProgress(_name: unknown, resultText: unknown): ProgressReading | null {
  const text = String(resultText || '')
  if (!text) return null
  let percent: number | null = null
  let bytesDone: number | null = null
  let bytesTotal: number | null = null

  // 1) 显式百分比（curl/wget/pip 的 ` 45.2%`、git 的 `Receiving objects: 62%`）；取末次命中。
  //    前置逆序断言：不把 `zip45%`、`-12%`、`1145%` 这类粘连/负值/越界当成进度。
  const perRe = /(?<![-\d.\w])(\d{1,3}(?:\.\d{1,2})?)\s*%/g
  let pm: RegExpExecArray | null = null
  let pk: RegExpExecArray | null
  while ((pk = perRe.exec(text))) pm = pk
  if (pm) {
    const v = Number(pm[1])
    if (Number.isFinite(v) && v >= 0 && v <= 100) percent = Math.round(v * 10) / 10
  }

  // 2a) 双单字节对（`12.3MB/27.8MB`、`45.2 kB of 1.2 MB`）——必须带单位，避免把
  //     `165/165` 这种计数当成字节。
  const pairRe = /(\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])\s*(?:\/|\bof\b)\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])/gi
  let bm: RegExpExecArray | null
  while ((bm = pairRe.exec(text))) {
    const done = bytesOf(bm[1], bm[2])
    const total = bytesOf(bm[3], bm[4])
    if (done !== null && total !== null && total > 0) { bytesDone = done; bytesTotal = total }
  }

  // 2b) 单尾单位（pip/uv 的 `75.2/75.2 MB`、`1.2/5.6 GB`）：两侧共用末尾那个单位。
  if (bytesTotal === null) {
    const oneRe = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])\b/gi
    let om: RegExpExecArray | null
    while ((om = oneRe.exec(text))) {
      const done = bytesOf(om[1], om[3])
      const total = bytesOf(om[2], om[3])
      if (done !== null && total !== null && total > 0) { bytesDone = done; bytesTotal = total }
    }
  }

  // 2c) 括号里的单个体积：pip 的 `Downloading numpy (12.6 MB)`、wget 的
  //     `Length: 29150432 (27.8M)` —— 只当总量（不猜已下多少），且必须有下载语境。
  if (bytesTotal === null && /\b(?:downloading|installing|fetching|collecting|receiving)\b|^\s*Length:/i.test(text)) {
    const sizeRe = /\((\d+(?:\.\d+)?)\s*([KMGT]?i?B|[KMGT])\)/gi
    let gm: RegExpExecArray | null
    while ((gm = sizeRe.exec(text))) {
      const total = bytesOf(gm[1], gm[2])
      if (total !== null && total > 0) bytesTotal = total
    }
  }

  // 3) 步数比（pnpm/npm 的 `[3/12] Installing …`）——仅在文案含下载/安装词时采信。
  if (percent === null && bytesTotal === null && /\b(?:installing|downloading|fetching|resolving|receiving)\b/i.test(text)) {
    const stepRe = /\[(\d{1,4})\/(\d{1,5})\]/g
    let sm: RegExpExecArray | null
    while ((sm = stepRe.exec(text))) {
      const a = Number(sm[1]); const b = Number(sm[2])
      if (b > 0 && a <= b) percent = Math.round((a / b) * 1000) / 10
    }
  }

  // 字节对能推出百分比时补上（curl 的 `--:--:--` 行常无百分比）
  if (percent === null && bytesDone !== null && bytesTotal) {
    percent = Math.round((bytesDone / bytesTotal) * 1000) / 10
  }
  if (percent === null && bytesDone === null && bytesTotal === null) return null
  return { percent, bytesDone, bytesTotal }
}

// 板项是否带「下载/安装」语义：只认分组词与标题里的动词，不做语义推断。
// 用途是给子进度条找板项、给观察块判断「这条下载板上有没有挂」。
export const DOWNLOAD_GROUP_WORDS = ['download', 'install', 'fetch', 'clone', 'pull']
export const DOWNLOAD_TITLE_RE = /(?:^|[\s:：/|,(（【[])(download|install|clone|fetch|pull|wget|curl)(?:s|ing|ed)?\b/i
export function isDownloadItem(item: unknown): boolean {
  if (!isObject(item)) return false
  const group = String(item.group || '').trim().toLowerCase()
  if (group && DOWNLOAD_GROUP_WORDS.some((w) => group === w || group.includes(w))) return true
  return DOWNLOAD_TITLE_RE.test(String(item.title || ''))
}

// ── R5 工序可解释（层 1）：把一次工具调用翻成一句人话。纯规则表，不做语义推断。
// 与 classifyDownload 共用同一批词表（SHELL_TOOL_NAMES / INSTALLERS / DOWNLOADERS / git 子动词），
// 保证「认出这是下载」和「说出这步在干什么」不会各说各话。
// 纪律同 filePathOf：猜不出返回 ''，调用方逐字退回旧的 name×count——宁可不说，
// 也不写「处理中 / 执行命令」这种没有信息量的空话。
export const GIT_SUB_GLOSS = new Map([
  ['clone', '克隆仓库'], ['fetch', '拉取远端'], ['pull', '拉取更新'], ['push', '推送远端'],
  ['commit', '提交改动'], ['add', '暂存改动'], ['restore', '撤销改动'], ['checkout', '切换分支'],
  ['switch', '切换分支'], ['branch', '看分支'], ['status', '看仓库状态'], ['diff', '看差异'],
  ['log', '看提交记录'], ['show', '看提交'], ['init', '初始化仓库'], ['rebase', '变基'],
  ['merge', '合并分支'], ['stash', '暂存工作区'], ['tag', '打标签'], ['submodule', '拉子模块'],
  ['worktree', '开工作树'], ['blame', '追改动来源'],
])
// 包管理器二级动词（head 命中 INSTALLERS 时二跳取它）。
export const PKG_SUB_GLOSS = new Map([
  ['install', '装依赖'], ['i', '装依赖'], ['isntall', '装依赖'], ['add', '加依赖'], ['ci', '按锁文件装依赖'],
  ['update', '更新依赖'], ['upgrade', '更新依赖'], ['remove', '移除依赖'], ['rm', '移除依赖'],
  ['uninstall', '移除依赖'], ['run', '跑脚本'], ['test', '跑测试'], ['build', '构建'],
  ['start', '起服务'], ['dev', '起开发服务'], ['exec', '跑子命令'], ['pip', '装 Python 包'],
  ['sync', '同步锁文件'], ['lock', '生成锁文件'], ['deps', '拉项目依赖'], ['restore', '还原依赖'],
  ['tool', '装工具链'], ['fetch', '拉包缓存'], ['download', '下载包'], ['wheel', '构建 wheel'],
  ['require', '加依赖'], ['publish', '发包'], ['pack', '打包'], ['link', '软链包'], ['global', '全局装'],
])
export const CONTAINER_SUB_GLOSS = new Map([
  ['pull', '拉镜像'], ['build', '构建镜像'], ['run', '起容器'], ['exec', '进容器执行'],
  ['compose', '编排容器'], ['logs', '看容器日志'], ['ps', '看容器列表'], ['push', '推镜像'],
])
// 命令首词 → 人话动词。表外的一律返回 ''（不编「执行 X」）。
export const HEAD_GLOSS = new Map([
  ['ls', '列目录'], ['dir', '列目录'], ['cd', '切目录'], ['cat', '看文件'], ['head', '看文件头'],
  ['tail', '看文件尾'], ['less', '看文件'], ['more', '看文件'], ['sed', '按行改文本'],
  ['awk', '按列算文本'], ['sort', '排序输出'], ['uniq', '去重'], ['wc', '数行列'], ['cut', '切字段'],
  ['jq', '处理 JSON'], ['mkdir', '建目录'], ['rmdir', '删目录'], ['touch', '新建文件'],
  ['rm', '删文件'], ['del', '删文件'], ['mv', '移动文件'], ['cp', '复制文件'], ['ln', '建链接'],
  ['chmod', '改权限'], ['chown', '改归属'], ['find', '找文件'], ['fd', '找文件'], ['grep', '搜文本'],
  ['rg', '搜文本'], ['tar', '解打包'], ['zip', '打包'], ['unzip', '解压'], ['gzip', '压缩'],
  ['ps', '看进程'], ['kill', '杀进程'], ['pkill', '杀进程'], ['killall', '杀进程'], ['df', '看磁盘'],
  ['du', '算目录体积'], ['free', '看内存'], ['top', '看负载'], ['env', '看环境变量'],
  ['which', '找可执行文件'], ['whereis', '找可执行文件'], ['node', '跑 Node'], ['python', '跑 Python'],
  ['python3', '跑 Python'], ['pytest', '跑测试'], ['vitest', '跑测试'], ['jest', '跑测试'],
  ['make', '构建'], ['cmake', '构建'], ['docker', '操作容器'], ['podman', '操作容器'],
  ['kubectl', '操作集群'], ['curl', '发 HTTP 请求'], ['wget', '下载文件'], ['ssh', '连远端'],
  ['scp', '传文件'], ['rsync', '同步文件'], ['echo', '打印'], ['printf', '打印'],
  ['export', '设环境变量'], ['source', '载入脚本'], ['git', '跑 git'], ['gh', '操作 GitHub'],
  ['aws', '调 AWS'], ['brew', '装软件'], ['cargo', '跑 Rust 工程'], ['go', '跑 Go 工程'],
  ['dotnet', '跑 .NET'], ['mix', '跑 Elixir'], ['composer', '跑 PHP 依赖'],
  // Windows 宿主的 Bash 实落 pwsh，不补这几条就只能退回 `Bash×n`。
  ['invoke-webrequest', '下载文件'], ['iwr', '下载文件'], ['invoke-restmethod', '发 HTTP 请求'],
  ['irm', '发 HTTP 请求'], ['start-bitstransfer', '传输文件'], ['new-item', '建目录或文件'],
  ['set-variable', '设环境变量'], ['test-path', '查路径'],
])

export function argText(o: any, keys: string[]): string {
  for (const key of keys) {
    const v = o && o[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

// 路径只留末段：模型对 `src/a/b.ts` 与 `b.ts` 的判断力差别不大，token 省一半。
export function baseName(raw: unknown): string {
  const s = String(raw || '').replace(/[\\/]+$/, '')
  const seg = s.split(/[\\/]/).filter(Boolean)
  return seg.length ? seg[seg.length - 1] : s.slice(0, 40)
}

export function hostOf(url: unknown): string {
  const m = /^[a-z][\w+.:-]*:\/\/([^/?#]+)/i.exec(String(url || ''))
  return m ? m[1] : ''
}

// apply_patch / unified diff 没有 path 参数，目标文件名只能从补丁头反推。
export function patchFilesOf(text: unknown): string[] {
  const out: string[] = []
  const re = /\*\*\*\s*(?:Update|Add|Delete)\s+File:\s*(\S+)|^\+\+\+\s+b\/(\S+)|^---\s+a\/(\S+)/gmi
  let m
  while ((m = re.exec(String(text || '')))) {
    const f = baseName(m[1] || m[2] || m[3])
    if (f && !out.includes(f)) out.push(f)
    if (out.length >= 3) break
  }
  return out
}

// 一条 shell 命令的人话：只看第一段（复合命令里首段才是本轮意图）。
export function glossCommand(command: unknown): string {
  const segs = commandSegments(command)
  if (!segs.length) return ''
  const words = segs[0]
  const head = headWord(words)
  if (!head) return ''
  const at = words.findIndex((w) => normalizeHead(w) === head)
  const sub = String(words[at + 1] || '').toLowerCase().replace(/^-+/, '')
  if (head === 'git') return GIT_SUB_GLOSS.get(sub) || ''
  if (head === 'docker' || head === 'podman' || head === 'nerdctl') return CONTAINER_SUB_GLOSS.get(sub) || ''
  if (head === 'npx' || head === 'pnpx' || head === 'dlx' || head === 'uvx') {
    const pkg = cleanTarget(firstOperand(words, at + 1)).replace(/@[^@]+$/, '')
    return pkg ? '临时跑 ' + pkg : ''
  }
  const inst = INSTALLERS.get(head)
  if (inst) {
    const sub2 = String(words[at + 2] || '').toLowerCase()
    const verb = inst.verbs.has(sub) ? sub : (inst.verbs.has(sub2) ? sub2 : sub)
    return PKG_SUB_GLOSS.get(verb) || ''
  }
  return HEAD_GLOSS.get(head) || ''
}

/**
 * v0.7.0 R5 层 1：一次工具调用 → 一句人话（≤maxLen 字）。猜不出返回 ''。
 * 只做名字/参数映射，不调 LLM、不拦截；与 tools.guard 无关。
 */
export function describeToolStep(name: unknown, argsRaw: unknown, maxLen?: number): string {
  const u = unwrapAct(name, argsRaw)
  const key = String(u.name || '').toLowerCase()
  if (!key) return ''
  let o: any = null
  try { const v = JSON.parse(String(u.argsRaw || '')); if (isObject(v)) o = v } catch (_err) {}
  const cap = Math.max(8, Number(maxLen) || 46)
  let out = ''
  if (isShellToolName(key)) {
    const cmd = argText(o, ['command', 'cmd', 'input', 'text']) || (typeof u.argsRaw === 'string' ? u.argsRaw : '')
    out = glossCommand(cmd)
  } else if (FETCH_TOOL_NAMES.has(key)) {
    const tgt = baseName(argText(o, ['url', 'path', 'output', 'dest']))
    out = tgt ? '下载 ' + tgt : ''
  } else if (/^(?:read|read_file|open_file|view_file|list_dir)$/.test(key)) {
    const f = baseName(argText(o, ['path', 'file_path', 'filePath', 'filename', 'file', 'dir_path']))
    out = f ? (key === 'list_dir' ? '列目录 ' + f : '读文件 ' + f) : ''
  } else if (/^(?:write|write_file|create_file|new_file|save_file)$/.test(key)) {
    const f = baseName(argText(o, ['path', 'file_path', 'filePath', 'filename', 'file']))
    out = f ? '写文件 ' + f : ''
  } else if (/^(?:edit|edit_file|str_replace_editor|str_replace|multi_edit|multiline_edit|apply_patch|patch)$/i.test(key)) {
    const verb = String(o?.command || '').toLowerCase()
    const f = baseName(argText(o, ['path', 'file_path', 'filePath', 'filename']))
      || patchFilesOf(argText(o, ['input', 'patch', 'content', 'new_text', 'text']))[0] || ''
    if (f) out = (verb === 'view' || verb === 'read') ? '读文件 ' + f : (verb === 'create' ? '写文件 ' + f : '改文件 ' + f)
  } else if (/^(?:grep|search|glob|find_files|code_search|ripgrep|list_files|files_search)$/i.test(key)) {
    const pat = argText(o, ['pattern', 'query', 'glob_pattern', 'glob', 'regex'])
    out = pat ? '搜 ' + pat.slice(0, 24) : ''
  } else if (/^(?:webfetch|web_fetch|fetch_url|browse|open_url|read_url)$/i.test(key)) {
    const host = hostOf(argText(o, ['url', 'href', 'link']))
    out = host ? '抓网页 ' + host : ''
  } else if (/^(?:websearch|web_search|search_web|tavily_search|exa_search)$/i.test(key)) {
    const q = argText(o, ['query', 'q', 'search_query'])
    out = q ? '搜网页 ' + q.slice(0, 24) : ''
  } else if (/^(?:subagent|spawn_teammate|task|delegate|agents)$/i.test(key)) {
    const role = baseName(argText(o, ['agent', 'agent_type', 'subagent_type', 'role', 'name']))
    out = role ? '派子代理 ' + role : '派子代理'
  } else if (/^(?:todo_write|todo|todos|write_todos|task_create)$/i.test(key)) {
    const list = o && (Array.isArray(o.todos) ? o.todos : (Array.isArray(o.items) ? o.items : null))
    out = list && list.length ? `更新官方清单 ×${list.length}` : '更新官方清单'
  } else if (/^(?:run_code|code_exec|python_exec|repl|script)$/i.test(key)) {
    // PTC 会话外层只有 run_code，内层真身在 `tools.xxx(` 里——能解出来就说内层。
    const code = argText(o, ['code', 'script', 'source'])
    const inner = [...String(code).matchAll(/tools\.([a-z_][\w]*)\s*\(/gi)].map((mm) => mm[1])
    out = inner.length ? 'PTC 内层 ' + inner.slice(0, 3).join('+') : (code ? '跑代码' : '')
  }
  if (!out && o) {
    // 猜不出时退回「第一个非空标量参数」：这是事实而非空话（plan：key=value 兜底）。
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' && v.trim()) { out = `${k}=${v.trim().slice(0, 24)}`; break }
      if (typeof v === 'number' || typeof v === 'boolean') { out = `${k}=${v}`; break }
    }
  }
  return out.length > cap ? out.slice(0, cap - 1) + '…' : out
}

// 结果回显（层 2 的后半）：工具完成后把动作升级成「动作 → 结果：<摘要 ≤60 字>」。
export function resultDigest(text: unknown, failed?: boolean): string {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  if (!s) return failed ? '失败（无输出）' : ''
  return ((failed ? '失败：' : '结果：') + (s.length > 54 ? s.slice(0, 54) + '…' : s)).slice(0, 60)
}
