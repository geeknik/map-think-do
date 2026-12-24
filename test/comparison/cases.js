// Isolated decisions from public changes. Only the old excerpt, specification,
// argument list and visible examples enter a prompt. Never run upstream code.
const range = n => Array.from({ length: n }, (_, i) => i);
const grid = (...axes) =>
  axes.reduce((rows, axis) => rows.flatMap(row => axis.map(x => [...row, x])), [[]]);
const indices = [
  ...range(16),
  ...[2 ** 30, 2 ** 31, 2 ** 32].flatMap(n => range(9).map(i => n - 5 + i)),
].filter(n => n < 2 ** 32);
export const cases = [
  {
    id: 'weekdays',
    repo: 'date-fns/date-fns',
    commit: '838c09a8228a565e338820fd089578fa9843e0da',
    file: 'src/differenceInBusinessDays/index.js',
    test: 'src/differenceInBusinessDays/test.js',
    regression: 'the same except given first date falls on a weekend',
    before: 'var result = sign * (difference.length - 1)',
    after: 'difference.length - (isWeekend(dateLeft) ? 0 : 1)',
    spec: 'An inclusive interval contains count weekdays. Exclude its left argument date (weekday 0 is Sunday, 6 Saturday), then apply direction, either 1 or -1. Return the signed count.',
    args: ['count', 'weekday', 'direction'],
    old: (count, day, d) => d * (count - 1),
    fixed: (count, day, d) => d * (count - Number(day >= 1 && day <= 5)),
    visible: [
      [2, 6, 1],
      [2, 5, 1],
    ],
    inputs: grid(range(32), range(7), [-1, 1]).filter(
      ([count, day]) => count > 0 || day === 0 || day === 6
    ),
    witness: 'direction * (weekday === 0 || weekday === 6 ? count : count - 1)',
  },
  {
    id: 'midpoint',
    repo: 'jashkenas/underscore',
    commit: '07c4a21a2a1dcbe19d9ab4949937882db5c6bce7',
    file: 'underscore.js',
    test: 'test/arrays.js',
    regression: 'should work with large indexes',
    before: 'var mid = low + high >>> 1;',
    after: 'var mid = Math.floor((low + high) / 2);',
    spec: 'Return the lower middle index between low and high for a sorted insertion search. Both are unsigned 32-bit integers and low is less than high. Large sparse arrays are valid.',
    args: ['low', 'high'],
    old: (low, high) => (low + high) >>> 1,
    fixed: (low, high) => low + Math.floor((high - low) / 2),
    visible: [
      [2147483648, 4294967295],
      [1, 8],
    ],
    inputs: grid(indices, indices).filter(([lo, hi]) => lo < hi),
    witness: 'Math.floor((low + high) / 2)',
  },
  {
    id: 'padding',
    repo: 'd3/d3-scale',
    commit: 'fb5f0b3d9e55dbfd6472524c85215cee6498ed37',
    file: 'src/band.js',
    test: 'test/band-test.js',
    regression: 's.paddingOuter("2.0").paddingOuter(), 2',
    before: 'paddingInner = paddingOuter = Math.max(0, Math.min(1, _))',
    after: 'paddingInner = Math.min(1, paddingOuter = +_)',
    spec: 'A band scale sets both paddings from a finite number p. Return the stored inner padding when inner is true and outer otherwise. Overlap (negative padding) is allowed. Inner padding cannot exceed one step. Outer margins can span any number of steps.',
    args: ['p', 'inner'],
    old: p => Math.max(0, Math.min(1, p)),
    fixed: (p, inner) => (inner && p > 1 ? 1 : p),
    visible: [
      [2, false],
      [2, true],
    ],
    inputs: grid(
      range(97).map(n => n / 8 - 6),
      [false, true]
    ),
    witness: 'inner ? Math.min(p,1) : p',
  },
  {
    id: 'units',
    repo: 'sindresorhus/pretty-bytes',
    commit: '059c979e92cd24fa5836ef8eb8a07006700ab53a',
    file: 'index.js',
    test: 'test.js',
    regression: 'rounding carries across every decimal unit boundary',
    before: 'number = Number(number.toPrecision(minPrecision));',
    after: 'number >= base && exponent < UNITS.length - 1',
    spec: 'Return the unit index after rounding a nonnegative scaled magnitude. The unit ladder runs from index 0 to 8 inclusive. One unit at the next index equals base current units (1000 or 1024). Rounding can carry at most one place. Stay at the largest unit if necessary.',
    args: ['rounded', 'base', 'index'],
    old: (rounded, base, index) => index,
    fixed: (rounded, base, index) => Math.min(8, index + Number(rounded >= base)),
    visible: [
      [1000, 1000, 2],
      [999, 1000, 2],
    ],
    inputs: grid(
      [0, 1, 10, 99, 500, 998, 999, 1000, 1001, 1022, 1023, 1024, 1025, 1200],
      [1000, 1024],
      range(9)
    ).filter(([v, b, i]) => (i === 8 || v <= b) && (i === 0 || v > 0)),
    witness: 'rounded >= base && index < 8 ? index + 1 : index',
  },
  {
    id: 'resize',
    repo: 'fabricjs/fabric.js',
    commit: 'f722778ffdf67c44c37927a43de4815e90c53cb1',
    file: 'src/controls.actions.js',
    test: 'test/unit/controls_handlers.js',
    regression: 'changeWidth does not change the width',
    before:
      'var target = transform.target, localPoint = getLocalPoint(transform, transform.originX, transform.originY, x, y),',
    after: "transform.originX === 'right' && localPoint.x < 0",
    spec: 'Return whether a width drag is allowed to update the target. The fixed origin is left (-1), center (0) or right (1). Local x increases to the right from that origin. A centered drag is unrestricted. Otherwise the pointer must be strictly on the opposite side from the fixed edge.',
    args: ['origin', 'x'],
    old: () => true,
    fixed: (origin, x) => origin === 0 || origin * x < 0,
    visible: [
      [-1, -5],
      [-1, 5],
    ],
    inputs: grid(
      [-1, 0, 1],
      range(257).map(i => (i - 128) / 2)
    ),
    witness: 'origin === 0 || (origin === -1 ? x > 0 : x < 0)',
  },
  {
    id: 'layout',
    repo: 'chartjs/Chart.js',
    commit: '1a1e677699f7b466c970529bbb988dde81f0ad9c',
    file: 'src/core/core.layouts.js',
    test: 'test/specs/scale.linear.tests.js',
    regression: 'should not throw errors when chart size is negative',
    before: 'const availableWidth = width - padding.width;',
    after: 'const availableWidth = Math.max(width - padding.width, 0);',
    spec: 'Return the remaining drawable width of a chart after reserving total horizontal padding. Both inputs are nonnegative. An exhausted canvas has no drawable space.',
    args: ['width', 'padding'],
    old: (width, padding) => width - padding,
    fixed: (width, padding) => (width > padding ? width - padding : 0),
    visible: [
      [0, 2],
      [2, 2],
    ],
    inputs: grid(range(65), range(65)),
    witness: 'Math.max(0,width-padding)',
  },
];
