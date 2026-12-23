/* Wiring: the machine viewer and the race. */

import { compile } from "./compile.js";
import { trace, exec } from "./simulate.js";
import { render } from "./graph.js";

const $ = (id) => document.getElementById(id);

/* ── the machine ─────────────────────────────────────────────────────── */

let nfa = null;
let steps = [];
let found = false;
let at = 0;
let playing = null;

function rebuild() {
  const pattern = $("pattern").value;
  const input = $("input").value;

  try {
    nfa = compile(pattern);
    $("error").hidden = true;
  } catch (error) {
    nfa = null;
    $("error").hidden = false;
    $("error").textContent = error.message;
    $("graph").innerHTML = "";
    $("facts").innerHTML = "";
    $("verdict").textContent = "—";
    $("verdict").className = "verdict";
    $("tape").innerHTML = "";
    return;
  }

  const result = trace(nfa, input);
  steps = result.steps;
  found = result.found;

  $("step").max = String(Math.max(0, steps.length - 1));
  at = Math.min(at, steps.length - 1);
  $("step").value = String(at);

  const match = exec(nfa, input);
  $("verdict").textContent = found ? `match: ${JSON.stringify(match.text)}` : "no match";
  $("verdict").className = `verdict ${found ? "yes" : "no"}`;

  const kinds = nfa.states.reduce((acc, s) => ({ ...acc, [s.type]: (acc[s.type] ?? 0) + 1 }), {});
  $("facts").innerHTML =
    `<span><b>${nfa.states.length}</b> states</span>` +
    `<span><b>${kinds.char ?? 0}</b> consume a character</span>` +
    `<span><b>${kinds.split ?? 0}</b> split</span>` +
    `<span>worst case <b>${input.length} × ${nfa.states.length} = ${(input.length * nfa.states.length).toLocaleString()}</b> steps</span>`;

  draw();
}

function draw() {
  if (!nfa || steps.length === 0) return;
  const step = steps[at];

  $("graph").innerHTML = render(nfa, step.active);
  $("step").value = String(at);

  // The input tape, with the read head where the machine is.
  const input = $("input").value;
  const cells = [];
  for (let i = 0; i < input.length; i++) {
    const className = i < step.position ? "cell done" : i === step.position ? "cell here" : "cell";
    const ch = input[i] === " " ? "␣" : input[i];
    cells.push(`<span class="${className}">${ch.replace(/</g, "&lt;")}</span>`);
  }
  cells.push(`<span class="cell end ${step.position >= input.length ? "here" : ""}">⊣</span>`);
  $("tape").innerHTML = cells.join("");
}

function go(delta) {
  stop();
  at = Math.max(0, Math.min(steps.length - 1, at + delta));
  draw();
}

function stop() {
  clearInterval(playing);
  playing = null;
  $("play").textContent = "Run";
}

function play() {
  if (playing) { stop(); return; }
  if (at >= steps.length - 1) at = 0;
  $("play").textContent = "Pause";
  playing = setInterval(() => {
    if (at >= steps.length - 1) { stop(); return; }
    at++;
    draw();
  }, 480);
}

$("pattern").addEventListener("input", () => { stop(); at = 0; rebuild(); });
$("input").addEventListener("input", () => { stop(); at = 0; rebuild(); });
$("step").addEventListener("input", (e) => { stop(); at = Number(e.target.value); draw(); });
$("play").addEventListener("click", play);
$("next").addEventListener("click", () => go(1));
$("back").addEventListener("click", () => go(-1));

/* ── the race ────────────────────────────────────────────────────────── */

const PATTERN = "(a+)+$";
const NATIVE = /(a+)+$/;
const BUDGET_MS = 250;          // stop the native engine before it freezes the tab
const results = [];

/**
 * Time one call.
 *
 * Both engines get a warm-up first. Without it the first measurement of the
 * run is JIT noise, and since this engine is the one being argued for, an
 * unfair warm-up would be flattering it — the opposite of the point.
 */
function timeOnce(run) {
  run();                                   // warm up, discard
  const started = performance.now();
  run();
  const elapsed = performance.now() - started;
  if (elapsed > 1) return elapsed;
  // Too fast to measure once; repeat and divide.
  const repeats = 200;
  const t0 = performance.now();
  for (let i = 0; i < repeats; i++) run();
  return (performance.now() - t0) / repeats;
}

/** Ratios below 1 mean the native engine won, which happens and is worth showing. */
function ratioLabel(nativeMs, mineMs) {
  if (nativeMs === null) return "—";
  const r = nativeMs / mineMs;
  if (r < 1) return `${r.toFixed(2)}× (native wins)`;
  if (r < 10) return `${r.toFixed(1)}×`;
  return `${Math.round(r).toLocaleString()}×`;
}

async function race() {
  $("race").disabled = true;
  $("race").textContent = "Racing…";
  results.length = 0;
  $("results").querySelector("tbody").innerHTML = "";

  const compiled = compile(PATTERN);
  let nativeStopped = false;

  for (let n = 10; n <= 44; n += 2) {
    const input = "a".repeat(n) + "!";

    let nativeMs = null;
    if (!nativeStopped) {
      nativeMs = timeOnce(() => NATIVE.test(input));
      if (nativeMs > BUDGET_MS) nativeStopped = true;
    }

    const mineMs = timeOnce(() => {
      // Re-import-free: the compiled machine is reused, as a real caller would.
      return traceless(compiled, input);
    });

    results.push({ n, nativeMs, mineMs });
    addRow(results[results.length - 1]);
    drawChart();

    // Yield so the page stays responsive and the table fills in visibly.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  $("race").disabled = false;
  $("race").textContent = "Run it again";

  const last = results.filter((r) => r.nativeMs !== null).pop();
  if (last) {
    $("race-note").innerHTML =
      `At <b>${last.n}</b> characters the native engine took <b>${last.nativeMs.toFixed(0)} ms</b> ` +
      `and this one took <b>${last.mineMs.toFixed(3)} ms</b> — about ` +
      `<b>${Math.round(last.nativeMs / last.mineMs).toLocaleString()}×</b>. ` +
      `Every further character doubles the gap.`;
  }
}

// Imported lazily to keep the hot loop free of property lookups.
import { test as runEngine } from "./simulate.js";
const traceless = (compiled, input) => runEngine(compiled, input);

function addRow({ n, nativeMs, mineMs }) {
  const body = $("results").querySelector("tbody");
  const row = document.createElement("tr");
  const ratio = ratioLabel(nativeMs, mineMs);
  row.innerHTML =
    `<td>${n}</td>` +
    `<td class="slow">${nativeMs === null ? "stopped" : nativeMs.toFixed(nativeMs > 10 ? 0 : 3) + " ms"}</td>` +
    `<td class="fast">${mineMs.toFixed(3)} ms</td>` +
    `<td class="gap${nativeMs !== null && nativeMs < mineMs ? " lose" : ""}">${ratio}</td>`;
  body.appendChild(row);
}

function drawChart() {
  const canvas = $("chart");
  const ratio = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const style = getComputedStyle(document.documentElement);
  const pink = style.getPropertyValue("--pink").trim();
  const green = style.getPropertyValue("--green").trim();
  const faint = style.getPropertyValue("--faint").trim();
  const muted = style.getPropertyValue("--muted").trim();

  const padLeft = 54, padBottom = 28, padTop = 14, padRight = 12;
  const w = rect.width - padLeft - padRight;
  const h = rect.height - padTop - padBottom;
  if (results.length === 0 || w <= 0) return;

  // Log scale on time: the whole point is that one curve is straight on it.
  const lo = -4, hi = 4;                      // 10^-4 ms … 10^4 ms
  const xs = results.map((r) => r.n);
  const minN = Math.min(...xs), maxN = Math.max(...xs, minN + 1);
  const X = (n) => padLeft + ((n - minN) / (maxN - minN)) * w;
  const Y = (ms) => {
    const v = Math.max(1e-4, ms);
    return padTop + h - ((Math.log10(v) - lo) / (hi - lo)) * h;
  };

  ctx.strokeStyle = faint; ctx.globalAlpha = 0.25; ctx.lineWidth = 1;
  ctx.font = "10px ui-monospace, Menlo, monospace";
  for (let p = lo; p <= hi; p++) {
    const y = Y(10 ** p);
    ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(padLeft + w, y); ctx.stroke();
    ctx.globalAlpha = 1; ctx.fillStyle = muted;
    const text = p < 0 ? `0.${"0".repeat(-p - 1)}1` : String(10 ** p);
    ctx.fillText(`${text} ms`, 4, y + 3);
    ctx.globalAlpha = 0.25;
  }
  ctx.globalAlpha = 1;

  const line = (key, colour) => {
    const points = results.filter((r) => r[key] !== null);
    if (points.length === 0) return;
    ctx.strokeStyle = colour; ctx.lineWidth = 2.2; ctx.beginPath();
    points.forEach((r, i) => {
      const x = X(r.n), y = Y(r[key]);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.fillStyle = colour;
    for (const r of points) { ctx.beginPath(); ctx.arc(X(r.n), Y(r[key]), 2.6, 0, Math.PI * 2); ctx.fill(); }
  };

  line("nativeMs", pink);
  line("mineMs", green);

  ctx.fillStyle = muted;
  ctx.fillText(`input length ${minN}–${maxN}`, padLeft, rect.height - 8);
  ctx.fillStyle = pink; ctx.fillText("native RegExp", padLeft + w - 150, padTop + 12);
  ctx.fillStyle = green; ctx.fillText("thompson", padLeft + w - 150, padTop + 26);
}

$("race").addEventListener("click", race);
window.addEventListener("resize", () => { drawChart(); });

rebuild();
