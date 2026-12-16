# dsh-tokenspeed-a

English | [中文](README.zh.md)

A small pill in the DeepSeek Harness composer dock, showing how fast tokens are currently coming out.

- The pill shows the **current turn** or **current step** tok/s directly; click it to open a panel and switch the scope at any time.
- At the top of the panel is the **step history**, which follows the selected scope:
  - In Step mode it is a combined turn + step table: one header and one set of adaptive columns. Steps are listed row by row with output tokens, model time, tool time, TTFT and speed; each completed turn adds a turn summary row (the first column combines turn and step count as `Turn N (M steps)`, and the numbers line up under the same columns). Turns with only one step are collapsed into that single summary row.
  - In Turn mode it shows turn summaries only: turn, steps, output tokens, model time, tool time, TTFT and average speed.
- Below the history is the detail view for the current scope: output tokens, model time, tool-call time, TTFT, the fraction of steps with feedback, and turn elapsed time.

## Screenshot

![Output speed screenshot: per-turn summary and current-turn detail](assets/screenshot.png)

## Where the numbers come from

Everything comes from facts already committed to disk:

- **Output tokens**: the provider's `usage.outputTokens` reported when the request ends, carried into the log by `assistant/message`.
- **Model time**: `step/start` → the first `assistant/message` for that step being committed (includes waiting for the first token and retry waits).
- **Tool-call time**: the sum of wall-clock time from each `tool/call` in the step to its matching `tool/result` (calls with no result are not counted).
- **TTFT**: `step/start` → the earliest first token observed in the step.
- **Decode time** (the denominator of speed, no longer shown separately): the first token in the message stream → the message being committed.

`speed = output tokens ÷ decode time`. Model time and tool-call time use the same definitions as DSH's built-in
`sessionStats` (`llmMs` / `toolMs`); on our machine the totals match to the millisecond, and the average speed
matches the built-in `activity` pill.

## Three things to know up front

1. **Numbers arrive one beat late.** Exact token counts can only be known when the API answers at the end of the request: while a step is generating, the pill shows the last settled real value (with a pulsing dot); as soon as `assistant/message` is committed, that step's numbers update immediately without waiting for the tool phase to finish.
2. **No feedback, no number.** If the provider does not report usage, or the stream has no readable first-token time, that step shows "—" and is marked in history as "no usage reported / no first-token time"; it is excluded from every aggregate. We do not use "4 bytes = 1 token" or similar guessing.
3. **The overhead is essentially zero.** Each session event is one O(1) pure fold; it does not intercept the model stream or add a hook per chunk. Tool timing only tracks calls in the current step that have not returned yet, and drops them as soon as results arrive. There are no background timers or polling (only a one-second refresh while the panel is open). Steps and turn summaries are stored separately with independent caps: 1000 steps and 200 turns by default, so neither can crowd out the other; each session and each sub-agent is measured independently.

## Install

After the plugin is listed in **Plugins → Plugin market**, search for `Token speed` or `dsh-tokenspeed-a` and install it with one click.

Before it is listed, or to install directly from GitHub:

```sh
dsh plugin --profile web add github:kunanaxp/dsh-tokenspeed-a
```

You can also use the prebuilt tarball attached to the GitHub Release:

```sh
dsh plugin --profile web add "https://github.com/kunanaxp/dsh-tokenspeed-a/releases/latest/download/dsh-tokenspeed-a.tgz"
```

Replace `web` with the profile you actually use (the desktop app uses `desktop` by default).

To remove it, use `plugin_manager`'s `remove_bundle` (target `dsh-tokenspeed-a`).

## Tunable (usually not needed)

In the profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: tokenspeed-a
      name: dsh-tokenspeed-a
      config:
        maxSteps: 1000        # Max steps kept in step history (independent cap)
        maxTurns: 200         # Max turn summaries kept (independent cap)
        recentLimit: 30       # Max rows in the Step history table
        turnHistoryLimit: 20  # Max turns listed in the Turn table
```

The legacy names `maxEntries` / `maxTurnSteps` still work: they tighten both `maxSteps` and `maxTurns`.
Each retained step takes on the order of a hundred bytes, so raising `maxSteps` will not noticeably increase memory;
only the part the panel needs (`recentLimit` / `turnHistoryLimit`) is sent to the browser.

## Trade-offs, not bugs

- When the provider does not report usage, there is no speed to show.
- TTFT relies on timestamps in the stream; if an adapter cannot provide them, only that cell is missing and speed is still computed.
- On retries, idle time from failed attempts is excluded from decode time but included in TTFT and model time (the user did wait); each step counts as "has feedback" once.
- Tool time adds each call's interval separately; parallel calls count overlapping time twice (consistent with DSH's built-in statistics), and calls with no result yet are not counted.
- A cancelled or failed step with no committed message shows model time as "—"; we do not fill it in from wall-clock time.
- Turn elapsed time refreshes at one-second granularity.
- History has caps (1000 steps / 200 turns by default) and offers no paging or search; the panel only shows the latest `recentLimit` steps / `turnHistoryLimit` turns—raise the limits if you want to see more.
- Only the output side is measured; for input and cache hits, use the built-in usage pill.

## Development

Run `node --test test/` (45 tests). `index.js` is the host side, `client.js` is the browser side, and `src/fold.js` is a zero-dependency pure fold. The design draws on `dsh-global-tps`, `dsh-live-token-stats` and DSH's own `sessionStats`—reusing their slot, projection and timing conventions, not their estimation algorithms.
