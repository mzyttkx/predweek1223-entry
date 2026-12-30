// Northstar Week Steady — make.fun sandbox entrypoint.
//
// The grading sandbox has no network and no secrets. Its only job here is
// to hand the bind-by-receipt file to the scorer: copy PREDICTED.json from
// the repository mount (/bot) into the output mount (/output), byte for
// byte. The live trading bot (bot.mjs) runs outside the sandbox, on our
// own machine, against the predicted.gg API.
//
// MAKEFUN_BOT_DIR / MAKEFUN_OUTPUT_DIR override the mount points so the
// copy can be exercised locally without the sandbox layout.
//
// Final-session note (2026-12-30): the live bot missed the first four
// sessions while its host was down, so tonight's session is the whole
// race. Nothing here changes for that — the bind receipt this file
// copies is the same one placed on December 23.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const botDir: string = process.env.MAKEFUN_BOT_DIR ?? "/bot";
const outputDir: string = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

const source: string = join(botDir, "PREDICTED.json");
const destination: string = join(outputDir, "PREDICTED.json");

try {
  if (!existsSync(source)) {
    console.error(`PREDICTED.json not found at ${source}`);
    process.exit(1);
  }
  mkdirSync(outputDir, { recursive: true });
  copyFileSync(source, destination);
  console.log(`copied ${source} -> ${destination}`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`failed to copy PREDICTED.json: ${message}`);
  process.exit(1);
}
