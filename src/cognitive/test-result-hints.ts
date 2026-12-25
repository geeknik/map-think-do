type Scalar = number | boolean;
type Exception = 'TypeError' | 'RangeError' | 'ReferenceError';

export interface TestCheck {
  expected: Scalar;
  actual: Scalar | Exception;
  before?: Scalar;
  failed: boolean;
  call?: { label: string; inputs: Scalar[]; probeTuple?: Scalar[] };
}

export interface TestProbe {
  check: number;
  argument: number;
  change: 'zero' | 'negate' | 'minimum' | 'maximum' | 'increment' | 'decrement' | 'toggle';
}

// Return positions and operations only. The caller owns the legal domain,
// the trusted expected result and the decision to run a check.
export function planTestProbes(rows: Scalar[][]): TestProbe[] {
  const plan: TestProbe[] = [];
  const seen = new Set(rows.map(row => JSON.stringify(row)));
  const columns = rows[0].map((_, i) => i);
  // Try arguments that never varied first.
  const varied = (i: number) => Number(rows.some(row => row[i] !== rows[0][i]));
  columns.sort((a, b) => varied(a) - varied(b));
  for (const [index, row] of rows.entries()) {
    for (const i of columns) {
      const add = (change: TestProbe['change'], value?: Scalar) => {
        if (plan.length >= 32) return;
        if (value !== undefined) {
          if (typeof value === 'number' && !Number.isSafeInteger(value)) return;
          const key = JSON.stringify(row.map((x, j) => (j === i ? value : x)));
          if (seen.has(key)) return;
          seen.add(key);
        }
        plan.push({ check: index + 1, argument: i + 1, change });
      };
      const x = row[i];
      if (typeof x === 'boolean') {
        add('toggle', !x);
      } else {
        add('zero', 0);
        add('negate', -x);
        add('minimum');
        add('maximum');
        add('increment', x + 1);
        add('decrement', x - 1);
      }
      if (plan.length >= 32) return plan;
    }
  }
  return plan;
}

function scalar(value: string): Scalar | undefined {
  if (value === 'true' || value === 'false') return value === 'true';
  if (/^(?:NaN|-?Infinity|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(value)) return Number(value);
  return undefined;
}

// Labels are used only for grouping. Never interpolate a label or a value into advice.
function parseCall(prefix: string): TestCheck['call'] {
  const match = /^([a-zA-Z_$][\w$]*)?\(([^()]{1,160})\)$/.exec(prefix);
  if (!match) return undefined;
  const args = match[2].split(',').map(arg => arg.trim());
  if (args.length > 8) return undefined;
  const inputs: Scalar[] = [];
  for (const token of args) {
    if (token.length > 32) return undefined;
    const value = scalar(token);
    if (value === undefined || (typeof value === 'number' && !Number.isFinite(value)))
      return undefined;
    inputs.push(value);
  }
  const probeTuple =
    !match[1] &&
    args.every(
      (x, i) =>
        typeof inputs[i] === 'boolean' ||
        (/^-?\d{1,16}$/.test(x) && Number.isSafeInteger(inputs[i]))
    )
      ? inputs
      : undefined;
  return { label: match[1] ?? '', inputs, probeTuple };
}

function repairValue(token: string): Scalar | undefined {
  if (token === 'true' || token === 'false') return token === 'true';
  if (!/^-?\d{1,16}$/.test(token)) return undefined;
  const value = Number(token);
  return Number.isSafeInteger(value) && !Object.is(value, -0) ? value : undefined;
}

function parseReturnedCheck(line: string): TestCheck | undefined {
  const match =
    /^(\([^()]{1,160}\))\s+returned\s+([\w-]{1,17}),\s+expected\s+([\w-]{1,17})(?:,\s+before\s+([\w-]{1,17}))?\.?$/i.exec(
      line
    );
  if (!match) return undefined;
  const call = parseCall(match[1]);
  if (!call?.probeTuple || call.inputs.some(x => Object.is(x, -0))) return undefined;
  const actual = repairValue(match[2]);
  const expected = repairValue(match[3]);
  const before = match[4] === undefined ? undefined : repairValue(match[4]);
  if (actual === undefined || expected === undefined || (match[4] && before === undefined))
    return undefined;
  return { call, expected, actual, before, failed: actual !== expected };
}

export function parseTestCheck(line: string): TestCheck | undefined {
  const match =
    /^(?:([^()\n]{0,64}\([^()\n]{0,256}\))\s+)?expected:?\s+([^\s,]{1,32}),?\s+(?:got|received|actual):?\s+(\S{1,32})$/i.exec(
      line
    );
  if (!match) return parseReturnedCheck(line);
  const [, prefix, want, got] = match;
  const expected = scalar(want);
  const actual =
    got === 'TypeError' || got === 'RangeError' || got === 'ReferenceError' ? got : scalar(got);
  if (expected === undefined || actual === undefined) return undefined;
  return {
    expected,
    actual,
    failed: expected !== actual && want !== got,
    call: prefix ? parseCall(prefix) : undefined,
  };
}

// A finite pair can have a non-finite difference. The calculation is hypothetical.
function overflowHint(inputs: Scalar[]): string | undefined {
  for (const [i, a] of inputs.entries()) {
    if (typeof a !== 'number') continue;
    for (let j = i + 1; j < inputs.length; j++) {
      const b = inputs[j];
      if (typeof b === 'number' && !Number.isFinite(a - b)) {
        return `Subtracting arguments ${i + 1} and ${j + 1} overflows. If the formula uses their difference, try scaling before subtracting.`;
      }
    }
  }
  return undefined;
}

function singleInputProbe(inputs: Scalar[], index: number, passing: Scalar): string {
  const failing = inputs[index];
  if (typeof failing === 'boolean') return 'Trace both branches of that flag.';
  const equal = inputs.findIndex((x, i) => i !== index && x === failing);
  if (equal >= 0)
    return `Test equality with argument ${equal + 1} and values just to either side where valid.`;
  if (typeof passing === 'number' && failing * passing < 0)
    return 'Check the sign handling and test zero if allowed.';
  if (typeof passing === 'number' && Number.isInteger(failing) && Math.abs(failing - passing) === 2)
    return 'Test the integer between them if allowed to locate the boundary.';
  return 'Trace where that input affects the result.';
}

function contrast(check: TestCheck, checks: TestCheck[]): string | undefined {
  if (!check.call || checks.length < 2) return undefined;
  const { inputs, label } = check.call;
  // Rounded unsafe integers could make two distinct inputs look identical.
  const comparable = checks.every(
    ({ call, expected }) =>
      call &&
      call.label === label &&
      call.inputs.length === inputs.length &&
      typeof expected === typeof check.expected &&
      Number.isFinite(Number(expected)) &&
      call.inputs.every(
        (v, i) =>
          typeof v === typeof inputs[i] &&
          (typeof v !== 'number' || Math.abs(v) <= Number.MAX_SAFE_INTEGER)
      )
  );
  if (!comparable) return undefined;
  // Use the positions varying across the whole block. Avoid cherry-picking a
  // pair from unrelated examples with many independently changing arguments.
  const changed = inputs
    .map((_, i) => i)
    .filter(i => checks.some(c => !Object.is(c.call?.inputs[i], inputs[i])));
  const [a, b] = changed;
  for (const [index, other] of checks.entries()) {
    if (other === check || !other.call) continue;
    const xs = other.call.inputs;
    const sameTarget = other.expected === check.expected;
    if (xs.every((x, i) => Object.is(x, inputs[i]))) {
      if (!sameTarget)
        return `Check ${index + 1} has the same inputs but a different expected result. Resolve the conflicting expectations before changing the code.`;
      if (!other.failed)
        return `Passing check ${index + 1} has the same inputs. Reproduce both in isolation and check for shared state.`;
    }
  }
  if (changed.length === 0 || changed.length > 2) return undefined;
  for (const [index, other] of checks.entries()) {
    if (other.failed || !other.call) continue;
    const xs = other.call.inputs;
    const compare = `Compare with passing check ${index + 1}.`;
    if (
      changed.length === 2 &&
      Object.is(inputs[a], xs[b]) &&
      Object.is(inputs[b], xs[a]) &&
      other.expected === check.expected
    ) {
      return `${compare} Swapping arguments ${a + 1} and ${b + 1} should give the same result here. Check whether the implementation treats them asymmetrically.`;
    }
    if (changed.length === 1 && typeof check.actual === 'string') {
      return `${compare} Only argument ${a + 1} changes. Trace its first use on the failing path.`;
    }
    if (typeof check.actual === 'string') continue;
    if (check.actual !== other.actual && check.expected !== other.expected) {
      if (
        changed.length === 1 &&
        typeof inputs[a] === 'number' &&
        typeof xs[a] === 'number' &&
        Math.sign(inputs[a]) * Math.sign(xs[a]) === -1
      ) {
        return `${compare} Only argument ${a + 1} changes, crossing zero. Test equal magnitudes with opposite signs if allowed.`;
      }
      continue;
    }
    const effect =
      check.expected === other.expected
        ? 'The output changes when it should stay fixed.'
        : 'The output stays unchanged when it should differ.';
    if (changed.length === 1)
      return `${compare} Only argument ${a + 1} changes. ${effect} ${singleInputProbe(inputs, a, xs[a])}`;
    if (!Object.is(inputs[a], xs[a]) && !Object.is(inputs[b], xs[b])) {
      return `${compare} ${effect} Vary arguments ${a + 1} and ${b + 1} one at a time where valid to isolate the condition.`;
    }
  }
  return undefined;
}

export interface RepairComparison {
  regressed: number[];
  fixed: number[];
  still_passing: number[];
  unchanged_failures: number[];
  changed_failures: number[];
}

// Compare only complete, unambiguous reports from this step. Never infer
// a baseline from earlier thoughts, which may describe a different patch.
export function compareRepair(checks: TestCheck[]): RepairComparison | undefined {
  const first = checks[0]?.call?.probeTuple;
  if (!first || checks.length > 32) return undefined;
  const seen = new Set<string>();
  const result: RepairComparison = {
    regressed: [],
    fixed: [],
    still_passing: [],
    unchanged_failures: [],
    changed_failures: [],
  };
  for (const [i, { call, before, expected, actual, failed }] of checks.entries()) {
    const xs = call?.probeTuple;
    if (
      before === undefined ||
      !xs ||
      xs.length !== first.length ||
      xs.some((x, j) => typeof x !== typeof first[j])
    )
      return undefined;
    const key = JSON.stringify(xs);
    if (seen.has(key)) return undefined;
    seen.add(key);
    const passed = before === expected;
    if (!failed) (passed ? result.still_passing : result.fixed).push(i + 1);
    else if (passed) result.regressed.push(i + 1);
    else if (before === actual) result.unchanged_failures.push(i + 1);
    else result.changed_failures.push(i + 1);
  }
  return result;
}

function changeHint({ before, expected, actual }: TestCheck): string {
  if (before === expected) return 'This check used to pass.';
  if (before === actual) return 'The patch gives the same wrong result.';
  if (typeof before === 'number' && typeof actual === 'number' && typeof expected === 'number') {
    const startedLow = before < expected;
    if (startedLow ? actual > expected : actual < expected)
      return 'The patch moved past the target.';
    if (startedLow ? actual < before : actual > before)
      return 'The patch moved away from the target.';
    return 'The patch moved toward the target but stopped short.';
  }
  return 'The patch changed the result but this check still fails.';
}

export function repairHint(
  check: TestCheck,
  checks: TestCheck[],
  result: RepairComparison
): string {
  const unchanged = checks.length > 1 && checks.every(c => c.actual === c.before);
  const parts = [unchanged ? 'Output is unchanged on every reported input.' : changeHint(check)];
  const regression = result.regressed.find(n => checks[n - 1] !== check);
  if (regression) parts.push(`Check ${regression} also fails and used to pass.`);
  if (result.fixed.length) parts.push(`The patch fixed check ${result.fixed[0]}.`);

  const current = checks.indexOf(check) + 1;
  const collision = checks.findIndex(
    c => c.actual === check.actual && c.expected !== check.expected
  );
  if (typeof check.actual !== typeof check.expected) {
    parts.push(mismatchHint(check, checks));
  } else if (collision >= 0) {
    const other = checks[collision];
    const changed = check.call?.inputs.flatMap((x, i) =>
      x !== other.call?.inputs[i] ? [i + 1] : []
    );
    parts.push(
      `Checks ${current} and ${collision + 1} give the same output but need different results.`
    );
    parts.push(
      changed?.length === 1
        ? `Trace where argument ${changed[0]} stops distinguishing the two paths.`
        : 'A correction based only on the output cannot separate them. Trace where their paths converge.'
    );
  } else if (unchanged) {
    if (result.still_passing.length)
      parts.push(`Preserve passing check ${result.still_passing[0]}.`);
    parts.push('Trace whether the failing input reaches the edit and where its effect is lost.');
  } else if (typeof check.actual === 'number' && typeof check.expected === 'number') {
    const tooHigh = check.actual > check.expected;
    const opposite = checks.findIndex(
      c =>
        c.failed &&
        typeof c.actual === 'number' &&
        typeof c.expected === 'number' &&
        (tooHigh ? c.actual < c.expected : c.actual > c.expected)
    );
    if (opposite >= 0)
      parts.push(
        `Checks ${current} and ${opposite + 1} need corrections in opposite directions. Test the condition that separates them before adjusting the formula.`
      );
    else parts.push(mismatchHint(check, checks));
  } else parts.push(mismatchHint(check, checks));
  return parts.join(' ');
}

export function mismatchHint(check: TestCheck, checks: TestCheck[]): string {
  const { expected, actual } = check;
  if (typeof actual === 'string') {
    const next = contrast(check, checks);
    const fallback =
      actual === 'TypeError'
        ? 'Check for missing values before accessing properties or calling methods.'
        : actual === 'RangeError'
          ? 'Check bounds and sizes before the failing operation.'
          : 'Check variable scope and initialization order.';
    return `${actual} interrupted the check. ${next ?? fallback}`;
  }
  if (typeof expected !== typeof actual) return 'Check the return type as well as the value.';
  if (typeof actual === 'number' && typeof expected === 'number') {
    if (!Number.isFinite(actual) || !Number.isFinite(expected)) {
      const overflow =
        Number.isFinite(expected) && !Number.isNaN(actual) && check.call
          ? overflowHint(check.call.inputs)
          : undefined;
      return (
        overflow ??
        'Trace the first non-finite value and check for invalid inputs or division by zero.'
      );
    }
    if (
      Number.isInteger(expected) &&
      !Number.isInteger(actual) &&
      Math.trunc(actual) === expected
    ) {
      return 'The result is fractional and truncation matches this check. Verify the rounding rule with a negative fraction before applying it.';
    }
  }
  const comparison = contrast(check, checks);
  if (comparison) return comparison;
  if (typeof expected === 'boolean')
    return 'Check which condition flips the result, including equality at the boundary.';
  if (typeof actual === 'number' && Math.abs(expected - actual) === 1)
    return 'Check inclusive and exclusive boundaries and where rounding occurs.';
  return 'Trace the calculation from the inputs to the first incorrect intermediate value.';
}
