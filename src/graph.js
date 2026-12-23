/**
 * Drawing the automaton.
 *
 * Laying out a graph well in general is hard; laying out *this* graph is not,
 * because Thompson's construction follows the pattern left to right. Breadth
 * first from the start state gives each state a column, and the result reads
 * in roughly the order the regex is written.
 */

const COLUMN = 86;
const ROW = 62;
const PAD = 34;

const RADIUS = { char: 17, split: 8, eps: 7, assert: 13, match: 17 };
const COLOUR = { char: "--blue", split: "--purple", eps: "--faint", assert: "--orange", match: "--green" };

function outgoing(state) {
  switch (state.type) {
    case "split": return [state.out, state.out1];
    case "match": return [];
    default: return [state.out];
  }
}

/** Column per state, by breadth-first distance from the start. */
export function layout(nfa) {
  const n = nfa.states.length;
  const column = new Array(n).fill(-1);
  column[nfa.start] = 0;

  const queue = [nfa.start];
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head];
    for (const target of outgoing(nfa.states[index])) {
      if (target >= 0 && column[target] === -1) {
        column[target] = column[index] + 1;
        queue.push(target);
      }
    }
  }
  // Anything unreachable (shouldn't happen, but never crash over it).
  for (let i = 0; i < n; i++) if (column[i] === -1) column[i] = 0;

  // The accepting state always belongs at the far right.
  column[nfa.match] = Math.max(...column) + (column[nfa.match] === Math.max(...column) ? 0 : 0);
  const deepest = Math.max(...column);
  column[nfa.match] = deepest;

  const byColumn = new Map();
  for (let i = 0; i < n; i++) {
    if (!byColumn.has(column[i])) byColumn.set(column[i], []);
    byColumn.get(column[i]).push(i);
  }

  const positions = new Array(n);
  for (const [col, members] of byColumn) {
    members.forEach((index, row) => {
      positions[index] = {
        x: PAD + col * COLUMN,
        y: (row - (members.length - 1) / 2) * ROW       // centred on y = 0
      };
    });
  }

  return { positions, width: PAD * 2 + deepest * COLUMN };
}

const escape = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function label(state) {
  switch (state.type) {
    case "char": return state.matcher.label === " " ? "␣" : state.matcher.label;
    case "assert": return state.label;
    case "match": return "✓";
    default: return "";
  }
}

/** An edge path: straight ahead, or an arc when it loops back or sideways. */
function edgePath(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;

  if (dx > 0 && Math.abs(dy) < 1) {
    return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  }
  if (dx > 0) {
    const mid = from.x + dx / 2;
    return `M ${from.x} ${from.y} C ${mid} ${from.y}, ${mid} ${to.y}, ${to.x} ${to.y}`;
  }
  // Backwards or vertical: arc over the top so it stays readable.
  const lift = Math.max(34, Math.abs(dx) * 0.28 + 24);
  const midX = (from.x + to.x) / 2;
  const midY = Math.min(from.y, to.y) - lift;
  return `M ${from.x} ${from.y} Q ${midX} ${midY}, ${to.x} ${to.y}`;
}

export function render(nfa, activeStates = []) {
  const { positions, width } = layout(nfa);
  const active = new Set(activeStates);

  /* Measure what is actually drawn rather than guessing at it. Back-arcs
   * rise above the nodes by an amount that depends on how far they travel,
   * so predicting the extent left a band of dead space above every graph. */
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < nfa.states.length; i++) {
    const r = (RADIUS[nfa.states[i].type] ?? 12) + 6;
    minY = Math.min(minY, positions[i].y - r);
    maxY = Math.max(maxY, positions[i].y + r);
  }

  const lift = (a, b) => Math.max(34, Math.abs(b.x - a.x) * 0.28 + 24);
  for (let i = 0; i < nfa.states.length; i++) {
    for (const target of outgoing(nfa.states[i])) {
      if (target < 0) continue;
      const a = positions[i];
      const b = positions[target];
      if (b.x <= a.x) {
        // A quadratic arc reaches about half way to its control point.
        minY = Math.min(minY, Math.min(a.y, b.y) - lift(a, b) / 2 - 6);
      }
    }
  }

  const height = maxY - minY;
  const parts = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width + PAD}" height="${height + PAD}" ` +
    `viewBox="0 ${minY - PAD / 2} ${width + PAD} ${height + PAD}" font-family="ui-monospace, Menlo, monospace">`
  );

  parts.push(
    `<defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">` +
    `<path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor"/></marker></defs>`
  );

  // Edges first, so nodes sit on top of them.
  for (let i = 0; i < nfa.states.length; i++) {
    const state = nfa.states[i];
    const targets = outgoing(state);
    targets.forEach((target, k) => {
      if (target < 0) return;
      const a = positions[i], b = positions[target];
      const radius = RADIUS[nfa.states[target].type] ?? 12;

      // Stop the line at the edge of the target circle, not its centre.
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const end = { x: b.x - Math.cos(angle) * (radius + 7), y: b.y - Math.sin(angle) * (radius + 7) };

      const lit = active.has(i) && active.has(target);
      const dashed = state.type === "split" || state.type === "eps";
      parts.push(
        `<path d="${edgePath(a, end)}" fill="none" ` +
        `stroke="${lit ? "var(--yellow)" : "var(--border)"}" stroke-width="${lit ? 2.2 : 1.4}" ` +
        `${dashed ? 'stroke-dasharray="4 3"' : ""} marker-end="url(#head)" ` +
        `color="${lit ? "var(--yellow)" : "var(--border)"}" opacity="${lit ? 1 : 0.85}"/>`
      );
      if (state.type === "split" && k === 1) { /* second branch, same styling */ }
    });
  }

  // Nodes.
  for (let i = 0; i < nfa.states.length; i++) {
    const state = nfa.states[i];
    const { x, y } = positions[i];
    const radius = RADIUS[state.type] ?? 12;
    const lit = active.has(i);
    const stroke = lit ? "var(--yellow)" : `var(${COLOUR[state.type] ?? "--faint"})`;
    const fill = lit
      ? "color-mix(in srgb, var(--yellow) 26%, var(--surface))"
      : "var(--surface)";

    if (state.type === "match") {
      parts.push(`<circle cx="${x}" cy="${y}" r="${radius + 4}" fill="none" stroke="${stroke}" stroke-width="1.5"/>`);
    }
    parts.push(
      `<circle cx="${x}" cy="${y}" r="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${lit ? 2.6 : 1.8}"/>`
    );

    const text = label(state);
    if (text) {
      parts.push(
        `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" ` +
        `font-size="${text.length > 2 ? 10 : 13}" fill="var(--fg)">${escape(text)}</text>`
      );
    }
    if (i === nfa.start) {
      parts.push(
        `<path d="M ${x - radius - 22} ${y} L ${x - radius - 6} ${y}" stroke="var(--fg)" stroke-width="1.8" ` +
        `fill="none" marker-end="url(#head)" color="var(--fg)"/>`
      );
    }
  }

  parts.push("</svg>");
  return parts.join("");
}
