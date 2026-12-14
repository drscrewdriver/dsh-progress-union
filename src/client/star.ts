import { NS } from './core.js'
import { en, zh } from './locales.js'

/* 星标面板的内联实现（__STAR_INLINE__ 区块原样搬入；生成器见 _tools/star-row 计划）。 */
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
  var STAR_VERSION = "0.26.14-rc.1"; /* ladder:ver */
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
  function footItem(d, tag, text, href = '') {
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
