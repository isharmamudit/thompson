<h1 align="center">thompson</h1>

<p align="center">
  <b>A regular expression engine that cannot catastrophically backtrack.</b><br />
  See the state machine. Watch it run. Race it against your browser's own <code>RegExp</code>.
</p>

<p align="center">
  <a href="https://isharmamudit.github.io/thompson/"><b>Try it →</b></a>
</p>

<p align="center">
  <img alt="Dependencies" src="https://img.shields.io/badge/dependencies-0-30D158?style=flat-square" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-15-5E5CE6?style=flat-square" />
  <img alt="Worst case" src="https://img.shields.io/badge/worst%20case-O(n·m)-0A84FF?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-48484A?style=flat-square" />
  <img alt="Day 9 of 365" src="https://img.shields.io/badge/365%20challenge-day%209-BF5AF2?style=flat-square" />
</p>

<p align="center">
  <img src="docs/machine.png" alt="The automaton for a(b|c)*d with several states lit at once" width="100%" />
</p>

---

JavaScript's regex engine — like Python's, Java's, and PCRE — works by
backtracking. It tries one path, and when that fails it unwinds and tries
another. On most patterns this is fine. On some, the number of paths doubles
with every character of input, and a short string hangs the process. That is
**ReDoS**, and it has taken down real services.

Thompson's 1968 construction does it differently. Rather than trying paths
one at a time, it keeps the **set** of states the machine could be in and
advances all of them together. There is no undo, so there is nothing to
explode.

## The race

`/(a+)+$/` against a run of `a`s ending in `!`. No match exists, and a
backtracking engine must try every way of splitting those `a`s between the
inner and outer group before it can say so.

<p align="center">
  <img src="docs/race.png" alt="Native RegExp climbing exponentially while thompson stays flat" width="100%" />
</p>

| Input length | Native `RegExp` | thompson | Difference |
| ---: | ---: | ---: | ---: |
| 10 | 0.017 ms | 0.011 ms | 1.5× |
| 14 | 0.258 ms | 0.005 ms | 57× |
| 18 | 5.5 ms | 0.006 ms | 917× |
| 20 | 28 ms | 0.006 ms | 4,308× |
| 22 | 65 ms | 0.005 ms | 13,020× |
| 24 | 381 ms | 0.010 ms | **36,267×** |
| 26+ | *stopped — it would freeze the tab* | 0.011 ms | |

Read the native column: it roughly **quadruples every two characters**. That
is not a slow implementation, it is a different complexity class. Extend the
table and 40 characters takes minutes; 60 outlasts your patience; 100 outlasts
the universe.

This engine handles **100,000 characters of the same pattern in 148 ms**, and
ten times the input costs exactly ten times the work:

```
     1000 chars       1.9 ms
    10000 chars       6.1 ms
   100000 chars     148.2 ms

  10x the input costs 10.0x the work
```

**Note the first row of the table, though.** At ten characters the native
engine *wins*. It is optimised C++ and this is interpreted JavaScript, and on
ordinary patterns it will beat this engine every time. The claim here is not
that this is fast. It is that its worst case is bounded, and the other one's
is not.

## Seeing it work

The page draws the automaton your pattern compiles to and lights up the states
the machine currently occupies. The thing worth watching is that **several
states are lit at once** — that is the non-determinism, and it is the whole
reason there is nothing to backtrack over.

Step through character by character, or let it run.

## How it is built

| File | |
| --- | --- |
| `src/parse.js` | pattern → syntax tree, recursive descent, with errors that point at the column |
| `src/compile.js` | syntax tree → NFA, by Thompson's construction |
| `src/simulate.js` | running the machine: the state set, the linear-time guarantee |
| `src/graph.js` | laying the automaton out and drawing it |

Supported: literals, `.`, `|`, `*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`, groups,
character classes with ranges and negation, `\d \w \s` and their negations,
`^ $ \b \B`, and the usual escapes.

### Why it is linear, in one paragraph

A state enters the active set at most once per input position — generation
marks enforce it. So each position costs at most *states* work, and the whole
run costs at most *length × states*. No input can do worse, because there is
no path to retry.

## What it will not do

**Backreferences.** `(a+)\1` is not a regular language. It cannot be expressed
as a finite automaton at all, and it is exactly the feature that forces an
engine into backtracking. Supporting it would mean giving up the only
property this engine exists for, so the parser rejects it and says so:

```
backreferences are not supported: they are not regular, and supporting them
would mean giving up the linear-time guarantee this engine exists for
(at position 3)
  (a)\1
     ^
```

**Leftmost-longest, not leftmost-first.** This follows POSIX semantics;
JavaScript, Perl and Python follow Perl's. For `/a|ab/` against `"ab"`:

```js
"ab".match(/a|ab/)[0]        // "a"  — the left branch was tried first
exec(compile("a|ab"), "ab")  // "ab" — both branches were held at once, the longer won
```

Neither is wrong. A simulation that holds every branch simultaneously has no
notion of "tried first" to appeal to. This is the one place the engine
knowingly disagrees with `RegExp`, and it is tested as a deliberate
difference rather than tolerated as a bug.

**Lookaround, lazy quantifier semantics, and Unicode property escapes** are
not implemented.

## Tests

```bash
npm test
```

Fifteen tests. The one carrying the most weight is differential:

> **9,000 comparisons against the reference implementation.** 1,500 randomly
> generated patterns are run against both this engine and native `RegExp` on
> random inputs, and the two must agree on every single one.

Only "is there a match" is compared, never the extent — the leftmost-longest
difference above is real and would produce false alarms. "Does this match"
is a question both engines must answer identically, and they do, 9,000 times
out of 9,000.

The rest cover parse errors and their positions, linear growth in the number
of states, the bounded-repetition size cap, anchors and word boundaries, and
two that guard the headline directly: that the catastrophic pattern stays
fast, and that measured work grows linearly rather than exponentially.

CI runs the suite on Node 18, 20 and 22, then runs the benchmark as a **guard**
— if an optimisation ever reintroduces backtracking, the build fails rather
than the claim quietly becoming false.

```bash
npm run bench
```

## Running the page

No build step, no dependencies. It needs a server rather than `file://`,
because ES modules will not load from the filesystem:

```bash
python3 -m http.server 8000
```

## About

Day **9** of a 365-day build streak.
[Quintle](https://github.com/isharmamudit/quintle) ·
[unhappy-path](https://github.com/isharmamudit/unhappy-path) ·
[deadweight](https://github.com/isharmamudit/deadweight) ·
[packfit](https://github.com/isharmamudit/packfit) ·
[glimmer](https://github.com/isharmamudit/glimmer) ·
[profile](https://github.com/isharmamudit/isharmamudit) ·
[sudoku](https://github.com/isharmamudit/sudoku) ·
[span](https://github.com/isharmamudit/span)

## License

[MIT](LICENSE)
