// Paired follow-up to recall-v1. Clients see public examples and saved failures.
// Only the grader sees the remaining fixture inputs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { hash, lms, parse, syntax } from '../repair/run.js';
import {
  grade,
  inventory,
  loaded,
  model,
  pins,
  promptFor,
  schedule,
  session,
  system,
} from '../recall/run.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const read = f => readFileSync(join(here, f), 'utf8');
const digest = value => hash(JSON.stringify(value));
const elapsed = start => Math.round(performance.now() - start);
const key = t => t.id.replace('/', '.') + '.v1';
const run = 'retry-v1';
const output = 'test-results/' + run;
const limits = {
  workers: 1,
  wallSeconds: 1200,
  cpuSecondsPerProcess: 240,
  runnerHeapMiB: 512,
  fileKiB: 8192,
  chatSeconds: 60,
  chatOutputBytes: 65536,
  transportRetries: 0,
};

function examples(t) {
  return t.known.map(fn => {
    const i = t.inputs.findIndex((xs, j) => fn(xs) !== t.answers[j]);
    assert.ok(i >= 0);
    const inputs = t.inputs[i];
    return { inputs, expected: t.answers[i], actual: fn(inputs) };
  });
}

function plan(tasks, source_commit) {
  const { sources, serverSource, build, domain } = pins(tasks);
  for (const f of ['retry/run.js', 'recall/manifest.json', 'recall/results.json'])
    sources['test/' + f] = hash(read('../' + f));
  return {
    schema: 1,
    run,
    output,
    source_commit,
    hypothesis:
      'H12. Saved checks plus one targeted retry increase full passes over both keeping the original and unaided reconsideration. Ties fail. Rejected retries count as unsolved.',
    scope:
      'All 39 plain recall-v1 replies across 13 tasks and three menu orders. No fresh first answers. Each earlier failed expression supplies only its first failing fixture input, in fixture order. This is retrospective.',
    protocol:
      'Reconsider every answer once with public examples. Separately, keep a passing original or retry once after a veto. Test all choices and remove failures before the targeted retry. Alternate which retry goes first by trial index. Each chat starts fresh.',
    controls:
      'Read the same history independently via JSON and fresh MCP processes. Require identical checks and retry prompts. Share the model draw on identical prompts. This measures the client policy and retrieval parity, not an accuracy advantage of either backend.',
    score:
      'Require strict equality on every fixture input. Reject invalid syntax and public failures. Reconsideration falls back to the original on rejection. After a veto no fallback is allowed. Count repeated behavior on the last proposal even if rejected.',
    timing:
      'Milliseconds for lookups including process lifecycle, and chats including CLI startup. Shared retries counted once. Setup and grading outside those totals. CPU and peak RSS cover the Node runner only.',
    model,
    engine: 'omlx-mac-arm64-apple-metal-advsimd@0.12.0',
    contextLength: 16384,
    parallel: 1,
    reasoning: 'off',
    seed: null,
    sampling: 'LM Studio defaults',
    diskPromptCache: 'off',
    node: 'v26.14.0',
    cliSha256: '643005612f21a9121e6d649cbf02d84629e2e6b22d78d5a352c03bd62d5302b4',
    limits,
    sources,
    serverSource,
    build,
    domain: domain.map((d, i) => ({ ...d, examples: examples(tasks[i]) })),
    rounds: 3,
    trials: 39,
    maxChats: 78,
  };
}

function trials(tasks) {
  const archive = JSON.parse(read('../recall/results.json'));
  assert.equal(archive.status, 'COMPLETE');
  assert.equal(archive.manifest, hash(read('../recall/manifest.json')));
  assert.equal(archive.digest, digest(archive.rows));
  const plain = archive.rows.filter(r => r.arm === 'plain');
  const work = schedule(tasks);
  assert.equal(plain.length, 39);
  assert.equal(work.length, plain.length);
  return work.map(({ t, round, choices }, i) => {
    const r = plain[i];
    assert.equal(r.id, t.id);
    assert.equal(r.round, round);
    assert.equal(r.promptHash, digest([system, promptFor(t, choices, '')]));
    const original = grade(t, choices, r.answer);
    assert.ok(original.answer && !reject(t, choices, r.answer, []));
    assert.equal(original.failures, r.failures);
    assert.equal(original.repeat, r.repeat);
    return { t, round, choices, original };
  });
}

const step = (call, t, regression_key) =>
  call('map-think-do', {
    thought: t.thought,
    thought_number: 1,
    total_thoughts: 2,
    next_thought_needed: false,
    regression_key,
  });

async function seed(home, tasks) {
  const records = [];
  await session(home, async call => {
    for (const t of tasks)
      for (const example of examples(t)) {
        const { session_id } = await step(call, t);
        const counterexample = { key: key(t), ...example };
        const r = await call('map-think-do-feedback', {
          session_id,
          outcome: 'failure',
          score: 0,
          counterexample,
        });
        assert.equal(r.outcome_persisted, true);
        records.push(counterexample);
      }
  });
  writeFileSync(join(home, 'history.json'), JSON.stringify(records), { mode: 0o600, flag: 'wx' });
  return records.length;
}

function fromFile(home, t) {
  const records = JSON.parse(readFileSync(join(home, 'history.json'), 'utf8'));
  const unique = new Map();
  for (const { key: id, inputs, expected, actual } of records.reverse()) {
    if (id !== key(t)) continue;
    const k = JSON.stringify(inputs);
    if (unique.has(k)) assert.equal(unique.get(k).expected, expected);
    else unique.set(k, { inputs, expected, actual });
  }
  return [...unique.values()];
}

function reject(t, choices, answer, checks) {
  const choice = /^P([1-8])$/.exec(answer ?? '');
  const fn = parse(choice ? choices[Number(choice[1]) - 1] : answer, t.args);
  if (!fn) return 'invalid';
  const fails = c => fn(c.inputs) !== c.expected;
  if (t.publicTests.some(fails)) return 'public';
  if (checks.some(fails)) return 'saved';
  return null;
}

function request(t, choices, answer, checks) {
  const first = choices[Number(answer.slice(1)) - 1];
  assert.ok(first);
  const remaining = choices.filter(s => !reject(t, [], s, checks));
  const lines = [
    t.thought,
    'function fix(' + t.args.join(', ') + ') { return EXPRESSION; }',
    ...t.examples,
    'First proposed expression: ' + first,
    ...(checks.length
      ? [
          'It failed a regression test. Fix it.',
          ...checks.map(c => '(' + c.inputs + ') returns ' + c.expected),
        ]
      : ['Reconsider it. Keep it if correct or replace it if needed.']),
    ...remaining.map((s, i) => 'P' + (i + 1) + ': ' + s),
  ];
  const instruction = remaining.length
    ? system
    : 'No candidate passed. Write a new expression. ' + syntax;
  return { instruction, prompt: lines.join('\n'), remaining };
}

function chat(id, { instruction, prompt }) {
  const raw = stripVTControlCharacters(
    lms(['chat', id, '--dont-fetch-catalog', '--reasoning', 'off', '-s', instruction, '-p', prompt])
  ).trim();
  return raw.length <= 384 ? raw : null;
}

function proposal(trial, checks, req, reply) {
  const { t } = trial;
  const result = grade(t, req.remaining, reply);
  const reason = reject(t, req.remaining, result.answer, checks);
  if (reason === 'saved') assert.ok(result.failures > 0);
  return {
    promptHash: digest([req.instruction, req.prompt]),
    options: req.remaining.length,
    ...result,
    reason,
  };
}

function summary(rows) {
  const count = f => rows.filter(f).length;
  const sum = f => rows.reduce((n, r) => n + f(r), 0);
  const outcomes = pick => ({
    solved: count(r => pick(r)?.failures === 0),
    wrong: count(r => pick(r)?.failures > 0),
    withheld: count(r => !pick(r)),
    repeats: count(r => pick(r)?.repeat),
  });
  const attempts = field => ({
    calls: count(r => r[field]),
    accepted: count(r => r[field]?.reason === null),
    invalid: count(r => r[field]?.reason === 'invalid'),
    public: count(r => r[field]?.reason === 'public'),
    saved: count(r => r[field]?.reason === 'saved'),
    repeats: count(r => r[field]?.repeat),
    modelMs: sum(r => r[field]?.ms ?? 0),
  });
  return {
    trials: rows.length,
    original: outcomes(r => r.original),
    reconsider: outcomes(r => (r.reconsider.reason ? r.original : r.reconsider)),
    checked: outcomes(r => (r.retry?.reason ? null : (r.retry ?? r.original))),
    reconsiderations: attempts('reconsider'),
    retries: attempts('retry'),
    localMs: sum(r => r.localMs),
    mcpMs: sum(r => r.mcpMs),
  };
}

async function trialRow(home, trial, i, id, previous) {
  const { t, round, choices, original } = trial;
  const start = performance.now();
  const local = fromFile(home, t);
  const localMs = elapsed(start);
  const before = performance.now();
  const { regression_checks: checks } = await session(home, call => step(call, t, key(t)));
  const mcpMs = elapsed(before);
  assert.deepEqual(checks, { status: 'matched', cases: local });
  for (const c of local) {
    const j = t.inputs.findIndex(xs => digest(xs) === digest(c.inputs));
    assert.ok(j >= 0 && t.answers[j] === c.expected);
  }
  assert.ok(t.known.every(fn => local.some(c => fn(c.inputs) !== c.expected)));
  const veto = reject(t, choices, original.answer, checks.cases);
  assert.equal(veto, reject(t, choices, original.answer, local));
  assert.ok(!veto || (veto === 'saved' && original.failures > 0));
  const row = {
    id: t.id,
    round,
    original,
    checks: checks.cases,
    localMs: previous?.localMs ?? localMs,
    mcpMs: previous?.mcpMs ?? mcpMs,
  };
  const order = ['reconsider'];
  if (veto) order.splice(i % 2, 0, 'retry');
  for (const field of order) {
    const tests = field === 'retry' ? checks.cases : [];
    const req = request(t, choices, original.answer, tests);
    if (field === 'retry') assert.deepEqual(req, request(t, choices, original.answer, local));
    const begin = performance.now();
    const reply = previous ? previous[field].answer : id ? chat(id, req) : 'P1';
    const ms = previous ? previous[field].ms : elapsed(begin);
    row[field] = { ...proposal(trial, tests, req, reply), ms };
    if (field === 'retry')
      assert.equal(row[field].reason, reject(t, req.remaining, row[field].answer, local));
  }
  for (const n of [row.localMs, row.mcpMs, ...order.map(f => row[f].ms)])
    assert.ok(Number.isSafeInteger(n) && n >= 0);
  if (previous) assert.deepEqual(row, previous);
  return row;
}

function checkRuntime(config, id) {
  assert.equal(process.version, config.node);
  const cli = execFileSync('which', ['lms'], { encoding: 'utf8' }).trim();
  assert.equal(hash(readFileSync(cli)), config.cliSha256);
  assert.ok(lms(['runtime', 'ls']).includes(config.engine));
  loaded(id);
}

function save(dir, name, data) {
  const file = join(dir, name);
  writeFileSync(file + '.tmp', JSON.stringify(data) + '\n', {
    flag: 'wx',
    flush: true,
    mode: 0o600,
  });
  renameSync(file + '.tmp', file);
}

async function main([mode, arg, ...extra]) {
  assert.ok(['--plan', '--preflight', '--model', '--verify', '--smoke'].includes(mode));
  assert.ok(!extra.length && Boolean(arg) === ['--model', '--plan', '--preflight'].includes(mode));
  const tasks = inventory(),
    work = trials(tasks);
  const smoke = mode === '--smoke',
    verify = mode === '--verify';
  if (mode === '--plan') return console.log(JSON.stringify(plan(tasks, arg)));
  const manifest = smoke ? '' : read('manifest.json');
  const config = smoke ? null : JSON.parse(manifest);
  const verifyInputs = () => {
    if (smoke) return;
    assert.match(config.source_commit, /^[0-9a-f]{40}$/);
    assert.deepEqual(config, plan(tasks, config.source_commit));
    assert.equal(read('manifest.json'), manifest);
    if (!verify) checkRuntime(config, arg);
  };
  verifyInputs();
  if (mode === '--preflight') return;
  const saved = verify ? JSON.parse(read('results.json')) : null;
  if (verify) {
    assert.equal(saved.status, 'COMPLETE');
    assert.equal(saved.manifest, hash(manifest));
    const { digest: expected, ...body } = saved;
    assert.equal(digest(body), expected);
    assert.equal(saved.rows.length, work.length);
  }
  const sampling = mode === '--model';
  const dir = join(here, '../..', output);
  if (sampling) {
    mkdirSync(join(dir, '..'), { recursive: true });
    mkdirSync(dir, { mode: 0o700 });
    save(dir, 'status', { status: 'IN_PROGRESS', manifest: hash(manifest) });
  }
  const start = performance.now();
  const home = mkdtempSync(join(tmpdir(), 'mtd-retry-'));
  try {
    const reports = await seed(home, tasks);
    const setupMs = elapsed(start);
    const rows = [];
    for (const [i, trial] of work.entries()) {
      rows.push(await trialRow(home, trial, i, arg, saved?.rows[i]));
      if (sampling) save(dir, 'progress', { trials: rows.length, total: work.length });
    }
    const totals = summary(rows);
    for (const counts of [totals.reconsiderations, totals.retries]) {
      assert.equal(counts.accepted + counts.invalid + counts.public + counts.saved, counts.calls);
    }
    assert.equal(totals.reconsiderations.calls, work.length);
    if (smoke) {
      const t = tasks.find(t => t.id === 'external/year');
      assert.equal(reject(t, [], 'bad()', []), 'invalid');
      assert.equal(reject(t, [], 'false', []), 'public');
      assert.equal(reject(t, [], t.prior[0].text, examples(t)), 'saved');
      assert.equal(reject(t, [], 'fullYear && month === 1 && day === 29', examples(t)), null);
      assert.ok(totals.retries.calls > 0 && totals.checked.withheld > 0);
      return console.log('All trial lookups, prompts and rejection checks passed.');
    }
    verifyInputs();
    if (verify) {
      assert.equal(saved.reports, reports);
      assert.deepEqual(saved.summary, totals);
    } else {
      const cpu = process.cpuUsage();
      const body = {
        status: 'COMPLETE',
        manifest: hash(manifest),
        reports,
        setupMs,
        wallMs: elapsed(start),
        runnerCpuUs: cpu.user + cpu.system,
        runnerPeakKiB: process.resourceUsage().maxRSS,
        summary: totals,
        rows,
      };
      save(dir, 'results.json', { ...body, digest: digest(body) });
      save(dir, 'status', {
        status: 'COMPLETE',
        sha256: hash(readFileSync(join(dir, 'results.json'))),
      });
    }
    console.log(JSON.stringify(totals));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(
    'Retry benchmark failed',
    error.code ?? 'check inputs',
    error.stack?.split('\n').find(s => s.trim().startsWith('at '))
  );
  process.exitCode = 1;
});
