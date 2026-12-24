# map-think-do

Map. Think. Do. is an experimental MCP server for working through a problem one step at a time. You can revise a step, explore a branch, and report how the solution worked out. The server tracks sessions in SQLite and provides prompt templates, bias indicators, and suggested next actions.

The server advertises two tools over stdio.

| Tool                    | When to call it                                                          |
| ----------------------- | ------------------------------------------------------------------------ |
| `map-think-do`          | Add a reasoning step, revise an earlier step, or explore an alternative. |
| `map-think-do-feedback` | Report the outcome once you have tested the proposed solution.           |

The server still accepts `code-reasoning` as an alias for `map-think-do` from older clients. Only the two advertised names appear in `tools/list`.

## Installation

Use Node.js 22 to match CI. The package requires Node.js 20 or later. From a local checkout, install the locked dependencies and print the CLI help.

```bash
npm ci
node dist/index.js --help
```

The install runs the build through `prepare`. After editing TypeScript, run `npm run build`. If you install `@geeknik/map-think-do` globally, the executable is `map-think-do`.

## MCP Configuration

Replace the path in this example with the absolute path to your compiled entry point. Your MCP client starts the process and communicates with it over stdin and stdout.

```json
{
  "mcpServers": {
    "map-think-do": {
      "command": "node",
      "args": ["/absolute/path/to/map-think-do/dist/index.js"]
    }
  }
}
```

## Record a step

Pass this object as the `arguments` of a `tools/call` request for `map-think-do`. All four fields are required.

```json
{
  "thought": "The request fails only when the result set is empty. Check how the handler formats an empty list.",
  "thought_number": 1,
  "total_thoughts": 2,
  "next_thought_needed": true
}
```

Use a nonempty `thought` of up to 20,000 characters, a `thought_number` from 1 to 20, and a positive integer for `total_thoughts`. Set `next_thought_needed` to `false` on the final step.

To revise the first step, send another call in the same session.

```json
{
  "thought": "The handler returns an empty list correctly. The client assumes the first item exists, so handle the empty state before reading it.",
  "thought_number": 2,
  "total_thoughts": 2,
  "next_thought_needed": false,
  "is_revision": true,
  "revises_thought": 1
}
```

For a branch, supply both `branch_from_thought` and a nonempty `branch_id`. Reference an existing step and omit the revision fields. You can also supply the boolean `needs_more_thoughts`. Both tools reject unknown fields. Omit unused optional fields entirely, including those shown only in the revision example.

## Report the outcome

Check for a JSON-RPC error and then check `result.isError`. On success, parse the JSON string in `result.content[0].text` and keep its `session_id`. Replace the placeholder below with that value when calling `map-think-do-feedback`.

```json
{
  "session_id": "<session_id from the reasoning response>",
  "outcome": "success",
  "score": 1,
  "comment": "The empty-list regression test passes and existing results still render."
}
```

The required `outcome` is `success`, `failure`, or `partial`. The required `score` ranges from 0 to 1 inclusive. The optional `comment` accepts up to 2,000 characters.

A response with `status` set to `feedback_recorded` acknowledges the feedback. Check `outcome_persisted` to confirm SQLite saved it. The server can return `false` if it cannot find a stored thought for the session or the database write fails.

## Output Shape

The reasoning response includes the step number, total estimate, branch names, and history length. These fields describe the server's analysis.

- `cognitive_insights` and `cognitive_interventions`, with context explaining why an intervention fired.
- `hypothesis_ledger`, including the latest confidence change for each hypothesis.
- `reasoning_mode`, `recent_mode_shifts`, and `action_ranking`.
- `detected_biases`, `ai_recommendations`, and `recommended_external_tools`.
- `metacognitive_awareness`, `creative_pressure`, `breakthrough_likelihood`, `cognitive_flexibility`, and `insight_potential`.

These values are heuristics. Verify suggestions independently before acting on them. The project makes no claim of consciousness, sentience, or general intelligence.

## Running and storage

```bash
node dist/index.js --debug
```

The server waits for JSON-RPC messages on stdin. Diagnostics go to stderr. Debug mode keeps request-content redaction enabled. Use `--help` or `-h` to print usage and exit.

**Thoughts and feedback persist across restarts** in `~/.map-think-do/memory.db`. The server also saves prompt values locally. Keep secrets out of these inputs. Review [storage, retention, and legacy prompt migration](./docs/configuration.md) before using an existing `~/.code-reasoning` directory.

## Testing

Run `npm test` for the unit suites, basic MCP scenario, and plugin-manager tests. To run all five MCP scenarios alongside the unit and plugin-manager tests, use the full CI checks.

```bash
npm run lint
npm run format:check
npm run build
npm run test:all
```

See [Testing](./docs/testing.md) for individual scenarios, protocol checks, and test output. For a walkthrough, `npm run demo` starts the compiled server using your usual home directory, so its sample thoughts can enter your local history.

## Security notes

Run `npm audit` for all dependencies or `npm audit --omit=dev` for runtime dependencies. A scoped override keeps the TypeScript ESLint parser's `minimatch` dependency on the 11.x line. Revisit the override when the parser adopts a compatible patched range. The mathjs regression tests cover array-method writes, forged matrix indices, and ordinary calculations.

The separate filesystem memory store rejects unsafe IDs and requires `MEMORY_STORE_KEY` when encryption is enabled. This setting does not encrypt the default SQLite database. Custom prompts load from JSON files in the configured prompts directory.

## Documentation

- [Architecture Notes](./docs/AGI-TRANSFORMATION.md)
- [Configuration](./docs/configuration.md)
- [Testing](./docs/testing.md)
- [Docs Index](./docs/README.md)
- [Test Notes](./test/README.md)
