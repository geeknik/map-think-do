import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, parse, withServer } from '../repair/run.js';
import { cases } from './cases.js';

const local = name => fileURLToPath(new URL(name, import.meta.url));

// The published history runner resolves its fixtures relative to itself.
// Give that exact runner a private sibling directory, leaving both studies
// and their source hashes intact. No external project code is executed.
function runHistory(args) {
  const dir = mkdtempSync(local('../.external-'));
  try {
    const entry = join(dir, 'run.js');
    copyFileSync(local('../history/run.js'), entry);
    copyFileSync(local('cases.js'), join(dir, 'cases.js'));
    if (args[0] !== '--pins') {
      copyFileSync(local('manifest.json'), join(dir, 'manifest.json'));
      if (args[0] === '--verify') copyFileSync(local('results.json'), join(dir, 'results.json'));
    }
    return execFileSync(process.execPath, ['--max-old-space-size=384', entry, ...args], {
      encoding: 'utf8',
      timeout: 900000,
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function smoke() {
  const pins = JSON.parse(runHistory(['--pins']));
  assert.equal(pins.domain.length, 8);
  assert.equal(new Set(cases.map(c => c.repo)).size, cases.length);
  for (const t of cases) {
    assert.match(t.commit, /^[0-9a-f]{40}$/);
    assert.ok(t.test && t.regression && t.file);
    assert.equal(parse('x => x', t.args), null);
    assert.equal(parse('Math.random()', t.args), null);
  }
  const move = cases.find(t => t.id === 'move');
  const overfit = parse('to < 0 ? length - 1 : to', move.args);
  const fails = xs => overfit(xs) !== move.fixed(...xs);
  assert.ok(!move.visible.some(fails) && move.inputs.some(fails));
  const advice = await withServer(a =>
    a('Check the destination index.\n(7,-1) expected 6, got 5', 1)
  );
  assert.match(advice, /failing check/i);
  console.log('External benchmark smoke checks passed');
}

async function main(args) {
  const [mode, id] = args;
  if (args.length === 1 && mode === '--smoke') return smoke();
  if (args.length === 1 && mode === '--pins') return process.stdout.write(runHistory(args));
  if (
    !(args.length === 1 && mode === '--verify') &&
    !(args.length === 2 && mode === '--model' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(id))
  ) {
    throw new Error('Invalid arguments');
  }
  const config = JSON.parse(readFileSync(local('manifest.json'), 'utf8'));
  assert.equal(config.wrapperSha256, hash(readFileSync(local('run.js'))));
  process.stdout.write(runHistory(args));
}

main(process.argv.slice(2)).catch(() => {
  console.error(
    'External benchmark failed. Check arguments, frozen files, build and model configuration.'
  );
  process.exitCode = 1;
});
