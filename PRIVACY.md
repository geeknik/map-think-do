# Map. Think. Do. privacy policy

Last updated December 26, 2026

**We don’t collect data from your use of the local MCP server.** The default server sends no usage analytics, crash reports, or conversation content to the maintainers. It runs locally and exchanges requests and responses with your MCP client over standard input and output.

**The server saves data on the machine running it.** It does not encrypt its SQLite database or saved prompt values. Avoid including secrets or personal information in your inputs.

## Comparing reports from the terminal

`map-think-do compare` reads the local files you name and compares them in memory. It sends no data over the network, starts no MCP server and writes no history or report files. Its output includes run and test IDs, which can contain private test inputs. Your shell history may retain file paths, and redirected output or CI logs may retain the comparison.

## What the server saves

The default location is `~/.map-think-do/` in the home directory of the account running the server.

- **Reasoning history.** `memory.db` stores the text submitted as each thought, including any code, test results, or observations you include. It also stores session IDs, timestamps, step numbers, branch and revision details, generated output, recent context, and analysis metadata. The server uses this history to track steps and detect repeated work.
- **Feedback.** The same database stores reported outcomes, scores, optional comments, and optional `reusable_decision` text. The server uses these records for local summaries and to recall similar cases.
- **Failing examples.** If you include a `counterexample` in feedback, the server saves its key, inputs, expected result and observed result in `memory.db`. It does not extract examples from thoughts or comments. A lookup alone does not save the `regression_key` in your thought history.
- **Comparing fixes.** The server compares `regression_results` in memory. It leaves that field out of SQLite, thought history and plugin inputs. The response includes saved cases and can identify which candidates failed. Anything you also put in the `thought` text is saved as usual.
- **Test runs.** The server compares `test_runs` in memory and returns run IDs and test IDs to your client. It keeps reports and comparisons out of SQLite, thought history and plugin inputs. Text copied into a thought or feedback is saved as usual.
  - If you submit a Jest or Vitest JSON report or a JUnit XML report, your client sends the entire report. It can contain environment properties, local paths, logs and failure messages. The server discards these details and never opens report paths.
  - Test IDs come from assertion `fullName` values in JSON or `classname::name` pairs in XML. These names can include test inputs. If the report or names contain private data, send explicit, non-sensitive ID lists instead.
- **Prompt defaults.** `prompt_values.json` can save `working_directory` across prompts and `language` per prompt. Later clients can receive these values in prompt completions and rendered prompts. Older installations may also have prompt files under `~/.code-reasoning/`.

## Who can see it

Anyone who can read these files can read their contents. **Starting a new session does not isolate your data.** A client using the same database can receive a previous outcome, matching terms, and any shared decision in `prior_outcomes`. Recall excludes earlier thought text, feedback comments, and session IDs. Omit `reusable_decision` to keep the decision out of recall. Use separate operating system accounts for separate histories.

Any client sharing the database can request saved examples with the matching `regression_key`. The key provides no access control. Use synthetic values or omit `counterexample` entirely. Correcting feedback can withdraw an example from recall while leaving the original values on disk.

Your MCP client receives the server’s replies and may log them or forward them to a model provider. Diagnostics go to standard error and can include local paths, session IDs, prompt and argument names, timing, and errors. Review logs before sharing them, even with redaction enabled.

The default external server list is empty. The server automatically starts programs configured in `mcp-servers.json` and loads code from `plugins/`. These additions can access data or contact other services. Only install integrations you trust.

## Retention and deletion

Closing the client or uninstalling the package leaves local history in place. At startup and every 100 processed thoughts, the server keeps the newest 10,000 thoughts and removes eligible older ones. It also keeps older thoughts linked to outcomes, marked successful, or rated at least 0.7 for effectiveness. Sessions, feedback, and saved prompt defaults have no automatic expiration. Correcting feedback changes what recall uses but leaves earlier reports in the database.

To clear local data, stop all server instances using that home directory first.

1. To erase history and feedback, delete `memory.db` and any `memory.db-wal` and `memory.db-shm` files beside it. This affects every client sharing that database.
2. To clear prompt defaults, delete `prompt_values.json`. Check the legacy directory too. You can keep your custom prompts, plugins, and server configuration.
3. Check client logs, backups, synced folders, and model provider histories separately. Deleting local files does not remove those copies.

We have no remote copy of your local history to retrieve or delete. If you choose to [report a problem on GitHub](https://github.com/geeknik/map-think-do/issues), we can see what you submit. Public issues are visible to everyone. Use [private vulnerability reporting](https://github.com/geeknik/map-think-do/security/advisories/new) for sensitive security reports. Please use synthetic examples and leave out database files and private logs.
