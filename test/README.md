# Test notes

Run `npm test` from the repository root for the unit suites, basic MCP scenario, and plugin-manager tests. To include all five MCP scenarios, run the following commands.

```bash
npm run build
npm run test:all
```

## Where to add tests

- Register unit suites in [unit-test-runner.ts](./unit-test-runner.ts).
- Check tool schemas and response behavior in [server-tool.test.ts](./server-tool.test.ts).
- Exercise stdio requests in [map-think-do.e2e.ts](./map-think-do.e2e.ts). Each scenario gets a fresh server and temporary home. Specify which calls should return tool errors.
- The [plugin-manager suite](../tests/plugin-manager.test.ts) runs separately after the MCP scenarios.

TypeScript files in `test/` and `tests/` compile into `dist/test/` and `dist/tests/`, respectively. The standalone [protocol](./mcp-compliance.test.js) and [transport](./transport-failure.test.js) scripts run directly from source against the compiled server.

See [Testing](../docs/testing.md) for scenario commands, result interpretation, and optional prompt evaluation.
