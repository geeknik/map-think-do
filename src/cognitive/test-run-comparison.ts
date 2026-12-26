import { SaxesParser } from 'saxes';
import { z } from 'zod';

const maxTests = 512;

// Reject oversized lists before allocating a validation error for every element.
function boundedList<T extends z.ZodType>(item: T, max: number, min = 0) {
  return z.preprocess(
    (items: z.input<T>[]) => (Array.isArray(items) && items.length > max ? null : items),
    z.array(item).min(min).max(max)
  );
}

const ids = boundedList(
  z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:/-]*$/),
  maxTests
);
const runId = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const run = z
  .strictObject({
    run_id: runId,
    passed: ids,
    failed: ids,
    skipped: ids.optional(),
  })
  .refine(({ passed, failed, skipped = [] }) => {
    const tests = [...passed, ...failed, ...skipped];
    return tests.length > 0 && tests.length <= maxTests && new Set(tests).size === tests.length;
  }, 'Supply 1–512 distinct test IDs per run.');

const testName = z
  .string()
  .min(1)
  .max(256)
  .refine(name => name.trim().length > 0 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name));
// Jest and Vitest include paths, stack traces and other runner metadata.
// Strip unknown fields at every report level. Only fullName identifies a test.
const assertion = z.object({
  fullName: testName,
  status: z.enum(['passed', 'failed', 'pending', 'skipped', 'todo']),
});
const suite = z.object({
  status: z.enum(['passed', 'failed', 'skipped', 'focused']),
  assertionResults: boundedList(assertion, maxTests, 1),
});
const count = z.number().int().min(0).max(maxTests);
const report = z
  .object({
    success: z.boolean(),
    wasInterrupted: z.literal(false).optional(),
    numRuntimeErrorTestSuites: z.literal(0).optional(),
    numTotalTests: count.min(1),
    numPassedTests: count,
    numFailedTests: count,
    numPendingTests: count,
    numTodoTests: count,
    testResults: z.preprocess((suites: z.input<typeof suite>[]) => {
      // Bound the aggregate before Zod visits the individual assertions.
      if (!Array.isArray(suites) || suites.length > maxTests) return null;
      let total = 0;
      for (const entry of suites) {
        if (!Array.isArray(entry?.assertionResults)) return null;
        total += entry.assertionResults.length;
        if (total > maxTests) return null;
      }
      return suites;
    }, z.array(suite).min(1).max(maxTests)),
  })
  .transform((data, ctx) => {
    const passed: string[] = [],
      failed: string[] = [],
      skipped: string[] = [];
    let todo = 0;
    for (const file of data.testResults) {
      const hasFailure = file.assertionResults.some(test => test.status === 'failed');
      if (
        (file.status === 'failed') !== hasFailure ||
        (file.status === 'skipped' && file.assertionResults.some(test => test.status === 'passed'))
      ) {
        ctx.addIssue({ code: 'custom', message: 'Suite status disagrees with assertions.' });
        return z.NEVER;
      }
      for (const { fullName, status } of file.assertionResults) {
        if (status === 'passed') passed.push(fullName);
        else if (status === 'failed') failed.push(fullName);
        else {
          skipped.push(fullName);
          if (status === 'todo') todo++;
        }
      }
    }
    const names = [...passed, ...failed, ...skipped];
    if (
      data.success !== (failed.length === 0) ||
      names.length !== data.numTotalTests ||
      new Set(names).size !== names.length ||
      passed.length !== data.numPassedTests ||
      failed.length !== data.numFailedTests ||
      todo !== data.numTodoTests ||
      skipped.length - todo !== data.numPendingTests
    ) {
      ctx.addIssue({ code: 'custom', message: 'Check report totals and unique test names.' });
      return z.NEVER;
    }
    return { format: 'json', passed, failed, skipped };
  });

// JUnit XML has no single schema. Accept only known structural elements, so
// unsupported outcome markers cannot silently turn a failed test into a pass.
const diagnosticTags = new Set([
  'system-out',
  'system-err',
  'property',
  'failure',
  'error',
  'skipped',
]);
const caseAttributes = new Set([
  'classname',
  'name',
  'time',
  'file',
  'line',
  'assertions',
  'group',
]);
const maxXmlBytes = 256 * 1024;
function invalidXml(): never {
  throw new Error('Invalid JUnit report');
}

function parseJUnit(xml: string) {
  if (Buffer.byteLength(xml) > maxXmlBytes) invalidXml();
  const parser = new SaxesParser();
  const stack: string[] = [];
  const totals = { tests: 0, failures: 0, errors: 0, skipped: 0 };
  const starts: (typeof totals)[] = [];
  const results = {
    format: 'xml',
    passed: [] as string[],
    failed: [] as string[],
    skipped: [] as string[],
  };
  const seen = new Set<string>();
  let id = '';
  let outcome: 'failure' | 'error' | 'skipped' | undefined;
  let elements = 0;
  const checkText = (text: string) => {
    if (text.trim() && !diagnosticTags.has(stack.at(-1) ?? '')) invalidXml();
  };
  parser.on('doctype', invalidXml);
  parser.on('processinginstruction', invalidXml);
  parser.on('text', checkText);
  parser.on('cdata', checkText);
  parser.on('opentag', ({ name, attributes }) => {
    if (stack.length >= 12 || ++elements > 8192) invalidXml();
    const parent = stack.at(-1);
    stack.push(name);
    if (name === 'testsuites' || name === 'testsuite') {
      if (parent && (name === 'testsuites' || !['testsuites', 'testsuite'].includes(parent)))
        invalidXml();
      starts.push({ ...totals });
    } else if (name === 'testcase' && parent === 'testsuite') {
      const owner = attributes.classname;
      if (
        !owner?.trim() ||
        owner.includes('::') ||
        owner.endsWith(':') ||
        !attributes.name?.trim() ||
        Object.keys(attributes).some(key => !caseAttributes.has(key))
      )
        invalidXml();
      id = owner + '::' + attributes.name;
      if (!testName.safeParse(id).success || seen.has(id) || seen.size >= maxTests) invalidXml();
      seen.add(id);
      outcome = undefined;
    } else if (
      parent === 'testcase' &&
      (name === 'failure' || name === 'error' || name === 'skipped')
    ) {
      if (outcome) invalidXml();
      outcome = name;
    } else {
      // Property values, messages and captured logs are never copied to results.
      if (parent === 'properties' && name === 'property') return;
      if (
        !parent ||
        !['testsuite', 'testcase'].includes(parent) ||
        !['properties', 'system-out', 'system-err'].includes(name)
      )
        invalidXml();
    }
  });
  parser.on('closetag', ({ name, attributes }) => {
    stack.pop();
    if (name === 'testcase') {
      totals.tests++;
      if (outcome === 'failure') totals.failures++;
      if (outcome === 'error') totals.errors++;
      if (outcome === 'skipped') totals.skipped++;
      results[outcome === 'skipped' ? 'skipped' : outcome ? 'failed' : 'passed'].push(id);
    } else if (name === 'testsuite' || name === 'testsuites') {
      // Each suite's totals include descendants but exclude its siblings.
      const start = starts.pop();
      if (!start || totals.tests === start.tests) invalidXml();
      for (const key of ['tests', 'failures', 'errors', 'skipped'] as const) {
        const value = attributes[key];
        if (value !== undefined && value !== String(totals[key] - start[key])) invalidXml();
      }
    }
  });
  parser.write(xml).close();
  if (!totals.tests) invalidXml();
  return results;
}

const junit = z
  .string()
  .min(1)
  .max(maxXmlBytes)
  .describe(
    'JUnit XML text, up to 256 KiB. Supply unique classname and name pairs. No paths or DTDs.'
  )
  .transform((xml, ctx) => {
    try {
      return parseJUnit(xml);
    } catch {
      // Parser diagnostics may include report contents.
      ctx.addIssue({ code: 'custom', message: 'Check JUnit XML structure, test IDs and totals.' });
      return z.NEVER;
    }
  });

const reportedRun = z.strictObject({ run_id: runId, report: z.union([report, junit]) });
export const TestRuns = boundedList(z.union([run, reportedRun]), 8, 2)
  .refine(runs => new Set(runs.map(r => r.run_id)).size === runs.length, 'Use distinct run IDs.')
  .refine(
    runs => new Set(runs.map(r => ('report' in r ? r.report.format : 'lists'))).size === 1,
    'Use the same input format for all runs.'
  )
  .transform(runs => runs.map(r => ('report' in r ? { run_id: r.run_id, ...r.report } : r)))
  .transform(compareRuns)
  .describe(
    'Oldest first. Use one format throughout: explicit ID lists, report as a Jest/Vitest JSON object, or report as JUnit XML text. The client sends the full report. Remove sensitive data.'
  );

// Only an observed pass immediately before a failure establishes a regression.
// Older failures can establish recurrence, never fill in a missing baseline.
function compareRuns(runs: z.infer<typeof run>[]) {
  const baseline = runs[runs.length - 2];
  const current = runs[runs.length - 1];
  const passed = new Set(baseline.passed);
  const failed = new Set(baseline.failed);
  const present = new Set([...current.passed, ...current.failed, ...(current.skipped ?? [])]);
  const previousFailure = new Map<string, string>();
  for (const prior of runs.slice(0, -2)) {
    for (const id of prior.failed) previousFailure.set(id, prior.run_id);
  }

  const regressed = current.failed.filter(id => passed.has(id)).sort();
  const recurring = regressed.flatMap(test => {
    const last_failed = previousFailure.get(test);
    return last_failed ? [{ test, last_failed }] : [];
  });
  const fixed = current.passed.filter(id => failed.has(id)).sort();
  const stillPassing = current.passed.filter(id => passed.has(id)).length;
  return {
    baseline: baseline.run_id,
    current: current.run_id,
    regressed,
    recurring,
    still_failing: current.failed.filter(id => failed.has(id)).sort(),
    unclassified_failures: current.failed.filter(id => !passed.has(id) && !failed.has(id)).sort(),
    fixed,
    still_passing: stillPassing,
    unclassified_passes: current.passed.length - fixed.length - stillPassing,
    skipped: [...(current.skipped ?? [])].sort(),
    missing: [...passed, ...failed, ...(baseline.skipped ?? [])]
      .filter(id => !present.has(id))
      .sort(),
  };
}
