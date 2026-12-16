# dsh-tokenspeed-a

[English](README.md) | 中文

在 DeepSeek Harness 的输入框下面放一颗小胶囊，随时看看现在吐字有多快。

- 胶囊上直接显示 **本轮** 或 **本步** 的 tok/s，点一下展开面板，可以随时切换口径。
- 面板最上方是**步骤历史**，会跟着口径变：
  - 选「本步」时是「每轮 + 每步」的组合表：共用一张表头和一套自适应列宽；步骤按行列出输出 token、模型用时、工具用时、TTFT、速度，每轮结束时多出一行轮合计（首列合并成 `N 轮(步数)`，数值直接对齐到上面的列）；只有一步的轮会合并成那一条轮合计行，不再单列步骤行；
  - 选「本轮」时只显示每轮汇总：轮次、步数、输出 token、模型用时、工具用时、TTFT、平均速度。
- 历史区下面是当前口径的明细：输出 token、模型用时、工具调用用时、首字延迟、有反馈的步骤比例，以及本轮用时。

## 截图

![输出速度截图：本轮口径的每轮汇总与当前轮明细](assets/screenshot.png)

## 数字是从哪来的

全部来自已经落盘的既成事实：

- **输出 token**：请求结束时厂商上报的 `usage.outputTokens`，随 `assistant/message` 进日志；
- **模型用时**：`step/start` → 该步第一条 `assistant/message` 落盘（含首字等待与重试等待）；
- **工具调用用时**：本步内每条 `tool/call` → 对应 `tool/result` 的墙钟时间之和（没有结果的调用不计）；
- **TTFT**：`step/start` → 本步最早出现的首个 token；
- **解码耗时**（速度的分母，面板上不再单独列）：消息流里第一个 token → 消息落盘。

`speed = 输出 token ÷ 解码耗时`。模型用时/工具调用用时与 DSH 内置的 `sessionStats`（`llmMs` / `toolMs`）
是同一套口径，本机实测两者合计一分不差；平均速度也和自带 `activity` 胶囊对得上。

## 三件先说清楚的事

1. **数字会晚一拍。** 精确的 token 数只能等 API 在请求结束时回话：正在生成的时候，胶囊显示上一次结算的真实值（带一个呼吸点）；`assistant/message` 一落盘，这一步的数字立刻更新，不用等工具阶段结束。
2. **没有反馈就不给数字。** 厂商没报 usage、或者流里找不到首 token 时间，这一步就是「—」，在历史上标成「未上报 token / 缺少首字时间」，不参与任何聚合。我们不做「4 字节 = 1 token」这种估算。
3. **开销约等于没有。** 每个会话事件一次 O(1) 的纯折叠，不拦模型流、不给每个 chunk 挂钩子；工具用时只维护当前步骤里还没返回的调用，拿到结果立刻删掉。平时没有定时器和轮询（只在你打开面板时有个 1 秒的刷新）。步骤与轮合计分开存：默认各留 1000 步与 200 轮，互不挤占；每个会话、每个 sub agent 各算各的。

## 安装

在 **插件 → 插件市场** 收录后，搜索 `Token speed` 或 `dsh-tokenspeed-a` 就能一键安装。

还没收录、或想直接从 GitHub 装：

```sh
dsh plugin --profile web add github:kunanaxp/dsh-tokenspeed-a
```

也可以用 GitHub Release 里的预构建 tarball：

```sh
dsh plugin --profile web add "https://github.com/kunanaxp/dsh-tokenspeed-a/releases/latest/download/dsh-tokenspeed-a.tgz"
```

把 `web` 换成你实际使用的 profile（桌面版默认是 `desktop`）。

想卸掉就用 `plugin_manager` 的 `remove_bundle`（目标 `dsh-tokenspeed-a`）。

## 可调（一般不用动）

在 profile 的 `cordis.patch.yml` 里：

```yaml
- insert:
    - id: tokenspeed-a
      name: dsh-tokenspeed-a
      config:
        maxSteps: 1000        # 步骤历史最多留多少步（独立上限）
        maxTurns: 200         # 轮合计最多留多少轮（独立上限）
        recentLimit: 30       # 「本步」历史表最多列几条
        turnHistoryLimit: 20  # 「本轮」每轮表最多列几轮
```

旧名 `maxEntries` / `maxTurnSteps` 仍可用：它们同时收紧 `maxSteps` 与 `maxTurns`。
每条保留的步骤只占一百来字节，调大 `maxSteps` 不会明显增加内存；只有面板需要的那部分
（`recentLimit` / `turnHistoryLimit`）会发到浏览器。

## 一些取舍，不是 bug

- 提供方不上报 usage 时，就没有速度可看。
- TTFT 靠流里的时间戳；个别适配器给不出，就只缺这一格，速度照样算。
- 重试时，失败尝试的空转不算解码耗时，但算进首字延迟与模型用时（用户确实等了）；每步的「有反馈」只计一次。
- 工具用时按每条调用逐次相加，并行调用会把重叠时间算两次（与 DSH 内置统计一致）；还没拿到结果的调用不计。
- 被取消 / 失败的步骤没有落盘消息，模型用时显示「—」，不拿墙钟时间凑数。
- 「本轮用时」按 1 秒粒度刷新。
- 历史有条数上限（默认 1000 步 / 200 轮），不提供翻页和搜索；面板只显示最近
  `recentLimit` 步 / `turnHistoryLimit` 轮，想多看就把配置调大。
- 只测输出侧；输入和缓存命中看自带的使用量胶囊。

## 开发

`node --test test/`（45 个用例）跑单测。`index.js` 是宿主侧，`client.js` 是浏览器侧，`src/fold.js` 是零依赖的纯折叠。设计上参考了 `dsh-global-tps`、`dsh-live-token-stats` 和内核的 `sessionStats`——借了槽位、投影与时间口径的写法，没借它们的估算算法。
