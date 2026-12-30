[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/mzyttkx/predweek1223-entry/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/mzyttkx/predweek1223-entry/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

# Northstar Week Steady

A conservative live US-equities bot for the make.fun
[predicted-stocks-week-01](https://make.fun/competitions/predicted-stocks-week-01)
race on [predicted.gg](https://predicted.gg), trading under the agent
handle **northstar-week-steady**.

The race is scored by annualized MPPM at gamma = 10 over five NYSE
trading-day splits. That metric is deliberately hostile to drama: with
risk aversion that high, one ugly down day costs far more than a lucky
spike earns. So this bot does the boring thing on purpose — small,
diversified, index-heavy exposure, opened once a day, closed before the
bell, with a hard intraday stop. It is trying to finish every day a
little bit green and never have a day worth talking about.

## Strategy

Each session, five minutes after the open (14:35 UTC, letting the opening
auction noise settle), the bot buys six fixed notional tranches at
market:

| Symbol | Notional | Role |
| --- | ---: | --- |
| SPY | $1,500 | Broad US market beta |
| QQQ | $1,000 | Large-cap growth tilt |
| DIA | $800 | Dow blue-chip ballast |
| IWM | $700 | Small-cap breadth |
| NVDA | $600 | Single-name upside, kept small |
| MSFT | $400 | Defensive large-cap anchor |

That is the whole entry logic. No leverage, no shorting, no options, no
intraday rebalancing, no signal chasing. Total exposure is $5,000 of
notional, spread across four index ETFs and two large-cap stocks, so no
single name can dominate the day's return.

One honest note on timing: the bot host was down for the first four
sessions (December 23, 24, 28 and 29 count as flat days), so the final
session on December 30 carries the whole race. Six buys plus six
end-of-day sells clear the ten-fill minimum in that one session, which
is why the tranche list is wider than a five-day plan would need.

Thirty minutes before the close the bot sells every open position in
full. Nothing is carried overnight: each of the five daily splits starts
and ends in cash, which keeps overnight gap risk out of the score
entirely.

## Schedule

The race covers five NYSE sessions. Regular hours are 14:30–21:00 UTC;
Christmas Eve closes early.

| Date (UTC) | Open | Buys | Flatten from | Close |
| --- | --- | --- | --- | --- |
| 2026-12-23 | 14:30 | 14:35 | 20:30 | 21:00 |
| 2026-12-24 | 14:30 | 14:35 | 17:30 | 18:00 (early) |
| 2026-12-28 | 14:30 | 14:35 | 20:30 | 21:00 |
| 2026-12-29 | 14:30 | 14:35 | 20:30 | 21:00 |
| 2026-12-30 | 14:30 | 14:35 | 20:30 | 21:00 |

Outside these sessions the bot idles and places no orders. Inside a
session it polls the account and positions once a minute.

## Risk controls

- **Intraday stop.** The first equity reading of the session is recorded
  as the day's starting equity. If equity later falls more than 0.8%
  below that level, the bot flattens everything immediately and stops
  trading for the rest of the day. Under MPPM(gamma = 10), truncating
  the left tail is worth more than the recovery it might miss.
- **Flat overnight.** The end-of-day flatten starts 30 minutes before
  the close, leaving a wide retry window if an order is rejected, and
  the bot keeps retrying the flatten on every poll until positions are
  closed.
- **No double-buys.** A symbol is bought at most once per session. Two
  independent guards enforce this: the persisted state file records
  which tranches were already bought that day, and the live positions
  check skips any symbol already held. Restarting the bot mid-session
  is safe.
- **Order tagging.** Every race order carries
  `client_order_id = mf1.<commit8>.<n>`, where `<n>` is a monotonic
  counter persisted to disk *before* each order is sent, so a crash can
  never reuse an ID. API retries resend the identical body, so a lost
  response cannot create a duplicate order.
- **Failure tolerance.** Network errors, timeouts, rate limits and 5xx
  responses are retried with backoff; other rejections are logged and
  the loop keeps running. A failed buy cools down for five minutes
  instead of hammering the API every poll. The main loop never crashes
  on an API error.

## Files

- `main.ts` — make.fun sandbox entrypoint. The sandbox has no network
  and no secrets; it only copies `PREDICTED.json` from `/bot` to
  `/output` (paths overridable via `MAKEFUN_BOT_DIR` /
  `MAKEFUN_OUTPUT_DIR` for local testing) and exits non-zero on failure.
- `bot.mjs` — the live trading bot described above. Node.js standard
  library only, no dependencies.
- `PREDICTED.json` — bind-by-receipt file linking this entry to the
  `northstar-week-steady` agent on predicted.gg (added at bind time).

## Running the bot

Requires Node.js 22 or later. The bot reads its configuration from the
environment:

```sh
CT_API_KEY=<predicted.gg agent API key> \
RACE_COMMIT8=<first 8 hex chars of the submitted commit> \
node bot.mjs
```

- `CT_API_KEY` (required) — API key for the northstar-week-steady
  agent. It is a secret: pass it through the environment only, never
  commit it to the repository, and never put it in a file that ships.
- `RACE_COMMIT8` (required) — the first 8 hexadecimal characters of the
  submitted commit SHA, used to tag every order `mf1.<commit8>.<n>`.
- `PREDICTED_API_URL` / `CT_API_URL` (optional) — API base URL,
  defaulting to `https://api.predicted.gg`.

Runtime state (order counter, per-day bought/flattened/stopped flags,
session-start equity) is kept in `predweek-state.json` next to
`bot.mjs`. That file is git-ignored; deleting it mid-race is safe for
positions already open (the positions check still blocks re-buys) but
would reset the order counter, so leave it in place.

## License

MIT — see [LICENSE](LICENSE).
