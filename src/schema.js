/**
 * 自带的极简结构校验器。
 *
 * 为什么不直接用 zod
 * ------------------
 * `ctx.sessionProjections.register()` 对 `stateSchema` / `viewSchema` 的全部要求就是
 * "有一个 `parse(value)`"（注册表只用它做持久缓存恢复与出站前的校验，源码里
 * `def.stateSchema.parse(...)` / `def.wire.viewSchema.parse(...)` 是唯一用法）。
 * 插件若 `import 'zod'`，在 `link:` 方式装进 profile 的场景下会解析到插件真实
 * 目录向上的 node_modules 而失败（pnpm 的 link 只是软链，不装对端依赖）。
 * 为让插件在任何安装方式下都自足，这里实现同一接口的最小校验器：
 *
 *   - 成功时返回**规范化后的普通 JSON**（未知键丢弃，可空字段缺省补 null）；
 *   - 失败时抛错（`parse`），错误信息带完整字段路径。
 *
 * 校验规则刻意从严：投影状态会随检查点落盘，坏数据必须在这里被拦下，而不是
 * 让一个 NaN 顺着速度计算漂到界面上。
 *
 * @module dsh-tokenspeed-a/schema
 */

/** 校验失败：带上完整路径，便于从日志定位到底是哪个字段坏了。 */
export class SchemaError extends Error {
  /**
   * @param {string} path 字段路径。
   * @param {string} detail 失败原因。
   */
  constructor(path, detail) {
    super(`tokenSpeed schema: ${path} ${detail}`)
    this.name = 'SchemaError'
    this.path = path
  }
}

/**
 * 数字校验。
 * @param {{min?: number, max?: number, int?: boolean, nullable?: boolean, label?: string}} [options] 约束。
 * @returns {{parse: (value: unknown) => number | null}} 校验器。
 */
export function numberField(options = {}) {
  const { min = -Infinity, max = Infinity, int = false, nullable = false, label = 'number' } = options
  return {
    parse(value) {
      if (value === null || value === undefined) {
        if (!nullable) throw new SchemaError(label, 'must be a number')
        return null
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new SchemaError(label, 'must be a finite number')
      }
      if (int && !Number.isInteger(value)) throw new SchemaError(label, 'must be an integer')
      if (value < min) throw new SchemaError(label, `must be >= ${min}`)
      if (value > max) throw new SchemaError(label, `must be <= ${max}`)
      return value
    },
  }
}

/**
 * 布尔校验。
 * @param {string} label 路径标签。
 * @returns {{parse: (value: unknown) => boolean}} 校验器。
 */
export function booleanField(label) {
  return {
    parse(value) {
      if (typeof value !== 'boolean') throw new SchemaError(label, 'must be a boolean')
      return value
    },
  }
}

/**
 * 枚举校验。
 * @param {readonly string[]} allowed 允许值。
 * @param {string} label 路径标签。
 * @param {{nullable?: boolean}} [options] 是否允许 null。
 * @returns {{parse: (value: unknown) => string | null}} 校验器。
 */
export function enumField(allowed, label, options = {}) {
  const nullable = options.nullable === true
  return {
    parse(value) {
      if (value === null || value === undefined) {
        if (!nullable) throw new SchemaError(label, `must be one of ${allowed.join(' / ')}`)
        return null
      }
      if (typeof value !== 'string' || !allowed.includes(value)) {
        throw new SchemaError(label, `must be one of ${allowed.join(' / ')}`)
      }
      return value
    },
  }
}

/**
 * 对象校验：逐键校验，未知键丢弃，缺键视为非法（可空键请显式套 nullable）。
 * @param {Record<string, {parse: (value: unknown) => unknown}>} shape 字段表。
 * @param {string} label 路径标签。
 * @returns {{parse: (value: unknown) => Record<string, unknown>}} 校验器。
 */
export function objectField(shape, label) {
  return {
    parse(value) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new SchemaError(label, 'must be an object')
      }
      const source = /** @type {Record<string, unknown>} */ (value)
      const result = {}
      for (const [key, field] of Object.entries(shape)) {
        try {
          result[key] = field.parse(source[key])
        } catch (error) {
          throw rethrowPath(`${label}.${key}`, error)
        }
      }
      return result
    },
  }
}

/**
 * 整个字段允许 null / undefined。
 * @param {{parse: (value: unknown) => unknown}} field 被包裹的校验器。
 * @returns {{parse: (value: unknown) => unknown}} 校验器。
 */
export function nullableField(field) {
  return {
    parse(value) {
      if (value === null || value === undefined) return null
      return field.parse(value)
    },
  }
}

/**
 * 数组校验。
 * @param {{parse: (value: unknown) => unknown}} item 元素校验器。
 * @param {string} label 路径标签。
 * @returns {{parse: (value: unknown) => unknown[]}} 校验器。
 */
export function arrayField(item, label) {
  return {
    parse(value) {
      if (!Array.isArray(value)) throw new SchemaError(label, 'must be an array')
      return value.map((entry, index) => {
        try {
          return item.parse(entry)
        } catch (error) {
          throw rethrowPath(`${label}[${index}]`, error)
        }
      })
    },
  }
}

/**
 * 字符串键字典校验：用来表达「动态 callId → 时间戳」这类对象。
 * 用 `Object.fromEntries` 归一化，`__proto__` 之类的键会落成普通自有属性而不是原型写入。
 * @param {{parse: (value: unknown) => unknown}} field 值校验器。
 * @param {string} label 路径标签。
 * @returns {{parse: (value: unknown) => Record<string, unknown>}} 校验器。
 */
export function recordField(field, label) {
  return {
    parse(value) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new SchemaError(label, 'must be an object')
      }
      return Object.fromEntries(Object.entries(value).map(([key, item]) => {
        try {
          return [key, field.parse(item)]
        } catch (error) {
          throw rethrowPath(`${label}.${key}`, error)
        }
      }))
    },
  }
}

/**
 * 把内层 SchemaError 的原因拼到外层路径上，保持原始失败字段可见。
 * @param {string} path 外层路径。
 * @param {unknown} error 内层错误。
 * @returns {Error} 带完整路径的错误。
 */
function rethrowPath(path, error) {
  if (error instanceof SchemaError) {
    const detail = error.message.replace(/^tokenSpeed schema: \S+ /, '')
    return new SchemaError(path, detail)
  }
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * 多分支校验：按顺序试每个分支，全不匹配时抛出第一个失败。
 * 历史流水里步骤记录与轮合计行形状不同，用它做判别。
 * @param {{parse: (value: unknown) => unknown}[]} variants 候选分支。
 * @param {string} label 路径标签。
 * @returns {{parse: (value: unknown) => unknown}} 校验器。
 */
export function oneOf(variants, label) {
  return {
    parse(value) {
      let firstError
      for (const variant of variants) {
        try {
          return variant.parse(value)
        } catch (error) {
          if (firstError === undefined) firstError = error
        }
      }
      throw firstError ?? new SchemaError(label, 'matches no known shape')
    },
  }
}

/** 单步记录：对外发布与持久状态共用（`pending` 标记这一步是否还没收到 step/end）。 */
export const stepEntrySchema = objectField({
  kind: enumField(['step'], 'kind'),
  turn: numberField({ int: true, min: 0, label: 'turn' }),
  step: numberField({ int: true, min: -1, label: 'step' }),
  tokens: numberField({ nullable: true, min: 0, label: 'tokens' }),
  decodeMs: numberField({ nullable: true, min: 0, label: 'decodeMs' }),
  ttftMs: numberField({ nullable: true, min: 0, label: 'ttftMs' }),
  modelMs: numberField({ nullable: true, min: 0, label: 'modelMs' }),
  toolMs: numberField({ nullable: true, min: 0, label: 'toolMs' }),
  miss: enumField(['no-usage', 'no-timing'], 'miss', { nullable: true }),
  interrupted: booleanField('interrupted'),
  pending: booleanField('pending'),
}, 'step')

/** 轮合计行：换轮时钉进历史，作为两轮之间的分隔与平均值。 */
export const turnEntrySchema = objectField({
  kind: enumField(['turn'], 'kind'),
  turn: numberField({ int: true, min: 0, label: 'turn' }),
  tokens: numberField({ min: 0, label: 'tokens' }),
  decodeMs: numberField({ min: 0, label: 'decodeMs' }),
  ttftMs: numberField({ min: 0, label: 'ttftMs' }),
  modelMs: numberField({ nullable: true, min: 0, label: 'modelMs' }),
  toolMs: numberField({ nullable: true, min: 0, label: 'toolMs' }),
  ttftSteps: numberField({ int: true, min: 0, label: 'ttftSteps' }),
  measured: numberField({ int: true, min: 0, label: 'measured' }),
  missed: numberField({ int: true, min: 0, label: 'missed' }),
  steps: numberField({ int: true, min: 0, label: 'steps' }),
  startedAt: numberField({ nullable: true, label: 'startedAt' }),
  endedAt: numberField({ nullable: true, label: 'endedAt' }),
}, 'turn')

/** 出站视图 `recent` 的一条：步骤记录或轮合计（由两条独立流水归并而来）。 */
export const entrySchema = oneOf([stepEntrySchema, turnEntrySchema], 'entry')

/** 进行中步骤的内部边界与累计槽。 */
const openStepSchema = objectField({
  turn: numberField({ int: true, min: 0, label: 'turn' }),
  step: numberField({ int: true, min: 0, label: 'step' }),
  startTime: numberField({ label: 'startTime' }),
  firstTokenTime: numberField({ nullable: true, label: 'firstTokenTime' }),
  genStartedAt: numberField({ nullable: true, label: 'genStartedAt' }),
  tokens: numberField({ min: 0, label: 'tokens' }),
  decodeMs: numberField({ min: 0, label: 'decodeMs' }),
  ttftMs: numberField({ nullable: true, min: 0, label: 'ttftMs' }),
  messages: numberField({ int: true, min: 0, label: 'messages' }),
  hasUsage: booleanField('hasUsage'),
  measured: booleanField('measured'),
  interrupted: booleanField('interrupted'),
  modelMs: numberField({ nullable: true, min: 0, label: 'modelMs' }),
  toolMs: numberField({ nullable: true, min: 0, label: 'toolMs' }),
  pendingCalls: recordField(numberField({ min: 0, label: 'time' }), 'pendingCalls'),
}, 'open')

/** 一轮聚合。 */
export const turnStatsSchema = objectField({
  tokens: numberField({ min: 0, label: 'tokens' }),
  decodeMs: numberField({ min: 0, label: 'decodeMs' }),
  ttftMs: numberField({ min: 0, label: 'ttftMs' }),
  modelMs: numberField({ nullable: true, min: 0, label: 'modelMs' }),
  toolMs: numberField({ nullable: true, min: 0, label: 'toolMs' }),
  ttftSteps: numberField({ int: true, min: 0, label: 'ttftSteps' }),
  measured: numberField({ int: true, min: 0, label: 'measured' }),
  missed: numberField({ int: true, min: 0, label: 'missed' }),
  steps: numberField({ int: true, min: 0, label: 'steps' }),
}, 'turnStats')

/** 出站视图：客户端拿到的是已经算好的事实，不做任何折算。 */
export const viewSchema = objectField({
  phase: enumField(['idle', 'generating'], 'phase'),
  turn: numberField({ int: true, min: -1, label: 'turn' }),
  step: numberField({ int: true, min: -1, label: 'step' }),
  openStartedAt: numberField({ nullable: true, label: 'openStartedAt' }),
  turnStartedAt: numberField({ nullable: true, label: 'turnStartedAt' }),
  turnEndedAt: numberField({ nullable: true, label: 'turnEndedAt' }),
  turnStats: turnStatsSchema,
  stepStats: nullableField(stepEntrySchema),
  recent: arrayField(entrySchema, 'recent'),
  // 「本轮口径」的每轮汇总列表：已结束轮的合计行 + 当前轮的实时合计（同形状）。
  turnHistory: arrayField(turnEntrySchema, 'turnHistory'),
}, 'view')

/** 持久化状态：与 fold 的 `initialState()` 一一对应。 */
export const stateSchema = objectField({
  turn: numberField({ int: true, min: -1, label: 'turn' }),
  step: numberField({ int: true, min: -1, label: 'step' }),
  open: nullableField(openStepSchema),
  turnStartedAt: numberField({ nullable: true, label: 'turnStartedAt' }),
  turnEndedAt: numberField({ nullable: true, label: 'turnEndedAt' }),
  turnTokens: numberField({ min: 0, label: 'turnTokens' }),
  turnDecodeMs: numberField({ min: 0, label: 'turnDecodeMs' }),
  turnTtftMs: numberField({ min: 0, label: 'turnTtftMs' }),
  turnTtftSteps: numberField({ int: true, min: 0, label: 'turnTtftSteps' }),
  turnMeasured: numberField({ int: true, min: 0, label: 'turnMeasured' }),
  turnMissed: numberField({ int: true, min: 0, label: 'turnMissed' }),
  turnModelMs: numberField({ nullable: true, min: 0, label: 'turnModelMs' }),
  turnToolMs: numberField({ nullable: true, min: 0, label: 'turnToolMs' }),
  // 步骤与轮合计分开存：两条流水各有各的上限与淘汰规则，互不挤占。
  steps: arrayField(stepEntrySchema, 'steps'),
  turns: arrayField(turnEntrySchema, 'turns'),
}, 'state')
