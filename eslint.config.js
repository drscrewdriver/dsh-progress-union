// @ts-check
import js from '@eslint/js'
import tseslint from 'typescript-eslint'

/**
 * flat config：宿主半 TS（src/host、src/*.ts）与浏览器半 TS（src/client）同仓，
 * 测试是 node --test 的 .mjs。rule 集与兄弟仓（brief-sidebar / session-guard）一致，
 * 只在本仓既有约定上放行三处（见下）。
 *
 * 解析器要 TS 的 JS API，而本仓 typescript 是 7.0.2（native，JS API 已删）：
 * 按官方「与 TypeScript 6.0 共存」的方式，lint 进程里由 scripts/lint.mjs 的 resolve
 * 钩子把 'typescript' 解析到 devDependency 别名 typescript-6；tsc/构建仍用 TS 7。
 *
 * 只扫 src/ 与 test/ —— 仓根的 index.js / client.js / host/*.js 是 tsc 与 esbuild 的
 * 生成物（AGENTS.md：不得手改生成物），lint 它们等于锁死构建输出格式。
 */
export default tseslint.config(
  {
    ignores: ['node_modules/', 'lib/', 'dist/', 'coverage/', 'bdd/', '**/*.d.ts', 'dsh-*.tgz'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: {
        console: 'readonly',
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        globalThis: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        Buffer: 'readonly',
        queueMicrotask: 'readonly',
        setImmediate: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        HTMLElement: 'readonly',
        CustomEvent: 'readonly',
        Event: 'readonly',
        KeyboardEvent: 'readonly',
        MouseEvent: 'readonly',
        requestAnimationFrame: 'readonly',
        localStorage: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
      },
    },
    rules: {
      // 只用 TS 版：核心 no-unused-vars 不识别类型签名里的参数，会误报。
      'no-unused-vars': 'off',
      // 本仓既有习惯：catch 变量统一写 _err，显式表示「读了但故意不看」。
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // catch (_err) {} 是读侧「尽力而为、失败静默降级」的既有写法（host 半边大量存在）。
      'no-empty': ['error', { allowEmptyCatch: true }],
      // 类型迁移期：host 半边的 Loose = any 是 tsconfig.json 注释里写明的过渡类型，
      // 450+ 处显式 any 属于独立的一次类型收口，不在本次 lint 补齐里做。降为 warning，
      // 保持可见但不挡住门禁；真正收口时逐文件清掉。
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    // src/client/star.ts 的 __STAR_INLINE_* 区块是逐代「原样搬入」的手写 ES5 实现
    // （由 star-row ladder 按 var/字面量形态生成与比对，var 是形态契约的一部分），
    // 行为由 test/star-panel.test.mjs 抽出该区块直接执行来锁定；转 const 会让
    // STAR_GEN 收窄成字面类型、与 v1/v2/v3 的比较变成 TS2367。只对这一个文件放行。
    files: ['src/client/star.ts'],
    rules: { 'no-var': 'off' },
  },
)
