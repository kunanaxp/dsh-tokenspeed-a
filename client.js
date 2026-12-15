/**
 * dsh-tokenspeed-a — 客户端半侧（浏览器 bundle，经 window.__ModuleLoader__ 加载）。
 *
 * 在 composer 停靠区（输入框下方那一行统计胶囊）加一枚"输出速度"胶囊：
 *   - 胶囊本身显示当前所选口径的速度（本轮 / 本步），生成中带呼吸点；
 *   - 点开是一个与宿主统计弹窗同款的面板，可在「本步」「本轮」之间切换，
 *     并列出本步 / 本轮的 token、模型用时、工具调用用时、首字延迟、有反馈的步骤比例，
 *     以及跨轮的步骤历史（每行五个事实：输出 token / 模型用时 / 工具用时 / TTFT / 速度，
 *     轮之间有一行上轮合计）。
 *
 * 数据来自宿主半侧注册的 `tokenSpeed` 投影，客户端只做格式化：
 * 所有数字都是厂商上报的 token 与持久时间戳算出来的既成事实，这里不做任何估算，
 * 拿不到反馈时显示"—"，并在面板里说明缺的是哪一种反馈。
 *
 * @module dsh-tokenspeed-a/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-tokenspeed-a',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement

    /** 插件名（= 包名，也是 cordis 插件名与模块加载器里的 id）。 */
    const PLUGIN_NAME = 'dsh-tokenspeed-a'
    /** 目标插槽：输入框下方的统计条，与宿主 activity / usage 胶囊同一行。 */
    const SLOT = 'conversation.composer.dock'
    /** 本胶囊的条目 id。 */
    const SLOT_ID = 'tokenspeed-a'
    /** 排在宿主 activity(0) / usage(1) 之后。 */
    const SLOT_ORDER = 2
    /** 文案命名空间。 */
    const NS = 'tokenspeed-a'
    /** 显示口径（本轮 / 本步）在浏览器里的记忆键。 */
    const STORAGE_MODE = 'dsh-tokenspeed-a.mode.v1'
    /** 宿主使用的图标尺寸。 */
    const ICON_SIZE = 14

    /** 面板与胶囊的样式；全部走宿主的 --dsw-alias-* 主题令牌。 */
    const CSS = `
.ds-ts-root{display:inline-flex;min-width:0;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}
.ds-ts-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap;cursor:pointer}
.ds-ts-pill svg{width:${ICON_SIZE}px;height:${ICON_SIZE}px;flex:none}
.ds-ts-pill:hover,.ds-ts-pill[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.ds-ts-value{min-width:0;overflow:hidden;text-overflow:ellipsis}
.ds-ts-scope{flex:none;padding-left:6px;margin-left:2px;border-left:0.5px solid var(--dsw-alias-separator-primary);color:var(--dsw-alias-label-tertiary);font-size:.92em;opacity:.85}
.ds-ts-dot{flex:none;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-business-primary,#2f6fed);animation:ds-ts-pulse 1.1s ease-in-out infinite}
@keyframes ds-ts-pulse{0%,100%{opacity:.25}50%{opacity:1}}
@media (prefers-reduced-motion:reduce){.ds-ts-dot{animation:none;opacity:.9}}
.ds-ts-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;min-width:min(304px,calc(100vw - 24px));max-width:min(520px,calc(100vw - 24px));padding:16px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:default;max-height:calc(100dvh - 24px);overflow-x:hidden;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.ds-ts-head{display:flex;justify-content:space-between;gap:16px;margin-bottom:8px;color:var(--dsw-alias-label-primary);font-weight:500}
.ds-ts-headLabel{display:inline-flex;align-items:center;gap:6px;min-width:0}
.ds-ts-headLabel svg{width:${ICON_SIZE}px;height:${ICON_SIZE}px;flex:none}
.ds-ts-headValue{font-variant-numeric:tabular-nums;white-space:nowrap}
.ds-ts-rule{margin-bottom:10px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.ds-ts-modes{display:flex;gap:4px;margin-bottom:12px}
.ds-ts-mode{flex:1;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-tertiary);border-radius:6px;padding:2px 8px;font:inherit;font-size:11px;line-height:18px;cursor:pointer}
.ds-ts-mode:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ds-ts-mode[aria-pressed="true"]{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary);font-weight:600}
.ds-ts-rows{display:grid;grid-template-columns:minmax(76px,auto) minmax(0,1fr);gap:6px 16px;margin:0;color:var(--dsw-alias-label-tertiary)}
.ds-ts-rows dt,.ds-ts-rows dd{min-width:0;margin:0}
.ds-ts-rows dd{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right}
.ds-ts-rows dd[data-muted="1"]{color:var(--dsw-alias-label-tertiary)}
.ds-ts-hint{margin:8px 0 0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.ds-ts-history{margin:0 0 12px}
.ds-ts-historyTitle{margin:0 0 6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.ds-ts-scroll{max-width:100%;overflow-x:auto;overflow-y:hidden}
.ds-ts-table{width:100%;border-collapse:collapse;table-layout:auto;font-variant-numeric:tabular-nums}
.ds-ts-table th,.ds-ts-table td{margin:0;padding:0;border:0;background:none;font:inherit;font-weight:inherit;font-variant-numeric:tabular-nums;line-height:17px;text-align:right;white-space:nowrap;vertical-align:baseline;color:inherit}
.ds-ts-table th{padding-bottom:2px;font-size:11px;line-height:16px;font-weight:400;color:var(--dsw-alias-label-tertiary)}
.ds-ts-table th:first-child,.ds-ts-table td:first-child{text-align:left}
.ds-ts-table th+th,.ds-ts-table td+td{padding-left:8px}
.ds-ts-idx{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ds-ts-num{color:var(--dsw-alias-label-secondary)}
.ds-ts-line[data-miss="1"] .ds-ts-num{color:var(--dsw-alias-label-tertiary)}
.ds-ts-line[data-current="1"] .ds-ts-idx{color:var(--dsw-alias-label-primary);font-weight:600}
.ds-ts-turnLine.ds-ts-turnBreak td{padding-bottom:5px;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.ds-ts-turnCell{font-size:11px;font-weight:600;line-height:17px;color:var(--dsw-alias-label-secondary)}
.ds-ts-turnIdx{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ds-ts-turnRow[data-current="1"] .ds-ts-turnIdx{color:var(--dsw-alias-label-primary);font-weight:600}
.ds-ts-note{margin:12px 0 0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
`

    /** 文案：两个基线语言必须齐全，其它语言缺失时回落到 en。 */
    const DICTIONARIES = {
      zh: {
        'pill.tps': '{tps} tok/s',
        'pill.idle': '— tok/s',
        'pill.scope.turn': '本轮',
        'pill.scope.step': '本步',
        'pill.aria': '输出速度（{scope}）：{value}',
        'panel.title': '输出速度',
        'panel.scope': '统计口径',
        'panel.mode.step': '本步',
        'panel.mode.turn': '本轮',
        'panel.note': '只统计厂商上报的 token 与持久化时间戳；没有反馈就不显示数字，不做字符估算。',
        'panel.missed': '本轮有 {count} 步没有拿到完整反馈，已排除出速度统计。',
        'panel.generating': '第 {step} 步生成中，结算后自动更新。',
        'panel.generatingElapsed': '第 {step} 步生成中 · 已进行 {elapsed}',
        'row.scope': '位置',
        'row.tokens': '输出 token',
        'row.model': '模型用时',
        'row.tool': '工具调用用时',
        'row.ttft': '首字延迟',
        'row.speed': '平均速度',
        'row.steps': '步骤',
        'row.turnElapsed': '本轮用时',
        'row.state': '状态',
        'value.turn': '第 {turn} 轮',
        'value.turnStep': '第 {turn} 轮 · 第 {step} 步',
        'value.feedback': '{measured}/{steps} 步有反馈',
        'value.none': '—',
        'miss.no-usage': '未上报 token',
        'miss.no-timing': '缺少首字时间',
        'state.settled': '已结算',
        'state.live': '生成中',
        'history.title': '步骤历史',
        'history.headStep': '步',
        'history.headTokens': '输出 token',
        'history.headModel': '模型用时',
        'history.headTool': '工具用时',
        'history.headTtft': 'TTFT',
        'history.headSpeed': '速度',
        'history.turnCell': '{turn} 轮({steps}步)',
        'history.turn': '第 {turn} 轮',
        'history.steps': '{count} 步',
        'history.missed': '{count} 步无反馈',
        'turns.title': '每轮',
        'turns.headTurn': '轮次',
        'turns.headSteps': '步数',
        'turns.headTokens': '输出 token',
        'turns.headModel': '模型用时',
        'turns.headTool': '工具用时',
        'turns.headTtft': 'TTFT',
        'turns.headSpeed': '平均速度',
        'unit.tps': 'tok/s',
        'unit.tokens': 'tok',
        'number.group': ',',
        'number.thousand': '{value}K',
        'number.million': '{value}M',
        'duration.seconds': '{seconds}秒',
        'duration.minutes': '{minutes}分{seconds}秒',
        'duration.hours': '{hours}小时{minutes}分',
      },
      en: {
        'pill.tps': '{tps} tok/s',
        'pill.idle': '— tok/s',
        'pill.scope.turn': 'turn',
        'pill.scope.step': 'step',
        'pill.aria': 'Output speed ({scope}): {value}',
        'panel.title': 'Output speed',
        'panel.scope': 'Scope',
        'panel.mode.step': 'Step',
        'panel.mode.turn': 'Turn',
        'panel.note': 'Only provider-reported tokens and persisted timestamps. No estimate when feedback is missing.',
        'panel.missed': '{count} step(s) this turn lacked complete feedback and stay out of the rate.',
        'panel.generating': 'Step {step} is generating; the reading updates when it settles.',
        'panel.generatingElapsed': 'Step {step} generating · {elapsed}',
        'row.scope': 'At',
        'row.tokens': 'Output tokens',
        'row.model': 'Model time',
        'row.tool': 'Tool call time',
        'row.ttft': 'First token',
        'row.speed': 'Average speed',
        'row.steps': 'Steps',
        'row.turnElapsed': 'Turn time',
        'row.state': 'State',
        'value.turn': 'Turn {turn}',
        'value.turnStep': 'Turn {turn} · step {step}',
        'value.feedback': '{measured}/{steps} reported',
        'value.none': '—',
        'miss.no-usage': 'no token report',
        'miss.no-timing': 'no first-token time',
        'state.settled': 'Settled',
        'state.live': 'Generating',
        'history.title': 'Step history',
        'history.headStep': 'Step',
        'history.headTokens': 'Tokens',
        'history.headModel': 'Model',
        'history.headTool': 'Tools',
        'history.headTtft': 'TTFT',
        'history.headSpeed': 'Speed',
        'history.turnCell': 'Turn {turn} ({steps} steps)',
        'history.turn': 'Turn {turn}',
        'history.steps': '{count} steps',
        'history.missed': '{count} without feedback',
        'turns.title': 'Per turn',
        'turns.headTurn': 'Turn',
        'turns.headSteps': 'Steps',
        'turns.headTokens': 'Tokens',
        'turns.headModel': 'Model',
        'turns.headTool': 'Tools',
        'turns.headTtft': 'TTFT',
        'turns.headSpeed': 'Avg speed',
        'unit.tps': 'tok/s',
        'unit.tokens': 'tok',
        'number.group': ',',
        'number.thousand': '{value}K',
        'number.million': '{value}M',
        'duration.seconds': '{seconds}s',
        'duration.minutes': '{minutes}m{seconds}s',
        'duration.hours': '{hours}h{minutes}m',
      },
    }

    /** 任何异常都只写控制台：插槽条目抛错会连带整块 UI 变空。 */
    function warn(message) {
      try {
        console.warn(`[tokenspeed-a] ${message}`)
      } catch {
        /* 控制台不可用就算了 */
      }
    }

    /** 读记忆的口径，非法值回落到本轮。 */
    function readMode() {
      try {
        const raw = window.localStorage.getItem(STORAGE_MODE)
        return raw === 'step' ? 'step' : 'turn'
      } catch {
        return 'turn'
      }
    }

    /** 记住口径；存储不可用时只是这次选择活不过刷新。 */
    function storeMode(mode) {
      try {
        window.localStorage.setItem(STORAGE_MODE, mode)
      } catch {
        /* 忽略 */
      }
    }

    /**
     * 速度读数：十以上取整、十以下留一位小数（与宿主统计胶囊一致）。
     * @param {number} value tok/s。
     * @returns {string} 不带单位的数字。
     */
    function formatRate(value) {
      const clamped = Math.max(0, Number(value) || 0)
      return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10)
    }

    /**
     * 精确 token 数，按本地化分隔符分组。
     * @param {number} value 计数。
     * @param {(key: string, params?: object) => string} t 文案座位。
     * @returns {string} 例如 12,043。
     */
    function formatExactTokens(value, t) {
      const digits = String(Math.max(0, Math.round(value)))
      const groups = []
      for (let end = digits.length; end > 0; end -= 3) {
        groups.unshift(digits.slice(Math.max(0, end - 3), end))
      }
      return groups.join(t('number.group'))
    }

    /**
     * 紧凑 token 数：517 / 12.2K / 1.2M。
     * @param {number} value 计数。
     * @param {(key: string, params?: object) => string} t 文案座位。
     * @returns {string} 紧凑读数。
     */
    function formatCompactTokens(value, t) {
      const scaled = candidate => (candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10))
      if (value < 1_000) return String(Math.round(value))
      if (value < 1_000_000) return t('number.thousand', { value: scaled(value / 1_000) })
      return t('number.million', { value: scaled(value / 1_000_000) })
    }

    /**
     * 时长：一分钟内保留一位小数，之后是 m/s，超过一小时带小时。
     * @param {number} ms 毫秒。
     * @param {(key: string, params?: object) => string} t 文案座位。
     * @returns {string} 读数。
     */
    function formatDuration(ms, t) {
      const seconds = Math.max(0, ms) / 1_000
      if (seconds < 60) return t('duration.seconds', { seconds: Math.round(seconds * 10) / 10 })
      const whole = Math.round(seconds)
      if (whole < 3_600) {
        return t('duration.minutes', { minutes: Math.floor(whole / 60), seconds: String(whole % 60).padStart(2, '0') })
      }
      return t('duration.hours', {
        hours: Math.floor(whole / 3_600),
        minutes: String(Math.floor(whole / 60) % 60).padStart(2, '0'),
      })
    }

    /**
     * 由"已上报 token + 解码耗时"算速度；任一半边缺失就不给数字。
     * @param {number | null | undefined} tokens 输出 token。
     * @param {number | null | undefined} decodeMs 解码耗时。
     * @returns {number | null} tok/s 或 null。
     */
    function speedOf(tokens, decodeMs) {
      if (typeof tokens !== 'number' || typeof decodeMs !== 'number') return null
      if (!Number.isFinite(tokens) || !Number.isFinite(decodeMs) || decodeMs <= 0) return null
      return tokens / (decodeMs / 1_000)
    }

    /** 当前口径下的速度读数。 */
    function speedFor(view, mode) {
      if (view === undefined || view === null) return null
      if (mode === 'step') {
        const step = view.stepStats
        return step === null || step === undefined ? null : speedOf(step.tokens, step.decodeMs)
      }
      return speedOf(view.turnStats?.tokens, view.turnStats?.decodeMs)
    }

    /**
     * 可空时长读数：有数值才格式化，null / undefined 给占位符（0 是真实值，照常显示）。
     * @param {number | null | undefined} ms 毫秒。
     * @param {(key: string, params?: object) => string} t 文案座位。
     * @returns {string} 读数。
     */
    function durationReading(ms, t) {
      return typeof ms === 'number' && Number.isFinite(ms) ? formatDuration(ms, t) : t('value.none')
    }

    /**
     * 「每轮」列表。新宿主直接用 view.turnHistory；旧宿主还没有这个字段时，
     * 从 view.recent 里的轮合计行 + 当前轮 turnStats 现拼一份同形状的兜底，
     * 这样「本轮」口径的步骤历史不会因为宿主还没换新代码而整块空白。
     * @param {object} view tokenSpeed 投影视图。
     * @returns {object[]} 轮合计记录列表。
     */
    function turnHistoryOf(view) {
      if (Array.isArray(view?.turnHistory)) return view.turnHistory
      const past = (Array.isArray(view?.recent) ? view.recent : [])
        .filter(entry => entry?.kind === 'turn')
      const stats = view?.turnStats
      if (stats === undefined || stats === null || stats.steps <= 0 || view.turn < 0) return past
      if (past.some(entry => entry.turn === view.turn)) return past
      return [...past, {
        kind: 'turn',
        turn: view.turn,
        tokens: stats.tokens,
        decodeMs: stats.decodeMs,
        ttftMs: stats.ttftMs,
        modelMs: stats.modelMs ?? null,
        toolMs: stats.toolMs ?? null,
        ttftSteps: stats.ttftSteps,
        measured: stats.measured,
        missed: stats.missed,
        steps: stats.steps,
        startedAt: view.turnStartedAt,
        endedAt: view.turnEndedAt,
      }]
    }

    /** 有没有值得显示的东西：没有轮次、没有步骤、也没在生成时整枚胶囊隐藏。 */
    function hasData(view) {
      if (view === undefined || view === null) return false
      return view.turnStartedAt !== null
        || view.phase === 'generating'
        || (view.turnStats?.steps ?? 0) > 0
        || view.stepStats !== null
    }

    /** 仪表盘图标：生成中时叠一个呼吸点，尺寸对齐宿主统计图标。 */
    function GaugeIcon({ live }) {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: ICON_SIZE, height: ICON_SIZE, fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M2.5 11.5a6 6 0 1 1 11 0',
          stroke: 'currentColor',
          strokeWidth: '1.4',
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M8 11.2 10.8 7.4',
          stroke: 'currentColor',
          strokeWidth: '1.4',
          strokeLinecap: 'round',
        }),
        live === true
          ? h('circle', { cx: 8, cy: 11.4, r: 1.1, fill: 'var(--dsw-alias-state-business-primary,#2f6fed)' })
          : null,
      )
    }

    /** 面板里一行 dt/dd；值缺失时整行仍要占位，避免行高跳动。 */
    function DetailRow({ label, value, muted }) {
      return h(
        React.Fragment,
        null,
        h('dt', null, label),
        h('dd', muted === true ? { 'data-muted': '1' } : null, value),
      )
    }

    /**
     * 面板：口径切换 + 当前口径的明细 + 本轮各步速度条 + 说明。
     *
     * 所有数字都直接来自投影，面板不做二次计算；唯一随时间变化的只有"本轮用时"和
     * "生成中已进行"，由父组件的秒级 ticker 驱动（仅在面板打开时存在）。
     */
    function TokenSpeedPanel({ view, mode, onMode, t, now, panelRef }) {
      const stats = view.turnStats ?? {
        tokens: 0, decodeMs: 0, ttftMs: 0, modelMs: null, toolMs: null,
        ttftSteps: 0, measured: 0, missed: 0, steps: 0,
      }
      const step = view.stepStats
      const speed = speedFor(view, mode)
      const headline = speed === null ? t('value.none') : t('pill.tps', { tps: formatRate(speed) })

      /** 首字延迟：本轮按步平均，本步就是这一步的值。 */
      const ttftReading = mode === 'turn'
        ? (stats.ttftSteps > 0 ? formatDuration(stats.ttftMs / stats.ttftSteps, t) : t('value.none'))
        : (step !== null && step !== undefined && step.ttftMs !== null ? formatDuration(step.ttftMs, t) : t('value.none'))

      const rows = []
      if (mode === 'turn') {
        rows.push(h(DetailRow, {
          key: 'scope',
          label: t('row.scope'),
          value: view.turn >= 0 ? t('value.turn', { turn: view.turn }) : t('value.none'),
        }))
        rows.push(h(DetailRow, {
          key: 'steps',
          label: t('row.steps'),
          value: stats.steps === 0
            ? t('value.none')
            : t('value.feedback', { measured: stats.measured, steps: stats.steps }),
        }))
        rows.push(h(DetailRow, {
          key: 'tokens',
          label: t('row.tokens'),
          value: stats.tokens > 0 ? formatExactTokens(stats.tokens, t) : t('value.none'),
          muted: stats.tokens === 0,
        }))
        rows.push(h(DetailRow, {
          key: 'model',
          label: t('row.model'),
          value: durationReading(stats.modelMs, t),
          muted: typeof stats.modelMs !== 'number',
        }))
        rows.push(h(DetailRow, {
          key: 'tool',
          label: t('row.tool'),
          value: durationReading(stats.toolMs, t),
          muted: typeof stats.toolMs !== 'number',
        }))
        rows.push(h(DetailRow, {
          key: 'ttft',
          label: t('row.ttft'),
          value: stats.ttftSteps === 0 ? t('value.none') : ttftReading,
          muted: stats.ttftSteps === 0,
        }))
        rows.push(h(DetailRow, {
          key: 'elapsed',
          label: t('row.turnElapsed'),
          value: view.turnStartedAt === null
            ? t('value.none')
            : formatDuration((view.turnEndedAt ?? now) - view.turnStartedAt, t),
        }))
      } else {
        const hasStep = step !== null && step !== undefined
        const measured = hasStep && step.miss === null
        rows.push(h(DetailRow, {
          key: 'scope',
          label: t('row.scope'),
          value: hasStep || view.step >= 0
            ? t('value.turnStep', {
              turn: hasStep ? step.turn : view.turn,
              step: hasStep ? step.step : view.step,
            })
            : t('value.none'),
        }))
        rows.push(h(DetailRow, {
          key: 'tokens',
          label: t('row.tokens'),
          value: measured ? formatExactTokens(step.tokens, t) : t('value.none'),
          muted: !measured,
        }))
        rows.push(h(DetailRow, {
          key: 'model',
          label: t('row.model'),
          value: hasStep ? durationReading(step.modelMs, t) : t('value.none'),
          muted: !hasStep || typeof step.modelMs !== 'number',
        }))
        rows.push(h(DetailRow, {
          key: 'tool',
          label: t('row.tool'),
          value: hasStep ? durationReading(step.toolMs, t) : t('value.none'),
          muted: !hasStep || typeof step.toolMs !== 'number',
        }))
        rows.push(h(DetailRow, {
          key: 'ttft',
          label: t('row.ttft'),
          value: hasStep && step.ttftMs !== null ? formatDuration(step.ttftMs, t) : t('value.none'),
          muted: !hasStep || step.ttftMs === null,
        }))
        const stateText = !hasStep
          ? t('value.none')
          : step.miss !== null && step.miss !== undefined
            ? t(`miss.${step.miss}`)
            : (view.phase === 'generating' ? t('state.live') : t('state.settled'))
        rows.push(h(DetailRow, {
          key: 'state',
          label: t('row.state'),
          value: stateText,
          muted: !hasStep || (step.miss !== null && step.miss !== undefined),
        }))
      }
      rows.push(h(DetailRow, { key: 'avg', label: t('row.speed'), value: headline, muted: speed === null }))

      // 「本步」口径的历史（每轮 + 每步的组合显示）：一张表、同一个表头，轮合计和步骤
      // 各自占一行、列对齐——轮行首列合并成"N 轮(步数)"，其余按列给出模型用时/
      // 工具用时/TTFT/速度。表格只发布事实与格式，不做估算：拿不到的格子就是"—"。
      const recent = Array.isArray(view.recent) ? view.recent : []
      // 单步轮只有一步时，它的步骤行和紧随其后的轮合计行数值完全一样，合成一行显示：
      // 省掉步骤行，只留带 "N 轮(1步)" 的轮合计行，免得看起来像重复的两行。
      const historyEntries = recent.filter((entry, index) => {
        if (entry?.kind !== 'step') return true
        const next = recent[index + 1]
        return !(next?.kind === 'turn' && next.turn === entry.turn && next.steps === 1)
      })
      const stepHistoryRows = historyEntries.map((entry, index) => {
        if (entry?.kind === 'turn') {
          const entrySpeed = speedOf(entry.tokens, entry.decodeMs)
          const ttft = entry.ttftSteps > 0 ? formatDuration(entry.ttftMs / entry.ttftSteps, t) : t('value.none')
          // 分割线画在轮合计之后、下一轮第一步之前；只有后面确实跟着步骤行、且
          // 该步骤行之后还有内容时才画。否则轮合计+一条孤零零的"第一步"正好贴着
          // 面板底部的区块分隔线，会叠出两条横线。
          const breakAfter = historyEntries[index + 1]?.kind === 'step' && index + 2 < historyEntries.length
          return h('tr', {
            key: `t${entry.turn}`,
            className: `ds-ts-line ds-ts-turnLine${breakAfter ? ' ds-ts-turnBreak' : ''}`,
            title: entry.missed > 0 ? t('history.missed', { count: entry.missed }) : undefined,
          },
          h('td', { className: 'ds-ts-turnCell' }, t('history.turnCell', { turn: entry.turn, steps: entry.steps })),
          // 整轮都没有拿到 usage 时，token 数是未知而不是 0，按"没有反馈就不显示数字"给占位符。
          h('td', { className: 'ds-ts-num' }, entry.measured > 0 ? formatCompactTokens(entry.tokens, t) : t('value.none')),
          h('td', { className: 'ds-ts-num' }, durationReading(entry.modelMs, t)),
          h('td', { className: 'ds-ts-num' }, durationReading(entry.toolMs, t)),
          h('td', { className: 'ds-ts-num' }, ttft),
          h('td', { className: 'ds-ts-num' },
            entrySpeed === null ? t('value.none') : t('pill.tps', { tps: formatRate(entrySpeed) })))
        }
        const missReason = entry.miss === 'no-timing' ? t('miss.no-timing') : t('miss.no-usage')
        const isCurrent = view.turn === entry.turn && view.step === entry.step
        const entrySpeed = speedOf(entry.tokens, entry.decodeMs)
        return h('tr', {
          key: `s${entry.turn}-${entry.step}`,
          className: 'ds-ts-line',
          'data-miss': entry.miss === null || entry.miss === undefined ? '0' : '1',
          'data-current': isCurrent ? '1' : '0',
          title: entry.miss === null || entry.miss === undefined ? undefined : missReason,
        },
        h('td', { className: 'ds-ts-idx' }, `#${entry.step}`),
        h('td', { className: 'ds-ts-num' },
          entry.tokens === null || entry.tokens === undefined ? t('value.none') : formatCompactTokens(entry.tokens, t)),
        h('td', { className: 'ds-ts-num' }, durationReading(entry.modelMs, t)),
        h('td', { className: 'ds-ts-num' }, durationReading(entry.toolMs, t)),
        h('td', { className: 'ds-ts-num' }, durationReading(entry.ttftMs, t)),
        h('td', { className: 'ds-ts-num' },
          entrySpeed === null ? t('value.none') : t('pill.tps', { tps: formatRate(entrySpeed) })))
      })

      // 「本轮」口径只显示每轮：一行一轮，不列步骤。已结束轮来自 turnHistory（旧宿主用兜底），
      // 当前轮是实时累计快照。
      const turnHistory = turnHistoryOf(view)
      const turnHistoryRows = turnHistory.map(entry => {
        const entrySpeed = speedOf(entry.tokens, entry.decodeMs)
        const ttft = entry.ttftSteps > 0 ? formatDuration(entry.ttftMs / entry.ttftSteps, t) : t('value.none')
        const isCurrent = entry.turn === view.turn && (entry.endedAt === null || entry.endedAt === undefined)
        return h('tr', {
          key: `turn-${entry.turn}`,
          className: 'ds-ts-turnRow',
          'data-current': isCurrent ? '1' : '0',
          title: entry.missed > 0 ? t('history.missed', { count: entry.missed }) : undefined,
        },
        h('td', { className: 'ds-ts-turnIdx' }, t('value.turn', { turn: entry.turn })),
        h('td', { className: 'ds-ts-num' }, t('history.steps', { count: entry.steps })),
        h('td', { className: 'ds-ts-num' }, entry.measured > 0 ? formatCompactTokens(entry.tokens, t) : t('value.none')),
        h('td', { className: 'ds-ts-num' }, durationReading(entry.modelMs, t)),
        h('td', { className: 'ds-ts-num' }, durationReading(entry.toolMs, t)),
        h('td', { className: 'ds-ts-num' }, ttft),
        h('td', { className: 'ds-ts-num' },
          entrySpeed === null ? t('value.none') : t('pill.tps', { tps: formatRate(entrySpeed) })))
      })

      // 历史区随口径切换：本步 → 每轮 + 每步组合表；本轮 → 只看每轮。
      const historySection = mode === 'step'
        ? (stepHistoryRows.length === 0 ? null : h('div', { className: 'ds-ts-history' },
          h('p', { className: 'ds-ts-historyTitle' }, t('history.title')),
          h('div', { className: 'ds-ts-scroll' },
            h('table', { className: 'ds-ts-table' },
              h('thead', null,
                h('tr', { className: 'ds-ts-line ds-ts-lineHead' },
                  h('th', { scope: 'col' }, t('history.headStep')),
                  h('th', { scope: 'col' }, t('history.headTokens')),
                  h('th', { scope: 'col' }, t('history.headModel')),
                  h('th', { scope: 'col' }, t('history.headTool')),
                  h('th', { scope: 'col' }, t('history.headTtft')),
                  h('th', { scope: 'col' }, t('history.headSpeed')))),
              h('tbody', null, stepHistoryRows)))))
        : (turnHistoryRows.length === 0 ? null : h('div', { className: 'ds-ts-history' },
          h('p', { className: 'ds-ts-historyTitle' }, t('turns.title')),
          h('div', { className: 'ds-ts-scroll' },
            h('table', { className: 'ds-ts-table' },
              h('thead', null,
                h('tr', { className: 'ds-ts-turnRow ds-ts-lineHead' },
                  h('th', { scope: 'col' }, t('turns.headTurn')),
                  h('th', { scope: 'col' }, t('turns.headSteps')),
                  h('th', { scope: 'col' }, t('turns.headTokens')),
                  h('th', { scope: 'col' }, t('turns.headModel')),
                  h('th', { scope: 'col' }, t('turns.headTool')),
                  h('th', { scope: 'col' }, t('turns.headTtft')),
                  h('th', { scope: 'col' }, t('turns.headSpeed')))),
              h('tbody', null, turnHistoryRows)))))

      // 生成中且当前数字还属于上一步时，明确告诉用户"哪一步在跑、跑了多久"。
      // 这里的"已进行"是本步的模型墙钟时间，不是 token 估算。
      const running = view.phase === 'generating' && view.step >= 0
      const pendingHint = running && (step === null || step === undefined || step.pending !== true)
        ? (view.openStartedAt === null
          ? t('panel.generating', { step: view.step })
          : t('panel.generatingElapsed', {
            step: view.step,
            elapsed: formatDuration(now - view.openStartedAt, t),
          }))
        : null
      const missedHint = stats.missed > 0 ? t('panel.missed', { count: stats.missed }) : null

      return h('div', {
        className: 'ds-ts-panel',
        role: 'dialog',
        'aria-label': t('panel.title'),
        ref: panelRef,
        style: { position: 'fixed', left: '-9999px', top: '0px' },
      },
      h('div', { className: 'ds-ts-head' },
        h('span', { className: 'ds-ts-headLabel' }, h(GaugeIcon, { live: view.phase === 'generating' }), t('panel.title')),
        h('span', { className: 'ds-ts-headValue' }, headline)),
      h('div', { className: 'ds-ts-rule', 'aria-hidden': true }),
      // 历史区置顶：在口径按钮与明细之前（先看趋势，再看当前这一格）。
      historySection,
      historySection === null ? null : h('div', { className: 'ds-ts-rule ds-ts-rule-mid', 'aria-hidden': true }),
      h('div', { className: 'ds-ts-modes', role: 'group', 'aria-label': t('panel.scope') },
        h('button', {
          type: 'button',
          className: 'ds-ts-mode',
          'aria-pressed': mode === 'step' ? 'true' : 'false',
          onClick: () => { onMode('step') },
        }, t('panel.mode.step')),
        h('button', {
          type: 'button',
          className: 'ds-ts-mode',
          'aria-pressed': mode === 'turn' ? 'true' : 'false',
          onClick: () => { onMode('turn') },
        }, t('panel.mode.turn'))),
      h('dl', { className: 'ds-ts-rows' }, rows),
      pendingHint === null ? null : h('p', { className: 'ds-ts-hint' }, pendingHint),
      missedHint === null ? null : h('p', { className: 'ds-ts-hint' }, missedHint),
      h('p', { className: 'ds-ts-note' }, t('panel.note')))
    }

    /**
     * 停靠区条目：胶囊 + 点开的面板。
     *
     * 只读投影，不发起任何请求；折叠、Escape、窗口缩放都由这里自己处理。
     */
    function TokenSpeedPill(props) {
      const useProjection = props.useProjection
      const t = typeof props.t === 'function' ? props.t : fallbackTranslate
      const view = useProjection('tokenSpeed')

      const [mode, setMode] = React.useState(readMode)
      const [open, setOpen] = React.useState(false)
      const [now, setNow] = React.useState(() => Date.now())
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)

      // 面板打开时才需要"现在几点"：只有本轮用时和生成中已进行会随秒变化。
      React.useEffect(() => {
        if (!open) return undefined
        setNow(Date.now())
        const timer = window.setInterval(() => { setNow(Date.now()) }, 1_000)
        return () => { window.clearInterval(timer) }
      }, [open])

      // 点外面 / 按 Escape 关闭。
      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = event => {
          const target = event.target
          if (rootRef.current?.contains(target) === true) return
          if (panelRef.current?.contains(target) === true) return
          setOpen(false)
        }
        const onKeyDown = event => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [open])

      // 面板用 fixed 定位，贴在胶囊上方；高度或宽度变化（切口径、投影更新）后重新摆一次。
      React.useLayoutEffect(() => {
        if (!open) return undefined
        const place = () => {
          const root = rootRef.current
          const panel = panelRef.current
          if (root === null || panel === null) return
          try {
            const rect = root.getBoundingClientRect()
            const width = panel.offsetWidth
            const height = panel.offsetHeight
            const gap = 8
            let left = rect.right - width
            let top = rect.top - height - gap
            if (top < 8) top = rect.bottom + gap
            left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - width - 8))
            top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - height - 8))
            panel.style.left = `${Math.round(left)}px`
            panel.style.top = `${Math.round(top)}px`
          } catch (error) {
            warn(`panel placement failed: ${error?.message ?? error}`)
          }
        }
        place()
        window.addEventListener('resize', place)
        return () => { window.removeEventListener('resize', place) }
      }, [open, mode, view])

      const chooseMode = React.useCallback(next => {
        setMode(next)
        storeMode(next)
      }, [])

      if (!hasData(view)) return null

      const speed = speedFor(view, mode)
      const generating = view.phase === 'generating'
      const valueText = speed === null ? t('pill.idle') : t('pill.tps', { tps: formatRate(speed) })
      const scopeText = mode === 'step' ? t('pill.scope.step') : t('pill.scope.turn')

      const panel = open
        ? createPortal(h(TokenSpeedPanel, {
          view, mode, onMode: chooseMode, t, now, panelRef,
        }), document.body)
        : null

      return h('span', { className: 'ds-ts-root', ref: rootRef },
        h('button', {
          type: 'button',
          className: 'ds-ts-pill',
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': t('pill.aria', { scope: scopeText, value: valueText }),
          title: t('pill.aria', { scope: scopeText, value: valueText }),
          onClick: () => { setOpen(current => !current) },
        },
        h(GaugeIcon, { live: generating }),
        generating ? h('span', { className: 'ds-ts-dot', 'aria-hidden': true }) : null,
        h('span', { className: 'ds-ts-value' }, valueText),
        h('span', { className: 'ds-ts-scope' }, scopeText)),
        panel)
    }

    /**
     * 文案座位缺失时的兜底：直接回显 key（绝不抛错）。
     * @param {string} key 文案键。
     * @returns {string} key 本身。
     */
    function fallbackTranslate(key) {
      return key
    }

    /**
     * 客户端插件入口：注册文案与停靠区条目。
     * @param {object} ctx 客户端插件上下文。
     */
    function apply(ctx) {
      if (ctx === undefined || ctx.slots === undefined) {
        warn('slots service unavailable; pill not registered')
        return
      }

      // 文案与样式都是本插件 fiber 的 effect：卸载时一并回收。
      if (ctx.locale !== undefined) {
        try {
          ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'tokenspeed-a:locale')
        } catch (error) {
          warn(`locale registration failed: ${error?.message ?? error}`)
        }
      } else {
        warn('locale service unavailable; copy falls back to keys')
      }

      try {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.id = 'dsh-tokenspeed-a-style'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'tokenspeed-a:style')
      } catch (error) {
        warn(`style injection failed: ${error?.message ?? error}`)
      }

      try {
        ctx.slots.inject(SLOT, () => ctx.slots.register({
          name: SLOT,
          id: SLOT_ID,
          order: SLOT_ORDER,
          locale: NS,
        }, TokenSpeedPill))
      } catch (error) {
        warn(`cannot register ${SLOT}[${SLOT_ID}]: ${error?.message ?? error}`)
      }
    }

    return {
      name: PLUGIN_NAME,
      inject: ['slots', 'locale'],
      apply,
      // 导出给离线测试与诊断用（不影响加载）。
      TokenSpeedPill,
      TokenSpeedPanel,
      speedOf,
      DICTIONARIES,
    }
  },
})
