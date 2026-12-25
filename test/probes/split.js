import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cases as external } from '../external/cases.js';
import { cases as comparison } from '../comparison/cases.js';
import { cases as history } from '../history/cases.js';
import { cases as repair } from '../repair/cases.js';
import { hash, parse } from '../repair/run.js';

// H10: with one trusted result per task, minimax catches strictly more wrong
// patches than BOTH first disagreement and most distinct predictions. Ties fail.
// Already published data. No sampling, model calls or executing model text.
const studies = { external, comparison, history, repair };
const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const report = 'test/probes/split-results.json';
const arms = ['boundary', 'probes', 'first', 'distinct', 'split'];

function inventory() {
  const tasks = [],
    counts = {};
  for (const [study, cases] of Object.entries(studies)) {
    const { rows } = JSON.parse(read('test/' + study + '/results.json'));
    let rejected = 0,
      duplicate = 0,
      single = 0,
      empty = 0;
    for (const t of cases) {
      const ids = [],
        fns = [],
        seen = new Set();
      for (const [i, r] of rows.entries()) {
        if (r.id !== t.id) continue;
        if (!(r.visible ?? r.publicPass)) {
          rejected++;
          continue;
        }
        const answer = r.answer ?? r.patches.at(-1);
        const key = answer.replaceAll(' ', '');
        if (seen.has(key)) {
          duplicate++;
          continue;
        }
        seen.add(key);
        const fn = parse(answer, t.args);
        assert.ok(fn);
        ids.push(i);
        fns.push(fn);
      }
      if (!ids.length) {
        empty++;
        continue;
      }
      if (ids.length === 1) {
        single++;
        continue;
      }
      assert.ok(ids.length <= 16 && t.tolerance === undefined);
      const visible = t.visible ?? t.public,
        inputs = t.inputs ?? t.domain,
        oracle = t.fixed ?? t.oracle;
      assert.equal(new Set(inputs.map(String)).size, inputs.length);
      assert.ok(
        visible.every(
          x => inputs.some(y => String(y) === String(x)) && fns.every(fn => fn(x) === oracle(...x))
        )
      );
      const pool = inputs.filter(x => !visible.some(y => String(y) === String(x)));
      assert.ok(pool.length);
      tasks.push({ study, id: t.id, ids, fns, visible, pool, oracle, rows });
    }
    const eligible = tasks.filter(t => t.study === study);
    const candidates = eligible.reduce((n, t) => n + t.ids.length, 0);
    assert.equal(rejected + duplicate + single + candidates, rows.length);
    assert.equal(empty + single + eligible.length, cases.length);
    counts[study] = {
      rejected,
      duplicate,
      empty,
      single,
      tasks: eligible.length,
      candidates,
      inputs: eligible.reduce((n, t) => n + t.pool.length, 0),
    };
  }
  return { counts, tasks };
}

function pins() {
  const tree = (dir, ext) =>
    readdirSync(new URL(dir, root), { recursive: true })
      .filter(f => f.endsWith(ext))
      .sort()
      .map(f => dir + '/' + f);
  const files = [
    'test/probes/split.js',
    'test/repair/run.js',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'index.ts',
    'dist/index.js',
    ...tree('src', '.ts'),
    ...tree('dist/src', '.js'),
    ...Object.keys(studies).flatMap(s =>
      ['cases.js', 'results.json'].map(f => 'test/' + s + '/' + f)
    ),
  ];
  return {
    entry: hash(read(files[0])),
    tree: hash(JSON.stringify(files.map(f => [f, hash(read(f))]))),
  };
}

async function withClient(work) {
  const home = await mkdtemp(join(tmpdir(), 'mtd-split-'));
  const client = new Client({ name: 'split-review', version: '1' });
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
    const tool = (await client.listTools()).tools.find(t => t.name === 'map-think-do');
    assert.equal(tool.inputSchema.properties.prediction_groups.maxItems, 256);
    let n = 0;
    return await work(async (extra, error = false) => {
      const r = await client.callTool({
        name: tool.name,
        arguments: {
          thought: 'Choose one independent check.',
          thought_number: n + 1,
          total_thoughts: 20,
          next_thought_needed: true,
          ...extra,
        },
      });
      assert.equal(r.isError, error);
      if (error) return;
      n++;
      const data = JSON.parse(r.content[0].text);
      assert.equal(data.status, 'processed');
      return data.action_ranking;
    });
  } finally {
    try {
      await client.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}

async function smoke(call) {
  for (const prediction_groups of [
    [],
    ['A'],
    ['aB'],
    ['AB', 'ABC'],
    ['AA\n'],
    ['QZ'],
    [1],
    ['A'.repeat(17)],
    Array(257).fill('AB'),
  ])
    await call({ prediction_groups }, true);
  await call({ prediction_groups: ['AB'], next_thought_needed: false }, true);
  await call(
    {
      prediction_groups: ['AB'],
      evidence: { hypothesis_id: '123e4567-e89b-42d3-a456-426614174000', relation: 'supports' },
    },
    true
  );
  const result = await call({ prediction_groups: ['AAAB', 'ABAB', 'BBAA'] });
  assert.deepEqual(result.primary.prediction_check, { row: 2, candidates: 4, max_remaining: 2 });
  assert.ok(!JSON.stringify(result).includes('ABAB'));
  assert.equal((await call({ prediction_groups: ['AA', 'BB'] })).status, 'abstained');
  const edge = Array(256).fill('A'.repeat(16));
  edge[255] = 'ABCDEFGHIJKLMNOP';
  assert.equal((await call({ prediction_groups: edge })).primary.prediction_check.max_remaining, 1);
  const failed = await call({ prediction_groups: ['AB'], thought: '(1) expected 2, got 1' });
  assert.deepEqual(failed.primary.signals, ['test_mismatch']);
  assert.equal((await call({})).primary.prediction_check, undefined);
}

// Apply the first legal, unseen probe. Local control uses the probes-v1 order.
function probe({ visible, pool }, plan) {
  for (const { check, argument, change } of plan) {
    const base = visible[check - 1],
      i = argument - 1,
      x = base[i];
    const same = xs => xs.every((v, j) => i === j || v === base[j]);
    const axis = [...visible, ...pool].filter(same).map(xs => xs[i]);
    const value = {
      minimum: Math.min(...axis),
      maximum: Math.max(...axis),
      toggle: !x,
      zero: 0,
      negate: -x,
      increment: x + 1,
      decrement: x - 1,
    }[change];
    const found = pool.find(xs => same(xs) && xs[i] === value);
    if (found) return found;
  }
}

// Keep the earliest representative of each partition. No trusted outputs here.
function partitions({ pool, fns }) {
  const unique = new Map();
  for (const x of pool) {
    const values = fns.map(fn => fn(x));
    const groups = [...new Set(values)];
    const code = values
      .map(v => String.fromCharCode(65 + groups.findIndex(g => Object.is(g, v) || g === v)))
      .join('');
    if (!unique.has(code)) unique.set(code, x);
  }
  assert.ok(unique.size <= 256);
  return [...unique].map(([code, x]) => ({ code, x, size: new Set(code).size }));
}

async function compare(t) {
  const { study, id, ids, visible, pool, fns, oracle, rows } = t;
  const local = visible.flatMap((xs, k) =>
    xs.flatMap((x, i) =>
      (typeof x === 'boolean' ? ['toggle'] : ['minimum', 'maximum', 'decrement', 'increment']).map(
        change => ({ check: k + 1, argument: i + 1, change })
      )
    )
  );
  const boundary = probe(t, local) ?? pool[0];
  const options = partitions(t);
  const first = options.find(o => o.size > 1)?.x ?? boundary;
  const distinct =
    options.filter(o => o.size > 1).sort((a, b) => b.size - a.size)[0]?.x ?? boundary;
  const [old, next] = await withClient(async call => [
    await call({
      thought: visible
        .map(x => '(' + x + ') expected ' + oracle(...x) + ', got ' + oracle(...x))
        .join('\n'),
    }),
    await call({ prediction_groups: options.map(o => o.code) }),
  ]);
  const prior = probe(t, old.primary.test_probes ?? []);
  const chosen = next.primary.prediction_check;
  // Recompute the minimax bound from all predictions without compression or label counts.
  const worst = pool.map(x => {
    const ys = fns.map(fn => fn(x));
    return Math.max(...ys.map(y => ys.filter(z => y === z || Object.is(y, z)).length));
  });
  const bound = Math.min(...worst);
  const split = chosen ? options[chosen.row - 1].x : boundary;
  if (bound === ids.length) {
    assert.equal(next.status, 'abstained');
    assert.equal(chosen, undefined);
  } else {
    assert.equal(next.status, 'recommended');
    assert.equal(chosen.max_remaining, bound);
    assert.equal(chosen.candidates, ids.length);
    assert.deepEqual(split, pool[worst.indexOf(bound)]);
  }
  // Grade only after selection. Check the entire failure set against archived counts.
  const failures = fns.map((fn, i) => {
    const xs = pool.filter(x => fn(x) !== oracle(...x));
    assert.equal(xs.length, rows[ids[i]].failures);
    return xs;
  });
  const bad = ids.filter((_, i) => failures[i].length);
  const checks = {};
  for (const [arm, x] of Object.entries({
    boundary,
    probes: prior ?? boundary,
    first,
    distinct,
    split,
  })) {
    const caught = ids.filter((_, i) => fns[i](x) !== oracle(...x));
    assert.deepEqual(
      caught,
      ids.filter((_, i) => failures[i].includes(x))
    );
    if (arm === 'split') assert.ok(ids.length - caught.length <= bound);
    checks[arm] = { input: x, caught };
  }
  return { study, id, ids, bad, partitions: options.length, bound, probeFallback: !prior, checks };
}

async function run(tasks) {
  const rows = [];
  for (const t of tasks) rows.push(await compare(t));
  const total = f => rows.reduce((n, r) => n + f(r), 0);
  const caught = Object.fromEntries(arms.map(a => [a, total(r => r.checks[a].caught.length)]));
  return {
    tasks: rows.length,
    candidates: total(r => r.ids.length),
    wrong: total(r => r.bad.length),
    disagreements: total(r => Number(r.bound < r.ids.length)),
    caught,
    supported: caught.split > Math.max(caught.first, caught.distinct),
    rows,
  };
}

const mode = process.argv[2];
assert.equal(process.argv.length, 3);
if (mode === '--smoke') await withClient(smoke);
else {
  const { counts, tasks } = inventory();
  const source = pins();
  if (mode === '--pins') console.log(JSON.stringify({ counts, source }));
  else {
    assert.ok(['--preflight', '--run', '--verify'].includes(mode));
    const { manifest, results, digest } = JSON.parse(read(report));
    assert.deepEqual(manifest.source, source);
    assert.deepEqual(manifest.counts, counts);
    assert.equal(manifest.run, 'split-v1');
    assert.equal(manifest.checks, 1);
    assert.deepEqual(manifest.arms, arms);
    if (mode !== '--verify') assert.equal(process.version, manifest.node);
    if (mode !== '--preflight') {
      const data = await run(tasks);
      assert.deepEqual(pins(), source);
      const signature = hash(JSON.stringify({ manifest, data }));
      if (mode === '--verify') {
        assert.equal(signature, digest);
        assert.deepEqual(data, results);
      } else assert.equal(results, undefined);
      console.log(JSON.stringify({ results: data, digest: signature }));
    }
  }
}
