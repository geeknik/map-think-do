import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { hash, lms, withServer } from '../repair/run.js';
import { inspectEdit, read, revise, schedule, score } from './run.js';

const reminder =
  '\nReply only with KEEP or one line per changed export in the form name: expression. No explanations, fences or semicolons.';
const arms = ['plain', 'advised', 'plainReminder', 'advisedReminder'];
// Each arm appears once in each position and follows every other arm once per block.
const orders = [
  [0, 1, 3, 2],
  [1, 2, 0, 3],
  [2, 3, 1, 0],
  [3, 0, 2, 1],
];
const source = JSON.parse(read('./results.json'));
assert.equal(source.status, 'COMPLETE');
assert.equal(source.digest, hash(JSON.stringify(source.rows)));
assert.equal(source.manifest, hash(read('./manifest.json')));
assert.deepEqual(score(source.rows), source.summary);

const rejected = {
  empty: '',
  patch_limit: 'x'.repeat(1501),
  code_fence: '\x60\x60\x60js',
  line_format: 'Here is my patch',
  blank_line: 'tax: 0\n\nsubtotal: 0',
  unknown_export: 'missing: 1',
  duplicate_export: 'tax: 0\ntax: 1',
  expression_limit: 'tax: ' + '1'.repeat(385),
  semicolon: 'tax: 1;',
  unsupported_expression: 'tax: Math.random()',
};

function evaluate(item, base, text) {
  const { t, grade } = item;
  const { patch, reason } =
    text === 'KEEP' ? { patch: base, reason: null } : inspectEdit(t, base, text);
  const original = grade(base);
  const candidate = patch ? grade(patch) : original;
  const discarded = original.pass && !candidate.pass;
  return {
    answer: patch ? text : null,
    rejection: reason,
    discarded,
    ...(discarded ? original : candidate),
  };
}

async function inputs(index) {
  const item = schedule[index],
    row = source.rows[index];
  assert.equal(row.id, item.t.id);
  assert.equal(row.round, item.round);
  const base =
    row.first === null ? item.initial : inspectEdit(item.t, item.initial, row.first).patch;
  assert.ok(base);
  assert.deepEqual({ ...item.grade(base), invalid: row.first === null }, row.draft);
  const evidence = item.context(base);
  const advice = await withServer(advise => advise(evidence, 1));
  assert.equal(advice, row.advice);
  const assisted = evidence + '\nAdvisory notes:\n' + advice;
  const prompts = [evidence, assisted, evidence + reminder, assisted + reminder];
  return orders[index % 4].map(i => ({ item, base, index, arm: arms[i], prompt: prompts[i] }));
}

function record({ item, base, index, arm, prompt }, text) {
  return { index, arm, promptHash: hash(prompt), ...evaluate(item, base, text) };
}

function verifyRow(input, row) {
  const text = row.answer;
  if (text === null) {
    // The raw rejected text was deliberately dropped. Validate its category
    // and replay the fallback, without claiming to reconstruct that reply.
    assert.equal(typeof row.rejection, 'string');
    assert.ok(Object.hasOwn(rejected, row.rejection));
    assert.deepEqual(row, { ...record(input, null), rejection: row.rejection });
    return;
  }
  assert.equal(typeof text, 'string');
  assert.deepEqual(record(input, text), row);
}

function summarize(rows) {
  assert.equal(rows.length, schedule.length * arms.length);
  const totals = {};
  for (const arm of arms) {
    const group = rows.filter(r => r.arm === arm);
    assert.deepEqual(
      group.map(r => r.index),
      schedule.map((_, i) => i)
    );
    const count = fn => group.filter(fn).length;
    const reasons = {};
    for (const r of group) {
      if (r.rejection) {
        assert.equal(typeof r.rejection, 'string');
        assert.ok(Object.hasOwn(rejected, r.rejection));
        reasons[r.rejection] = (reasons[r.rejection] ?? 0) + 1;
      }
    }
    totals[arm] = {
      solved: count(r => r.solved),
      visible: count(r => r.pass),
      invalid: count(r => r.answer === null),
      kept: count(r => r.answer === 'KEEP'),
      discarded: count(r => r.discarded),
      reasons,
    };
  }
  return totals;
}

async function smoke() {
  for (const position of arms.keys()) {
    assert.equal(new Set(orders.map(order => order[position])).size, arms.length);
  }
  for (const order of orders) assert.deepEqual([...order].sort(), [0, 1, 2, 3]);
  const batch = await inputs(0);
  const byArm = Object.fromEntries(batch.map(x => [x.arm, x.prompt]));
  assert.equal(byArm.plainReminder, byArm.plain + reminder);
  assert.equal(byArm.advisedReminder, byArm.advised + reminder);
  assert.equal(byArm.advised, byArm.plain + '\nAdvisory notes:\n' + source.rows[0].advice);
  for (const [reason, text] of Object.entries(rejected)) {
    const row = record(batch[0], text);
    assert.equal(row.rejection, reason);
    assert.equal(row.answer, null);
    assert.equal(row.solved, source.rows[0].draft.solved);
    verifyRow(batch[0], row);
  }
  const keep = record(batch[0], 'KEEP');
  verifyRow(batch[0], keep);
  assert.throws(() => verifyRow(batch[1], keep));
  assert.throws(() => verifyRow(batch[0], { ...keep, answer: null, rejection: 'unknown' }));
  assert.ok(record(batch[0], 'tax: 0').discarded);
  assert.throws(() => summarize([]));
  console.log('Format smoke checks passed');
}

async function main(args) {
  if (args.length === 1 && args[0] === '--smoke') return smoke();
  const manifest = read('./format-manifest.json'),
    pinned = JSON.parse(manifest);
  for (const name of [
    'format.js',
    'run.js',
    'cases.js',
    'manifest.json',
    'results.json',
    '../repair/run.js',
    '../repair/cases.js',
  ]) {
    assert.equal(hash(read(name)), pinned.sources[name]);
  }
  if (args.length === 1 && args[0] === '--verify') {
    const report = JSON.parse(read('./format-results.json'));
    assert.equal(report.status, 'COMPLETE');
    assert.equal(report.manifest, hash(manifest));
    assert.equal(report.node, pinned.node);
    assert.equal(report.studyModel, true);
    assert.equal(report.digest, hash(JSON.stringify(report.rows)));
    assert.deepEqual(report.summary, summarize(report.rows));
    let n = 0;
    for (const index of schedule.keys()) {
      for (const input of await inputs(index)) verifyRow(input, report.rows[n++]);
    }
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
  const rows = [],
    start = performance.now(),
    cpu = process.cpuUsage();
  for (const index of schedule.keys()) {
    for (const input of await inputs(index)) {
      const answer = stripVTControlCharacters(
        lms([
          'chat',
          model,
          '--dont-fetch-catalog',
          '--reasoning',
          'off',
          '-s',
          revise,
          '-p',
          input.prompt,
        ])
      ).trim();
      rows.push(record(input, answer));
    }
    console.error('Drafts completed', index + 1);
  }
  console.log(
    JSON.stringify(
      {
        status: 'COMPLETE',
        manifest: hash(manifest),
        node: process.version,
        studyModel,
        summary: summarize(rows),
        digest: hash(JSON.stringify(rows)),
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
  console.error('Format benchmark failed', error.code ?? 'Check arguments, build and model');
  process.exitCode = 1;
});
