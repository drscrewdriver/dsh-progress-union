window.__ModuleLoader__.load({
  id: 'dsh-progress-union',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'progressUnion'
    const API = '/progress-union'
    const STATUS_API = '/dsh-progress/status'
    const RIGHT_TAB_ID = 'dsh-progress-union'
    const RIGHT_TAB_KIND = 'progress-union'
    // better-sidebar 独立页签的 id（= SidebarTab.type）。与 RIGHT_TAB_KIND 是两个不同的入口面。
    const BS_TAB_ID = 'dsh-progress-union:board'
    const PROGRESS_EVENT = 'progress-union:changed';

/* __STAR_INLINE_BEGIN__ — 手写内联 star 面板（v1→v2→v3→v4 阶梯，_tools/star-row 计划）。
 * 本仓浏览器半边是手写 JS/无 TS 构建，插不进 star-row-copy.ts，故内联等价实现
 * （沿用 dsh-preset-doctor 先例）。STAR_GEN / STAR_VERSION 由 _tools/star-row/ladder.mjs
 * 每次发版改写：v1 = 话术+★CTA+×隐藏；v2 = 一行页脚点过即收；v3 = 两行页脚「我已支持」才收
 * （冻结版见 gens/inline.star-panel.v3.js）；v4 = 三动作描边胶囊 + v4.supported 键。
 * 契约由本仓 tests/star-panel.test.* 锁定（★/💬 跳转语义、写键、旧键不迁值、10 语）。 */
(function () {
  var REPO_URL = "https://github.com/drscrewdriver/dsh-progress-union";
  var STAR_NS = "progress-union";
  var STAR_GEN = "v4"; /* ladder:gen */
  var STAR_VERSION = "0.21.0"; /* ladder:ver */
  var LANGS = ["zh", "en", "ja", "ko", "fr", "de", "it", "ru", "es", "pt"];

  // 三代共享：GitHub 单色 mark（octicon 轮廓，fill 随 currentColor）。
  var MARK = "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577" +
    " 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7" +
    " 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07" +
    " 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332" +
    " -5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0" +
    " 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552" +
    " 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0" +
    " 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015" +
    " 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12";

  var ASK = {
    zh: "觉得省事了？一颗 Star 让工具被更多人看见", en: "Finding it handy? A star helps more people discover this tool",
    ja: "便利でしたら⭐で、このツールがもっと届きます", ko: "유용했다면 ⭐ 하나로 더 많은 사용자에게 닿습니다",
    fr: "Utile ? Une étoile aide cet outil à être découvert", de: "Nützlich? Ein Stern hilft dem Tool, gesehen zu werden",
    it: "Ti è utile? Una stella aiuta questo tool a farsi scoprire", ru: "Пригодилось? Звезда поможет большему числу людей узнать о tool",
    es: "¿Te resulta útil? Una estrella ayuda a que más gente lo descubra", pt: "Achou útil? Uma estrela ajuda mais pessoas a descobrir a ferramenta",
  };
  var CTA = { zh: "留颗 Star", en: "Star", ja: "スター", ko: "스타", fr: "Star", de: "Stern", it: "Stella", ru: "Звезда", es: "Estrella", pt: "Estrela" };
  var HIDE = { zh: "不再提示", en: "Dismiss", ja: "今後表示しない", ko: "다시 보지 않기", fr: "Masquer", de: "Ausblenden", it: "Nascondi", ru: "Скрыть", es: "Ocultar", pt: "Ocultar" };
  // v2/v3 页脚问句 + 两个动作 + v3 确认。
  var FASK = { zh: "觉得好用？", en: "Finding it useful?", ja: "お役に立っていますか？", ko: "유용한가요?", fr: "Utile ?", de: "Hilfreich?", it: "Ti è utile?", ru: "Полезно?", es: "¿Te resulta útil?", pt: "Achou útil?" };
  var STAR_TXT = { zh: "去 GitHub 点个 Star", en: "Star on GitHub", ja: "GitHub でスター", ko: "GitHub 에서 스타", fr: "Une étoile sur GitHub", de: "Stern auf GitHub", it: "Stella su GitHub", ru: "Звезда на GitHub", es: "Danos una estrella", pt: "Dê uma estrela no GitHub" };
  var ISSUE_TXT = { zh: "反馈建议 / 提 issue", en: "Feedback / open an issue", ja: "ご意見・不具合報告", ko: "피드백 / 이슈 열기", fr: "Retour / ouvrir un ticket", de: "Feedback / Issue öffnen", it: "Feedback / apri una issue", ru: "Отзыв / открыть issue", es: "Sugerencias / abrir issue", pt: "Feedback / abrir uma issue" };
  var SUPPORT_TXT = { zh: "我已支持", en: "Supported, thanks", ja: "サポートしました", ko: "지원했습니다", fr: "Déjà soutenu", de: "Unterstützt, danke", it: "Ho già supportato", ru: "Уже поддержал", es: "Ya lo apoyé", pt: "Já apoiei" };

  function lang() {
    var tag = (typeof document !== "undefined" && document.documentElement.lang) || "";
    var low = tag.toLowerCase();
    for (var i = 0; i < LANGS.length; i++) if (low.indexOf(LANGS[i]) === 0) return LANGS[i];
    return "en";
  }
  function repoSlug() {
    var m = REPO_URL.match(/github\.com\/([^/]+\/[^/#?]+)/);
    return m ? m[1] : "drscrewdriver";
  }
  function issuesUrl() { return REPO_URL.replace(/\/+$/, "") + "/issues/new"; }

  var K_V1 = "dsh.star." + STAR_NS + ".dismissed";
  var K_V2 = "dsh.star." + STAR_NS + ".v2.dismissed";
  var K_V3 = "dsh.star." + STAR_NS + ".v3.supported";
  var K_V4 = "dsh.star." + STAR_NS + ".v4.supported";
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k) { try { localStorage.setItem(k, "1"); } catch (e) {} }
  function lsRm(k) { try { if (localStorage.getItem(k) !== null) localStorage.removeItem(k); } catch (e) {} }

  function inject(d, id, css) {
    if (d.getElementById(id)) return;
    var s = d.createElement("style"); s.id = id; s.textContent = css; d.head.appendChild(s);
  }
  function mark(d) {
    var svg = d.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
    var p = d.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("fill", "currentColor"); p.setAttribute("d", MARK);
    svg.appendChild(p); return svg;
  }
  function neutralLink(d) {
    var a = d.createElement("a");
    a.className = "dsh-star-row"; a.href = REPO_URL; a.target = "_blank"; a.rel = "noreferrer";
    a.dataset.starNs = STAR_NS;
    a.appendChild(mark(d));
    var sp = d.createElement("span"); sp.textContent = repoSlug(); a.appendChild(sp);
    return a;
  }
  function footItem(d, tag, text, href) {
    var el = d.createElement(tag); el.className = "dsh-star-ask";
    if (tag === "a" && href) { el.href = href; el.target = "_blank"; el.rel = "noopener noreferrer"; }
    el.textContent = text; return el;
  }
  function footBtn(d, tag, text, href) {
    var el = d.createElement(tag); el.className = "dsh-star-btn";
    if (tag === "a" && href) { el.href = href; el.target = "_blank"; el.rel = "noopener noreferrer"; }
    if (tag === "button") el.type = "button";
    el.textContent = text; return el;
  }
  function dot(d) { var x = d.createElement("span"); x.className = "dsh-star-dot"; x.textContent = "·"; return x; }

  function render(d) {
    var L = lang();
    if (STAR_GEN === "v1") {
      var ROW_S = ".dsh-star-row-s{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;line-height:1.5;color:inherit;opacity:.75;margin-top:10px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,currentColor)}" +
        ".dsh-star-row-s:hover{opacity:1}.dsh-star-link{display:inline-flex;align-items:center;gap:6px;color:inherit;text-decoration:none}.dsh-star-link:hover{text-decoration:underline}.dsh-star-link svg{width:14px;height:14px;flex:none;display:block}" +
        ".dsh-star-row-s .dsh-star-ask{opacity:.85}.dsh-star-cta,.dsh-star-hide{font:inherit;font-size:11px;line-height:1;padding:4px 9px;border-radius:999px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer;flex:none;opacity:.7}" +
        ".dsh-star-hide{padding:4px 7px}.dsh-star-cta:hover,.dsh-star-hide:hover{opacity:1}.dsh-star-row{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:inherit;text-decoration:none;opacity:.72}.dsh-star-row:hover{opacity:1;text-decoration:underline}.dsh-star-row svg{width:14px;height:14px;flex:none}";
      inject(d, "dsh-star-row-s-style", ROW_S);
      var link = neutralLink(d); link.className = "dsh-star-link";
      if (lsGet(K_V1) === "1") { link.className = "dsh-star-row"; return link; }
      var row = d.createElement("div"); row.className = "dsh-star-row-s";
      row.appendChild(link);
      row.appendChild(footItem(d, "span", ASK[L] || ASK.en));
      var cta = d.createElement("button"); cta.type = "button"; cta.className = "dsh-star-cta"; cta.textContent = "★ " + (CTA[L] || CTA.en);
      cta.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); link.click(); });
      row.appendChild(cta);
      var hide = d.createElement("button"); hide.type = "button"; hide.className = "dsh-star-hide"; hide.textContent = "×";
      hide.title = HIDE[L] || HIDE.en; hide.setAttribute("aria-label", HIDE[L] || HIDE.en);
      hide.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); lsSet(K_V1); if (row.parentNode) { link.className = "dsh-star-row"; row.parentNode.replaceChild(link, row); } });
      row.appendChild(hide);
      return row;
    }
    // v2 / v3 共用页脚样式
    var FOOT = ".dsh-star-foot{font-size:12px;line-height:1.6;color:inherit;opacity:.72;margin-top:10px}.dsh-star-foot:hover{opacity:1}" +
      ".dsh-star-foot .dsh-star-ver{opacity:.6;font-variant-numeric:tabular-nums}.dsh-star-foot .dsh-star-dot{opacity:.4}.dsh-star-foot a{color:inherit;text-decoration:none}.dsh-star-foot a:hover{text-decoration:underline}" +
      ".dsh-star-row{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:inherit;text-decoration:none;opacity:.72}.dsh-star-row:hover{opacity:1;text-decoration:underline}.dsh-star-row svg{width:14px;height:14px;flex:none}";
    if (STAR_GEN === "v2") {
      inject(d, "dsh-star-foot-style", FOOT + ".dsh-star-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap}");
      var n2 = neutralLink(d);
      lsRm(K_V1); // v2 加载即清 v1 键，不迁值
      if (lsGet(K_V2) === "1") return n2;
      var r2 = d.createElement("div"); r2.className = "dsh-star-foot";
      var v2 = d.createElement("span"); v2.className = "dsh-star-ver"; v2.textContent = "v" + STAR_VERSION; r2.appendChild(v2);
      r2.appendChild(dot(d)); r2.appendChild(footItem(d, "span", FASK[L] || FASK.en));
      var st2 = footItem(d, "a", "⭐ " + (STAR_TXT[L] || STAR_TXT.en), REPO_URL);
      var is2 = footItem(d, "a", "💬 " + (ISSUE_TXT[L] || ISSUE_TXT.en), issuesUrl());
      r2.appendChild(st2); r2.appendChild(dot(d)); r2.appendChild(is2);
      var collapse2 = function () { lsSet(K_V2); if (r2.parentNode) { n2.className = "dsh-star-row"; r2.parentNode.replaceChild(n2, r2); } };
      st2.addEventListener("click", collapse2); is2.addEventListener("click", collapse2);
      return r2;
    }
    // v3（两行页脚；只有「我已支持」文字按钮，无描边胶囊）
    // 注意：inline 仓的 ladder 只改写 STAR_GEN 哨兵，不重烘本段 —— 所以每一代的分支都必须
    // 同时留在本文件里，否则某个 --gen vN 会静默走到别的代际（0.16.0-rc.1 发版时踩过）。
    if (STAR_GEN === "v3") {
      inject(d, "dsh-star-foot-style", FOOT +
        ".dsh-star-foot{display:flex;flex-direction:column;align-items:flex-start;gap:2px;opacity:.85}.dsh-star-foot-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}" +
        ".dsh-star-foot .dsh-star-support{appearance:none;border:0;background:none;padding:0;margin:0;font:inherit;line-height:inherit;color:inherit;cursor:pointer;opacity:.72;text-decoration:underline;text-underline-offset:2px}.dsh-star-foot .dsh-star-support:hover{opacity:1}" +
        ".dsh-star-foot-collapsed{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;line-height:1.6;color:inherit;opacity:.72;margin-top:10px}.dsh-star-foot-collapsed a{color:inherit;text-decoration:none}.dsh-star-foot-collapsed a:hover{text-decoration:underline}");
      var n3v = neutralLink(d);
      lsRm(K_V4); lsRm(K_V2); lsRm(K_V1); // v3 代际：清 v4/v2/v1 旧键，不迁值
      var iss3 = issuesUrl();
      if (lsGet(K_V3) === "1") {
        var box3 = d.createElement("div"); box3.className = "dsh-star-foot-collapsed";
        n3v.className = "dsh-star-row"; box3.appendChild(n3v);
        box3.appendChild(footItem(d, "a", "💬 " + (ISSUE_TXT[L] || ISSUE_TXT.en), iss3));
        return box3;
      }
      var r3v = d.createElement("div"); r3v.className = "dsh-star-foot";
      var l1v = d.createElement("div"); l1v.className = "dsh-star-foot-line";
      var v3v = d.createElement("span"); v3v.className = "dsh-star-ver"; v3v.textContent = "v" + STAR_VERSION; l1v.appendChild(v3v);
      l1v.appendChild(dot(d)); l1v.appendChild(footItem(d, "span", FASK[L] || FASK.en));
      l1v.appendChild(footItem(d, "a", "⭐ " + (STAR_TXT[L] || STAR_TXT.en), REPO_URL));
      l1v.appendChild(dot(d));
      var sup3 = d.createElement("button"); sup3.type = "button"; sup3.className = "dsh-star-support"; sup3.textContent = SUPPORT_TXT[L] || SUPPORT_TXT.en;
      sup3.addEventListener("click", function () {
        lsSet(K_V3);
        if (r3v.parentNode) {
          var b3 = d.createElement("div"); b3.className = "dsh-star-foot-collapsed";
          var nn3 = neutralLink(d); nn3.className = "dsh-star-row"; b3.appendChild(nn3);
          b3.appendChild(footItem(d, "a", "💬 " + (ISSUE_TXT[L] || ISSUE_TXT.en), iss3));
          r3v.parentNode.replaceChild(b3, r3v);
        }
      });
      l1v.appendChild(sup3);
      var l2v = d.createElement("div"); l2v.className = "dsh-star-foot-line";
      l2v.appendChild(footItem(d, "a", "💬 " + (ISSUE_TXT[L] || ISSUE_TXT.en), iss3));
      r3v.appendChild(l1v); r3v.appendChild(l2v);
      return r3v;
    }
    // v4（v3 结构 + 三动作描边胶囊；STAR_GEN 仍为 v3 的仓走本分支即升级为 v4 语义）
    inject(d, "dsh-star-foot-style", FOOT +
      ".dsh-star-foot{display:flex;flex-direction:column;align-items:flex-start;gap:6px;opacity:.85}.dsh-star-foot-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}" +
      ".dsh-star-foot .dsh-star-ask{opacity:.8}" +
      ".dsh-star-btn{display:inline-flex;align-items:center;gap:4px;flex:none;appearance:none;font:inherit;font-size:11px;line-height:1.5;padding:2px 10px;border-radius:999px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer;text-decoration:none;opacity:.75}" +
      ".dsh-star-btn:hover{opacity:1;background:rgba(127,127,127,.12);text-decoration:none}" +
      ".dsh-star-foot-collapsed{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;line-height:1.6;color:inherit;opacity:.72;margin-top:10px}" +
      ".dsh-star-foot-collapsed .dsh-star-row{display:inline-flex;align-items:center;gap:7px;color:inherit;text-decoration:none}" +
      ".dsh-star-foot-collapsed a{color:inherit;text-decoration:none}");
    var n3 = neutralLink(d);
    lsRm(K_V3); lsRm(K_V2); lsRm(K_V1); // v4 加载即清三旧键，不迁值
    var iss = issuesUrl();
    if (lsGet(K_V4) === "1") {
      var box = d.createElement("div"); box.className = "dsh-star-foot-collapsed";
      n3.className = "dsh-star-row"; box.appendChild(n3);
      box.appendChild(footBtn(d, "a", "💬 " + (ISSUE_TXT[L] || ISSUE_TXT.en), iss));
      return box;
    }
    var r3 = d.createElement("div"); r3.className = "dsh-star-foot";
    var l1 = d.createElement("div"); l1.className = "dsh-star-foot-line";
    var v3 = d.createElement("span"); v3.className = "dsh-star-ver"; v3.textContent = "v" + STAR_VERSION; l1.appendChild(v3);
    l1.appendChild(dot(d)); l1.appendChild(footItem(d, "span", FASK[L] || FASK.en));
    l1.appendChild(footBtn(d, "a", "⭐ " + (STAR_TXT[L] || STAR_TXT.en), REPO_URL));
    l1.appendChild(dot(d));
    var sup = d.createElement("button"); sup.type = "button"; sup.className = "dsh-star-btn dsh-star-support"; sup.textContent = SUPPORT_TXT[L] || SUPPORT_TXT.en;
    sup.addEventListener("click", function () {
      lsSet(K_V4);
      if (r3.parentNode) {
        var b = d.createElement("div"); b.className = "dsh-star-foot-collapsed";
        var nn = neutralLink(d); nn.className = "dsh-star-row"; b.appendChild(nn);
        b.appendChild(footBtn(d, "a", "💬 " + (ISSUE_TXT[L] || ISSUE_TXT.en), iss));
        r3.parentNode.replaceChild(b, r3);
      }
    });
    l1.appendChild(sup);
    var l2 = d.createElement("div"); l2.className = "dsh-star-foot-line";
    l2.appendChild(footBtn(d, "a", "💬 " + (ISSUE_TXT[L] || ISSUE_TXT.en), iss));
    r3.appendChild(l1); r3.appendChild(l2);
    return r3;
  }

  // 暴露给宿主挂载：返回一个 DOM 元素，由各仓设置卡卡尾 append。
  // 部分仓（如 skill-harbor）的单测会在 Node 里 import 本模块，无 window 时只定义不导出全局。
  var __starApi = { mount: function (doc) { return render(doc || (typeof document !== "undefined" ? document : null)); }, GEN: STAR_GEN, NS: STAR_NS };
  if (typeof window !== "undefined") window.__StarPanel = __starApi;
  if (typeof globalThis !== "undefined") globalThis.__StarPanel = __starApi;
})();
/* __STAR_INLINE_END__ */

;



    function broadcastProgress(sessionId, snapshot) {
      if (typeof window === 'undefined' || !snapshot) return
      window.dispatchEvent(new CustomEvent(PROGRESS_EVENT, { detail: { sessionId, snapshot } }))
    }

    // 辅助 LLM 的配置面不在客户端：宿主设置页（设置 → 进度板）
    // 按插件导出的 Config 逐叶子 .volatile() 自动生成表单，本面板只做只读状态展示。

    /*
     * DeepSeek list prices in CNY per 1M tokens (api-docs.deepseek.com,
     * 2026-11). Peak hours are Beijing time Mon–Fri 09:00–12:00 and
     * 14:00–18:00; everything else (including weekends) is idle, at half the
     * peak price. Public holidays are not tracked, so the estimate can be
     * slightly high on a holiday weekday. The bill remains authoritative.
     */
    const TOKEN_PRICING = {
      fallbackModel: 'deepseek-flash',
      models: {
        'deepseek-flash': {
          name: 'DeepSeek-V4.1-Flash',
          peak: { cacheRead: 0.04, input: 2, output: 8 },
          idle: { cacheRead: 0.02, input: 1, output: 4 },
        },
        'deepseek-v4-pro': {
          name: 'DeepSeek-V4-Pro',
          peak: { cacheRead: 0.3, input: 9, output: 27 },
          idle: { cacheRead: 0.15, input: 4.5, output: 13.5 },
        },
      },
    }

    function isPeakNow(now = new Date()) {
      const china = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60 * 1000)
      const day = china.getDay()
      if (day === 0 || day === 6) return false
      const minutes = china.getHours() * 60 + china.getMinutes()
      return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60)
    }

    function usageTotals(usage) {
      const input = Number(usage?.uncachedInputTokens) || 0
      const cacheRead = Number(usage?.cacheReadTokens) || 0
      const cacheWrite = Number(usage?.cacheWriteTokens) || 0
      const output = Number(usage?.outputTokens) || 0
      return { input, cacheRead, cacheWrite, output, total: input + cacheRead + cacheWrite + output }
    }

    function estimateCost(totals, model, peak) {
      const pricing = TOKEN_PRICING.models[model] || TOKEN_PRICING.models[TOKEN_PRICING.fallbackModel]
      const rate = peak ? pricing.peak : pricing.idle
      // Cache writes are billed at the cache-miss input rate on DeepSeek.
      return (
        (totals.input * rate.input +
          totals.cacheRead * rate.cacheRead +
          totals.cacheWrite * rate.input +
          totals.output * rate.output) /
        1e6
      )
    }

    function usageSummary(state) {
      const usage = state?.usage
      if (!usage) return null
      const totals = usageTotals(usage)
      if (totals.total <= 0) return null
      const model = state.model || TOKEN_PRICING.fallbackModel
      const provider = state.provider || ''
      const pricing = TOKEN_PRICING.models[model] || TOKEN_PRICING.models[TOKEN_PRICING.fallbackModel]
      const peak = isPeakNow()
      // DeepSeek is the only route this table prices; other providers show
      // tokens without a currency figure rather than a wrong one.
      const priced = provider === '' || /deepseek/i.test(provider)
      const cost = priced ? estimateCost(totals, model, peak) : null
      return { ...totals, model, displayName: pricing.name, peak, cost, priced }
    }

    function formatTokens(value) {
      if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 2)}M`
      if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}k`
      return String(value)
    }

    function formatCny(value) {
      if (!Number.isFinite(value) || value <= 0) return '¥0'
      return `¥${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
    }

    // 0.18.0 R2：镜像自证行（纯函数，面板两处共用）。
// 输入就是 snapshot.todo.mirrorReport：listed=真正进官方 todo 的条数，hidden=被上限挡掉的条数，
// hiddenByStatus 给出被挡掉那批的状态分布。没有隐藏项（或没开镜像）返回空串，面板不占行。
function formatMirrorLine(report, t) {
  if (!report) return ''
  const listed = Number(report.listed) || 0
  const hidden = Number(report.hidden) || 0
  if (listed <= 0 || hidden <= 0) return ''
  const byStatus = report.hiddenByStatus || {}
  const parts = []
  for (const status of ['doing', 'blocked', 'todo', 'done']) {
    const n = Number(byStatus[status]) || 0
    if (n > 0) parts.push(`${status} ${n}`)
  }
  const detail = parts.length > 0 ? `${t('mirrorHidden')} ${hidden}：${parts.join(' / ')}` : `${t('mirrorHidden')} ${hidden}`
  let line = `${t('mirrorTag')} ${listed}/${listed + hidden}（${detail}）`
  // 0.18.1 R3：被 cap 挡掉的 done 逐条报出——让位 = 隐藏，板内仍保留，不是删板。
  const evictedTotal = Number(report.evictedTotal) || 0
  const evicted = Array.isArray(report.evicted) ? report.evicted : []
  if (evictedTotal > 0) {
    const names = evicted.map((x) => String((x && x.title) || (x && x.key) || '')).filter(Boolean)
    const tail = evictedTotal > names.length ? ` +${evictedTotal - names.length}` : ''
    line += ` · ${t('mirrorEvicted')} ${evictedTotal}${tail}：${names.join('、')}（${t('mirrorEvictedKeep')}）`
  }
  return line
}

function formatTidyLine(tidy, t) {
  if (!tidy) return ''
  const pending = Number(tidy.pendingCount) || 0
  if (pending > 0) {
    return tidy.auto === true ? t('tidyAutoHint') : t('tidyPendingHint').replace('{n}', String(pending))
  }
  if (Number(tidy.undoable) > 0) return t('tidyUndoHint')
  return ''
}

function usageLabel(view) {
      if (!view) return ''
      const tokens = `${formatTokens(view.total)} tok`
      return view.cost == null ? tokens : `${tokens} · ≈${formatCny(view.cost)}`
    }

    function usageTooltip(view, t) {
      if (!view) return t('usageHint')
      return `${t('usageHint')}\n${view.displayName} · ${view.peak ? t('usagePeak') : t('usageIdle')} · ${t('usageInput')} ${view.input.toLocaleString()} · ${t('usageCache')} ${view.cacheRead.toLocaleString()} · ${t('usageOutput')} ${view.output.toLocaleString()}`
    }

    function useSessionUsage(sessionId, usageApi) {
      const [state, setState] = useState(null)
      useEffect(() => {
        if (!sessionId || !usageApi) {
          setState(null)
          return undefined
        }
        let alive = true
        const read = () => {
          if (!alive) return
          try {
            setState(usageApi.read(sessionId))
          } catch (_error) {
            setState(null)
          }
        }
        read()
        const off = usageApi.subscribe(sessionId, read)
        return () => {
          alive = false
          try {
            off?.()
          } catch (_error) {
            // Projection teardown is best-effort.
          }
        }
      }, [sessionId, usageApi])
      return state
    }

    const zh = {
      nav: '进度板',
      title: '进度板',
      bsDesc: '任务串联的进度板（不是 better-sidebar 的「任务管理」）',
      subtitle: '你可以直接修改；Agent 只会在下一步读取你改动的那一部分。',
      sideRestore: '已从归档 v{seq} · rev {revision} 恢复，共 {n} 项',
      live: '实时同步',
      saving: '保存中…',
      loading: '正在读取进度…',
      noSessionTitle: '先打开一个会话',
      noSessionBody: '进度板按会话独立保存。在左侧打开一个会话后，这里会显示它的工作进度。',
      emptyTitle: '进度板还是空的',
      emptyBody: '在下面添加任务，或让 Agent 开始工作时用 progress_update 建立任务清单。',
      addPlaceholder: '添加一个可交付的任务…',
      add: '添加',
      adding: '添加中…',
      retry: '重试',
      refresh: '刷新',
      pending: '待同步改动',
      saved: '已持久化',
      memoryOnly: '仅本次运行',
      lastUpdate: '更新于',
      revision: '版本',
      statusTodo: '未开始',
      statusDoing: '进行中',
      statusDone: '已完成',
      statusBlocked: '等待确认',
      doingTitle: '正在做',
      todoTitle: '尚未开始',
      blockedTitle: '等待你确认',
      doneTitle: '已完成',
      overall: '总进度',
      current: '当前动作',
      next: '下一步',
      approach: '当前思路与实现',
      approachPh: '为什么这样做、当前实现路径…',
      note: '备注',
      addNote: '添加备注',
      hideNote: '收起备注',
      titlePh: '任务标题',
      currentPh: '现在在做什么',
      nextPh: '下一步做什么',
      notePh: '假设、阻塞原因、补充说明…',
      delete: '删除',
      confirmDelete: '确认删除',
      moveUp: '上移',
      moveDown: '下移',
      agent: 'Agent',
      you: '你',
      blockedHint: '这些任务在等你确认。Agent 应在对话中提出选项化的问题；你回答后它会恢复。',
      emptyDoing: '当前没有标记为进行中的任务。',
      emptyTodo: '没有待办任务。',
      emptyBlocked: '没有等待确认的任务。',
      readError: '读取进度失败：',
      saveError: '保存失败：',
      storageWarn: '进度存储不可用，当前改动只保存在本次运行中。',
      footerHint: '约每 3 秒同步一次；输入框失焦后自动保存。',
      editHint: '标题、当前动作、下一步和备注都可以直接编辑。',
      doneCount: '项已完成',
      taskCount: '项任务',
      allDone: '全部完成',
      noDoing: '当前没有进行中的任务。',
      blockedCount: '项等待确认',
      // 0.18.0 R2：镜像自证行——官方 todo 只列前 N 条，隐藏项的分布必须摊开，
      // 否则面板看着像「板只有 N 项」。隐藏不等于板上丢了任务。
      mirrorTag: '镜像',
      mirrorHidden: '隐藏',
      mirrorHiddenHint: '板项超出官方 todo 镜像上限：只列前若干条，其余按状态隐藏（板上并没有丢项）。',
      mirrorEvicted: '让位',
      mirrorEvictedKeep: '板内保留',
      percent: '进度',
      dockHint: '点击打开完整进度板',
      dockExpand: '展开',
      dockCollapse: '收起',
      dockEdit: '编辑',
      dockOpenFull: '打开完整进度板',
      dockAllDone: '全部完成',
      // v0.7.0 R2：下载子条（只读展示，不拦截）
      dlDownload: '下载',
      dlInstall: '安装',
      dlClone: '克隆',
      dlPull: '拉取',
      dlUnnamed: '未具名',
      dlBackground: '后台',
      dlSecUnit: '秒',
      dlMinUnit: '分钟',
      dlBasisStdout: '输出实测',
      dlBasisBoard: '板项百分比',
      dlBasisElapsed: '仅计时（无真值）',
      dockPause: '暂停',
      dockResume: '继续',
      dockPauseHint: '暂停这个长程目标（进度板目标，独立于宿主的 /goal）：立即停止当前回合，之后不再自动续轮',
      dockResumeHint: '继续这个长程目标（进度板目标，独立于宿主的 /goal）：重新武装并立刻派发下一轮',
      goalPaused: '板目标已暂停',
      goalBlocked: '板目标已受阻',
      goalRunning: '板目标推进中',
      // 0.18.3 R21：blocked 原因码 → 可读文案（未知原因原样回显，绝不吞掉）。
      goalWhyPreempt: '因你发来新消息而暂停推进，点继续恢复',
      goalWhyNoEdge: '长时间等不到空闲回合',
      goalWhyOfficial: '宿主目标正在占用',
      goalWhyWatchdog: '续轮链路卡住，已自动停下等你',
      goalStallDiag: '在等「{why}」，{sec}s 后重查',
      llmTitle: '进度辅助 LLM（审查/槽位/轮次）',
      llmOn: '已启用',
      llmOff: '未启用：观察者为规则版（零 LLM 费用）。启用后由辅助模型管理任务槽位、产出续轮建议。',
      llmAuto: '，自动落地',
      llmHint: '配置在「设置 → 进度板」：mode 选 registered 复用 Settings→模型 里的 provider/model（走宿主，免密钥），或 direct 直连自建 OpenAI 兼容端点。仅滞后时触发，每回合至多一次。助手可增删改槽位并产出轮次草案（仅供参考），判断权归主模型。',
      llmSettingsHint: '在设置页修改',
      // v0.7.0 R3：侧边栏「LLM 操作」小块（就地写回本板，不新开顶级标签）
      opsTitle: 'LLM 操作',
      opsHint: '让辅助模型拆分细化、按指令改板或问询；回答分「思考 / 输出」两区，输出不合格会被打回重问。结果直接写回这块板，不会新开标签。',
      opsProvider: '提供方',
      opsModel: '模型',
      opsQuestion: '指令或问题（可选）',
      opsRefine: '细化拆分',
      opsMutate: '按指令改板',
      // 0.18.0 R3：问询是只读动作，按钮文案必须自证，否则用户以为说了就会落板。
      opsAsk: '问询（只读）',
      // 0.18.2：清理已完成是确定性本地动作（零 LLM）；按钮带完成数，数字就是这次会清掉的条数。
      opsPrune: '清理已完成 ({n})',
      opsPruneHint: '确定性本地动作：把已完成项整批清出板（进行中/未开始/计划未勾的一项不动），可撤销，不调用模型。',
      opsPruneDone: '已清理 {n} 项已完成',
      opsPruneNone: '没有可清理的已完成项',
      // 0.18.0 R4：整理卡——pendingTidy 一键应用 + 最近一批撤销（自动整理开着时只留撤销）。
      tidyTitle: '整理建议',
      tidyApply: '整理 {n} 项',
      tidyPendingHint: '后台按规则算出 {n} 条可整理项（同 key 合并 / 完成孪生关闭 / 补录计划缺项），点按钮才落板，整批可撤销。',
      tidyAutoHint: '自动整理已开：建议直接落板，可撤销最近一批。',
      tidyUndo: '撤销整理',
      tidyUndoHint: '最近一批整理可撤销。',
      tidyUndoDone: '已撤销上一批整理',
      opsBusy: '处理中…',
      opsNoChanges: '没有可落地的改动',
      opsThink: '思考',
      opsEffort: '思考强度 {v}',
      opsDropped: '已拦截 {n} 条未授权删除（未落盘）',
      opsUndo: '撤销本次改动',
      opsUndoDone: '已撤销本次改动',
      opsOut: '输出',
      opsRetried: '打回重问了',
      opsValidOk: '校验通过',
      opsValidBad: '校验未通过',
      opsItemsUnit: '项',
      opsLocalTag: '本地',
      opsCloudTag: '云端',
      opsRouteDowngraded: '已降级到链上第 N 条路由',
      opsPlanGrounded: '已按纲：',
      opsPlanPending: '已列未完',
      opsPlanTruncated: '（超限已截断）',
      opsPlanMiss: '本次没拿到计划原料（点名落空或计划面已关）：',
      opsUnconfigured: '未钉定模型路由：三个动作都不会调用模型。请在「设置 → 进度板 → LLM 操作」的路由链里添加主路由与回退行。',
      setTitle: '进度板',
      setLlmGroup: '辅助 LLM（监控/审查）',
      setLlmHint: '选「已注册」复用 Settings→模型 里的 provider/model（走宿主 llm.stream，免密钥）；「直连」打自建 OpenAI 兼容端点。仅在进度板滞后时触发，每回合至多一次。',
      setObserverGroup: '观察者（监控）',
      setObserverHint: '板滞后到什么程度才催办/审查；关掉自动同步后只做提醒，不改 current。',
      setApiGroup: 'API（只读）',
      setApiHint: '同一 builder 双平面出口：进程内 service + HTTP，供压缩类插件只读消费。',
      setMode: '模式',
      setModeOff: '关闭',
      setModeRegistered: '已注册 provider',
      setModeDirect: '直连端点',
      setProvider: '提供方',
      setProviderHint: 'Settings→模型 里的 provider 名（registered 必填）',
      setAssistantIncomplete: '提供方或模型还没填：观察者与审查都不会调用模型 —— 界面看着像已配好，实际没有生效。',
      setAssistantUnregistered: '未注册：Settings → 模型 里没有这个 provider/model',
      setAssistantCatalogDown: '目录不可用，已切手输',
      setUnregistered: '未注册',
      setModel: '模型',
      setUseRoute: '用路由链主路由',
      setAssistantChain: '回退链',
      setAssistantChainHint: '第 1 行是主路由，其后为有序回退（主路由传输失败才切下一条，每条各享全额超时）。与「模型路由链」互相独立，改一条不影响另一条。',
      setAssistantChainPrimary: '主',
      setAssistantChainAdd: '+ 添加回退路由',
      setAssistantChainClear: '清空回退链',
      setAssistantChainEmpty: '链为空：只按上面的主路由调用；填上 provider/model 才会落库。',
      setAssistantChainMax: '链最长 N 行（含主路由）',
      setBaseUrl: '端点地址',
      setApiKey: 'API 密钥',
      setApiKeyHint: '只写不回显；保存后快照只回布尔 hasApiKey',
      setAuthority: '助手权限',
      setAuthorityBoth: '槽位 + 轮次草案',
      setAuthoritySlots: '只管理槽位',
      setAuthorityRounds: '只产轮次草案',
      setInterval: '最小间隔（毫秒）',
      setIntervalHint: '两次审查之间的最小间隔，默认 90000',
      setTimeoutMs: '单条路由超时',
      setTimeoutMsHint: '默认 0 = 按 provider 分档（本地 90s / 远端 30s）；填 >0 则显式优先，下限 2000',
      setEscalateMismatchCount: '大幅不符升级阈值',
      setEscalateMismatchCountHint: '板与 tasks.md 的缺项/完成态不符达到此数量即升级为真实改板（0=关闭）',
      setStaleMs: '停滞阈值',
      setStaleMsHint: '板多久没更新算停滞并再推一次（默认 600000）；与观察节流无关',
      setIdleEndMs: '空转结束阈值',
      setIdleEndMsHint: 'turn 打开但多久无活动就兜底结束（默认 600000）',
      setFileStaleMs: '陈旧显示阈值',
      setFileStaleMsHint: '上报/板数据多久未更新就显示为陈旧（默认 120000）',
      setGoalCheckpointSteps: '收段检查点步数',
      setGoalCheckpointStepsHint: '/progress-goal 续轮里本回合跑满这么多**步**（模型步，不是工具调用数）、且出现收段信号时提示总结（默认 30，0=关）。信号：板项完成、计划勾选增加、或本回合工作集换过（旧料大概不再引用）。',
      setGoalCheckpointMode: '检查点措辞',
      setGoalCheckpointModeHint: 'suggest（默认）= 只是建议「可以考虑收段」，模型可判断继续；require = 「先收段再开新方向」；off = 整块关闭。宿主有 turn 阻断缝，本插件故意不用；预算提示只是把收口选择权交回模型。',
      setGoalCheckpointOff: '关闭',
      setGoalCheckpointSuggest: '建议',
      setGoalCheckpointRequire: '要求',
      setGoalCheckpointHistoryGate: '按历史有用度判定',
      setGoalCheckpointHistoryGateHint: '开（默认）：本回合工作集换过才算收段信号——说明历史原文在后续步骤里大概不再被引用。关：退回严格口径，只有板项完成/计划勾选增加或跑满 2× 步数才提示。',
      setSegmentSteps: '段预算步数',
      setSegmentStepsHint: '开轮提示里写死的静态预算说明（默认 30 步，0=不写）。单位是模型步而不是工具调用数：PTC 一步可能派发几十条工具，按调用数计同一阈值在两种模式下代表的工作量不同。',
      setGoalAutoSteps: '超长回合建议步数',
      setGoalAutoStepsHint: '单回合步数达到该值（默认 40 步，一步 = 一次模型步）且板上有 ≥N 项在推、无目标时，注入一次 /progress-goal 建议。按调用数计会让 PTC 会话早到 3 倍以上。',
      setAutoApply: '自动落地槽位',
      setObserverEnabled: '启用观察者',
      setObserverDetail: '观察块详略',
      setObserverDetailHint: '精简（默认）：只注入清单 + 官方 todo 一行 + 极简滞后催办，档位翻转不重发大块，最省 token；完整：0.10.x 的详细块（最近输出/动作/失败/助手草案/叙述纪律）。',
      setObserverDetailLean: '精简',
      setObserverDetailFull: '完整',
      setMaxIdleSteps: '滞后步数阈值',
      setMaxIdleMs: '滞后时长阈值（毫秒）',
      setHeartbeatMaxMs: '心跳时间上限（毫秒）',
      setHeartbeatMaxMsHint: '板静默超过这个时长，观察者必查一次（默认 100000）。决定最慢多久刷新一次进度：调小更实时，调大更省 token。',
      setHeartbeatSteps: '心跳步数下限（步）',
      setHeartbeatStepsHint: '距上次写板超过这么多步，观察者必查一次（默认 3）。快节奏会话靠它兜住，不用干等时间上限。',
      setAutoSyncCurrent: '自动同步 current',
      setAutoSyncThrottleMs: '自补最小间隔（毫秒）',
      setMaxItems: '清单条目上限',
      setRefreshMs: '观察块刷新窗（毫秒）',
      setRefreshMsHint: '板版本与同步档位不变时，窗口内观察块文本原样复用：宿主每变一次文本就落一条 runtime-context 快照消息进历史，窗口越小越实时、越大越省 token',
      setEmitSalience: '显著性发出阈值（0–1）',
      setEmitSalienceHint: '观察块只在检测到重大变更（工具失败/助手结论/下载跨档/动作漂移加权 ≥ 此值）时才发新快照，否则攒住，最多静默约 5 分钟兜底强发一次；设 0 关闭该门（退回每窗口都重渲染）。',
      setTodoGroup: '官方 todo 同步',
      setTodoHint: '板变更后自动镜像到宿主官方 todo 清单（会覆盖模型写的清单，谨慎开启）；外部改动可由辅助 LLM 裁决。',
      setTodoSync: '同步模式',
      setTodoOff: '关闭（不写 todo）',
      setTodoMirror: '只镜像（板 → todo）',
      setTodoReconcile: '镜像 + 裁决',
      setTodoReconcileMs: '裁决最小间隔（毫秒）',
      setTodoThrottleMs: '镜像去抖（毫秒）',
      setMaxMirrorItems: '镜像条数上限',
      setMaxMirrorItemsHint: '0 = 跟随单次改动上限（50）；超出显式标记截断，不静默丢弃；不得据此删板。',
      setWrapUpCompact: '收段时整理上下文',
      setWrapUpCompactHint: 'auto（默认）= 仅 goal 轮 wrapUp 时触发；on = 每次收段都触发；off = 不触发。',
      setTodoWriteNote: '写入事件：agent.session.append(\'todo/write\', { todos })（只读说明）',
      setDlGroup: '下载感知与工序',
      setDlBadge: '感知',
      setDlHint: '下载只做软感知（识别 + 催办），绝不拦截工具；关掉后观察块逐字退回 0.6.x 文案。',
      setDlEnabled: '启用下载感知',
      setDlSubBar: '迷你条下方画下载子进度条',
      setDlSubBarHint: '关掉即快照不再下发 download 字段；无真值时只走条纹时长态，绝不显示假百分比。',
      setDlBg: '后台下载加徽标',
      setDlTtlMs: '下载存活窗口（毫秒）',
      setGlossEnabled: '工序说人话（最近动作改写成一句）',
      setGlossNarrate: '追加一行叙述纪律（▸ 动作 → 本步目的）',
      setGlossMaxLen: '工序句上限（字）',
      setOpsGroup: 'LLM 操作与队列提醒',
      setOpsBadge: '操作',
      setOpsHint: '关掉即侧边栏「LLM 操作」整块收起：细化/改板/问询返回 403。介入范围由白名单决定：只有下面路由链里显式写出的模型能动板；链为空时三个动作一律 403，不会退回宿主主模型去烧高价 token。板面体检随每次回答自动跑，输出不合格直接打回重问。',
      setOpsEnabled: '开放 LLM 任务操作',
      setOpsChain: '模型路由链',
      setOpsChainHint: '第 1 行是主路由，其后为有序降级链（每条各享全额超时，前一条不通才走下一条）。改完即时落盘，无需重启。',
      setOpsChainPrimary: '主',
      setOpsChainProvider: '选择供应商',
      setOpsChainProviderManual: '供应商名（手输）',
      setOpsChainModel: '选择模型',
      setOpsChainModelManual: '模型 id（手输）',
      setOpsChainAdd: '+ 添加回退路由',
      setOpsChainClear: '清空链',
      setOpsChainMax: '链最长 N 行（含主路由）',
      setOpsChainEffective: '实际链（保存后更新）',
      setOpsChainUnlisted: '不在册',
      setOpsChainEmpty: '链为空：三个动作都不会调用模型（403）。',
      setOpsChainUp: '上移',
      setOpsChainDown: '下移',
      setOpsChainRemove: '删除该行',
      setOpsPreferLocal: '本地候选优先',
      setOpsPreferLocalHint: '只把按名字判定的本地路由排到链首，不参与裁决；关掉则严格按链上顺序。',
      setOpsEffort: '思考强度',
      setOpsEffortHint: '透传给模型的推理强度。空=沿用宿主默认；服务端不认这个字段时会去掉重试一次。',
      setOpsEffortDefault: '跟随宿主',
      setNotifyMajor: '结构性变更落输入队列（黄档）',
      setNotifyMajorHint: '增删/重排任务时往队列插一条提醒，让模型先对齐板面；纯状态刷新不触发。',
      setSaved: '已保存',
      setFailed: '保存失败',
      setReadOnly: '当前 config 不可写',
      setNoScope: '此宿主未提供设置写入面（configForms），只能从 profile 的 cordis.patch.yml 改配置。',
      setLive: '运行时·可编辑',
      setTopHint: '改完即时落盘，无需重启',
      setLlmBadge: '监控审查',
      setObserverBadge: '监控',
      setApiBadge: '只读',
      setSave: '保存',
      setSaving: '保存中…',
      setReset: '撤销',
      setDirty: '有未保存的改动',
      setApiService: 'service',
      setApiAnchor: 'HTTP',
      setApiSnapshot: '快照',
      setApiStatus: '迷你条状态',
      etaLeft: '预计剩',
      etaOver: '已超预估',
      staleTag: '中断',
      dockNext: '下一步',
      dockPending: '待同步',
      autoOn: 'Agent 更新：开',
      autoOff: 'Agent 更新：关',
      autoWarn: 'Agent 自动更新已关闭；你在主界面发消息时进度板不会自动更新。',
      autoEnable: '开启自动更新',
      autoHint: '关闭后 Agent 不再加载进度工具；手动编辑仍会保存。',
      usageTotal: '本会话用量',
      usageHint: '本会话累计 token 与按 DeepSeek 公开单价估算的人民币费用；高峰/空闲时段按当前北京时间判断，实际以账单为准。',
      usagePeak: '高峰',
      usageIdle: '空闲',
      usageInput: '输入',
      usageCache: '缓存命中',
      usageOutput: '输出',
      sideCompleted: '已完成的任务',
      sideLatest: '最新完成',
      sideDetails: '详情',
      sideCurrentTask: '当前任务',
      sidePending: '待完成',
      lastSync: '同步于',
      syncFailed: '同步失败',
      sideEditable: '可直接修改',
      sideEmptyDone: '还没有完成的任务',
      sideEmptyPending: '没有待完成的任务',
      sideApproachEmpty: '还没有记录实现思路',
      sideProgress: '进度',
      sideDone: '完成',
      sideAllDone: '其他已完成',
    }

    const en = {
      nav: 'Progress board',
      title: 'Progress board',
      bsDesc: 'Linked-task progress board (not better-sidebar task manager)',
      subtitle: 'Edit anything directly; the agent reads only the changed part at its next step.',
      sideRestore: 'Restored from archive v{seq} · rev {revision}, {n} items',
      live: 'Live sync',
      saving: 'Saving…',
      loading: 'Loading progress…',
      noSessionTitle: 'Open a session first',
      noSessionBody: 'The board is stored per session. Open a session from the sidebar and its progress will appear here.',
      emptyTitle: 'The board is empty',
      emptyBody: 'Add a task below, or let the agent create the list with progress_update when work starts.',
      addPlaceholder: 'Add a deliverable task…',
      add: 'Add',
      adding: 'Adding…',
      retry: 'Retry',
      refresh: 'Refresh',
      pending: 'Pending edits',
      saved: 'Saved',
      memoryOnly: 'This run only',
      lastUpdate: 'Updated',
      revision: 'Revision',
      statusTodo: 'Not started',
      statusDoing: 'In progress',
      statusDone: 'Done',
      statusBlocked: 'Needs you',
      doingTitle: 'In progress',
      todoTitle: 'Not started',
      blockedTitle: 'Waiting for you',
      doneTitle: 'Done',
      overall: 'Overall',
      current: 'Current',
      next: 'Next',
      approach: 'Approach',
      approachPh: 'Why this way, current implementation path…',
      note: 'Note',
      addNote: 'Add note',
      hideNote: 'Hide note',
      titlePh: 'Task title',
      currentPh: 'What is happening now',
      nextPh: 'What happens next',
      notePh: 'Assumptions, blockers, context…',
      delete: 'Delete',
      confirmDelete: 'Confirm delete',
      moveUp: 'Move up',
      moveDown: 'Move down',
      agent: 'Agent',
      you: 'You',
      blockedHint: 'These tasks wait for you. The agent should ask an option-based question in chat and resume after your answer.',
      emptyDoing: 'No task is marked in progress.',
      emptyTodo: 'No pending tasks.',
      emptyBlocked: 'Nothing is waiting for you.',
      readError: 'Could not read progress: ',
      saveError: 'Could not save: ',
      storageWarn: 'Progress storage is unavailable; edits live only in this run.',
      footerHint: 'Syncs about every 3 s; edits save when the field loses focus.',
      editHint: 'Title, current, next, and note are directly editable.',
      doneCount: 'done',
      taskCount: 'tasks',
      allDone: 'All done',
      noDoing: 'Nothing is in progress right now.',
      blockedCount: 'waiting for you',
      mirrorTag: 'mirror',
      mirrorHidden: 'hidden',
      mirrorHiddenHint: 'Board items exceed the official todo mirror limit: only the first few are listed, the rest are hidden by status (nothing is lost from the board).',
      mirrorEvicted: 'evicted',
      mirrorEvictedKeep: 'kept on board',
      percent: 'Progress',
      dockHint: 'Open the full progress board',
      dockExpand: 'Expand',
      dockCollapse: 'Collapse',
      dockEdit: 'Edit',
      dockOpenFull: 'Open full board',
      dockAllDone: 'All done',
      // v0.7.0 R2: download sub-bar (read-only, never blocks the tool)
      dlDownload: 'download',
      dlInstall: 'install',
      dlClone: 'clone',
      dlPull: 'pull',
      dlUnnamed: 'unnamed',
      dlBackground: 'bg',
      dlSecUnit: 's',
      dlMinUnit: 'min',
      dlBasisStdout: 'parsed from output',
      dlBasisBoard: 'board percent',
      dlBasisElapsed: 'elapsed only (no real value)',
      dockPause: 'Pause',
      dockResume: 'Resume',
      dockPauseHint: 'Pause this long goal (board goal — separate from the host /goal): stop the live turn now and stop auto-continuing',
      dockResumeHint: 'Resume this long goal (board goal — separate from the host /goal): re-arm and dispatch the next round immediately',
      goalPaused: 'Board goal paused',
      goalBlocked: 'Board goal blocked',
      goalRunning: 'Board goal running',
      goalWhyPreempt: 'a new message from you preempted it — press resume to continue',
      goalWhyNoEdge: 'no idle turn became available in time',
      goalWhyOfficial: 'the host goal is occupying the session',
      goalWhyWatchdog: 'the round driver stalled and stopped itself',
      goalStallDiag: 'waiting on "{why}", rechecking in {sec}s',
      llmTitle: 'Progress assistant LLM (audit/slots/rounds)',
      llmOn: 'Enabled',
      llmOff: 'Disabled: the observer is rule-based (zero LLM cost). When enabled, the assistant manages task slots and produces round suggestions.',
      llmAuto: ', auto-applied',
      llmHint: 'Configure in Settings → Progress board: set mode=registered to reuse a provider/model from Settings → Models (via host, no API key), or mode=direct for a self-hosted OpenAI-compatible endpoint. Triggered only while overdue, at most once per turn. The assistant may add/edit/remove slots and emit round suggestions (advice only); the main model decides.',
      llmSettingsHint: 'Change in Settings',
      // v0.7.0 R3: in-panel "LLM actions" block (writes back here, no new top-level tab)
      opsTitle: 'LLM actions',
      opsHint: 'Let the helper model refine, apply an instruction or ask. Each reply shows a thinking area and an output area, and non-conforming output is rejected and asked again. Results write straight back to this board — no new tab.',
      opsProvider: 'Provider',
      opsModel: 'Model',
      opsQuestion: 'Instruction or question (optional)',
      opsRefine: 'Refine',
      opsMutate: 'Apply',
      opsAsk: 'Ask (read-only)',
      // 0.18.2: clearing done items is deterministic and local (zero LLM calls).
      opsPrune: 'Clear done ({n})',
      opsPruneHint: 'Deterministic local action: clears completed items off the board (doing/todo and plan-open items stay), undoable, no model call.',
      opsPruneDone: 'Cleared {n} done items',
      opsPruneNone: 'No completed items to clear',
      // 0.18.0 R4: tidy card — one-click apply of pendingTidy, undo of the last batch.
      tidyTitle: 'Tidy suggestions',
      tidyApply: 'Tidy {n} items',
      tidyPendingHint: 'The observer derived {n} tidy ops (merge same key / close done twins / add missing plan tasks). Nothing lands until you press the button, and the batch is undoable.',
      tidyAutoHint: 'Auto-tidy is on: suggestions land immediately; the last batch can be undone.',
      tidyUndo: 'Undo tidy',
      tidyUndoHint: 'The last tidy batch can be undone.',
      tidyUndoDone: 'Undid the last tidy batch',
      opsBusy: 'Working…',
      opsNoChanges: 'Nothing to apply',
      opsThink: 'Thinking',
      opsEffort: 'Effort {v}',
      opsDropped: 'Blocked {n} unauthorised removal(s), nothing was written',
      opsUndo: 'Undo this change',
      opsUndoDone: 'This change was undone',
      opsOut: 'Output',
      opsRetried: 'Asked again',
      opsValidOk: 'Board is valid',
      opsValidBad: 'Board has errors',
      opsItemsUnit: 'items',
      opsLocalTag: 'local',
      opsCloudTag: 'cloud',
      opsRouteDowngraded: 'Fell back to chain route N',
      opsPlanGrounded: 'Grounded on plan:',
      opsPlanPending: 'pending listed',
      opsPlanTruncated: '(truncated)',
      opsPlanMiss: 'No plan material this time (named folder missing or plan sync off):',
      opsUnconfigured: 'No model route pinned: none of the three actions will call a model. Add a primary route and fallback rows under Settings → Progress board → LLM actions.',
      setTitle: 'Progress board',
      setLlmGroup: 'Assistant LLM (monitor/audit)',
      setLlmHint: 'Pick "Registered" to reuse a provider/model from Settings → Models (via host llm.stream, no API key), or "Direct" for a self-hosted OpenAI-compatible endpoint. Runs only while the board is overdue, at most once per turn.',
      setObserverGroup: 'Observer (monitoring)',
      setObserverHint: 'How overdue the board must be before nudging/auditing; once auto-sync is off the observer only reminds and never edits current.',
      setApiGroup: 'API (read-only)',
      setApiHint: 'One builder, two planes: in-process service plus HTTP, consumed read-only by compaction plugins.',
      setMode: 'Mode',
      setModeOff: 'Off',
      setModeRegistered: 'Registered provider',
      setModeDirect: 'Direct endpoint',
      setProvider: 'Provider',
      setProviderHint: 'Provider name under Settings → Models (required for registered)',
      setAssistantIncomplete: 'Provider or model is still empty: neither the observer nor the audit will call a model. The form looks configured but nothing runs.',
      setAssistantUnregistered: 'Not registered: Settings → Models has no such provider/model',
      setAssistantCatalogDown: 'Catalog unavailable — manual input',
      setUnregistered: 'unregistered',
      setModel: 'Model',
      setUseRoute: 'Use route-chain primary',
      setAssistantChain: 'Fallback chain',
      setAssistantChainHint: 'Row 1 is the primary route; the rest is the ordered fallback (the next row is only tried after the previous one fails at the transport layer, each with the full timeout). Independent of the model route chain: editing one never touches the other.',
      setAssistantChainPrimary: 'Main',
      setAssistantChainAdd: '+ Add fallback route',
      setAssistantChainClear: 'Clear fallbacks',
      setAssistantChainEmpty: 'Empty chain: only the primary route above is used; a row is stored once both provider and model are set.',
      setAssistantChainMax: 'Chain capped at N rows (primary included)',
      setBaseUrl: 'Endpoint URL',
      setApiKey: 'API key',
      setApiKeyHint: 'Write-only; the snapshot only reports hasApiKey',
      setAuthority: 'Assistant authority',
      setAuthorityBoth: 'Slots + round draft',
      setAuthoritySlots: 'Slots only',
      setAuthorityRounds: 'Round draft only',
      setInterval: 'Min interval (ms)',
      setIntervalHint: 'Minimum gap between two audits, default 90000',
      setTimeoutMs: 'Per-route timeout',
      setTimeoutMsHint: '0 = tiered by provider (local 90s / remote 30s); >0 wins explicitly, floor 2000',
      setEscalateMismatchCount: 'Drift escalation threshold',
      setEscalateMismatchCountHint: 'Escalate to a real board reconcile once missing/done-mismatch items reach this count (0 = off)',
      setStaleMs: 'Stall threshold',
      setStaleMsHint: 'How long the board may stay untouched before it counts as stalled (default 600000)',
      setIdleEndMs: 'Idle end threshold',
      setIdleEndMsHint: 'How long an open turn may stay idle before it is force-ended (default 600000)',
      setFileStaleMs: 'Stale display threshold',
      setFileStaleMsHint: 'How long report/board data may stay untouched before showing as stale (default 120000)',
      setGoalCheckpointSteps: 'Checkpoint step count',
      setGoalCheckpointStepsHint: 'Inside a /progress-goal round, once this many model steps ran (not tool calls) AND a wrap-up signal appeared, prompt for a summary (default 30, 0 = off). Signals: board items done, plan boxes checked, or this round changed its working set (the old material is likely no longer referenced).',
      setGoalCheckpointMode: 'Checkpoint wording',
      setGoalCheckpointModeHint: 'suggest (default) = merely offers "you may wrap up"; require = "wrap up before opening new work"; off = disables the block. The host has turn-stopping hooks; this plugin deliberately does not use them — budget hints only hand the choice back to the model.',
      setGoalCheckpointOff: 'Off',
      setGoalCheckpointSuggest: 'Suggest',
      setGoalCheckpointRequire: 'Require',
      setGoalCheckpointHistoryGate: 'Judge by history usefulness',
      setGoalCheckpointHistoryGateHint: 'On (default): only a changed working set counts as a wrap-up signal, i.e. the historical original text is probably no longer referenced by later steps. Off: strict mode — only board/plan completion or 2x the step count prompts.',
      setSegmentSteps: 'Segment budget (steps)',
      setSegmentStepsHint: 'Static budget sentence written into the round kickoff (default 30 steps, 0 = omit). Steps are model steps, not tool calls: one PTC step may dispatch dozens of tools, so a call-based threshold means different work in the two modes.',
      setGoalAutoSteps: 'Long-turn suggestion (steps)',
      setGoalAutoStepsHint: 'Once a single turn reaches this many steps (default 40; one step = one model step) with no goal and at least N board items in flight, inject one /progress-goal suggestion. A call-based threshold would fire 3x earlier in PTC sessions.',
      setAutoApply: 'Auto-apply slot changes',
      setObserverEnabled: 'Enable observer',
      setObserverDetail: 'Observer detail',
      setObserverDetailHint: 'Lean (default): inject only checklist + one official-todo line + a short overdue nudge; tier flips do not reflow the big block, cheapest in tokens. Full: the 0.10.x detailed block (recent output/actions/errors/assistant draft/narration).',
      setObserverDetailLean: 'Lean',
      setObserverDetailFull: 'Full',
      setMaxIdleSteps: 'Overdue step threshold',
      setMaxIdleMs: 'Overdue time threshold (ms)',
      setHeartbeatMaxMs: 'Heartbeat time cap (ms)',
      setHeartbeatMaxMsHint: 'After the board stays silent this long the observer checks in at least once (default 100000). Smaller = fresher, larger = fewer tokens.',
      setHeartbeatSteps: 'Heartbeat step floor (steps)',
      setHeartbeatStepsHint: 'The observer checks in after this many steps without a board write (default 3), covering fast sessions before the time cap is reached.',
      setAutoSyncCurrent: 'Auto-sync current',
      setAutoSyncThrottleMs: 'Auto-sync min gap (ms)',
      setRefreshMs: 'Observer refresh window (ms)',
      setRefreshMsHint: 'While board revision and sync tier stay the same the block text is reused verbatim inside this window: the host appends one runtime-context snapshot message per text change, so smaller = fresher, larger = cheaper tokens',
      setEmitSalience: 'Salience emit threshold (0-1)',
      setEmitSalienceHint: 'The observer block emits a new snapshot only when a major change is detected (weighted tool-error / assistant-note / download-bucket / action-drift >= this value); otherwise it holds and force-refreshes after a silent ceiling (~5 min). Set 0 to disable the gate (revert to re-render every window).',
      setMaxItems: 'Max checklist items',
      setTodoGroup: 'Official todo sync',
      setTodoHint: 'Mirror the board to the host official todo list after every board change (overwrites the model-written list — enable with care); external edits can be reconciled by the assistant LLM.',
      setTodoSync: 'Sync mode',
      setTodoOff: 'Off (no todo writes)',
      setTodoMirror: 'Mirror only (board → todo)',
      setTodoReconcile: 'Mirror + reconcile',
      setTodoReconcileMs: 'Reconcile min interval (ms)',
      setTodoThrottleMs: 'Mirror debounce (ms)',
      setMaxMirrorItems: 'Mirror item cap',
      setMaxMirrorItemsHint: '0 = follow the per-change cap (50); over-cap is reported as truncated, never silently dropped.',
      setWrapUpCompact: 'Compact on wrap-up',
      setWrapUpCompactHint: 'auto (default) = only on goal wrapUp; on = always; off = never.',
      setTodoWriteNote: 'Write event: agent.session.append(\'todo/write\', { todos }) (read-only)',
      setDlGroup: 'Downloads & step gloss',
      setDlBadge: 'Awareness',
      setDlHint: 'Download awareness stays soft (detect + nudge) and never blocks a tool; switching it off restores the pre-0.7 observer text verbatim.',
      setDlEnabled: 'Enable download awareness',
      setDlSubBar: 'Draw the download sub-bar under the mini bar',
      setDlSubBarHint: 'Off stops emitting the download field in the snapshot. Without a real figure only the striped elapsed state shows — never a fake percentage.',
      setDlBg: 'Badge background downloads',
      setDlTtlMs: 'Download liveness window (ms)',
      setGlossEnabled: 'Plain-language step gloss',
      setGlossNarrate: 'Append one narration-discipline line (▸ action → purpose)',
      setGlossMaxLen: 'Max gloss length (chars)',
      setOpsGroup: 'LLM actions & queue notices',
      setOpsBadge: 'Actions',
      setOpsHint: 'Off collapses the sidebar “LLM actions” block: refine/mutate/ask return 403. The scope is an allowlist — only routes explicitly listed in the chain below may touch the board; with an empty chain all three actions return 403 instead of silently using the main model of the host. The board check runs on every reply, and non-conforming output is rejected and asked again.',
      setOpsEnabled: 'Allow LLM board actions',
      setOpsChain: 'Model route chain',
      setOpsChainHint: 'Row 1 is the primary route; the rest is the ordered fallback chain (each entry gets the full timeout and is only tried after the previous one fails). Saved live, no restart needed.',
      setOpsChainPrimary: 'Main',
      setOpsChainProvider: 'Select provider',
      setOpsChainProviderManual: 'Provider name (manual)',
      setOpsChainModel: 'Select model',
      setOpsChainModelManual: 'Model id (manual)',
      setOpsChainAdd: '+ Add fallback route',
      setOpsChainClear: 'Clear chain',
      setOpsChainMax: 'Chain capped at N rows (primary included)',
      setOpsChainEffective: 'Effective chain (updates after save)',
      setOpsChainUnlisted: 'not registered',
      setOpsChainEmpty: 'Empty chain: none of the three actions will call a model (403).',
      setOpsChainUp: 'Move up',
      setOpsChainDown: 'Move down',
      setOpsChainRemove: 'Remove this row',
      setOpsEffort: 'Reasoning effort',
      setOpsEffortHint: 'Reasoning effort passed to the model. Empty = host default; stripped and retried once when the server rejects it.',
      setOpsEffortDefault: 'Host default',
      setOpsPreferLocal: 'Prefer local candidates',
      setOpsPreferLocalHint: 'Only reorders name-detected local routes to the head of the chain; it never vetoes a route. Off keeps the configured order.',
      setNotifyMajor: 'Route structural changes into the input queue (yellow tier)',
      setNotifyMajorHint: 'Inserts one queue message on add/remove/reorder so the model re-aligns the board; pure status refreshes never trigger it.',
      setSaved: 'Saved',
      setFailed: 'Save failed',
      setReadOnly: 'Current config is not writable',
      setNoScope: 'This host exposes no settings write surface (configForms); edit the profile cordis.patch.yml instead.',
      setLive: 'Runtime editable',
      setTopHint: 'Changes persist immediately, no restart needed',
      setLlmBadge: 'Audit',
      setObserverBadge: 'Monitor',
      setApiBadge: 'Read-only',
      setSave: 'Save',
      setSaving: 'Saving…',
      setReset: 'Discard',
      setDirty: 'Unsaved changes',
      setApiService: 'service',
      setApiAnchor: 'HTTP',
      setApiSnapshot: 'Snapshot',
      setApiStatus: 'Dock status',
      etaLeft: '~',
      etaOver: 'over by',
      staleTag: 'idle',
      dockNext: 'Next',
      dockPending: 'pending',
      autoOn: 'Agent updates: on',
      autoOff: 'Agent updates: off',
      autoWarn: 'Agent auto-update is off; messages sent from the main composer will not refresh the board.',
      autoEnable: 'Turn on auto-update',
      autoHint: 'While off, the agent does not load the progress tool. Manual edits are still saved.',
      usageTotal: 'Session usage',
      usageHint: 'Cumulative session tokens and an RMB estimate at DeepSeek list prices; peak/idle is based on the current Beijing time. The bill is authoritative.',
      usagePeak: 'peak',
      usageIdle: 'idle',
      usageInput: 'input',
      usageCache: 'cache hit',
      usageOutput: 'output',
      sideCompleted: 'Completed',
      sideLatest: 'Latest completed',
      sideDetails: 'Details',
      sideCurrentTask: 'Current task',
      sidePending: 'Pending',
      lastSync: 'Synced',
      syncFailed: 'Sync failed',
      sideEditable: 'Editable',
      sideEmptyDone: 'Nothing completed yet',
      sideEmptyPending: 'Nothing pending',
      sideApproachEmpty: 'No approach recorded yet',
      sideProgress: 'Progress',
      sideDone: 'Done',
      sideAllDone: 'Other completed',
    }

    const STATUS_KEYS = ['todo', 'doing', 'done', 'blocked']
    const STATUS_LABEL = {
      todo: 'statusTodo',
      doing: 'statusDoing',
      done: 'statusDone',
      blocked: 'statusBlocked',
    }

    const CSS = `
      .pb-root {
        box-sizing: border-box;
        height: 100%;
        min-height: 100%;
        overflow: auto;
        padding: 28px 32px 56px;
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-bg-base);
        font-family: inherit;
        font-size: 14px;
        line-height: 1.5;
      }
      .pb-inner { width: 100%; max-width: 1040px; margin: 0 auto; }
      .pb-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; margin-bottom: 22px; }
      .pb-title { margin: 0; font-size: 22px; line-height: 1.25; font-weight: 650; letter-spacing: -.01em; }
      .pb-sub { margin: 6px 0 0; max-width: 680px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .pb-head-right { display: flex; align-items: center; gap: 10px; flex: none; padding-top: 3px; }
      .pb-usage {
        display: flex; align-items: center; gap: 6px; min-width: 0;
        color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4;
      }
      .pb-usage b { color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .pb-usage-label { color: var(--dsw-alias-label-tertiary); }
      .pb-usage-cost { color: var(--dsw-alias-brand-primary); font-weight: 600; font-variant-numeric: tabular-nums; }
      .pb-usage-inline {
        flex: none; padding: 3px 8px; border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 999px; background: var(--dsw-alias-bg-layer-1);
      }
      /* v0.6.3：负上边距会把用量条顶进上方黄色提示卡的下边框（截图实测 0 间距）。 */
      .pb-side > .pb-usage {
        margin: 0 0 12px; padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l1);
        border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1);
      }
      .pb-live { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
      .pb-dot { width: 7px; height: 7px; border-radius: 999px; background: var(--dsw-alias-state-success-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); }
      .pb-saving { color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .pb-btn {
        appearance: none; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        padding: 5px 10px; font: inherit; font-size: 12px; line-height: 1.4; cursor: pointer;
      }
      .pb-btn:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); }
      .pb-btn:disabled { opacity: .42; cursor: not-allowed; }
      /* 主色实心按钮的文字必须用宿主 on-color 令牌：--dsw-alias-bg-base 是「页面底色」语义，
         玻璃/壁纸皮肤会把它设成 transparent，当前景色用就等于透明字（maid-atelier 实测）。 */
      .pb-btn-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-on-color, #fff); font-weight: 600; }
      .pb-btn-danger { color: var(--dsw-alias-state-error-primary); }
      .pb-icon-btn { min-width: 28px; padding: 4px 7px; }
      .pb-overview {
        position: relative; border: 1px solid var(--dsw-alias-border-l1); border-radius: 14px;
        background: var(--dsw-alias-bg-layer-1); padding: 18px 20px; margin-bottom: 22px;
      }
      .pb-overview-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; }
      .pb-big { font-size: 34px; line-height: 1; font-weight: 680; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
      .pb-big small { margin-left: 3px; font-size: 15px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
      .pb-counts { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
      .pb-chip { display: inline-flex; align-items: center; gap: 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); padding: 3px 9px; color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
      .pb-chip strong { color: var(--dsw-alias-label-primary); font-weight: 600; font-variant-numeric: tabular-nums; }
      .pb-bar { height: 8px; margin: 15px 0 0; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
      .pb-bar > i { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); transition: width .25s ease; }
      .pb-focus { display: flex; align-items: center; gap: 9px; margin-top: 13px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .pb-focus b { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .pb-badge-pending { display: inline-flex; align-items: center; border-radius: 999px; padding: 3px 8px; font-size: 11px; color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); }
      .pb-warn {
        margin: 0 0 18px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l1));
        border-radius: 10px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, var(--dsw-alias-bg-layer-1));
        padding: 10px 12px; color: var(--dsw-alias-label-primary); font-size: 12px;
      }
      .pb-warn-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1)); }
      .pb-section { margin-top: 22px; }
      .pb-section-head { display: flex; align-items: baseline; gap: 9px; margin: 0 0 9px; }
      .pb-section-title { margin: 0; font-size: 13px; font-weight: 650; letter-spacing: .01em; }
      .pb-section-count { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
      .pb-list { display: flex; flex-direction: column; gap: 8px; }
      .pb-item {
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 11px;
        background: var(--dsw-alias-bg-layer-1); padding: 11px 13px 10px;
      }
      .pb-item.pb-doing { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, var(--dsw-alias-border-l1)); }
      .pb-item.pb-blocked { border-left: 3px solid var(--dsw-alias-state-warn-primary); }
      .pb-item.pb-done { opacity: .72; }
      .pb-item-head { display: grid; grid-template-columns: 98px minmax(0, 1fr) 70px auto; align-items: center; gap: 8px; }
      .pb-status {
        width: 100%; appearance: none; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        padding: 5px 7px; font: inherit; font-size: 12px; line-height: 1.35;
      }
      .pb-status:focus, .pb-input:focus, .pb-note:focus, .pb-percent input:focus { outline: none; border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
      .pb-status.pb-s-doing { color: var(--dsw-alias-brand-primary); font-weight: 600; }
      .pb-status.pb-s-done { color: var(--dsw-alias-state-success-primary); }
      .pb-status.pb-s-blocked { color: var(--dsw-alias-state-warn-primary); }
      .pb-input {
        box-sizing: border-box; width: 100%; min-width: 0; border: 1px solid transparent; border-radius: 7px;
        background: transparent; color: var(--dsw-alias-label-primary); padding: 5px 7px; font: inherit; line-height: 1.4;
      }
      .pb-input:hover { border-color: var(--dsw-alias-border-l1); }
      .pb-input.pb-title-input { font-weight: 600; }
      .pb-input::placeholder, .pb-note::placeholder { color: var(--dsw-alias-label-secondary); opacity: .72; }
      .pb-percent { display: flex; align-items: center; justify-content: flex-end; gap: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .pb-percent input {
        width: 44px; box-sizing: border-box; border: 1px solid transparent; border-radius: 6px;
        background: transparent; color: var(--dsw-alias-label-primary); padding: 3px 2px; font: inherit; font-size: 12px; text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .pb-percent input:hover { border-color: var(--dsw-alias-border-l1); }
      .pb-actions { display: flex; align-items: center; gap: 2px; opacity: .55; transition: opacity .15s; }
      .pb-item:hover .pb-actions, .pb-actions:focus-within { opacity: 1; }
      .pb-subgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 12px; margin: 5px 0 0 98px; }
      .pb-field-label { display: block; margin: 0 0 1px; color: var(--dsw-alias-label-secondary); font-size: 10px; letter-spacing: .03em; text-transform: uppercase; }
      .pb-approach {
        box-sizing: border-box; width: calc(100% - 98px); min-height: 38px; resize: vertical;
        margin: 6px 0 0 98px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        padding: 6px 8px; font: inherit; font-size: 12px; line-height: 1.45;
      }
      .pb-approach-label { margin: 7px 0 0 98px; }
      .pb-note {
        box-sizing: border-box; width: calc(100% - 98px); min-height: 44px; resize: vertical;
        margin: 6px 0 0 98px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        padding: 6px 8px; font: inherit; font-size: 12px; line-height: 1.45;
      }
      .pb-meta { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 7px 0 0 98px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .pb-meta-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .pb-by { border-radius: 999px; background: var(--dsw-alias-bg-layer-2); padding: 1px 6px; }
      .pb-note-toggle { border: 0; background: transparent; color: var(--dsw-alias-label-secondary); padding: 1px 0; font: inherit; font-size: 11px; cursor: pointer; }
      .pb-note-toggle:hover { color: var(--dsw-alias-label-primary); }
      .pb-empty { border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; padding: 22px 18px; text-align: center; background: var(--dsw-alias-bg-layer-1); }
      .pb-empty h2 { margin: 0 0 5px; font-size: 15px; }
      .pb-empty p { margin: 0 auto; max-width: 540px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .pb-add { display: flex; gap: 8px; margin-top: 20px; }
      .pb-add .pb-input { flex: 1; min-width: 0; border-color: var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); padding: 9px 11px; }
      .pb-add .pb-btn { flex: none; white-space: nowrap; padding: 8px 14px; font-size: 13px; }
      .pb-done-box { margin-top: 22px; }
      .pb-done-box > summary { cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 12px; padding: 4px 0; user-select: none; }
      .pb-done-box > summary:hover { color: var(--dsw-alias-label-primary); }
      .pb-done-box .pb-list { margin-top: 8px; }
      .pb-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-top: 26px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .pb-footer span { white-space: nowrap; }
      .pb-sep { opacity: .45; }
      .pb-blocked-hint { margin: 0 0 8px; color: var(--dsw-alias-state-warn-primary); font-size: 12px; }
      /* v0.6.3：提示卡下边距 12，与用量条上边距 0 成对——相邻块最小间距 >= 8px，且不出现负 margin。 */
      .pb-llm { margin: 10px 0 12px; padding: 10px 12px; border: 1px solid rgba(217,119,6,.35); border-left: 3px solid #d97706; border-radius: 8px; background: rgba(217,119,6,.06); }
      .pb-llm-off { opacity: .92; }
      .pb-llm-title { font-size: 12px; font-weight: 650; }
      .pb-llm-line { margin-top: 4px; font-size: 12px; line-height: 1.5; }
      .pb-llm-hint { margin-top: 4px; font-size: 11px; line-height: 1.5; opacity: .75; }
      .pb-set { display: grid; gap: 14px; font-size: 12px; }
      .pb-set-group { display: grid; gap: 8px; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; }
      .pb-set-group-title { font-size: 13px; font-weight: 650; }
      .pb-set-group-hint { font-size: 11px; line-height: 1.5; opacity: .68; }
      .pb-set-row { display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 4px 12px; align-items: center; }
      .pb-set-label { opacity: .85; }
      .pb-set-control { min-width: 0; display: flex; gap: 6px; align-items: center; }
      .pb-set-control > input[type="text"], .pb-set-control > input[type="password"], .pb-set-control > input[type="number"], .pb-set-control > select { flex: 1; min-width: 0; padding: 5px 8px; font: inherit; font-size: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; background: transparent; color: inherit; }
      .pb-set-control > input[type="checkbox"] { width: 15px; height: 15px; }
      .pb-set-hint { grid-column: 2; font-size: 11px; line-height: 1.5; opacity: .65; }
      .pb-set-banner { padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(217,119,6,.35); background: rgba(217,119,6,.08); font-size: 12px; line-height: 1.5; }
      .pb-set-status { font-size: 12px; opacity: .75; }
      .pb-set-api { display: grid; gap: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; opacity: .85; word-break: break-all; }
      .pb-set-api b { font-weight: 600; opacity: .8; margin-right: 6px; }
      .pb-header-btn {
        display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px;
        border: 1px solid transparent; border-radius: 6px; background: transparent;
        color: var(--dsw-alias-label-secondary); cursor: pointer; padding: 0;
      }
      .pb-header-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .pb-dock-wrap { display: flex; justify-content: center; width: 100%; }
      .pb-dock {
        box-sizing: border-box; width: calc(100% + var(--dsh-composer-dock-inset, 8px) + var(--dsh-composer-dock-inset, 8px) + var(--dsh-composer-dock-inset, 8px) + var(--dsh-composer-dock-inset, 8px));
        max-width: var(--dsh-composer-card-max-width, none);
        flex: none;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 7px 9px;
        color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 12px;
      }
      .pb-dock-row { display: flex; align-items: center; gap: 9px; }
      .pb-dock-main {
        flex: 1; min-width: 0; display: flex; align-items: center; gap: 9px;
        border: 0; background: transparent; color: inherit; font: inherit; padding: 0;
        cursor: pointer; text-align: left;
      }
      .pb-dock-main:hover .pb-dock-title { color: var(--dsw-alias-brand-primary); }
      .pb-dock-percent { flex: none; min-width: 34px; font-size: 13px; font-weight: 650; font-variant-numeric: tabular-nums; }
      .pb-dock-bar { flex: none; width: 64px; height: 5px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
      .pb-dock-bar > i { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); transition: width .25s ease; }
      .pb-dock-body { flex: 1; min-width: 0; line-height: 1.3; }
      .pb-dock-title { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; font-weight: 600; transition: color .15s; }
      .pb-dock-sub { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; margin-top: 1px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .pb-dock-goal-diag { display: block; padding: 0 10px 6px; color: var(--dsw-alias-label-secondary); font-size: 10px; opacity: 0.75; }
      .pb-dock-actions { flex: none; display: flex; align-items: center; gap: 4px; }
      .pb-dock-btn {
        appearance: none; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-secondary);
        padding: 2px 7px; font: inherit; font-size: 11px; line-height: 1.4; cursor: pointer;
      }
      .pb-dock-btn:hover { border-color: var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); }
      .pb-dock-btn:disabled { opacity: .45; cursor: not-allowed; }
      /* 板关闭时的「启用」出口：唯一强调色落在这里，其余动作保持中性灰。 */
      .pb-dock-enable { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); font-weight: 600; }
      .pb-dock-enable:hover { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-on-color, #fff); background: var(--dsw-alias-brand-primary); }
      /* 目标暂停/继续：唯一强调色落在这里，其余动作保持中性灰。 */
      .pb-dock-goal { font-weight: 600; }
      .pb-dock-goal-pause { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
      .pb-dock-goal-resume { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-on-color, #fff); }
      .pb-dock-goal-resume:hover { color: var(--dsw-alias-label-on-color, #fff); filter: brightness(1.06); }
      .pb-dock-expanded {
        display: flex; flex-direction: column; gap: 3px; margin-top: 7px; padding-top: 7px;
        border-top: 1px solid var(--dsw-alias-border-l1); max-height: 180px; overflow: auto;
      }
      .pb-dock-item { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 3px 1px; }
      .pb-dock-dot { flex: none; width: 6px; height: 6px; border-radius: 999px; background: var(--dsw-alias-state-idle-primary); }
      .pb-dock-dot.doing { background: var(--dsw-alias-brand-primary); }
      .pb-dock-dot.done { background: var(--dsw-alias-state-success-primary); }
      .pb-dock-dot.blocked { background: var(--dsw-alias-state-warn-primary); }
      .pb-dock-item-title { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; }
      .pb-dock-item-meta { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; font-variant-numeric: tabular-nums; }
      .pb-dock-more { border: 0; background: transparent; color: var(--dsw-alias-brand-primary); padding: 4px 1px; font: inherit; font-size: 11px; text-align: left; cursor: pointer; }
      /* v0.7.0 R2：下载子进度条（主条下方单独一行）。有真值才画宽度，没真值只画条纹——
         宁可显示「不知道多少」，也不拿随机数冒充百分比。颜色全走 --dsw-alias-* 令牌。 */
      .pb-dock-dl {
        display: flex; align-items: center; gap: 7px; margin: 3px 0 0 43px;
        color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.3;
      }
      .pb-dock-dl-ico { flex: none; color: var(--dsw-alias-brand-primary); }
      .pb-dock-dl-bar {
        flex: none; width: 64px; height: 4px; border-radius: 999px; overflow: hidden;
        background: var(--dsw-alias-bg-layer-2);
      }
      .pb-dock-dl-bar > i { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); transition: width .25s ease; }
      .pb-dock-dl-bar.indeterminate > i {
        width: 200%; background-image: repeating-linear-gradient(115deg, var(--dsw-alias-brand-primary) 0 5px, color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent) 5px 10px);
        animation: pb-dock-dl-slide 1.2s linear infinite;
      }
      @keyframes pb-dock-dl-slide { from { transform: translateX(-50%) } to { transform: translateX(0) } }
      @media (prefers-reduced-motion: reduce) { .pb-dock-dl-bar.indeterminate > i { animation: none } }
      .pb-dock-dl-pct { flex: none; min-width: 30px; font-variant-numeric: tabular-nums; }
      .pb-dock-dl-name { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .pb-dock-dl-time { flex: none; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-variant-numeric: tabular-nums; }
      /* 后台徽标：与「长时间无输出」同档（warn 色），不起新色板 */
      .pb-badge-bg {
        flex: none; padding: 0 4px; border-radius: 4px; font-size: 10px;
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l1));
        color: var(--dsw-alias-state-warn-primary);
      }
      .pb-side {
        box-sizing: border-box; height: 100%; overflow: auto; padding: 14px 14px 28px;
        color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base);
        font-family: inherit; font-size: 13px; line-height: 1.45;
      }
      .pb-side-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .pb-side-head-actions { display: flex; align-items: center; gap: 4px; flex: none; flex-wrap: wrap; justify-content: flex-end; }
      .pb-side-title { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -.01em; }
      /* 副标题单独占满整行：窄栏里不再被右侧按钮挤成竖排，而是用到按钮下方的空白铺开 */
      .pb-side-sub { margin: 5px 0 14px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; max-width: none; }
      /* 镜像截断提示：比副标题更弱一档，且不额外占上下留白（紧跟副标题）。 */
      .pb-side-mirror { margin-top: -10px; color: var(--dsw-alias-label-tertiary); font-size: 11px; }
      /* v0.6.2：接续板来源行（只在 snapshot.restoredFrom 存在时渲染） */
      .pb-side-restore {
        margin: 0 0 12px; padding: 6px 9px; border: 1px dashed var(--dsw-alias-border-l1);
        border-radius: 7px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.45;
      }
      .pb-side > .pb-llm + .pb-side-error { margin-top: 12px; }
      .pb-side-section { margin-top: 15px; }
      .pb-side-label { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; color: var(--dsw-alias-label-secondary); font-size: 10px; letter-spacing: .04em; text-transform: uppercase; }
      .pb-side-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); padding: 9px 10px; }
      .pb-side-card + .pb-side-card { margin-top: 6px; }
      .pb-side-done-card { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 32%, var(--dsw-alias-border-l1)); }
      .pb-side-check { color: var(--dsw-alias-state-success-primary); font-weight: 700; }
      .pb-side-done-title { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; font-weight: 600; }
      .pb-side-meta { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; font-variant-numeric: tabular-nums; }
      .pb-side-note { margin: 5px 0 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
      .pb-side-bar { height: 5px; margin-top: 7px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
      .pb-side-bar > i { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); transition: width .25s ease; }
      .pb-side-task-head { display: flex; align-items: center; gap: 5px; }
      .pb-side-task-head .pb-status { flex: none; width: 88px; }
      .pb-side-task-head .pb-input { flex: 1; font-weight: 600; }
      .pb-side-task-head .pb-percent { flex: none; }
      .pb-side-field { display: block; margin-top: 6px; }
      .pb-side-field .pb-field-label { margin-bottom: 2px; }
      .pb-side-input, .pb-side-textarea {
        box-sizing: border-box; width: 100%; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        padding: 5px 7px; font: inherit; font-size: 12px; line-height: 1.45;
      }
      .pb-side-textarea { min-height: 48px; resize: vertical; }
      .pb-side-input:focus, .pb-side-textarea:focus { outline: none; border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
      .pb-side-done-all { margin-top: 6px; }
      .pb-side-done-all > summary { cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 11px; padding: 4px 0; user-select: none; }
      .pb-side-done-all > summary:hover { color: var(--dsw-alias-label-primary); }
      .pb-side-done-item { border-top: 1px solid var(--dsw-alias-border-l1); padding: 5px 0; }
      .pb-side-done-item > summary { display: flex; align-items: center; gap: 6px; cursor: pointer; list-style: none; }
      .pb-side-done-item > summary::-webkit-details-marker { display: none; }
      .pb-side-done-item .pb-side-done-title { font-weight: 500; font-size: 11px; }
      .pb-side-done-item .pb-side-detail-line, .pb-side-done-item .pb-side-note { margin-left: 12px; }
      .pb-side-detail-line { margin-top: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
      .pb-side-detail-line b { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .pb-side-empty { border: 1px dashed var(--dsw-alias-border-l2); border-radius: 9px; padding: 12px 10px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      /* v0.7.0 R3：侧边栏 LLM 操作小块——复用面板色板，不起新令牌、不硬编颜色 */
      .pb-ops { margin-top: 18px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 9px 10px 10px; }
      .pb-ops-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
      .pb-ops-title { color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; }
      .pb-ops-hint { color: var(--dsw-alias-label-secondary); font-size: 10px; }
      .pb-ops-row { display: flex; gap: 6px; }
      .pb-ops-field { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
      .pb-ops-field > span { color: var(--dsw-alias-label-secondary); font-size: 10px; letter-spacing: .04em; text-transform: uppercase; }
      .pb-ops-select { width: 100%; min-width: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); padding: 5px 7px; font: inherit; font-size: 11px; }
      .pb-ops-input { margin-top: 6px; width: 100%; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); padding: 6px 8px; font: inherit; font-size: 11px; }
      .pb-ops-btns { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
      .pb-ops-btns .pb-btn { flex: 1 1 auto; padding: 5px 8px; font-size: 11px; white-space: nowrap; }
      .pb-ops-out { margin-top: 7px; border-left: 2px solid var(--dsw-alias-brand-primary); padding: 2px 0 2px 7px; color: var(--dsw-alias-label-secondary); font-size: 11px; white-space: pre-wrap; word-break: break-word; }
      .pb-ops-out.bad { border-left-color: var(--dsw-alias-state-error-primary); }
      .pb-ops-out.warn { border-left-color: var(--dsw-alias-state-warn-primary); }
      .pb-ops-think { margin-top: 7px; border-left: 2px solid var(--dsw-alias-border-l2); padding: 2px 0 2px 7px; }
      .pb-ops-note { margin-top: 2px; border-left: 2px solid var(--dsw-alias-state-warn-primary); padding: 2px 0 2px 7px; color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 1.45; }
      .pb-ops-think-body { color: var(--dsw-alias-label-tertiary); font-size: 10px; white-space: pre-wrap; word-break: break-word; }
      .pb-ops-tidy { margin-top: 8px; border-top: 1px dashed var(--dsw-alias-border-l1); padding-top: 6px; }
      .pb-ops-tidy-line { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 1.45; margin-bottom: 5px; }
      .pb-ops-area-label { display: block; color: var(--dsw-alias-label-tertiary); font-size: 9px; letter-spacing: .06em; text-transform: uppercase; margin-bottom: 2px; }
      @media (max-width: 760px) { .pb-ops-hint { display: none; } }
      @media (max-width: 520px) { .pb-ops-row { flex-direction: column; } }
      .pb-side-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 16px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .pb-side-link { border: 0; background: transparent; color: var(--dsw-alias-brand-primary); padding: 0; font: inherit; font-size: 11px; cursor: pointer; }
      .pb-side-error { margin-bottom: 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l1)); border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1)); padding: 7px 8px; color: var(--dsw-alias-label-primary); font-size: 11px; }
      .pb-loading { padding: 46px 0; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 13px; }
      @media (max-width: 760px) {
        .pb-dock-bar { display: none; }
        .pb-dock-sub { max-width: 42vw; }
        .pb-dock-dl { margin-left: 0; }
        .pb-dock-dl-name { max-width: 26vw; }
        .pb-dock-dl-time { display: none; }
        .pb-root { padding: 20px 16px 44px; }
        .pb-head { flex-direction: column; gap: 10px; }
        .pb-overview-top { align-items: flex-start; flex-direction: column; gap: 10px; }
        .pb-counts { justify-content: flex-start; }
        .pb-item-head { grid-template-columns: 92px minmax(0, 1fr) 64px; }
        .pb-actions { grid-column: 1 / -1; justify-content: flex-end; }
        .pb-subgrid { grid-template-columns: 1fr; margin-left: 0; }
        .pb-approach { width: 100%; margin-left: 0; }
        .pb-approach-label { margin-left: 0; }
        .pb-note { width: 100%; margin-left: 0; }
        .pb-meta { margin-left: 0; }
        .pb-side { padding: 12px 10px 24px; }
        .pb-side-task-head { flex-wrap: wrap; }
        .pb-side-task-head .pb-status { width: 100%; }
      }
      /* 极窄（手机抽屉宽度）：子条整行收起，不给主条添高度 */
      @media (max-width: 520px) {
        .pb-dock-dl { display: none; }
      }
    `

    function makeT(props) {
      return (key) => {
        try {
          const value = props.t ? props.t(key) : undefined
          if (typeof value === 'string' && value) return value
        } catch (_error) {
          // Fall through to the built-in Chinese dictionary.
        }
        return zh[key] || key
      }
    }

    function statusLabel(t, status) {
      return t(STATUS_LABEL[status] || status)
    }

    function errorText(error) {
      return error instanceof Error ? error.message : String(error)
    }

    async function postChanges(sessionId, expectedRevision, changes) {
      const response = await fetch(`${API}/action`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, expectedRevision, changes }),
      })
      const body = await response.json().catch(() => null)
      return { response, body }
    }

    async function setPanelActive(sessionId, active, source = 'panel') {
      try {
        const response = await fetch(`${API}/active`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, active, source }),
        })
        return await response.json().catch(() => null)
      } catch (_error) {
        // The board still works; only automatic Agent updates are unavailable.
        return null
      }
    }

    /** Persist "the agent should keep this board up to date" for one session. */
    async function setAgentEnabled(sessionId, enabled) {
      const body = await setPanelActive(sessionId, enabled, 'user')
      return body && body.ok === true ? body : null
    }

    /** 浮窗/面板的目标控制面：pause | resume | status（宿主 /progress-union/goal）。 */
    async function controlGoal(sessionId, action) {
      try {
        const response = await fetch(`${API}/goal`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, action }),
        })
        const body = await response.json().catch(() => null)
        return body && body.ok === true ? body : null
      } catch (_error) {
        // The board still works; only the goal control is unavailable.
        return null
      }
    }

    function ProgressNavIcon({ size = 20 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', {
          d: 'M4 7.2h8.2M4 12h11.2M4 16.8h6.2',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
        }),
        h('circle', { cx: 18.1, cy: 7.2, r: 2.25, stroke: 'currentColor', strokeWidth: 1.7 }),
        h('path', {
          d: 'M17.2 7.2l.7.7 1.4-1.5',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 18.1, cy: 16.8, r: 2.25, stroke: 'currentColor', strokeWidth: 1.7 }),
      )
    }

    /*
     * 内联兜底：.pb-header-btn 的样式来自插件 CSS，而这段 CSS 只在面板挂载时
     * 才进 DOM。头部按钮比面板先出现，没有兜底就会露出浏览器默认按钮
     * （浅底 + 边框 = 深色头部上的反色块）。这里把「不依赖样式表」的那层
     * 关键外壳写成内联 style 兜底；全局注入（ensureUnionBoardStyle）是主路径，
     * 两端任一到位都不会再露出默认按钮。
     */
    const HEADER_BTN_FALLBACK = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: 28,
      height: 28,
      padding: 0,
      border: '1px solid transparent',
      borderRadius: 6,
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary, currentColor)',
      cursor: 'pointer',
      lineHeight: 1,
      boxShadow: 'none',
      appearance: 'none',
      WebkitAppearance: 'none',
      font: 'inherit',
    }

    function ProgressHeaderButtonInner(props) {
      const t = makeT(props)
      // 内联样式优先级高于样式表，hover 变色只能自己管：样式表没到场也要有反馈。
      const [hovered, setHovered] = useState(false)
      const style = hovered
        ? {
            ...HEADER_BTN_FALLBACK,
            background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.16))',
            color: 'var(--dsw-alias-label-primary, currentColor)',
          }
        : HEADER_BTN_FALLBACK
      return h(
        'button',
        {
          type: 'button',
          className: 'pb-header-btn',
          style,
          title: t('nav'),
          'aria-label': t('nav'),
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          onClick: () => {
            try {
              // 快捷入口是开关：板已经在右栏展开时先收起，其余情况才打开。
              // togglePanel 缺失时退回旧行为（只打开），入口不因此变哑。
              const activate = props.togglePanel || props.openPanel
              activate?.()
            } catch (_error) {
              // The mini bar and sidebar remain available.
            }
          },
        },
        h(ProgressNavIcon, { size: 17 }),
      )
    }

    /*
     * 渲染期兜底：宿主的 utilities 是一行内联渲染的列表，本组件若在渲染中抛错
     * 会连带整排图标一起消失。错误边界把异常挡在入口内部（失败就渲染空），
     * 最坏表现是「这一枚不出现」，而不是「一排都不出现」。
     */
    class HeaderEntryBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch(error) {
        console.warn('[progress-union] header entry render failed', error)
      }

      render() {
        return this.state.failed ? null : this.props.children
      }
    }

    function ProgressHeaderButton(props) {
      return h(HeaderEntryBoundary, null, h(ProgressHeaderButtonInner, props))
    }

    function EditableText({ value, placeholder, onCommit, multiline, className, disabled, ariaLabel }) {
      const [draft, setDraft] = useState(value || '')
      const [focused, setFocused] = useState(false)
      useEffect(() => {
        if (!focused) setDraft(value || '')
      }, [value, focused])

      const commit = () => {
        setFocused(false)
        const next = draft.trim()
        setDraft(next)
        if (next !== (value || '')) onCommit(next)
      }

      const shared = {
        value: draft,
        placeholder,
        disabled,
        className,
        'aria-label': ariaLabel || placeholder,
        onFocus: () => setFocused(true),
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
      }

      if (multiline) {
        return h('textarea', {
          ...shared,
          rows: 2,
          onKeyDown: (event) => {
            if (event.key === 'Escape') {
              setDraft(value || '')
              event.currentTarget.blur()
            }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              event.currentTarget.blur()
            }
          },
        })
      }

      return h('input', {
        ...shared,
        type: 'text',
        onKeyDown: (event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
          if (event.key === 'Escape') {
            setDraft(value || '')
            event.currentTarget.blur()
          }
        },
      })
    }

    function PercentEditor({ value, onCommit, disabled, label }) {
      const [draft, setDraft] = useState(String(value))
      const [focused, setFocused] = useState(false)
      useEffect(() => {
        if (!focused) setDraft(String(value))
      }, [value, focused])

      const commit = () => {
        setFocused(false)
        const number = Number(draft)
        if (!Number.isFinite(number)) {
          setDraft(String(value))
          return
        }
        const next = Math.max(0, Math.min(100, Math.round(number)))
        setDraft(String(next))
        if (next !== value) onCommit(next)
      }

      return h(
        'label',
        { className: 'pb-percent', title: label },
        h('input', {
          type: 'number',
          min: 0,
          max: 100,
          step: 1,
          value: draft,
          disabled,
          'aria-label': label,
          onFocus: () => setFocused(true),
          onChange: (event) => setDraft(event.target.value),
          onBlur: commit,
          onKeyDown: (event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            }
          },
        }),
        h('span', null, '%'),
      )
    }

    function ItemCard({ item, t, disabled, canMoveUp, canMoveDown, onPatch, onRemove, onMove }) {
      const [showNote, setShowNote] = useState(Boolean(item.note))
      const [confirmDelete, setConfirmDelete] = useState(false)
      useEffect(() => {
        if (item.note) setShowNote(true)
      }, [item.note])
      useEffect(() => {
        setConfirmDelete(false)
      }, [item.status, item.title])

      return h(
        'article',
        { className: `pb-item pb-${item.status}` },
        h(
          'div',
          { className: 'pb-item-head' },
          h(
            'select',
            {
              className: `pb-status pb-s-${item.status}`,
              value: item.status,
              disabled,
              'aria-label': t('statusTodo'),
              onChange: (event) => onPatch({ status: event.target.value }),
            },
            STATUS_KEYS.map((status) =>
              h('option', { key: status, value: status }, statusLabel(t, status)),
            ),
          ),
          h(EditableText, {
            value: item.title,
            placeholder: t('titlePh'),
            disabled,
            className: 'pb-input pb-title-input',
            ariaLabel: t('titlePh'),
            onCommit: (value) => onPatch({ title: value }),
          }),
          h(PercentEditor, {
            value: item.percent,
            disabled,
            label: t('percent'),
            onCommit: (value) => onPatch({ percent: value }),
          }),
          h(
            'div',
            { className: 'pb-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'pb-btn pb-icon-btn',
                title: t('moveUp'),
                'aria-label': t('moveUp'),
                disabled: disabled || !canMoveUp,
                onClick: () => onMove(-1),
              },
              '↑',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'pb-btn pb-icon-btn',
                title: t('moveDown'),
                'aria-label': t('moveDown'),
                disabled: disabled || !canMoveDown,
                onClick: () => onMove(1),
              },
              '↓',
            ),
            h(
              'button',
              {
                type: 'button',
                className: `pb-btn pb-icon-btn ${confirmDelete ? 'pb-btn-danger' : ''}`,
                title: confirmDelete ? t('confirmDelete') : t('delete'),
                'aria-label': confirmDelete ? t('confirmDelete') : t('delete'),
                disabled,
                onClick: () => {
                  if (confirmDelete) {
                    setConfirmDelete(false)
                    onRemove()
                  } else {
                    setConfirmDelete(true)
                  }
                },
              },
              confirmDelete ? '!' : '×',
            ),
          ),
        ),
        h(
          'div',
          { className: 'pb-subgrid' },
          h(
            'label',
            null,
            h('span', { className: 'pb-field-label' }, t('current')),
            h(EditableText, {
              value: item.current,
              placeholder: t('currentPh'),
              disabled,
              className: 'pb-input',
              ariaLabel: t('current'),
              onCommit: (value) => onPatch({ current: value }),
            }),
          ),
          h(
            'label',
            null,
            h('span', { className: 'pb-field-label' }, t('next')),
            h(EditableText, {
              value: item.next,
              placeholder: t('nextPh'),
              disabled,
              className: 'pb-input',
              ariaLabel: t('next'),
              onCommit: (value) => onPatch({ next: value }),
            }),
          ),
        ),
        h(
          'label',
          { className: 'pb-approach-label' },
          h('span', { className: 'pb-field-label' }, t('approach')),
          h(EditableText, {
            value: item.approach || '',
            placeholder: t('approachPh'),
            disabled,
            multiline: true,
            className: 'pb-approach',
            ariaLabel: t('approach'),
            onCommit: (value) => onPatch({ approach: value }),
          }),
        ),
        showNote
          ? h(EditableText, {
              value: item.note,
              placeholder: t('notePh'),
              disabled,
              multiline: true,
              className: 'pb-note',
              ariaLabel: t('note'),
              onCommit: (value) => onPatch({ note: value }),
            })
          : null,
        h(
          'div',
          { className: 'pb-meta' },
          h(
            'div',
            { className: 'pb-meta-left' },
            h('span', { className: 'pb-by' }, item.updatedBy === 'user' ? t('you') : t('agent')),
            h('span', null, new Date(item.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
            h(
              'button',
              {
                type: 'button',
                className: 'pb-note-toggle',
                onClick: () => setShowNote((visible) => !visible),
              },
              showNote ? t('hideNote') : t('addNote'),
            ),
          ),
          h('span', null, `${item.percent}%`),
        ),
      )
    }

    function AddTask({ t, disabled, onAdd }) {
      const [title, setTitle] = useState('')
      const [adding, setAdding] = useState(false)

      const submit = async (event) => {
        event.preventDefault()
        const next = title.trim()
        if (!next || adding) return
        setAdding(true)
        try {
          const ok = await onAdd(next)
          if (ok) setTitle('')
        } finally {
          setAdding(false)
        }
      }

      return h(
        'form',
        { className: 'pb-add', onSubmit: submit },
        h('input', {
          className: 'pb-input',
          type: 'text',
          value: title,
          placeholder: t('addPlaceholder'),
          disabled: disabled || adding,
          'aria-label': t('addPlaceholder'),
          onChange: (event) => setTitle(event.target.value),
        }),
        h(
          'button',
          { className: 'pb-btn pb-btn-primary', type: 'submit', disabled: disabled || adding || !title.trim() },
          adding ? t('adding') : t('add'),
        ),
      )
    }

    // v0.7.0 R3：侧边栏「LLM 操作」小块。选模型口径学 prime-memory——provider/model
    // 两个下拉由 GET /ops/providers 喂（宿主没给 llm 服务时退回「沿用设置页」）。
    // 三个动作一律 POST /ops，结果就地写回本板（onApplied），不新开顶级标签。
    // v0.7.9：「校验」不再是按钮——板面体检随每次回答自动跑，输出不合格服务端直接打回重问。
    const OPS_ACTIONS = [
      ['refine', 'opsRefine'],
      ['mutate', 'opsMutate'],
      ['ask', 'opsAsk'],
    ]

    async function postOps(payload) {
      const response = await fetch(`${API}/ops`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await response.json().catch(() => null)
      return { response, body }
    }

    // ops 开关位的重探间隔：比快照轮询慢一档（省一次宿主 listProviders），
    // 但足够让设置页拨完开关后无需重挂载就跟上。
    const OPS_POLL_MS = 15000

    async function fetchOpsProviders() {
      const response = await fetch(`${API}/ops/providers`, { method: 'GET', credentials: 'same-origin' })
      const body = await response.json().catch(() => null)
      return {
        providers: body && Array.isArray(body.providers) ? body.providers : [],
        default: body && body.default ? body.default : null,
        // 宿主侧 ops.enabled=false 时的整块开关信号（旧版回执没这个字段 = 未关）。
        disabled: !!(body && body.disabled === true),
        // v0.8.0：白名单链为空 = 未钉定。块照常渲染，但按钮禁用 + 给引导文案。
        unconfigured: !!(body && body.unconfigured === true),
      }
    }

    function opsIdOf(m) {
      return String(m && typeof m === 'object' ? (m.id ?? m.value ?? m.label ?? '') : (m || ''))
    }

    function opsLabelOf(m) {
      return String(m && typeof m === 'object' ? (m.label || m.id || '') : (m || ''))
    }

    /** 候选后面挂「本地 / 云端」标记（服务端名字判定的结果，只作提示不作裁决）。 */
    function opsModelLabel(t, m) {
      const base = opsLabelOf(m)
      if (!m || typeof m !== 'object' || m.local === undefined || !base) return base
      return `${base} · ${t(m.local ? 'opsLocalTag' : 'opsCloudTag')}`
    }

    /**
     * 把 /ops 回执拆成两区：think = 模型给的一句话理由，text = 结论区。
     * kind 只决定结论区左边条颜色（ok / warn / bad）。
     * 体检结论不再单独占一个按钮：refine/mutate 回执里的 validation 顺利通过时
     * 不占输出区，只有硬错或提醒才落进结论；op=validate（仅剩外部/单测在用）依旧给结论。
     */
    function opsOutcome(t, json) {
      // 0.18.0 R4：思考区优先用 reasoning（完整推理），没有才退回一句 thinking。
      const think = String(json.reasoning || json.thinking || '').trim()
      const v = json.validation && typeof json.validation === 'object' ? json.validation : null
      const answer = String(json.answer || '').trim()
      const changed = Array.isArray(json.changes) ? json.changes.length : 0
      // 0.18.0 R4：删除拦截已有专行（droppedRemoves），warning 里同一句不再重复。
      const dropped = Array.isArray(json.droppedRemoves) ? json.droppedRemoves.length : 0
      const notes = [].concat(json.warnings || []).filter((line) => !/^已丢弃 \d+ 条删除/.test(String(line)))
      const lines = v ? [].concat(v.errors || [], v.warnings || []) : []
      const verdict = v && (json.op === 'validate' || v.ok !== true || lines.length > 0)
        ? `${v.ok ? t('opsValidOk') : t('opsValidBad')} · ${Number(v.count) || 0} ${t('opsItemsUnit')}`
        : ''
      const retried = Number(json.attempts) > 1 ? `${t('opsRetried')} ${Number(json.attempts) - 1}` : ''
      // v0.8.0：降级过才报一行（哪条路由真正服了这次动作），一次过不占输出区。
      const downgraded = Number(json.routeIndex) > 0
        ? t('opsRouteDowngraded').replace('N', String(Number(json.routeIndex) + 1))
        : ''
      // v0.9.0：计划原料到底有没有喂进去必须可见 —— 否则用户分不出
      // 「模型读不到文件」与「模型拿到了但答不上」，也分不清点名落空与命中。
      const pl = json.plan && typeof json.plan === 'object' ? json.plan : null
      const grounded = pl && pl.ok && pl.slug
        ? `${t('opsPlanGrounded')} ${pl.slug}/${pl.file} · ${pl.done}/${pl.total} · ${t('opsPlanPending')} ${Number(pl.listed) || 0}${pl.truncated ? ` ${t('opsPlanTruncated')}` : ''}`
        : (pl && pl.ok === false && pl.asked ? `${t('opsPlanMiss')} ${pl.asked}` : '')
      const filler = (answer || changed || json.op === 'validate') ? '' : t('opsNoChanges')
      const effort = String(json.effort || '').trim() ? t('opsEffort').replace('{v}', String(json.effort)) : ''
      const droppedLine = dropped > 0 ? t('opsDropped').replace('{n}', String(dropped)) : ''
      const text = [filler, answer, verdict, retried, downgraded, grounded, effort, droppedLine, notes.join('\n'), lines.join('\n')].filter(Boolean).join('\n')
      const kind = v && v.ok !== true ? 'bad' : (notes.length || lines.length || dropped > 0 ? 'warn' : 'ok')
      // 0.18.0 R4：ops 批次号（含删除时才给）——面板据此给「撤销本次改动」。
      return { think, kind, text, undoBatchId: String(json.undoBatchId || ''), applied: json.applied === true }
    }

    function LlmOpsBlock({ t, sessionId, disabled, onApplied, onError, tidy, onRefresh, doneCount }) {
      const [providers, setProviders] = useState([])
      const [provider, setProvider] = useState('')
      const [model, setModel] = useState('')
      const [question, setQuestion] = useState('')
      const [busy, setBusy] = useState('')
      const [out, setOut] = useState(null)
      const [off, setOff] = useState(false)
      // 白名单链为空（未钉定路由）：块照常渲染，但三个动作一律禁用 + 给引导文案。
      const [unconf, setUnconf] = useState(false)
      const primed = useRef(false)

      // 开关位不能只信首帧：ops.enabled 是 volatile，设置页改完服务端立刻 403/放行，
      // 但客户端若在挂载前就拿到旧值，块会一直缺席（或一直留着）。因此按 OPS_POLL_MS
      // 重探一次，并只在首次探测时回填默认 provider/model，避免覆掉用户手选。
      useEffect(() => {
        let alive = true
        const probe = () => {
          fetchOpsProviders()
            .then((data) => {
              if (!alive) return
              if (data.disabled) {
                setOff(true)
                return
              }
              // 改回开：块得自己回来，不能等重挂载。
              setOff(false)
              setProviders(data.providers)
              setUnconf(data.unconfigured)
              if (primed.current) return
              primed.current = true
              const d = data.default || {}
              if (d.provider) setProvider(String(d.provider))
              if (d.model) setModel(String(d.model))
            })
            .catch(() => {})
        }
        probe()
        const timer = setInterval(probe, OPS_POLL_MS)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [sessionId])

      // 未钉定时连输入一起锁住：避免用户写完一句指令才撞 403。
      const locked = Boolean(disabled) || unconf

      // 数据源是 /ops/providers（形状与 /ops/catalog 略异），先归一到 picker 口径，
      // 再共用 pickerOptions / pickerModelFor，避免第三份「换 provider 带 model」。
      const pickerProviders = providers.map((p) => ({
        id: p.id,
        label: opsModelLabel(t, p) || p.id,
        modelsAvailable: Array.isArray(p.models),
        models: (Array.isArray(p.models) ? p.models : []).map((m) => ({ id: opsIdOf(m), label: opsModelLabel(t, m) })),
      }))
      const modelList = pickerModelsOf(pickerProviders, provider)

      const pickProvider = (id) => {
        setProvider(id)
        setModel(pickerModelFor(pickerProviders, id, model))
      }

      const run = async (op) => {
        if (busy || !sessionId || unconf) return
        setBusy(op)
        setOut(null)
        try {
          const { response, body } = await postOps({
            sessionId,
            op,
            question: question.trim(),
            ...(provider && model ? { provider, model } : {}),
          })
          if (!response.ok || !body || body.ok === false) {
            throw new Error((body && body.error) || `HTTP ${response.status}`)
          }
          const digest = opsOutcome(t, body)
          setOut(digest)
          if (body.applied === true && body.snapshot) onApplied(body.snapshot)
        } catch (caught) {
          const message = errorText(caught)
          setOut({ kind: 'bad', text: message })
          onError(message)
        } finally {
          setBusy('')
        }
      }

      // 0.18.2 R1：清理已完成 = 零 LLM 的确定性集合动作（服务端 planPrune + 单批原子删除 + 撤销批次）。
      // 板满 50 槽、done 堆成山时，这颗按钮就是「不用背 id、不用调模型」的出口。
      const [pruneBusy, setPruneBusy] = React.useState(false)
      async function runPrune() {
        if (pruneBusy || disabled || !sessionId) return
        setPruneBusy(true)
        setOut(null)
        try {
          const { response, body } = await postOps({ sessionId, op: 'prune' })
          if (!response.ok || !body || body.ok === false) throw new Error((body && body.error) || ('HTTP ' + response.status))
          const digest = opsOutcome(t, body)
          // 板面自证：清掉 0 项时把服务端给的理由（保留 N / 计划未勾 N）原样透出。
          setOut(digest)
          if (body.applied === true && body.snapshot) onApplied(body.snapshot)
          else if (typeof onRefresh === 'function') onRefresh()
        } catch (caught) {
          const message = errorText(caught)
          setOut({ kind: 'bad', text: message })
          onError(message)
        } finally {
          setPruneBusy(false)
        }
      }

      const tidyLine = formatTidyLine(tidy, t)
      const [tidyBusy, setTidyBusy] = React.useState(false)
      const [undoBusy, setUndoBusy] = React.useState(false)
      async function runTidy() {
        if (tidyBusy || disabled || !sessionId) return
        setTidyBusy(true)
        setOut(null)
        try {
          const { response, body } = await postOps({ sessionId, op: 'tidy' })
          if (!response.ok || !body || body.ok === false) throw new Error((body && body.error) || ('HTTP ' + response.status))
          setOut({ kind: 'ok', text: String(body.answer || '') })
          if (body.applied === true && body.snapshot) onApplied(body.snapshot)
          else if (typeof onRefresh === 'function') onRefresh()
        } catch (caught) {
          const message = errorText(caught)
          setOut({ kind: 'bad', text: message })
          onError(message)
        } finally {
          setTidyBusy(false)
        }
      }
      async function undoLastTidy() {
        if (tidyBusy || disabled || !sessionId || !tidy || !tidy.lastBatchId) return
        setTidyBusy(true)
        setOut(null)
        try {
          const response = await fetch(API + '/tidy/undo', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, batchId: tidy.lastBatchId }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status))
          setOut({ kind: 'ok', text: t('tidyUndoDone') })
          if (typeof onRefresh === 'function') onRefresh()
        } catch (caught) {
          const message = errorText(caught)
          setOut({ kind: 'bad', text: message })
          onError(message)
        } finally {
          setTidyBusy(false)
        }
      }

      // 0.18.0 R4：ops 误删可整批撤销——批次号来自回执，服务端按 before 快照逐字还原。
      async function undoOpsBatch() {
        if (undoBusy || disabled || !sessionId || !out || !out.undoBatchId) return
        setUndoBusy(true)
        try {
          const response = await fetch(API + '/ops/undo', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, batchId: out.undoBatchId }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status))
          setOut({ kind: 'ok', text: t('opsUndoDone') })
          if (typeof onRefresh === 'function') onRefresh()
          else if (body.snapshot) onApplied(body.snapshot)
        } catch (caught) {
          const message = errorText(caught)
          setOut({ kind: 'bad', text: message })
          onError(message)
        } finally {
          setUndoBusy(false)
        }
      }

      const pruneButton = h(
        'button',
        {
          key: 'prune',
          type: 'button',
          className: 'pb-btn',
          disabled: Boolean(busy) || pruneBusy || disabled || doneCount <= 0,
          title: t('opsPruneHint'),
          onClick: () => { void runPrune() },
        },
        pruneBusy ? t('opsBusy') : t('opsPrune').replace('{n}', String(doneCount)),
      )

      // 0.18.2：清理已完成不花 token、不需要模型——ops 关了也保留这颗按钮，
      // 否则「板堆满想清」的人会撞在一个整块消失的开关上。
      if (off) {
        return h(
          'section',
          { className: 'pb-ops' },
          h(
            'div',
            { className: 'pb-ops-head' },
            h('span', { className: 'pb-ops-title' }, t('opsTitle')),
            h('span', { className: 'pb-ops-hint' }, t('opsPruneHint')),
          ),
          h('div', { className: 'pb-ops-btns' }, pruneButton),
          out && out.text ? h(
            'div',
            { className: out.kind === 'ok' ? 'pb-ops-out' : `pb-ops-out ${out.kind}` },
            out.text,
          ) : null,
        )
      }

      return h(
        'section',
        { className: 'pb-ops' },
        h(
          'div',
          { className: 'pb-ops-head' },
          h('span', { className: 'pb-ops-title' }, t('opsTitle')),
          h('span', { className: 'pb-ops-hint' }, t('opsHint')),
        ),
        unconf
          // 未钉定：不给「沿用设置页」这种误导选项，直接说清该去哪配。
          ? h('div', { className: 'pb-ops-note' }, t('opsUnconfigured'))
          : h(
            'div',
            { className: 'pb-ops-row' },
            h(
              'label',
              { className: 'pb-ops-field' },
              h('span', null, t('opsProvider')),
              h(
                'select',
                {
                  className: 'pb-ops-select',
                  value: provider,
                  disabled: Boolean(busy) || locked || providers.length === 0,
                  'aria-label': t('opsProvider'),
                  onChange: (event) => pickProvider(event.target.value),
                },
                pickerOptions(pickerProviders, provider, t('setUnregistered')),
              ),
            ),
            h(
              'label',
              { className: 'pb-ops-field' },
              h('span', null, t('opsModel')),
              h(
                'select',
                {
                  className: 'pb-ops-select',
                  value: model,
                  disabled: Boolean(busy) || locked || modelList.length === 0,
                  'aria-label': t('opsModel'),
                  onChange: (event) => setModel(event.target.value),
                },
                pickerOptions(modelList, model, t('setUnregistered')),
              ),
            ),
          ),
        h('input', {
          className: 'pb-ops-input',
          type: 'text',
          value: question,
          placeholder: t('opsQuestion'),
          'aria-label': t('opsQuestion'),
          disabled: Boolean(busy) || locked,
          onChange: (event) => setQuestion(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) run('mutate')
          },
        }),
        h(
          'div',
          { className: 'pb-ops-btns' },
          OPS_ACTIONS.map((pair) => h(
            'button',
            {
              key: pair[0],
              type: 'button',
              className: pair[0] === 'refine' ? 'pb-btn pb-btn-primary' : 'pb-btn',
              disabled: Boolean(busy) || locked,
              onClick: () => run(pair[0]),
            },
            busy === pair[0] ? t('opsBusy') : t(pair[1]),
          )),
          pruneButton,
        ),
        tidyLine ? h(
          'div',
          { className: 'pb-ops-tidy' },
          h('span', { className: 'pb-ops-area-label' }, t('tidyTitle')),
          h('div', { className: 'pb-ops-tidy-line' }, tidyLine),
          h(
            'div',
            { className: 'pb-ops-btns' },
            tidy && tidy.pending && Number(tidy.pendingCount) > 0 ? h(
              'button',
              {
                type: 'button',
                className: 'pb-btn pb-btn-primary',
                disabled: Boolean(busy) || tidyBusy || disabled,
                onClick: () => { void runTidy() },
              },
              tidyBusy ? t('opsBusy') : t('tidyApply').replace('{n}', String(tidy.pendingCount)),
            ) : null,
            tidy && Number(tidy.undoable) > 0 && tidy.lastBatchId ? h(
              'button',
              {
                type: 'button',
                className: 'pb-btn',
                disabled: Boolean(busy) || tidyBusy || disabled,
                onClick: () => { void undoLastTidy() },
              },
              t('tidyUndo'),
            ) : null,
          ),
        ) : null,
        // 0.18.0 R4：思考越长越该折叠——默认收起，点开才看，不抢占输出区。
        out && out.think ? h(
          'details',
          { className: 'pb-ops-think' },
          h('summary', { className: 'pb-ops-area-label' }, t('opsThink')),
          h('div', { className: 'pb-ops-think-body' }, out.think),
        ) : null,
        out && out.text ? h(
          'div',
          { className: out.kind === 'ok' ? 'pb-ops-out' : `pb-ops-out ${out.kind}` },
          h('span', { className: 'pb-ops-area-label' }, t('opsOut')),
          out.text,
        ) : null,
        out && out.undoBatchId ? h(
          'div',
          { className: 'pb-ops-btns' },
          h(
            'button',
            {
              type: 'button',
              className: 'pb-btn',
              disabled: Boolean(busy) || undoBusy || disabled,
              onClick: () => { void undoOpsBatch() },
            },
            undoBusy ? t('opsBusy') : t('opsUndo'),
          ),
        ) : null,
      )
    }

    function Section({ title, count, hint, children }) {
      return h(
        'section',
        { className: 'pb-section' },
        h(
          'div',
          { className: 'pb-section-head' },
          h('h2', { className: 'pb-section-title' }, title),
          h('span', { className: 'pb-section-count' }, String(count)),
        ),
        hint ? h('p', { className: 'pb-blocked-hint' }, hint) : null,
        h('div', { className: 'pb-list' }, children),
      )
    }

    function useProgressData(sessionId) {
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState('')
      const [lastSyncAt, setLastSyncAt] = useState(0)
      const [refreshTick, setRefreshTick] = useState(0)
      const sessionRef = useRef(sessionId)

      useEffect(() => {
        if (!sessionId) {
          sessionRef.current = undefined
          setSnapshot(null)
          setError('')
          setLastSyncAt(0)
          return undefined
        }

        const sessionChanged = sessionRef.current !== sessionId
        sessionRef.current = sessionId
        if (sessionChanged) {
          setSnapshot(null)
          setLastSyncAt(0)
        }
        setError('')

        let active = true
        let controller

        const load = async () => {
          if (controller) controller.abort()
          const ownController = (controller = new AbortController())
          try {
            const response = await fetch(
              `${API}/snapshot?sessionId=${encodeURIComponent(sessionId)}`,
              { credentials: 'same-origin', cache: 'no-store', signal: ownController.signal },
            )
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const next = await response.json()
            if (!active) return
            setSnapshot(next)
            setError('')
            setLastSyncAt(Date.now())
          } catch (caught) {
            if (!active || caught?.name === 'AbortError') return
            setError(errorText(caught))
          }
        }

        const onProgressChange = (event) => {
          const detail = event.detail
          if (!detail || detail.sessionId !== sessionId || !detail.snapshot) return
          setSnapshot(detail.snapshot)
          setError('')
          setLastSyncAt(Date.now())
        }
        window.addEventListener(PROGRESS_EVENT, onProgressChange)

        load()
        const interval = window.setInterval(load, 3000)
        const onVisibility = () => {
          if (document.visibilityState === 'visible') load()
        }
        document.addEventListener('visibilitychange', onVisibility)

        return () => {
          active = false
          window.clearInterval(interval)
          controller?.abort()
          window.removeEventListener(PROGRESS_EVENT, onProgressChange)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [sessionId, refreshTick])

      return {
        snapshot,
        setSnapshot,
        error,
        lastSyncAt,
        refresh: () => setRefreshTick((value) => value + 1),
      }
    }

    /*
     * 鲸程时间面：轮询 /dsh-progress/status 取本会话活跃任务的 etaMin/overMin/
     * staleMin——板给语义（到哪一步），时间层给还要多久。失败静默（只少一行）。
     */
    function useUnionTiming(sessionId) {
      const [timing, setTiming] = useState(null)
      useEffect(() => {
        if (!sessionId) {
          setTiming(null)
          return undefined
        }
        let active = true
        const load = async () => {
          try {
            const response = await fetch(STATUS_API, { credentials: 'same-origin', cache: 'no-store' })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const body = await response.json()
            if (!active) return
            const list = Array.isArray(body.tasks) ? body.tasks : []
            const mine = list.find((x) => x && String(x.id) === String(sessionId)) || (body.task && body.task.id ? body.task : list[0])
            setTiming(mine ? { steps: mine.steps || 0, etaMin: mine.etaMin || 0, overMin: mine.overMin || 0, staleMin: mine.staleMin || 0, etaBasis: mine.etaBasis || 'prior', elapsedSec: mine.elapsedSec || 0 } : null)
          } catch (_caught) {
            // 时间面缺席不影响板本体（capability absence 降级）
          }
        }
        load()
        const interval = window.setInterval(load, 3000)
        return () => {
          active = false
          window.clearInterval(interval)
        }
      }, [sessionId])
      return timing
    }

    // v0.7.0 R2：下载子条。形态由 basis 定：stdout/board（有真值）画实际宽度，
    // elapsed（只有动作记录）走 indeterminate 条纹 + 已用时长。**不拿随机数假扮百分比**。
    // 后端不下发 download（关板 / showSubBar=false / 过期）时整行不渲染。
    function downloadRow(dl, t) {
      if (!dl || dl.active !== true) return null
      const basis = String(dl.basis || '')
      const raw = Number(dl.percent)
      const pct = Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.round(raw))) : null
      const known = (basis === 'stdout' || basis === 'board') && pct !== null
      const verbKey = dl.kind === 'install' ? 'dlInstall' : (dl.kind === 'clone' ? 'dlClone' : (dl.kind === 'pull' ? 'dlPull' : 'dlDownload'))
      const secs = Math.max(0, Math.round(Number(dl.elapsedSec) || 0))
      const spent = secs >= 60 ? `${Math.round(secs / 60)} ${t('dlMinUnit')}` : `${secs} ${t('dlSecUnit')}`
      const basisKey = basis === 'stdout' ? 'dlBasisStdout' : (basis === 'board' ? 'dlBasisBoard' : 'dlBasisElapsed')
      const tip = [t(verbKey), dl.target || t('dlUnnamed'), dl.bytes, spent, t(basisKey)].filter(Boolean).join(' \u00b7 ')
      return h(
        'div',
        { className: 'pb-dock-dl', title: tip },
        h('span', { className: 'pb-dock-dl-ico' }, '\u2b07'),
        h('span', { className: known ? 'pb-dock-dl-bar' : 'pb-dock-dl-bar indeterminate' }, known ? h('i', { style: { width: `${pct}%` } }) : h('i')),
        known ? h('span', { className: 'pb-dock-dl-pct' }, `${pct}%`) : null,
        h('span', { className: 'pb-dock-dl-name' }, `${t(verbKey)} ${(dl.target || t('dlUnnamed'))}`),
        dl.background ? h('span', { className: 'pb-badge-bg' }, t('dlBackground')) : null,
        h('span', { className: 'pb-dock-dl-time' }, dl.bytes || spent),
      )
    }

    // 0.18.3 R21：goal 子对象取值（老快照没有这些字段时一律当空，不炸）。
    function goalInfoOf(snapshot, key) {
      const goal = snapshot && snapshot.goal
      if (!goal) return ''
      const value = goal[key]
      return typeof value === 'string' ? value : (Number.isFinite(value) ? value : '')
    }

    // 0.18.3 R21：原因码 → 可读文案。未知原因原样回显——宁可露出机器码，也不吞掉唯一的排障线索。
    function goalReasonLabel(reason, t) {
      const raw = String(reason || '')
      if (raw === 'preempt:user') return t('goalWhyPreempt')
      if (raw === 'no-edge') return t('goalWhyNoEdge')
      if (raw === 'official-goal') return t('goalWhyOfficial')
      if (raw === 'stall:watchdog') return t('goalWhyWatchdog')
      return raw
    }

    function ProgressDock(props) {
      const t = makeT(props)
      const { sessionId } = props
      const { snapshot, error: readError, refresh } = useProgressData(sessionId)
      const timing = useUnionTiming(sessionId)
      const usageView = usageSummary(useSessionUsage(sessionId, props.usage))
      const [expanded, setExpanded] = useState(false)
      // 浮窗暂停/继续：请求在飞时禁用按钮，避免连点排两轮或反复切状态。
      const [goalBusy, setGoalBusy] = useState(false)

      useEffect(() => {
        setExpanded(false)
      }, [sessionId])

      if (!sessionId || !snapshot || !snapshot.items || snapshot.items.length === 0) return null

      const summary = snapshot.summary || { total: 0, done: 0, doing: 0, todo: 0, blocked: 0, percent: 0 }
      const items = snapshot.items
      const doing = items.find((item) => item.status === 'doing')
      const blocked = items.find((item) => item.status === 'blocked')
      const todo = items.find((item) => item.status === "todo")

      let focusLine = t('dockAllDone')
      if (doing) focusLine = `${t('doingTitle')}：${doing.title}`
      else if (blocked) focusLine = `${t('blockedTitle')}：${blocked.title}`
      else if (todo) focusLine = `${t('dockNext')}：${todo.title}`

      const sub = [`${summary.done}/${summary.total} ${t('doneCount')}`]
      // 0.18.0 R2：镜像自证行（板项超出官方 todo 上限时才有）——告诉看板的人「少了的那批在哪」。
      const mirrorLine = formatMirrorLine(snapshot.todo && snapshot.todo.mirrorReport, t)
      if (mirrorLine) sub.push(mirrorLine)
      if (summary.blocked) sub.push(`${summary.blocked} ${t('blockedCount')}`)
      // 全部完成时时间面（预计剩/已超预估/中断）没有意义——完成态只留计数与令牌用量。
      const allDone = summary.total > 0 && summary.done === summary.total
      if (!allDone && timing && timing.overMin > 0) sub.push(`${t('etaOver')} ${timing.overMin} min`)
      else if (!allDone && timing && timing.staleMin > 0) sub.push(`${t('staleTag')} ${timing.staleMin} min`)
      else if (!allDone && timing && timing.etaMin > 0) sub.push(`${t('etaLeft')} ${timing.etaMin} min`)
      if (snapshot.pendingUserChanges) sub.push(`${snapshot.pendingUserChanges} ${t('dockPending')}`)
      if (snapshot.enabled === false) sub.push(t('autoOff'))
      const goalPhase = snapshot.goal && snapshot.goal.phase ? String(snapshot.goal.phase) : ''
      const goalActive = goalPhase === 'active'
      const goalStopped = goalPhase === 'paused' || goalPhase === 'blocked'
      const goalPausedReason = goalInfoOf(snapshot, 'pausedReason')
      const goalBlockedReason = goalInfoOf(snapshot, 'blockedReason')
      // 0.18.3 R21：blocked 必须自证原因（面板可见 + 一键继续）；paused 仍只回显原因码。
      if (goalPhase === 'paused') sub.splice(1, 0, goalPausedReason ? `${t('goalPaused')}（${goalPausedReason}）` : t('goalPaused'))
      else if (goalPhase === 'blocked') sub.splice(1, 0, goalBlockedReason ? `${t('goalBlocked')}：${goalReasonLabel(goalBlockedReason, t)}` : t('goalBlocked'))
      // 0.18.3 R21：armed 但零轮在途时给一行诊断（灰字）——说明「在等什么、多久后重查」。
      const stallReason = goalInfoOf(snapshot, 'stallReason')
      const nextKickAt = Number(goalInfoOf(snapshot, 'nextKickAt')) || 0
      const stallArmed = Boolean(snapshot.goal) && snapshot.goal.activation === 'armed' && Number(snapshot.goal.currentRound) === 0
      const stallDiag = stallArmed && stallReason
        ? t('goalStallDiag')
          .replace('{why}', goalReasonLabel(stallReason, t))
          .replace('{sec}', String(Math.max(0, Math.ceil((nextKickAt - Date.now()) / 1000))))
        : ''
      if (usageView) sub.splice(1, 0, usageLabel(usageView))
      if (readError) sub.push(t('syncFailed'))
      sub.push(t('dockHint'))

      const enableAuto = async () => {
        await setAgentEnabled(sessionId, true)
        refresh()
      }

      const onGoalControl = async (action) => {
        if (goalBusy) return
        setGoalBusy(true)
        try {
          await controlGoal(sessionId, action)
        } finally {
          // 以宿主状态为准刷新，不靠本地猜停在哪个 phase。
          refresh()
          setGoalBusy(false)
        }
      }

      const openPanel = () => {
        try {
          props.openPanel?.()
        } catch (_error) {
          // The right sidebar tab stays the only surface for the board.
        }
      }

      const togglePanel = () => {
        try {
          props.togglePanel?.()
        } catch (_error) {
          // The right sidebar chrome remains available.
        }
      }

      const priority = { doing: 0, blocked: 1, todo: 2, done: 3 }
      const ordered = items
        .slice()
        .sort((a, b) => (priority[a.status] ?? 9) - (priority[b.status] ?? 9) || a.order - b.order)
        .slice(0, 8)

      return h(
        React.Fragment,
        null,
        h('style', null, CSS),
        h(
          'div',
          { className: 'pb-dock-wrap' },
          h(
            'div',
            { className: 'pb-dock' },
            h(
              'div',
              { className: 'pb-dock-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'pb-dock-main',
                title: t('dockHint'),
                onClick: togglePanel,
              },
              h('span', { className: 'pb-dock-percent' }, `${summary.percent}%`),
              h('span', { className: 'pb-dock-bar' }, h('i', { style: { width: `${summary.percent}%` } })),
              h(
                'span',
                { className: 'pb-dock-body' },
                h('span', { className: 'pb-dock-title' }, focusLine),
                h('span', { className: 'pb-dock-sub', title: usageView ? usageTooltip(usageView, t) : undefined }, sub.join(' · ')),
              ),
            ),
            h(
              'div',
              { className: 'pb-dock-actions' },
              readError
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'pb-dock-btn',
                      title: t('refresh'),
                      'aria-label': t('refresh'),
                      onClick: refresh,
                    },
                    '↻',
                  )
                : null,
              snapshot.enabled === false
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'pb-dock-btn pb-dock-enable',
                      title: t('autoHint'),
                      onClick: enableAuto,
                    },
                    t('autoEnable'),
                  )
                : null,
              goalActive
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'pb-dock-btn pb-dock-goal pb-dock-goal-pause',
                      title: t('dockPauseHint'),
                      'aria-label': t('dockPause'),
                      disabled: goalBusy,
                      onClick: () => onGoalControl('pause'),
                    },
                    t('dockPause'),
                  )
                : null,
              goalStopped
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'pb-dock-btn pb-dock-goal pb-dock-goal-resume',
                      title: t('dockResumeHint'),
                      'aria-label': t('dockResume'),
                      disabled: goalBusy,
                      onClick: () => onGoalControl('resume'),
                    },
                    t('dockResume'),
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'pb-dock-btn',
                  onClick: () => setExpanded((value) => !value),
                },
                expanded ? t('dockCollapse') : t('dockExpand'),
              ),
              h(
                'button',
                { type: 'button', className: 'pb-dock-btn', onClick: openPanel },
                t('dockEdit'),
              ),
            ),
          ),
          stallDiag ? h('div', { className: 'pb-dock-goal-diag', title: stallDiag }, stallDiag) : null,
          downloadRow(snapshot.download, t),
          expanded
            ? h(
                'div',
                { className: 'pb-dock-expanded' },
                ordered.map((item) =>
                  h(
                    'div',
                    { key: item.id, className: 'pb-dock-item' },
                    h('i', { className: `pb-dock-dot ${item.status}` }),
                    h('span', { className: 'pb-dock-item-title' }, item.title),
                    h('span', { className: 'pb-dock-item-meta' }, `${item.percent}%`),
                  ),
                ),
                h(
                  'button',
                  { type: 'button', className: 'pb-dock-more', onClick: openPanel },
                  t('dockOpenFull'),
                ),
              )
            : null,
          ),
        ),
      )
    }

    function SideTaskEditor({ item, t, disabled, onPatch }) {
      const [showNote, setShowNote] = useState(Boolean(item.note))
      useEffect(() => {
        if (item.note) setShowNote(true)
      }, [item.note])

      return h(
        'div',
        { className: 'pb-side-card' },
        h(
          'div',
          { className: 'pb-side-task-head' },
          h(
            'select',
            {
              className: `pb-status pb-s-${item.status}`,
              value: item.status,
              disabled,
              'aria-label': t('statusTodo'),
              onChange: (event) => onPatch({ status: event.target.value }),
            },
            STATUS_KEYS.map((status) => h('option', { key: status, value: status }, statusLabel(t, status))),
          ),
          h(EditableText, {
            value: item.title,
            placeholder: t('titlePh'),
            disabled,
            className: 'pb-side-input',
            ariaLabel: t('titlePh'),
            onCommit: (value) => onPatch({ title: value }),
          }),
          h(PercentEditor, {
            value: item.percent,
            disabled,
            label: t('percent'),
            onCommit: (value) => onPatch({ percent: value }),
          }),
        ),
        h('div', { className: 'pb-side-bar' }, h('i', { style: { width: `${item.percent}%` } })),
        h(
          'label',
          { className: 'pb-side-field' },
          h('span', { className: 'pb-field-label' }, t('current')),
          h(EditableText, {
            value: item.current,
            placeholder: t('currentPh'),
            disabled,
            className: 'pb-side-input',
            ariaLabel: t('current'),
            onCommit: (value) => onPatch({ current: value }),
          }),
        ),
        h(
          'label',
          { className: 'pb-side-field' },
          h('span', { className: 'pb-field-label' }, t('approach')),
          h(EditableText, {
            value: item.approach || '',
            placeholder: t('approachPh'),
            disabled,
            multiline: true,
            className: 'pb-side-textarea',
            ariaLabel: t('approach'),
            onCommit: (value) => onPatch({ approach: value }),
          }),
        ),
        h(
          'label',
          { className: 'pb-side-field' },
          h('span', { className: 'pb-field-label' }, t('next')),
          h(EditableText, {
            value: item.next,
            placeholder: t('nextPh'),
            disabled,
            className: 'pb-side-input',
            ariaLabel: t('next'),
            onCommit: (value) => onPatch({ next: value }),
          }),
        ),
        showNote
          ? h(EditableText, {
              value: item.note,
              placeholder: t('notePh'),
              disabled,
              multiline: true,
              className: 'pb-side-textarea',
              ariaLabel: t('note'),
              onCommit: (value) => onPatch({ note: value }),
            })
          : h(
              'button',
              {
                type: 'button',
                className: 'pb-side-link',
                style: { marginTop: '6px' },
                onClick: () => setShowNote(true),
              },
              t('addNote'),
            ),
      )
    }

    // 只读状态行：配置面归宿主设置页（设置 → 进度板），  
    // 侧边栏不再放编辑表单（避免两处写同一命名空间）。
    function LlmAssistNotice(props) {
      const t = makeT(props)
      const a = props.assistant
      if (!a) return null
      const on = a.enabled === true
      const every = Math.max(1, Math.round((a.minIntervalMs || 0) / 60000))
      const line = on
        ? (a.mode === 'registered'
            ? `${t('llmOn')}：${a.provider} · ${a.model}（≤${every} min/次${a.autoApply ? t('llmAuto') : ''}）`
            : `${t('llmOn')}：${a.baseUrl} · ${a.model}（≤${every} min/次${a.autoApply ? t('llmAuto') : ''}）`)
        : t('llmOff')
      return h(
        'div',
        { className: on ? 'pb-llm' : 'pb-llm pb-llm-off' },
        h('div', { className: 'pb-llm-title' }, t('llmTitle')),
        h('div', { className: 'pb-llm-line' }, line),
        h('div', { className: 'pb-llm-hint' }, t('llmHint')),
      )
    }

// ── 设置面：顶层 settings.section + 插件页 plugins.bundle.config 双座位 ──────
    // 宿主的既有规则（与 dsh-brief-sidebar / dsh-browser-cdp 一致）：
    //  · 顶层 `settings.section`：独立导航分节，id 自定义；
    //  · `plugins.bundle.config`：bundle 详情页配置卡，key 必须是 **包名**；
    //  · `configForms` 可能在客户端 apply 之后才就绪 → 句柄走 deferred inject，
    //    两个座位共用同一句柄，卡内自行降级为空态提示（不静默吞掉入口）。
    let unionConfigForms
    const unionFormsListeners = new Set()

    function unionFormsScope() {
      const forms = unionConfigForms
      if (!forms || typeof forms.get !== 'function') return undefined
      // entry id 在 cordis.patch.yml 里是 `progress-union`，包名是 `dsh-progress-union`，两个都试。
      for (const id of ['progress-union', 'dsh-progress-union']) {
        try {
          const scope = forms.get(id)
          if (scope && typeof scope.getSnapshot === 'function' && typeof scope.subscribe === 'function' && typeof scope.set === 'function') return scope
        } catch (_error) {
          // entry 尚未注册时跳过
        }
      }
      return undefined
    }

    function bindUnionConfigForms(ctx) {
      try {
        ctx.inject(['configForms'], (scope) => {
          unionConfigForms = scope && scope.configForms
          for (const fn of unionFormsListeners) {
            try {
              fn()
            } catch (_error) {
              // 监听者卸载期失败无关紧要
            }
          }
        })
      } catch (_error) {
        // 宿主无 ctx.inject：卡退化为只读提示
      }
    }

    function useUnionScope() {
      const [scope, setScope] = useState(() => unionFormsScope())
      useEffect(() => {
        const sync = () => setScope(unionFormsScope())
        unionFormsListeners.add(sync)
        sync()
        return () => {
          unionFormsListeners.delete(sync)
        }
      }, [])
      return scope
    }

    // 样式必须注入 document.head：设置页 / 插件详情页是另一个 React 根，
    // 数据面板里的 <style> 到不了那里（上一版设置卡「裸奔」的原因）。
    const SETTINGS_STYLE_ID = 'dsh-progress-union-settings-style'
    const SETTINGS_CSS = `
      .dsu-set { display: grid; gap: 14px; font-size: 12px; color: inherit; }
      .dsu-topline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .dsu-chip { font-size: 11px; line-height: 1.6; padding: 1px 9px; border-radius: 999px; background: rgba(47,111,237,.12); color: #2f6fed; white-space: nowrap; }
      .dsu-chip-warn { background: rgba(217,119,6,.14); color: #b45309; }
.dsu-warn-line { font-size: 12px; line-height: 1.6; padding: 6px 8px; border-radius: 8px; background: rgba(217,119,6,.10); color: #b45309; }
      .dsu-picker { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; width: 100%; }
      .dsu-picker .dsu-select, .dsu-picker .dsu-input { flex: 1 1 120px; }
      /* 字段级校验：行内红字，不再靠顶部一条泛化提示（R6）。 */
      .dsu-field-error { flex: 1 0 100%; font-size: 11px; line-height: 1.6; color: #d33f3f; }
      .dsu-card { border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.22)); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,.04)); overflow: hidden; }
      .dsu-card-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; cursor: pointer; user-select: none; }
      .dsu-card-head:hover { background: rgba(128,128,128,.06); }
      .dsu-card-title { font-size: 13px; font-weight: 650; }
      .dsu-card-badge { font-size: 10px; line-height: 1.7; padding: 0 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.25)); opacity: .72; white-space: nowrap; }
      .dsu-card-chev { margin-left: auto; opacity: .55; font-size: 11px; }
      .dsu-card-body { display: grid; gap: 10px; padding: 2px 14px 14px; }
      .dsu-hint { font-size: 11px; line-height: 1.6; opacity: .66; }
      .dsu-row { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 12px; align-items: center; }
      .dsu-row-hint { grid-column: 2; }
      .dsu-label { opacity: .84; }
      .dsu-control { min-width: 0; display: flex; align-items: center; gap: 8px; }
      .dsu-input, .dsu-select { flex: 1; min-width: 0; padding: 7px 10px; font: inherit; font-size: 12px; color: inherit; background: var(--dsw-alias-bg-base, rgba(255,255,255,.04)); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3)); border-radius: 8px; outline: none; transition: border-color .15s, box-shadow .15s; }
      .dsu-input:focus, .dsu-select:focus { border-color: #2f6fed; box-shadow: 0 0 0 3px rgba(47,111,237,.14); }
      .dsu-input[disabled] { opacity: .6; }
      .dsu-chain { display: grid; gap: 8px; min-width: 0; }
      .dsu-chain-row { display: grid; grid-template-columns: 30px minmax(0, 1fr) minmax(0, 1fr) auto; gap: 6px; align-items: center; }
      .dsu-chain-idx { font-size: 11px; opacity: .7; text-align: center; white-space: nowrap; }
      .dsu-chain-tools { display: flex; gap: 4px; }
      .dsu-chain-btn { font: inherit; font-size: 11px; padding: 4px 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3)); background: transparent; color: inherit; cursor: pointer; white-space: nowrap; }
      .dsu-chain-btn:hover:not([disabled]) { background: rgba(128,128,128,.1); }
      .dsu-chain-btn[disabled] { opacity: .45; cursor: default; }
      .dsu-chain-foot { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .dsu-chain-eff { font-size: 11px; line-height: 1.6; opacity: .72; word-break: break-all; }
      .dsu-unit { flex: none; font-size: 11px; opacity: .6; min-width: 18px; }
      .dsu-switch { position: relative; display: inline-flex; width: 38px; height: 21px; flex: none; }
      .dsu-switch input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
      .dsu-switch > i { position: absolute; inset: 0; border-radius: 999px; background: rgba(128,128,128,.38); transition: background .16s; pointer-events: none; }
      .dsu-switch > i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 17px; height: 17px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.24); transition: transform .16s; }
      .dsu-switch input:checked + i { background: #2f6fed; }
      .dsu-switch input:checked + i::after { transform: translateX(17px); }
      .dsu-seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 9px; background: rgba(128,128,128,.14); }
      .dsu-seg > button { appearance: none; border: 0; background: transparent; color: inherit; font: inherit; font-size: 12px; padding: 5px 12px; border-radius: 7px; cursor: pointer; opacity: .72; white-space: nowrap; }
      /* 选中态底板不能用 bg-base：玻璃皮肤把它设成 transparent，选中段就"消失"了。 */
      .dsu-seg > button[data-on="true"] { background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: 0 1px 3px rgba(0,0,0,.14); opacity: 1; font-weight: 600; }
      .dsu-actions { display: flex; align-items: center; gap: 10px; padding-top: 2px; }
      .dsu-actions .dsu-spacer { flex: 1; }
      .dsu-btn { appearance: none; font: inherit; font-size: 12px; padding: 6px 14px; border-radius: 8px; cursor: pointer; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3)); background: transparent; color: inherit; }
      .dsu-btn:disabled { opacity: .45; cursor: default; }
      .dsu-btn-primary { background: #2f6fed; border-color: #2f6fed; color: #fff; font-weight: 600; }
      .dsu-api { display: grid; gap: 6px; font-size: 11px; }
      .dsu-api > div { display: flex; gap: 8px; padding: 6px 9px; border-radius: 7px; background: rgba(128,128,128,.09); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
      .dsu-api b { flex: none; font-family: inherit; font-weight: 600; opacity: .72; }
      .dsu-empty { padding: 12px 14px; border-radius: 10px; border: 1px dashed var(--dsw-alias-border-l1, rgba(128,128,128,.35)); font-size: 12px; line-height: 1.6; opacity: .8; }
    `

    /**
     * 把一段 CSS 挂到 document.head（幂等）。
     *
     * 组件内的 `h('style', null, CSS)` 只覆盖「该组件自己渲染出来的子树」：
     * - 会话头部工具区（conversation.session.header.utilities）比面板先挂载；
     * - 输入框 dock 在进度板为空时会提前 return，连自己的 <style> 都不渲染。
     * 两处都可能出现「样式还没到、节点已经画出来」，于是退化成浏览器默认按钮
     * （浅底 ButtonFace + 1px 边框 + 深色 ButtonText），在深色头部上就是反色块。
     * 头部图标那枚 .pb-header-btn 正踩在这个时序里。
     */
    function ensureHeadStyle(id, css) {
      try {
        if (typeof document === 'undefined') return
        if (document.getElementById(id)) return
        const el = document.createElement('style')
        el.id = id
        el.textContent = css
        document.head.appendChild(el)
      } catch (_error) {
        // 无 DOM（SSR / 测试环境）时静默跳过
      }
    }

    function ensureUnionSettingsStyle() {
      ensureHeadStyle(SETTINGS_STYLE_ID, SETTINGS_CSS)
    }

    const BOARD_STYLE_ID = 'dsh-progress-union-board-style'

    /**
     * 进度板 / dock / 头部按钮共用的那套 CSS，必须在 apply() 时就进 head，
     * 不能等某个组件挂载——否则头部图标先画出来就是无样式默认按钮。
     */
    function ensureUnionBoardStyle() {
      ensureHeadStyle(BOARD_STYLE_ID, CSS)
    }

    function SettingsSwitch(props) {
      return h(
        'span',
        { className: 'dsu-switch' },
        h('input', { type: 'checkbox', checked: props.checked === true, disabled: props.disabled === true, onChange: (e) => props.onChange(e.target.checked) }),
        h('i', null),
      )
    }

    function SettingsSegment(props) {
      return h(
        'span',
        { className: 'dsu-seg' },
        props.options.map((opt) =>
          h(
            'button',
            {
              key: opt[0],
              type: 'button',
              'data-on': String(props.value === opt[0]),
              disabled: props.disabled === true,
              onClick: () => {
                if (props.value !== opt[0]) props.onChange(opt[0])
              },
            },
            opt[1],
          ),
        ),
      )
    }

    function SettingsCard(props) {
      const [open, setOpen] = useState(props.defaultOpen !== false)
      return h(
        'div',
        { className: 'dsu-card' },
        h(
          'div',
          {
            className: 'dsu-card-head',
            role: 'button',
            tabIndex: 0,
            onClick: () => setOpen((v) => !v),
            onKeyDown: (e) => {
              if (e && (e.key === 'Enter' || e.key === ' ')) setOpen((v) => !v)
            },
          },
          h('span', { className: 'dsu-card-title' }, props.title),
          props.badge ? h('span', { className: 'dsu-card-badge' }, props.badge) : null,
          h('span', { className: 'dsu-card-chev' }, open ? '▾' : '▸'),
        ),
        open
          ? h(
              'div',
              { className: 'dsu-card-body' },
              props.hint ? h('div', { className: 'dsu-hint' }, props.hint) : null,
              props.children,
            )
          : null,
      )
    }

    function SettingsRow(props) {
      return h(
        'div',
        { className: 'dsu-row' },
        h('span', { className: 'dsu-label' }, props.label),
        h('span', { className: 'dsu-control' }, props.children),
        props.hint ? h('span', { className: 'dsu-hint dsu-row-hint' }, props.hint) : null,
      )
    }

    /** 配置里的链拆成编辑行：第 1 行恒是主路由，其后是降级链。 */
    function chainRowsOf(ops) {
      const o = ops && typeof ops === 'object' ? ops : {}
      const out = []
      const primary = { provider: String(o.routeProvider || ''), model: String(o.routeModel || '') }
      if (primary.provider !== '' || primary.model !== '') out.push(primary)
      for (const e of Array.isArray(o.fallbacks) ? o.fallbacks : []) {
        if (!e || typeof e !== 'object') continue
        const provider = String(e.provider || '')
        const model = String(e.model || '')
        if (provider === '' && model === '') continue
        out.push({ provider, model })
      }
      return out
    }

    /*
     * v0.12.0（R6）：provider/model 两级选择的公共口径。
     *
     * 三处共用同一份「option 构造 + 换 provider 带 model」逻辑：侧栏「LLM 操作」块、
     * 设置页「模型路由链」编辑器、设置页「辅助 LLM（监控/审查）」卡。此前各写一遍，
     * v0.9.0 的 provider/model 错配串（换家后留着上一家的 model）就是漏改了一处。
     *
     * 目录条目形状统一为 `{ id, label, models?: [{ id, label }], modelsAvailable?: boolean }`；
     * 只有 `modelsAvailable === true` 且清单非空才给下拉——宿主不供列表的适配器要给手输，
     * 否则用户面对一个填不了的空下拉（0.8.1 链编辑器的既有教训）。
     */
    function pickerModelsOf(providers, providerId) {
      const bucket = (Array.isArray(providers) ? providers : []).find((p) => p && p.id === providerId) || null
      return bucket && bucket.modelsAvailable === true && Array.isArray(bucket.models) ? bucket.models : []
    }
    // 换 provider：旧 model 还在新家清单里就保留，否则预填该家第一个；清单拿不到则清空，
    // 逼用户重选而不是留一个原 provider 的错值。
    function pickerModelFor(providers, providerId, held) {
      const list = pickerModelsOf(providers, providerId)
      const ids = list.map((m) => String((m && m.id) || '')).filter(Boolean)
      if (held && ids.indexOf(held) >= 0) return held
      return ids.length ? ids[0] : ''
    }
    // 当前值不在目录里（手写配置、或该渠道刚被删）也要能回显：补一个带标注的额外 option。
    function pickerOptions(list, current, unlistedLabel) {
      const items = Array.isArray(list) ? list : []
      const out = items.map((item) => h('option', { key: `opt-${item.id}`, value: item.id }, item.label || item.id))
      if (current && !items.some((item) => item.id === current)) {
        out.unshift(h('option', { key: `__unlisted-${current}`, value: current }, `${current} · ${unlistedLabel}`))
      }
      return out
    }

    /**
     * v0.12.0（R6）：监控/审查卡的 provider/model 两级选择器。
     * 目录来自 `GET /ops/catalog`（与路由链同一个源）；providers 为空（目录失败 /
     * 宿主不供列表）时两级都降级为手输，不白屏也不给填不了的空下拉。
     */
    function ProviderModelPicker(props) {
      const t = props.t
      const providers = Array.isArray(props.providers) ? props.providers : []
      const disabled = props.disabled === true
      const provider = String(props.provider || '')
      const model = String(props.model || '')
      const models = pickerModelsOf(providers, provider)
      const emit = (next) => {
        if (typeof props.onChange === 'function') props.onChange(next)
      }
      // 目录可用时换家带模型；目录不可用（两级都是手输）时不能顺手把用户已经
      // 手打的 model 抹掉，只改 provider。
      const pickProvider = (value) => emit(
        providers.length
          ? { provider: value, model: pickerModelFor(providers, value, model) }
          : { provider: value, model },
      )
      return h(
        'div',
        { className: 'dsu-picker' },
        providers.length
          ? h(
              'select',
              {
                className: 'dsu-select',
                value: provider,
                disabled,
                'aria-label': t('setProvider'),
                'data-dsu-picker': 'provider',
                onChange: (e) => pickProvider(e.target.value),
              },
              pickerOptions(providers, provider, t('setUnregistered')),
            )
          : h('input', {
              className: 'dsu-input',
              type: 'text',
              value: provider,
              disabled,
              placeholder: props.providerPlaceholder || '',
              'aria-label': t('setProvider'),
              'data-dsu-picker': 'provider',
              onChange: (e) => pickProvider(e.target.value),
            }),
        models.length
          ? h(
              'select',
              {
                className: 'dsu-select',
                value: model,
                disabled: disabled || !provider,
                'aria-label': t('setModel'),
                'data-dsu-picker': 'model',
                onChange: (e) => emit({ provider, model: e.target.value }),
              },
              pickerOptions(models, model, t('setUnregistered')),
            )
          : h('input', {
              className: 'dsu-input',
              type: 'text',
              value: model,
              disabled: disabled || !provider,
              placeholder: props.modelPlaceholder || '',
              'aria-label': t('setModel'),
              'data-dsu-picker': 'model',
              onChange: (e) => emit({ provider, model: e.target.value }),
            }),
        props.error ? h('div', { className: 'dsu-field-error' }, props.error) : null,
      )
    }

    /**
     * v0.8.1 模型路由链编辑器：形态照 dsh-prime-memory 的「全局默认链」——统一列表，
     * 第 1 行主路由、其后为回退链，每行两个下拉 + 上移/下移/删除，底部添加与清空。
     * 数据源 GET /ops/catalog：provider 目录走宿主 listProviders()，模型清单走逐
     * provider listModels()。目录拿不到（宿主无该方法、超时、或该家不供列表）时
     * 该行降级为手输——只给下拉会让不供列表的适配器把整个编辑器填不了。
     * 写入一次提交整链三个键，不留「主路由已改、降级链还是旧的」这种半截状态。
     */
    function SettingsChainEditor(props) {
      const t = props.t
      const stored = chainRowsOf(props.ops)
      const storedSig = JSON.stringify(stored)
      const [draft, setDraft] = useState(null)
      const [catalog, setCatalog] = useState(null)
      const [tick, setTick] = useState(0)
      const rows = draft || stored
      const maxChain = Number(catalog && catalog.maxChain) > 0 ? Number(catalog.maxChain) : 6
      const providers = catalog && Array.isArray(catalog.providers) ? catalog.providers : []
      const routes = catalog && Array.isArray(catalog.routes) ? catalog.routes : []
      const disabled = props.writable !== true || props.busy === true
      // 0.12.0：文案可覆盖——辅助 LLM 的回退链复用本编辑器，但用自己那套说法。
      // 未传 props.labels（或该键为空串）时逐字回落到 ops 链的既有文案，
      // 「模型路由链」那张卡的显示与写入行为零变化。
      const label = (key, fallbackKey) => {
        const custom = props.labels && props.labels[key]
        return typeof custom === 'string' && custom.trim() !== '' ? custom : t(fallbackKey)
      }
      // 目录里的 routes 是 **ops 链**的生效预览；辅助链没有对应的服务端预览，
      // 传 showEffective:false 宁可不显示，也不拿另一条链的结果冒充。
      const showEffective = props.showEffective !== false

      useEffect(() => {
        setDraft(null)
      }, [storedSig])

      useEffect(() => {
        let alive = true
        fetch(`${API}/ops/catalog`, { method: 'GET', credentials: 'same-origin' })
          .then((response) => response.json().catch(() => null))
          .then((body) => {
            if (alive && body && typeof body === 'object') setCatalog(body)
          })
          .catch(() => {
            // 目录读失败不抛白屏：两个下拉退成手输框
          })
        return () => {
          alive = false
        }
        // storedSig 也必须进依赖：真机实测只挂 tick 时，重取与写盘并发，拿回的是写前
        // 快照，「实际链」预览会停在旧路由（快照追平后没人再取一次）。
      }, [tick, storedSig])

      const apply = (next) => {
        setDraft(next)
        setTick((v) => v + 1)
        props.onSubmit(next)
      }
      const patchRow = (index, key, value) => {
        apply(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
      }
      // 换 provider 时模型必须跟着走（v0.9.0 真机反馈）：旧写法只 patch provider，
      // 上一个 provider 的 model 原样留着，配出 provider/model 错配串，调用必失败。
      // 共用 pickerModelFor：清单里还有当前值就保留，否则预填该家第一个；拿不到清单则清空。
      const pickProviderRow = (index, value) => {
        const nextModel = pickerModelFor(providers, value, rows[index].model)
        apply(rows.map((row, i) => (i === index ? { ...row, provider: value, model: nextModel } : row)))
      }
      // 手输框必须带 onChange：React 对「有 value 没 onChange」的字段当只读处理，
      // 下一次重渲染就把用户刚打的字抹回空串（真机 0.8.1 实测：blur 后读回 value=''、
      // 链也没动）。所以打字只走本地草稿，blur 才提交整链。
      const editRow = (index, key, value) => {
        setDraft(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
      }
      const commitRows = () => {
        setTick((v) => v + 1)
        props.onSubmit(rows)
      }
      const move = (index, delta) => {
        const to = index + delta
        if (to < 0 || to >= rows.length) return
        const next = rows.slice()
        const held = next[index]
        next[index] = next[to]
        next[to] = held
        apply(next)
      }
      const remove = (index) => apply(rows.filter((_row, i) => i !== index))
      const add = () => {
        if (rows.length >= maxChain) return
        apply(rows.concat([{ provider: '', model: '' }]))
      }

      // 当前值不在目录里也要能回显（手写配置、或该渠道刚被删）：补一个带标注的选项。
      // 构造走 pickerOptions（与监控卡、侧栏 LLM 块共用同一份）。

      const rowEls = rows.map((row, index) => {
        const models = pickerModelsOf(providers, row.provider)
        const manualModel = !models.length
        return h(
          'div',
          { key: `row-${index}`, className: 'dsu-chain-row', 'data-row': String(index) },
          h('span', { className: 'dsu-chain-idx' }, index === 0 ? label('primary', 'setOpsChainPrimary') : String(index + 1)),
          providers.length
            ? h(
                'select',
                {
                  className: 'dsu-select',
                  value: row.provider,
                  disabled,
                  onChange: (e) => pickProviderRow(index, e.target.value),
                },
                h('option', { key: '__none', value: '' }, label('provider', 'setOpsChainProvider')), ...pickerOptions(providers, row.provider, label('unlisted', 'setOpsChainUnlisted')),
              )
            : h('input', {
                className: 'dsu-input',
                type: 'text',
                value: row.provider,
                disabled,
                placeholder: label('providerManual', 'setOpsChainProviderManual'),
                onChange: (e) => editRow(index, 'provider', e.target.value),
                onBlur: (e) => {
                  const v = e.target.value.trim()
                  if (v === row.provider) return
                  commitRows()
                },
              }),
          manualModel
            ? h('input', {
                className: 'dsu-input',
                type: 'text',
                value: row.model,
                disabled: disabled || !row.provider,
                placeholder: label('modelManual', 'setOpsChainModelManual'),
                onChange: (e) => editRow(index, 'model', e.target.value),
                onBlur: (e) => {
                  const v = e.target.value.trim()
                  if (v === row.model) return
                  commitRows()
                },
              })
            : h(
                'select',
                {
                  className: 'dsu-select',
                  value: row.model,
                  disabled: disabled || !row.provider,
                  onChange: (e) => patchRow(index, 'model', e.target.value),
                },
                h('option', { key: '__none', value: '' }, label('model', 'setOpsChainModel')), ...pickerOptions(models, row.model, label('unlisted', 'setOpsChainUnlisted')),
              ),
          h(
            'span',
            { className: 'dsu-chain-tools' },
            h('button', { type: 'button', className: 'dsu-chain-btn', title: label('up', 'setOpsChainUp'), disabled: disabled || index === 0, onClick: () => move(index, -1) }, '↑'),
            h('button', { type: 'button', className: 'dsu-chain-btn', title: label('down', 'setOpsChainDown'), disabled: disabled || index === rows.length - 1, onClick: () => move(index, 1) }, '↓'),
            h('button', { type: 'button', className: 'dsu-chain-btn', title: label('remove', 'setOpsChainRemove'), disabled, onClick: () => remove(index) }, '×'),
          ),
        )
      })

      const effective = routes.map((r) => `${r.provider}/${r.model} · ${t(r.local === true ? 'opsLocalTag' : 'opsCloudTag')}`).join(' → ')
      return h(
        'div',
        { className: 'dsu-chain' },
        rowEls.length ? rowEls : h('div', { className: 'dsu-hint' }, label('empty', 'setOpsChainEmpty')),
        h(
          'div',
          { className: 'dsu-chain-foot' },
          h('button', { type: 'button', className: 'dsu-chain-btn', disabled: disabled || rows.length >= maxChain, onClick: add }, label('add', 'setOpsChainAdd')),
          rows.length
            ? h('button', { type: 'button', className: 'dsu-chain-btn', disabled, onClick: () => apply([]) }, label('clear', 'setOpsChainClear'))
            : null,
          rows.length >= maxChain ? h('span', { className: 'dsu-hint' }, label('max', 'setOpsChainMax').replace('N', String(maxChain))) : null,
        ),
        showEffective && effective
          ? h('div', { className: 'dsu-chain-eff' }, `${label('effective', 'setOpsChainEffective')}：${effective}`)
          : null,
      )
    }

    function ProgressUnionSettings(props) {
      const t = makeT(props)
      const scope = useUnionScope()
      const [snap, setSnap] = useState(null)
      const [draft, setDraft] = useState({})
      const [status, setStatus] = useState('')
      const [busy, setBusy] = useState(false)
      // v0.12.0（R6）：监控卡与「模型路由链」同一个目录源（GET /ops/catalog）。
      // 读失败不白屏：picker 自己降级成手输，行内再标一句「目录不可用，已切手输」。
      // catalogDown 只在「真失败」时置位——目录为空但请求成功不算不可用。
      const [catalog, setCatalog] = useState(null)
      const [catalogDown, setCatalogDown] = useState(false)

      useEffect(() => {
        let alive = true
        fetch(`${API}/ops/catalog`, { method: 'GET', credentials: 'same-origin' })
          .then((response) => {
            if (!response || response.ok === false) throw new Error(`HTTP ${response && response.status}`)
            return response.json()
          })
          .then((body) => {
            if (!alive) return
            if (body && typeof body === 'object') {
              setCatalog(body)
              setCatalogDown(false)
            }
          })
          .catch(() => {
            // 目录读失败：不抛白屏，下面按「不可用」降级为手输
            if (alive) setCatalogDown(true)
          })
        return () => {
          alive = false
        }
      }, [])

      useEffect(() => {
        if (!scope) return undefined
        let alive = true
        const read = () => {
          if (!alive) return
          try {
            setSnap(scope.getSnapshot())
          } catch (_error) {
            // 句柄随 entry 重载重建；读失败保持上一帧
          }
        }
        read()
        let off
        try {
          off = scope.subscribe(read)
        } catch (_error) {
          off = undefined
        }
        return () => {
          alive = false
          if (typeof off === 'function') {
            try {
              off()
            } catch (_error) {
              // 卸载期失败无关紧要
            }
          }
        }
      }, [scope])

      const value = (snap && snap.value) || {}
      const writable = Boolean(scope) && (!snap || snap.writable !== false)
      const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
      const assistant = asObject(value.assistant)
      const observer = asObject(value.observer)
      const todo = asObject(value.todo)
      // v0.7.5：download/toolGloss/ops 三组也要能在设置卡里拨——此前只有
      // assistant/observer/todo 进了表单，导致 ops.enabled=false 这个整块开关
      // 没有用户可达的入口（宿主不会为外部插件另生成通用表单）。
      const download = asObject(value.download)
      const toolGloss = asObject(value.toolGloss)
      const ops = asObject(value.ops)
      const buckets = { assistant, observer, todo, download, toolGloss, ops }

      // 文本/数字走草稿（避免逐字符写盘），开关与分段直接落盘（即时生效）。
      const readField = (group, key, fallback) => {
        const bucket = draft[group]
        if (bucket && Object.prototype.hasOwnProperty.call(bucket, key)) return bucket[key]
        const stored = (buckets[group] || observer)[key]
        return stored === undefined || stored === null ? fallback : stored
      }
      const setDraftField = (group, key, v) => setDraft((prev) => ({ ...prev, [group]: { ...(prev[group] || {}), [key]: v } }))
      // 脏键按「草稿值 ≠ 存值」算，不是「草稿里有这个键」：开关与分段拨完
      // 即落盘（也会先写一份乐观草稿），快照追平后那份草稿已经和存储一致，
      // 若仍计为脏，页脚会永久挂着「有未保存的改动」、点「保存」还会把同样的值
      // 再写一轮（真机 0.7.6 实测并存）。
      const dirtyKeys = (group) => {
        const bucket = buckets[group] || {}
        return Object.keys(draft[group] || {}).filter((key) => draft[group][key] !== bucket[key])
      }
      const scalarDirty = (key) => Object.prototype.hasOwnProperty.call(draft, key) && draft[key] !== value[key]

      // 宿主 ConfigForm 的写面（0.2.2 实证）：`set(field, value)` 只支持**顶层标量**
      // —— 它把 path 拼成单段 [field]，而 Config 的 volatile 是逐叶子标的（组对象
      // 本身没标），于是整对象写嵌套组一律被 settings/rejected 挡掉：
      //   Config field "ops" is not volatile
      // 症状就是“拨了开关→保存失败→值不落盘”（0.7.5 真机实测）。嵌套组必须走
      // scope.mutate 的多段 path；顺带也避免把整组铺回去——assistant 里有
      // role('secret') 的 apiKey，前端只拿到脱敏后的值，整对象写回会抹掉真密钥。
      const canMutate = () => Boolean(scope) && typeof scope.mutate === 'function'
      const writeOps = async (ops) => {
        if (!scope) {
          setStatus(t('setNoScope'))
          return false
        }
        if (!writable) {
          setStatus(t('setReadOnly'))
          return false
        }
        setBusy(true)
        try {
          const ok = await scope.mutate(ops)
          setStatus(ok === false ? t('setFailed') : t('setSaved'))
          return ok !== false
        } catch (_error) {
          setStatus(t('setFailed'))
          return false
        } finally {
          setBusy(false)
        }
      }
      const commit = async (group, patch) => {
        if (canMutate()) return writeOps([{ op: 'set', path: [group], value: patch }])
        if (!scope) {
          setStatus(t('setNoScope'))
          return false
        }
        if (!writable) {
          setStatus(t('setReadOnly'))
          return false
        }
        setBusy(true)
        try {
          const ok = await scope.set(group, patch)
          setStatus(ok === false ? t('setFailed') : t('setSaved'))
          return ok !== false
        } catch (_error) {
          setStatus(t('setFailed'))
          return false
        } finally {
          setBusy(false)
        }
      }
      // 单字段落盘：有 mutate 就只写这一条 path，老宿主才退回整组铺回。
      const commitNow = (group, base, key, next) => {
        if (canMutate()) return void writeOps([{ op: 'set', path: [group, key], value: next }])
        return void commit(group, { ...(base || {}), [key]: next })
      }
      // 路由链整块提交（v0.8.1）：三个键一起写，不留「主路由已改、降级链还是旧的」。
      // 不成对的行（只选了 provider 没选 model）不入库：链构建本来也会剔除它，
      // 写进去只会让下次打开看到一个填不动的幽灵行。
      // 只能走 mutate 的多段 path：嵌套组不能整组铺回（宿主只认 volatile 叶子，
      // `Config field "ops" is not volatile` 是 0.7.5 的真机实测），本仓的写面闸
      // settings.test 就是拿这条拦它的，所以这里不留 commit('ops', …) 分支。
      const commitChain = (rows) => {
        if (!canMutate()) {
          setStatus(t('setNoScope'))
          return
        }
        const list = Array.isArray(rows) ? rows : []
        const primary = list[0] || { provider: '', model: '' }
        const fallbacks = list.slice(1)
          .filter((row) => row && row.provider && row.model)
          .map((row) => ({ provider: String(row.provider), model: String(row.model) }))
        void writeOps([
          { op: 'set', path: ['ops', 'routeProvider'], value: String(primary.provider || '') },
          { op: 'set', path: ['ops', 'routeModel'], value: String(primary.model || '') },
          { op: 'set', path: ['ops', 'fallbacks'], value: fallbacks },
        ])
      }
      // 0.12.0：辅助 LLM 的回退链整块提交——同样是三个键一起写（主路由两键 + 链），
      // 不留「主路由已改、回退链还是旧的」这种半截状态。只能走 mutate 的多段 path：
      // 嵌套组整组铺回会被宿主 settings/rejected 拒（理由见上方 commitChain）。
      const commitAssistantChain = (rows) => {
        if (!canMutate()) {
          setStatus(t('setNoScope'))
          return
        }
        const list = Array.isArray(rows) ? rows : []
        const primary = list[0] || { provider: '', model: '' }
        const fallbacks = list.slice(1)
          .filter((row) => row && row.provider && row.model)
          .map((row) => ({ provider: String(row.provider), model: String(row.model) }))
        void writeOps([
          { op: 'set', path: ['assistant', 'provider'], value: String(primary.provider || '') },
          { op: 'set', path: ['assistant', 'model'], value: String(primary.model || '') },
          { op: 'set', path: ['assistant', 'fallbacks'], value: fallbacks },
        ])
      }
      const flush = async () => {
        for (const group of ['assistant', 'observer', 'todo', 'download', 'toolGloss', 'ops']) {
          const keys = dirtyKeys(group)
          if (!keys.length) continue
          if (canMutate()) {
            await writeOps(keys.map((key) => ({ op: 'set', path: [group, key], value: draft[group][key] })))
          } else {
            await commit(group, { ...(buckets[group] || {}), ...draft[group] })
          }
        }
        setDraft({})
      }

      const textInput = (group, key, fallback, placeholder) =>
        h('input', {
          className: 'dsu-input',
          type: 'text',
          value: String(readField(group, key, fallback) ?? ''),
          placeholder: placeholder || '',
          disabled: !writable,
          onChange: (e) => setDraftField(group, key, e.target.value),
        })
      const secretInput = (group, key, placeholder) =>
        h('input', {
          className: 'dsu-input',
          type: 'password',
          value: String(readField(group, key, '') ?? ''),
          placeholder: placeholder || '',
          disabled: !writable,
          onChange: (e) => setDraftField(group, key, e.target.value),
        })
      const numberInput = (group, key, fallback, step, unit) => [
        h('input', {
          key: 'input',
          className: 'dsu-input',
          type: 'number',
          step,
          value: String(readField(group, key, fallback)),
          disabled: !writable,
          onChange: (e) => setDraftField(group, key, Number(e.target.value)),
        }),
        unit ? h('span', { key: 'unit', className: 'dsu-unit' }, unit) : null,
      ]
      // 0.13.0：顶层标量输入（staleMs/idleEndMs/fileStaleMs 不属于任何分组，
      // 宿主 mutate 的 path 是单段）。改完立即落盘，与 todoSync/notifyMajorChanges 同式。
      const topNumberInput = (key, fallback, step, unit) => [
        h('input', {
          key: 'input',
          className: 'dsu-input',
          type: 'number',
          step,
          value: String(Object.prototype.hasOwnProperty.call(draft, key)
            ? draft[key]
            : (value[key] === undefined || value[key] === null ? fallback : value[key])),
          disabled: !writable,
          onChange: (e) => {
            const next = Number(e.target.value)
            setDraft((prev) => ({ ...prev, [key]: next }))
            void commit(key, next)
          },
        }),
        unit ? h('span', { key: 'unit', className: 'dsu-unit' }, unit) : null,
      ]
      const switchInput = (group, base, key, fallback) =>
        h(SettingsSwitch, {
          checked: readField(group, key, fallback) !== false,
          disabled: !writable || busy,
          onChange: (v) => {
            setDraftField(group, key, v)
            commitNow(group, base, key, v)
          },
        })
      const segmentInput = (group, base, key, fallback, options) =>
        h(SettingsSegment, {
          value: readField(group, key, fallback),
          disabled: !writable || busy,
          options,
          onChange: (v) => {
            setDraftField(group, key, v)
            commitNow(group, base, key, v)
          },
        })

      const hasDirty = ['assistant', 'observer', 'todo', 'download', 'toolGloss', 'ops'].some((g) => dirtyKeys(g).length > 0) || scalarDirty('todoSync') || scalarDirty('notifyMajorChanges') ||
        ['staleMs', 'idleEndMs', 'fileStaleMs', 'goalCheckpointSteps', 'goalAutoSteps', 'segmentSteps', 'goalCheckpointMode', 'goalCheckpointHistoryGate'].some((k) => scalarDirty(k))
      const mode = readField('assistant', 'mode', '')
      const authority = readField('assistant', 'authority', 'both')

      // ── 监控/审查 LLM 的 provider/model（R6）────────────────────────────────
      // 目录读得到才做注册校验：读不到时一律不判「未注册」（否则网络抖一下就把
      // 合法配置标红）。该家不供模型清单时只校验 provider，model 手输不算未注册。
      const catalogProviders = catalog && Array.isArray(catalog.providers) ? catalog.providers : []
      const catalogRead = catalogProviders.length > 0
      const assistantProvider = String(readField('assistant', 'provider', '') || '')
      const assistantModel = String(readField('assistant', 'model', '') || '')
      const catalogModels = pickerModelsOf(catalogProviders, assistantProvider)
      const providerKnown = catalogProviders.some((p) => p && p.id === assistantProvider)
      const modelKnown = catalogModels.length === 0 || catalogModels.some((m) => m && m.id === assistantModel)
      const assistantUnregistered = mode === 'registered'
        && catalogRead
        && assistantProvider !== ''
        && (!providerKnown || !modelKnown)
      // 一键沿用路由链主路由：与表单同一写入路径（ops 组下的叶子 path），
      // 不另开旁路，避免「设置页改了但配置没动」。
      const useRoutePrimary = () => {
        const routeProvider = String(ops.routeProvider || '')
        const routeModel = String(ops.routeModel || '')
        if (routeProvider === '' && routeModel === '') return
        setDraftField('assistant', 'provider', routeProvider)
        setDraftField('assistant', 'model', routeModel)
        if (canMutate()) {
          void writeOps([
            { op: 'set', path: ['assistant', 'provider'], value: routeProvider },
            { op: 'set', path: ['assistant', 'model'], value: routeModel },
          ])
        } else {
          void commitNow('assistant', assistant, 'provider', routeProvider)
          void commitNow('assistant', assistant, 'model', routeModel)
        }
      }

      return h(
        'div',
        { className: 'dsu-set' },
        h(
          'div',
          { className: 'dsu-topline' },
          h('span', { className: writable ? 'dsu-chip' : 'dsu-chip dsu-chip-warn' }, writable ? t('setLive') : t('setReadOnly')),
          h('span', { className: 'dsu-hint' }, writable ? t('setTopHint') : t('setNoScope')),
        ),
        h(
          SettingsCard,
          { title: t('setOpsGroup'), badge: t('setOpsBadge'), hint: t('setOpsHint') },
          h(SettingsRow, { label: t('setOpsEnabled') }, switchInput('ops', ops, 'enabled', true)),
          h(SettingsRow, { label: t('setOpsChain'), hint: t('setOpsChainHint') },
            h(SettingsChainEditor, {
              t,
              ops,
              writable,
              busy,
              onSubmit: commitChain,
            })),
          h(SettingsRow, { label: t('setOpsPreferLocal'), hint: t('setOpsPreferLocalHint') }, switchInput('ops', ops, 'preferLocal', true)),
          // 0.18.0 R4：思考强度下拉。空 = 不带推理字段（沿用宿主默认）；其余原样透传。
          h(SettingsRow, { label: t('setOpsEffort'), hint: t('setOpsEffortHint') },
            segmentInput('ops', ops, 'thinkingEffort', '', [
              ['', t('setOpsEffortDefault')],
              ['off', 'off'],
              ['low', 'low'],
              ['medium', 'medium'],
              ['high', 'high'],
            ])),
          h(SettingsRow, { label: t('setNotifyMajor'), hint: t('setNotifyMajorHint') },
            h(SettingsSwitch, {
              checked: Object.prototype.hasOwnProperty.call(draft, 'notifyMajorChanges') ? draft.notifyMajorChanges : value.notifyMajorChanges !== false,
              disabled: !writable || busy,
              onChange: (v) => { setDraft((prev) => ({ ...prev, notifyMajorChanges: v })); void commit('notifyMajorChanges', v) },
            })),
        ),
        h(
          SettingsCard,
          { title: t('setLlmGroup'), badge: t('setLlmBadge'), hint: t('setLlmHint') },
          h(SettingsRow, { label: t('setMode') },
            segmentInput('assistant', assistant, 'mode', '', [['', t('setModeOff')], ['registered', t('setModeRegistered')], ['direct', t('setModeDirect')]])),
          // registered：provider/model 两级下拉（目录与路由链同源），换家自动带模型；
          // 目录失败或该家不供清单时 picker 自己降级为手输，不留空下拉。
          mode === 'registered'
            ? h(SettingsRow, { label: t('setProvider'), hint: t('setProviderHint') },
                h(ProviderModelPicker, {
                  providers: catalogProviders,
                  provider: assistantProvider,
                  model: assistantModel,
                  disabled: !writable || busy,
                  onChange: (next) => {
                    setDraftField('assistant', 'provider', next.provider)
                    setDraftField('assistant', 'model', next.model)
                  },
                  t,
                  error: assistantUnregistered ? t('setAssistantUnregistered') : '',
                  providerPlaceholder: 'local-35',
                  modelPlaceholder: 'Qwen3.6-35B-A3B',
                }))
            : null,
          mode === 'registered' && catalogDown && !catalogRead
            ? h('div', { className: 'dsu-warn-line' }, t('setAssistantCatalogDown'))
            : null,
          // 目录读不到时不误判「未注册」；这里只在真填不全时提示（保留唯一一条泛化提示）。
          mode === 'registered' && (!String(readField('assistant', 'provider', '')).trim() || !String(readField('assistant', 'model', '')).trim())
            ? h('div', { className: 'dsu-warn-line' }, t('setAssistantIncomplete'))
            : null,
          mode === 'registered'
            ? h('div', { className: 'dsu-actions' },
                h('button', {
                  type: 'button',
                  className: 'dsu-btn',
                  disabled: !writable || busy || String(ops.routeProvider || '') === '',
                  onClick: useRoutePrimary,
                }, t('setUseRoute')))
            : null,
          // 0.12.0：registered 模式的有序回退链。复用 ops 的路由链编辑器（同一份增删/
          // 排序/换家带模型/目录降级逻辑），只把文案换成监控面说法、并关掉「实际链」
          // 预览——目录里的 routes 是 ops 链的，拿它冒充辅助链就是假信息。
          mode === 'registered'
            ? h(SettingsRow, { label: t('setAssistantChain'), hint: t('setAssistantChainHint') },
                h(SettingsChainEditor, {
                  t,
                  writable,
                  busy,
                  ops: {
                    routeProvider: assistantProvider,
                    routeModel: assistantModel,
                    fallbacks: readField('assistant', 'fallbacks', []),
                  },
                  onSubmit: commitAssistantChain,
                  showEffective: false,
                  labels: {
                    primary: t('setAssistantChainPrimary'),
                    add: t('setAssistantChainAdd'),
                    clear: t('setAssistantChainClear'),
                    empty: t('setAssistantChainEmpty'),
                    max: t('setAssistantChainMax'),
                  },
                }))
            : null,
          // direct：端点自建，provider/model 仍手输（目录与它无关）。
          mode === 'direct' ? h(SettingsRow, { label: t('setModel') }, textInput('assistant', 'model', '', 'qwen2.5-3b')) : null,
          mode === 'direct' ? h(SettingsRow, { label: t('setBaseUrl') }, textInput('assistant', 'baseUrl', '', 'http://127.0.0.1:8000/v1')) : null,
          mode === 'direct' ? h(SettingsRow, { label: t('setApiKey'), hint: t('setApiKeyHint') }, secretInput('assistant', 'apiKey', assistant.hasApiKey ? '••••••' : '')) : null,
          mode === ''
            ? null
            : h(SettingsRow, { label: t('setAuthority') },
                segmentInput('assistant', assistant, 'authority', 'both', [['both', t('setAuthorityBoth')], ['slots', t('setAuthoritySlots')], ['rounds', t('setAuthorityRounds')]])),
          mode === '' ? null : h(SettingsRow, { label: t('setInterval'), hint: t('setIntervalHint') }, numberInput('assistant', 'minIntervalMs', 90000, 1000, 'ms')),
          // 0.13.0：单条路由超时预算。0 = 按 provider 分档（本地 90s / 远端 30s）。
          mode === '' ? null : h(SettingsRow, { label: t('setTimeoutMs'), hint: t('setTimeoutMsHint') }, numberInput('assistant', 'timeoutMs', 0, 1000, 'ms')),
          mode === '' ? null : h(SettingsRow, { label: t('setAutoApply') }, switchInput('assistant', assistant, 'autoApply', true)),
        ),
        h(
          SettingsCard,
          { title: t('setObserverGroup'), badge: t('setObserverBadge'), hint: t('setObserverHint') },
          h(SettingsRow, { label: t('setObserverEnabled') }, switchInput('observer', observer, 'enabled', true)),
          h(SettingsRow, { label: t('setObserverDetail'), hint: t('setObserverDetailHint') },
            segmentInput('observer', observer, 'detail', 'lean', [[ 'lean', t('setObserverDetailLean') ], [ 'full', t('setObserverDetailFull') ]])),
          h(SettingsRow, { label: t('setMaxIdleSteps') }, numberInput('observer', 'maxIdleSteps', 6, 1, '步')),
          h(SettingsRow, { label: t('setMaxIdleMs') }, numberInput('observer', 'maxIdleMs', 180000, 1000, 'ms')),
          h(SettingsRow, { label: t('setHeartbeatMaxMs'), hint: t('setHeartbeatMaxMsHint') }, numberInput('observer', 'heartbeatMaxMs', 100000, 10000, 'ms')),
          h(SettingsRow, { label: t('setHeartbeatSteps'), hint: t('setHeartbeatStepsHint') }, numberInput('observer', 'heartbeatSteps', 3, 1, '步')),
          h(SettingsRow, { label: t('setAutoSyncCurrent') }, switchInput('observer', observer, 'autoSyncCurrent', true)),
          h(SettingsRow, { label: t('setAutoSyncThrottleMs') }, numberInput('observer', 'autoSyncThrottleMs', 20000, 1000, 'ms')),
          h(SettingsRow, { label: t('setMaxItems') }, numberInput('observer', 'maxItems', 12, 1, '项')),
          h(SettingsRow, { label: t('setRefreshMs'), hint: t('setRefreshMsHint') }, numberInput('observer', 'refreshMs', 100000, 5000, 'ms')),
          h(SettingsRow, { label: t('setEmitSalience'), hint: t('setEmitSalienceHint') }, numberInput('observer', 'emitSalience', 0.8, 0.05, '')),
          // 0.13.0：大幅不符升级阈值（0=关闭升级，退回 0.12.x 只喂增量不改板）。
          h(SettingsRow, { label: t('setEscalateMismatchCount'), hint: t('setEscalateMismatchCountHint') }, numberInput('observer', 'escalateMismatchCount', 3, 1, '项')),
          // 0.13.0：停滞判定阈值（原硬编码常量）。
          h(SettingsRow, { label: t('setStaleMs'), hint: t('setStaleMsHint') }, topNumberInput('staleMs', 600000, 1000, 'ms')),
          h(SettingsRow, { label: t('setIdleEndMs'), hint: t('setIdleEndMsHint') }, topNumberInput('idleEndMs', 600000, 1000, 'ms')),
          h(SettingsRow, { label: t('setFileStaleMs'), hint: t('setFileStaleMsHint') }, topNumberInput('fileStaleMs', 120000, 1000, 'ms')),
          // goal 轮检查点：跑到步数就提示收段（建议而非强制）。
          h(SettingsRow, { label: t('setGoalCheckpointSteps'), hint: t('setGoalCheckpointStepsHint') }, topNumberInput('goalCheckpointSteps', 30, 1, '步')),
          h(SettingsRow, { label: t('setGoalCheckpointMode'), hint: t('setGoalCheckpointModeHint') },
            h(SettingsSegment, {
              value: Object.prototype.hasOwnProperty.call(draft, 'goalCheckpointMode') ? draft.goalCheckpointMode : (value.goalCheckpointMode === undefined ? 'suggest' : value.goalCheckpointMode),
              disabled: !writable || busy,
              options: [['off', t('setGoalCheckpointOff')], ['suggest', t('setGoalCheckpointSuggest')], ['require', t('setGoalCheckpointRequire')]],
              onChange: (v) => { setDraft((prev) => ({ ...prev, goalCheckpointMode: v })); void commit('goalCheckpointMode', v) },
            })),
          h(SettingsRow, { label: t('setGoalCheckpointHistoryGate'), hint: t('setGoalCheckpointHistoryGateHint') },
            h(SettingsSwitch, {
              checked: Object.prototype.hasOwnProperty.call(draft, 'goalCheckpointHistoryGate') ? draft.goalCheckpointHistoryGate : value.goalCheckpointHistoryGate !== false,
              disabled: !writable || busy,
              onChange: (v) => { setDraft((prev) => ({ ...prev, goalCheckpointHistoryGate: v })); void commit('goalCheckpointHistoryGate', v) },
            })),
          h(SettingsRow, { label: t('setGoalAutoSteps'), hint: t('setGoalAutoStepsHint') }, topNumberInput('goalAutoSteps', 40, 1, '步')),
          h(SettingsRow, { label: t('setSegmentSteps'), hint: t('setSegmentStepsHint') }, topNumberInput('segmentSteps', 30, 1, '步')),
        ),
        h(
          SettingsCard,
          { title: t('setDlGroup'), badge: t('setDlBadge'), hint: t('setDlHint'), defaultOpen: false },
          h(SettingsRow, { label: t('setDlEnabled') }, switchInput('download', download, 'enabled', true)),
          h(SettingsRow, { label: t('setDlSubBar'), hint: t('setDlSubBarHint') }, switchInput('download', download, 'showSubBar', true)),
          h(SettingsRow, { label: t('setDlBg') }, switchInput('download', download, 'markBackground', true)),
          h(SettingsRow, { label: t('setDlTtlMs') }, numberInput('download', 'ttlMs', 480000, 1000, 'ms')),
          h(SettingsRow, { label: t('setGlossEnabled') }, switchInput('toolGloss', toolGloss, 'enabled', true)),
          h(SettingsRow, { label: t('setGlossNarrate') }, switchInput('toolGloss', toolGloss, 'softNarrate', true)),
          h(SettingsRow, { label: t('setGlossMaxLen') }, numberInput('toolGloss', 'maxLen', 46, 1, '')),
        ),
        h(
          SettingsCard,
          { title: t('setTodoGroup'), badge: t('setTodoSync'), hint: t('setTodoHint'), defaultOpen: false },
          h(SettingsRow, { label: t('setTodoSync') },
            h(SettingsSegment, {
              value: Object.prototype.hasOwnProperty.call(draft, 'todoSync') ? draft.todoSync : (value.todoSync === undefined ? 'reconcile' : value.todoSync),
              disabled: !writable || busy,
              options: [['off', t('setTodoOff')], ['mirror', t('setTodoMirror')], ['reconcile', t('setTodoReconcile')]],
              onChange: (v) => { setDraft((prev) => ({ ...prev, todoSync: v })); void commit('todoSync', v) },
            })),
          h(SettingsRow, { label: t('setTodoReconcileMs') }, numberInput('todo', 'maxReconcileIntervalMs', 60000, 1000, 'ms')),
          h(SettingsRow, { label: t('setTodoThrottleMs') }, numberInput('todo', 'mirrorThrottleMs', 200, 1, 'ms')),
          h(SettingsRow, { label: t('setMaxMirrorItems'), hint: t('setMaxMirrorItemsHint') }, numberInput('todo', 'maxMirrorItems', 0, 1, '项')),
          h('div', { className: 'dsu-hint' }, t('setTodoWriteNote')),
        ),
        h(
          SettingsCard,
          { title: t('setApiGroup'), badge: t('setApiBadge'), hint: t('setApiHint'), defaultOpen: false },
          h('div', { className: 'dsu-api' },
            h('div', null, h('b', null, t('setApiService')), "ctx.get('progressAnchor').get(sessionId) / .list()"),
            h('div', null, h('b', null, t('setApiAnchor')), 'GET /progress-union/anchor?sessionId=<id>'),
            h('div', null, h('b', null, t('setApiSnapshot')), 'GET /progress-union/snapshot?sessionId=<id>'),
            h('div', null, h('b', null, t('setApiStatus')), 'GET /dsh-progress/status?sessionId=<id>'),
          ),
        ),
        h(
          'div',
          { className: 'dsu-actions' },
          h('button', { type: 'button', className: 'dsu-btn dsu-btn-primary', disabled: !hasDirty || busy || !writable, onClick: () => void flush() }, busy ? t('setSaving') : t('setSave')),
          h('button', {
            type: 'button',
            className: 'dsu-btn',
            disabled: !hasDirty || busy,
            onClick: () => {
              setDraft({})
              setStatus('')
            },
          }, t('setReset')),
          h('span', { className: 'dsu-hint dsu-spacer' }, hasDirty ? t('setDirty') : ''),
          status ? h('span', { className: 'dsu-hint' }, status) : null,
        ),
        // star 快车道行（内联手写，_tools/star-row 阶梯；改本段无效，回 gens/inline.star-panel.js 真源）
        h('div', {
          key: 'dsh-star-settings',
          ref: (n) => { if (n && !n.firstChild && window.__StarPanel) n.appendChild(window.__StarPanel.mount()) },
        }),
      )
    }
    function ProgressSidePanel(props) {
      const t = makeT(props)
      const { sessionId } = props
      const { snapshot, setSnapshot, error: readError, lastSyncAt, refresh } = useProgressData(sessionId)
      const usageView = usageSummary(useSessionUsage(sessionId, props.usage))
      const [saving, setSaving] = useState(false)
      const [actionError, setActionError] = useState('')
      const revisionRef = useRef(0)

      useEffect(() => {
        if (!sessionId) return undefined
        // Opening the board enables agent updates for this session. There is
        // deliberately no cleanup: collapsing the sidebar, switching tabs or
        // opening the full main panel must not silently disable the tool.
        setPanelActive(sessionId, true)
        return undefined
      }, [sessionId])

      const enableAuto = async () => {
        await setAgentEnabled(sessionId, true)
        refresh()
      }

      useEffect(() => {
        revisionRef.current = snapshot?.revision ?? 0
      }, [snapshot?.revision])

      const mutate = useCallback(
        async (changes) => {
          if (!sessionId) return false
          setSaving(true)
          setActionError('')
          try {
            let result = await postChanges(sessionId, revisionRef.current, changes)
            if (result.response.status === 409 && result.body?.snapshot) {
              revisionRef.current = result.body.snapshot.revision
              setSnapshot(result.body.snapshot)
              result = await postChanges(sessionId, revisionRef.current, changes)
            }
            const { response, body } = result
            if (!response.ok || !body || body.ok === false) {
              if (body?.snapshot) {
                revisionRef.current = body.snapshot.revision
                setSnapshot(body.snapshot)
              }
              throw new Error(body?.error || `HTTP ${response.status}`)
            }
            revisionRef.current = body.revision
            setSnapshot(body)
            broadcastProgress(sessionId, body)
            const addedTitles = (Array.isArray(changes) ? changes : [])
              .filter((change) => change && !change.id && !change.remove && typeof change.title === 'string')
              .map((change) => change.title.trim())
              .filter(Boolean)
            if (addedTitles.length > 0 && body.notified !== true && body.noticeMerged !== true) {
              // v0.7.0 R4：服务端已经把「板结构变了」递进输入队列（notified=true）、或本回合
              // 已经提醒过被合并（noticeMerged=true）时，客户端不再另发一条 wake
              // 消息 —— 同一次改板在队列里只留一条。
              props.wakeAgent?.(
                sessionId,
                `我在进度板新增了任务。请按新任务推进。`,
              )
            }
            return true
          } catch (caught) {
            setActionError(errorText(caught))
            return false
          } finally {
            setSaving(false)
          }
        },
        [sessionId, setSnapshot],
      )

      // v0.7.0 R3：侧边栏 LLM 操作落盘后，直接拿 /ops 回执里的 snapshot 刷新本板
      // （不再多发一次 GET），同时广播给 dock/头部按钮。
      const applyRemoteSnapshot = useCallback(
        (snap) => {
          if (!snap) return
          if (typeof snap.revision === 'number') revisionRef.current = snap.revision
          setSnapshot(snap)
          broadcastProgress(sessionId, snap)
        },
        [sessionId, setSnapshot],
      )


      const items = snapshot?.items || []
      const latestDone = items
        .filter((item) => item.status === 'done')
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      const otherDone = items
        .filter((item) => item.status === 'done' && item.id !== latestDone?.id)
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt)
      const current = items.find((item) => item.status === 'doing') || items.find((item) => item.status === 'blocked')
      const pending = items.filter(
        (item) => (item.status === 'todo' || item.status === 'blocked') && item.id !== current?.id,
      )

      if (!sessionId) {
        return h(
          'div',
          { className: 'pb-side' },
          h('style', null, CSS),
          h('div', { className: 'pb-side-empty' }, t('noSessionBody')),
        )
      }

      const mirrorLine = formatMirrorLine(snapshot?.todo?.mirrorReport, t)

      return h(
        React.Fragment,
        null,
        h('style', null, CSS),
        h(
          'div',
          { className: 'pb-side' },
          h(
            'div',
            { className: 'pb-side-head' },
            h('h2', { className: 'pb-side-title' }, t('nav')),
            h(
              'div',
              { className: 'pb-side-head-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: snapshot?.enabled === false ? 'pb-btn pb-btn-primary' : 'pb-btn',
                  title: t('autoHint'),
                  onClick: async () => {
                    await setAgentEnabled(sessionId, snapshot?.enabled === false)
                    refresh()
                  },
                },
                snapshot?.enabled === false ? t('autoOff') : t('autoOn'),
              ),
            ),
          ),
          h('p', { className: 'pb-side-sub' }, t('subtitle')),
          mirrorLine
            ? h('p', { className: 'pb-side-sub pb-side-mirror', title: t('mirrorHiddenHint') }, mirrorLine)
            : null,
          snapshot?.restoredFrom
            ? h(
                'div',
                { className: 'pb-side-restore' },
                t('sideRestore')
                  .replace('{seq}', String(snapshot.restoredFrom.seq))
                  .replace('{revision}', String(snapshot.restoredFrom.revision))
                  .replace('{n}', String(snapshot.restoredFrom.items || 0)),
              )
            : null,
          readError ? h('div', { className: 'pb-side-error' }, `${t('readError')}${readError}`) : null,
          h(LlmAssistNotice, { assistant: snapshot?.assistant, t: props.t }),
          actionError ? h('div', { className: 'pb-side-error' }, `${t('saveError')}${actionError}`) : null,
          usageView
            ? h(
                'div',
                { className: 'pb-usage', title: usageTooltip(usageView, t) },
                h('span', { className: 'pb-usage-label' }, t('usageTotal')),
                h('b', null, `${formatTokens(usageView.total)} tok`),
                usageView.cost == null
                  ? null
                  : h('span', { className: 'pb-usage-cost' }, `≈ ${formatCny(usageView.cost)}`),
              )
            : null,
          snapshot?.enabled === false
            ? h(
                'div',
                { className: 'pb-side-error' },
                `${t('autoWarn')} `,
                h('button', { type: 'button', className: 'pb-side-link', onClick: enableAuto }, t('autoEnable')),
              )
            : null,
          !snapshot
            ? h('div', { className: 'pb-loading' }, t('loading'))
            : h(
                React.Fragment,
                null,
                h(
                  'section',
                  { className: 'pb-side-section' },
                  h(
                    'div',
                    { className: 'pb-side-label' },
                    h('span', null, t('sideCompleted')),
                    h('span', null, `${items.filter((item) => item.status === 'done').length}`),
                  ),
                  latestDone
                    ? h(
                        'div',
                        { className: 'pb-side-card pb-side-done-card' },
                        h(
                          'div',
                          { className: 'pb-side-task-head' },
                          h('span', { className: 'pb-side-check' }, '✓'),
                          h('span', { className: 'pb-side-done-title' }, latestDone.title),
                          h('span', { className: 'pb-side-meta' }, '100%'),
                        ),
                        latestDone.approach
                          ? h(
                              'div',
                              { className: 'pb-side-detail-line' },
                              h('b', null, t('approach')),
                              `：${latestDone.approach}`,
                            )
                          : null,
                        latestDone.note ? h('p', { className: 'pb-side-note' }, latestDone.note) : null,
                        h(
                          'div',
                          { className: 'pb-side-detail-line' },
                          `${t('lastUpdate')} ${new Date(latestDone.updatedAt).toLocaleString()}`,
                        ),
                      )
                    : h('div', { className: 'pb-side-empty' }, t('sideEmptyDone')),
                  otherDone.length
                    ? h(
                        'details',
                        { className: 'pb-side-done-all' },
                        h('summary', null, `${t('sideAllDone')} (${otherDone.length})`),
                        otherDone.map((item) =>
                          h(
                            'details',
                            { key: item.id, className: 'pb-side-done-item' },
                            h(
                              'summary',
                              null,
                              h('span', { className: 'pb-side-check' }, '✓'),
                              h('span', { className: 'pb-side-done-title' }, item.title),
                              h('span', { className: 'pb-side-meta' }, '100%'),
                            ),
                            item.approach
                              ? h(
                                  'div',
                                  { className: 'pb-side-detail-line' },
                                  h('b', null, t('approach')),
                                  `：${item.approach}`,
                                )
                              : null,
                            item.note ? h('p', { className: 'pb-side-note' }, item.note) : null,
                            h(
                              'div',
                              { className: 'pb-side-detail-line' },
                              `${t('lastUpdate')} ${new Date(item.updatedAt).toLocaleString()}`,
                            ),
                          ),
                        ),
                      )
                    : null,
                ),
                h(
                  'section',
                  { className: 'pb-side-section' },
                  h(
                    'div',
                    { className: 'pb-side-label' },
                    h('span', null, t('sideDetails')),
                    current ? h('span', null, `${current.percent}%`) : null,
                  ),
                  current
                    ? h(SideTaskEditor, {
                        key: current.id,
                        item: current,
                        t,
                        disabled: saving,
                        onPatch: (fields) => mutate([{ id: current.id, ...fields }]),
                      })
                    : h('div', { className: 'pb-side-empty' }, t('noDoing')),
                ),
                h(
                  'section',
                  { className: 'pb-side-section' },
                  h(
                    'div',
                    { className: 'pb-side-label' },
                    h('span', null, t('sidePending')),
                    h('span', null, `${pending.length}`),
                  ),
                  pending.length
                    ? pending.map((item) =>
                        h(SideTaskEditor, {
                          key: item.id,
                          item,
                          t,
                          disabled: saving,
                          onPatch: (fields) => mutate([{ id: item.id, ...fields }]),
                        }),
                      )
                    : h('div', { className: 'pb-side-empty' }, t('sideEmptyPending')),
                ),
                h(AddTask, {
                  t,
                  disabled: saving,
                  onAdd: (title) =>
                    mutate([{ title, status: 'todo', percent: 0, current: '', next: '', approach: '', note: '' }]),
                }),
                h(LlmOpsBlock, {
                  t,
                  sessionId,
                  disabled: saving,
                  onApplied: applyRemoteSnapshot,
                  onError: setActionError,
                  tidy: snapshot.tidy,
                  doneCount: items.filter((item) => item.status === 'done').length,
                  onRefresh: refresh,
                }),
                h(
                  'footer',
                  { className: 'pb-side-footer' },
                  h('button', { type: 'button', className: 'pb-side-link', onClick: refresh }, t('refresh')),
                  h('span', null, `${t('revision')} ${snapshot.revision}`),
                  h(
                    'span',
                    null,
                    `${t('lastSync')} ${
                      lastSyncAt
                        ? new Date(lastSyncAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })
                        : '—'
                    }`,
                  ),
                  h('span', null, snapshot.persistent ? t('saved') : t('memoryOnly')),
                ),
                // star 快车道行（内联手写，_tools/star-row 阶梯；改本段无效，回 gens/inline.star-panel.js 真源）
                h('div', {
                  key: 'dsh-star-panel',
                  ref: (n) => { if (n && !n.firstChild && window.__StarPanel) n.appendChild(window.__StarPanel.mount()) },
                }),
              ),
        ),
      )
    }

    return {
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
          const service = surface === 'bar' ? betterSidebarRef.service : null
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
        const betterSidebarRef = { service: null }

        const activeBetterSidebarTabId = () => {
          const service = betterSidebarRef.service
          if (!service || typeof service.getSnapshot !== 'function') return ''
          let state = null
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
          const service = betterSidebarRef.service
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

        const registerOnNative = () => {
          if (surface !== 'none') return
          surface = 'native'
          const disposers = []
          safeEffect(
            'right sidebar type',
            () => {
              const dispose = ctx.sidebarRightTabs.register({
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
              })
              disposers.push(dispose)
              return dispose
            },
          )
          safeEffect(
            'right sidebar body',
            () => {
              const dispose = ctx.slots.inject('sidebar.right.pane.tab', () =>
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
              )
              disposers.push(dispose)
              return dispose
            },
          )
          nativeDisposer = () => {
            for (const dispose of disposers) {
              try {
                if (typeof dispose === 'function') dispose()
              } catch (_error) {
                // 半拆的原生座位不能挡住交接
              }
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
        const registerOnBar = (service) => {
          if (!service || typeof service.registerTab !== 'function') return
          if (surface === 'bar') return
          if (surface === 'native') {
            // 交接：原生面整体让位（类型 + 座位一起释放）。BS 随后把本板镜像成宿主
            // 原生引导卡，引导页因此只剩一张「进度板」；裸宿主上永不走这一支。
            const release = nativeDisposer
            nativeDisposer = null
            try {
              if (release) release()
            } catch (_error) {
              // 半拆的原生座位不能挡住交接
            }
            console.info('[progress-union] surface=bar（自 native 交接）')
          } else {
            console.info('[progress-union] surface=bar')
          }
          surface = 'bar'
          betterSidebarRef.service = service
          // disposer 绑插件作用域（与 dsh-brief-sidebar 同式），不绑到达上下文。
          ctx.effect(
            () =>
              service.registerTab({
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
              }),
            'progress-union: better-sidebar tab',
          )
        }

        try {
          ctx.inject(['betterSidebar'], (bs) => {
            registerOnBar(bs.betterSidebar)
          })
        } catch (error) {
          console.warn('[progress-union] better-sidebar tab 注册失败', error)
        }

        // 原生面最后落：BS 已就绪时上面那步是同步回调，surface 已是 'bar'，这里直接
        // 返回；BS 后到时先落原生面，到达后再由 registerOnBar 交接回 bar。
        registerOnNative()
      },
    }
  },
})
