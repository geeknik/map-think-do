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

// Jest and Vitest include paths, stack traces and other runner metadata.
// Strip unknown fields at every report level. Only fullName identifies a test.
const assertion = z.object({
  fullName: z
    .string()
    .min(1)
    .max(256)
    .refine(name => name.trim().length > 0 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)),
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
    return { passed, failed, skipped };
  });

const reportedRun = z.strictObject({ run_id: runId, report });
export const TestRuns = boundedList(z.union([run, reportedRun]), 8, 2)
  .refine(runs => new Set(runs.map(r => r.run_id)).size === runs.length, 'Use distinct run IDs.')
  .refine(
    runs => runs.every(r => 'report' in r) || runs.every(r => !('report' in r)),
    'Use the same input format for all runs.'
  )
  .transform(runs => runs.map(r => ('report' in r ? { run_id: r.run_id, ...r.report } : r)))
  .transform(compareRuns);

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
