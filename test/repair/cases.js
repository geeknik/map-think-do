// Each reference function supplies expected results. Only the public examples
// and the broken expression go into prompts. Domains also include passing inputs.
const range = n => Array.from({ length: n }, (_, i) => i);
const grid = (...axes) =>
  axes.reduce((rows, axis) => rows.flatMap(row => axis.map(x => [...row, x])), [[]]);

export const cases = [
  {
    id: 'pages',
    spec: 'Count pages needed for items at positive page size. Always show at least one page.',
    args: ['items', 'size'],
    bug: 'Math.floor(items / size) + 1',
    public: [
      [8, 4],
      [9, 4],
    ],
    domain: grid(range(32), [1, 2, 3, 4, 5, 10]),
    oracle: (items, size) => (items === 0 ? 1 : 1 + Math.floor((items - 1) / size)),
  },
  {
    id: 'wrap',
    spec: 'Rotate a valid zero-based carousel index by a signed offset of any size. Wrap in both directions.',
    args: ['index', 'offset', 'length'],
    bug: '(index + offset) % length',
    public: [
      [0, -1, 4],
      [3, 2, 4],
    ],
    domain: grid(
      range(6),
      range(51).map(i => i - 25),
      [1, 3, 4, 6]
    ).filter(([i, , n]) => i < n),
    oracle: (i, offset, n) => {
      let j = i + offset;
      while (j < 0) j += n;
      return j % n;
    },
  },
  {
    id: 'overlap',
    spec: 'Return whether two bookings [a,b) and [c,d) share positive time. Empty bookings never overlap.',
    args: ['a', 'b', 'c', 'd'],
    bug: 'a <= d && c <= b',
    public: [
      [1, 3, 3, 5],
      [1, 4, 2, 3],
    ],
    domain: grid(...Array(4).fill(range(6))).filter(([a, b, c, d]) => a <= b && c <= d),
    oracle: (a, b, c, d) => range(b - a).some(i => c <= a + i && a + i < d),
  },
  {
    id: 'quiet',
    spec: 'Return whether hour is in the daily quiet period from start inclusive to end exclusive. It may wrap past midnight. Equal endpoints disable it.',
    args: ['hour', 'start', 'end'],
    bug: 'hour >= start && hour < end',
    public: [
      [1, 22, 6],
      [10, 9, 12],
    ],
    domain: grid(range(24), [0, 4, 9, 12, 22, 23], range(24)),
    oracle: (hour, start, end) => (hour - start + 24) % 24 < (end - start + 24) % 24,
  },
  {
    id: 'shipping',
    spec: 'Price nonempty orders in cents. Charge 500 for the first three units combined, then 125 per additional group of up to four. Empty orders are free.',
    args: ['units'],
    bug: 'units === 0 ? 0 : 500 + Math.ceil(units / 4) * 125',
    public: [[1], [4], [8]],
    domain: grid(range(60)),
    oracle: units => {
      let cost = units ? 500 : 0;
      for (let i = 3; i < units; i += 4) cost += 125;
      return cost;
    },
  },
  {
    id: 'year',
    spec: 'Return whether a positive Gregorian year has a leap day.',
    args: ['year'],
    bug: 'year % 4 === 0',
    public: [[1900], [2024]],
    domain: grid(range(801).map(i => i + 1600)),
    oracle: year => new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1,
  },
  {
    id: 'tiles',
    spec: 'Count grid tiles (width w) touched by a nonempty span [start,end). The grid starts at zero. All inputs are nonnegative integers and w is positive.',
    args: ['start', 'end', 'w'],
    bug: 'Math.ceil((end - start) / w)',
    public: [
      [3, 5, 4],
      [0, 4, 4],
    ],
    domain: grid(range(12), range(15), [1, 2, 3, 4, 7]).filter(([a, b]) => a < b),
    oracle: (start, end, w) =>
      new Set(range(end - start).map(i => Math.floor((start + i) / w))).size,
  },
  {
    id: 'round',
    spec: 'Round signed amounts in tenths to whole units, nearest with exact ties away from zero.',
    args: ['tenths'],
    bug: 'Math.round(tenths / 10)',
    public: [[-15], [15], [-12]],
    domain: grid(range(301).map(i => i - 150)),
    oracle: t => Math.sign(t) * Math.floor((Math.abs(t) + 5) / 10),
  },
  {
    id: 'weekdays',
    spec: 'Count weekdays among n consecutive days starting with day s (Monday 0 through Sunday 6). n may span many weeks or be zero.',
    args: ['s', 'n'],
    bug: 'Math.floor(n / 7) * 5 + Math.min(n % 7, 5)',
    public: [
      [4, 3],
      [0, 7],
      [6, 2],
    ],
    domain: grid(range(7), range(43)),
    oracle: (s, n) => range(n).filter(i => (s + i) % 7 < 5).length,
  },
  {
    id: 'quota',
    spec: 'Distribute total jobs evenly over count workers. Give one extra to each of the earliest workers until the remainder runs out. Return the load of worker i (zero-based).',
    args: ['total', 'count', 'i'],
    bug: 'Math.ceil(total / count)',
    public: [
      [10, 3, 2],
      [10, 3, 0],
    ],
    domain: grid(range(32), [1, 2, 3, 4, 5, 6], range(6)).filter(([, n, i]) => i < n),
    oracle: (total, count, i) => range(total).filter(j => j % count === i).length,
  },
  {
    id: 'median',
    spec: 'Return the middle of three signed sensor readings, allowing ties and any input order.',
    args: ['a', 'b', 'c'],
    bug: 'Math.max(a, Math.min(b, c))',
    public: [
      [9, 1, 2],
      [1, 3, 2],
    ],
    domain: grid(...Array(3).fill([-3, -1, 0, 1, 2, 3, 9])),
    oracle: (...values) => values.sort((a, b) => a - b)[1],
  },
  {
    id: 'multiples',
    spec: 'Count integer multiples of a positive period in the closed interval [lo,hi], including zero if present. Bounds may be negative.',
    args: ['lo', 'hi', 'period'],
    bug: 'Math.floor((hi - lo) / period) + 1',
    public: [
      [1, 5, 3],
      [-3, 3, 3],
    ],
    domain: grid(...Array(2).fill(range(17).map(i => i - 8)), [1, 2, 3, 5]).filter(
      ([a, b]) => a <= b
    ),
    oracle: (a, b, p) => range(b - a + 1).filter(i => (a + i) % p === 0).length,
  },
];
