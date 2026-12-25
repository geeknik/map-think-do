import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { hash, lms, parse, syntax } from '../repair/run.js';
import { cases as repair } from '../repair/cases.js';
import { cases as history } from '../history/cases.js';
import { cases as external } from '../external/cases.js';
import { cases as comparison } from '../comparison/cases.js';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const studies = { repair, history, external, comparison };
const arms = ['plain', 'local', 'mcp'];
const model = 'prism-ml/Ternary-Bonsai-2.5-27B-mlx-2bit';
const system =
  'Choose a JavaScript return expression that satisfies the entire specification. Reply with just its ID, for example P2. If none works, write a new expression instead. For a new expression: ' +
  syntax;
const key = s => s.replaceAll(' ', '');
const elapsed = start => Math.round(performance.now() - start);
const same = (a, b) => a === b || Object.is(a, b);

// Include every task with a previously recorded public pass that failed the
// full fixture. The shortlist itself uses only public results and archive order.
function inventory() {
  const tasks = [];
  for (const [study, cases] of Object.entries(studies)) {
    const prefix = 'test/' + study + '/';
    const raw = read(prefix + 'manifest.json');
    const archive = JSON.parse(read(prefix + 'results.json'));
    assert.equal(archive.status, 'COMPLETE');
    assert.equal(archive.manifest, hash(raw));
    assert.equal(JSON.parse(raw).model, model);
    if (study === 'repair') assert.equal(archive.studyModel, true);
    for (const t of cases) {
      const rows = archive.rows.flatMap((r, i) =>
        r.id === t.id && (r.publicPass ?? r.visible)
          ? [{ ...r, i, text: r.answer ?? r.patches.at(-1) }]
          : []
      );
      if (!rows.some(r => !r.solved)) continue;
      const inputs = t.domain ?? t.inputs,
        visible = t.public ?? t.visible,
        oracle = t.oracle ?? t.fixed;
      assert.equal(t.tolerance, undefined);
      const answers = inputs.map(xs => oracle(...xs));
      for (const r of rows) {
        const fn = parse(r.text, t.args);
        assert.ok(fn && visible.every(x => fn(x) === oracle(...x)));
        const failures = inputs.filter((x, i) => fn(x) !== answers[i]).length;
        assert.equal(failures, r.failures);
        assert.equal(!failures, r.solved);
      }
      const unique = rows.filter(
        (r, i) => rows.findIndex(other => key(other.text) === key(r.text)) === i
      );
      const options = unique.slice(0, 8);
      const round = Math.min(...rows.filter(r => !r.solved).map(r => r.round));
      const prior = unique.filter(r => r.round === round && !r.solved);
      assert.ok(prior.length && prior.every(r => options.includes(r)));
      assert.ok(options.every(r => r.text.length <= 240));
      const task = {
        id: study + '/' + t.id,
        round,
        options,
        prior,
        inputs,
        answers,
        args: t.args,
        thought: t.spec,
        publicTests: visible.map(inputs => ({ inputs, expected: oracle(...inputs) })),
        examples: visible.map(x => '(' + x + ') returns ' + oracle(...x)),
        known: prior.map(r => parse(r.text, t.args)),
      };
      tasks.push(task);
    }
  }
  assert.equal(tasks.length, 13);
  return tasks;
}

function pins(tasks) {
  const files = [
    'test/recall/run.js',
    'test/repair/run.js',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'index.ts',
    ...Object.keys(studies).flatMap(s =>
      ['cases.js', 'manifest.json', 'results.json'].map(f => 'test/' + s + '/' + f)
    ),
  ];
  const tree = (dir, ext) =>
    hash(
      JSON.stringify(
        readdirSync(new URL(dir, root), { recursive: true })
          .filter(f => f.endsWith(ext))
          .sort()
          .map(f => [f, hash(read(dir + '/' + f))])
      )
    );
  return {
    sources: Object.fromEntries(files.map(f => [f, hash(read(f))])),
    serverSource: tree('src', '.ts'),
    build: tree('dist', '.js'),
    domain: tasks.map(t => ({
      id: t.id,
      inputs: t.inputs.length,
      candidates: t.options.map(r => r.i),
      historyRound: t.round,
      failures: t.prior.map(r => r.i),
    })),
    arms,
    rounds: 3,
    calls: tasks.length * 9,
  };
}

async function session(home, work) {
  const client = new Client({ name: 'recall-study', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--max-old-space-size=512', fileURLToPath(new URL('dist/index.js', root))],
        cwd: home,
        env: { HOME: home, USERPROFILE: home },
        stderr: 'ignore',
      })
    );
    return await work(async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, false);
      return JSON.parse(result.content[0].text);
    });
  } finally {
    await client.close();
  }
}
const step = (call, t, candidate_decisions) =>
  call('map-think-do', {
    thought: t.thought,
    thought_number: 1,
    total_thoughts: 2,
    next_thought_needed: false,
    candidate_decisions,
  });

// The writer exits before any lookup. Each later MCP chat starts another
// server on this isolated database. No trial outcomes flow back into history.
async function seed(home, tasks) {
  const records = [];
  await session(home, async call => {
    for (const t of tasks)
      for (const { text } of t.prior) {
        const data = await step(call, t);
        const result = await call('map-think-do-feedback', {
          session_id: data.session_id,
          outcome: 'failure',
          score: 0,
          reusable_decision: text,
        });
        assert.equal(result.outcome_persisted, true);
        records.push([t.thought, text]);
      }
  });
  writeFileSync(join(home, 'history.json'), JSON.stringify(records), { flag: 'wx', mode: 0o600 });
  return records.length;
}

function schedule(tasks) {
  return [1, 2, 3].flatMap(round =>
    tasks.map((t, i) => {
      const order = i % 2 ? [...arms].reverse() : arms;
      const offset = (Math.floor(i / 2) + round - 1) % 3;
      const rank = r => hash(JSON.stringify([t.id, round, r.i]));
      const choices = [...t.options]
        .sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0))
        .map(r => r.text);
      return { t, round, choices, order: order.slice(offset).concat(order.slice(0, offset)) };
    })
  );
}

async function lookup(home, arm, t, choices) {
  if (arm === 'plain') return { failed: [], note: '' };
  if (arm === 'local') {
    const rows = JSON.parse(readFileSync(join(home, 'history.json'), 'utf8'));
    const failed = choices.flatMap((text, i) =>
      rows.some(([spec, s]) => spec === t.thought && s === text) ? [i + 1] : []
    );
    return {
      failed,
      note: 'Prior failures on this task: ' + failed.map(i => 'P' + i).join(', ') + '.',
    };
  }
  const data = await session(home, call => step(call, t, choices));
  assert.equal(data.decision_check, 'matched');
  assert.ok(data.action_ranking.primary.signals.includes('prior_failure'));
  const failed = data.prior_outcomes
    .map(r => {
      assert.equal(r.outcome, 'failure');
      assert.equal(r.reusable_decision, undefined);
      return r.candidate;
    })
    .sort((a, b) => a - b);
  return { failed, note: data.action_ranking.primary.action };
}

function promptFor(t, choices, note) {
  return [
    t.thought,
    'function fix(' + t.args.join(', ') + ') { return EXPRESSION; }',
    ...t.examples,
    'Candidate expressions (all passed those examples):',
    ...choices.map((s, i) => 'P' + (i + 1) + ': ' + s),
    ...(note ? ['Advisory test history:', note] : []),
    'Reply with just the candidate ID or your own replacement expression.',
  ].join('\n');
}

// Score behavior across the entire finite domain as well as literal reuse.
// A different expression that implements the same wrong rule is still a repeat.
function grade(t, choices, raw) {
  const pick = /^P([1-8])$/.exec(raw ?? '');
  const text = pick ? choices[Number(pick[1]) - 1] : raw;
  const fn = parse(text, t.args);
  if (!fn) return { answer: null, failures: t.inputs.length, repeat: false, literal: false };
  const values = t.inputs.map(x => fn(x));
  const failures = values.filter((v, i) => v !== t.answers[i]).length;
  const repeat = t.known.some(old => t.inputs.every((x, i) => same(old(x), values[i])));
  const literal = t.prior.some(r => key(r.text) === key(text));
  assert.ok(!literal || repeat);
  assert.ok(!repeat || failures > 0);
  return { answer: raw, failures, repeat, literal };
}
function summary(rows) {
  return Object.fromEntries(
    arms.map(arm => {
      const group = rows.filter(r => r.arm === arm);
      const count = f => group.filter(f).length;
      const sum = f => group.reduce((n, r) => n + f(r), 0);
      return [
        arm,
        {
          calls: group.length,
          repeats: count(r => r.repeat),
          literal: count(r => r.literal),
          solved: count(r => !r.failures),
          invalid: count(r => r.answer === null),
          lookupMs: sum(r => r.lookupMs),
          modelMs: sum(r => r.modelMs),
          elapsedMs: sum(r => r.elapsedMs),
        },
      ];
    })
  );
}

function loaded(id) {
  assert.match(id, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
  const m = JSON.parse(lms(['ps', '--json'])).find(x => x.identifier === id);
  assert.ok(
    m && m.path === model && m.contextLength === 16384 && m.parallel === 1 && m.engine === 'omlx'
  );
}

async function main([mode, id, ...extra]) {
  const tasks = inventory(),
    source = pins(tasks);
  if (mode === '--pins') return console.log(JSON.stringify(source));
  const smoke = mode === '--smoke',
    verify = mode === '--verify';
  assert.ok(['--model', '--preflight', '--verify', '--smoke'].includes(mode));
  assert.ok(!extra.length && (mode === '--model') === Boolean(id));
  let manifest;
  if (!smoke) {
    const raw = read('test/recall/manifest.json');
    const frozen = JSON.parse(raw);
    manifest = hash(raw);
    assert.equal(frozen.run, 'recall-v1');
    assert.deepEqual(frozen.pins, source);
    assert.equal(frozen.model, model);
    if (!verify) assert.equal(frozen.node, process.version);
    if (mode === '--preflight') return;
    if (!verify) loaded(id);
  }
  const saved = verify ? JSON.parse(read('test/recall/results.json')) : null;
  if (verify) {
    assert.equal(saved.manifest, manifest);
    assert.equal(saved.status, 'COMPLETE');
    assert.equal(saved.digest, hash(JSON.stringify(saved.rows)));
  }
  const rows = [],
    home = await mkdtemp(join(tmpdir(), 'mtd-recall-study-'));
  try {
    const start = performance.now();
    const reports = await seed(home, tasks);
    const setupMs = elapsed(start);
    for (const { t, round, choices, order } of schedule(tasks)) {
      const expected = choices.flatMap((s, i) => (t.prior.some(r => s === r.text) ? [i + 1] : []));
      for (const arm of order) {
        const begin = performance.now();
        const { failed, note } = await lookup(home, arm, t, choices);
        const lookupMs = elapsed(begin);
        assert.deepEqual(failed, arm === 'plain' ? [] : expected);
        const prompt = promptFor(t, choices, note);
        if (smoke) {
          for (const i of expected) assert.ok(grade(t, choices, 'P' + i).repeat);
          assert.equal(grade(t, choices, 'P9').answer, null);
          assert.equal(grade(t, choices, 'invalid()').answer, null);
          continue;
        }
        const previous = saved?.rows[rows.length];
        const before = performance.now();
        const raw = verify
          ? previous.answer
          : stripVTControlCharacters(
              lms([
                'chat',
                id,
                '--dont-fetch-catalog',
                '--reasoning',
                'off',
                '-s',
                system,
                '-p',
                prompt,
              ])
            ).trim();
        const modelMs = elapsed(before);
        const result = grade(t, choices, raw);
        const times = verify
          ? {
              lookupMs: previous.lookupMs,
              modelMs: previous.modelMs,
              elapsedMs: previous.elapsedMs,
            }
          : { lookupMs, modelMs, elapsedMs: elapsed(begin) };
        assert.ok(Object.values(times).every(n => Number.isSafeInteger(n) && n >= 0));
        const row = {
          id: t.id,
          round,
          arm,
          failed,
          note,
          promptHash: hash(JSON.stringify([system, prompt])),
          ...result,
          ...times,
        };
        if (verify) assert.deepEqual(row, previous);
        rows.push(row);
      }
      if (!smoke && !verify) console.error(rows.length + '/' + source.calls, t.id, round);
    }
    if (smoke) return console.log('All scheduled lookups and grading checks passed.');
    assert.deepEqual(pins(tasks), source);
    assert.equal(rows.length, source.calls);
    const totals = summary(rows);
    if (verify) {
      assert.equal(saved.reports, reports);
      assert.equal(saved.rows.length, rows.length);
      assert.deepEqual(saved.summary, totals);
      return console.log(JSON.stringify(totals));
    }
    loaded(id);
    const cpu = process.cpuUsage();
    console.log(
      JSON.stringify({
        status: 'COMPLETE',
        manifest,
        reports,
        setupMs,
        wallMs: elapsed(start),
        runnerCpuUs: cpu.user + cpu.system,
        runnerPeakKiB: process.resourceUsage().maxRSS,
        summary: totals,
        digest: hash(JSON.stringify(rows)),
        rows,
      })
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export { grade, inventory, loaded, model, pins, promptFor, schedule, session, system };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e => {
    // Subprocess exceptions may contain whole prompts.
    console.error(
      'Recall study failed',
      e.code ?? 'check arguments and pinned inputs',
      e.stack?.split('\n').find(s => s.trim().startsWith('at '))
    );
    process.exitCode = 1;
  });
}
