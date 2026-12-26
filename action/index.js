import { spawnSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./compare.cjs', import.meta.url));

function flag(name) {
  const value = process.env['INPUT_' + name] ?? 'false';
  if (value !== 'true' && value !== 'false') throw new Error();
  return value === 'true';
}

function reports() {
  const input = process.env.INPUT_REPORTS;
  if (!input || input.length > 32768) throw new Error();
  const paths = input.trim().split(/\r?\n/);
  if (paths.length < 2 || paths.length > 8) throw new Error();

  const root = realpathSync.native(process.env.GITHUB_WORKSPACE);
  return paths.map(line => {
    const name = line.trim();
    if (!name || isAbsolute(name) || name.split(sep).includes('..')) throw new Error();
    const file = resolve(root, name);
    const local = relative(root, file);
    // Reject links in the directory chain as well as links to the report itself.
    if (
      !local ||
      isAbsolute(local) ||
      local.startsWith('..' + sep) ||
      realpathSync.native(file) !== file
    )
      throw new Error();
    return file;
  });
}

function compare(paths) {
  // Keep all report-derived output off the runner's workflow command stream.
  const run = spawnSync(
    process.execPath,
    ['--max-old-space-size=128', cli, '--json', '--', ...paths],
    {
      encoding: 'utf8',
      env: {},
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
  if (run.error || run.stderr || ![0, 1].includes(run.status)) throw new Error();
  const result = JSON.parse(run.stdout);
  if (Boolean(run.status) !== Boolean(result.regressed.length)) throw new Error();
  return result;
}

function publish(result, names) {
  const groups = [
    ['regressed', 'Regressed', result.regressed],
    ['recurring', 'Of those, recurring', result.recurring.map(item => item.test)],
    ['still-failing', 'Still failing', result.still_failing],
    ['unclassified', 'Failed without a baseline result', result.unclassified_failures],
    ['fixed', 'Fixed', result.fixed],
    ['skipped', 'Skipped', result.skipped],
    ['missing', 'Missing', result.missing],
  ];
  const lines = [
    '## Test triage',
    '',
    result.regressed.length
      ? '**Review the regressions first.** These tests passed in the previous run.'
      : '**No confirmed regressions.** Check continuing and unclassified failures separately.',
    '',
    '| Outcome | Tests |',
    '| --- | ---: |',
  ];
  const outputs = [];
  for (const [key, label, tests] of groups) {
    lines.push(`| ${label} | ${tests.length} |`);
    outputs.push(`${key}=${tests.length}\n`);
  }
  lines.push(
    `| Still passing | ${result.still_passing} |`,
    `| Passed without a baseline result | ${result.unclassified_passes} |`
  );
  if (result.unclassified_failures.length) {
    lines.push(
      '',
      'Check for new, renamed or previously skipped tests before treating unclassified failures as regressions.'
    );
  }
  if (names) {
    for (const [, label, tests] of groups) {
      if (!tests.length) continue;
      lines.push('', '### ' + label, '');
      // Indented code blocks keep single-line IDs literal, including Markdown and HTML.
      for (const test of tests.slice(0, 10)) lines.push('    ' + test);
      if (tests.length > 10) lines.push('', `… and ${tests.length - 10} more.`);
    }
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  appendFileSync(process.env.GITHUB_OUTPUT, outputs.join(''));
}

try {
  const fail = flag('FAIL-ON-REGRESSION');
  const names = flag('SHOW-TEST-NAMES');
  const result = compare(reports());
  publish(result, names);
  if (fail && result.regressed.length) {
    console.error('Confirmed test regressions. See the job summary.');
    process.exitCode = 1;
  }
} catch {
  console.error(
    'Test triage failed. Check inputs, workspace paths, report formats and runner output files.'
  );
  process.exitCode = 2;
}
