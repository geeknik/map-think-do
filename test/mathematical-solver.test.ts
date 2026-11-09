import assert from 'node:assert/strict';
import { MathematicalSolver } from '../src/cognitive/external-reasoning/tools/mathematical-solver.js';

export async function runMathematicalSolverTests(): Promise<void> {
  const solver = new MathematicalSolver();

  // Harmless probes of the two access-control failures fixed in mathjs 15.2.0.
  // GHSA-29qv-4j9f-fjw5: raw arrays must not allow method replacement.
  // GHSA-jvff-x2qm-6286: matrix indices must be real arrays, not callback objects.
  for (const { expression, scope, error } of [
    { expression: 'items.map = 1', scope: { items: [] }, error: /No access to property "map"/ },
    {
      expression: 'matrix().get({"length": 1, "reduce": f(callback, a) = 42})',
      scope: {},
      error: /Array expected for index/,
    },
  ]) {
    const result = await solver.execute({
      operation: 'calculate',
      parameters: { expression, scope },
    });
    assert.equal(result.success, false, `Unsafe expression must be rejected: ${expression}`);
    assert.equal(result.error?.code, 'MATH_ERROR');
    assert.match(result.error?.message ?? '', error);
  }

  const calculation = await solver.execute({
    operation: 'calculate',
    parameters: { expression: 'sqrt(16) + offset', scope: { offset: 3 } },
  });
  assert.equal(calculation.success, true);
  assert.equal(calculation.result.result, 7);

  const matrix = await solver.execute({
    operation: 'matrix_operation',
    parameters: {
      matrix: [
        [1, 2],
        [3, 4],
      ],
      operation: 'transpose',
    },
  });
  assert.equal(matrix.success, true);
  assert.deepEqual(matrix.result.result, [
    [1, 3],
    [2, 4],
  ]);

  const derivative = await solver.execute({
    operation: 'derivative',
    parameters: { expression: 'x^2', variable: 'x' },
  });
  assert.equal(derivative.success, true);
  assert.equal(derivative.result.derivative, '2 * x');

  const conversion = await solver.execute({
    operation: 'convert_units',
    parameters: { value: '5 km', to_unit: 'm' },
  });
  assert.equal(conversion.success, true);
  assert.equal(conversion.result.converted, '5000 m');

  console.log('✅ MathematicalSolver security and compatibility tests passed');
}
