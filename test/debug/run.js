import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { hash, lms, parse, withServer } from '../repair/run.js';
import { tickets } from './cases.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const policy = [
  'Fix the JavaScript modules to meet every stated contract, including edge cases.',
  'Output only changed files, one per line, in this format: name: expression',
  'Use the export name without .js, e.g. cost: price * count',
  'Each line replaces one return expression. Omitted modules stay unchanged.',
  'Only use parameters of that function, decimal numbers, true, false, parentheses,',
  '+ - * / % > < >= <= === !== && || ! ternary and Math.min/max/floor/ceil/round/abs/sign/trunc.',
  'No code fences, comments, return keyword or semicolons. Max 384 characters per expression.',
].join(' ');
const route = [
  'You have one revision left. Decide whether to call map-think-do before revising.',
  'It can suggest which reported failure or missing boundary to check. It cannot run tests or see hidden cases.',
  'Reply ASK if that extra call would help or SKIP to review on your own. Output one word only.',
].join(' ');
const revise = policy + ' You may also reply KEEP to retain all current expressions.';
const entries = (t, get) => Object.fromEntries(t.files.map(f => [f.name, get(f)]));

// Interpret only edits to known exports. A malformed line rejects the entire patch.
function inspectEdit(t, current, text) {
  const reject = reason => ({ patch: null, reason });
  if (typeof text !== 'string' || !text) return reject('empty');
  if (text.length > 1500) return reject('patch_limit');
  const seen = new Set();
  const next = { ...current };
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-zA-Z]+):\s*(.+)$/.exec(line.trim());
    if (!match) {
      if (!line.trim()) return reject('blank_line');
      if (line.trim().startsWith('```')) return reject('code_fence');
      return reject('line_format');
    }
    const f = t.files.find(x => x.name === match[1]);
    if (!f) return reject('unknown_export');
    if (seen.has(f.name)) return reject('duplicate_export');
    if (match[2].length > 384) return reject('expression_limit');
    if (match[2].endsWith(';')) return reject('semicolon');
    if (!parse(match[2], f.args)) return reject('unsupported_expression');
    next[f.name] = match[2];
    seen.add(f.name);
  }
  return { patch: next, reason: null };
}

function edit(t, current, text) {
  return inspectEdit(t, current, text).patch;
}

function compile(t, patch) {
  return entries(t, f => {
    const fn = parse(patch[f.name], f.args);
    assert.ok(fn);
    return (...xs) => fn(xs);
  });
}

// Trace reference calls, including intermediates that a later stage could mask.
// Test each module on those same inputs even if an earlier edit changed its output.
function fixture(t) {
  const gold = compile(
    t,
    entries(t, f => f.after)
  );
  const checks = entries(t, () => new Map());
  const trace = entries(t, f => (...args) => {
    const expected = gold[f.name](...args);
    checks[f.name].set(JSON.stringify(args), { args, expected });
    return expected;
  });
  const outputs = t.domain.map(xs => t.main(trace, ...xs));
  const inputs = new Set(t.domain.map(String));
  assert.equal(inputs.size, t.domain.length);
  assert.ok(t.visible.every(xs => inputs.has(String(xs))));
  const initial = entries(t, f => f.before);
  function visible(patch) {
    const actual = compile(t, patch);
    return t.visible.map(xs => {
      const want = t.main(gold, ...xs),
        got = t.main(actual, ...xs);
      return { ok: want === got, line: '(' + xs + ') expected ' + want + ', got ' + got };
    });
  }
  function grade(patch) {
    const actual = compile(t, patch);
    const integration = t.domain.filter((xs, i) => t.main(actual, ...xs) !== outputs[i]).length;
    const modules = entries(
      t,
      f => [...checks[f.name].values()].filter(c => actual[f.name](...c.args) !== c.expected).length
    );
    const pass = visible(patch).every(c => c.ok);
    const solved = !integration && Object.values(modules).every(n => !n);
    return { pass, integration, modules, solved };
  }
  function context(patch) {
    const files = t.files.map(
      f =>
        f.name +
        '.js\nexport function ' +
        f.name +
        '(' +
        f.args +
        ') { return ' +
        patch[f.name] +
        '; }'
    );
    return [
      t.issue,
      ...files,
      'service.js (read only, exports injected as first argument)',
      'function ' + t.main.toString(),
      'Visible service tests:',
      ...visible(patch).map(c => c.line),
    ].join('\n');
  }
  const broken = grade(initial);
  assert.ok(!broken.pass && Object.values(broken.modules).filter(Boolean).length >= 2);
  assert.ok(grade(entries(t, f => f.after)).solved);
  return { t, initial, context, grade, checks: entries(t, f => checks[f.name].size) };
}

const suite = tickets.map(fixture);
const schedule = [1, 2].flatMap(round =>
  suite.map((item, i) => ({
    ...item,
    round,
    order: (round + i) % 2 ? ['plain', 'advised'] : ['advised', 'plain'],
  }))
);

function score(rows) {
  assert.equal(rows.length, schedule.length);
  const totals = {};
  const callsPerTicket = { draft: 1, plain: 2, advised: 2, selective: 3 };
  for (const arm of ['draft', 'plain', 'advised', 'selective']) {
    const group = rows.map(r =>
      arm === 'selective' ? r[r.choice === 'ASK' ? 'advised' : 'plain'] : r[arm]
    );
    const count = key => group.filter(g => g[key]).length;
    totals[arm] = {
      solved: count('solved'),
      visible: count('pass'),
      invalid: count('invalid'),
      discarded: count('discarded'),
      modelCalls: rows.length * callsPerTicket[arm],
      toolCalls:
        arm === 'advised'
          ? rows.length
          : arm === 'selective'
            ? rows.filter(r => r.choice === 'ASK').length
            : 0,
    };
  }
  const pairs = { both: 0, neither: 0, plainOnly: 0, selectiveOnly: 0 };
  for (const r of rows) {
    const a = r.plain.solved,
      b = r.choice === 'ASK' ? r.advised.solved : a;
    pairs[a && b ? 'both' : !a && !b ? 'neither' : a ? 'plainOnly' : 'selectiveOnly']++;
  }
  return { ...totals, pairs, invalidChoices: rows.filter(r => !r.choice).length };
}

// On replay use the recorded, sanitized answers and reissue the real MCP call.
// Invalid answers are stored as null. Never execute raw model output.
async function trial(item, chat, saved, diagnostics) {
  const { t, initial, context, grade, round, order } = item;
  const row = { id: t.id, round, order };
  const timings = {};
  function ask(key, system, prompt) {
    const start = performance.now();
    const text = saved ? saved[key] : chat(system, prompt);
    timings[key] = Math.round(performance.now() - start);
    return text;
  }
  const draft = ask('first', policy, context(initial));
  const { patch: submitted, reason } = inspectEdit(t, initial, draft);
  if (diagnostics) row.rejections = { draft: reason };
  const base = submitted ?? initial;
  row.first = submitted ? draft : null;
  row.draft = { ...grade(base), invalid: !submitted };
  const evidence = context(base);
  const decision = ask('choice', route, evidence);
  row.choice = ['ASK', 'SKIP'].includes(decision) ? decision : null;
  // Observe both potential revisions, even after SKIP. Only the chosen path
  // contributes to selective. No reviewer sees the decision or the other answer.
  for (const arm of order) {
    let prompt = evidence;
    if (arm === 'advised') {
      const start = performance.now();
      const advice = await withServer(advise => advise(evidence, 1));
      timings.mcp = Math.round(performance.now() - start);
      row.advice = advice;
      prompt += '\nAdvisory notes:\n' + advice;
    }
    const answer = ask(arm + 'Edit', revise, prompt);
    const { patch, reason } =
      answer === 'KEEP' ? { patch: base, reason: null } : inspectEdit(t, base, answer);
    if (diagnostics) row.rejections[arm] = reason;
    const discarded = !!patch && row.draft.pass && !grade(patch).pass;
    row[arm + 'Edit'] = patch ? answer : null;
    row[arm] = { ...grade(discarded || !patch ? base : patch), invalid: !patch, discarded };
  }
  if (saved) {
    assert.deepEqual(Object.keys(saved.ms).sort(), Object.keys(timings).sort());
    for (const n of Object.values(saved.ms)) assert.ok(Number.isSafeInteger(n) && n >= 0);
    assert.deepEqual({ ...row, ms: saved.ms }, saved);
  }
  return { ...row, ms: timings };
}

async function smoke() {
  const item = schedule[0],
    { t, initial, grade } = item;
  const correct = t.files.map(f => f.name + ': ' + f.after).join('\n');
  assert.ok(grade(edit(t, initial, correct)).solved);
  for (const bad of [
    '',
    'subtotal: process.exit()',
    'tax: 0\ntax: 1',
    'other: 42',
    correct + '\ninvalid',
    'tax: net;',
  ]) {
    assert.equal(edit(t, initial, bad), null);
  }
  const answers = ['invalid', 'ASK', 'KEEP', correct];
  const row = await trial(item, () => answers.shift());
  assert.ok(row.draft.invalid && !row.plain.solved && row.advised.solved);
  assert.match(row.advice, /failing check/);
  await trial(item, null, row);
  await assert.rejects(trial(item, null, { ...row, id: 'tampered' }));
  const skip = [correct, 'SKIP', 'tax: 9999', 'KEEP'];
  const pass = await trial(item, () => skip.shift(), undefined, true);
  assert.deepEqual(pass.rejections, { draft: null, plain: null, advised: null });
  const rejected = ['unknown: 1', 'ASK', 'tax: 0;', 'tax: 1\ntax: 2'];
  const failed = await trial(item, () => rejected.shift(), undefined, true);
  assert.deepEqual(failed.rejections, {
    draft: 'unknown_export',
    plain: 'semicolon',
    advised: 'duplicate_export',
  });
  assert.equal(failed.first, null);
  assert.equal(failed.advisedEdit, null);
  assert.ok(pass.plain.discarded && pass.plain.solved && pass.advised.solved);
  assert.throws(() => score([row]));
  const mixed = schedule.map(() => ({ ...row, choice: 'SKIP' }));
  mixed[0] = row;
  mixed[1].choice = null;
  const result = score(mixed);
  assert.equal(result.selective.solved, 1);
  assert.equal(result.selective.toolCalls, 1);
  assert.equal(result.pairs.selectiveOnly, 1);
  assert.equal(result.invalidChoices, 1);
  // Masking an error in a downstream module must still fail the contract.
  const inventory = suite.find(s => s.t.id === 'inventory');
  const masked = entries(inventory.t, f => (f.name === 'available' ? f.before : f.after));
  const partial = inventory.grade(masked);
  assert.ok(!partial.integration && partial.modules.available > 0 && !partial.solved);
  console.log(
    'Debug smoke passed',
    JSON.stringify(suite.map(s => [s.t.id, s.t.visible.length, s.t.domain.length, s.checks]))
  );
}

async function main(args) {
  if (args.length === 1 && args[0] === '--smoke') return smoke();
  const manifest = read('./manifest.json'),
    pinned = JSON.parse(manifest);
  // The original debug-v1 runner is at eb55597. The format study pins
  // the current shared evaluator and the original observations separately.
  const replay = JSON.parse(read('./format-manifest.json'));
  assert.equal(hash(read('./run.js')), replay.sources['run.js']);
  assert.equal(hash(manifest), replay.sources['manifest.json']);
  for (const name of ['cases.js', '../repair/run.js', '../repair/cases.js']) {
    assert.equal(hash(read(name)), pinned.sources[name]);
  }
  if (args.length === 1 && args[0] === '--verify') {
    assert.equal(hash(read('./results.json')), replay.sources['results.json']);
    const report = JSON.parse(read('./results.json'));
    assert.equal(report.status, 'COMPLETE');
    assert.equal(report.manifest, hash(manifest));
    assert.equal(report.node, pinned.node);
    assert.equal(report.digest, hash(JSON.stringify(report.rows)));
    assert.ok(report.studyModel);
    assert.deepEqual(score(report.rows), report.summary);
    for (const [i, item] of schedule.entries()) await trial(item, null, report.rows[i]);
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
  const chat = (system, prompt) =>
    stripVTControlCharacters(
      lms(['chat', model, '--dont-fetch-catalog', '--reasoning', 'off', '-s', system, '-p', prompt])
    ).trim();
  const start = performance.now(),
    cpu = process.cpuUsage();
  const rows = [];
  for (const item of schedule) {
    rows.push(await trial(item, chat, undefined, true));
    console.error('Pairs completed', rows.length);
  }
  console.log(
    JSON.stringify(
      {
        status: 'COMPLETE',
        evaluator: hash(read('./run.js')),
        manifest: hash(manifest),
        studyModel,
        node: process.version,
        summary: score(rows),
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
export { inspectEdit, read, revise, schedule, score };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error('Multi-file benchmark failed', error.code ?? 'Check arguments, build and model');
    process.exitCode = 1;
  });
}
