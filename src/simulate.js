/**
 * Running the automaton.
 *
 * The whole idea in one sentence: instead of trying one path and undoing it
 * when it fails, keep the *set* of states the machine could be in and step
 * all of them forward together.
 *
 * Why that is fast. A state is added to the set at most once per input
 * position — the `seen` generation marks enforce it — so each position costs
 * at most O(states) work and the whole run is O(input × states). There is no
 * undo, so there is nothing to blow up exponentially. That bound holds for
 * every pattern, including the ones that hang a backtracking engine.
 */

const isWord = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);

function assertionHolds(kind, pos, input) {
  switch (kind) {
    case "start": return pos === 0;
    case "end": return pos === input.length;
    case "wordBoundary": return isWord(input[pos - 1]) !== isWord(input[pos]);
    case "notWordBoundary": return isWord(input[pos - 1]) === isWord(input[pos]);
    default: return false;
  }
}

/**
 * A set of threads: states the machine is in, each remembering where its
 * match began so the leftmost one can win.
 */
class ThreadList {
  constructor(size) {
    this.states = [];
    this.starts = [];
    this.seen = new Int32Array(size).fill(-1);
    this.origin = new Int32Array(size).fill(-1);
    this.generation = 0;
    this.visited = null;     // only populated when tracing
  }

  clear() {
    this.states.length = 0;
    this.starts.length = 0;
    this.generation++;
    if (this.visited) this.visited = [];
  }

  /**
   * Follow everything reachable without consuming input, then record the
   * states that actually need a character.
   *
   * Iterative rather than recursive: a pattern like a{5000} builds a chain
   * deep enough to overflow the call stack.
   */
  addClosure(nfa, stateIndex, start, pos, input) {
    const stack = [[stateIndex, start]];

    while (stack.length > 0) {
      const [index, from] = stack.pop();
      if (index < 0) continue;

      if (this.seen[index] === this.generation) {
        // Already here this position. Keep whichever thread started earlier,
        // which is what makes the result leftmost.
        if (from < this.origin[index]) this.origin[index] = from;
        continue;
      }
      this.seen[index] = this.generation;
      this.origin[index] = from;
      if (this.visited) this.visited.push(index);

      const state = nfa.states[index];
      switch (state.type) {
        case "split":
          stack.push([state.out1, from]);
          stack.push([state.out, from]);
          break;
        case "eps":
          stack.push([state.out, from]);
          break;
        case "assert":
          if (assertionHolds(state.kind, pos, input)) stack.push([state.out, from]);
          break;
        default:
          this.states.push(index);
          this.starts.push(from);
      }
    }
  }
}

/**
 * The core loop, shared by every entry point.
 *
 * `anchored` decides whether a new thread may begin at each position; when
 * false this is a search, when true the match must start at `from`.
 */
function run(nfa, input, { anchored = false, from = 0, trace = false } = {}) {
  const size = nfa.states.length;
  let current = new ThreadList(size);
  let next = new ThreadList(size);
  if (trace) { current.visited = []; next.visited = []; }

  let bestStart = -1;
  let bestEnd = -1;
  const steps = [];

  current.clear();
  current.addClosure(nfa, nfa.start, from, from, input);

  for (let pos = from; ; pos++) {
    // Has anything reached the accepting state?
    if (current.seen[nfa.match] === current.generation) {
      const start = current.origin[nfa.match];
      if (bestStart === -1 || start < bestStart || (start === bestStart && pos > bestEnd)) {
        if (bestStart === -1 || start <= bestStart) { bestStart = start; bestEnd = pos; }
      }
    }

    if (trace) {
      steps.push({
        position: pos,
        character: pos < input.length ? input[pos] : null,
        active: current.visited ? current.visited.slice() : [],
        consuming: current.states.slice(),
        matched: bestStart !== -1
      });
    }

    if (pos >= input.length) break;
    // Once a match has been found, later start positions cannot be leftmost.
    if (current.states.length === 0 && (anchored || bestStart !== -1)) break;

    const ch = input[pos];
    next.clear();

    for (let i = 0; i < current.states.length; i++) {
      const state = nfa.states[current.states[i]];
      if (state.type === "char" && state.matcher.test(ch)) {
        next.addClosure(nfa, state.out, current.starts[i], pos + 1, input);
      }
    }

    // A search may begin a fresh attempt at every position — but only while
    // no match has been found yet, since a later start can never be leftmost.
    if (!anchored && bestStart === -1) {
      next.addClosure(nfa, nfa.start, pos + 1, pos + 1, input);
    }

    const swap = current; current = next; next = swap;
  }

  return { found: bestStart !== -1, start: bestStart, end: bestEnd, steps };
}

/** Is there a match anywhere in the input? Guaranteed O(input × states). */
export function test(nfa, input) {
  return run(nfa, input).found;
}

/**
 * The leftmost-longest match, or null.
 *
 * Note "longest". This engine follows POSIX semantics, while JavaScript,
 * Perl and Python follow leftmost-*first*: for /a|ab/ against "ab" they
 * return "a" because the left alternative is tried first, and this returns
 * "ab" because it is longer. Both are defensible; they are simply different,
 * and a simulation that holds all branches at once has no notion of "tried
 * first" to appeal to.
 */
export function exec(nfa, input) {
  const result = run(nfa, input);
  if (!result.found) return null;
  return { start: result.start, end: result.end, text: input.slice(result.start, result.end) };
}

/** Does the whole input match, start to finish? */
export function matches(nfa, input) {
  const result = run(nfa, input, { anchored: true, from: 0 });
  return result.found && result.start === 0 && result.end === input.length;
}

/** Every non-overlapping match, left to right. */
export function findAll(nfa, input, limit = 10000) {
  const out = [];
  let at = 0;
  while (at <= input.length && out.length < limit) {
    const result = run(nfa, input, { from: at });
    if (!result.found) break;
    out.push({ start: result.start, end: result.end, text: input.slice(result.start, result.end) });
    // An empty match would otherwise spin on the spot.
    at = result.end > result.start ? result.end : result.end + 1;
  }
  return out;
}

/** The step-by-step record the visualiser draws. */
export function trace(nfa, input) {
  return run(nfa, input, { trace: true });
}

/**
 * The work the simulation actually did, for the benchmark page.
 * Counted rather than estimated, so the linear claim can be seen directly.
 */
export function countWork(nfa, input) {
  const size = nfa.states.length;
  let current = new ThreadList(size);
  let next = new ThreadList(size);
  let operations = 0;

  current.clear();
  current.addClosure(nfa, nfa.start, 0, 0, input);

  for (let pos = 0; pos < input.length; pos++) {
    const ch = input[pos];
    next.clear();
    for (let i = 0; i < current.states.length; i++) {
      operations++;
      const state = nfa.states[current.states[i]];
      if (state.type === "char" && state.matcher.test(ch)) {
        next.addClosure(nfa, state.out, current.starts[i], pos + 1, input);
      }
    }
    next.addClosure(nfa, nfa.start, pos + 1, pos + 1, input);
    const swap = current; current = next; next = swap;
  }
  return operations;
}
