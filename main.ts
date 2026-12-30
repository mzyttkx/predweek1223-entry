// Northstar Week Steady — sandbox entrypoint.
//
// The grading sandbox is offline and holds no secrets, so this file
// has exactly one job: hand the bind-by-receipt file to the scorer by
// copying PREDICTED.json from the repository mount (/bot) to the
// output mount (/output), byte for byte. The live bot (bot.mjs) runs
// outside the sandbox, on our own machine, against predicted.gg.
//
// MAKEFUN_BOT_DIR / MAKEFUN_OUTPUT_DIR override the mount points so
// the copy can be exercised locally without the sandbox layout.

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
