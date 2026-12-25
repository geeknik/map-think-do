// One discovery pass, then paired repairs with and without its saved failures.
// Never execute model text. The bounded expression interpreter is shared with repair-v1.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { hash, lms, parse, syntax } from '../repair/run.js';
import { loaded, model, pins, session } from '../recall/run.js';
import { cases } from './cases.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const read = f => readFileSync(join(here, f), 'utf8');
const digest = x => hash(JSON.stringify(x));
const elapsed = start => Math.round(performance.now() - start);
const run = 'prospective-v1';
const output = 'test-results/' + run;
const key = t => 'prospective.' + t.id + '.v1';
const system =
  'Repair the JavaScript function for the entire specification. Arguments are integers or booleans. ' +
  syntax;
const scalar = x =>
  typeof x === 'boolean' ||
  (Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER && !Object.is(x, -0));

function plan(source_commit) {
  const { sources, serverSource, build } = pins([]);
  for (const f of ['run.js', 'cases.js']) sources['test/prospective/' + f] = hash(read(f));
  assert.equal(new Set(cases.map(t => t.id)).size, 20);
  assert.equal(cases.length, 20);
  const domain = cases.map(t => {
    const fn = parse(t.bug, t.args);
    const keys = new Set(t.inputs.map(xs => JSON.stringify(xs)));
    assert.equal(keys.size, t.inputs.length);
    assert.equal(t.public.length, 2);
    assert.equal(t.public.filter(xs => fn(xs) !== t.oracle(...xs)).length, 1);
    assert.ok(t.public.every(xs => keys.has(JSON.stringify(xs))));
    const answers = t.inputs.map(xs => {
      assert.ok(xs.every(scalar) && xs.length === t.args.length);
      const value = t.oracle(...xs);
      assert.ok(scalar(value));
      return value;
    });
    return {
      id: t.id,
      count: t.inputs.length,
      inputs: digest(t.inputs),
      answers: digest(answers),
      public: t.public,
    };
  });
  return {
    schema: 1,
    run,
    output,
    source_commit,
    sources,
    serverSource,
    build,
    hypothesis:
      'H13. On all 20 new synthetic bugs, adding saved checks to a public-test repair loop increases the count of full passes. Ties fail. Withholding a patch never counts as solving a task.',
    domain,
    scope:
      'One discovery chat and one new first repair per task in fixture order, with all discovery chats completed first. No menus, supplied fixes, exclusions or adaptive sampling. Descriptive only.',
    history:
      'For each parseable discovery reply, save the first nonpublic mismatch with a representable output in fixture order, even if a public test failed. Otherwise no history. Store the same single report per key via feedback and local JSON. Close the writer. No later writes to feedback.',
    protocol:
      'One shared fresh first repair. Invalid or public-failing replies get one shared retry with public feedback only. Otherwise only a saved failure triggers one targeted retry with that test. No further retry. Enforce public checks and, for history clients, saved checks on the last proposal.',
    control:
      'Read each key by fresh MCP process and JSON independently. Submit measured outputs to MCP, compare with direct JSON equality and require matching decisions. Identical prompts share a model draw. No backend accuracy comparison.',
    scoring:
      'Strict equality on all fixture inputs. Withhold invalid replies, public failures and, for history clients, failed or unrepresentable saved checks. Invalid syntax stored as null. Count full passes, wrong returns, withheld and paired changes across all 20. No full-domain score feeds a repair.',
    timing:
      'Integer ms per chat including CLI overhead, file reads, MCP sessions including startup and close (excluding chats), setup and wall. Node runner CPU and peak RSS exclude children. No speed claim.',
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
      wallSeconds: 1800,
      cpuSecondsPerProcess: 240,
      runnerHeapMiB: 512,
      fileKiB: 8192,
      chatSeconds: 60,
      chatOutputBytes: 65536,
      transportRetries: 0,
      maxChats: 60,
    },
  };
}

function prompt(t) {
  return [
    t.spec,
    'function fix(' + t.args.join(', ') + ') { return ' + t.bug + '; }',
    ...t.public.map(xs => '(' + xs + ') should return ' + t.oracle(...xs)),
  ].join('\n');
}
function ask(t, p, previous, id, stub) {
  const start = performance.now();
  const raw = previous
    ? previous.answer
    : id
      ? stripVTControlCharacters(
          lms(['chat', id, '--dont-fetch-catalog', '--reasoning', 'off', '-s', system, '-p', p])
        ).trim()
      : stub;
  const ms = previous ? previous.ms : elapsed(start);
  assert.ok(Number.isSafeInteger(ms) && ms >= 0);
  const fn = parse(raw, t.args);
  const failures = t.inputs.reduce((n, xs) => n + Number(!fn || fn(xs) !== t.oracle(...xs)), 0);
  const reason = !fn
    ? 'invalid'
    : t.public.some(xs => fn(xs) !== t.oracle(...xs))
      ? 'public'
      : null;
  const reply = { promptHash: digest([system, p]), answer: fn ? raw : null, ms, reason, failures };
  if (previous) assert.deepEqual(reply, previous);
  return reply;
}

function discover(t, reply) {
  const fn = parse(reply.answer, t.args);
  if (!fn) return null;
  const visible = new Set(t.public.map(xs => JSON.stringify(xs)));
  for (const inputs of t.inputs) {
    if (visible.has(JSON.stringify(inputs))) continue;
    const actual = fn(inputs),
      expected = t.oracle(...inputs);
    if (actual !== expected && scalar(actual)) return { key: key(t), inputs, expected, actual };
  }
  return null;
}

function step(call, t, regression_results) {
  return call('map-think-do', {
    thought: t.spec,
    thought_number: regression_results ? 2 : 1,
    total_thoughts: 2,
    next_thought_needed: !regression_results,
    regression_key: key(t),
    regression_results,
  });
}
async function seed(home, discovery) {
  const records = discovery.flatMap(d => (d.example ? [d.example] : []));
  writeFileSync(join(home, 'history.json'), JSON.stringify(records), { mode: 0o600, flag: 'wx' });
  await session(home, async call => {
    for (const counterexample of records) {
      const { session_id } = await call('map-think-do', {
        thought: 'Regression from a previous repair.',
        thought_number: 1,
        total_thoughts: 1,
        next_thought_needed: false,
      });
      const r = await call('map-think-do-feedback', {
        session_id,
        outcome: 'failure',
        score: 0,
        counterexample,
      });
      assert.equal(r.outcome_persisted, true);
    }
  });
  return records.length;
}

async function check(home, t, reply, call) {
  const start = performance.now();
  const local = JSON.parse(readFileSync(join(home, 'history.json'), 'utf8')).find(
    c => c.key === key(t)
  );
  const fileMs = elapsed(start);
  const { regression_checks: lookup } = await step(call, t);
  if (!local) {
    assert.deepEqual(lookup, { status: 'no_match', cases: [] });
    return { decision: 'absent', fileMs };
  }
  const { inputs, expected, actual } = local;
  assert.deepEqual(lookup, { status: 'matched', cases: [{ inputs, expected, actual }] });
  const saved = lookup.cases[0];
  const fn = parse(reply.answer, t.args);
  if (!fn) return { decision: 'invalid', fileMs };
  const value = fn(saved.inputs);
  if (!scalar(value)) return { decision: 'unrepresentable', fileMs, saved };
  const row = { inputs: saved.inputs, expected: saved.expected, outputs: [value] };
  const { regression_checks: checks } = await step(call, t, [row]);
  const equal = fn(local.inputs) === local.expected;
  assert.deepEqual(checks.cases, lookup.cases);
  assert.deepEqual(
    checks.review,
    equal
      ? { status: 'passed', passed: [1], failed: [] }
      : { status: 'retry', passed: [], failed: [{ candidate: 1, cases: [1] }] }
  );
  return { decision: checks.review.status, fileMs, saved };
}

function retryPrompt(t, first, example) {
  const lines = [prompt(t), 'Fix your previous attempt: ' + (first.answer ?? 'invalid expression')];
  if (example)
    lines.push(
      'Failed saved check: (' + example.inputs + ') should return ' + example.expected + '.'
    );
  else if (first.answer) {
    const fn = parse(first.answer, t.args);
    for (const xs of t.public)
      lines.push('(' + xs + ') returned ' + fn(xs) + ', expected ' + t.oracle(...xs) + '.');
  } else lines.push('Follow the expression format exactly.');
  return lines.join('\n');
}

function outcome(reply, review) {
  if (reply.reason) return reply.reason;
  if (review === 'retry' || review === 'unrepresentable') return 'saved';
  return reply.failures ? 'wrong' : 'solved';
}

async function trial(home, t, example, previous, id) {
  const first = ask(
    t,
    prompt(t),
    previous?.first,
    id,
    t.id === 'bounce' ? 'ticks === 4 ? 2 : ticks' : t.bug
  );
  let chatMs = 0;
  const begin = performance.now();
  const result = await session(home, async call => {
    const a = await check(home, t, first, call);
    const kind = first.reason
      ? 'public'
      : a.decision === 'retry' || a.decision === 'unrepresentable'
        ? 'targeted'
        : null;
    let retry = null,
      b = null;
    if (kind) {
      const p = retryPrompt(t, first, kind === 'targeted' ? a.saved : null);
      if (kind === 'targeted') assert.equal(p, retryPrompt(t, first, example));
      const start = performance.now();
      retry = ask(t, p, previous?.retry, id, 'invalid()');
      chatMs = elapsed(start);
      b = await check(home, t, retry, call);
    }
    const plain = outcome(kind === 'public' ? retry : first);
    const checked = outcome(retry ?? first, (b ?? a).decision);
    return {
      id: t.id,
      first,
      initialReview: a.decision,
      kind,
      retry,
      finalReview: b?.decision ?? null,
      plain,
      checked,
      fileMs: a.fileMs + (b?.fileMs ?? 0),
    };
  });
  result.mcpMs = Math.max(0, elapsed(begin) - chatMs - result.fileMs);
  if (previous) {
    for (const f of ['fileMs', 'mcpMs']) {
      assert.ok(Number.isSafeInteger(previous[f]) && previous[f] >= 0);
      result[f] = previous[f];
    }
    assert.deepEqual(result, previous);
  }
  return result;
}

function summarize(discovery, rows) {
  const count = fn => rows.filter(fn).length;
  const group = f => {
    const names = ['solved', 'wrong', 'invalid', 'public', 'saved'];
    const counts = Object.fromEntries(names.map(k => [k, count(r => f(r) === k)]));
    assert.equal(
      Object.values(counts).reduce((x, y) => x + y, 0),
      20
    );
    return counts;
  };
  const time = fn => rows.reduce((n, r) => n + fn(r), 0);
  const history = discovery.filter(d => d.example).length;
  return {
    history,
    discoverySolved: discovery.filter(d => d.reply.failures === 0).length,
    discoveryInvalid: discovery.filter(d => d.reply.reason === 'invalid').length,
    first: group(r => outcome(r.first)),
    plain: group(r => r.plain),
    checked: group(r => r.checked),
    publicRetries: count(r => r.kind === 'public'),
    targetedRetries: count(r => r.kind === 'targeted'),
    gains: count(r => r.checked === 'solved' && r.plain !== 'solved'),
    losses: count(r => r.checked !== 'solved' && r.plain === 'solved'),
    discoveryMs: discovery.reduce((n, d) => n + d.reply.ms, 0),
    firstMs: time(r => r.first.ms),
    publicRetryMs: time(r => (r.kind === 'public' ? r.retry.ms : 0)),
    targetedRetryMs: time(r => (r.kind === 'targeted' ? r.retry.ms : 0)),
    fileMs: time(r => r.fileMs),
    mcpMs: time(r => r.mcpMs),
  };
}

function save(dir, file, data) {
  const path = join(dir, file);
  writeFileSync(path + '.tmp', JSON.stringify(data) + '\n', {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
  renameSync(path + '.tmp', path);
}

function preflight(raw, config, id) {
  assert.match(config.source_commit, /^[0-9a-f]{40}$/);
  assert.equal(raw, read('manifest.json'));
  assert.deepEqual(config, plan(config.source_commit));
  if (id) {
    assert.equal(process.version, config.node);
    assert.equal(
      hash(readFileSync(execFileSync('which', ['lms'], { encoding: 'utf8' }).trim())),
      config.cliSha256
    );
    assert.ok(lms(['runtime', 'ls']).includes(config.engine));
    loaded(id);
  }
}

async function main([mode, arg, ...extra]) {
  assert.ok(['--plan', '--preflight', '--model', '--verify', '--smoke'].includes(mode));
  assert.ok(!extra.length && Boolean(arg) === ['--plan', '--preflight', '--model'].includes(mode));
  if (mode === '--plan') return console.log(JSON.stringify(plan(arg)));
  const smoke = mode === '--smoke',
    sampling = mode === '--model';
  const raw = smoke ? '' : read('manifest.json');
  const config = smoke ? plan('smoke') : JSON.parse(raw);
  if (!smoke) preflight(raw, config, arg);
  if (mode === '--preflight') return;
  const saved = mode === '--verify' ? JSON.parse(read('results.json')) : null;
  if (mode === '--verify') {
    assert.ok(saved);
    assert.equal(saved.status, 'COMPLETE');
    assert.equal(saved.manifest, hash(raw));
    const { digest: expected, ...body } = saved;
    assert.equal(digest(body), expected);
    assert.equal(saved.discovery.length, 20);
    assert.equal(saved.rows.length, 20);
  }
  const dir = join(here, '../..', output);
  if (sampling) {
    mkdirSync(join(dir, '..'), { recursive: true });
    mkdirSync(dir, { mode: 0o700 });
    save(dir, 'status', { status: 'IN_PROGRESS', manifest: hash(raw) });
  }
  const start = performance.now();
  const home = mkdtempSync(join(tmpdir(), 'mtd-prospective-'));
  try {
    const discovery = cases.map((t, i) => {
      const reply = ask(t, prompt(t), saved?.discovery[i].reply, arg, t.bug);
      const row = { id: t.id, reply, example: discover(t, reply) };
      if (saved) assert.deepEqual(row, saved.discovery[i]);
      if (sampling)
        save(dir, 'progress', { phase: 'discovery', completed: i + 1, total: cases.length });
      return row;
    });
    const before = performance.now();
    const reports = await seed(home, discovery);
    const setupMs = elapsed(before);
    const rows = [];
    for (const [i, t] of cases.entries()) {
      rows.push(await trial(home, t, discovery[i].example, saved?.rows[i], arg));
      if (sampling)
        save(dir, 'progress', { phase: 'repair', completed: rows.length, total: cases.length });
    }
    const summary = summarize(discovery, rows);
    assert.equal(reports, summary.history);
    assert.ok(
      rows.length * 2 + summary.targetedRetries + summary.publicRetries <= config.limits.maxChats
    );
    if (smoke) {
      assert.equal(rows[0].kind, 'targeted');
      assert.equal(rows[0].initialReview, 'retry');
      assert.equal(summary.publicRetries, 19);
      assert.equal(summary.checked.invalid, 20);
      const t = cases[0];
      await session(home, async call => {
        assert.equal(
          (await check(home, t, { answer: String(discovery[0].example.expected) }, call)).decision,
          'passed'
        );
        assert.equal((await check(home, t, { answer: '1/0' }, call)).decision, 'unrepresentable');
        assert.equal(
          (await check(home, { ...t, id: 'absent' }, rows[0].first, call)).decision,
          'absent'
        );
      });
      return console.log('All fixtures, public and targeted retries, MCP and JSON checks passed.');
    }
    preflight(raw, config, arg);
    if (!sampling) assert.deepEqual(summary, saved.summary);
    else {
      const cpu = process.cpuUsage();
      const body = {
        status: 'COMPLETE',
        manifest: hash(raw),
        wallMs: elapsed(start),
        setupMs,
        runnerCpuUs: cpu.user + cpu.system,
        runnerPeakKiB: process.resourceUsage().maxRSS,
        summary,
        discovery,
        rows,
      };
      save(dir, 'results.json', { ...body, digest: digest(body) });
      save(dir, 'status', {
        status: 'COMPLETE',
        sha256: hash(readFileSync(join(dir, 'results.json'))),
      });
    }
    console.log(JSON.stringify(summary));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
main(process.argv.slice(2)).catch(error => {
  console.error(
    'Prospective study failed',
    error.code ?? 'check inputs',
    error.stack?.split('\n').find(s => s.trim().startsWith('at '))
  );
  process.exitCode = 1;
});
