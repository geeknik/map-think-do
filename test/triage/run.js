import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { loaded, model, pins, session } from '../recall/run.js';
import { hash, lms } from '../repair/run.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');
const digest = x => hash(JSON.stringify(x));
const run = 'triage-v1';
const output = 'test-results/' + run;
const manifest = 'test/triage/manifest.json';
const arms = ['raw', 'script', 'mcp'];
const system = [
  'Route CI failures using three complete runs A, B, C in that order. All 54 tests ran every time.',
  'Regressed means passed B and failed C. Recurring is the subset of regressed that also failed A.',
  'Open tickets for non-recurring regressions. Reopen tickets for recurring regressions.',
  'Ignore continuing failures and fixes. Use only the test numbers, once each.',
  'Reply with only JSON like {"open":[1,2],"reopen":[3]}. Use [] when empty.',
].join('\n');
const sorted = xs => [...xs].sort((a, b) => a - b);

function inventory() {
  const { names, builds } = JSON.parse(read('test/triage/reports.json'));
  assert.equal(names.length, 54);
  assert.equal(new Set(names).size, 54);
  assert.equal(builds.length, 14);
  assert.equal(new Set(builds.map(b => b.commit)).size, 14);
  const ids = names.map((_, i) => i + 1);
  for (const b of builds) {
    assert.match(b.commit, /^[a-f0-9]{40}$/);
    assert.deepEqual(
      b.failures,
      ids.filter(id => b.failures.includes(id))
    );
  }
  // Collapse identical failure sets before selecting three-build histories.
  const snapshots = builds.filter(
    (b, i) => builds.findIndex(t => digest(b.failures) === digest(t.failures)) === i
  );
  assert.deepEqual(
    snapshots.map(s => s.failures.length),
    [0, 3, 16, 18, 20, 21, 22, 23, 24]
  );
  const tasks = [];
  const orders = ['012', '021', '102', '120', '201', '210'];
  for (let b = 1; b <= 6; b++) {
    const histories = {
      continuing: [b + 1, b, b - 1],
      first: [b - 1, b, b + 1],
      returning: [b + 2, b, b + 1],
      mixed: [b + 1, b, b + 2],
    };
    for (const [i, [kind, indices]] of Object.entries(histories).entries()) {
      const builds = indices.map(n => snapshots[n]);
      const runs = builds.map(({ failures }, j) => ({
        run_id: 'ABC'[j],
        failed: failures.map(String),
        passed: ids.filter(id => !failures.includes(id)).map(String),
      }));
      // Score each test's three-bit history independently of both comparison implementations.
      const matches = bits =>
        ids.filter(id => builds.map(s => Number(s.failures.includes(id))).join('') === bits);
      const expected = { open: matches('001'), reopen: matches('101') };
      assert.equal(expected.open.length > 0, ['first', 'mixed'].includes(kind));
      assert.equal(expected.reopen.length > 0, ['returning', 'mixed'].includes(kind));
      const order = [...orders[(b - 1 + i) % 6]].map(n => arms[n]);
      tasks.push({ kind, order, runs, expected, commits: builds.map(s => s.commit.slice(0, 7)) });
    }
  }
  assert.equal(new Set(tasks.map(t => digest(t.runs))).size, 24);
  return tasks;
}

function script([a, b, c]) {
  const earlier = new Set(a.failed),
    baseline = new Set(b.failed);
  const regressed = c.failed.filter(id => !baseline.has(id));
  return {
    regressed,
    recurring: regressed.filter(id => earlier.has(id)),
    still_failing: c.failed.filter(id => baseline.has(id)),
  };
}

async function compare(test_runs) {
  const home = mkdtempSync(join(tmpdir(), 'mtd-triage-'));
  try {
    const result = await session(home, call =>
      call('map-think-do', {
        thought: 'Compare the three CI reports.',
        thought_number: 1,
        total_thoughts: 1,
        next_thought_needed: false,
        test_runs,
      })
    );
    return result.test_run_comparison;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function tickets(regressed, recurring) {
  return {
    open: sorted(regressed.filter(id => !recurring.includes(id)).map(Number)),
    reopen: sorted(recurring.map(Number)),
  };
}

function parseAnswer(text) {
  if (typeof text !== 'string' || text.length > 1024 || !text.startsWith('{')) return null;
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !obj ||
    Object.keys(obj).sort().join(',') !== 'open,reopen' ||
    text.split(':').length !== 3 ||
    !Array.isArray(obj.open) ||
    !Array.isArray(obj.reopen)
  )
    return null;
  const ids = [...obj.open, ...obj.reopen];
  if (
    !ids.every(id => Number.isInteger(id) && id >= 1 && id <= 54) ||
    new Set(ids).size !== ids.length
  )
    return null;
  return { open: sorted(obj.open), reopen: sorted(obj.reopen) };
}

function plan(tasks, source_commit) {
  const { sources, serverSource, build } = pins([]);
  for (const f of [
    'test/triage/run.js',
    'test/triage/reports.json',
    'test/cognitive-orchestrator.test.ts',
  ])
    sources[f] = hash(read(f));
  return {
    schema: 1,
    run,
    output,
    source_commit,
    sources,
    serverSource,
    build,
    hypothesis:
      'H15. Bonsai with MCP routes more entire batches correctly than both raw failure lists and a local set difference. Tying or losing to either fails the prediction.',
    population:
      '24 staged histories of 54 tests. Four routing patterns at each of six baseline ranks among nine distinct failure sets from 14 builds. Overlapping histories, descriptive only.',
    domain: tasks.map(({ kind, order, commits, runs, expected }) => ({
      kind,
      order,
      commits,
      reports: digest(runs),
      target: digest(expected),
    })),
    protocol:
      'All six arm orders once per pattern. Fresh chat per representation, no retries. Raw failing IDs per run, local grouped diff or MCP test_run_comparison JSON. Identical instructions. No commit names, expected answer, or task labels.',
    scoring:
      'Both ticket sets must match exactly. Ignore order. Count invalid JSON, wrong types, extra fields, duplicates and out of range IDs as invalid. Save normalized answers only. Check both deterministic routes against every test history.',
    timing:
      'Wall ms, runner CPU us and runner peak KiB per preparation and chat, excluding child CPU/RSS. Includes local CLI overhead. No speed claim.',
    systemHash: hash(system),
    arms,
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
      maxChats: 72,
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
  assert.equal(command('git', ['show', 'HEAD:' + manifest]), raw);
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
  assert.equal(
    JSON.parse(readFileSync(join(process.env.HOME, '.cache/lm-studio/settings.json'), 'utf8'))
      .omlxPromptCacheMaxSizeGiB,
    0
  );
  loaded(id);
}

async function measure(work, saved) {
  const start = performance.now(),
    cpu = process.cpuUsage();
  const value = await work();
  const used = process.cpuUsage(cpu);
  const timing = saved ?? {
    ms: Math.round(performance.now() - start),
    cpuUs: used.user + used.system,
    peakKiB: process.resourceUsage().maxRSS,
  };
  for (const n of [timing.ms, timing.cpuUs, timing.peakKiB])
    assert.ok(Number.isSafeInteger(n) && n >= 0);
  return { value, timing };
}

async function trial(task, id, old) {
  const { kind, order, commits, runs, expected } = task;
  const row = { kind, order, commits, expected };
  for (const arm of order) {
    const prep = await measure(async () => {
      if (arm === 'raw')
        return runs.map(r => r.run_id + ' failed: ' + JSON.stringify(r.failed)).join('\n');
      if (arm === 'script') return script(runs);
      return compare(runs);
    }, old?.[arm].prepare);
    const value = prep.value;
    if (arm !== 'raw') {
      const recurring = arm === 'script' ? value.recurring : value.recurring.map(x => x.test);
      assert.deepEqual(tickets(value.regressed, recurring), expected);
    }
    const prompt = arm === 'raw' ? value : JSON.stringify(value);
    const chat = await measure(() => {
      if (!id) return old ? old[arm].answer : expected;
      const raw = lms([
        'chat',
        id,
        '--dont-fetch-catalog',
        '--reasoning',
        'off',
        '-s',
        system,
        '-p',
        prompt,
      ]);
      return parseAnswer(stripVTControlCharacters(raw).trim());
    }, old?.[arm].chat);
    const answer = chat.value;
    if (answer !== null) assert.deepEqual(parseAnswer(JSON.stringify(answer)), answer);
    const outcome =
      answer === null ? 'invalid' : digest(answer) === digest(expected) ? 'correct' : 'wrong';
    row[arm] = {
      promptHash: digest([system, prompt]),
      answer,
      outcome,
      prepare: prep.timing,
      chat: chat.timing,
    };
  }
  if (old) assert.deepEqual(row, old);
  return row;
}

function summarize(rows) {
  const correct = (r, a) => r[a].outcome === 'correct';
  return Object.fromEntries(
    arms.map(arm => {
      const count = {
        correct: 0,
        wrong: 0,
        invalid: 0,
        prepareMs: 0,
        chatMs: 0,
        mcpOnlyVsArm: 0,
        armOnlyVsMcp: 0,
      };
      for (const r of rows) {
        count[r[arm].outcome]++;
        count.prepareMs += r[arm].prepare.ms;
        count.chatMs += r[arm].chat.ms;
        if (correct(r, 'mcp') && !correct(r, arm)) count.mcpOnlyVsArm++;
        if (!correct(r, 'mcp') && correct(r, arm)) count.armOnlyVsMcp++;
      }
      assert.equal(count.correct + count.wrong + count.invalid, rows.length);
      return [arm, count];
    })
  );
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
  const saved = mode === '--verify' ? JSON.parse(read('test/triage/results.json')) : null;

  if (saved) {
    const { digest: seal, ...body } = saved;
    assert.equal(saved.status, 'COMPLETE');
    assert.equal(saved.manifest, hash(raw));
    assert.equal(digest(body), seal);
    assert.equal(saved.rows.length, tasks.length);
  }
  if (sampling) {
    mkdirSync(join(root, 'test-results'), { recursive: true });
    mkdirSync(join(root, output), { mode: 0o700 });
    save('status', { status: 'IN_PROGRESS', manifest: hash(raw) });
  }
  const start = performance.now(),
    rows = [];
  for (const task of tasks) {
    rows.push(await trial(task, arg, saved?.rows[rows.length]));
    if (sampling) save('progress', { batches: rows.length, total: tasks.length });
  }
  const summary = { all: summarize(rows) };
  for (const kind of new Set(rows.map(r => r.kind))) {
    const subset = rows.filter(r => r.kind === kind);
    assert.equal(new Set(subset.map(r => r.order.join())).size, 6);
    summary[kind] = summarize(subset);
  }
  if (smoke) {
    for (const s of [
      'bad',
      '{}',
      '{"open":[1],"reopen":[1]}',
      '{"open":[55],"reopen":[]}',
      '{"open":[],"reopen":[],"x":1}',
      '{"open":[1],"open":[],"reopen":[]}',
    ])
      assert.equal(parseAnswer(s), null);
    assert.deepEqual(parseAnswer('{"reopen":[4],"open":[3,2]}'), { open: [2, 3], reopen: [4] });
    const bad = structuredClone(rows[0]);
    bad.script.outcome = 'invalid';
    bad.raw.outcome = 'wrong';
    assert.equal(summarize([bad]).script.mcpOnlyVsArm, 1);
    bad.mcp.outcome = 'wrong';
    bad.raw.outcome = 'correct';
    assert.equal(summarize([bad]).raw.armOnlyVsMcp, 1);
    return console.log('Checked all 24 histories, script and MCP routing, arm orders and scoring.');
  }
  preflight(tasks, raw, arg);
  if (saved) assert.deepEqual(summary, saved.summary);
  else {
    const cpu = process.cpuUsage();
    const body = {
      status: 'COMPLETE',
      manifest: hash(raw),
      wallMs: Math.round(performance.now() - start),
      runnerCpuUs: cpu.user + cpu.system,
      runnerPeakKiB: process.resourceUsage().maxRSS,
      summary,
      rows,
    };
    const report = { ...body, digest: digest(body) };
    save('results.json', report);
    const bytes = read(output + '/results.json');
    assert.deepEqual(JSON.parse(bytes), report);
    save('status', { status: 'COMPLETE', sha256: hash(bytes) });
  }
  console.log(JSON.stringify(summary.all));
}

main(process.argv.slice(2)).catch(error => {
  console.error(
    'Triage study failed',
    error.code ?? 'check inputs',
    error.stack?.split('\n').find(s => s.trim().startsWith('at '))
  );
  process.exitCode = 1;
});
