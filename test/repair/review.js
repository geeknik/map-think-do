import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { cases } from './cases.js';
import { grade, hash, lms, parse, publicTests, read, score, syntax, withServer } from './run.js';

// One independent review of each public pass in repair-v2 under each condition.
// Neither reviewer sees the source arm, correctness label or withheld tests.
const instructions =
  'Review this JavaScript function against its full specification, including edge cases. ' +
  'If correct, reply KEEP. Otherwise fix it using these rules. ' +
  syntax;
const source = JSON.parse(read('./results.json'));
assert.equal(source.status, 'COMPLETE');
assert.equal(source.manifest, hash(read('./manifest.json')));
assert.equal(source.digest, hash(JSON.stringify(source.rows)));
assert.deepEqual(score(source.rows), source.summary);
const plan = [];
for (const [index, row] of source.rows.entries()) {
  if (!row.publicPass) continue;
  const task = cases.find(t => t.id === row.id);
  const arms = ['plain', 'assisted'];
  if ((plan.length / 2) % 2) arms.reverse();
  for (const arm of arms) plan.push({ index, task, arm, original: row.patches.at(-1) });
}
assert.equal(plan.length, 78);

function evaluate({ index, task, arm, original }, answer) {
  const keep = answer === 'KEEP';
  if (!keep && answer !== null) assert.ok(parse(answer, task.args));
  const decision = keep
    ? 'keep'
    : answer === null
      ? 'invalid'
      : publicTests(task, answer).passed
        ? 'accept'
        : 'reject';
  // A reviewer cannot replace a passing patch with a rejected answer.
  const final = decision === 'accept' ? answer : original;
  const { solved, failures } = grade(task, [final]);
  return { index, arm, answer, decision, solved, failures };
}

function summarize(rows) {
  assert.equal(rows.length, plan.length);
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(row, evaluate(plan[i], row.answer));
  }
  const totals = {};
  for (const arm of ['plain', 'assisted']) {
    const group = rows.filter(r => r.arm === arm);
    const count = fn => group.filter(fn).length;
    const solved = count(r => r.solved);
    const fixed = count(r => r.solved && !source.rows[r.index].solved);
    const broken = count(r => !r.solved && source.rows[r.index].solved);
    assert.equal(solved, 31 + fixed - broken);
    totals[arm] = {
      solved,
      fixed,
      broken,
      ...Object.fromEntries(
        ['keep', 'invalid', 'accept', 'reject'].map(d => [d, count(r => r.decision === d)])
      ),
    };
  }
  const pairs = { both: 0, neither: 0, plainOnly: 0, assistedOnly: 0 };
  for (let i = 0; i < rows.length; i += 2) {
    const wins = rows.slice(i, i + 2).filter(r => r.solved);
    if (!wins.length) pairs.neither++;
    else if (wins.length === 2) pairs.both++;
    else pairs[wins[0].arm + 'Only']++;
  }
  return { ...totals, pairs };
}

async function promptFor({ task, original, arm }) {
  const context = [
    task.spec,
    'function fix(' + task.args + ')',
    'Passing tests for this return expression:',
    publicTests(task, original).feedback,
  ].join('\n');
  if (arm === 'plain') return context;
  const advice = await withServer(advise => advise(context, 1));
  assert.ok(advice.startsWith('Before accepting the fix,'));
  return context + '\nAdvisory notes:\n' + advice;
}

async function main(args) {
  if (args.length === 1 && args[0] === '--smoke') {
    const sample = plan.find(x => x.task.id === 'pages' && !source.rows[x.index].solved);
    const plain = await promptFor({ ...sample, arm: 'plain' });
    const assisted = await promptFor({ ...sample, arm: 'assisted' });
    assert.ok(assisted.startsWith(plain + '\nAdvisory notes:\n'));
    assert.match(assisted.slice(plain.length), /zero for argument 1/);
    assert.doesNotMatch(plain, /assisted|withheld|advisory|hidden/i);
    assert.equal(evaluate(sample, null).decision, 'invalid');
    assert.equal(evaluate(sample, 'KEEP').solved, false);
    assert.equal(evaluate(sample, '0').decision, 'reject');
    assert.equal(evaluate(sample, 'Math.max(1, Math.ceil(items / size))').solved, true);
    const kept = plan.map(p => evaluate(p, 'KEEP'));
    assert.equal(summarize(kept).pairs.both, 31);
    assert.throws(() => summarize(kept.slice(1)));
    assert.throws(() => evaluate(sample, 'process.exit()'));
    return console.log('Review smoke checks passed');
  }

  const manifest = read('./review-manifest.json');
  const pinned = JSON.parse(manifest);
  for (const name of ['run.js', 'review.js', 'cases.js', 'results.json', 'manifest.json']) {
    assert.equal(hash(read('./' + name)), pinned.sources[name]);
  }
  if (args.length === 1 && args[0] === '--verify') {
    const report = JSON.parse(read('./review-results.json'));
    assert.equal(report.status, 'COMPLETE');
    assert.equal(report.manifest, hash(manifest));
    assert.equal(report.node, pinned.node);
    assert.ok(report.studyModel);
    assert.equal(report.digest, hash(JSON.stringify(report.rows)));
    for (const [i, trial] of plan.entries()) {
      assert.equal(report.prompts[i], hash(await promptFor(trial)));
    }
    assert.deepEqual(summarize(report.rows), report.summary);
    return console.log(JSON.stringify(report.summary, null, 2));
  }
  const model = args[1];
  assert.ok(
    args.length === 2 && args[0] === '--model' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(model)
  );
  const loaded = JSON.parse(lms(['ps', '--json'])).find(
    m => m.type === 'llm' && m.identifier === model
  );
  assert.ok(loaded);
  const studyModel =
    loaded.path === pinned.model &&
    loaded.contextLength === pinned.contextLength &&
    loaded.engine === pinned.engine;
  const start = performance.now(),
    cpu = process.cpuUsage();
  const rows = [],
    prompts = [];
  for (const trial of plan) {
    const prompt = await promptFor(trial);
    prompts.push(hash(prompt));
    const answer = stripVTControlCharacters(
      lms([
        'chat',
        model,
        '--dont-fetch-catalog',
        '--reasoning',
        'off',
        '-s',
        instructions,
        '-p',
        prompt,
      ])
    ).trim();
    rows.push(evaluate(trial, answer === 'KEEP' || parse(answer, trial.task.args) ? answer : null));
    console.error('Reviews completed', rows.length);
  }
  console.log(
    JSON.stringify(
      {
        status: 'COMPLETE',
        manifest: hash(manifest),
        studyModel,
        node: process.version,
        summary: summarize(rows),
        digest: hash(JSON.stringify(rows)),
        prompts,
        rows,
        wallMs: Math.round(performance.now() - start),
        runnerCpuUs: process.cpuUsage(cpu),
        runnerPeakKiB: process.resourceUsage().maxRSS,
      },
      null,
      2
    )
  );
}

main(process.argv.slice(2)).catch(error => {
  console.error('Review failed', error.code ?? 'Check build, arguments and local model');
  process.exitCode = 1;
});
