// Historical decisions, isolated from their side effects. Only the old excerpt,
// contract, parameter names and two observed examples go to either chat.
const timers = '028ac4a1e8ec2fcd58893c4b67b7712105bf7358';
const metrics = '1d6735d89deb29430cb66c66ac128e5e741de1c5';
const plugin = 'src/cognitive/plugins/phase5-integration-plugin.ts';
const range = n => Array.from({ length: n }, (_, i) => i);
const flags = [false, true];
const grid = (...axes) =>
  axes.reduce((rows, axis) => rows.flatMap(row => axis.map(v => [...row, v])), [[]]);
const positions = max => range(max + 1).flatMap(n => range(n).map(i => [i, n]));

export const cases = [
  {
    id: 'expiry',
    commit: timers,
    file: plugin,
    before: 'p => Date.now() - p.timeframe < 900000',
    after: 'this.temporalPredictions.filter(p => p.timeframe > Date.now())',
    spec: 'Return whether a prediction should survive cleanup. now and timeframe are absolute millisecond timestamps. A prediction expires at its target time.',
    args: ['now', 'timeframe'],
    visible: [
      [1000000, 999999],
      [1000000, 1000001],
    ],
    inputs: grid(
      [1000000, 1700000000000],
      [-900001, -900000, -899999, -1, 0, 1, 899999, 900000, 900001]
    ).map(([t, d]) => [t, t + d]),
    old: (now, t) => now - t < 900000,
    fixed: (now, t) => t > now,
    witness: 'now < timeframe',
  },
  {
    id: 'context',
    commit: '0655c6f03ad8637a0ffd8a540798029264477f56',
    file: 'src/server.ts',
    before: 'previous_thoughts: this.thoughtHistory.map(t => t.thought)',
    after: '.slice(-MAX_PREVIOUS_THOUGHTS_CONTEXT)',
    spec: 'History is oldest first. Return the number of entries to skip from the front before mapping the most recent limit thoughts. A short history must stay intact. limit is positive.',
    args: ['length', 'limit'],
    visible: [
      [2, 5],
      [8, 5],
    ],
    inputs: grid(range(21), [1, 2, 5, 10, 20]),
    old: () => 0,
    fixed: (n, k) => n - range(n).slice(-k).length,
    witness: 'Math.max(0,length-limit)',
  },
  {
    id: 'feedback',
    commit: metrics,
    file: plugin,
    before: `if (outcome === 'success') {
      this.metrics.success_rate = (this.metrics.success_rate + 1) / 2;`,
    after: 'this.metrics.success_rate += (successValue - this.metrics.success_rate) / n',
    spec: 'Return the new mean success rate after n total activations INCLUDING this one. rate is the previous mean (initially zero). Every activation has equal weight. outcome is 1 for success, 0 for partial credit worth half, -1 for failure. Previously failure multiplied rate by 0.9 and partial left it unchanged.',
    args: ['rate', 'n', 'outcome'],
    visible: [
      [0, 1, 1],
      [0.5, 4, -1],
    ],
    inputs: [1, 2, 4, 8, 16, 32].flatMap(n =>
      grid(n === 1 ? [0] : range(2 * n - 1).map(x => x / (2 * (n - 1))), [n], [-1, 0, 1])
    ),
    old: (r, n, o) => (o === 1 ? (r + 1) / 2 : o === -1 ? r * 0.9 : r),
    fixed: (r, n, o) => r + ((o === 1 ? 1 : o === 0 ? 0.5 : 0) - r) / n,
    witness: '(rate*(n-1)+(outcome+1)/2)/n',
    tolerance: 1e-12,
  },
  {
    id: 'notification',
    commit: '1436715b7bfdbf4b6d2c3273394a364079a74669',
    file: 'src/state/state-manager.ts',
    before: `if (
          typeof newValue === 'object' &&
          typeof oldValue === 'object' &&
          newValue !== null &&
          oldValue !== null &&
          !Array.isArray(newValue)
        ) {
          // Recursively check nested objects
          changes.push(...this.findStateChanges(oldValue, newValue, currentPath));`,
    after: 'Object.is(oldValue.getTime(), newValue.getTime())',
    spec: 'Two different Date objects have no enumerable fields, so recursion misses changes. Return whether to notify the subscriber. Compare instants, treating two invalid dates as equal. An invalid date supplies a placeholder 0 for its milliseconds.',
    args: ['oldValid', 'oldMs', 'newValid', 'newMs'],
    visible: [
      [true, 0, true, 1],
      [true, 1, true, 1],
    ],
    inputs: grid([null, -1, 0, 1, 1700000000000], [null, -1, 0, 1, 1700000000000]).map(([a, b]) => [
      a !== null,
      a ?? 0,
      b !== null,
      b ?? 0,
    ]),
    old: () => false,
    fixed: (a, x, b, y) =>
      !Object.is(new Date(a ? x : NaN).getTime(), new Date(b ? y : NaN).getTime()),
    witness: 'oldValid !== newValid || (oldValid && oldMs !== newMs)',
  },
  {
    id: 'recency',
    commit: timers,
    file: plugin,
    before: 'e => Date.now() - e.scenario.length < 300000',
    after: 'const recentEvaluations = this.ethicalEvaluations.slice(-10)',
    spec: 'Evaluations have no timestamp. Return whether to include this evaluation in the latest ten for alignment scoring. index is zero based, oldest first. count includes this evaluation. now is milliseconds and length is the scenario string length.',
    args: ['index', 'count', 'now', 'length'],
    visible: [
      [0, 1, 1000000, 25],
      [0, 11, 1000000, 25],
    ],
    inputs: positions(11).flatMap(([i, n]) =>
      grid([i], [n], [1000000, 1700000000000], [0, 25, 300])
    ),
    old: (i, n, now, len) => now - len < 300000,
    fixed: (i, n) => range(n).slice(-10).includes(i),
    witness: 'index >= count - 10',
  },
  {
    id: 'health',
    commit: metrics,
    file: 'src/state/state-service.ts',
    before: 'cognitive.confidence_trajectory.slice(-1)[0] < 0.3 ||',
    after: '(cognitive.confidence_trajectory?.slice(-1)[0] ?? 0.5) < 0.3 ||',
    spec: 'The critical-state check already passed. Return whether health is degraded. Low engagement or low latest confidence each suffice (below 0.3). If no latest confidence exists, the supplied confidence is a placeholder and must have no effect.',
    args: ['hasLatest', 'confidence', 'engagement'],
    visible: [
      [false, 0, 0.8],
      [true, 0.1, 0.8],
    ],
    inputs: grid(flags, [0, 0.1, 0.29, 0.3, 0.31, 1], [0, 0.29, 0.3, 0.8, 1]),
    old: (has, value, e) => (has ? value < 0.3 || e < 0.3 : 'TypeError'),
    fixed: (has, value, e) => ((has ? [value] : undefined)?.slice(-1)[0] ?? 0.5) < 0.3 || e < 0.3,
    witness: '(hasLatest && confidence < 0.3) || engagement < 0.3',
  },
  {
    id: 'worklist',
    commit: metrics,
    file: plugin,
    before: `for (const prompt of this.recursivePrompts) {
      if (prompt.depth < 3 && Math.random() < 0.2) {`,
    after: 'for (const prompt of [...this.recursivePrompts])',
    spec: 'Generating a follow-up appends it to the live array. Return whether to generate for an item at zero-based index during this tick. Keep the existing depth and random-draw rules. Only items present at tick start qualify. initial is the starting length and current is the live length.',
    args: ['index', 'initial', 'current', 'depth', 'draw'],
    visible: [
      [1, 1, 2, 0, 0.1],
      [0, 1, 2, 0, 0.1],
    ],
    inputs: [1, 2, 5].flatMap(n =>
      range(n + 1).flatMap(extra =>
        grid(range(n + extra), [n], [n + extra], [0, 2, 3], [0.1, 0.2, 0.5])
      )
    ),
    old: (i, n, size, depth, draw) => depth < 3 && draw < 0.2,
    fixed: (i, n, size, depth, draw) => range(n).includes(i) && depth < 3 && draw < 0.2,
    witness: 'index < initial && depth < 3 && draw < 0.2',
  },
  {
    id: 'reply',
    commit: '00364e1f317ac04502829069747c43fe3552fa36',
    file: 'test/map-think-do.e2e.ts',
    before: 'const success = !response.error;',
    after: 'payload.thought_history_length === results.successfulThoughts + 1',
    spec: 'Return whether a normal tool call succeeded. RPC errors fail. Require processed status, the requested thought number echoed back and history length reflecting exactly one new success since the prior successes.',
    args: ['rpcError', 'processed', 'requested', 'echoed', 'length', 'prior'],
    visible: [
      [false, false, 1, 1, 1, 0],
      [false, true, 1, 1, 1, 0],
    ],
    inputs: grid(flags, flags, [1, 2, 3], [1, 2, 3], range(5), range(4)),
    old: error => !error,
    fixed: (error, processed, requested, echoed, length, prior) =>
      !error && processed && echoed === requested && length === prior + 1,
    witness: '!rpcError && processed && requested === echoed && length === prior + 1',
  },
];
