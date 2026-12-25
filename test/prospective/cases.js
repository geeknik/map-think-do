// New synthetic repair tasks. Each reference is a finite-domain grader only.
// Domain order also determines which discovery failure is saved.
const ints = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
const grid = (...axes) => axes.reduce((a, b) => a.flatMap(xs => b.map(x => [...xs, x])), [[]]);
const flags = [false, true];

export const cases = [
  {
    id: 'bounce',
    spec: 'A marker starts at slot zero, moves one slot per tick, and reverses at each end without pausing. Return its zero-based slot after ticks. A single slot stays fixed.',
    args: ['slots', 'ticks'],
    bug: 'ticks % slots',
    public: [
      [4, 4],
      [4, 2],
    ],
    inputs: grid(ints(1, 9), ints(0, 55)),
    oracle(slots, ticks) {
      let p = 0,
        d = 1;
      while (ticks-- && slots > 1) {
        p += d;
        if (p === 0 || p === slots - 1) d = -d;
      }
      return p;
    },
  },
  {
    id: 'stamps',
    spec: 'A loyalty card starts with stamps toward a reward. Each paid drink adds one stamp. Each five stamps immediately grant a free drink, which earns no stamp. Return how many drinks, paid and free, the budget buys if all rewards are used.',
    args: ['budget', 'price', 'stamps'],
    bug: 'Math.floor(budget/price) + Math.floor(stamps/5)',
    public: [
      [12, 3, 1],
      [4, 3, 2],
    ],
    inputs: grid(ints(0, 36), ints(1, 7), ints(0, 4)),
    oracle(budget, price, stamps) {
      let total = 0;
      while (budget >= price) {
        budget -= price;
        total++;
        if (++stamps === 5) {
          stamps = 0;
          total++;
        }
      }
      return total;
    },
  },
  {
    id: 'caret',
    spec: 'A caret is at a gap between characters. Replace the half-open character span [start,end) with count characters. Gaps strictly before start stay put. Gaps from start through end inclusive move just after the inserted text, including insertion into an empty span. Later gaps track their old characters.',
    args: ['gap', 'start', 'end', 'count'],
    bug: 'gap < start ? gap : gap + count',
    public: [
      [4, 2, 6, 1],
      [1, 3, 5, 2],
    ],
    inputs: grid(ints(0, 8), ints(0, 8), ints(0, 8), ints(0, 4)).filter(([, a, b]) => a <= b),
    oracle(gap, start, end, count) {
      if (gap < start) return gap;
      return start + count + Math.max(0, gap - end);
    },
  },
  {
    id: 'kiln',
    spec: 'A kiln bills each started 15-minute block within a day at 3 credits, capped at 10 credits for that day. The clock starts at the beginning of a day. A day lasts 1440 minutes. Return the total charge across all days, with no charge for idle time.',
    args: ['minutes'],
    bug: 'Math.min(10,3*Math.ceil(minutes/15))',
    public: [[1441], [31]],
    inputs: grid(ints(0, 4400)),
    oracle(minutes) {
      let total = 0;
      while (minutes > 0) {
        total += Math.min(10, 3 * Math.ceil(Math.min(minutes, 1440) / 15));
        minutes -= 1440;
      }
      return total;
    },
  },
  {
    id: 'swing',
    spec: 'A metronome clicks at tick zero. Gaps alternate long then short, repeating. Count clicks strictly before stop, including the initial one only if stop is positive.',
    args: ['stop', 'long', 'short'],
    bug: '2*Math.floor(stop/(long+short))',
    public: [
      [6, 4, 2],
      [7, 4, 2],
    ],
    inputs: grid(ints(0, 40), ints(2, 9), ints(1, 8)).filter(([, a, b]) => a > b),
    oracle(stop, long, short) {
      let n = 0,
        tick = 0;
      while (tick < stop) {
        tick += n % 2 === 0 ? long : short;
        n++;
      }
      return n;
    },
  },
  {
    id: 'frame',
    spec: 'Count cells in a rectangular grid within the first depth layers along any edge, counting each cell at most once. Sides may be zero and layers may meet or overlap.',
    args: ['width', 'height', 'depth'],
    bug: '2*depth*(width+height)',
    public: [
      [4, 3, 1],
      [5, 6, 0],
    ],
    inputs: grid(ints(0, 9), ints(0, 9), ints(0, 6)),
    oracle(w, h, d) {
      let n = 0;
      for (let x = 0; x < w; x++)
        for (let y = 0; y < h; y++) if (Math.min(x, y, w - 1 - x, h - 1 - y) < d) n++;
      return n;
    },
  },
  {
    id: 'headings',
    spec: 'Headings increase clockwise in whole degrees from 0 to 359. Return the shortest signed turn from current to target. Clockwise turns are positive. For an exact half turn, choose clockwise if preferRight, otherwise choose counterclockwise.',
    args: ['current', 'target', 'preferRight'],
    bug: 'target-current',
    public: [
      [350, 10, true],
      [30, 50, false],
    ],
    inputs: grid(
      [0, 1, 10, 30, 50, 90, 120, 179, 180, 181, 190, 210, 270, 300, 350, 359],
      [0, 1, 10, 30, 50, 90, 120, 179, 180, 181, 190, 210, 270, 300, 350, 359],
      flags
    ),
    oracle(a, b, right) {
      let d = b - a;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      if (Math.abs(d) === 180) return right ? 180 : -180;
      return d;
    },
  },
  {
    id: 'merge-rank',
    spec: 'Two sorted runs are merged, left before right on equal values. The selected item is the first left item of value v, with leftBefore smaller items to its left. Right values are first, first+step, ... for size items with positive step. Return the zero-based index of the selected item in the merge.',
    args: ['leftBefore', 'v', 'first', 'step', 'size'],
    bug: 'leftBefore + Math.max(0,Math.floor((v-first)/step)+1)',
    public: [
      [1, 5, 1, 2, 4],
      [2, 4, 1, 2, 4],
    ],
    inputs: grid([0, 1, 2, 5], ints(-3, 8), [-2, 0, 1, 3], [1, 2, 4], [0, 1, 3, 4, 8]),
    oracle(l, v, a, s, n) {
      let i = l;
      for (let j = 0; j < n; j++) if (a + j * s < v) i++;
      return i;
    },
  },
  {
    id: 'benches',
    spec: 'A line of n seats is empty. Occupied seats must have at least gap empty seats between them. A seat immediately outside the left or right end may already be occupied as indicated. Return the maximum number of people that can sit inside. Ignore any spacing violation between the two outside seats themselves.',
    args: ['n', 'gap', 'left', 'right'],
    bug: 'Math.floor(n/(gap+1))',
    public: [
      [5, 1, false, false],
      [4, 1, true, false],
    ],
    inputs: grid(ints(0, 18), ints(0, 5), flags, flags),
    oracle(n, g, l, r) {
      let last = l ? -1 : -100,
        count = 0;
      for (let i = 0; i < n; i++)
        if (i - last > g && (!r || n - i > g)) {
          last = i;
          count++;
        }
      return count;
    },
  },
  {
    id: 'allocate',
    spec: 'Divide coins evenly among players, with one leftover coin each going clockwise from starter until exhausted. Positions increase clockwise, are zero based and wrap. Return the coins given to player.',
    args: ['coins', 'players', 'starter', 'player'],
    bug: 'Math.floor(coins/players)+(player < coins%players ? 1 : 0)',
    public: [
      [7, 3, 2, 2],
      [6, 3, 1, 0],
    ],
    inputs: grid(ints(0, 26), ints(1, 7), ints(0, 6), ints(0, 6)).filter(
      ([, n, s, p]) => s < n && p < n
    ),
    oracle(c, n, s, p) {
      let amount = 0;
      for (let i = 0; i < c; i++) if ((s + i) % n === p) amount++;
      return amount;
    },
  },
  {
    id: 'snake',
    spec: 'Rows of labels contain width items, except that the final row may be shorter. Row zero goes left to right, row one right to left and so on. Each row is left aligned and uses only its occupied columns, even when reversed. Return the zero-based column of index among total labels in print order.',
    args: ['index', 'total', 'width'],
    bug: 'index%width',
    public: [
      [4, 7, 4],
      [2, 7, 4],
    ],
    inputs: grid(ints(0, 18), ints(1, 19), ints(1, 8)).filter(([i, n]) => i < n),
    oracle(i, n, w) {
      let flip = false;
      while (i >= w) {
        flip = !flip;
        i -= w;
        n -= w;
      }
      return flip ? Math.min(n, w) - 1 - i : i;
    },
  },
  {
    id: 'align',
    spec: 'A record starts at byte offset start. Its header uses header bytes. Insert the fewest padding bytes needed so the payload begins at an absolute offset divisible by boundary. If empty is true, the payload is omitted and there is no padding. Return padding length only.',
    args: ['start', 'header', 'boundary', 'empty'],
    bug: 'boundary - header%boundary',
    public: [
      [3, 2, 8, false],
      [0, 2, 8, false],
    ],
    inputs: grid(ints(0, 14), ints(0, 9), [1, 2, 3, 4, 8, 16], flags),
    oracle(a, h, b, e) {
      let n = 0;
      while (!e && (a + h + n) % b) n++;
      return n;
    },
  },
  {
    id: 'snap',
    spec: 'A slider allows zero, every positive multiple of step below end, and end itself even if off grid. Return the allowed position nearest to x, breaking equal distances toward the larger position. x may lie outside the slider.',
    args: ['x', 'step', 'end'],
    bug: 'Math.min(end,Math.max(0,Math.round(x/step)*step))',
    public: [
      [8, 6, 10],
      [2, 4, 10],
    ],
    inputs: grid(ints(-3, 23), ints(1, 8), ints(0, 18)),
    oracle(x, s, e) {
      let best = 0;
      for (let i = s; i < e; i += s) if (Math.abs(x - i) <= Math.abs(x - best)) best = i;
      return Math.abs(x - e) <= Math.abs(x - best) ? e : best;
    },
  },
  {
    id: 'motion',
    spec: 'Return whether a motion passes. At least half the members must attend, counting abstainers. Yes votes must be at least two thirds of votes cast excluding abstentions, with at least one vote cast. All attendees are counted in exactly one of yes, no or abstain.',
    args: ['members', 'yes', 'no', 'abstain'],
    bug: 'yes*3 >= members*2',
    public: [
      [9, 4, 2, 1],
      [6, 4, 1, 0],
    ],
    inputs: grid(ints(1, 12), ints(0, 12), ints(0, 12), ints(0, 12)).filter(
      ([m, y, n, a]) => y + n + a <= m
    ),
    oracle(m, y, n, a) {
      const cast = y + n;
      return cast > 0 && cast + a >= Math.ceil(m / 2) && y >= Math.ceil((2 * cast) / 3);
    },
  },
  {
    id: 'fan',
    spec: 'Return the next fan state as a boolean. Maintenance forces off, even during an alarm. Otherwise an alarm forces on. In normal operation turn on at or above 28, off strictly below 22, and keep the previous state between those thresholds.',
    args: ['temp', 'on', 'alarm', 'maintenance'],
    bug: 'alarm || (!maintenance && temp>=28)',
    public: [
      [25, true, false, false],
      [30, false, false, false],
    ],
    inputs: grid(ints(18, 31), flags, flags, flags),
    oracle(t, on, a, m) {
      if (m) return false;
      if (a) return true;
      return on ? t >= 22 : t >= 28;
    },
  },
  {
    id: 'booklet',
    spec: 'Booklet pages are numbered from one. Pad the end with blanks to a multiple of four. On the front of each folded sheet pair the last remaining page on the left and first on the right. The back consumes the next page from each end. Return the front left page of sheet (zero based from outside), or zero for a blank.',
    args: ['pages', 'sheet'],
    bug: 'pages-2*sheet',
    public: [
      [9, 0],
      [12, 1],
    ],
    inputs: grid(ints(1, 60), ints(0, 14)).filter(([p, s]) => 4 * s < p),
    oracle(p, s) {
      const a = ints(1, p);
      while (a.length % 4) a.push(0);
      return a[a.length - 1 - 2 * s];
    },
  },
  {
    id: 'trimmed',
    spec: 'Return the sum of four judge scores after discarding one lowest and one highest score. Remove exactly two scores even when values tie.',
    args: ['a', 'b', 'c', 'd'],
    bug: 'Math.min(a,b)+Math.max(c,d)',
    public: [
      [0, 2, 3, 4],
      [2, 2, 2, 2],
    ],
    inputs: grid(...Array(4).fill(ints(-2, 4))),
    oracle(...values) {
      const sorted = values.sort((a, b) => a - b);
      return sorted[1] + sorted[2];
    },
  },
  {
    id: 'refills',
    spec: 'You have full bottles and some empty bottles. Drink all full bottles. Each one yields an empty. Trade rate empties for one full bottle as often as possible and drink those too. No borrowing. Return the total number drunk. The trade rate is at least two.',
    args: ['full', 'empty', 'rate'],
    bug: 'full+Math.floor((full+empty)/rate)',
    public: [
      [9, 0, 3],
      [3, 0, 3],
    ],
    inputs: grid(ints(0, 22), ints(0, 10), ints(2, 8)),
    oracle(f, e, r) {
      let total = f;
      e += f;
      while (e >= r) {
        total++;
        e -= r - 1;
      }
      return total;
    },
  },
  {
    id: 'fare',
    spec: 'A ticket machine accepts only coins worth 3 or 5. Return the minimum number of coins that pay amount exactly, or -1 if impossible. You have unlimited coins. Zero requires no coins.',
    args: ['amount'],
    bug: 'Math.ceil(amount/5)',
    public: [[7], [10]],
    inputs: grid(ints(0, 150)),
    oracle(n) {
      let best = Infinity;
      for (let a = 0; a * 5 <= n; a++)
        if ((n - 5 * a) % 3 === 0) best = Math.min(best, a + (n - 5 * a) / 3);
      return Number.isFinite(best) ? best : -1;
    },
  },
  {
    id: 'duet',
    spec: 'Two lights flash at integer ticks. One flashes at 0,4,8,... and the other at 0,6,12,... . Count ticks in the inclusive range [lo,hi] when exactly one flashes.',
    args: ['lo', 'hi'],
    bug: 'Math.floor(hi/4)+Math.floor(hi/6)-Math.floor(lo/4)-Math.floor(lo/6)',
    public: [
      [0, 12],
      [1, 6],
    ],
    inputs: grid(ints(0, 60), ints(0, 60)).filter(([l, h]) => l <= h),
    oracle(l, h) {
      let count = 0;
      for (let i = l; i <= h; i++) if ((i % 4 === 0) !== (i % 6 === 0)) count++;
      return count;
    },
  },
];
