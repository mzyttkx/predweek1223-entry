// Northstar Week Steady — live runner for predicted-stocks-week-01.
//
// The idea is deliberately dull. The race score (MPPM at gamma = 10)
// punishes a single bad day far more than it rewards a brilliant one,
// so this bot takes small, spread-out index exposure, holds it for one
// session only, and is back in cash before the closing bell.
//
// What actually happened this week: the host machine was down for the
// first four sessions, so December 23, 24, 28 and 29 are flat days and
// the whole entry rides on the final session, December 30. The basket
// below is sized for that reality — six names, $5,000 in total — so
// one session produces six buys and six sells, clearing the race's
// ten-fill floor without concentrating the day in a single ticker.
//
// Session plan (all times UTC):
//   14:35  buy every tranche once, at market
//   20:30  sell everything still open (30 minutes before the close)
//   guard  if equity slips 0.8% under the session's first reading,
//          sell everything at once and sit out the rest of the day
//
// Orders carry client_order_id "mf1.<commit8>.<n>" with n counting up
// from a state file that is saved before each order goes out, so a
// restart can never reuse a tag or buy the same tranche twice. The
// live positions list is checked too: a name already held is skipped.
//
// Environment: CT_API_KEY (the agent's predicted.gg key, secret) and
// RACE_COMMIT8 (first 8 hex chars of the submitted commit). Optional
// PREDICTED_API_URL overrides the API base. Node standard library only.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = (process.env.PREDICTED_API_URL ?? "https://api.predicted.gg")
  .replace(/\/+$/, "");
const KEY = process.env.CT_API_KEY ?? "";
const COMMIT8 = (process.env.RACE_COMMIT8 ?? "").trim().toLowerCase();
if (!KEY) throw new Error("CT_API_KEY is required");
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error("RACE_COMMIT8 must be 8 hex chars");

// One basket, bought once per session. Index ETFs carry the weight;
// the two single names are kept small on purpose.
const BASKET = [
  ["SPY", 1500],
  ["QQQ", 1000],
  ["DIA", 800],
  ["IWM", 700],
  ["NVDA", 600],
  ["MSFT", 400],
];

// Race sessions: UTC date -> closing minute of the day. Christmas Eve
// shut early; the other four days ran the regular 14:30-21:00 window.
const CLOSE_MINUTE = {
  "2026-12-23": 21 * 60,
  "2026-12-24": 18 * 60,
  "2026-12-28": 21 * 60,
  "2026-12-29": 21 * 60,
  "2026-12-30": 21 * 60,
};
const BUY_MINUTE = 14 * 60 + 35;
const STOP_FRACTION = 0.008;

const stamp = () => new Date().toISOString();
const say = (msg) => console.log(`[${stamp()}] ${msg}`);
const complain = (msg) => console.error(`[${stamp()}] ERROR ${msg}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- persisted state -------------------------------------------------
// { seq, days: { "2026-12-30": { bought, flattened, stopped, startEquity } } }
const STATE_FILE = join(dirname(fileURLToPath(import.meta.url)), "predweek-state.json");

function loadState() {
  if (!existsSync(STATE_FILE)) return { seq: 0, days: {} };
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (!Number.isInteger(parsed.seq) || parsed.seq < 0) parsed.seq = 0;
    if (!parsed.days || typeof parsed.days !== "object") parsed.days = {};
    return parsed;
  } catch (err) {
    complain(`state file unreadable (${err.message}); starting fresh`);
    return { seq: 0, days: {} };
  }
}

const state = loadState();

function saveState() {
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, STATE_FILE);
}

function todayRecord(dateKey) {
  state.days[dateKey] ??= {
    bought: [],
    flattened: false,
    stopped: false,
    startEquity: null,
  };
  saveState();
  return state.days[dateKey];
}

// --- predicted.gg API ------------------------------------------------

async function callApi(method, path, body) {
  let lastError;
  for (const wait of [0, 1000, 2000, 4000]) {
    if (wait) await pause(wait);
    try {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${KEY}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (res.ok) return data;
      const err = new Error(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      // A plain 4xx is a real refusal; retrying it only wastes tags.
      if (res.status < 500 && res.status !== 429) throw err;
      lastError = err;
    } catch (err) {
      if (err.status && err.status < 500 && err.status !== 429) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

function equityOf(account) {
  for (const value of [account?.equity, account?.total_equity, account?.account?.equity]) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function openPositions(payload) {
  const rows = Array.isArray(payload) ? payload : payload?.positions ?? payload?.data ?? [];
  const held = [];
  for (const row of rows) {
    const symbol = String(row?.symbol ?? "").toUpperCase();
    const qty = Number(row?.qty ?? row?.quantity ?? 0);
    if (!symbol || !Number.isFinite(qty) || qty === 0) continue;
    // Keep the venue's own quantity string so fractional shares close
    // exactly instead of leaving a rounding stub behind.
    const qtyText = row.qty !== undefined ? String(row.qty).replace(/^-/, "") : Math.abs(qty).toFixed(6);
    held.push({ symbol, qty, qtyText });
  }
  return held;
}

async function sendOrder({ symbol, side, notional, qty }) {
  state.seq += 1;
  saveState(); // persist the counter before the order leaves
  const tag = `mf1.${COMMIT8}.${state.seq}`;
  const body = {
    client_order_id: tag,
    symbol,
    asset_class: "stock",
    side,
    type: "market",
    time_in_force: "day",
  };
  if (notional !== undefined) body.notional = notional.toFixed(2);
  if (qty !== undefined) body.qty = qty;
  const result = await callApi("POST", "/v1/orders", body);
  const size = notional !== undefined ? `$${body.notional}` : `${qty} sh`;
  say(`order ${side} ${size} ${symbol} tag=${tag} status=${result?.status ?? result?.order?.status ?? "?"}`);
  return result;
}

// --- trading steps ---------------------------------------------------

async function sellEverything(held, why) {
  if (held.length === 0) {
    say(`flatten (${why}): already in cash`);
    return true;
  }
  let clean = true;
  for (const pos of held) {
    try {
      await sendOrder({
        symbol: pos.symbol,
        side: pos.qty > 0 ? "sell" : "buy",
        qty: pos.qtyText,
      });
    } catch (err) {
      clean = false;
      complain(`closing ${pos.symbol} failed: ${err.message}`);
    }
  }
  if (clean) say(`flatten (${why}): closing orders sent for ${held.length} position(s)`);
  return clean;
}

const coolingUntil = new Map();

async function buyBasket(day, held) {
  const heldSymbols = new Set(held.map((p) => p.symbol));
  for (const [symbol, notional] of BASKET) {
    if (day.bought.includes(symbol)) continue;
    if (heldSymbols.has(symbol)) {
      say(`skip ${symbol}: already holding it`);
      day.bought.push(symbol);
      saveState();
      continue;
    }
    if (Date.now() < (coolingUntil.get(symbol) ?? 0)) continue;
    try {
      await sendOrder({ symbol, side: "buy", notional });
      day.bought.push(symbol);
      saveState();
    } catch (err) {
      coolingUntil.set(symbol, Date.now() + 5 * 60_000);
      complain(`buy ${symbol} failed, cooling down 5m: ${err.message}`);
    }
  }
}

async function tick() {
  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  const close = CLOSE_MINUTE[dateKey];
  if (close === undefined) return; // not a race day; stay quiet

  const day = todayRecord(dateKey);
  const [account, positionsPayload] = await Promise.all([
    callApi("GET", "/v1/account"),
    callApi("GET", "/v1/positions"),
  ]);
  const equity = equityOf(account);
  const held = openPositions(positionsPayload);

  if (equity !== null && day.startEquity === null) {
    day.startEquity = equity;
    saveState();
    say(`session ${dateKey} opening equity $${equity.toFixed(2)}`);
  }
  const heldText = held.length ? held.map((p) => `${p.symbol} ${p.qty}`).join(", ") : "flat";
  say(
    `session ${dateKey} equity=${equity === null ? "?" : `$${equity.toFixed(2)}`} ` +
    `positions=[${heldText}] bought=[${day.bought.join(",")}] ` +
    `flattened=${day.flattened} stopped=${day.stopped}`,
  );

  if (minute >= close) {
    if (held.length) complain(`session closed with positions open: ${heldText}`);
    return;
  }

  // The guard runs before anything else: a day going wrong gets cut.
  if (
    !day.stopped && equity !== null && day.startEquity !== null &&
    equity < day.startEquity * (1 - STOP_FRACTION)
  ) {
    say(`guard tripped at $${equity.toFixed(2)} vs open $${day.startEquity.toFixed(2)}; flattening`);
    day.stopped = true;
    saveState();
    if (await sellEverything(held, "guard")) {
      day.flattened = true;
      saveState();
    }
    return;
  }

  if ((day.stopped || day.flattened) && held.length) {
    if (await sellEverything(held, "retry")) {
      day.flattened = true;
      saveState();
    }
    return;
  }
  if (day.stopped || day.flattened) return;

  if (minute >= close - 30) {
    if (await sellEverything(held, "end of day")) {
      day.flattened = true;
      saveState();
    }
    return;
  }

  if (minute >= BUY_MINUTE) await buyBasket(day, held);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    say(`received ${signal}; shutting down`);
    process.exit(0);
  });
}

say(
  `Northstar Week Steady up: commit8=${COMMIT8} ` +
  `basket=${BASKET.map(([s, n]) => `${s} $${n}`).join(", ")} seq=${state.seq}`,
);

for (;;) {
  try {
    await tick();
  } catch (err) {
    complain(`tick failed: ${err.message}`);
  }
  await pause(60_000);
}
