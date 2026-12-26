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
const run = z
  .strictObject({
    run_id: z
      .string()
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    passed: ids,
    failed: ids,
    skipped: ids.optional(),
  })
  .refine(({ passed, failed, skipped = [] }) => {
    const tests = [...passed, ...failed, ...skipped];
    return tests.length > 0 && tests.length <= maxTests && new Set(tests).size === tests.length;
  }, 'Supply 1–512 distinct test IDs per run.');

export const TestRuns = boundedList(run, 8, 2)
  .refine(runs => new Set(runs.map(r => r.run_id)).size === runs.length, 'Use distinct run IDs.')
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
