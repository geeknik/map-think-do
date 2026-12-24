import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { hash, lms, parse, syntax } from '../repair/run.js';
import { cases } from './cases.js';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const system =
  'Repair the isolated decision in a historical JavaScript or TypeScript bug. ' + syntax;
const arms = ['plain', 'previous', 'current'];
// All six permutations each round. Rotate each case through all three positions.
const rounds = [1, 2, 3];
const schedule = rounds.flatMap(round =>
  cases.map((task, i) => {
    const order = i % 2 ? [...arms].reverse() : arms;
    const offset = (Math.floor(i / 2) + round - 1) % 3;
    return { task, round, order: [...order.slice(offset), ...order.slice(0, offset)] };
  })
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

function grade(t, answer) {
  const fn = parse(answer, t.args);
  const fails = x => !fn || fn(x) !== t.fixed(...x);
  const failures = t.inputs.filter(fails).length;
  return {
    answer: fn ? answer : null,
    visible: !t.visible.some(fails),
    failures,
    solved: failures === 0,
  };
}

function pins() {
  const files = [
    'cases.js',
    'run.js',
    '../repair/run.js',
    '../repair/cases.js',
    '../../package-lock.json',
  ];
  assert.equal(new Set(cases.map(t => t.id)).size, 6);
  assert.equal(cases.length, 6);
  const domain = cases.map(t => {
    const all = new Set(t.inputs.map(x => JSON.stringify(x)));
    assert.equal(all.size, t.inputs.length);
    assert.equal(t.visible.length, 2);
    assert.ok(t.visible.every(x => all.has(JSON.stringify(x))));
    const fails = x => t.old(...x) !== t.fixed(...x);
    assert.deepEqual(t.visible.map(fails), [true, false]);
    assert.ok(grade(t, t.witness).solved);
    assert.ok(!evidence(t).includes(t.after));
    return {
      id: t.id,
      total: all.size,
      oldFailures: t.inputs.filter(fails).length,
      evidenceHash: hash(evidence(t)),
    };
  });
  return {
    sources: Object.fromEntries(files.map(file => [file, hash(read(file))])),
    domain,
    arms,
    rounds: rounds.length,
    triples: schedule.length,
    modelCalls: schedule.length * 3,
    mcpCalls: schedule.length * 2,
  };
}

// Only use trusted, independently built checkouts. The identical repair
// helper in each resolves its own server relative to its module URL.
function buildHash(root) {
  const dir = resolve(root, 'dist');
  const files = readdirSync(dir, { recursive: true })
    .filter(f => f.endsWith('.js'))
    .sort();
  assert.ok(files.includes('index.js'));
  return hash(files.map(f => f + ':' + hash(readFileSync(resolve(dir, f))) + '\n').join(''));
}

async function servers(config, paths) {
  const result = {};
  for (const [i, arm] of ['previous', 'current'].entries()) {
    const root = paths[i];
    assert.equal(buildHash(root), config.servers[arm].sha256);
    for (const file of ['package-lock.json', 'test/repair/run.js', 'test/repair/cases.js']) {
      assert.equal(hash(readFileSync(resolve(root, file))), hash(read('../../' + file)));
    }
    result[arm] = (
      await import(pathToFileURL(resolve(root, 'test/repair/run.js')).href)
    ).withServer;
  }
  return result;
}

function summarize(rows) {
  assert.equal(rows.length, schedule.length * 3);
  const totals = Object.fromEntries(
    arms.map(arm => {
      const group = rows.filter(r => r.arm === arm);
      return [
        arm,
        {
          solved: group.filter(r => r.solved).length,
          visible: group.filter(r => r.visible).length,
          rejected: group.filter(r => r.answer === null).length,
        },
      ];
    })
  );
  const tally = () => ({ both: 0, currentOnly: 0, otherOnly: 0, neither: 0 });
  const vsPrevious = tally(),
    vsPlain = tally(),
    changedAdvice = tally();
  for (const [i, { task, round, order }] of schedule.entries()) {
    const triple = {};
    for (const [j, arm] of order.entries()) {
      const r = rows[i * 3 + j];
      assert.deepEqual([r.id, r.round, r.arm], [task.id, round, arm]);
      triple[arm] = r;
    }
    function compare(other, counts) {
      const key = triple.current.solved
        ? other.solved
          ? 'both'
          : 'currentOnly'
        : other.solved
          ? 'otherOnly'
          : 'neither';
      counts[key]++;
    }
    compare(triple.previous, vsPrevious);
    compare(triple.plain, vsPlain);
    if (triple.current.advice !== triple.previous.advice) compare(triple.previous, changedAdvice);
  }
  return { totals, vsPrevious, vsPlain, changedAdvice };
}

function smoke() {
  pins();
  for (const round of rounds)
    assert.equal(new Set(schedule.filter(s => s.round === round).map(s => s.order.join())).size, 6);
  for (const task of cases) {
    for (const arm of arms)
      assert.equal(
        new Set(schedule.filter(s => s.task === task).map(s => s.order.indexOf(arm))).size,
        3
      );
    for (const answer of [null, '', 'process.exit()', 'Math.random()', 'true;', '0'.repeat(385)])
      assert.equal(grade(task, answer).answer, null);
  }
  const overfit = grade(cases[0], 'weekday === 6 ? 2 : 1');
  assert.ok(overfit.visible && !overfit.solved);
  const rows = schedule.flatMap(({ task, round, order }) =>
    order.map(arm => ({ id: task.id, round, arm, ...grade(task, task.witness) }))
  );
  rows[1] = { ...rows[1], ...grade(cases[0], null), advice: 'old' };
  rows[5] = { ...rows[5], ...grade(cases[1], null) };
  const result = summarize(rows);
  assert.equal(result.vsPrevious.currentOnly, 1);
  assert.equal(result.changedAdvice.currentOnly, 1);
  assert.equal(result.vsPlain.currentOnly, 1);
  assert.throws(() => summarize(rows.slice(1)));
  assert.throws(() => summarize([...rows].reverse()));
  console.log('Comparison smoke checks passed');
}

async function main(args) {
  const [mode, id, ...paths] = args;
  if (args.length === 1 && mode === '--smoke') return smoke();
  if (args.length === 1 && mode === '--pins') return console.log(JSON.stringify(pins()));
  if (args.length === 2 && mode === '--build-hash') return console.log(buildHash(id));
  const verify = args.length === 1 && mode === '--verify';
  assert.ok(
    verify ||
      (mode === '--model' && paths.length === 2 && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id))
  );
  const manifest = read('manifest.json'),
    config = JSON.parse(manifest);
  assert.deepEqual(config.pins, pins());
  const binding = hash(manifest);
  const saved = verify ? JSON.parse(read('results.json')) : null;
  if (verify) {
    assert.equal(saved.status, 'COMPLETE');
    assert.equal(saved.manifest, binding);
    assert.equal(saved.digest, hash(JSON.stringify(saved.rows)));
    assert.deepEqual(saved.summary, summarize(saved.rows));
  } else {
    const model = JSON.parse(lms(['ps', '--json'])).find(
      m => m.identifier === id && m.type === 'llm'
    );
    assert.ok(
      model &&
        model.path === config.model &&
        model.engine === config.engine &&
        model.contextLength === config.contextLength
    );
  }
  const clients = verify ? null : await servers(config, paths);
  const rows = [],
    start = performance.now(),
    cpu = process.cpuUsage();
  for (const { task, round, order } of schedule) {
    const thought = evidence(task);
    for (const arm of order) {
      const prior = saved?.rows[rows.length];
      const notes = {};
      if (arm !== 'plain') {
        const then = performance.now();
        notes.advice = verify ? prior.advice : await clients[arm](advise => advise(thought, 1));
        notes.mcpMs = verify ? prior.mcpMs : Math.round(performance.now() - then);
        assert.ok(
          typeof notes.advice === 'string' && notes.advice.length > 0 && notes.advice.length < 8192
        );
        assert.ok(Number.isSafeInteger(notes.mcpMs) && notes.mcpMs >= 0);
      }
      const prompt =
        thought +
        (notes.advice ? '\nAdvisory notes:\n' + notes.advice : '') +
        '\nReply with only the replacement expression. No semicolon or explanation.';
      const then = performance.now();
      const answer = verify
        ? prior.answer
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
      const modelMs = verify ? prior.modelMs : Math.round(performance.now() - then);
      assert.ok(Number.isSafeInteger(modelMs) && modelMs >= 0);
      const row = {
        id: task.id,
        round,
        arm,
        promptHash: hash(prompt),
        ...notes,
        modelMs,
        ...grade(task, answer),
      };
      if (verify) assert.deepEqual(prior, row);
      rows.push(row);
    }
  }
  const summary = summarize(rows);
  if (verify) return console.log(JSON.stringify(summary));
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

main(process.argv.slice(2)).catch(() => {
  console.error(
    'Comparison failed. Check arguments, frozen files, builds and model configuration.'
  );
  process.exitCode = 1;
});
