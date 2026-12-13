import test from "node:test";
import assert from "node:assert/strict";
import { parseRegex } from "../src/engine/ast/parser";
import { buildNFA } from "../src/engine/automata/thompsonConstruction";
import { buildDFA } from "../src/engine/automata/subsetConstruction";
import { minimizeDFA } from "../src/engine/automata/dfaMinimization";
import { simulateNFA } from "../src/engine/automata/nfaSimulator";
import { simulateDFA } from "../src/engine/automata/dfaSimulator";
import { analyzePatternStructure } from "../src/engine/benchmark/catastrophicBacktrackDetector";
import { runRegexMatch } from "../src/engine/matcher/regexMatcher";
import { createDefaultBenchmarkConfig, runBenchmarkSuite } from "../src/engine/benchmark/benchmarkRunner";

function compile(pattern: string) {
  const parsed = parseRegex(pattern);
  assert.equal(parsed.isValid, true, parsed.error || "Pattern should parse");
  assert.ok(parsed.ast);
  const nfa = buildNFA(parsed.ast);
  const dfa = buildDFA(nfa);
  const minimized = minimizeDFA(dfa);
  return { nfa, dfa, minimized };
}

function stringsUpTo(alphabet: string[], maxLength: number): string[] {
  let values = [""];
  let frontier = [""];
  for (let length = 1; length <= maxLength; length += 1) {
    const next: string[] = [];
    for (const prefix of frontier) {
      for (const character of alphabet) next.push(prefix + character);
    }
    values = values.concat(next);
    frontier = next;
  }
  return values;
}

test("rejects malformed and unbounded counted repetition before automaton construction", () => {
  for (const pattern of ["a{257}", "a{1,999999999999999999999}", "a{4,2}", "[z-a]", "abc\\"]) {
    assert.equal(parseRegex(pattern).isValid, false, pattern);
  }
  assert.equal(parseRegex("a{256}").isValid, true);
  assert.equal(parseRegex("[m-p]\\w").isValid, true);
});

test("NFA, DFA, and minimized DFA agree for representative regex constructs", () => {
  const patterns = [
    "a|bc",
    "(ab|a)c",
    "[m-p]\\w",
    "\\d+",
    "(a|ab)*c",
    "a{2,4}",
    "(?:ab)?c",
  ];
  const inputs = stringsUpTo(["a", "b", "c", "m", "n", "p", "q", "0", "5", "!", "\n"], 3);

  for (const pattern of patterns) {
    const { nfa, dfa, minimized } = compile(pattern);
    for (const input of inputs) {
      const expected = simulateNFA(nfa, input).isAccepted;
      assert.equal(simulateDFA(dfa, input).isAccepted, expected, `DFA mismatch for /${pattern}/ on ${JSON.stringify(input)}`);
      assert.equal(simulateDFA(minimized, input).isAccepted, expected, `minimized DFA mismatch for /${pattern}/ on ${JSON.stringify(input)}`);
    }
  }
});

test("custom character-class range overlaps are represented in the DFA alphabet", () => {
  const { nfa, dfa } = compile("[m-p]\\w");
  for (const input of ["mA", "n5", "p_", "qA", "m!"]) {
    const expected = simulateNFA(nfa, input).isAccepted;
    assert.equal(simulateDFA(dfa, input).isAccepted, expected, input);
  }
  assert.equal(simulateDFA(dfa, "mA").isAccepted, true);
  assert.equal(simulateDFA(dfa, "qA").isAccepted, false);
});

test("static ReDoS analysis identifies nested repetition and overlapping alternatives", () => {
  assert.equal(analyzePatternStructure("(a+)+b").riskLevel, "high");
  assert.equal(analyzePatternStructure("(a|ab)*c").riskLevel, "high");
  assert.equal(analyzePatternStructure("a+b").riskLevel, "none");
});

test("blocks long synchronous matches for structurally catastrophic patterns", () => {
  const result = runRegexMatch("(a+)+b", "a".repeat(128) + "!");
  assert.equal(result.isValid, true);
  assert.equal(result.matches.length, 0);
  assert.match(result.error ?? "", /Execution blocked/);
});

test("keeps ordinary short regex matching available", () => {
  const result = runRegexMatch("a+", "aaa b");
  assert.equal(result.isValid, true);
  assert.equal(result.error, null);
  assert.equal(result.matches[0]?.fullMatch, "aaa");
});

test("rejects non-regular constructs before invoking the native matcher", () => {
  for (const pattern of ["(?=(a+)+b)", "(a)\\1", "\\bword\\b", "\\p{L}"]) {
    const result = runRegexMatch(pattern, "a".repeat(128) + "!");
    assert.equal(result.isValid, false, pattern);
    assert.equal(result.matches.length, 0);
  }
});

test("preserves common control-character escapes in the AST", () => {
  const parsed = parseRegex("\\n");
  assert.equal(parsed.isValid, true);
  assert.deepEqual(parsed.ast, { type: "Literal", value: "\n" });
});

test("benchmark terminates a worker when a regex exceeds its time budget", async () => {
  const originalWorker = globalThis.Worker;
  let lastWorker: { terminated: boolean } | null = null;

  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    terminated = false;

    constructor() {
      lastWorker = this;
      setTimeout(() => this.onmessage?.({ data: { type: "ready" } } as MessageEvent), 0);
    }

    postMessage() {}

    terminate() {
      this.terminated = true;
    }
  }

  Object.defineProperty(globalThis, "Worker", {
    configurable: true,
    value: FakeWorker as unknown as typeof Worker,
  });

  try {
    const config = createDefaultBenchmarkConfig();
    config.patterns = [{ id: "slow", label: "slow", pattern: "a+" }];
    config.sizes = ["small"];
    config.timeoutMs = 5;

    const [summary] = await runBenchmarkSuite(config);
    assert.equal(summary.runs[0]?.timedOut, true);
    assert.equal(lastWorker?.terminated, true);
  } finally {
    if (originalWorker) {
      Object.defineProperty(globalThis, "Worker", { configurable: true, value: originalWorker });
    } else {
      delete (globalThis as { Worker?: typeof Worker }).Worker;
    }
  }
});
