# Configuration

## Connect an MCP client

For a local checkout, build the server and replace the example path below with the absolute path to the compiled entry point. Use the Node.js executable available to your MCP client.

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

If the client can find the globally installed `map-think-do` executable, set `command` to `map-think-do` and omit `args`. The server advertises `map-think-do` and `map-think-do-feedback`. It also accepts `code-reasoning` as a legacy alias for the first tool.

## CLI and logging

| Flag           | Behavior                                                                    |
| -------------- | --------------------------------------------------------------------------- |
| `--help`, `-h` | Print usage and exit without starting the server.                           |
| `--debug`      | Increase diagnostic detail while keeping request-content redaction enabled. |

During an MCP session, the server reserves stdout for JSON-RPC and writes diagnostics to stderr. Even with redaction, diagnostics can include session IDs, paths, and prompt and argument names. Closing stdin ends the server session.

The server keeps runtime flags [in memory](../src/utils/config-manager.ts). Prompts are enabled by default. There is no `--config-dir` flag. The default settings are defined in code.

```json
{
  "maxThoughtLength": 20000,
  "timeoutMs": 60000,
  "maxThoughts": 20,
  "debug": false,
  "promptsEnabled": true
}
```

## Local files

The server uses the home directory of the account running the process. See the [privacy policy](../PRIVACY.md) for how clients share data and how to clear it. Under `~/.map-think-do/` the server uses these paths by default.

| Path                 | Purpose                                                                    |
| -------------------- | -------------------------------------------------------------------------- |
| `memory.db`          | SQLite database containing thought text, sessions, outcomes, and feedback. |
| `prompt_values.json` | Saved prompt argument values.                                              |
| `prompts/`           | Custom JSON prompt templates.                                              |
| `mcp-servers.json`   | External MCP servers to connect to at startup. The initial list is empty.  |
| `plugins/`           | Dynamic plugins loaded at startup and watched for changes.                 |

Only install trusted plugins and server configurations. Avoid secrets in thoughts, comments, or prompt arguments. Log redaction does not redact the underlying database or saved prompt values.

### Saved prompt values

The [prompt value manager](../src/prompts/valueManager.ts) saves only `working_directory` globally and `language` per prompt. It trims each value and skips empty strings and values longer than 4,096 characters. It writes `prompt_values.json` only when a permitted value changes. The file is capped at 256 KiB.

On Unix, the manager creates a temporary file with mode `0600` and atomically renames it into place. If the existing file is unreadable, oversized, or contains invalid JSON, the manager leaves it untouched and keeps updates in memory for that run. On Unix the same applies to a symlink at the file path. Check stderr if changes disappear after a restart.

### Legacy prompts

At startup, [prompt path selection](../src/utils/config.ts) prefers `~/.map-think-do/`. It falls back to `~/.code-reasoning/` only if the new directory is absent and the old one exists. SQLite creates the new directory even when the server reads legacy prompts, so the next startup can use a different prompt directory.

To migrate, stop the server and back up both directories. Copy custom prompt files and merge saved values into the new locations, preserving any newer entries. Restart and verify the prompts in your client. The server does not copy the legacy files for you.

### Reasoning history and feedback

The server keeps up to 20 recent steps in the active history. SQLite retains thoughts across restarts. A new process starts a new session, so save the original `session_id` to report that session's outcome later.

[SQLite pruning](../src/memory/sqlite-store.ts) runs at startup and every 100 processed thoughts. It keeps the newest 10,000 thoughts and protects older thoughts linked to outcomes, marked successful, or scored at least 0.7 for effectiveness. The database can therefore exceed 10,000 thoughts. This pruning leaves outcome records and feedback in place.

`MEMORY_STORE_KEY` applies only to the separate filesystem store when `encryptSensitiveData` is enabled. It does not encrypt the default SQLite database.
