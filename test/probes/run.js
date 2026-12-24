import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cases as external } from '../external/cases.js';
import { cases as comparison } from '../comparison/cases.js';
import { hash, lms, parse, syntax } from '../repair/run.js';

// H9: more fully correct repairs with server probes and advice than with
// local boundary checks and the first counterexample alone. Tie/loss fails.
// Retrospective. Both clients know the finite input pool and can ask for
// reference outputs. No model sees any other withheld checks or scores.
const protocol = {
  run: 'probes-v1',
  budget: 8,
  attempts: 1,
  seed: null,
  reasoning: 'off',
  model: 'prism-ml/Ternary-Bonsai-2.5-27B-mlx-2bit',
  engine: 'omlx',
  contextLength: 16384,
  sourceHashes: {
    external: '996943b2b56acc0a4f94c135f72a403849c2bd0fba416f0e9782b745a0bd7c3e',
    comparison: 'c3c9c95170ec68365f2abc50d2e3769761b21cb76b96fc8f40161e659b268586',
  },
};
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const files = [
  'run.js',
  '../repair/run.js',
  '../repair/cases.js',
  '../comparison/cases.js',
  '../external/cases.js',
  '../../src/cognitive/test-result-hints.ts',
  '../../src/cognitive/cognitive-orchestrator.ts',
  '../../package-lock.json',
];
const pins = Object.fromEntries(files.map(f => [f, hash(read(f))]));
const system = 'Correct the return expression to satisfy the entire specification. ' + syntax;
const arms = ['local', 'mcp'];
const studies = { external, comparison };

function samples() {
  const selected = new Map();
  for (const [study, cases] of Object.entries(studies)) {
    const raw = read('../' + study + '/results.json');
    assert.equal(hash(raw), protocol.sourceHashes[study]);
    for (const [index, row] of JSON.parse(raw).rows.entries()) {
      if (!row.visible) continue;
      const task = cases.find(t => t.id === row.id);
      const key = [study, row.id, row.answer.replaceAll(' ', '')].join('/');
      if (selected.has(key)) continue;
      const fn = parse(row.answer, task.args);
      assert.ok(fn && task.visible.every(x => fn(x) === task.fixed(...x)));
      selected.set(key, { study, index, task, original: row.answer, fn });
    }
  }
  assert.equal(selected.size, 37);
  return [...selected.values()];
}

async function withClient(work) {
  const home = await mkdtemp(join(tmpdir(), 'mtd-probes-'));
  const client = new Client({ name: 'probe-review', version: '1' });
  let n = 0;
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
    return await work(async (thought, more = true) => {
      const result = await client.callTool({
        name: 'map-think-do',
        arguments: { thought, thought_number: ++n, total_thoughts: 50, next_thought_needed: more },
      });
      assert.equal(result.isError, false);
      const data = JSON.parse(result.content[0].text);
      assert.equal(data.status, 'processed');
      return data.action_ranking.primary;
    });
  } finally {
    try {
      await client.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}

function line(t, fn, x) {
  return '(' + x + ') expected ' + t.fixed(...x) + ', got ' + fn(x);
}

// A local baseline tries both ends of each legal range, then neighbors.
function localPlan(visible) {
  return visible.flatMap((xs, k) =>
    xs.flatMap((x, i) =>
      (typeof x === 'boolean' ? ['toggle'] : ['minimum', 'maximum', 'decrement', 'increment']).map(
        change => ({ check: k + 1, argument: i + 1, change })
      )
    )
  );
}

// Neither plan can see labels. Resolve one-coordinate changes against
// admissible inputs only. Skip impossible, repeated and visible tuples.
function select({ visible, inputs }, plan) {
  const selected = [],
    seen = new Set(visible.map(x => JSON.stringify(x)));
  assert.ok(Array.isArray(plan) && plan.length <= 32);
  for (const step of plan) {
    assert.deepEqual(Object.keys(step).sort(), ['argument', 'change', 'check']);
    const { check, argument, change } = step;
    assert.ok(Number.isInteger(check) && check >= 1 && check <= visible.length);
    const base = visible[check - 1],
      i = argument - 1;
    assert.ok(Number.isInteger(argument) && i >= 0 && i < base.length);
    const values = inputs
      .filter(xs => xs.every((x, j) => j === i || x === base[j]))
      .map(xs => xs[i]);
    const x = base[i];
    const operations =
      typeof x === 'boolean'
        ? { toggle: () => !x }
        : {
            zero: () => 0,
            negate: () => -x,
            minimum: () => Math.min(...values),
            maximum: () => Math.max(...values),
            increment: () => x + 1,
            decrement: () => x - 1,
          };
    assert.ok(typeof change === 'string' && Object.hasOwn(operations, change));
    const value = operations[change]();
    if (!values.includes(value)) continue;
    const probe = base.map((v, j) => (j === i ? value : v)),
      key = JSON.stringify(probe);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(probe);
    if (selected.length === protocol.budget) break;
  }
  return selected;
}

async function smoke() {
  await withClient(async call => {
    const row = x => '(' + x + ') expected 1, got 1';
    const pair = (a, b) => row(a) + '\n' + row(b);
    const action = await call(pair('92731,true', '92732,true'));
    assert.ok(action.signals.includes('test_coverage'));
    assert.deepEqual(action.test_probes[0], { check: 1, argument: 2, change: 'toggle' });
    assert.ok(action.test_probes.some(p => p.check === 2 && p.change === 'increment'));
    assert.ok(!action.test_probes.some(p => p.check === 1 && p.change === 'increment'));
    assert.ok(!JSON.stringify(action).includes('92731'));
    const many = Array.from({ length: 32 }, (_, i) => row([i, 2, 3, 4, 5, 6, 7, 8])).join('\n');
    assert.equal((await call(many)).test_probes.length, 32);
    for (const text of [
      many + '\n' + row('1,2,3,4,5,6,7,8'),
      pair('1', 'true'),
      pair('1', '2,3'),
      pair('1', '1.5'),
      pair('1', '9007199254740992'),
      pair('true', 'false'),
      pair('1', '2') + '\n(3) expected 1, got 0',
    ]) {
      assert.equal((await call(text)).test_probes, undefined);
    }
    assert.equal((await call(pair('1', '2'), false)).test_probes, undefined);
  });
  const t = { visible: [[1], [2]], inputs: [[0], [1], [2], [3]] };
  assert.deepEqual(select(t, localPlan(t.visible)), [[0], [3]]);
  for (const change of ['constructor', 'toggle', 'bad'])
    assert.throws(() => select(t, [{ check: 1, argument: 1, change }]));
  console.log('Probe checks passed');
}

function summary(rows) {
  const result = {};
  for (const arm of arms) {
    const group = rows.map(r => r[arm]);
    result[arm] = {
      checks: group.reduce((n, r) => n + r.checks.length, 0),
      detected: group.filter(r => r.failure !== null).length,
      fixed: rows.filter(r => !r.before && r[arm].solved).length,
      broken: rows.filter(r => r.before && !r[arm].solved).length,
      solved: group.filter(r => r.solved).length,
    };
  }
  return result;
}

async function main(args) {
  const [mode, model] = args;
  if (mode === '--smoke' && args.length === 1) return smoke();
  const verify = mode === '--verify' && args.length === 1;
  const detect = mode === '--detect' && args.length === 1;
  assert.ok(
    verify ||
      detect ||
      (mode === '--model' && args.length === 2 && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model))
  );
  const saved = verify ? JSON.parse(read('results.json')) : null;
  if (verify) {
    assert.deepEqual(saved.pins, pins);
    assert.deepEqual(saved.protocol, protocol);
    assert.equal(saved.digest, hash(JSON.stringify(saved.rows)));
  } else if (!detect) {
    const m = JSON.parse(lms(['ps', '--json'])).find(
      x => x.identifier === model && x.type === 'llm'
    );
    assert.ok(
      m &&
        m.path === protocol.model &&
        m.contextLength === protocol.contextLength &&
        m.engine === protocol.engine
    );
  }
  const rows = [],
    plans = new Map(),
    start = performance.now();
  let calls = 0,
    paired = 0;
  for (const { study, index, task: t, original, fn } of samples()) {
    const id = t.id,
      key = study + '/' + id;
    const visible = t.visible.map(x => line(t, fn, x)).join('\n');
    if (!plans.has(key)) {
      const action = await withClient(call => call(visible));
      assert.ok(action.signals.includes('test_coverage'));
      plans.set(key, action.test_probes);
    }
    const row = { study, index, id };
    const trials = {};
    for (const arm of arms) {
      const checks = select(t, arm === 'local' ? localPlan(t.visible) : plans.get(key));
      // Run the entire selected set. Reveal only the first failure to the model.
      const failure = checks.filter(x => fn(x) !== t.fixed(...x))[0] ?? null;
      trials[arm] = { checks, failure };
    }
    const reverse = trials.local.failure && trials.mcp.failure && paired++ % 2;
    for (const arm of reverse ? [...arms].reverse() : arms) {
      const trial = trials[arm],
        { checks, failure } = trial;
      let final = fn;
      if (failure && !detect) {
        const block = line(t, fn, failure) + '\n' + visible;
        let advice = '';
        if (arm === 'mcp') {
          const action = await withClient(call => call(block));
          assert.ok(action.signals.includes('test_mismatch'));
          advice = action.action;
        }
        const prompt = [
          t.spec,
          'function fix(' + t.args.join(', ') + ') { return ' + original + '; }',
          block,
          ...(advice ? ['Advisory notes:', advice] : []),
          'Reply with only the replacement expression. No semicolon or explanation.',
        ].join('\n');
        const raw = verify
          ? saved.rows[rows.length][arm].answer
          : stripVTControlCharacters(
              lms([
                'chat',
                model,
                '--dont-fetch-catalog',
                '--reasoning',
                'off',
                '-s',
                system,
                '-p',
                prompt,
              ])
            ).trim();
        calls++;
        const candidate = parse(raw, t.args);
        const accepted =
          !!candidate && [...t.visible, ...checks].every(x => candidate(x) === t.fixed(...x));
        if (accepted) final = candidate;
        Object.assign(trial, {
          advice,
          promptHash: hash(prompt),
          answer: candidate ? raw : null,
          accepted,
        });
      }
      row[arm] = { ...trial, solved: t.inputs.every(x => final(x) === t.fixed(...x)) };
    }
    row.before = t.inputs.every(x => fn(x) === t.fixed(...x));
    rows.push(row);
  }
  assert.equal(rows.filter(r => r.before).length, 23);
  assert.equal(plans.size, 11);
  const report = {
    protocol,
    pins,
    plans: Object.fromEntries(plans),
    rows,
    calls,
    summary: summary(rows),
    digest: hash(JSON.stringify(rows)),
  };
  if (verify) assert.deepEqual(saved, report);
  if (detect || verify)
    return console.log(
      JSON.stringify({
        calls,
        summary: report.summary,
        elapsedMs: Math.round(performance.now() - start),
      })
    );
  console.log(JSON.stringify(report));
}
main(process.argv.slice(2)).catch(() => {
  console.error('Probe benchmark failed. Check build, fixtures, arguments and model settings.');
  process.exitCode = 1;
});
