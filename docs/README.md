# Map. Think. Do. documentation

The npm package `@geeknik/map-think-do` installs the `map-think-do` executable. It advertises two MCP tools over stdio.

| Tool                    | Use                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `map-think-do`          | Record a step, revise a prior step, or explore a branch. Keep the returned `session_id` for feedback. |
| `map-think-do-feedback` | Report the outcome of a session. Check `outcome_persisted` to confirm the database write.             |

Older clients can still call `code-reasoning` as an alias for `map-think-do`. It does not appear in `tools/list`.

## Guides

- [Quick start and tool arguments](../README.md) includes a reasoning example and its follow-up.
- [Privacy policy](../PRIVACY.md) explains what stays on disk, what other clients can see, and how to delete local data.
- [Configuration](./configuration.md) covers client setup, CLI flags, local storage, and legacy prompt files.
- [Examples](./examples.md) shows ways to structure reasoning tasks.
- [Prompts](./prompts.md) describes prompt templates and saved arguments.
- [Testing](./testing.md) explains the automated suites and optional tools.
- [Architecture notes](./AGI-TRANSFORMATION.md) describe the cognitive modules. Their scores and recommendations are heuristics.
