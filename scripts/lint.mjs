#!/usr/bin/env node
/**
 * lint.mjs —— eslint 的进程内入口（flat config 由 eslint.config.js 提供）。
 *
 * 为什么不是直接跑 eslint CLI：本仓 typescript 是 7.0.2（native 版，JS API 已删），
 * 而 typescript-eslint 8.x 的解析器要调用 TypeScript 的 JS API（TS 7 里
 * ts.Extension.Cjs 之类已不存在 → 直接 TypeError）。官方给出的共存方式就是
 * side-by-side with TypeScript 6.0：编译用 TS 7，lint 的解析器用 TS 6 API。
 *
 * 这里用 Node 的 module.registerHooks 把 lint 进程里的裸 specifier 'typescript'
 * 解析到 devDependency 别名 typescript-6（同一条 resolve 钩子对 import 与 require
 * 都生效），只在 parent 落在 node_modules 下时改写 —— 不影响 tsc / 构建。
 */
import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const ts6 = pathToFileURL(require.resolve('typescript-6')).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'typescript' && context.parentURL && context.parentURL.includes('node_modules')) {
      return { url: ts6, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { ESLint } = await import('eslint')

const args = process.argv.slice(2)
const fix = args.includes('--fix')
const eslint = new ESLint({ fix })
const patterns = args.filter((arg) => !arg.startsWith('--'))
const targets = patterns.length > 0 ? patterns : ['src', 'test']
const results = await eslint.lintFiles(targets)
if (fix) await ESLint.outputFixes(results)
const formatter = await eslint.loadFormatter('stylish')
const output = formatter.format(results)
if (output) process.stdout.write(output + String.fromCharCode(10))
const errors = results.reduce((sum, result) => sum + result.errorCount, 0)
const warnings = results.reduce((sum, result) => sum + result.warningCount, 0)
console.log('lint: ' + results.length + ' files, ' + errors + ' error(s), ' + warnings + ' warning(s)')
process.exitCode = errors > 0 ? 1 : 0
