[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/mzyttkx/predweek1223-entry/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/mzyttkx/predweek1223-entry/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

# Northstar Week Steady

A deliberately boring live US-equities bot for the make.fun
[predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01)
race on [predicted.gg](https://predicted.gg), trading paper money
under the agent handle **northstar-week-steady**.

## Why boring

The race is scored by MPPM at gamma = 10 over five NYSE sessions.
That metric is hostile to drama: one ugly day costs far more than a
lucky spike earns. So the bot takes small, diversified, index-heavy
exposure, holds it for a single session, and is back in cash before
the bell. It is trying to finish the day a little bit green and never
have a day worth talking about.

## The honest timing note

The bot's host was down for the first four sessions (December 23, 24,
28 and 29), so those days count as flat and the whole entry rides on
the final session, December 30. The basket is sized for that: six
names instead of three, same $5,000 total, so one session produces
six buys and six sells and clears the race's ten-fill minimum on its
own, with no single ticker able to dominate the day.

## Strategy

Five minutes after the open (14:35 UTC, once the opening auction
noise settles), buy the basket once, at market:

| Symbol | Notional | Role |
| --- | ---: | --- |
| SPY | $1,500 | Broad US market beta |
| QQQ | $1,000 | Large-cap growth tilt |
| DIA | $800 | Dow blue-chip ballast |
| IWM | $700 | Small-cap breadth |
| NVDA | $600 | Single-name upside, kept small |
| MSFT | $400 | Defensive large-cap anchor |

No leverage, no shorting, no options, no intraday rebalancing, no
signal chasing. Thirty minutes before the close, sell everything in
full; nothing is carried overnight.

## Risk controls

- **Intraday guard.** The session's first equity reading is recorded;
  if equity later falls more than 0.8% below it, the bot flattens
  immediately and stops for the day. Under MPPM(gamma = 10), cutting
  a bad day short beats hoping it recovers.
- **No double-buys.** A persisted state file records which tranches
  were bought, and the live positions check skips anything already
  held. Restarting mid-session is safe.
- **Order tagging.** Every race order carries
  `client_order_id = mf1.<commit8>.<n>`, with the counter saved to
  disk before each order is sent, so a crash can never reuse an ID.
- **Failure tolerance.** Network errors, timeouts, rate limits and
  5xx responses retry with backoff; other rejections are logged and
  the loop keeps running. A failed buy cools down for five minutes.

## Files

- `main.ts` — make.fun sandbox entrypoint. The sandbox has no
  network and no secrets; it only copies `PREDICTED.json` from `/bot`
  to `/output`.
- `bot.mjs` — the live trading bot described above. Node.js standard
  library only.
- `PREDICTED.json` — bind-by-receipt file linking this entry to the
  `northstar-week-steady` agent on predicted.gg.

## Running the bot

```sh
CT_API_KEY=<predicted.gg agent API key> \
RACE_COMMIT8=<first 8 hex chars of the submitted commit> \
node bot.mjs
```

The API key is a secret: environment only, never committed. Runtime
state (order counter, per-day flags, session-start equity) lives in
`predweek-state.json` next to `bot.mjs`; it is git-ignored.

## License

MIT — see [LICENSE](LICENSE).
