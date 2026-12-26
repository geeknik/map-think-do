import assert from 'assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import Database from 'better-sqlite3';
import {
  MAP_THINK_DO_TOOL,
  MAP_THINK_DO_FEEDBACK_TOOL,
  MAP_THINK_DO_FEEDBACK_TOOL_NAME,
  LEGACY_TOOL_NAME,
  validateThoughtData,
  validateFeedbackData,
} from '../src/server.js';

export async function runServerToolTests(): Promise<void> {
  testToolSchemaMatchesRuntimeValidation();
  testRunnerReports();
  testJUnitReports();
  await testCompareCli();
  testFeedbackToolSchemaAndValidation();
  await testOutcomeRecall();

  const description = MAP_THINK_DO_TOOL.description ?? '';

  assert.equal(
    MAP_THINK_DO_TOOL.name,
    'map-think-do',
    'server should advertise the map-think-do tool name'
  );
  assert.equal(LEGACY_TOOL_NAME, 'code-reasoning', 'legacy tool alias should remain explicit');

  assert.match(
    description,
    /heuristic cognitive metadata/i,
    'tool description should describe heuristic metadata accurately'
  );
  assert.match(
    description,
    /persisted state/i,
    'tool description should mention persisted state rather than implied sentience'
  );
  assert.match(
    description,
    /hypothesis_ledger|confidence-change explanations/i,
    'tool description should mention the hypothesis ledger and its confidence-change explanation output'
  );
  assert.match(
    description,
    /reasoning_mode/i,
    'tool description should mention the grounded reasoning mode output'
  );
  assert.match(
    description,
    /recent_mode_shifts/i,
    'tool description should mention bounded mode-shift history output'
  );
  assert.match(
    description,
    /action_ranking/i,
    'tool description should mention structured action ranking output'
  );
  assert.match(
    description,
    /activation context|why they fired now/i,
    'tool description should mention bounded intervention activation context'
  );
  assert.doesNotMatch(
    description,
    /adaptive learning/i,
    'tool description should not promise adaptive learning that the tool output does not expose'
  );
  assert.doesNotMatch(
    description,
    /\bAGI\b|\bsentien/i,
    'tool description should avoid AGI or sentience claims'
  );

  console.log('✅ server-tool tests passed');
}

// Minimal Jest/Vitest JSON with the runner's optional diagnostic fields.
function reportRun(run_id: string, failed: boolean, skip = 'pending') {
  return {
    run_id,
    report: {
      success: !failed,
      numTotalTests: 3,
      numPassedTests: failed ? 0 : 1,
      numFailedTests: failed ? 1 : 0,
      numPendingTests: 1,
      numTodoTests: 1,
      testResults: [
        {
          name: '/private/runner-path.test.js',
          status: failed ? 'failed' : 'focused',
          assertionResults: [
            {
              fullName: 'checkout empty cart',
              status: failed ? 'failed' : 'passed',
              failureMessages: ['runner-diagnostic'],
            },
            { fullName: 'checkout later', status: skip },
            { fullName: 'checkout future', status: 'todo' },
          ],
        },
      ],
    },
  };
}

async function testCompareCli(): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'compare reports '));
  const entry = fileURLToPath(new URL('../index.js', import.meta.url));
  const run = (exit: number, ...args: string[]) => {
    const result = spawnSync(process.execPath, [entry, 'compare', ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, exit);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /runner-path|runner-diagnostic|private-input/
    );
    if (exit === 2) {
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.trim());
    } else assert.equal(result.stderr, '');
    return result.stdout;
  };
  try {
    assert.match(run(0, '--help'), /--json/);
    const files = ['old.json', 'base run.json', 'current.json'];
    const test_runs = files.map((_, i) => reportRun('run-' + (i + 1), i !== 1));
    for (const [i, file] of files.entries()) {
      await writeFile(join(home, file), JSON.stringify(test_runs[i].report));
    }
    const expected = validateThoughtData({
      thought: 'Compare.',
      thought_number: 1,
      total_thoughts: 1,
      next_thought_needed: false,
      test_runs,
    }).test_runs;
    assert.deepEqual(JSON.parse(run(1, '--json', ...files)), expected);
    assert.match(run(1, ...files), /checkout empty cart.*run-1/);
    assert.deepEqual(JSON.parse(run(0, '--json', files[0], files[1])).fixed, [
      'checkout empty cart',
    ]);
    assert.deepEqual(JSON.parse(run(0, '--json', files[0], files[2])).still_failing, [
      'checkout empty cart',
    ]);

    const xml = (body: string) =>
      '<testsuite><testcase classname="Cart" name="refund">' + body + '</testcase></testsuite>';
    await writeFile(join(home, 'before.xml'), xml(''));
    await writeFile(join(home, 'after.xml'), xml('<error>private-input</error>'));
    assert.deepEqual(JSON.parse(run(1, '--json', 'before.xml', 'after.xml')).regressed, [
      'Cart::refund',
    ]);
    await writeFile(join(home, 'ids.json'), JSON.stringify({ passed: ['a'], failed: ['b'] }));
    await writeFile(
      join(home, 'more.json'),
      JSON.stringify({ passed: [], failed: ['new'], skipped: ['b'] })
    );
    const partial = JSON.parse(run(0, '--json', 'ids.json', 'more.json'));
    assert.deepEqual(partial.unclassified_failures, ['new']);
    assert.deepEqual(partial.skipped, ['b']);
    assert.deepEqual(partial.missing, ['a']);
    assert.deepEqual(partial.fixed, []);
    await writeFile(
      join(home, '-history.json'),
      JSON.stringify({ run_id: 'green', passed: ['a'], failed: [] })
    );
    assert.equal(JSON.parse(run(0, '--json', '--', '-history.json', 'ids.json')).baseline, 'green');

    const withMetadata = (extra: unknown) => JSON.stringify({ ...test_runs[0].report, extra });
    await writeFile(join(home, 'private-input'), withMetadata('"['.repeat(100)));
    run(0, files[0], 'private-input');
    const nested = Array.from({ length: 64 }).reduce<unknown>(value => [value], 0);
    await writeFile(join(home, 'private-input'), withMetadata(nested));
    run(2, files[0], 'private-input');

    run(2, 'ids.json');
    run(2, ...Array(9).fill('ids.json'));
    run(2, '--unknown', ...files);
    run(2, 'before.xml', 'ids.json');
    run(2, 'before.xml', 'private-input-missing');
    run(2, 'before.xml', '.');
    for (const invalid of [
      '{"private-input":',
      Buffer.from([0xff]),
      ' '.repeat(1024 * 1024) + '{}',
    ]) {
      await writeFile(join(home, 'private-input'), invalid);
      run(2, '--json', 'ids.json', 'private-input');
    }
    assert.ok(!(await readdir(home)).includes('.map-think-do'));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function testRunnerReports(): void {
  const base = reportRun('base', false);
  const head = reportRun('head', true, 'skipped');
  const parse = (last: unknown) =>
    validateThoughtData({
      thought: 'Compare reports.',
      thought_number: 1,
      total_thoughts: 1,
      next_thought_needed: false,
      test_runs: [base, last],
    }).test_runs;
  assert.deepEqual(parse(head)?.regressed, ['checkout empty cart']);
  const suite = head.report.testResults[0];
  const tests = suite.assertionResults;
  const otherFile = {
    status: 'skipped',
    assertionResults: [{ fullName: 'cart quantity', status: 'pending' }],
  };
  const multi = {
    ...head.report,
    numTotalTests: 4,
    numPendingTests: 2,
    testResults: [suite, otherFile],
  };
  assert.deepEqual(parse({ ...head, report: multi })?.skipped, [
    'cart quantity',
    'checkout future',
    'checkout later',
  ]);
  const bulk = (n: number) => ({
    ...head,
    report: {
      ...head.report,
      numTotalTests: n + 3,
      numPassedTests: n,
      testResults: [
        suite,
        {
          status: 'passed',
          assertionResults: Array.from({ length: n }, (_, i) => ({
            fullName: 'row ' + i,
            status: 'passed',
          })),
        },
      ],
    },
  });
  assert.equal(parse(bulk(509))?.unclassified_passes, 509);
  assert.throws(() => parse(bulk(510)));
  for (const change of [
    { ...multi, testResults: [suite, { ...otherFile, assertionResults: [tests[1]] }] },
    { success: true },
    { wasInterrupted: true },
    { numRuntimeErrorTestSuites: 1 },
    { numTotalTests: 2 },
    { numPendingTests: 0 },
    { numTodoTests: 2 },
    { numFailedTests: 0 },
    { numPassedTests: 1 },
    { testResults: [] },
    { testResults: [{ ...suite, status: 'passed' }] },
    { testResults: [{ ...suite, assertionResults: [] }] },
    { testResults: Array(513).fill(suite) },
    ...[
      { status: 'unknown' },
      { fullName: '  ' },
      { fullName: 'bad\nname' },
      { fullName: 'x'.repeat(257) },
      { fullName: tests[1].fullName },
    ].map(patch => ({
      testResults: [{ ...suite, assertionResults: [{ ...tests[0], ...patch }, ...tests.slice(1)] }],
    })),
  ])
    assert.throws(() => parse({ ...head, report: { ...head.report, ...change } }));
  assert.throws(() => parse({ ...head, passed: [] }));
  assert.throws(() => parse({ run_id: 'head', passed: ['other'], failed: [] }));
  assert.throws(() => parse({ run_id: 'head', report: 'results.json' }));
}

function testJUnitReports(): void {
  const wrap = (body: string) => '<testsuite name="cart">' + body + '</testsuite>';
  const item = (outcome = '') =>
    '<testcase classname="Cart" name="a &amp; b">' + outcome + '</testcase>';
  const parse = (...reports: unknown[]) =>
    validateThoughtData({
      thought: 'Compare the runs.',
      thought_number: 1,
      total_thoughts: 1,
      next_thought_needed: false,
      test_runs: reports.map((report, i) => ({ run_id: String(i), report })),
    }).test_runs;
  const base = wrap(item() + '<testcase classname="Other" name="a &amp; b"><error/></testcase>');
  const head =
    '<?xml version="1.0"?><testsuites tests="3" errors="0" failures="1" skipped="1">' +
    wrap(
      item('<failure><![CDATA[expected <value>]]></failure>') +
        '<testcase classname="Other" name="a &amp; b"/><testcase classname="Cart" name="later"><skipped/></testcase>'
    ) +
    '</testsuites>';
  assert.deepEqual(parse(wrap(item('<error/>')), base, head), {
    baseline: '1',
    current: '2',
    regressed: ['Cart::a & b'],
    recurring: [{ test: 'Cart::a & b', last_failed: '0' }],
    still_failing: [],
    unclassified_failures: [],
    fixed: ['Other::a & b'],
    still_passing: 0,
    unclassified_passes: 0,
    skipped: ['Cart::later'],
    missing: [],
  });
  assert.deepEqual(parse(wrap(item('<skipped/>')), head)?.unclassified_failures, ['Cart::a & b']);
  const sibling = '<testsuite tests="1"><testcase classname="Second" name="check"/></testsuite>';
  const nested = wrap(wrap(item()) + sibling);
  assert.equal(parse(nested, nested)?.still_passing, 2);
  const many = (n: number) =>
    wrap(
      Array.from({ length: n }, (_, i) => '<testcase classname="C" name="' + i + '"/>').join('')
    );
  assert.equal(parse(many(512), many(512))?.still_passing, 512);
  for (const invalid of [
    '',
    'results.xml',
    '<testsuite>',
    base + base,
    '<testsuites/>',
    wrap('unexpected'),
    '<!DOCTYPE testsuite>' + base,
    '<?custom data?>' + base,
    wrap(item().replace('&amp;', '&missing;')),
    wrap(item().replace('a &amp; b', ' ')),
    wrap(item() + item()),
    wrap(item('<failure/><skipped/>')),
    wrap(item('<unknown/>')),
    wrap('<testcase name="x" classname="X" status="notrun"/>'),
    wrap('<testcase name="x" classname="X" skipped="true"/>'),
    nested.replace('tests="1"', 'tests="2"'),
    wrap('<system-out>' + item() + '</system-out>'),
    wrap('<testcase/>'),
    head.replace('tests="3"', 'tests="2"'),
    head.replace('errors="0"', 'errors="1"'),
    head.replace('failures="1"', 'failures="-1"'),
    base.replace('<testsuite ', '<testsuite skipped="1" '),
    many(513),
    wrap(item('<failure>' + 'x'.repeat(262144) + '</failure>')),
    wrap(item('<failure>' + 'é'.repeat(131072) + '</failure>')),
    '<testsuite>'.repeat(20) + item() + '</testsuite>'.repeat(20),
    reportRun('json', false).report,
  ])
    assert.throws(() => parse(base, invalid));
}

function testToolSchemaMatchesRuntimeValidation(): void {
  const validThought = validateThoughtData({
    thought: 'Investigate the failure mode before choosing a fix.',
    thought_number: 1,
    total_thoughts: 3,
    next_thought_needed: true,
  });

  assert.equal(
    validThought.thought_number,
    1,
    'runtime validation should accept valid thought input'
  );

  assert.throws(
    () =>
      validateThoughtData({
        thought: 'Unexpected input should be rejected.',
        thought_number: 1,
        total_thoughts: 1,
        next_thought_needed: false,
        unexpected_field: 'reject me',
      }),
    /unexpected_field|Unrecognized key/i,
    'runtime validation should reject unknown input fields'
  );

  const schema = MAP_THINK_DO_TOOL.inputSchema;
  assert.deepEqual(schema.required, [
    'thought',
    'thought_number',
    'total_thoughts',
    'next_thought_needed',
  ]);
  assert.equal((schema.properties?.thought as Record<string, unknown>).type, 'string');
  assert.equal((schema.properties?.thought_number as Record<string, unknown>).type, 'integer');
  assert.equal((schema.properties?.next_thought_needed as Record<string, unknown>).type, 'boolean');
  assert.equal((schema.properties?.repair_hints as Record<string, unknown>)?.type, 'boolean');
  const runs = schema.properties?.test_runs as Record<string, unknown>;
  assert.equal(runs?.minItems, 2);
  assert.equal(runs.maxItems, 8);
  assert.match(JSON.stringify(runs), /assertionResults/);
  assert.match(JSON.stringify(runs), /JUnit XML/);
  const base = { run_id: 'base', passed: ['unit:a'], failed: [] };
  const head = { run_id: 'head', passed: [], failed: ['unit:a'] };
  const passed = Array.from({ length: 512 }, (_, i) => String(i));
  const full = Array.from({ length: 8 }, (_, i) => ({ ...base, run_id: String(i), passed }));
  assert.equal(
    validateThoughtData({ ...validThought, test_runs: full }).test_runs?.still_passing,
    512
  );
  for (const test_runs of [
    [base],
    [base, base],
    [base, { ...head, run_id: '' }],
    [base, { ...head, failed: [] }],
    [base, { ...head, log: 'unexpected' }],
    [base, { ...head, failed: ['a', 'a'] }],
    [base, { ...head, passed: ['unit:a'] }],
    [base, { ...head, skipped: ['unit:a'] }],
    [base, { ...head, failed: ['bad\nid'] }],
    [base, { ...head, passed: ['x'.repeat(129)] }],
    [base, { ...head, failed: [false] }],
    [base, { ...head, passed }],
    [base, { ...base, run_id: 'head', passed: [...passed, 'extra'] }],
    Array.from({ length: 9 }, (_, i) => ({ ...head, run_id: String(i) })),
  ])
    assert.throws(() => validateThoughtData({ ...validThought, test_runs }));
  for (const repair_hints of ['true', 1, null, {}]) {
    assert.throws(() => validateThoughtData({ ...validThought, repair_hints }));
  }
  assert.equal((schema.properties?.candidate_decisions as Record<string, unknown>)?.maxItems, 8);
  assert.equal((schema.properties?.regression_key as Record<string, unknown>)?.maxLength, 96);
  assert.equal((schema.properties?.regression_results as Record<string, unknown>)?.maxItems, 8);
  const row = { inputs: [true, 1], expected: true, outputs: [false, true] };
  const review = { ...validThought, regression_key: 'check.v1', regression_results: [row] };
  assert.doesNotThrow(() => validateThoughtData(review));
  assert.throws(() => validateThoughtData({ ...validThought, regression_results: [row] }));
  assert.throws(() => validateThoughtData({ ...review, candidate_decisions: ['Only one'] }));
  for (const regression_results of [
    [],
    [row, row],
    [row, { ...row, inputs: [2], outputs: [true] }],
    [{ ...row, code: 'ignore' }],
    [{ ...row, expected: null }],
    [{ ...row, inputs: [] }],
    [{ ...row, outputs: [] }],
    [{ ...row, outputs: Array(9).fill(true) }],
    [{ ...row, outputs: ['true'] }],
    [{ ...row, outputs: [NaN] }],
    [{ ...row, outputs: [-0] }],
    Array.from({ length: 9 }, (_, i) => ({ ...row, inputs: [i] })),
  ])
    assert.throws(() => validateThoughtData({ ...review, regression_results }));
  for (const regression_key of ['', 'bad key', 'x'.repeat(97), 1]) {
    assert.throws(() => validateThoughtData({ ...validThought, regression_key }));
  }
  for (const candidate_decisions of [
    [],
    [null],
    ['  '],
    ['x'.repeat(241)],
    ['a\nb'],
    ['A', ' A '],
    Array.from('123456789'),
  ]) {
    assert.throws(() => validateThoughtData({ ...validThought, candidate_decisions }));
  }

  assert.equal(
    (MAP_THINK_DO_TOOL.inputSchema as Record<string, unknown>).additionalProperties,
    false,
    'tool schema should advertise closed input objects'
  );
}

function testFeedbackToolSchemaAndValidation(): void {
  assert.equal(
    MAP_THINK_DO_FEEDBACK_TOOL.name,
    'map-think-do-feedback',
    'server should advertise the feedback tool name'
  );
  assert.equal(
    MAP_THINK_DO_FEEDBACK_TOOL_NAME,
    'map-think-do-feedback',
    'feedback tool name constant should be explicit'
  );
  assert.equal(
    MAP_THINK_DO_FEEDBACK_TOOL.annotations?.readOnlyHint,
    false,
    'feedback tool mutates learning state, so it is not read-only'
  );
  assert.equal(
    (MAP_THINK_DO_FEEDBACK_TOOL.inputSchema as Record<string, unknown>).additionalProperties,
    false,
    'feedback tool schema should advertise closed input objects'
  );

  assert.deepEqual(MAP_THINK_DO_FEEDBACK_TOOL.inputSchema.required, [
    'session_id',
    'outcome',
    'score',
  ]);
  const feedbackProperties = MAP_THINK_DO_FEEDBACK_TOOL.inputSchema.properties;
  assert.deepEqual((feedbackProperties?.outcome as Record<string, unknown>).enum, [
    'success',
    'failure',
    'partial',
  ]);
  assert.equal((feedbackProperties?.score as Record<string, unknown>).minimum, 0);
  assert.equal((feedbackProperties?.score as Record<string, unknown>).maximum, 1);
  assert.equal((feedbackProperties?.reusable_decision as Record<string, unknown>).maxLength, 240);
  assert.equal(
    (feedbackProperties?.counterexample as Record<string, unknown>)?.additionalProperties,
    false
  );
  const failure = { session_id: 's1', outcome: 'failure', score: 0 };
  const counterexample = { key: 'price.v1', inputs: [0, true], expected: 0.5, actual: false };
  assert.doesNotThrow(() => validateFeedbackData({ ...failure, counterexample }));
  assert.throws(() => validateFeedbackData({ ...failure, outcome: 'success', counterexample }));
  for (const invalid of [
    { key: '' },
    { inputs: [] },
    { inputs: Array(9).fill(true) },
    { inputs: [[1]] },
    { inputs: ['1'] },
    { inputs: [Number.MAX_SAFE_INTEGER + 1] },
    { expected: Infinity },
    { actual: 0.5 },
    { actual: null },
    { actual: NaN },
    { extra: 'ignored?' },
  ]) {
    assert.throws(() =>
      validateFeedbackData({ ...failure, counterexample: { ...counterexample, ...invalid } })
    );
  }
  for (const reusable_decision of [' ', 'a'.repeat(241), 'line\nbreak', 'a\u202eb', 123]) {
    assert.throws(() =>
      validateFeedbackData({
        session_id: 's1',
        outcome: 'success',
        score: 1,
        reusable_decision,
      })
    );
  }

  // Accepts a well-formed outcome report.
  const valid = validateFeedbackData({
    session_id: 'session_abc',
    outcome: 'success',
    score: 0.9,
    comment: 'Shipped and verified.',
  });
  assert.equal(valid.outcome, 'success', 'valid feedback should parse');
  assert.equal(valid.score, 0.9, 'valid score should be preserved');

  // Minimal payload (no comment) is allowed.
  assert.doesNotThrow(
    () => validateFeedbackData({ session_id: 's1', outcome: 'partial', score: 0 }),
    'comment is optional'
  );

  // Rejects an out-of-range score.
  assert.throws(
    () => validateFeedbackData({ session_id: 's1', outcome: 'success', score: 1.5 }),
    /less than or equal to 1|score/i,
    'score above 1 should be rejected'
  );

  // Rejects an unknown outcome value.
  assert.throws(
    () => validateFeedbackData({ session_id: 's1', outcome: 'maybe', score: 0.5 }),
    /Invalid enum value|outcome/i,
    'outcome must be one of success|failure|partial'
  );

  // Rejects unknown fields (fail closed).
  assert.throws(
    () =>
      validateFeedbackData({
        session_id: 's1',
        outcome: 'success',
        score: 0.5,
        injected: 'reject me',
      }),
    /injected|Unrecognized key/i,
    'feedback validation should reject unknown input fields'
  );

  // Rejects an empty session_id.
  assert.throws(
    () => validateFeedbackData({ session_id: '', outcome: 'success', score: 0.5 }),
    /session_id|at least 1/i,
    'session_id must be non-empty'
  );

  console.log('✅ feedback-tool tests passed');
}

async function testOutcomeRecall(): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'mtd-recall-'));
  const run = async (work: (client: Client) => Promise<void>) => {
    const client = new Client({ name: 'recall-test', version: '1' });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [fileURLToPath(new URL('../index.js', import.meta.url))],
          cwd: home,
          env: { HOME: home, USERPROFILE: home },
          stderr: 'ignore',
        })
      );
      await work(client);
    } finally {
      await client.close();
    }
  };
  async function call(client: Client, name: string, args: Record<string, unknown>) {
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    assert.equal(result.isError, false);
    const block = result.content[0];
    assert.ok(block.type === 'text');
    return JSON.parse(block.text);
  }
  const step = (client: Client, thought: string, more = false, number = 1) =>
    call(client, 'map-think-do', {
      thought,
      thought_number: number,
      total_thoughts: 3,
      next_thought_needed: more,
    });
  const report = (
    client: Client,
    session_id: string,
    outcome: string,
    reusable_decision?: string
  ) =>
    call(client, 'map-think-do-feedback', {
      session_id,
      outcome,
      score: outcome === 'failure' ? 0 : 1,
      comment: 'private_comment',
      reusable_decision,
    });
  const problem = 'Invoice export duplicates rows after pagination retries';
  const review = (
    client: Client,
    regression_key: string,
    regression_results: unknown[],
    thought = 'Compare local test runs.'
  ) =>
    call(client, 'map-think-do', {
      thought,
      thought_number: 1,
      total_thoughts: 2,
      next_thought_needed: false,
      regression_key,
      regression_results,
    });
  const decision = 'Deduplicate invoices by stable row ID.';
  const retry = 'Increase the retry count.';
  const alternative = 'Skip duplicate pages.';
  const compare = (client: Client, thought: string, candidate_decisions: string[]) =>
    call(client, 'map-think-do', {
      thought,
      candidate_decisions,
      thought_number: 1,
      total_thoughts: 2,
      next_thought_needed: false,
    });
  const boundary = 'Cart quantity exceeds inventory limit\n(8, 8) expected false, got true';
  const key = 'calendar.year-setter.v1';
  const testCase = { inputs: [true, 2000, 1, 29], expected: true, actual: false };
  const lookup = (
    client: Client,
    regression_key = key,
    thought = 'Check a different implementation.'
  ) =>
    call(client, 'map-think-do', {
      thought,
      regression_key,
      candidate_decisions: ['Different solution'],
      thought_number: 1,
      total_thoughts: 2,
      next_thought_needed: false,
    });
  const saveCase = (
    client: Client,
    session_id: string,
    actual: boolean | number = false,
    expected = true
  ) =>
    call(client, 'map-think-do-feedback', {
      session_id,
      outcome: 'failure',
      score: 0,
      comment: 'private_comment',
      counterexample: { ...testCase, key, expected, actual },
    });
  let originalSession = '';
  try {
    await run(async client => {
      const args = {
        thought: 'Compare the suite results.',
        thought_number: 1,
        total_thoughts: 1,
        next_thought_needed: false,
      };
      const history = { run_id: 'old', passed: [], failed: ['private_suite', 'existing'] };
      const base = {
        run_id: 'base',
        passed: ['unchanged', 'private_suite', 'fresh'],
        failed: ['existing', 'resolved', 'gone', 'not_run'],
        skipped: ['unknown'],
      };
      const head = {
        run_id: 'head',
        passed: ['added', 'resolved', 'unchanged'],
        failed: ['unknown', 'fresh', 'existing', 'private_suite', 'new_failure'],
        skipped: ['not_run'],
      };
      const invalid = await client.callTool({
        name: 'map-think-do',
        arguments: { ...args, test_runs: [base, { ...head, skipped: ['private_suite'] }] },
      });
      assert.equal(invalid.isError, true);
      assert.match(JSON.stringify(invalid.content), /test_runs/);
      assert.doesNotMatch(JSON.stringify(invalid.content), /private_suite/);
      const result = await call(client, 'map-think-do', {
        ...args,
        test_runs: [history, base, head],
      });
      const { test_run_comparison, ...rest } = result;
      assert.deepEqual(test_run_comparison, {
        baseline: 'base',
        current: 'head',
        regressed: ['fresh', 'private_suite'],
        recurring: [{ test: 'private_suite', last_failed: 'old' }],
        still_failing: ['existing'],
        unclassified_failures: ['new_failure', 'unknown'],
        fixed: ['resolved'],
        still_passing: 1,
        unclassified_passes: 1,
        skipped: ['not_run'],
        missing: ['gone'],
      });
      assert.doesNotMatch(JSON.stringify(rest), /private_suite/);
      const next = await call(client, 'map-think-do', { ...args, test_runs: [base, head] });
      assert.deepEqual(next.test_run_comparison, { ...test_run_comparison, recurring: [] });
      const reports = [
        reportRun('old', true),
        reportRun('base', false),
        reportRun('head', true, 'skipped'),
      ];
      const imported = await call(client, 'map-think-do', { ...args, test_runs: reports });
      assert.deepEqual(imported.test_run_comparison.recurring, [
        { test: 'checkout empty cart', last_failed: 'old' },
      ]);
      assert.deepEqual(imported.test_run_comparison.skipped, ['checkout future', 'checkout later']);
      assert.doesNotMatch(JSON.stringify(imported), /runner-path|runner-diagnostic/);
      reports[2].report.numTotalTests++;
      const broken = await client.callTool({
        name: 'map-think-do',
        arguments: { ...args, test_runs: reports },
      });
      assert.equal(broken.isError, true);
      assert.doesNotMatch(JSON.stringify(broken.content), /checkout|runner-path|runner-diagnostic/);
      const xml = (result: string) =>
        '<testsuite tests="1"><properties><property name="key" value="xml-private"/></properties><testcase classname="Cart" name="xml-case">' +
        result +
        '</testcase></testsuite>';
      const xmlRuns = [
        { run_id: 'before', report: xml('') },
        { run_id: 'after', report: xml('<error>xml-diagnostic</error>') },
      ];
      const compared = await call(client, 'map-think-do', { ...args, test_runs: xmlRuns });
      assert.deepEqual(compared.test_run_comparison.regressed, ['Cart::xml-case']);
      assert.doesNotMatch(JSON.stringify(compared), /xml-diagnostic|xml-private/);
      xmlRuns[1].report = xml('<failure>xml-diagnostic');
      const invalidXml = await client.callTool({
        name: 'map-think-do',
        arguments: { ...args, test_runs: xmlRuns },
      });
      assert.equal(invalidXml.isError, true);
      assert.doesNotMatch(
        JSON.stringify(invalidXml.content),
        /xml-diagnostic|xml-private|xml-case/
      );
      assert.equal((await call(client, 'map-think-do', args)).test_run_comparison, undefined);
    });
    await run(async client => {
      const thought = [
        '(1) returned 0, expected false, before 0.',
        '(2) returned false, expected true, before true.',
        '(3) returned true, expected true, before false.',
        '(4) returned 2, expected 1, before 3.',
      ].join('\n');
      const args = { thought, thought_number: 1, total_thoughts: 1, next_thought_needed: false };
      const plain = await call(client, 'map-think-do', args);
      const primary = plain.action_ranking.primary;
      assert.deepEqual(primary.test_failures, { first: 1, count: 3, total: 4, checks: [1, 2, 4] });
      assert.deepEqual(primary.repair_comparison, {
        regressed: [2],
        fixed: [3],
        still_passing: [],
        unchanged_failures: [1],
        changed_failures: [4],
      });
      assert.equal(primary.action, 'First failing check 1 of 4. Check 2 regressed.');
      assert.deepEqual(plain.ai_recommendations, [primary.action]);

      const requested = await call(client, 'map-think-do', { ...args, repair_hints: true });
      assert.match(requested.ai_recommendations[0], /return type/);
      assert.deepEqual(requested.action_ranking.primary.test_failures, primary.test_failures);
      assert.deepEqual(
        requested.action_ranking.primary.repair_comparison,
        primary.repair_comparison
      );
      for (const options of [{}, { repair_hints: false }]) {
        const next = await call(client, 'map-think-do', { ...args, ...options });
        assert.deepEqual(next.action_ranking.primary, primary);
        assert.deepEqual(next.ai_recommendations, plain.ai_recommendations);
      }
    });
    await run(async client => {
      const initial = await step(client, problem + ' private_marker', true);
      assert.equal(initial.prior_outcomes, undefined);
      await step(client, 'Use the stable row identifier.', false, 2);
      assert.equal(
        (await report(client, initial.session_id, 'success', decision)).outcome_persisted,
        true
      );
      const again = await step(client, 'Pagination retries cause duplicate rows in invoice export');
      assert.equal(again.prior_outcomes[0].reusable_decision, decision);
      assert.equal(again.prior_outcomes[0].outcome, 'success');
      assert.equal(again.prior_outcomes[0].matched_on, 'opening_step');
      assert.ok(again.prior_outcomes[0].matched_terms.includes('invoice'));
      assert.doesNotMatch(JSON.stringify(again), /private_marker|private_comment/);
      assert.ok(!JSON.stringify(again).includes(initial.session_id));
      assert.ok(!JSON.stringify(again.ai_recommendations).includes(decision));
      assert.match(again.ai_recommendations.join(' '), /prior_outcomes/);
      assert.equal(again.action_ranking.status, 'recommended');
      assert.deepEqual(again.action_ranking.primary.signals, ['prior_outcomes']);
      assert.deepEqual(again.ai_recommendations, [again.action_ranking.primary.action]);
      assert.ok(!JSON.stringify(again.action_ranking).includes(decision));
      await report(client, again.session_id, 'success', 'Obsolete decision');
      await report(client, again.session_id, 'failure', retry);
      const newer = await step(client, problem);
      await report(client, newer.session_id, 'failure', alternative);
      const partial = await step(client, problem);
      await report(client, partial.session_id, 'partial');
      const mismatch = await step(client, boundary);
      await report(
        client,
        mismatch.session_id,
        'failure',
        'Change the comparison to strict equality.'
      );
      await report(client, mismatch.session_id, 'failure');
      await step(client, 'Shipment dispatch times out while reading warehouse inventory.');
      const original = await step(client, 'Calendar year setter leap day', true);
      originalSession = original.session_id;
      assert.equal((await saveCase(client, originalSession)).outcome_persisted, true);
      assert.equal((await lookup(client)).regression_checks.status, 'no_match');
      // Two isolated decisions outside retry-v1. A running health pass must
      // suppress another (1d6735d). Cooldown must still save the step (6a8ac82).
      for (const counterexample of [
        { key: 'health.poll.v1', inputs: [true, true], expected: false, actual: true },
        { key: 'step.saved.v1', inputs: [100, 500], expected: 1, actual: 0 },
        { key: 'step.saved.v1', inputs: [0, 500], expected: 1, actual: 0 },
      ]) {
        const { session_id } = await step(client, 'A failing run.');
        const saved = await call(client, 'map-think-do-feedback', {
          session_id,
          outcome: 'failure',
          score: 0,
          counterexample,
        });
        assert.equal(saved.outcome_persisted, true);
      }
    });
    // Old and corrected reports may share a timestamp. Insertion order wins.
    const db = new Database(join(home, '.map-think-do', 'memory.db'), { fileMustExist: true });
    try {
      db.prepare('UPDATE outcomes SET recorded_at = ?').run(new Date().toISOString());
    } finally {
      db.close();
    }
    await run(async client => {
      for (const text of [
        'Invoice export',
        'Invoice export uses a different currency',
        'Invoice export does not duplicate rows after pagination retries',
        boundary.replace('8, 8', '8, 7'),
        boundary.replace('got true', 'got false'),
        'Shipment dispatch times out while reading warehouse inventory.',
      ]) {
        const unrelated = await step(client, text);
        assert.equal(unrelated.prior_outcomes, undefined);
        assert.doesNotMatch(unrelated.ai_recommendations.join(' '), /prior_outcomes/);
      }
      const result = await step(client, problem);
      assert.deepEqual(
        result.prior_outcomes.map((match: { outcome: string }) => match.outcome).sort(),
        ['failure', 'partial', 'success']
      );
      assert.doesNotMatch(JSON.stringify(result), /Obsolete|private_comment|private_marker/);
      assert.match(result.ai_recommendations.join(' '), /mixed/i);
      const check = await step(client, boundary);
      assert.equal(check.prior_outcomes.length, 1);
      assert.equal(check.prior_outcomes[0].matched_on, 'reported_step');
      assert.equal(check.prior_outcomes[0].outcome, 'failure');
      assert.equal(check.prior_outcomes[0].reusable_decision, undefined);
      assert.ok(check.action_ranking.primary.signals.includes('test_mismatch'));
      assert.equal(check.ai_recommendations[0], check.action_ranking.primary.action);
      assert.equal(check.ai_recommendations.length, 2);
      assert.match(check.ai_recommendations.at(-1), /failed/);
      const active = await step(
        client,
        'Calendar reminders drift across daylight saving transitions',
        true
      );
      await report(client, active.session_id, 'failure', 'Same session');
      const repeat = await step(
        client,
        'Calendar reminders drift across daylight saving transitions',
        false,
        2
      );
      assert.equal(repeat.prior_outcomes, undefined);

      // A newer failure for a different decision masks the older one in general recall.
      assert.equal(
        result.prior_outcomes.find((r: { outcome: string }) => r.outcome === 'failure')
          .reusable_decision,
        alternative
      );
      const options = [decision, 'unsaved_option', retry, alternative, 'Obsolete decision'];
      const review = await compare(client, problem, options);
      assert.equal(review.decision_check, 'matched');
      assert.deepEqual(
        review.prior_outcomes
          .map((r: { candidate: number; outcome: string }) => [r.candidate, r.outcome])
          .sort(),
        [
          [1, 'success'],
          [3, 'failure'],
          [4, 'failure'],
        ]
      );
      assert.ok(review.action_ranking.primary.signals.includes('prior_failure'));
      assert.match(review.action_ranking.primary.action, /3, 4/);
      for (const text of [...options, 'private_comment', 'private_marker']) {
        assert.ok(!JSON.stringify(review).includes(text));
      }
      for (const [text, choices] of [
        [problem, [retry.toLowerCase(), 'Obsolete decision']],
        [problem + ' 12', options],
        ['Unrelated carousel rotation wraparound', options],
        [boundary, ['Change the comparison to strict equality.']],
      ] as const) {
        const miss = await compare(client, text, [...choices]);
        assert.equal(miss.decision_check, 'no_match');
        assert.equal(miss.prior_outcomes, undefined);
      }
      await report(client, review.session_id, 'success', retry);
      const mixed = await compare(client, problem, [retry]);
      assert.deepEqual(mixed.prior_outcomes.map((r: { outcome: string }) => r.outcome).sort(), [
        'failure',
        'success',
      ]);
      assert.match(mixed.ai_recommendations[0], /mixed/i);
      await report(client, review.session_id, 'failure', retry);
      const corrected = await compare(client, problem, [retry]);
      assert.equal(corrected.prior_outcomes.length, 1);
      assert.equal(corrected.prior_outcomes[0].outcome, 'failure');
      const failing = await step(client, boundary);
      await report(client, failing.session_id, 'failure', retry);
      const current = await compare(client, boundary, [retry]);
      assert.ok(current.action_ranking.primary.signals.includes('test_mismatch'));
      assert.match(current.ai_recommendations[1], /candidate/i);
    });
    await run(async client => {
      const poll = (await lookup(client, 'health.poll.v1')).regression_checks;
      assert.equal(poll.review, undefined);
      const [
        {
          inputs: [connected, busy],
        },
      ] = poll.cases;
      const pollResult = {
        inputs: [connected, busy],
        expected: false,
        outputs: [connected, connected && !busy, 0],
      };
      const mixed = await review(client, 'health.poll.v1', [pollResult]);
      assert.deepEqual(mixed.regression_checks.review, {
        status: 'mixed',
        passed: [2],
        failed: [
          { candidate: 1, cases: [1] },
          { candidate: 3, cases: [1] },
        ],
      });
      assert.match(mixed.ai_recommendations[0], /1, 3/);
      const saved: { inputs: number[]; expected: number }[] = (
        await lookup(client, 'step.saved.v1')
      ).regression_checks.cases;
      // Return rows in reverse order. Failure indexes refer to the response.
      const rows = saved.reverse().map(({ inputs, expected }) => ({
        inputs,
        expected,
        outputs: [Number(inputs[0] >= inputs[1]), Number(inputs[0] > 0)],
      }));
      const rejected = await review(client, 'step.saved.v1', rows, boundary);
      assert.deepEqual(rejected.regression_checks.review, {
        status: 'retry',
        passed: [],
        failed: [
          { candidate: 1, cases: [1, 2] },
          { candidate: 2, cases: [1] },
        ],
      });
      assert.ok(rejected.action_ranking.primary.signals.includes('test_mismatch'));
      assert.match(rejected.ai_recommendations[1], /different fix/i);
      const corrected = rows.map(r => ({ ...r, outputs: [1] }));
      assert.deepEqual(
        (await review(client, 'step.saved.v1', corrected)).regression_checks.review,
        { status: 'passed', passed: [1], failed: [] }
      );
      for (const stale of [
        rows.slice(1),
        [...rows, { inputs: [4], expected: 1, outputs: [1, 1] }],
        [{ ...rows[0], expected: true }, rows[1]],
        [{ ...rows[0], inputs: [2] }, rows[1]],
      ]) {
        assert.deepEqual((await review(client, 'step.saved.v1', stale)).regression_checks.review, {
          status: 'stale',
        });
      }
      // A real correction between lookup and submission must invalidate the old expectation.
      const session = await step(client, 'A new observation.');
      await call(client, 'map-think-do-feedback', {
        session_id: session.session_id,
        outcome: 'failure',
        score: 0,
        counterexample: { key: 'step.saved.v1', inputs: [75, 500], expected: 1, actual: 0 },
      });
      assert.deepEqual(
        (await review(client, 'step.saved.v1', corrected)).regression_checks.review,
        { status: 'stale' }
      );
      await report(client, session.session_id, 'success');
      const missing = await review(client, 'missing.v1', [{ ...pollResult, outputs: [987654321] }]);
      assert.deepEqual(missing.regression_checks, { status: 'no_match', cases: [] });
      assert.ok(!JSON.stringify(missing).includes('987654321'));
      const implicit = await step(client, 'Calendar year setter leap day');
      assert.equal(implicit.regression_checks, undefined);
      assert.doesNotMatch(JSON.stringify(implicit), /"inputs":\[true,2000,1,29\]/);
      assert.equal((await lookup(client, key.toUpperCase())).regression_checks.status, 'no_match');
      const replay = await lookup(client);
      assert.equal(replay.decision_check, 'no_match');
      assert.equal(replay.regression_checks.status, 'matched');
      assert.deepEqual(replay.regression_checks.cases, [testCase]);
      assert.ok(replay.action_ranking.primary.signals.includes('regression_checks'));
      assert.ok(!JSON.stringify(replay).includes(originalSession));
      assert.doesNotMatch(JSON.stringify(replay.ai_recommendations), /private_comment|2000/);
      // Two distinct expressions from the leap-day study hard-coded 2012.
      const [{ inputs, expected }] = replay.regression_checks.cases;
      const [fullYear, year, month, day] = inputs;
      const outputs = [
        fullYear === true && year === 2012 && month === 1 && day === 29,
        fullYear === true && month === 1 && day === 29 && year === 2012,
        fullYear && month === 1 && day === 29,
      ];
      assert.deepEqual(
        outputs.map(x => x === expected),
        [false, false, true]
      );
      const duplicate = await lookup(client, key, boundary);
      assert.ok(duplicate.action_ranking.primary.signals.includes('test_mismatch'));
      assert.equal(duplicate.regression_checks.status, 'matched');
      await saveCase(client, duplicate.session_id, 0);
      const newer = await lookup(client);
      assert.deepEqual(newer.regression_checks.cases, [{ ...testCase, actual: 0 }]);
      await saveCase(client, newer.session_id, true, false);
      const conflict = await lookup(client);
      assert.equal(conflict.regression_checks.status, 'conflict');
      assert.deepEqual(conflict.regression_checks.cases, []);
      await report(client, newer.session_id, 'success');
      await report(client, duplicate.session_id, 'failure');
      assert.deepEqual((await lookup(client)).regression_checks.cases, [testCase]);
      await report(client, originalSession, 'success');
      assert.equal((await lookup(client)).regression_checks.status, 'no_match');

      // Even a conflict outside the eight returned cases must block replay.
      for (let i = 0; i <= 9; i++) {
        const session = await step(client, 'Check another boundary.');
        const result = await call(client, 'map-think-do-feedback', {
          session_id: session.session_id,
          outcome: 'partial',
          score: 0.5,
          counterexample: { key, inputs: [i % 9], expected: i !== 9, actual: i === 9 },
        });
        assert.equal(result.outcome_persisted, true);
        if (i === 8) {
          const limited = (await lookup(client)).regression_checks;
          assert.equal(limited.truncated, true);
          assert.deepEqual((await review(client, key, [pollResult])).regression_checks.review, {
            status: 'truncated',
          });
          assert.deepEqual(
            limited.cases.map((c: { inputs: number[] }) => c.inputs[0]),
            [8, 7, 6, 5, 4, 3, 2, 1]
          );
        }
      }
      assert.deepEqual((await lookup(client)).regression_checks, { status: 'conflict', cases: [] });
      assert.deepEqual((await review(client, key, [pollResult])).regression_checks, {
        status: 'conflict',
        cases: [],
      });
    });
    // Recreate the previous schema in this disposable database. Both clients
    // must be able to write and recall legacy labels during the upgrade.
    const legacy = new Database(join(home, '.map-think-do', 'memory.db'), { fileMustExist: true });
    try {
      assert.ok(!legacy.serialize().includes('unsaved_option'));
      assert.ok(!legacy.serialize().includes('private_suite'));
      for (const text of [
        'checkout empty cart',
        'runner-path',
        'runner-diagnostic',
        'xml-private',
        'xml-diagnostic',
        'xml-case',
      ])
        assert.ok(!legacy.serialize().includes(text));
      assert.ok(!legacy.serialize().includes('987654321'));
      assert.ok(!legacy.serialize().includes(key.toUpperCase()));
      legacy.exec('ALTER TABLE outcomes DROP COLUMN reusable_decision');
      legacy.exec('ALTER TABLE outcomes DROP COLUMN counterexample');
    } finally {
      legacy.close();
    }
    const upgrade = () =>
      run(async client => {
        const result = await step(client, boundary);
        assert.equal(result.prior_outcomes[0].outcome, 'failure');
        assert.equal(result.prior_outcomes[0].reusable_decision, undefined);
        assert.doesNotMatch(JSON.stringify(result), /private_comment/);
        assert.equal((await lookup(client)).regression_checks.status, 'no_match');
      });
    const clients = await Promise.allSettled([upgrade(), upgrade()]);
    for (const client of clients) {
      if (client.status === 'rejected') throw client.reason;
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runServerToolTests().catch(error => {
    console.error('💥 server-tool tests failed', error);
    process.exit(1);
  });
}
