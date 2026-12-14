/* 状态标签映射 + 面板 CSS 串。 */
export const STATUS_KEYS = ['todo', 'doing', 'done', 'blocked']

export const STATUS_LABEL = {
  todo: 'statusTodo',
  doing: 'statusDoing',
  done: 'statusDone',
  blocked: 'statusBlocked',
}


export const CSS = `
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
