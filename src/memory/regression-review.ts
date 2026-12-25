import { z } from 'zod';
import { Counterexample, type RegressionChecks } from './sqlite-store.js';

const ResultRow = z.strictObject({
  inputs: Counterexample.shape.inputs,
  expected: Counterexample.shape.expected,
  outputs: z.array(Counterexample.shape.actual).min(1).max(8),
});

export const RegressionResults = z
  .array(ResultRow)
  .min(1)
  .max(8)
  .refine(rows => new Set(rows.map(r => JSON.stringify(r.inputs))).size === rows.length, {
    message: 'Report each input once.',
  })
  .refine(rows => rows.every(r => r.outputs.length === rows[0].outputs.length), {
    message: 'Use the same candidate order and count for every input.',
  });

type Review =
  | { status: 'stale' }
  | { status: 'truncated' }
  | {
      status: 'passed' | 'mixed' | 'retry';
      passed: number[];
      failed: { candidate: number; cases: number[] }[];
    };

// Match by input and expectation. Feedback may have changed between calls,
// and a more recent report can reorder cases without changing their meaning.
export function reviewRegressionChecks(
  checks: RegressionChecks | undefined,
  results: z.infer<typeof RegressionResults> | undefined
): Review | undefined {
  if (!results || checks?.status !== 'matched') return;
  if (checks.truncated) return { status: 'truncated' };
  if (checks.cases.length !== results.length) return { status: 'stale' };

  const byInput = new Map(results.map(r => [JSON.stringify(r.inputs), r]));
  const failures = results[0].outputs.map(() => [] as number[]);
  for (const [i, check] of checks.cases.entries()) {
    const row = byInput.get(JSON.stringify(check.inputs));
    if (!row || row.expected !== check.expected) return { status: 'stale' };
    row.outputs.forEach((output, j) => {
      if (output !== check.expected) failures[j].push(i + 1);
    });
  }
  const passed: number[] = [];
  const failed: { candidate: number; cases: number[] }[] = [];
  failures.forEach((cases, i) => {
    if (cases.length) failed.push({ candidate: i + 1, cases });
    else passed.push(i + 1);
  });
  return { status: !passed.length ? 'retry' : failed.length ? 'mixed' : 'passed', passed, failed };
}

export function regressionAdvice(checks?: RegressionChecks, review?: Review): string | undefined {
  if (checks?.status === 'conflict') {
    return 'Resolve conflicting expected results against the specification before using saved tests.';
  }
  if (checks?.status !== 'matched') return;
  if (checks.truncated)
    return 'Only some saved checks fit. Run the full suite locally before choosing a fix.';
  switch (review?.status) {
    case 'stale':
      return 'The reported cases differ from the current checks. Verify and rerun all returned cases.';
    case 'retry':
      return 'Every candidate failed a saved check. Try a different fix and rerun the failed cases and the full suite.';
    case 'mixed':
      return (
        'Exclude candidates ' +
        review.failed.map(f => f.candidate).join(', ') +
        ' based on the reported failures. Run the full suite on the remaining candidates.'
      );
    case 'passed':
      return 'The reported outputs match all returned checks. Run the full suite before accepting a fix.';
    default:
      return 'Verify the saved expectations against the specification. Run each fix locally and report regression_results with the same regression_key.';
  }
}
