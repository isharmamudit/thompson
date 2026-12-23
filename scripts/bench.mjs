#!/usr/bin/env node
/**
 * The measurement behind the README's central claim.
 *
 * With --ci this becomes a guard: the catastrophic pattern must stay under a
 * fixed time budget at an input length where a backtracking engine would
 * need longer than the age of the universe. If an optimisation ever
 * reintroduces backtracking, this fails.
 */

import { compile } from "../src/compile.js";
import { test as run, countWork } from "../src/simulate.js";

const ci = process.argv.includes("--ci");
const PATTERN = "(a+)+$";
const native = /(a+)+$/;
const nfa = compile(PATTERN);

const time = (fn) => {
  fn();
  const started = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - started) / 1e6;
};

if (ci) {
  const BUDGET_MS = 250;
  let worst = 0;
  for (const n of [1000, 10000, 100000]) {
    const input = "a".repeat(n) + "!";
    const ms = time(() => run(nfa, input));
    worst = Math.max(worst, ms);
    process.stdout.write(`  ${String(n).padStart(7)} chars  ${ms.toFixed(1).padStart(8)} ms\n`);
  }
  if (worst > BUDGET_MS) {
    process.stderr.write(`\nthe worst case took ${worst.toFixed(1)} ms, over the ${BUDGET_MS} ms budget\n`);
    process.exit(1);
  }

  // Linear, not merely "fast": ten times the input, about ten times the work.
  const growth = countWork(nfa, "a".repeat(20000) + "!") / countWork(nfa, "a".repeat(2000) + "!");
  process.stdout.write(`\n  10x the input costs ${growth.toFixed(1)}x the work\n`);
  if (growth > 20) {
    process.stderr.write(`growth of ${growth.toFixed(1)}x is not linear\n`);
    process.exit(1);
  }
  process.stdout.write("\nlinear time holds\n");
} else {
  process.stdout.write(`pattern /${PATTERN}/   input "a".repeat(n) + "!"\n\n`);
  process.stdout.write("   n |       native |     thompson |   ratio\n");
  process.stdout.write("-----+--------------+--------------+--------\n");

  let stopped = false;
  for (let n = 14; n <= 34; n += 2) {
    const input = "a".repeat(n) + "!";
    let nativeMs = null;
    if (!stopped) {
      nativeMs = time(() => native.test(input));
      if (nativeMs > 3000) stopped = true;
    }
    const mineMs = time(() => run(nfa, input));
    const left = nativeMs === null ? "     stopped" : `${nativeMs.toFixed(1).padStart(9)} ms`;
    const ratio = nativeMs === null ? "      —" : `${Math.round(nativeMs / mineMs).toLocaleString().padStart(7)}`;
    process.stdout.write(`${String(n).padStart(4)} | ${left} | ${mineMs.toFixed(3).padStart(9)} ms | ${ratio}\n`);
  }
  process.stdout.write("\n");
}
