# Testing

## Choose a suite

Run these commands from the repository root with Node.js 22 to match [CI](../.github/workflows/ci.yml). Use `npm ci` for a clean install. Rebuild after TypeScript edits before running individual scenarios.

| Command             | Coverage                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| `npm test`          | Unit runner, basic MCP scenario, then plugin-manager tests.                                                    |
| `npm run test:all`  | Unit runner, all five MCP scenarios, then plugin-manager tests.                                                |
| `npm run test:unit` | Unit runner only, including memory stores, prompt handling, reasoning plugins, and the server's tool contract. |

To reproduce the CI checks after installation, run the following commands.

```bash
npm run lint
npm run format:check
npm run build
npm run test:all
```

## Run one MCP scenario

| Command                 | Scenario                                   |
| ----------------------- | ------------------------------------------ |
| `npm run test:basic`    | Linear sequence of steps                   |
| `npm run test:branch`   | Alternate paths from prior steps           |
| `npm run test:revision` | Revisions of earlier steps                 |
| `npm run test:error`    | Invalid inputs followed by a valid request |
| `npm run test:perf`     | A longer sequence of steps                 |

The [end-to-end runner](../test/map-think-do.e2e.ts) starts a fresh server process with a temporary home directory for each scenario. It cleans up the temporary data after the scenario. This isolates the SQLite database, prompts, and plugin configuration from your usual home directory.

A tool can reject a request with `result.isError` even when JSON-RPC delivers the response successfully. Expected rejections count separately from successful calls. The error scenario can therefore pass with fewer successful calls than total calls. Unexpected errors or missing rejections fail the run.

Check the process exit status and the scenario summaries. The runner writes logs under `logs/` and structured results under `test-results/` in the repository. Keep test inputs synthetic and review artifacts before sharing them. Server debug mode keeps request-content redaction enabled.

## Additional checks

Run `node dist/test/server-prompts.test.js` after building to check saved prompt values, argument completion, and a request split across reads in the middle of a UTF-8 character.

Run `node dist/test/state-manager.test.js` after building to exercise timestamp preservation during initialization, updates, loading, and reset. This suite also checks notifications for changed and unchanged timestamps.

After building, you can run these standalone JavaScript scripts directly.

```bash
node test/mcp-compliance.test.js
node test/transport-failure.test.js
```

[Prompt evaluation](../test/prompt-evaluation/README.md) runs separately with `npm run eval`. It requires `ANTHROPIC_API_KEY`, sends prompts to an external API, and can incur charges. The automated suites do not require this step.
