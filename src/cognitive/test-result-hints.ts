type Scalar = number | boolean;
type Exception = 'TypeError' | 'RangeError' | 'ReferenceError';

export interface TestCheck {
  expected: Scalar;
  actual: Scalar | Exception;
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

export function parseTestCheck(line: string): TestCheck | undefined {
  const match =
    /^(?:([^()\n]{0,64}\([^()\n]{0,256}\))\s+)?expected:?\s+([^\s,]{1,32}),?\s+(?:got|received|actual):?\s+(\S{1,32})$/i.exec(
      line
    );
  if (!match) return undefined;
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
