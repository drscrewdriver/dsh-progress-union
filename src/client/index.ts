import React from 'react'
const h = React.createElement
import './star.js'
import { BS_TAB_ID, NS, RIGHT_TAB_ID, RIGHT_TAB_KIND } from './core.js'
import { ProgressDock } from './dock.js'
import { ProgressHeaderButton, ProgressNavIcon } from './items.js'
import { en, zh } from './locales.js'
import { ProgressSidePanel } from './panel.js'
import { ProgressUnionSettings } from './settings-panel.js'
import { bindUnionConfigForms, ensureUnionBoardStyle, ensureUnionSettingsStyle } from './settings.js'

/* 宿主注册入口：inject 面 + apply 装配。 */
const registration = {
  inject: ['slots', 'locale', 'layout', 'sidebarRight', 'sidebarRightTabs', 'sessions'],
  apply(ctx) {
    ctx.effect(
      () =>
        ctx.locale.register(NS, {
          zh,
          en,
        }),
      'progress-union: locale',
    )

    const t = ctx.locale.bind(NS)

    /*
     * 分面隔离：一个入口注册失败不得拖垮其余面。
     * 之前各面直接串在 apply 里，任何一处同步抛错都会中止 apply ——
     * 用户看到的是「头部图标、迷你条、右栏页签一起没了」，现场只剩一条报错。
     * 现在每面各自 try/catch 并留一行 console.warn，能直接看出坏的是哪一面。
     */
    const safeEffect = (label, register) =>
      ctx.effect(() => {
        try {
          return register()
        } catch (error) {
          console.warn('[progress-union] ' + label + ' 注册失败', error)
          return () => {}
        }
      }, 'progress-union: ' + label)

    /*
     * 本板住在哪个面：宿主原生右栏（native）还是 better-sidebar（bar）。
     * better-sidebar 会把每个未标 hidden/bottomOnly 的 descriptor 再镜像注册成
     * 一条宿主原生类型 + 一张引导页卡，所以两条路同时走 = 引导页出现两张同名卡
     * （0.9.2 现场：「进度板」双份，一张有图标一张没有）。互斥 + 交接照
     * dsh-brief-sidebar / dsh-canvas-tsx-sidebar 的既有写法，不新造机制。
     */
    let surface = 'none'
    let nativeDisposer = null
    // better-sidebar 当前绑定的 service 及其 tab 注册 disposer。
    // 服务按生命周期重建（HMR / 插件更新）时，绑定随 inject scope 清理并重绑。
    let boundBar = null
    let boundBarDispose = null
    let disposed = false

    // 双座位注册：顶层设置分节（settings.section）+ 插件详情页配置卡
    // （plugins.bundle.config，keyed by **包名**）。
    // configForms 可能在 apply 之后才就绪 → 走 deferred inject 捕获句柄，
    // 卡内自己订阅句柄并重取 scope，所以两个座位都可以先注空 prop。
    bindUnionConfigForms(ctx)
    ensureUnionSettingsStyle()
    // 板样式（含头部按钮 .pb-header-btn）同样要在 apply 阶段就进 head：
    // 头部图标比侧栏面板 / dock 都早挂载，晚一步就是反色默认按钮。
    ensureUnionBoardStyle()
    const registerSettingsSeat = (seat, options) =>
      ctx.slots.inject(seat, () =>
        ctx.slots.register(
          {
            name: seat,
            ...options,
            locale: NS,
            inject: () => ({}),
          },
          ProgressUnionSettings,
        ),
      )
    safeEffect(
      'settings section',
      () => registerSettingsSeat('settings.section', { id: 'dsh-progress-union', order: 215, label: () => t('setTitle') }),
    )
    safeEffect(
      'bundle config card',
      () => registerSettingsSeat('plugins.bundle.config', { key: 'dsh-progress-union', order: 15 }),
    )

    const wakeAgent = (sessionId, text) => {
      try {
        const binding = ctx.sessions.binding(sessionId)
        if (!binding) return
        binding.session.prompt([{ type: 'text', text }], 'queue').catch(() => {})
      } catch (_error) {
        // The task is saved; waking is best-effort.
      }
    }
    /*
     * 打开动作跟着面走：bar 面上宿主那个 kind 根本没注册（原生面已让位），
     * 只能让 service 自己开；native 面维持原路。BS 半面抛错不炸进 React 事件，
     * 落回宿主那一路兜底（顶多是没开成，不能把整排 utilities 带崩）。
     */
    const openPanel = () => {
      const service = surface === 'bar' && boundBar ? boundBar : null
      if (service && typeof service.openTab === 'function') {
        try {
          service.openTab({ type: BS_TAB_ID })
          return
        } catch (error) {
          console.warn('[progress-union] better-sidebar openTab 失败', error)
        }
      }
      ctx.sidebarRight.openTab(RIGHT_TAB_KIND)
    }

    /*
     * Live token accounting for one Session. The token-meter unit publishes
     * `tokenUsage` as a host-computed Session projection, and model
     * selection is a second projection; reading both faces keeps the
     * figure current without adding it to the board's 3s HTTP poll.
     */
    const usageApi = {
      read(sessionId) {
        try {
          const projectionStore = ctx.sessions.binding(sessionId)?.session?.projections
          if (!projectionStore?.faceOf) return null
          const usage = projectionStore.faceOf('tokenUsage')?.getSnapshot?.() ?? null
          const selection = projectionStore.faceOf('modelSelection')?.getSnapshot?.() ?? null
          return {
            usage,
            model: selection?.lastUsed?.model || selection?.next?.model || null,
            provider: selection?.lastUsed?.provider || selection?.next?.provider || null,
          }
        } catch (_error) {
          return null
        }
      },
      subscribe(sessionId, listener) {
        try {
          const projectionStore = ctx.sessions.binding(sessionId)?.session?.projections
          if (!projectionStore?.faceOf) return () => {}
          const offs = []
          for (const key of ['tokenUsage', 'modelSelection']) {
            const face = projectionStore.faceOf(key)
            if (face?.subscribe) offs.push(face.subscribe(listener))
          }
          return () => {
            for (const off of offs) {
              try {
                off?.()
              } catch (_error) {
                // Projection faces are torn down with the Session.
              }
            }
          }
        } catch (_error) {
          return () => {}
        }
      },
    }

    /*
     * 板可能住在两个面：宿主右侧边栏（sidebar.right.pane.tab）和
     * better-sidebar 的底部工作台（W2 页签）。右栏被接管后两边状态互不可见，
     * 所以判可见性时两处都问一遍；问不出来就当作「没展开」，入口只会打开。
     */
    const activeBetterSidebarTabId = () => {
      const service = boundBar
      if (!service || typeof service.getSnapshot !== 'function') return ''
      let state
      try {
        const snapshot = service.getSnapshot()
        state = snapshot && snapshot.state ? snapshot.state : null
      } catch (_error) {
        return ''
      }
      if (!state || state.bottomOpen !== true) return ''
      const walk = (node) => {
        if (!node || typeof node !== 'object') return ''
        if (node.kind === 'leaf') return typeof node.active === 'string' ? node.active : ''
        return walk(node.a) || walk(node.b)
      }
      return walk(state.bottomSplits)
    }

    /*
     * 快捷入口的第二问：板此刻是不是已经在眼前。命中就收起并返回 true，
     * 让入口表现得像开关，而不是「点了没反应」（0.5.10 的现场）。
     *
     * 「收起」按用户点页签上的 × 来算，而不是只把整栏折叠：只折叠会把本板
     * 留在活动页签里，下次展开右栏又看见它，等于没关（0.5.11 的现场）。
     * 所以先模拟点掉 ×（close 页签），再把整栏收起来；两步各自兜住软依赖。
     */
    const hideBoardIfShown = () => {
      const service = boundBar
      try {
        if (service && activeBetterSidebarTabId() === BS_TAB_ID && typeof service.closeTab === 'function') {
          service.closeTab(BS_TAB_ID)
          return true
        }
      } catch (_error) {
        // 软依赖：better-sidebar 的半面坏了也不该堵住宿主右栏那一路。
      }
      let active
      try {
        active = ctx.sidebarRight.active()
      } catch (_error) {
        return false
      }
      // bar 面上本板在宿主侧的 kind 是 BS 镜像用的 descriptor id（= BS_TAB_ID），
      // native 面上才是 RIGHT_TAB_KIND；两样都认，头部入口在两个面上才都是开关。
      if (active?.kind !== RIGHT_TAB_KIND && active?.kind !== BS_TAB_ID) return false
      /*
       * 1) 模拟页签上的 ×：临时关掉本板。页签类型仍注册着，再点入口就重新打开。
       *
       * `close()` 要的是宿主 mint 的**页签 id**（形如 `tab3`），不是注册时的 kind：
       * layout.tabs 按 tabId 落键，传 `progress-union` 在 0.2.x 上是静默 no-op
       * （canCloseTab 查不到 tab 直接 return）—— 0.5.11/0.5.12 的「点了没关掉」
       * 就是这一条：入口命中了、折叠也做了，唯独页签从没被关。只能用
       * `active().id` 这个真实 id；拿不到 id 时宁可不关，也不能拿 kind 顶。
       */
      const tabId = active && typeof active.id === 'string' ? active.id : ''
      try {
        if (tabId && typeof ctx.sidebarRight.close === 'function') ctx.sidebarRight.close(tabId)
      } catch (_error) {
        // 关不掉也不能挡住收起：折叠那一步照做。
      }
      // 2) 收起右侧边栏；若关页签后宿主已经自动折叠，就不再翻回展开。
      try {
        if (ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded()
      } catch (_error) {
        // 收起失败只是一次点击没达成，不把异常抛进 React 事件里。
      }
      return true
    }

    const togglePanel = () => {
      if (hideBoardIfShown()) return
      // 「看不见就打开」这一步必须走 openPanel：bar 面上本板住在 better-sidebar
      // 的页签里，宿主那个 kind 已随原生面让位，直接开它是静默 no-op。
      openPanel()
    }

    /*
     * native 面（宿主原生右栏）用显式句柄管理：交接给 better-sidebar 时整席释放，
     * bar 服务撤回时可以原样重新 seat。这里不能用根 ctx.effect —— 根 effect 只在
     * 插件卸载时释放，服务重建带不走它，释放后也无法重建。
     */
    const registerOnNative = () => {
      if (disposed || surface !== 'none' || nativeDisposer) return
      surface = 'native'
      const disposers = []
      const seat = (label, register) => {
        try {
          const dispose = register()
          if (typeof dispose === 'function') disposers.push(dispose)
        } catch (error) {
          console.warn('[progress-union] ' + label + ' 注册失败', error)
        }
      }
      seat('right sidebar type', () =>
        ctx.sidebarRightTabs.register({
          id: RIGHT_TAB_ID,
          kind: RIGHT_TAB_KIND,
          priority: 'extension',
          title: () => t('nav'),
          /*
           * 引导页条目 = 独立入口。没有它，类型虽然注册成功，却只存在于
           * 「已打开的 tab」里：侧栏被 better-sidebar 接管时（它把宿主
           * guide() 的条目搬进自己的开始页），用户没有任何地方能点开本板，
           * 只能先点头部按钮，入口不可发现。
           */
          guide: [
            {
              id: RIGHT_TAB_ID,
              order: 20,
              title: () => t('nav'),
              description: () => t('bsDesc'),
              // 宿主契约：guide[].icon 缺席时引导页画占位方块（0.9.2 现场
              // 「进度板无图标」）。ProgressNavIcon 已是 ({size}) => svg，
              // 与 ComponentType<IconProps> 兼容，直接复用 BS 面同一枚字形。
              icon: ProgressNavIcon,
            },
          ],
        }),
      )
      seat('right sidebar body', () =>
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register(
            {
              name: 'sidebar.right.pane.tab',
              key: RIGHT_TAB_ID,
              locale: NS,
              inject: () => ({
                wakeAgent,
                usage: usageApi,
              }),
            },
            ProgressSidePanel,
          ),
        ),
      )
      nativeDisposer = () => {
        for (const dispose of disposers.splice(0)) {
          try {
            if (typeof dispose === 'function') dispose()
          } catch (_error) {
            // 半拆的原生座位不能挡住交接
          }
        }
      }
    }

    const releaseNative = () => {
      const release = nativeDisposer
      nativeDisposer = null
      if (typeof release === 'function') {
        try {
          release()
        } catch (_error) {
          // 半拆的原生座位不能挡住交接
        }
      }
    }

    safeEffect(
      'header button',
      () =>
        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.header.utilities',
              id: 'progress-union-header',
              // 5：比其它插件入口靠前（宿主自带入口更小）。窄窗口压缩 utilities 行时
              // 裁切方向未实测，靠前是安全侧——最坏也只是排在别人前面，不会先被挤掉。
              order: 5,
              locale: NS,
              // 头部入口只把右栏页签切到本板：主区那个「完整面板」是全屏大页、
              // 自身没有收拢入口，全屏/收起一律交给右侧边栏自己的 chrome。
              inject: () => ({ openPanel, togglePanel }),
            },
            ProgressHeaderButton,
          ),
        ),
    )

    safeEffect(
      'composer dock',
      () =>
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.dock',
              id: 'progress-union-dock',
              order: 5,
              locale: NS,
              inject: () => ({ openPanel, togglePanel, usage: usageApi }),
            },
            ProgressDock,
          ),
        ),
    )

    /*
     * W2：better-sidebar 上的独立页签（与 W1 的原生右栏页签互不替代）。
     *
     * 内容仍是本插件自有的 ProgressSidePanel（任务串联 + 进度条），不复用
     * better-sidebar 的「任务管理」—— 那是子代理/后台命令的编排视图，与本板的
     * 任务串联设计不是一回事。
     *
     * 软依赖：用 deferred inject 等它出现，package.json 的 dsh.client.inject 与
     * dependencies 都不写它；未安装时此块保持 PENDING → 静默跳过，不影响 W1。
     */
    const releaseBarBinding = () => {
      const dispose = boundBarDispose
      boundBarDispose = null
      const service = boundBar
      boundBar = null
      if (typeof dispose === 'function') {
        try {
          dispose()
        } catch (_error) {
          // 半拆的 bar 座位不能挡住回落 native / 换绑新服务
        }
      }
      return service
    }

    /*
     * 一次 better-sidebar 绑定的清理：只清理「仍然绑定该 service」的作用域。
     * 迟到的旧 scope cleanup 因此不会误清新绑定；清理后 surface 回 none 并重新
     * seat native（bar 服务消失时用户仍有宿主右栏可用）。
     */
    const cleanupBarScope = (service) => {
      if (boundBar !== service) return
      releaseBarBinding()
      surface = 'none'
      registerOnNative()
    }

    try {
      ctx.inject(['betterSidebar'], (scope) => {
        const svc =
          scope && (scope.betterSidebar ?? (typeof scope.get === 'function' ? scope.get('betterSidebar') : undefined))
        if (!svc || typeof svc.registerTab !== 'function') return
        if (boundBar === svc) {
          // 同一 service 的重复回调：注册已经在了，只保证作用域销毁时仍走清理（幂等）。
          if (typeof scope.effect === 'function') scope.effect(() => () => cleanupBarScope(svc), 'progress-union: better-sidebar tab')
          return () => cleanupBarScope(svc)
        }
        // 同一生命周期里直接换到另一个 service（未先清理旧 scope 的边界）：先释放旧注册。
        if (boundBar) releaseBarBinding()
        // 交接：原生面整体让位（类型 + 座位一起释放）。BS 随后把本板镜像成宿主
        // 原生引导卡，引导页因此只剩一张「进度板」；裸宿主上永不走这一支。
        const hadNative = nativeDisposer !== null
        releaseNative()
        surface = 'bar'
        boundBar = svc
        let dispose
        try {
          dispose = svc.registerTab({
            id: BS_TAB_ID,
            title: () => t('nav'),
            description: () => t('bsDesc'),
            icon: (size) => h(ProgressNavIcon, { size: size || 16 }),
            order: 120,
            single: true,
            // 板子自身不再画全屏/收起/完整面板按钮（0.5.10 起一律交给右栏 chrome），
            // 所以这里也没有任何 chrome 回调要传。
            component: (tabProps) =>
              h(ProgressSidePanel, {
                sessionId: tabProps && tabProps.scope ? tabProps.scope.sessionId : undefined,
                t,
                usage: usageApi,
                wakeAgent,
              }),
          })
        } catch (error) {
          console.warn('[progress-union] better-sidebar tab 注册失败', error)
          boundBar = null
          surface = 'none'
          registerOnNative()
          return
        }
        boundBarDispose = typeof dispose === 'function' ? dispose : null
        console.info(hadNative ? '[progress-union] surface=bar（自 native 交接）' : '[progress-union] surface=bar')
        // 返回 cleanup（Cordis 在依赖撤回时调用）；同时挂进 scope.effect 兜底。
        // 两者都落到幂等的 cleanupBarScope：第一次释放，第二次因 boundBar 已换而 no-op。
        if (typeof scope.effect === 'function') scope.effect(() => () => cleanupBarScope(svc), 'progress-union: better-sidebar tab')
        return () => cleanupBarScope(svc)
      })
    } catch (error) {
      console.warn('[progress-union] better-sidebar tab 注册失败', error)
    }

    // 插件根只保留这一处卸载清扫：释放当前生效的 bar 绑定或 native 座位。
    ctx.effect(
      () => () => {
        disposed = true
        if (boundBar) releaseBarBinding()
        surface = 'none'
        releaseNative()
      },
      'progress-union: surface cleanup',
    )

    // 原生面最后落：BS 已就绪时上面那步是同步回调，surface 已是 'bar'，这里直接
    // 返回；BS 后到时先落原生面，到达后再由 registerOnBar 交接回 bar。
    registerOnNative()
  },
}

export default registration
