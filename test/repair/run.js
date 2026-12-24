import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import ts from 'typescript';
import { cases } from './cases.js';

const attempts = 3;
const repetitions = 2;
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const hash = text => createHash('sha256').update(text).digest('hex');

// Parse one expression and construct a pure function from a closed set of
// operations. Model text is never executed or passed to a shell as code.
const binary = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '<': (a, b) => a < b,
  '>': (a, b) => a > b,
  '<=': (a, b) => a <= b,
  '>=': (a, b) => a >= b,
  '===': (a, b) => a === b,
  '!==': (a, b) => a !== b,
  '&&': (a, b) => a && b,
  '||': (a, b) => a || b,
};
const math = ['abs', 'floor', 'ceil', 'round', 'min', 'max', 'sign', 'trunc'];

function parse(text, args) {
  if (
    typeof text !== 'string' ||
    text.length > 384 ||
    !/^[a-zA-Z0-9_ .()+*/%?:<>=!&|,-]+$/.test(text) ||
    text.includes('//') ||
    text.includes('/*')
  )
    return null;
  const src = ts.createSourceFile('patch.js', '(' + text + ')', ts.ScriptTarget.ES2022);
  const statement = src.statements[0];
  if (
    src.parseDiagnostics.length ||
    src.statements.length !== 1 ||
    !ts.isExpressionStatement(statement)
  )
    return null;

  function build(node, depth = 0) {
    if (depth > 32) return null;
    const child = n => build(n, depth + 1);
    if (ts.isParenthesizedExpression(node)) return child(node.expression);
    if (ts.isNumericLiteral(node) && /^(0|[1-9]\d*)(\.\d+)?$/.test(node.getText(src))) {
      const value = Number(node.text);
      return Number.isFinite(value) ? () => value : null;
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword) return () => true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return () => false;
    if (ts.isIdentifier(node) && args.includes(node.text)) {
      const i = args.indexOf(node.text);
      return xs => xs[i];
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText(src);
      const a = child(node.left),
        b = child(node.right);
      if (a && b && Object.hasOwn(binary, op)) return xs => binary[op](a(xs), b(xs));
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const f = child(node.operand);
      if (f && node.operator === ts.SyntaxKind.MinusToken) return xs => -f(xs);
      if (f && node.operator === ts.SyntaxKind.ExclamationToken) return xs => !f(xs);
    }
    if (ts.isConditionalExpression(node)) {
      const a = child(node.condition),
        b = child(node.whenTrue),
        c = child(node.whenFalse);
      if (a && b && c) return xs => (a(xs) ? b(xs) : c(xs));
    }
    if (ts.isCallExpression(node) && !node.typeArguments && !node.questionDotToken) {
      const name = math.find(k => node.expression.getText(src) === 'Math.' + k);
      const params = node.arguments.map(child);
      if (name && params.every(Boolean)) return xs => Math[name](...params.map(f => f(xs)));
    }
    return null;
  }
  return build(statement.expression);
}

const syntax = [
  'Submit only a replacement return expression on one line (max 384 characters).',
  'No return keyword, semicolon, comments, markdown, or explanation.',
  'Use only the given parameters, decimal numbers, booleans, parentheses, ternary, unary minus, !,',
  Object.keys(binary).join(' ') + ' and these Math methods: ' + math.join(', ') + '.',
].join(' ');
const system =
  'Fix the JavaScript function for its full specification, including edge cases. ' + syntax;

function publicTests(task, text) {
  const fn = parse(text, task.args);
  if (!fn) return { passed: false, feedback: 'Rejected expression. Follow the syntax rules.' };
  const checks = task.public.map(xs => {
    const actual = fn(xs),
      expected = task.oracle(...xs);
    return {
      ok: actual === expected,
      line: '(' + xs + ') expected ' + expected + ', got ' + actual,
    };
  });
  return {
    passed: checks.every(c => c.ok),
    feedback: text + '\n' + checks.map(c => c.line).join('\n'),
  };
}

function grade(task, patches) {
  assert.ok(Array.isArray(patches) && patches.length >= 1 && patches.length <= attempts);
  const seen = new Set([task.bug.replaceAll(' ', '')]);
  let duplicateTests = 0,
    invalid = 0,
    passed = false;
  for (const text of patches) {
    assert.ok(!passed, 'Unexpected attempt after passing public tests');
    if (text === null) {
      invalid++;
      continue;
    }
    assert.ok(parse(text, task.args));
    const key = text.replaceAll(' ', '');
    if (seen.has(key)) duplicateTests++;
    seen.add(key);
    passed = publicTests(task, text).passed;
  }
  assert.ok(passed || patches.length === attempts);
  const fn = parse(patches.at(-1), task.args);
  const failures = task.domain.filter(xs => !fn || fn(xs) !== task.oracle(...xs)).length;
  return { invalid, duplicateTests, failures, publicPass: passed, solved: failures === 0 };
}

async function withServer(work) {
  const home = await mkdtemp(join(tmpdir(), 'mtd-repair-'));
  const client = new Client({ name: 'repair-benchmark', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../../dist/index.js', import.meta.url))],
        cwd: home,
        env: { HOME: home, USERPROFILE: home },
        stderr: 'ignore',
      })
    );
    let session;
    return await work(async (thought, n) => {
      const result = await client.callTool({
        name: 'map-think-do',
        arguments: {
          thought,
          thought_number: n,
          total_thoughts: attempts + 1,
          next_thought_needed: true,
        },
      });
      assert.equal(result.isError, false);
      const data = JSON.parse(result.content[0].text);
      assert.ok(
        data.status === 'processed' &&
          data.thought_history_length === n &&
          data.thought_number === n
      );
      session ??= data.session_id;
      assert.ok(session && data.session_id === session);
      assert.ok(Array.isArray(data.ai_recommendations) && data.ai_recommendations.length);
      return data.ai_recommendations.join('\n');
    });
  } finally {
    try {
      await client.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}

function lms(args) {
  return execFileSync('lms', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
    maxBuffer: 65536,
    killSignal: 'SIGKILL',
  });
}

async function repair(task, propose, advise) {
  const patches = [];
  const history = [
    task.spec + '\nfunction fix(' + task.args + ') { return ' + task.bug + '; }\nPublic tests:',
  ];
  let result = publicTests(task, task.bug);
  let mcpCalls = 0;
  while (!result.passed && patches.length < attempts) {
    history.push(result.feedback);
    const context = history.join('\n');
    const prompt = advise
      ? context + '\nAdvisory notes:\n' + (await advise(context, ++mcpCalls))
      : context;
    const answer = propose(prompt);
    const text = parse(answer, task.args) ? answer : null;
    patches.push(text);
    result = publicTests(task, text);
  }
  return { patches, mcpCalls, ...grade(task, patches) };
}

function* schedule() {
  for (let round = 1; round <= repetitions; round++) {
    for (const [index, task] of cases.entries()) {
      const arms = ['plain', 'assisted'];
      if ((index + round) % 2 === 0) arms.reverse();
      for (const arm of arms) yield { task, round, arm };
    }
  }
}

function score(rows) {
  const plan = [...schedule()];
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, plan.length);
  for (const [i, { task, round, arm }] of plan.entries()) {
    const row = rows[i];
    const { wallMs, cpuUs, peakKiB, ...record } = row;
    assert.ok([wallMs, cpuUs, peakKiB].every(n => Number.isSafeInteger(n) && n >= 0));
    assert.deepEqual(record, {
      id: task.id,
      round,
      arm,
      patches: row.patches,
      mcpCalls: arm === 'plain' ? 0 : row.patches.length,
      ...grade(task, row.patches),
    });
  }
  const summary = {};
  for (const arm of ['plain', 'assisted']) {
    const group = rows.filter(r => r.arm === arm);
    const sum = f => group.reduce((n, r) => n + Number(f(r)), 0);
    summary[arm] = {
      trials: group.length,
      solved: sum(r => r.solved),
      publicPass: sum(r => r.publicPass),
      firstTry: sum(r => r.solved && r.patches.length === 1),
      submissions: sum(r => r.patches.length),
      invalid: sum(r => r.invalid),
      testCalls: sum(r => r.patches.length - r.invalid),
      duplicateTests: sum(r => r.duplicateTests),
      mcpCalls: sum(r => r.mcpCalls),
    };
  }
  const pairs = { both: 0, neither: 0, plainOnly: 0, assistedOnly: 0 };
  for (let i = 0; i < rows.length; i += 2) {
    const wins = rows.slice(i, i + 2).filter(r => r.solved);
    if (!wins.length) pairs.neither++;
    else if (wins.length === 2) pairs.both++;
    else pairs[wins[0].arm + 'Only']++;
  }
  return { ...summary, pairs };
}

async function main(args) {
  assert.equal(new Set(cases.map(t => t.id)).size, 12);
  for (const task of cases) {
    const broken = parse(task.bug, task.args);
    assert.ok(broken && !publicTests(task, task.bug).passed);
    const inputs = new Set(task.domain.map(xs => String(xs)));
    assert.ok(
      inputs.size === task.domain.length && task.public.every(xs => inputs.has(String(xs)))
    );
    assert.ok(task.domain.some(xs => broken(xs) === task.oracle(...xs)));
  }
  if (args.length === 1 && args[0] === '--smoke') {
    const task = cases[0];
    for (const bad of [
      'other',
      'Math.random()',
      'items;size',
      'items++',
      'x'.repeat(385),
      'Math.constructor(1)',
    ]) {
      assert.equal(parse(bad, task.args), null);
    }
    const answers = [task.bug, 'invalid', 'Math.max(1, Math.ceil(items / size))'];
    const result = await withServer(advise => repair(task, () => answers.shift(), advise));
    assert.ok(
      result.solved && result.duplicateTests === 1 && result.invalid === 1 && result.mcpCalls === 3
    );
    const partial = grade(task, ['Math.ceil(items / size)']);
    assert.ok(partial.publicPass && !partial.solved);
    assert.throws(() => score([]));
    return console.log('Repair benchmark smoke checks passed');
  }
  if (args.length === 1 && args[0] === '--verify') {
    const report = JSON.parse(read('./results.json'));
    assert.equal(report.status, 'COMPLETE');
    assert.equal(report.digest, hash(JSON.stringify(report.rows)));
    assert.equal(report.manifest, hash(read('./manifest.json')));
    const pinned = JSON.parse(read('./manifest.json'));
    // The review study imports this runner. Its manifest pins the current
    // scorer and the archived inputs. The original runner is at db15bdd.
    const replay = JSON.parse(read('./review-manifest.json'));
    assert.equal(replay.sources['run.js'], hash(read('./run.js')));
    assert.equal(replay.sources['results.json'], hash(read('./results.json')));
    assert.equal(pinned.sources['cases.js'], hash(read('./cases.js')));
    assert.equal(report.node, pinned.node);
    assert.ok(report.studyModel);
    assert.deepEqual(score(report.rows), report.summary);
    return console.log(JSON.stringify(report.summary, null, 2));
  }
  const model = args[1];
  if (
    args.length !== 2 ||
    args[0] !== '--model' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(model)
  ) {
    console.error('Usage: node test/repair/run.js --smoke | --verify | --model loaded-identifier');
    process.exitCode = 1;
    return;
  }
  const loaded = JSON.parse(lms(['ps', '--json'])).find(
    m => m.type === 'llm' && m.identifier === model
  );
  assert.ok(loaded, 'Load a local model first');
  const manifest = read('./manifest.json');
  const pinned = JSON.parse(manifest);
  const studyModel = loaded.path === pinned.model && loaded.contextLength === pinned.contextLength;
  const propose = prompt =>
    stripVTControlCharacters(
      lms(['chat', model, '--dont-fetch-catalog', '--reasoning', 'off', '-s', system, '-p', prompt])
    ).trim();
  const rows = [];
  const start = performance.now(),
    cpu = process.cpuUsage();
  for (const { task, round, arm } of schedule()) {
    const t = performance.now(),
      usage = process.cpuUsage();
    const solve = advise => repair(task, propose, advise);
    const result = arm === 'assisted' ? await withServer(solve) : await solve();
    const { user, system } = process.cpuUsage(usage);
    rows.push({
      id: task.id,
      round,
      arm,
      ...result,
      wallMs: Math.round(performance.now() - t),
      cpuUs: user + system,
      peakKiB: process.resourceUsage().maxRSS,
    });
    console.error('Trials completed', rows.length);
  }
  const summary = score(rows);
  console.log(
    JSON.stringify(
      {
        status: 'COMPLETE',
        manifest: hash(manifest),
        studyModel,
        node: process.version,
        wallMs: Math.round(performance.now() - start),
        runnerCpuUs: process.cpuUsage(cpu),
        runnerPeakKiB: process.resourceUsage().maxRSS,
        summary,
        digest: hash(JSON.stringify(rows)),
        rows,
      },
      null,
      2
    )
  );
}

export { grade, hash, lms, parse, publicTests, read, score, syntax, withServer };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    // Errors from child processes can include complete prompts.
    console.error('Repair benchmark failed', error.code ?? 'Check build and local model');
    process.exitCode = 1;
  });
}
