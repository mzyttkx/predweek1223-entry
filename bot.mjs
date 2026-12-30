// Northstar Week Steady — live bot for predicted-stocks-week-01.
//
// A deliberately plain, conservative US-equities strategy built for the
// MPPM(gamma = 10) score, which punishes daily volatility and left-tail
// drawdowns far more than it rewards raw return:
//
//   * Once per NYSE session, five minutes after the open, buy fixed
//     notional tranches across four index ETFs and two large-cap names:
//     SPY $1,500, QQQ $1,000, DIA $800, IWM $700, NVDA $600, MSFT $400.
//     No leverage, no shorts, no intraday rebalancing, no chasing.
//   * Flatten everything 30 minutes before the close, so no position is
//     ever carried overnight and each trading day stands on its own.
//   * Intraday guard: if equity falls more than 0.8% below the equity
//     recorded at the start of the session, flatten immediately and sit
//     out the rest of the day. With gamma = 10, cutting a bad day short
//     is worth more than hoping it recovers.
//
// Sessions (UTC): 2026-12-23, 24, 28, 29, 30. Regular hours are
// 14:30-21:00 UTC; Christmas Eve (the 24th) closes early at 18:00 UTC,
// so that day's flatten starts at 17:30 UTC instead of 20:30 UTC.
//
// Restart safety: a small JSON state file (predweek-state.json, next to
// this script) records the monotonic order counter and, per session date,
// which symbols were already bought, whether the day was flattened or
// stopped by the guard, and the session-start equity. A restart therefore
// never re-buys a tranche, and the live positions check is a second guard
// (a symbol already held is never bought again that day).
//
// Environment:
//   CT_API_KEY     predicted.gg API key for the agent (required, secret)
//   RACE_COMMIT8   first 8 hex chars of the submitted commit (required);
//                  every order is tagged mf1.<commit8>.<n>
//   PREDICTED_API_URL / CT_API_URL   API base override
//                  (default https://api.predicted.gg)
//
// Node.js standard library only. Run: node bot.mjs

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------- config

const API_BASE = (
  process.env.PREDICTED_API_URL ??
  process.env.CT_API_URL ??
  "https://api.predicted.gg"
).replace(/\/+$/, "");
const API_KEY = process.env.CT_API_KEY ?? "";
const COMMIT8 = (process.env.RACE_COMMIT8 ?? "").trim().toLowerCase();

if (!API_KEY) {
  console.error("CT_API_KEY is required (predicted.gg agent API key)");
  process.exit(1);
}
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) {
  console.error("RACE_COMMIT8 must be exactly 8 hex characters");
  process.exit(1);
}

const OPEN_MIN = 14 * 60 + 30; // 14:30 UTC
const BUY_MIN = OPEN_MIN + 5; // first buys at 14:35 UTC
const FLATTEN_BEFORE_CLOSE_MIN = 30;
const STOP_DROP_FRAC = 0.008; // flatten + stop for the day past -0.8%
const POLL_MS = 60_000;
const BUY_RETRY_COOLDOWN_MS = 5 * 60_000;

// Session date (UTC) -> close time in minutes after 00:00 UTC.
const SESSIONS = new Map([
  ["2026-12-23", 21 * 60],
  ["2026-12-24", 18 * 60], // early close, Christmas Eve
  ["2026-12-28", 21 * 60],
  ["2026-12-29", 21 * 60],
  ["2026-12-30", 21 * 60],
]);

// Fixed notional tranches, bought once per session in this order.
// Six names instead of three, same $5,000 total exposure: the first
// four sessions were missed while the bot host was down, so the final
// session (2026-12-30) carries the whole race. Six buys plus six
// end-of-day sells clear the ten-fill minimum on their own, and the
// wider spread keeps any single name from dominating the day.
const TRANCHES = [
  { symbol: "SPY", notional: 1500 },
  { symbol: "QQQ", notional: 1000 },
  { symbol: "DIA", notional: 800 },
  { symbol: "IWM", notional: 700 },
  { symbol: "NVDA", notional: 600 },
  { symbol: "MSFT", notional: 400 },
];

// ---------------------------------------------------------------- logging

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function logError(message) {
  console.error(`[${new Date().toISOString()}] ERROR ${message}`);
}

// ------------------------------------------------------------------ state

const STATE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "predweek-state.json",
);

function freshState() {
  return { seq: 0, days: {} };
}

function loadState() {
  if (!existsSync(STATE_PATH)) return freshState();
  try {
    const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8"));
    if (!Number.isInteger(parsed.seq) || parsed.seq < 0) parsed.seq = 0;
    if (typeof parsed.days !== "object" || parsed.days === null) {
      parsed.days = {};
    }
    return parsed;
  } catch (err) {
    // A corrupt state file must not kill the bot. Starting fresh is safe
    // enough: the positions check still blocks double-buys of anything
    // already held.
    logError(
      `could not read ${STATE_PATH} (${err.message}); starting with fresh state`,
    );
    return freshState();
  }
}

const state = loadState();

function saveState() {
  const tmp = `${STATE_PATH}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, STATE_PATH);
}

function dayRecord(dateKey) {
  if (!state.days[dateKey]) {
    state.days[dateKey] = {
      bought: [],
      flattened: false,
      stopped: false,
      startEquity: null,
    };
    saveState();
  }
  return state.days[dateKey];
}

// The counter is persisted *before* the order is sent, so a crash can
// never reuse a client_order_id. Gaps after a rejected order are fine;
// the tag only has to increase monotonically.
function nextSeq() {
  state.seq += 1;
  saveState();
  return state.seq;
}

// --------------------------------------------------------------- API client

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function apiOnce(method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const detail =
        data && typeof data === "object"
          ? (data.error ?? data.message ?? JSON.stringify(data))
          : text;
      const err = new Error(`${method} ${path} -> HTTP ${res.status}: ${detail}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Retry transient failures (network, timeout, 429, 5xx) with backoff.
// Other 4xx responses are real rejections and are raised at once. For
// orders the same body — including the same client_order_id — is resent,
// so a retry after a lost response cannot create a second order.
async function api(method, path, body) {
  const delays = [1_000, 2_000, 4_000];
  let lastErr;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await apiOnce(method, path, body);
    } catch (err) {
      lastErr = err;
      const retryable =
        err.status === undefined || err.status === 429 || err.status >= 500;
      if (!retryable || attempt === delays.length) throw err;
      logError(`${err.message} (retry ${attempt + 1} in ${delays[attempt]}ms)`);
      await sleep(delays[attempt]);
    }
  }
  throw lastErr;
}

function parseEquity(account) {
  const candidates = [
    account?.equity,
    account?.total_equity,
    account?.account_value,
    account?.net_liquidation,
    account?.account?.equity,
  ];
  for (const value of candidates) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function parsePositions(payload) {
  const rows = Array.isArray(payload)
    ? payload
    : (payload?.positions ?? payload?.data ?? []);
  const positions = [];
  for (const row of rows) {
    const symbol = String(row?.symbol ?? "").toUpperCase();
    const qty = Number(row?.qty ?? row?.quantity ?? 0);
    if (!symbol || !Number.isFinite(qty) || qty === 0) continue;
    // Keep the raw quantity string for the closing order so fractional
    // shares are sold exactly, without float rounding leaving a stub.
    const qtyRaw =
      row.qty !== undefined && Number.isFinite(Number(row.qty))
        ? String(row.qty).replace(/^-/, "")
        : Math.abs(qty).toFixed(6);
    positions.push({ symbol, qty, qtyRaw });
  }
  return positions;
}

async function placeOrder({ symbol, side, notional, qty }) {
  const clientOrderId = `mf1.${COMMIT8}.${nextSeq()}`;
  const body = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: "stock",
    side,
    type: "market",
    time_in_force: "day",
  };
  if (notional !== undefined) body.notional = notional.toFixed(2);
  if (qty !== undefined) body.qty = qty;
  const result = await api("POST", "/v1/orders", body);
  const orderId = result?.id ?? result?.order?.id ?? "?";
  const status = result?.status ?? result?.order?.status ?? "?";
  const size = notional !== undefined ? `$${body.notional}` : `${qty} sh`;
  log(`order ${side} ${size} ${symbol} id=${clientOrderId} order=${orderId} status=${status}`);
  return result;
}

// ---------------------------------------------------------------- trading

// Sell (or buy back, if somehow short) every open position in full.
// Returns true only when nothing is left open or every closing order was
// accepted; false means "retry on the next poll".
async function flattenAll(positions, reason) {
  if (positions.length === 0) {
    log(`flatten (${reason}): already flat`);
    return true;
  }
  let allOk = true;
  for (const pos of positions) {
    try {
      await placeOrder({
        symbol: pos.symbol,
        side: pos.qty > 0 ? "sell" : "buy",
        qty: pos.qtyRaw,
      });
    } catch (err) {
      allOk = false;
      logError(`flatten ${pos.symbol} failed: ${err.message}`);
    }
  }
  if (allOk) log(`flatten (${reason}): closing orders sent for ${positions.length} position(s)`);
  return allOk;
}

// In-memory cooldown so a persistently rejected buy is not retried (and
// does not burn order tags) every single minute.
const buyCooldownUntil = new Map();

async function maybeBuyTranches(day, positions, nowMs) {
  const held = new Set(positions.map((p) => p.symbol));
  for (const { symbol, notional } of TRANCHES) {
    if (day.bought.includes(symbol)) continue;
    if (held.has(symbol)) {
      // Already holding it (restart, or a leftover from a prior day):
      // never add to it. Marking it bought keeps the rest of the day
      // simple; the end-of-day flatten will close it.
      log(`skip buy ${symbol}: position already open`);
      day.bought.push(symbol);
      saveState();
      continue;
    }
    if (nowMs < (buyCooldownUntil.get(symbol) ?? 0)) continue;
    try {
      await placeOrder({ symbol, side: "buy", notional });
      day.bought.push(symbol);
      saveState();
    } catch (err) {
      buyCooldownUntil.set(symbol, nowMs + BUY_RETRY_COOLDOWN_MS);
      logError(`buy ${symbol} failed, cooling down 5m: ${err.message}`);
    }
  }
}

// ------------------------------------------------------------------- loop

let lastIdleLogKey = "";

async function tick() {
  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const closeMin = SESSIONS.get(dateKey);

  if (closeMin === undefined) {
    const key = `${dateKey} ${now.getUTCHours()}`;
    if (key !== lastIdleLogKey) {
      lastIdleLogKey = key;
      log(`${dateKey} is not a race session; idle`);
    }
    return;
  }

  const day = dayRecord(dateKey);
  const flattenMin = closeMin - FLATTEN_BEFORE_CLOSE_MIN;

  const [account, positionsPayload] = await Promise.all([
    api("GET", "/v1/account"),
    api("GET", "/v1/positions"),
  ]);
  const equity = parseEquity(account);
  const positions = parsePositions(positionsPayload);

  if (equity !== null && day.startEquity === null) {
    day.startEquity = equity;
    saveState();
    log(`session ${dateKey} start equity recorded: $${equity.toFixed(2)}`);
  }

  const heldDesc =
    positions.length === 0
      ? "flat"
      : positions.map((p) => `${p.symbol} ${p.qty}`).join(", ");
  log(
    `session ${dateKey} equity=${equity === null ? "?" : `$${equity.toFixed(2)}`} ` +
      `positions=[${heldDesc}] bought=[${day.bought.join(",")}] ` +
      `flattened=${day.flattened} stopped=${day.stopped}`,
  );

  if (minutes >= closeMin) {
    if (positions.length > 0) {
      logError(
        `session ${dateKey} closed with positions still open: ${heldDesc}; ` +
          "they will be flattened next session",
      );
    }
    return;
  }

  // Intraday guard first: a bad day gets cut, whatever else was planned.
  if (
    !day.stopped &&
    equity !== null &&
    day.startEquity !== null &&
    equity < day.startEquity * (1 - STOP_DROP_FRAC)
  ) {
    const dropPct = ((1 - equity / day.startEquity) * 100).toFixed(2);
    log(
      `guard tripped: equity $${equity.toFixed(2)} is ${dropPct}% below ` +
        `session start $${day.startEquity.toFixed(2)}; flattening and stopping for the day`,
    );
    day.stopped = true;
    saveState();
    if (await flattenAll(positions, "intraday guard")) {
      day.flattened = true;
      saveState();
    }
    return;
  }

  // A stopped or flattening day with positions still open (e.g. a closing
  // order failed, or the bot restarted) keeps retrying the flatten.
  if ((day.stopped || day.flattened) && positions.length > 0) {
    if (await flattenAll(positions, day.stopped ? "guard retry" : "flatten retry")) {
      day.flattened = true;
      saveState();
    }
    return;
  }
  if (day.stopped || day.flattened) return;

  if (minutes >= flattenMin) {
    if (await flattenAll(positions, "end of day")) {
      day.flattened = true;
      saveState();
    }
    return;
  }

  if (minutes >= BUY_MIN) {
    await maybeBuyTranches(day, positions, now.getTime());
  }
}

let running = true;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    log(`received ${signal}; shutting down`);
    running = false;
    process.exit(0);
  });
}

log(
  `Northstar Week Steady starting: api=${API_BASE} commit8=${COMMIT8} ` +
    `tranches=${TRANCHES.map((t) => `${t.symbol} $${t.notional}`).join(", ")} ` +
    `seq=${state.seq}`,
);

while (running) {
  try {
    await tick();
  } catch (err) {
    // The loop must survive anything the API or network does.
    logError(`tick failed: ${err.message}`);
  }
  await sleep(POLL_MS);
}
