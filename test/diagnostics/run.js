// Paired retries of every parseable first repair that failed a public example.
// Only the server action differs between prompts. No hidden examples go to either arm.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { loaded, model, pins, session } from '../recall/run.js';
import { hash, lms, parse, syntax } from '../repair/run.js';
import { cases } from '../prospective/cases.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const digest = x => hash(JSON.stringify(x));
const elapsed = start => Math.round(performance.now() - start);
const run = 'diagnostics-v1';
const output = 'test-results/' + run;
const manifest = 'test/diagnostics/manifest.json';
const system =
  'Repair the JavaScript function for the entire specification. Arguments are integers or booleans. ' +
  syntax;

function inventory() {
  const { digest: seal, ...archive } = JSON.parse(read('test/prospective/results.json'));
  assert.equal(archive.status, 'COMPLETE');
  assert.equal(digest(archive), seal);
  assert.equal(archive.manifest, hash(read('test/prospective/manifest.json')));
  assert.deepEqual(
    archive.rows.map(r => r.id),
    cases.map(t => t.id)
  );
  assert.equal(new Set(cases.map(t => t.id)).size, 20);
  const tasks = cases.flatMap((t, i) => {
    const { answer, reason } = archive.rows[i].first;
    const patch = parse(answer, t.args);
    const original = parse(t.bug, t.args);
    const failed = patch && t.public.some(xs => patch(xs) !== t.oracle(...xs));
    assert.equal(reason, !patch ? 'invalid' : failed ? 'public' : null);
    if (!failed) return [];
    assert.equal(t.public.length, 2);
    const thought = t.public
      .map(
        xs =>
          '(' +
          xs +
          ') returned ' +
          patch(xs) +
          ', expected ' +
          t.oracle(...xs) +
          ', before ' +
          original(xs) +
          '.'
      )
      .join('\n');
    const prompt = [
      t.spec,
      'function fix(' + t.args.join(', ') + ') { return ' + t.bug + '; }',
      'Fix your previous attempt: ' + answer,
      'Public tests (returned = your attempt, before = original function):',
      thought,
    ].join('\n');
    return [{ t, thought, prompt }];
  });
  assert.equal(tasks.length, 13);
  assert.equal(
    tasks.reduce((n, x) => n + x.t.inputs.length, 0),
    23288
  );
  return tasks;
}

function plan(tasks, source_commit) {
  const { sources, serverSource, build } = pins([]);
  for (const f of [
    'diagnostics/run.js',
    'prospective/cases.js',
    'prospective/manifest.json',
    'prospective/results.json',
  ])
    sources['test/' + f] = hash(read('test/' + f));
  const domain = tasks.map(({ t, prompt }) => ({
    id: t.id,
    count: t.inputs.length,
    inputs: digest(t.inputs),
    answers: digest(t.inputs.map(xs => t.oracle(...xs))),
    plain: digest([system, prompt]),
  }));
  return {
    schema: 1,
    run,
    output,
    source_commit,
    sources,
    serverSource,
    build,
    domain,
    hypothesis:
      'H14. Adding the MCP repair action increases total full passes over plain before/after feedback on the 13 public failures from prospective-v1. A tie or loss fails this prediction.',
    population:
      'All parseable first answers failing either public check. Exclude five public passes and two invalid replies. Retrospective development set, descriptive only.',
    protocol:
      'Two rounds in fixture order. One fresh retry per arm and task per round. Plain first for even zero-based indices in round one, reversed in round two. Same specification, original, first answer and public outputs. Append only primary.action for assisted. Reuse one isolated MCP response per task. No hidden feedback or chat history.',
    scoring:
      'Strict equality on every input. Count invalid (stored as null), public failures, public passes with hidden errors, full passes, paired gains and losses, and per-round totals. No best-of selection.',
    timing:
      'Integer ms per CLI chat, MCP session and grading call. Overall wall ms, runner CPU us and peak KiB exclude child resource counters. No speed claim.',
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
    limits: {
      workers: 1,
      wallSeconds: 1200,
      cpuSecondsPerProcess: 240,
      runnerHeapMiB: 512,
      fileKiB: 8192,
      chatSeconds: 60,
      chatOutputBytes: 65536,
      transportRetries: 0,
      maxChats: 52,
    },
  };
}

function preflight(tasks, raw, id) {
  const config = JSON.parse(raw);
  assert.equal(raw, read(manifest));
  assert.match(config.source_commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(config, plan(tasks, config.source_commit));
  if (!id) return;
  assert.equal(process.version, config.node);
  const command = (cmd, args) =>
    execFileSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 15000 });
  command('git', [
    'diff',
    '--exit-code',
    config.source_commit,
    '--',
    'src',
    ...Object.keys(config.sources),
  ]);
  assert.equal(hash(readFileSync(command('which', ['lms']).trim())), config.cliSha256);
  assert.ok(lms(['runtime', 'ls']).includes(config.engine));
  loaded(id);
}

async function diagnose({ t, thought }) {
  const home = mkdtempSync(join(tmpdir(), 'mtd-diagnostics-'));
  const start = performance.now();
  try {
    const result = await session(home, call =>
      call('map-think-do', {
        thought,
        thought_number: 1,
        total_thoughts: 1,
        next_thought_needed: false,
      })
    );
    const { action, signals, repair_comparison } = result.action_ranking.primary;
    assert.deepEqual(signals, ['test_mismatch']);
    assert.equal(result.ai_recommendations[0], action);
    assert.ok(action.length > 0 && action.length <= 1024);
    assert.deepEqual(Object.values(repair_comparison).flat().sort(), [1, 2]);
    return { id: t.id, action, ms: elapsed(start) };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function grade(t, text) {
  const fn = parse(text, t.args);
  if (!fn) return { answer: null, outcome: 'invalid', failures: null };
  const failures = t.inputs.filter(xs => fn(xs) !== t.oracle(...xs)).length;
  const outcome = t.public.some(xs => fn(xs) !== t.oracle(...xs))
    ? 'public'
    : failures
      ? 'wrong'
      : 'solved';
  return { answer: text, outcome, failures };
}

function retry(t, prompt, id, saved) {
  const start = performance.now();
  const answer = id
    ? stripVTControlCharacters(
        lms(['chat', id, '--dont-fetch-catalog', '--reasoning', 'off', '-s', system, '-p', prompt])
      ).trim()
    : saved
      ? saved.answer
      : t.bug;
  const ms = saved ? saved.ms : elapsed(start);
  const grading = performance.now();
  const result = grade(t, answer);
  const gradeMs = saved ? saved.gradeMs : elapsed(grading);
  for (const n of [ms, gradeMs]) assert.ok(Number.isSafeInteger(n) && n >= 0);
  return { promptHash: digest([system, prompt]), ...result, ms, gradeMs };
}

function summarize(rows) {
  const group = arm => {
    const counts = { invalid: 0, public: 0, wrong: 0, solved: 0, chatMs: 0 };
    for (const r of rows) {
      counts[r[arm].outcome]++;
      counts.chatMs += r[arm].ms;
    }
    assert.equal(counts.invalid + counts.public + counts.wrong + counts.solved, rows.length);
    return counts;
  };
  const unique = (a, b) =>
    rows.filter(r => r[a].outcome === 'solved' && r[b].outcome !== 'solved').length;
  return {
    plain: group('plain'),
    assisted: group('assisted'),
    gains: unique('assisted', 'plain'),
    losses: unique('plain', 'assisted'),
  };
}

function save(file, data) {
  const path = join(root, output, file);
  writeFileSync(path + '.tmp', JSON.stringify(data) + '\n', {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  });
  renameSync(path + '.tmp', path);
}

async function main([mode, arg, ...extra]) {
  assert.ok(['--plan', '--smoke', '--verify', '--preflight', '--model'].includes(mode));
  assert.ok(!extra.length && Boolean(arg) === ['--plan', '--model', '--preflight'].includes(mode));
  const tasks = inventory();
  if (mode === '--plan') return console.log(JSON.stringify(plan(tasks, arg)));
  const smoke = mode === '--smoke';
  const sampling = mode === '--model';
  const raw = smoke ? '' : read(manifest);
  if (!smoke) preflight(tasks, raw, arg);
  if (mode === '--preflight') return;
  const saved = mode === '--verify' ? JSON.parse(read('test/diagnostics/results.json')) : null;
  if (mode === '--verify') {
    assert.equal(saved.status, 'COMPLETE');
    assert.equal(saved.manifest, hash(raw));
    const { digest: seal, ...body } = saved;
    assert.equal(digest(body), seal);
    assert.equal(saved.diagnostics.length, tasks.length);
    assert.equal(saved.rows.length, 2 * tasks.length);
  }
  if (sampling) {
    mkdirSync(join(root, 'test-results'), { recursive: true });
    mkdirSync(join(root, output), { mode: 0o700 });
    save('status', { status: 'IN_PROGRESS', manifest: hash(raw) });
  }
  const start = performance.now();
  const diagnostics = [];
  for (const [i, task] of tasks.entries()) {
    const diagnostic = await diagnose(task);
    if (saved) {
      diagnostic.ms = saved.diagnostics[i].ms;
      assert.ok(Number.isSafeInteger(diagnostic.ms) && diagnostic.ms >= 0);
      assert.deepEqual(diagnostic, saved.diagnostics[i]);
    }
    diagnostics.push(diagnostic);
  }
  const rows = [];
  for (const round of [1, 2]) {
    for (const [i, { t, prompt }] of tasks.entries()) {
      const old = saved?.rows[rows.length];
      const order = (round + i) % 2 ? ['plain', 'assisted'] : ['assisted', 'plain'];
      const row = { id: t.id, round, order };
      for (const arm of order) {
        const p = arm === 'plain' ? prompt : prompt + '\n' + diagnostics[i].action;
        row[arm] = retry(t, p, arg, old?.[arm]);
      }
      assert.notEqual(row.plain.promptHash, row.assisted.promptHash);
      if (saved) assert.deepEqual(row, old);
      rows.push(row);
      if (sampling) save('progress', { pairs: rows.length, total: 2 * tasks.length });
    }
  }
  const summary = {
    ...summarize(rows),
    rounds: [1, 2].map(n => summarize(rows.filter(r => r.round === n))),
    mcpMs: diagnostics.reduce((n, d) => n + d.ms, 0),
  };
  assert.equal(rows.length * 2, 52);
  if (smoke) {
    assert.equal(summary.plain.public, 26);
    assert.equal(summary.assisted.public, 26);
    assert.deepEqual(rows[0].order, rows[13].order.slice().reverse());
    const fixture = { args: ['x'], public: [[1]], inputs: [[0], [1]], oracle: x => x };
    assert.equal(grade(fixture, 'return x').outcome, 'invalid');
    assert.equal(grade(fixture, '1').outcome, 'wrong');
    assert.equal(grade(fixture, 'x').outcome, 'solved');
    const pair = { plain: rows[0].plain, assisted: { ...rows[0].assisted, outcome: 'solved' } };
    assert.equal(summarize([pair]).gains, 1);
    assert.equal(summarize([{ plain: pair.assisted, assisted: pair.plain }]).losses, 1);
    return console.log('All archived failures, MCP diagnostics, order and scoring checks passed.');
  }
  preflight(tasks, raw, arg);
  if (saved) assert.deepEqual(summary, saved.summary);
  else {
    const cpu = process.cpuUsage();
    const body = {
      status: 'COMPLETE',
      manifest: hash(raw),
      wallMs: elapsed(start),
      runnerCpuUs: cpu.user + cpu.system,
      runnerPeakKiB: process.resourceUsage().maxRSS,
      summary,
      diagnostics,
      rows,
    };
    const report = { ...body, digest: digest(body) };
    save('results.json', report);
    const bytes = read(output + '/results.json');
    assert.deepEqual(JSON.parse(bytes), report);
    save('status', { status: 'COMPLETE', sha256: hash(bytes) });
  }
  console.log(JSON.stringify(summary));
}

main(process.argv.slice(2)).catch(error => {
  console.error(
    'Diagnostics study failed',
    error.code ?? 'check inputs',
    error.stack?.split('\n').find(s => s.trim().startsWith('at '))
  );
  process.exitCode = 1;
});
