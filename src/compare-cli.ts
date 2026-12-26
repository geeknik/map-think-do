import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { z } from 'zod';
import { TestRuns } from './cognitive/test-run-comparison.js';

const usage = 'Usage: map-think-do compare [--json] [--] REPORT...';
const help = [
  usage,
  'Pass 2–8 regular UTF-8 files oldest first. Use one format throughout.',
  'Jest/Vitest JSON or JSON ID lists (1 MiB each), or JUnit XML (256 KiB each).',
  'Compare the last two runs. Earlier runs identify returning failures.',
  '--json  Print the test_run_comparison object as JSON.',
  'Exit 0 for no confirmed regressions, 1 for regressions, 2 for invalid input.',
].join('\n');

const maxBytes = 1024 * 1024;

// Only the standalone command accepts paths. Check the opened descriptor and
// read at most one byte beyond the measured size to detect growing reports.
function readReport(file: string): string {
  const path = resolve(file);
  if (!lstatSync(path).isFile()) throw new Error();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || !stats.size || stats.size > maxBytes) throw new Error();
    const buffer = Buffer.alloc(stats.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== stats.size) throw new Error();
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
  } finally {
    closeSync(fd);
  }
}

// Bound nesting even in diagnostic fields that the report schema ignores.
// JSON.parse remains responsible for validating the full grammar.
function parseJson(text: string): unknown {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted && char === '\\') i++;
    else if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '[' || char === '{')) {
      if (++depth > 64) throw new Error();
    } else if (!quoted && (char === ']' || char === '}')) depth--;
  }
  return JSON.parse(text);
}

function input(file: string, index: number) {
  const text = readReport(file);
  const run_id = 'run-' + (index + 1);
  if (text.trimStart().startsWith('<')) return { run_id, report: text };
  const data = parseJson(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
  if (Object.hasOwn(data, 'passed') || Object.hasOwn(data, 'failed')) {
    return Object.hasOwn(data, 'run_id') ? data : { ...data, run_id };
  }
  return { run_id, report: data };
}

function summary(result: z.output<typeof TestRuns>): string {
  const previous = new Map(result.recurring.map(row => [row.test, row.last_failed]));
  const lines = [
    `${result.baseline} → ${result.current}`,
    `${result.regressed.length} regressed, ${result.fixed.length} fixed, ` +
      `${result.still_failing.length} still failing, ${result.still_passing} still passing`,
  ];
  for (const test of result.regressed) {
    const last = previous.get(test);
    lines.push('  Regressed  ' + test + (last ? ' (last failed in ' + last + ')' : ''));
  }
  for (const [label, tests] of [
    ['Still failing', result.still_failing],
    ['Unclassified failure', result.unclassified_failures],
    ['Fixed', result.fixed],
    ['Skipped', result.skipped],
    ['Missing', result.missing],
  ] as const) {
    for (const test of tests) lines.push('  ' + label + '  ' + test);
  }
  if (result.unclassified_passes) lines.push('Unclassified passes  ' + result.unclassified_passes);
  return lines.join('\n');
}

export function compareCli(args: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch {
    console.error(usage);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.info(help);
    return 0;
  }
  if (positionals.length < 2 || positionals.length > 8) {
    console.error('Supply 2–8 reports oldest first. ' + usage);
    return 2;
  }
  const runs = [];
  for (const [index, file] of positionals.entries()) {
    try {
      runs.push(input(file, index));
    } catch {
      console.error(
        'Cannot read or decode report %d. Check the file type, size and UTF-8 encoding.',
        index + 1
      );
      return 2;
    }
  }
  const result = TestRuns.safeParse(runs);
  if (!result.success) {
    const index = result.error.issues[0].path[0];
    const which = typeof index === 'number' ? 'report ' + (index + 1) : 'reports';
    console.error(
      'Invalid %s. Use one format, consistent totals and 1–512 unique test IDs per run.',
      which
    );
    return 2;
  }
  console.info(values.json ? JSON.stringify(result.data) : summary(result.data));
  return result.data.regressed.length ? 1 : 0;
}
