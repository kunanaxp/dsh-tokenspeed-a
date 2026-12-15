/**
 * tokenSpeed 投影的纯折叠逻辑：把一路会话已提交的事件流，折成"本步 / 本轮"的
 * 精确输出速度与耗时事实，并保留跨轮的步骤历史。
 *
 * 为什么可以做到精确而不估算
 * --------------------------
 * DSH 把每次模型调用落盘成 `assistant/message`，其中既带**厂商上报的 usage**
 * （`data.usage.outputTokens`，缺失时退回同一条消息内嵌流里的 `usage` 块），
 * 又带**带时间戳的有序流**（每条 record / delta 都有自己的墙钟 `time`）。
 * 于是"这一步吐了多少 token"和"这段时间花在哪"都来自同一份持久事实：
 *
 *   decodeMs = 消息落盘时间 - 该次尝试的首个 token 时间
 *   tokens   = 厂商上报的 outputTokens
 *   tps      = tokens / (decodeMs / 1000)
 *
 * 这与内核 `sessionStats`（composer 上那个 activity 胶囊）的 decode 口径完全一致，
 * 因此本插件给出的整轮数字是同一个定义下的加权平均。
 *
 * 时间怎么算（与内置 `sessionStats` / 统计页签同一口径）
 * --------------------------------------------------
 *   modelMs  = step/start → 该步第一条 assistant/message 落盘（含首字等待与重试等待）
 *   toolMs   = 本步内每条 tool/call → 对应 tool/result 的墙钟之和（无结果的调用不计；
 *              并行调用逐条累加，因此可能大于非重叠墙钟——内置统计的已知限制）
 *   ttftMs   = step/start → 本步最早出现的首个 token（失败尝试里出现过的也算）
 *   decodeMs = 首个 token → 消息落盘（只用于与厂商 token 算速度）
 * 轮上的 modelMs / toolMs 是各步对应值之和；一次都没测到就是 null（界面显示"—"）。
 *
 * 没有反馈怎么办
 * --------------
 * 绝不回落字符估算：usage 缺失、或流里没有可用首 token 时间时，这一步记为
 * `miss`（'no-usage' / 'no-timing'），token 与耗时都不进任何聚合，界面上直接
 * 显示"无反馈"。宁可没有数字，也不给假数字。
 *
 * 历史怎么留
 * ----------
 * 步骤记录与轮合计分成**两条独立的流水**，各自有数量上限：
 *
 *   steps: [ 第 1 轮各步 … ][ 第 2 轮各步 … ]…        （默认最多 1000 步）
 *   turns: [ 第 1 轮合计 ][ 第 2 轮合计 ]…             （默认最多 200 轮）
 *
 * 合计行在**下一轮开始时**写入上一轮的聚合（速度 / token / 耗时 / 平均首字）；
 * 因为不再与步骤共用同一个条数上限，长会话里「每一步都记，但轮数看不全」的问题
 * 不会发生：步骤再长也只是裁最旧的步骤，轮合计自己保留自己的。
 * 当前轮还在跑时没有合计行，它的实时数字由 `turnStats` 单独提供。
 *
 * 性能
 * ----
 * 每个会话事件 O(1) 折叠，不订阅 `llm/stream`、不开定时器、不轮询、不碰 DOM；
 * 状态是体积有上限的普通 JSON，由 session projection 注册表统一驱动与缓存。
 * 与"给每个 chunk 加钩子"的实时估算方案相比，热路径开销为零。
 *
 * @module dsh-tokenspeed-a/fold
 */

/** 步骤流水最多保留多少条（独立的上限，超出丢最旧的；默认 1000 步）。 */
export const DEFAULT_MAX_STEPS = 1000
/** 轮合计流水最多保留多少条（独立的上限，超出丢最旧的；默认 200 轮）。 */
export const DEFAULT_MAX_TURNS = 200
/** 对外发布（wire）的最近历史条数上限。面板可滚动，所以窗口给得比一屏多。 */
export const DEFAULT_RECENT_LIMIT = 30
/** 对外发布的「每轮」汇总条数上限（本轮口径的面板只读这一列）。 */
export const DEFAULT_TURN_HISTORY_LIMIT = 20

/**
 * 把任意输入夹到 [min, max] 的整数，非法输入取 fallback。
 * @param {unknown} value 配置值。
 * @param {number} min 下界。
 * @param {number} max 上界。
 * @param {number} fallback 非法时的回退。
 * @returns {number} 夹取后的整数。
 */
export function clampInt(value, min, max, fallback) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, Math.round(numeric)))
}

/**
 * 把插件配置解析成折叠 / 视图选项，未知键忽略。
 * @param {{maxSteps?: unknown, maxTurns?: unknown, maxEntries?: unknown, maxTurnSteps?: unknown, recentLimit?: unknown, turnHistoryLimit?: unknown}} [config] 插件行配置。
 * @returns {{maxSteps: number, maxTurns: number, recentLimit: number, turnHistoryLimit: number}} 已校验的选项。
 */
export function resolveOptions(config = {}) {
  // `maxEntries` / `maxTurnSteps` 是旧版「步骤 + 轮合计共享一条流水」的总数上限；
  // 现在两条流水分开存，旧名当作 maxSteps 的别名，maxTurns 没单独配置时也沿用它，
  // 这样老配置的意图（收紧历史占用）仍然生效，同时不会把旧上限直接丢掉。
  const legacyEntries = config?.maxEntries ?? config?.maxTurnSteps
  const maxSteps = clampInt(config?.maxSteps ?? legacyEntries, 1, 5_000, DEFAULT_MAX_STEPS)
  const maxTurns = clampInt(config?.maxTurns ?? legacyEntries, 1, 1_000, DEFAULT_MAX_TURNS)
  // 发布条数不能超过各自流水保留的条数，否则列表永远显示不满。
  const recentLimit = Math.min(
    maxSteps,
    clampInt(config?.recentLimit, 1, 60, DEFAULT_RECENT_LIMIT),
  )
  const turnHistoryLimit = Math.min(
    maxTurns,
    clampInt(config?.turnHistoryLimit, 1, 200, DEFAULT_TURN_HISTORY_LIMIT),
  )
  return { maxSteps, maxTurns, recentLimit, turnHistoryLimit }
}

/** 空日志的初始状态；所有字段都是普通 JSON 值（持久化缓存的前提）。 */
export function initialState() {
  return {
    /** 当前（或最近）轮次号，-1 表示还没有轮次。 */
    turn: -1,
    /** 当前（或最近）步骤号，-1 表示还没有步骤。 */
    step: -1,
    /** 进行中的步骤边界；null 表示步骤之间（工具执行或空闲）。 */
    open: null,
    turnStartedAt: null,
    turnEndedAt: null,
    turnTokens: 0,
    turnDecodeMs: 0,
    turnTtftMs: 0,
    turnTtftSteps: 0,
    turnMeasured: 0,
    turnMissed: 0,
    /** 本轮各步模型用时之和；还没有任何一步组装出消息时为 null。 */
    turnModelMs: null,
    /** 本轮各步工具调用用时之和；还没有任何一对 tool/call → tool/result 时为 null。 */
    turnToolMs: null,
    /** 跨轮步骤流水（含 `kind: 'step'`），按时间升序，长度受 maxSteps 约束。 */
    steps: [],
    /** 已结束轮的合计流水（含 `kind: 'turn'`），按时间升序，长度受 maxTurns 约束。 */
    turns: [],
  }
}

/**
 * 取厂商上报的输出 token 数。
 * @param {unknown} usage 一条 usage 记录。
 * @returns {number | null} 合法计数，或 null（缺失 / 非法）。
 */
export function outputTokensOf(usage) {
  if (typeof usage !== 'object' || usage === null) return null
  const value = /** @type {{outputTokens?: unknown}} */ (usage).outputTokens
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * 从 `assistant/message` 事件里取输出 token：优先事件直属 usage，其次消息内嵌流中
 * 最后一个 `usage` 块（部分适配器只把它留在流里）。
 * @param {{usage?: unknown, stream?: unknown}} data 事件 data。
 * @returns {number | null} 输出 token 数或 null。
 */
export function messageOutputTokens(data) {
  if (typeof data !== 'object' || data === null) return null
  const direct = outputTokensOf(data.usage)
  if (direct !== null) return direct
  const stream = data.stream
  if (!Array.isArray(stream)) return null
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (typeof record !== 'object' || record === null) continue
    if (record.type !== 'chunk') continue
    const chunk = record.chunk
    if (typeof chunk !== 'object' || chunk === null || chunk.type !== 'usage') continue
    const value = outputTokensOf(chunk.usage)
    if (value !== null) return value
  }
  return null
}

/**
 * 这个 chunk 是否携带"模型真的吐出了一个 token"的语义。
 * 与 `@deepseek-ai/dsh-llm` 的 `isTokenDelta` 同一判据（块边界、usage、finish 都不算），
 * 这里本地实现以免把插件绑定到某个 profile 可能装着的旧版 dsh-llm 上。
 * @param {unknown} chunk 流块。
 * @returns {boolean} 是首个/普通 token 增量则为 true。
 */
export function isTokenDelta(chunk) {
  if (typeof chunk !== 'object' || chunk === null) return false
  const typed = /** @type {{type?: unknown, text?: unknown, argumentsDelta?: unknown, name?: unknown}} */ (chunk)
  switch (typed.type) {
    case 'text-delta':
    case 'reasoning-delta':
      return typeof typed.text === 'string' && typed.text !== ''
    case 'tool-call-delta':
      return (typeof typed.argumentsDelta === 'string' && typed.argumentsDelta !== '')
        || typed.name !== undefined
    default:
      return false
  }
}

/**
 * 一个打包增量段（text-chunks / reasoning-chunks / tool-call-chunks）里首个 token 的时间。
 * 段内时间由 `time0` + 逐段 `dt` 前缀和还原。
 * @param {{type?: unknown, time0?: unknown, dt?: unknown, texts?: unknown, args?: unknown, name?: unknown}} run 打包段。
 * @returns {number | null} 还原出的墙钟毫秒，或 null。
 */
export function runFirstTokenTime(run) {
  const isToolRun = run.type === 'tool-call-chunks'
  if (typeof run.time0 !== 'number') return null
  // 带名字的 tool-call 段在段首就宣告了这次调用，和官方实现一致直接取 time0。
  if (isToolRun && run.name !== undefined) return run.time0
  const fragments = isToolRun ? run.args : run.texts
  if (!Array.isArray(fragments)) return null
  const deltas = Array.isArray(run.dt) ? run.dt : []
  let time = run.time0
  for (let index = 0; index < fragments.length; index += 1) {
    if (index > 0) {
      const delta = deltas[index - 1]
      time += typeof delta === 'number' ? delta : 0
    }
    const fragment = fragments[index]
    if (typeof fragment === 'string' && fragment !== '') return time
  }
  return null
}

/**
 * 一条已持久化模型流里首个 token 的墙钟时间。
 * @param {unknown} stream `assistant/message` / `assistant/attempt` 的内嵌流记录。
 * @returns {number | null} 首 token 时间，或 null（没有任何 token）。
 */
export function firstTokenTime(stream) {
  if (!Array.isArray(stream)) return null
  for (const record of stream) {
    if (typeof record !== 'object' || record === null) continue
    if (record.type === 'chunk') {
      if (typeof record.time !== 'number') continue
      if (isTokenDelta(record.chunk)) return record.time
      continue
    }
    const time = runFirstTokenTime(record)
    if (time !== null) return time
  }
  return null
}

/**
 * 新建进行中步骤的边界与累计槽。
 * @param {number} turn 轮次号。
 * @param {number} step 步骤号。
 * @param {number} at 步骤开始时间（`step/start` 事件的墙钟）。
 * @returns {object} 进行中步骤状态。
 */
function openStep(turn, step, at) {
  return {
    turn,
    step,
    startTime: at,
    /** 本步观测到的最早首 token（可能来自失败重试的尝试），用于 TTFT。 */
    firstTokenTime: null,
    /** 模型是否正在生成：`llm/retry-started` 会把它重新点亮。 */
    genStartedAt: at,
    tokens: 0,
    decodeMs: 0,
    ttftMs: null,
    messages: 0,
    hasUsage: false,
    measured: false,
    interrupted: false,
    /** 模型用时：step/start → 首条 assistant/message 落盘；还没组装出消息时为 null。 */
    modelMs: null,
    /** 本步已配对 tool/call → tool/result 的耗时之和；一对都没配到时为 null。 */
    toolMs: null,
    /** 已派发、还没拿到结果的工具调用（callId → 派发时刻）；步骤关闭时随 open 一起丢弃。 */
    pendingCalls: {},
  }
}

/**
 * 重置一轮的累计桶；历史流水（steps / turns）保持不动。
 * @param {object} state 当前状态。
 * @param {number} turn 新一轮号。
 * @param {number} at 轮次开始墙钟。
 * @returns {object} 新一轮的状态。
 */
function startTurn(state, turn, at) {
  return {
    ...state,
    turn,
    step: -1,
    open: null,
    turnStartedAt: at,
    turnEndedAt: null,
    turnTokens: 0,
    turnDecodeMs: 0,
    turnTtftMs: 0,
    turnTtftSteps: 0,
    turnMeasured: 0,
    turnMissed: 0,
    turnModelMs: null,
    turnToolMs: null,
  }
}

/**
 * 把一条记录推进历史流水，长度超过上限时丢最旧的。
 * @param {object[]} entries 现有流水。
 * @param {object} record 新记录。
 * @param {number} max 上限。
 * @returns {object[]} 新数组。
 */
function pushBounded(entries, record, max) {
  const kept = entries.length >= max ? entries.slice(entries.length - max + 1) : entries.slice()
  kept.push(record)
  return kept
}

/**
 * 把进行中步骤折成对外可读的步骤记录。
 * @param {object} open 进行中步骤。
 * @param {boolean} pending 该步是否还没收到 `step/end`（数字已由消息落盘确定，重试仍可能改写）。
 * @returns {object} 步骤记录。
 */
function stepEntryOf(open, pending) {
  const measured = open.measured === true
  return {
    kind: 'step',
    turn: open.turn,
    step: open.step,
    tokens: measured ? open.tokens : null,
    decodeMs: measured ? open.decodeMs : null,
    ttftMs: open.ttftMs,
    modelMs: open.modelMs,
    toolMs: open.toolMs,
    miss: measured ? null : (open.hasUsage ? 'no-timing' : 'no-usage'),
    interrupted: open.interrupted === true,
    pending,
  }
}

/**
 * 收掉一个敞开的步骤：把记录推进历史，并计入"无反馈"统计。
 *
 * 即使这一步一条消息都没有落盘（失败/取消）也照样记一条：历史列表必须能和
 * "本轮有 N 步没有反馈"对得上，用户才看得见被排除的是哪一步。
 *
 * 正常路径由 `step/end` 触发；`step/start`（缺结束事件）与 `turn/end`（兜底）也会走这里，
 * 保证历史不会因为丢事件而整段消失。
 * @param {object} state 当前状态。
 * @param {object} open 要收掉的进行中步骤。
 * @param {{maxSteps?: number}} options 折叠选项。
 * @returns {object} 收掉后的新状态。
 */
function closeOpenStep(state, open, options) {
  const next = { ...state, open: null }
  if (!open.measured) next.turnMissed += 1
  next.steps = pushBounded(
    state.steps,
    stepEntryOf(open, false),
    options?.maxSteps ?? DEFAULT_MAX_STEPS,
  )
  return next
}

/**
 * 在历史里补一条"上一轮合计"：换轮时调用，把刚结束那一轮的聚合固定成一行。
 *
 * 只看本轮是否有过步骤：一整个空轮（被拒 / 没有任何 step）不留合计行，
 * 否则历史里会出现一行"0 步"的噪音。
 * @param {object} state 当前状态（仍是上一轮的累计）。
 * @param {{maxTurns?: number}} options 折叠选项。
 * @returns {object} 追加合计行后的新状态（没有可记的就原样返回）。
 */
function summarizeTurn(state, options) {
  const steps = state.turnMeasured + state.turnMissed
  if (state.turn < 0 || steps === 0) return state
  const entry = {
    kind: 'turn',
    turn: state.turn,
    tokens: state.turnTokens,
    decodeMs: state.turnDecodeMs,
    ttftMs: state.turnTtftMs,
    modelMs: state.turnModelMs,
    toolMs: state.turnToolMs,
    ttftSteps: state.turnTtftSteps,
    measured: state.turnMeasured,
    missed: state.turnMissed,
    steps,
    startedAt: state.turnStartedAt,
    endedAt: state.turnEndedAt,
  }
  return {
    ...state,
    turns: pushBounded(state.turns, entry, options?.maxTurns ?? DEFAULT_MAX_TURNS),
  }
}

/**
 * 一步一个事件地折叠。
 *
 * 约定：不关心的事件必须返回**同一个引用**，注册表的 `Object.is` 闸门据此跳过下游工作。
 * @param {object} state 之前事件折完的状态。
 * @param {object} event 已提交的会话事件（`{type, data, time, seq}`）。
 * @param {{maxSteps?: number, maxTurns?: number}} options 折叠选项。
 * @returns {object} 新状态，或原状态引用。
 */
export function fold(state, event, options) {
  if (typeof event !== 'object' || event === null) return state
  const time = typeof event.time === 'number' ? event.time : Date.now()
  const data = typeof event.data === 'object' && event.data !== null ? event.data : {}

  switch (event.type) {
    case 'turn/start': {
      const turn = Number(data.turn)
      if (!Number.isFinite(turn)) return state
      // 同一轮重复的 turn/start 不再清空累计。
      if (state.turn === turn && state.turnStartedAt !== null) return state
      // 先把上一轮钉成合计行，再开新一轮的累计桶。
      return startTurn(summarizeTurn(state, options), turn, time)
    }

    case 'step/start': {
      const turn = Number(data.turn)
      const step = Number(data.step)
      if (!Number.isFinite(turn) || !Number.isFinite(step)) return state
      if (state.open !== null && state.open.turn === turn && state.open.step === step) return state
      let base = state
      if (state.turn !== turn || state.turnStartedAt === null) {
        // 缺 turn/start 时由步骤自报轮次接管：同样先给上一轮补合计行。
        base = startTurn(summarizeTurn(state, options), turn, time)
      } else if (state.open !== null) {
        // 正常路径总会先来 step/end；缺了它（截断日志、第三方写入）也先把上一步收进历史。
        base = closeOpenStep(state, state.open, options)
      }
      return { ...base, step, open: openStep(turn, step, time) }
    }

    case 'llm/retry-started': {
      const open = state.open
      if (open === null || open.turn !== data.turn || open.step !== data.step) return state
      // 重试重新开始生成：把"生成中"点亮，新的尝试自己重新算首 token。
      return { ...state, open: { ...open, genStartedAt: time } }
    }

    case 'assistant/attempt': {
      // 没有落成消息的失败尝试：只贡献"首个 token 出现过"这一事实（TTFT），不累计 token/耗时。
      const open = state.open
      if (open === null || open.turn !== data.turn || open.step !== data.step) return state
      const first = firstTokenTime(data.stream)
      if (first === null) return state
      if (open.firstTokenTime !== null && open.firstTokenTime <= first) return state
      return { ...state, open: { ...open, firstTokenTime: first } }
    }

    case 'assistant/message': {
      const open = state.open
      if (open === null || open.turn !== data.turn || open.step !== data.step) return state
      const first = firstTokenTime(data.stream)
      const tokens = messageOutputTokens(data)
      // 本次尝试自己的 decode 窗口：它的首 token → 消息落盘。
      // 用"本次尝试"而不是"本步最早首 token"，失败重试的空转时间不会被算进解码耗时。
      const decodeMs = first === null ? null : Math.max(0, time - first)
      const measurable = tokens !== null && decodeMs !== null && decodeMs >= 1
      // 模型用时 = 步骤开始 → 首条落盘消息（含首字等待与重试等待）；重试再次落盘不重复计。
      const firstMessage = open.modelMs === null
      const modelMs = firstMessage ? Math.max(0, time - open.startTime) : open.modelMs

      const nextOpen = {
        ...open,
        // 一次成功的消息落盘意味着本步生成结束；重试会由 llm/retry-started 重新点亮。
        genStartedAt: null,
        messages: open.messages + 1,
        modelMs,
        interrupted: open.interrupted === true || data.interrupted === true,
        hasUsage: open.hasUsage || tokens !== null,
        firstTokenTime: first !== null && (open.firstTokenTime === null || first < open.firstTokenTime)
          ? first
          : open.firstTokenTime,
      }
      if (measurable) {
        nextOpen.tokens += tokens
        nextOpen.decodeMs += decodeMs
        nextOpen.measured = true
      }

      const next = { ...state, step: open.step, open: nextOpen }
      if (firstMessage) next.turnModelMs = (state.turnModelMs ?? 0) + modelMs
      if (measurable) {
        next.turnTokens += tokens
        next.turnDecodeMs += decodeMs
        // 每步只计一次"有反馈"，重试产生多条消息时不重复计数。
        if (!open.measured) next.turnMeasured += 1
      }
      // TTFT 用本步最早的首 token，且每步只记一次；失败重试的等待时间属于首字延迟。
      if (nextOpen.ttftMs === null) {
        const anchor = nextOpen.firstTokenTime ?? first
        if (anchor !== null) {
          const ttft = Math.max(0, anchor - open.startTime)
          nextOpen.ttftMs = ttft
          next.turnTtftMs += ttft
          next.turnTtftSteps += 1
        }
      }
      return next
    }

    case 'tool/call': {
      const open = state.open
      const turn = Number(data.turn)
      const step = Number(data.step)
      if (open === null || open.turn !== turn || open.step !== step) return state
      const callId = data.callId
      if (typeof callId !== 'string' || callId === '') return state
      // 工具调用只归属它所在的那一步；重复派发同一 callId 时以后到者为准。
      return {
        ...state,
        open: { ...open, pendingCalls: { ...open.pendingCalls, [callId]: time } },
      }
    }

    case 'tool/result': {
      const open = state.open
      const turn = Number(data.turn)
      const step = Number(data.step)
      if (open === null || open.turn !== turn || open.step !== step) return state
      const callId = data.message?.source?.callId
      if (typeof callId !== 'string' || !Object.hasOwn(open.pendingCalls, callId)) return state
      const elapsed = Math.max(0, time - open.pendingCalls[callId])
      const pendingCalls = { ...open.pendingCalls }
      delete pendingCalls[callId]
      // 每次配对逐条累加（并行调用按各自耗时相加，与内置统计同一口径）。
      return {
        ...state,
        open: { ...open, pendingCalls, toolMs: (open.toolMs ?? 0) + elapsed },
        turnToolMs: (state.turnToolMs ?? 0) + elapsed,
      }
    }

    case 'step/end': {
      const open = state.open
      if (open === null) return state
      if (open.turn !== data.turn || open.step !== data.step) {
        // 边界对不上（缺事件 / 交错）：只能先把敞开的步骤收掉，不污染累计。
        return { ...state, open: null }
      }
      return closeOpenStep(state, open, options)
    }

    case 'turn/end': {
      const turn = Number(data.turn)
      const base = Number.isFinite(turn) && state.turn !== turn
        ? state
        : { ...state, turnEndedAt: time }
      // 兜底：整轮结束时仍敞开的步骤照样收进历史（正常路径由 step/end 收）。
      if (base.open === null) return base === state ? state : base
      return closeOpenStep(base, base.open, options)
    }

    default:
      return state
  }
}

/**
 * 从后往前找最近一条步骤记录。
 * @param {object[]} entries 步骤流水。
 * @returns {object | null} 步骤记录或 null。
 */
function lastStepEntry(entries) {
  return entries.length === 0 ? null : entries[entries.length - 1]
}

/**
 * 取「本步」口径的发布窗口：把两条独立流水按时间归并，取最近 `limit` 条，
 * 并**保证最近一条轮合计在窗口里**。
 *
 * 跨两条流水还原时序只用一个不变量：轮 T 的合计行永远在 T 轮所有步骤之后、
 * T 之后任何一轮的步骤之前（DSH 的轮次号逐轮递增）；每轮内部步骤本就按先后排列。
 * 因此从两个数组尾部归并就够了，不必把所有历史排序一遍。
 *
 * 长轮次（几十步）会把上一轮的合计行挤出窗口，界面上就再也看不到轮次边界了。
 * 归并后若窗口里没有任何合计行，就把最近一条合计行补到窗口首位、顶掉最旧的一条：
 * 窗口长度不变，而"上一轮合计 + 本轮各步"始终读得通。
 *
 * @param {object[]} steps 步骤流水（不含进行中的步骤）。
 * @param {object[]} turns 已结束轮的合计流水。
 * @param {number} limit 窗口长度。
 * @returns {object[]} 窗口内的记录（升序）。
 */
function windowEntries(steps, turns, limit) {
  const window = []
  let stepIndex = steps.length - 1
  let turnIndex = turns.length - 1
  while (window.length < limit && (stepIndex >= 0 || turnIndex >= 0)) {
    // 步骤所属轮次更大 ⇒ 它比当前轮合计更晚；同轮时合计在步骤之后。
    const takeStep = turnIndex < 0
      || (stepIndex >= 0 && steps[stepIndex].turn > turns[turnIndex].turn)
    if (takeStep) {
      window.push(steps[stepIndex])
      stepIndex -= 1
    } else {
      window.push(turns[turnIndex])
      turnIndex -= 1
    }
  }
  window.reverse()
  if (window.length <= 1 || window.some(entry => entry.kind === 'turn')) return window
  const latestTurn = turns[turns.length - 1]
  return latestTurn === undefined ? window : [latestTurn, ...window.slice(1)]
}

/**
 * 当前轮的聚合快照：与 `state.turns` 里的轮合计行同一形状。
 * 「本轮口径」的每轮列表要用它把正在跑的这一轮也排进去。
 * @param {object} state 当前状态（取当前轮的累计桶）。
 * @returns {object} 轮合计记录。
 */
function turnEntryOfState(state) {
  return {
    kind: 'turn',
    turn: state.turn,
    tokens: state.turnTokens,
    decodeMs: state.turnDecodeMs,
    ttftMs: state.turnTtftMs,
    modelMs: state.turnModelMs,
    toolMs: state.turnToolMs,
    ttftSteps: state.turnTtftSteps,
    measured: state.turnMeasured,
    missed: state.turnMissed,
    steps: state.turnMeasured + state.turnMissed,
    startedAt: state.turnStartedAt,
    endedAt: state.turnEndedAt,
  }
}

/**
 * 生成给客户端的整值视图。
 *
 * 只发布显示所需的少量事实；数字全部来自厂商 usage 与持久时间戳，客户端不做任何折算。
 * @param {object} state 当前状态。
 * @param {{recentLimit: number, turnHistoryLimit?: number}} options 视图选项。
 * @returns {object} wire 视图值（普通 JSON）。
 */
export function buildView(state, options) {
  const open = state.open
  const pending = open !== null && open.messages > 0 ? stepEntryOf(open, true) : null
  const limit = options?.recentLimit ?? DEFAULT_RECENT_LIMIT
  // 进行中的步骤永远排在最后；窗口给它的位置从流水里扣掉。
  const room = Math.max(1, limit - (pending === null ? 0 : 1))
  const recent = windowEntries(state.steps, state.turns, room)
  const generating = open !== null && open.genStartedAt !== null
  // 「本轮口径」只看轮：已结束轮的合计流水加当前轮（还没写合计行，用累计桶现拼）。
  // 当前轮至少完成过一步才列（还没走完的轮没数字，列出来只是一行 0）。
  const turnHistoryLimit = options?.turnHistoryLimit ?? DEFAULT_TURN_HISTORY_LIMIT
  const hasCurrentTurn = state.turn >= 0 && state.turnStartedAt !== null
    && state.turnMeasured + state.turnMissed > 0
  const turnHistory = [
    ...state.turns,
    ...(hasCurrentTurn ? [turnEntryOfState(state)] : []),
  ].slice(-turnHistoryLimit)
  return {
    phase: generating ? 'generating' : 'idle',
    turn: state.turn,
    step: state.step,
    openStartedAt: generating ? open.genStartedAt : null,
    turnStartedAt: state.turnStartedAt,
    turnEndedAt: state.turnEndedAt,
    turnStats: {
      tokens: state.turnTokens,
      decodeMs: state.turnDecodeMs,
      ttftMs: state.turnTtftMs,
      modelMs: state.turnModelMs,
      toolMs: state.turnToolMs,
      ttftSteps: state.turnTtftSteps,
      measured: state.turnMeasured,
      missed: state.turnMissed,
      steps: state.turnMeasured + state.turnMissed,
    },
    stepStats: pending ?? lastStepEntry(state.steps),
    recent: pending === null ? recent : [...recent, pending],
    turnHistory,
  }
}
