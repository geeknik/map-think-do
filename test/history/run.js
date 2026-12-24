import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { hash, lms, parse, syntax, withServer } from '../repair/run.js';
import { cases } from './cases.js';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const system =
  'Repair the isolated decision in a historical JavaScript or TypeScript bug. ' + syntax;
const arms = ['plain', 'assisted'];
const pairs = [1, 2].flatMap(round =>
  cases.map((task, index) => ({
    task,
    round,
    order: (index + round) % 2 ? arms : [...arms].reverse(),
  }))
);

function evidence(t) {
  return [
    'Old excerpt (context only):',
    t.before,
    t.spec,
    'function fix(' + t.args.join(', ') + ') { return EXPRESSION; }',
    'Regression examples from the old behavior:',
    ...t.visible.map(x => '(' + x + ') expected ' + t.fixed(...x) + ', got ' + t.old(...x)),
  ].join('\n');
}

function promptFor(t, arm, advice) {
  const extra = arm === 'assisted' ? '\nAdvisory notes:\n' + advice : '';
  return (
    evidence(t) +
    extra +
    '\nReply with only the replacement expression. No semicolon or explanation.'
  );
}

function matches(t, actual, expected) {
  return (
    actual === expected ||
    (t.tolerance !== undefined &&
      typeof actual === 'number' &&
      Math.abs(actual - expected) <= t.tolerance)
  );
}

function grade(t, answer) {
  const fn = parse(answer, t.args);
  if (!fn) return { answer: null, visible: false, failures: t.inputs.length, solved: false };
  const fails = x => !matches(t, fn(x), t.fixed(...x));
  const failures = t.inputs.filter(fails).length;
  return { answer, visible: !t.visible.some(fails), failures, solved: failures === 0 };
}

function checkHistory() {
  for (const t of cases) {
    for (const suffix of ['^', '']) {
      const source = execFileSync('git', ['show', t.commit + suffix + ':' + t.file], {
        encoding: 'utf8',
        timeout: 5000,
      });
      assert.equal(source.includes(t.before), suffix === '^', t.id);
      assert.equal(source.includes(t.after), suffix === '', t.id);
    }
  }
}

function inspect() {
  assert.equal(new Set(cases.map(t => t.id)).size, 8);
  return cases.map(t => {
    const all = new Set(t.inputs.map(x => JSON.stringify(x)));
    assert.equal(all.size, t.inputs.length);
    assert.equal(t.visible.length, 2);
    assert.ok(t.visible.every(x => all.has(JSON.stringify(x))));
    assert.ok(t.visible.some(x => !matches(t, t.old(...x), t.fixed(...x))));
    assert.ok(t.inputs.every(x => x.length === t.args.length));
    assert.ok(grade(t, t.witness).solved);
    assert.ok(!evidence(t).includes(t.after));
    return {
      id: t.id,
      total: t.inputs.length,
      visible: t.visible.length,
      oldFailures: t.inputs.filter(x => !matches(t, t.old(...x), t.fixed(...x))).length,
      evidenceHash: hash(evidence(t)),
    };
  });
}

async function smoke() {
  const domain = inspect();
  const t = cases[0];
  for (const invalid of [
    null,
    '',
    'true;',
    'process.exit()',
    'now.constructor',
    'now'.repeat(129),
  ]) {
    assert.equal(grade(t, invalid).answer, null);
  }
  assert.deepEqual(grade(t, 'now <= timeframe'), {
    answer: 'now <= timeframe',
    visible: true,
    failures: 2,
    solved: false,
  });
  const advice = await withServer(a => a(evidence(t), 1));
  assert.ok(!promptFor(t, 'plain', advice).includes(advice));
  assert.ok(promptFor(t, 'assisted', advice).includes(advice));
  const fake = pairs.flatMap(({ task, round, order }) =>
    order.map(arm => ({ id: task.id, round, arm, ...grade(task, task.witness) }))
  );
  assert.equal(summarize(fake).both, pairs.length);
  assert.throws(() => summarize(fake.slice(1)));
  const mixed = fake.map((row, i) => (i === 0 ? { ...row, ...grade(t, null) } : row));
  assert.equal(summarize(mixed).assistedOnly, 1);
  assert.equal(summarize(mixed).plain.rejected, 1);
  assert.throws(() => summarize([...fake].reverse()));
  console.log('Smoke checks passed for ' + domain.length + ' cases');
}

function summarize(rows) {
  const result = { both: 0, plainOnly: 0, assistedOnly: 0, neither: 0 };
  assert.equal(rows.length, pairs.length * 2);
  for (const [i, { task, round, order }] of pairs.entries()) {
    const solved = {};
    for (const [j, arm] of order.entries()) {
      const row = rows[i * 2 + j];
      assert.deepEqual([row.id, row.round, row.arm], [task.id, round, arm]);
      solved[arm] = row.solved;
    }
    if (solved.plain && solved.assisted) result.both++;
    else if (solved.plain) result.plainOnly++;
    else if (solved.assisted) result.assistedOnly++;
    else result.neither++;
  }
  for (const arm of arms) {
    const group = rows.filter(r => r.arm === arm);
    result[arm] = {
      solved: group.filter(r => r.solved).length,
      visible: group.filter(r => r.visible).length,
      rejected: group.filter(r => r.answer === null).length,
      wrong: group.filter(r => r.answer !== null && !r.solved).length,
    };
  }
  return result;
}

function pins() {
  const files = [
    'cases.js',
    'run.js',
    '../repair/run.js',
    '../repair/cases.js',
    '../../package-lock.json',
  ];
  return {
    sources: Object.fromEntries(files.map(file => [file, hash(read(file))])),
    domain: inspect(),
    rounds: 2,
    arms,
    pairs: pairs.length,
    modelCalls: pairs.length * 2,
    mcpCalls: pairs.length,
  };
}

async function run(args) {
  if (args.length === 1 && args[0] === '--history') return checkHistory();
  if (args.length === 1 && args[0] === '--smoke') return smoke();
  if (args.length === 1 && args[0] === '--pins') return console.log(JSON.stringify(pins()));
  const manifest = read('manifest.json'),
    config = JSON.parse(manifest);
  assert.deepEqual(config.pins, pins());
  const binding = hash(manifest);
  let replay;
  if (args.length === 1 && args[0] === '--verify') {
    replay = JSON.parse(read('results.json'));
    assert.equal(replay.status, 'COMPLETE');
    assert.equal(replay.manifest, binding);
    assert.equal(replay.digest, hash(JSON.stringify(replay.rows)));
    assert.deepEqual(replay.summary, summarize(replay.rows));
  } else {
    assert.ok(
      args.length === 2 &&
        args[0] === '--model' &&
        /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(args[1])
    );
    const model = JSON.parse(lms(['ps', '--json'])).find(
      m => m.type === 'llm' && m.identifier === args[1]
    );
    assert.ok(
      model &&
        model.path === config.model &&
        model.engine === config.engine &&
        model.contextLength === config.contextLength
    );
  }

  const rows = [],
    start = performance.now(),
    cpu = process.cpuUsage();
  for (const { task, round, order } of pairs) {
    for (const arm of order) {
      const saved = replay?.rows[rows.length];
      // Score against the actual advice seen by this chat. A fresh server
      // may make a different intervention on the same evidence.
      const notes = {};
      if (arm === 'assisted') {
        const then = performance.now();
        notes.advice = replay ? saved.advice : await withServer(a => a(evidence(task), 1));
        notes.mcpMs = replay ? saved.mcpMs : Math.round(performance.now() - then);
        assert.ok(
          typeof notes.advice === 'string' && notes.advice.length > 0 && notes.advice.length < 8192
        );
        assert.ok(Number.isSafeInteger(notes.mcpMs) && notes.mcpMs >= 0);
      }
      const prompt = promptFor(task, arm, notes.advice);
      const answer = replay
        ? saved.answer
        : stripVTControlCharacters(
            lms([
              'chat',
              args[1],
              '--dont-fetch-catalog',
              '--reasoning',
              'off',
              '-s',
              system,
              '-p',
              prompt,
            ])
          ).trim();
      const row = {
        id: task.id,
        round,
        arm,
        promptHash: hash(prompt),
        ...notes,
        ...grade(task, answer),
      };
      if (replay) assert.deepEqual(saved, row);
      rows.push(row);
    }
  }
  const summary = summarize(rows);
  if (replay) return console.log(JSON.stringify(summary));
  console.log(
    JSON.stringify({
      status: 'COMPLETE',
      manifest: binding,
      summary,
      rows,
      digest: hash(JSON.stringify(rows)),
      wallMs: Math.round(performance.now() - start),
      runnerCpuUs: process.cpuUsage(cpu),
      runnerPeakKiB: process.resourceUsage().maxRSS,
    })
  );
}

run(process.argv.slice(2)).catch(() => {
  console.error('History benchmark failed. Check inputs, build and model configuration.');
  process.exitCode = 1;
});
