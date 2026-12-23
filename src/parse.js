/**
 * Regular expression → syntax tree.
 *
 * A hand-written recursive descent parser over the usual grammar:
 *
 *   alternation := concat ('|' concat)*
 *   concat      := repeat*
 *   repeat      := atom ('*' | '+' | '?' | '{n,m}')*
 *   atom        := '(' alternation ')' | class | '.' | '^' | '$' | literal
 *
 * Note what is missing: backreferences. That is not an oversight, it is the
 * entire point. `(a+)\1` is not a regular language, cannot be expressed as a
 * finite automaton, and is exactly the feature that forces an engine into
 * backtracking. Leaving it out is what buys the linear-time guarantee.
 */

export class RegexSyntaxError extends Error {
  constructor(message, position, source) {
    super(`${message} (at position ${position})\n  ${source}\n  ${" ".repeat(position)}^`);
    this.name = "RegexSyntaxError";
    this.position = position;
  }
}

/* ── character matchers ──────────────────────────────────────────────── */

const anyChar = {
  kind: "any",
  label: ".",
  test: (c) => c !== "\n"
};

const literal = (c) => ({
  kind: "literal",
  label: c,
  char: c,
  test: (x) => x === c
});

const CLASS_SHORTHAND = {
  d: { label: "\\d", test: (c) => c >= "0" && c <= "9" },
  w: { label: "\\w", test: (c) => /[A-Za-z0-9_]/.test(c) },
  s: { label: "\\s", test: (c) => /\s/.test(c) }
};

const ESCAPES = { n: "\n", t: "\t", r: "\r", f: "\f", v: "\v", 0: "\0" };

function shorthand(letter) {
  const lower = letter.toLowerCase();
  const base = CLASS_SHORTHAND[lower];
  if (!base) return null;
  const negated = letter !== lower;
  return {
    kind: "class",
    label: negated ? `\\${letter}` : base.label,
    test: negated ? (c) => !base.test(c) : base.test
  };
}

/* ── the parser ──────────────────────────────────────────────────────── */

class Parser {
  constructor(source) {
    this.source = source;
    this.pos = 0;
  }

  peek() { return this.source[this.pos]; }
  done() { return this.pos >= this.source.length; }
  eat(ch) {
    if (this.peek() === ch) { this.pos++; return true; }
    return false;
  }
  expect(ch) {
    if (!this.eat(ch)) this.fail(`expected '${ch}'`);
  }
  fail(message, at = this.pos) {
    throw new RegexSyntaxError(message, Math.min(at, this.source.length), this.source);
  }

  parse() {
    if (this.source === "") return { type: "empty" };
    const node = this.alternation();
    if (!this.done()) {
      this.fail(this.peek() === ")" ? "unmatched ')'" : `unexpected '${this.peek()}'`);
    }
    return node;
  }

  alternation() {
    const options = [this.concat()];
    while (this.eat("|")) options.push(this.concat());
    return options.length === 1 ? options[0] : { type: "alt", options };
  }

  concat() {
    const parts = [];
    while (!this.done() && this.peek() !== "|" && this.peek() !== ")") {
      parts.push(this.repeat());
    }
    if (parts.length === 0) return { type: "empty" };
    return parts.length === 1 ? parts[0] : { type: "concat", parts };
  }

  repeat() {
    let node = this.atom();

    // Quantifiers stack: a** is legal and means the same as a*.
    for (;;) {
      const start = this.pos;
      if (this.eat("*")) node = { type: "star", node, greedy: !this.eat("?") };
      else if (this.eat("+")) node = { type: "plus", node, greedy: !this.eat("?") };
      else if (this.eat("?")) node = { type: "opt", node, greedy: !this.eat("?") };
      else if (this.peek() === "{") {
        const bounds = this.tryBounds();
        if (!bounds) break;             // a bare '{' is a literal brace
        node = { type: "bounded", node, ...bounds };
      } else break;

      if (node.type !== "bounded" && (node.node.type === "star" || node.node.type === "plus")) {
        /* (a+)+ and friends. A backtracking engine is where these explode;
         * here they are merely redundant, and collapsing them keeps the
         * machine small. The behaviour is identical either way. */
        if (node.type === "star" || node.type === "plus") node = node.node;
      }
      if (this.pos === start) break;
    }

    return node;
  }

  /** `{2}`, `{2,}`, `{2,5}` — anything else leaves '{' as a literal. */
  tryBounds() {
    const start = this.pos;
    this.pos++; // '{'
    const digits = (() => {
      let out = "";
      while (!this.done() && this.peek() >= "0" && this.peek() <= "9") out += this.source[this.pos++];
      return out;
    });

    const min = digits();
    if (min === "") { this.pos = start; return null; }

    let max;
    if (this.eat(",")) {
      const upper = digits();
      max = upper === "" ? Infinity : Number(upper);
    } else {
      max = Number(min);
    }

    if (!this.eat("}")) { this.pos = start; return null; }

    if (max < Number(min)) this.fail("the upper bound is below the lower bound", start);
    return { min: Number(min), max };
  }

  atom() {
    if (this.done()) this.fail("unexpected end of pattern");

    if (this.eat("(")) {
      // (?: ... ) is accepted and treated the same; there are no captures here.
      if (this.peek() === "?") {
        this.pos++;
        if (!this.eat(":")) this.fail("only non-capturing groups (?: … ) are supported", this.pos);
      }
      const inner = this.alternation();
      if (!this.eat(")")) this.fail("unclosed group");
      return { type: "group", node: inner };
    }

    if (this.eat("^")) return { type: "assert", kind: "start", label: "^" };
    if (this.eat("$")) return { type: "assert", kind: "end", label: "$" };
    if (this.eat(".")) return { type: "char", matcher: anyChar };
    if (this.peek() === "[") return this.characterClass();

    if (this.eat("\\")) return this.escape();

    const ch = this.source[this.pos];
    if (ch === "*" || ch === "+" || ch === "?") this.fail(`nothing for '${ch}' to repeat`);
    this.pos++;
    return { type: "char", matcher: literal(ch) };
  }

  escape() {
    if (this.done()) this.fail("pattern ends with a backslash");
    const ch = this.source[this.pos++];

    if (ch === "b") return { type: "assert", kind: "wordBoundary", label: "\\b" };
    if (ch === "B") return { type: "assert", kind: "notWordBoundary", label: "\\B" };

    if (ch >= "1" && ch <= "9") {
      this.fail(
        "backreferences are not supported: they are not regular, and supporting them " +
        "would mean giving up the linear-time guarantee this engine exists for",
        this.pos - 2
      );
    }

    const short = shorthand(ch);
    if (short) return { type: "char", matcher: short };

    if (ch === "x" || ch === "u") {
      const width = ch === "x" ? 2 : 4;
      const hex = this.source.slice(this.pos, this.pos + width);
      if (hex.length < width || !/^[0-9a-fA-F]+$/.test(hex)) this.fail(`\\${ch} needs ${width} hex digits`);
      this.pos += width;
      return { type: "char", matcher: literal(String.fromCharCode(parseInt(hex, 16))) };
    }

    if (ch in ESCAPES) return { type: "char", matcher: literal(ESCAPES[ch]) };
    return { type: "char", matcher: literal(ch) };
  }

  characterClass() {
    const start = this.pos;
    this.expect("[");
    const negated = this.eat("^");
    const ranges = [];
    const predicates = [];

    // A ']' straight after '[' or '[^' is a literal ']'.
    if (this.peek() === "]") { ranges.push(["]", "]"]); this.pos++; }

    while (!this.done() && this.peek() !== "]") {
      let low;
      if (this.eat("\\")) {
        if (this.done()) this.fail("unterminated escape in character class");
        const esc = this.source[this.pos++];
        const short = shorthand(esc);
        if (short) { predicates.push(short.test); continue; }
        low = esc in ESCAPES ? ESCAPES[esc] : esc;
      } else {
        low = this.source[this.pos++];
      }

      // A '-' at the very end is a literal hyphen, not a range.
      if (this.peek() === "-" && this.source[this.pos + 1] !== "]" && this.pos + 1 < this.source.length) {
        this.pos++;
        let high;
        if (this.eat("\\")) {
          const esc = this.source[this.pos++];
          high = esc in ESCAPES ? ESCAPES[esc] : esc;
        } else {
          high = this.source[this.pos++];
        }
        if (high < low) this.fail(`range ${low}-${high} runs backwards`, start);
        ranges.push([low, high]);
      } else {
        ranges.push([low, low]);
      }
    }

    if (!this.eat("]")) this.fail("unclosed character class", start);

    const label = this.source.slice(start, this.pos);
    const inside = (c) =>
      ranges.some(([lo, hi]) => c >= lo && c <= hi) || predicates.some((p) => p(c));

    return {
      type: "char",
      matcher: { kind: "class", label, test: negated ? (c) => !inside(c) : inside }
    };
  }
}

export function parse(pattern) {
  if (typeof pattern !== "string") throw new TypeError("a pattern must be a string");
  return new Parser(pattern).parse();
}
