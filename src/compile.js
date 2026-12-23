/**
 * Syntax tree → non-deterministic finite automaton.
 *
 * Thompson's construction, from the 1968 CACM paper. Every node becomes a
 * small fragment with one entry and a set of dangling exits; fragments are
 * glued together by patching those exits. The result has no cycles other
 * than the ones repetition deliberately creates, and — the property that
 * matters — the number of states is linear in the length of the pattern.
 *
 * State kinds:
 *   char   consume one character if the matcher accepts it
 *   split  go both ways at once (this is where non-determinism lives)
 *   eps    go one way without consuming anything
 *   assert check a position without consuming anything
 *   match  accept
 */

import { parse } from "./parse.js";

export const MAX_STATES = 20000;

export class RegexTooLargeError extends Error {
  constructor(states) {
    super(
      `this pattern needs more than ${MAX_STATES} states (${states} so far). ` +
      `Bounded repetition like {1000} is expanded by copying, so nesting large ` +
      `bounds multiplies.`
    );
    this.name = "RegexTooLargeError";
  }
}

class Builder {
  constructor() {
    this.states = [];
  }

  add(state) {
    if (this.states.length >= MAX_STATES) throw new RegexTooLargeError(this.states.length);
    this.states.push(state);
    return this.states.length - 1;
  }

  /** Point every dangling exit of a fragment at `target`. */
  patch(exits, target) {
    for (const { state, field } of exits) this.states[state][field] = target;
  }

  build(node) {
    switch (node.type) {
      case "empty": {
        const s = this.add({ type: "eps", out: -1 });
        return { start: s, exits: [{ state: s, field: "out" }] };
      }

      case "char": {
        const s = this.add({ type: "char", matcher: node.matcher, out: -1 });
        return { start: s, exits: [{ state: s, field: "out" }] };
      }

      case "assert": {
        const s = this.add({ type: "assert", kind: node.kind, label: node.label, out: -1 });
        return { start: s, exits: [{ state: s, field: "out" }] };
      }

      case "group":
        return this.build(node.node);

      case "concat": {
        let first = null;
        let exits = null;
        for (const part of node.parts) {
          const fragment = this.build(part);
          if (first === null) { first = fragment.start; }
          else { this.patch(exits, fragment.start); }
          exits = fragment.exits;
        }
        return { start: first, exits };
      }

      case "alt": {
        /* Alternation is the whole trick. A backtracking engine tries the
         * branches one after another and may have to undo; a split state
         * means the simulation is simply in both branches at once. */
        const fragments = node.options.map((option) => this.build(option));
        let start = fragments[fragments.length - 1].start;
        let exits = fragments[fragments.length - 1].exits;
        for (let i = fragments.length - 2; i >= 0; i--) {
          const s = this.add({ type: "split", out: fragments[i].start, out1: start });
          start = s;
          exits = fragments[i].exits.concat(exits);
        }
        return { start, exits };
      }

      case "star": {
        const s = this.add({ type: "split", out: -1, out1: -1, greedy: node.greedy !== false });
        const inner = this.build(node.node);
        this.states[s].out = inner.start;
        this.patch(inner.exits, s);           // loop back
        return { start: s, exits: [{ state: s, field: "out1" }] };
      }

      case "plus": {
        const inner = this.build(node.node);
        const s = this.add({ type: "split", out: inner.start, out1: -1, greedy: node.greedy !== false });
        this.patch(inner.exits, s);
        return { start: inner.start, exits: [{ state: s, field: "out1" }] };
      }

      case "opt": {
        const inner = this.build(node.node);
        const s = this.add({ type: "split", out: inner.start, out1: -1, greedy: node.greedy !== false });
        return { start: s, exits: inner.exits.concat([{ state: s, field: "out1" }]) };
      }

      case "bounded": {
        /* {n,m} is not a primitive: it is expanded by making copies. That is
         * why it has a size cap — the machine really does get n times bigger. */
        const { min, max } = node;

        if (max === 0) return this.build({ type: "empty" });

        let start = null;
        let exits = [];

        for (let i = 0; i < min; i++) {
          const fragment = this.build(node.node);
          if (start === null) start = fragment.start;
          else this.patch(exits, fragment.start);
          exits = fragment.exits;
        }

        if (max === Infinity) {
          const tail = this.build({ type: "star", node: node.node, greedy: true });
          if (start === null) return tail;
          this.patch(exits, tail.start);
          return { start, exits: tail.exits };
        }

        // The optional copies, each able to bail out to the end.
        const optionalExits = [];
        for (let i = min; i < max; i++) {
          const s = this.add({ type: "split", out: -1, out1: -1, greedy: true });
          const fragment = this.build(node.node);
          this.states[s].out = fragment.start;
          optionalExits.push({ state: s, field: "out1" });

          if (start === null) start = s;
          else this.patch(exits, s);
          exits = fragment.exits;
        }

        return { start: start ?? this.add({ type: "eps", out: -1 }), exits: exits.concat(optionalExits) };
      }

      default:
        throw new Error(`unknown node type: ${node.type}`);
    }
  }
}

/** Compile a pattern string into an NFA. */
export function compile(pattern) {
  const ast = parse(pattern);
  const builder = new Builder();
  const fragment = builder.build(ast);
  const matchState = builder.add({ type: "match" });
  builder.patch(fragment.exits, matchState);

  return {
    pattern,
    states: builder.states,
    start: fragment.start,
    match: matchState
  };
}

/** A readable description of each state, for the visualiser and for debugging. */
export function describe(nfa) {
  return nfa.states.map((s, i) => {
    const mark = i === nfa.start ? "→" : " ";
    switch (s.type) {
      case "char": return `${mark}${i}: char ${s.matcher.label} → ${s.out}`;
      case "split": return `${mark}${i}: split → ${s.out}, ${s.out1}`;
      case "eps": return `${mark}${i}: eps → ${s.out}`;
      case "assert": return `${mark}${i}: assert ${s.label} → ${s.out}`;
      case "match": return `${mark}${i}: match`;
      default: return `${mark}${i}: ?`;
    }
  });
}
