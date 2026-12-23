import { test } from "node:test";
import assert from "node:assert/strict";

import { parse, RegexSyntaxError } from "../src/parse.js";
import { compile, describe, RegexTooLargeError, MAX_STATES } from "../src/compile.js";
import { test as matchesAnywhere, exec, matches, findAll, trace, countWork } from "../src/simulate.js";

const re = (pattern) => compile(pattern);
const hits = (pattern, input) => matchesAnywhere(re(pattern), input);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── parsing ── */

test("the parser rejects what it cannot represent, with a useful message", () => {
  assert.throws(() => parse("("), RegexSyntaxError, "unclosed group");
  assert.throws(() => parse(")"), RegexSyntaxError, "stray close");
  assert.throws(() => parse("[a"), RegexSyntaxError, "unclosed class");
  assert.throws(() => parse("*"), RegexSyntaxError, "nothing to repeat");
  assert.throws(() => parse("a\\"), RegexSyntaxError, "trailing backslash");
  assert.throws(() => parse("[z-a]"), RegexSyntaxError, "backwards range");
  assert.throws(() => parse("a{3,1}"), RegexSyntaxError, "upper below lower");

  const error = (() => { try { parse("a("); } catch (e) { return e; } })();
  assert.match(error.message, /position/);
  assert.match(error.message, /\^/, "the message should point at the offending column");
});

test("backreferences are refused, and the message says why", () => {
  const error = (() => { try { parse("(a)\\1"); } catch (e) { return e; } })();
  assert.ok(error instanceof RegexSyntaxError);
  assert.match(error.message, /not regular/);
  assert.match(error.message, /linear-time/);
});

/* ── construction ── */

test("the machine stays linear in the size of the pattern", () => {
  /* The property Thompson's construction is for. If this ever becomes
   * super-linear, the time guarantee goes with it. */
  for (const n of [10, 40, 160, 640]) {
    const pattern = "a".repeat(n);
    const nfa = re(pattern);
    assert.ok(
      nfa.states.length <= 2 * n + 4,
      `/${n}×a/ produced ${nfa.states.length} states`
    );
  }

  const alternation = re(Array.from({ length: 100 }, (_, i) => `x${i}`).join("|"));
  assert.ok(alternation.states.length < 1200, `alternation grew to ${alternation.states.length}`);
});

test("bounded repetition is capped rather than allowed to exhaust memory", () => {
  // {n} is expanded by copying, so nesting large bounds multiplies.
  assert.throws(() => re("(a{200}){200}"), RegexTooLargeError);
  const error = (() => { try { re("(a{200}){200}"); } catch (e) { return e; } })();
  assert.match(error.message, new RegExp(String(MAX_STATES)));
  assert.match(error.message, /expanded by copying/);
});

test("describe renders every state kind", () => {
  const lines = describe(re("^a|[b-c]*$")).join("\n");
  for (const kind of ["char", "split", "assert", "match"]) {
    assert.match(lines, new RegExp(kind), `missing ${kind}`);
  }
  assert.match(lines, /→/, "the start state should be marked");
});

/* ── matching ── */

test("the basics behave", () => {
  assert.equal(hits("a", "a"), true);
  assert.equal(hits("a", "b"), false);
  assert.equal(hits("abc", "xxabcxx"), true);
  assert.equal(hits("a*", ""), true);
  assert.equal(hits("a+", ""), false);
  assert.equal(hits("a?b", "b"), true);
  assert.equal(hits("a|b|c", "c"), true);
  assert.equal(hits(".", "\n"), false, "dot should not cross a newline");
  assert.equal(hits("[^a]", "a"), false);
  assert.equal(hits("[]]", "]"), true, "a ] right after [ is a literal");
  assert.equal(hits("[a-]", "-"), true, "a trailing - is a literal");
});

test("anchors and boundaries", () => {
  assert.equal(hits("^abc$", "abc"), true);
  assert.equal(hits("^abc$", "xabc"), false);
  assert.equal(hits("^abc$", "abcx"), false);
  assert.equal(hits("\\bcat\\b", "a cat sat"), true);
  assert.equal(hits("\\bcat\\b", "concatenate"), false);
  assert.equal(hits("\\Bcat", "concat"), true);
  assert.equal(matches(re("a+"), "aaa"), true);
  assert.equal(matches(re("a+"), "aaab"), false, "matches() must span the whole input");
});

test("bounded repetition counts correctly", () => {
  assert.equal(hits("^a{3}$", "aaa"), true);
  assert.equal(hits("^a{3}$", "aa"), false);
  assert.equal(hits("^a{3}$", "aaaa"), false);
  assert.equal(hits("^a{2,4}$", "aaa"), true);
  assert.equal(hits("^a{2,4}$", "a"), false);
  assert.equal(hits("^a{2,}$", "aaaaa"), true);
  assert.equal(hits("^a{0}$", ""), true);
});

test("exec finds the leftmost-longest match", () => {
  assert.deepEqual(exec(re("b+"), "abbbc"), { start: 1, end: 4, text: "bbb" });
  assert.equal(exec(re("z"), "abc"), null);

  /* POSIX, not Perl. JavaScript returns "a" here because it tries the left
   * branch first; a simulation holding both branches at once has no "first",
   * so it returns the longer one. Documented, deliberate, and the one place
   * this engine knowingly disagrees with RegExp. */
  assert.equal(exec(re("a|ab"), "ab").text, "ab");
  assert.equal("ab".match(/a|ab/)[0], "a");
});

test("findAll walks through without getting stuck on empty matches", () => {
  assert.deepEqual(findAll(re("\\d+"), "a1bb22ccc333").map((m) => m.text), ["1", "22", "333"]);
  const empties = findAll(re("a*"), "bb");
  assert.ok(empties.length <= 3, `an empty pattern should terminate, got ${empties.length}`);
});

/* ── the reason this exists ── */

test("a pattern that is exponential for RegExp is not exponential here", () => {
  /* /(a+)+$/ against a string of a's ending in something else is the
   * textbook ReDoS case: the backtracking engine tries every way of
   * splitting the a's between the inner and outer group. */
  const nfa = re("(a+)+$");

  let slowest = 0;
  for (let n = 20; n <= 2000; n *= 2) {
    const input = "a".repeat(n) + "!";
    const started = process.hrtime.bigint();
    assert.equal(matchesAnywhere(nfa, input), false);
    slowest = Math.max(slowest, Number(process.hrtime.bigint() - started) / 1e6);
  }

  assert.ok(slowest < 500, `the worst case took ${slowest.toFixed(1)} ms`);
});

test("work grows linearly with the input, not exponentially", () => {
  const nfa = re("(a+)+$");
  const measure = (n) => countWork(nfa, "a".repeat(n) + "!");

  const small = measure(500);
  const large = measure(5000);
  const growth = large / small;

  // Ten times the input should cost about ten times the work, never 2^4500.
  assert.ok(growth > 5 && growth < 20, `work grew by ${growth.toFixed(1)}× for 10× the input`);
});

/* ── agreement with the reference implementation ── */

/**
 * The strongest correctness check available: generate random patterns, run
 * them through both engines, and require the same answer every time.
 *
 * Only `test` is compared, never match extents — the leftmost-longest versus
 * leftmost-first difference above is real and would produce false alarms.
 * "Is there a match at all" is a question both engines must answer alike.
 */
test("random patterns agree with native RegExp on whether a match exists", () => {
  const rng = mulberry32(20261223);
  const pick = (list) => list[Math.floor(rng() * list.length)];

  const atom = (depth) => {
    const choices = ["a", "b", "c", ".", "[ab]", "[^a]", "\\d", "\\w", "x"];
    if (depth < 2 && rng() < 0.3) {
      const inner = expression(depth + 1);
      return `(${inner})`;
    }
    return pick(choices);
  };

  const piece = (depth) => {
    const base = atom(depth);
    const r = rng();
    if (r < 0.18) return `${base}*`;
    if (r < 0.32) return `${base}+`;
    if (r < 0.44) return `${base}?`;
    if (r < 0.50) return `${base}{1,2}`;
    return base;
  };

  const expression = (depth) => {
    const parts = [];
    const count = 1 + Math.floor(rng() * 3);
    for (let i = 0; i < count; i++) parts.push(piece(depth));
    let out = parts.join("");
    if (rng() < 0.25) out += `|${piece(depth)}`;
    return out;
  };

  const alphabet = "abcx1 ";
  let checked = 0;

  for (let i = 0; i < 1500; i++) {
    let pattern = expression(0);
    if (rng() < 0.15) pattern = `^${pattern}`;
    if (rng() < 0.15) pattern = `${pattern}$`;

    let native;
    let nfa;
    try {
      native = new RegExp(pattern);
      nfa = re(pattern);
    } catch {
      continue; // one of them rejects it; nothing to compare
    }

    for (let k = 0; k < 6; k++) {
      const length = Math.floor(rng() * 8);
      let input = "";
      for (let j = 0; j < length; j++) input += pick(alphabet.split(""));

      const theirs = native.test(input);
      const mine = matchesAnywhere(nfa, input);
      assert.equal(
        mine, theirs,
        `/${pattern}/ on ${JSON.stringify(input)}: thompson said ${mine}, RegExp said ${theirs}`
      );
      checked++;
    }
  }

  assert.ok(checked > 5000, `only compared ${checked} cases`);
});

/* ── tracing, for the visualiser ── */

test("a trace records one step per position, plus the final one", () => {
  const nfa = re("ab*c");
  const result = trace(nfa, "abbc");

  assert.equal(result.steps.length, 5, "four characters plus the end position");
  assert.equal(result.found, true);
  assert.deepEqual(result.steps.map((s) => s.character), ["a", "b", "b", "c", null]);
  for (const step of result.steps) {
    assert.ok(Array.isArray(step.active));
    assert.ok(step.active.every((i) => i >= 0 && i < nfa.states.length), "state indices in range");
  }
  assert.equal(result.steps[result.steps.length - 1].matched, true);
});

test("a trace of a failing match still terminates and reports no match", () => {
  const result = trace(re("^abc$"), "abd");
  assert.equal(result.found, false);
  assert.ok(result.steps.length > 0);
});
