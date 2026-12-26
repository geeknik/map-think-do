# map-think-do

Map. Think. Do. is an experimental MCP server for working through a problem one step at a time. You can revise a step, explore a branch, and report how the solution worked out. When a similar problem comes up, the server can [recall past outcomes](#recall-past-outcomes) from local SQLite history and [check which fixes already failed](#check-before-retrying-a-fix).

You can also compare test reports [in GitHub Actions](#compare-in-github-actions) or [from the terminal](#compare-from-the-terminal) to see which failures just appeared, came back or persisted. Both work without an MCP client or a model.

**Privacy.** The server saves thoughts and feedback locally in an unencrypted database. It sends no telemetry to the maintainers. Read the [privacy policy](./PRIVACY.md) for what other clients can see and how to clear your history.

The server advertises two tools over stdio.

| Tool                    | When to call it                                                          |
| ----------------------- | ------------------------------------------------------------------------ |
| `map-think-do`          | Add a reasoning step, revise an earlier step, or explore an alternative. |
| `map-think-do-feedback` | Report the outcome once you have tested the proposed solution.           |

The server still accepts `code-reasoning` as an alias for `map-think-do` from older clients. Only the two advertised names appear in `tools/list`.

[Installation](#installation) · [Triage results](#does-mcp-help-triage-failures) · [Compare test runs](#compare-test-runs) · [Repair advice](#does-repair-advice-help) · [New bugs](#do-saved-checks-help-on-new-bugs) · [Targeted retries](#does-replaying-a-failure-help) · [Failure recall](#does-failure-recall-prevent-repeat-mistakes) · [Choosing one test](#which-test-is-worth-running-first) · [Historical bugs](#historical-bug-benchmark) · [Multi-file debugging](#multi-file-debugging-benchmark) · [Bug repair](#bug-repair-benchmark) · [Repeat detection](#benchmark-for-spotting-repeated-work)

## What happens when the test suite changes?

**A simple diff flagged 47 newly failing tests in one Click comparison. Only 16 had passed before.** We held Click at 8.1.7 and switched from the 8.1.8 tests to the 8.2.0 tests. Of 49 failures, two continued, 16 went from pass to fail and 31 IDs were absent from the baseline. The [CLI](#compare-from-the-terminal) and [MCP tool](#compare-through-mcp) kept those 31 visible under `unclassified_failures`. A changed test can fail even when the library stays the same.

We collected JUnit XML from selected pytest modules across four releases each of [Click](https://pypi.org/project/click/8.2.1/), [Jinja2](https://pypi.org/project/Jinja2/3.1.6/) and [more-itertools](https://pypi.org/project/more-itertools/10.5.0/). Each cell counts comparisons where the entire list of pass-to-fail IDs matched a separate pytest event log.

| Method                                            | Fixed tests, changing library | Changing tests, fixed library | Total |
| ------------------------------------------------- | ----------------------------: | ----------------------------: | ----: |
| Current failures minus previous failures          |                         12/12 |                           0/9 | 12/21 |
| Current failures intersected with previous passes |                         12/12 |                           9/9 | 21/21 |
| Installed `map-think-do compare --json`           |                         12/12 |                           9/9 | 21/21 |

Across the nine suite changes, the simple diff included **62 extra failure observations** with no baseline ID. A script that requires a previous pass matched the CLI. If you already have that script, these results give no accuracy reason to switch. The tool also reads reports, identifies recurring failures and returns missing and skipped tests in the same call.

<details>
<summary>How to replay the third-party comparisons</summary>

For each project we ran the newest selected tests on four library versions in order, then reused the first report to simulate a rollback. Separately, we ran four versions of the tests on the oldest library. These are controlled compatibility checks with overlapping reports. They measure changes in observed outcomes. They cannot establish which code caused a failure, how often regressions happen in production or how much time triage saves.

The [capture script](./test/upstream/capture.py) recorded pytest events separately from JUnit XML. We inspected the inputs before freezing the [manifest and scoring rules](./test/upstream/manifest.json). The [runner](./test/upstream/run.py) checked all JSON fields and exit codes on the original reports. All 21 matched. A separate check sent the same histories over MCP and matched all 21 CLI outputs. No model took part.

After `npm ci`, run `python3.12 -B test/upstream/run.py verify ./dist/index.js`. This checks the [saved results](./test/upstream/v1/results.json) and replays comparisons using minimal XML reconstructed from the archived events. The archive omits raw reports, local paths and diagnostic messages. Each event string uses `p` for pass, `f` for fail, `s` for skip and `-` for absent, in manifest report order.

To regenerate the inputs, use a disposable, offline environment with the pinned Python packages and verified PyPI source archives named `<project>-<version>.tgz`. For each two-digit report key, the first digit indexes the library version and the second indexes the test version, starting at zero in archive order. From an empty `work/<project>-<key>` directory two levels below the archives, run the capture script with the project name, library version and test version as arguments. Set `PYTEST_DISABLE_PLUGIN_AUTOLOAD=1` and `PYTHONHASHSEED=0`. Compare the resulting `events.json` hashes with the manifest. New XML timestamps and timings will change the raw XML hashes.

</details>

## Does MCP help triage failures?

**Ternary Bonsai 27B routed 20 of 24 batches correctly with MCP, 16 with a local comparison script and 3 with raw failure lists.** When the client applied the routing rule directly, both the script and MCP got **24 of 24**. For automatic ticket routing, use the structured results directly.

| What Bonsai saw                                                      | Exact batches | Wrong lists | Invalid replies |
| -------------------------------------------------------------------- | ------------: | ----------: | --------------: |
| Failed test IDs for each run                                         |          3/24 |          18 |               3 |
| Local script grouping regressions, recurring and continuing failures |         16/24 |           1 |               7 |
| MCP `test_run_comparison` JSON                                       |         20/24 |           2 |               2 |

**Why the gap matters.** MCP won six paired comparisons against the script and lost two. Five wins came when the script-assisted reply was invalid. On the 16 batches with valid replies from both, each got 15 right. The observed lead came from fewer unusable replies. These data give little reason to replace a working script. If your assistant already speaks MCP, it can get a structured comparison without implementing that script.

**The decision.** Given complete runs A, B and C, open a ticket for each test that passed A and B but failed C. Reopen one if it failed A, passed B and failed C. Leave continuing failures alone. Both lists had to be exactly right, ignoring order. In batch 7, for example, Bonsai used the MCP comparison and proposed fresh tickets for tests 10 and 12. Both had failed before. The script-assisted reply correctly suggested reopening both.

A client can derive the two lists from [the server response](#compare-test-runs) without another model call.

```js
const { regressed, recurring } = result.test_run_comparison;
const reopen = new Set(recurring.map(row => row.test));
const open = regressed.filter(test => !reopen.has(test));
```

**Standalone CLI replay.** We replayed the same 24 histories with the installed [`compare --json` command](#compare-from-the-terminal), using one file of pass and fail IDs per build. Applying the rule above to its output matched both [expected lists](./test/triage/results.json) in **24 of 24** cases. The command flagged regressions in 18 cases and found none in six. This checks the CLI against existing cases without a model. It provides no evidence of a speed or accuracy advantage over the script.

This policy assumes stable IDs and treats any earlier failure as a reason to reopen. Check the cause and ticket history before updating a real issue. The study made no ticket changes.

<details>
<summary>Test selection, scoring and offline replay</summary>

We ran the same 54 CognitiveOrchestrator tests from [31b38e2](https://github.com/geeknik/map-think-do/commit/31b38e2a6f0e1a2f5189260a7eb5b50607f8b13d) against 14 builds of this repository. The [reports](./test/triage/reports.json) identify tests by their one-based position in the suite. Older builds can lack features that newer tests expect. We staged 24 previously unevaluated three-run histories from the nine distinct failure sets. Six had no new regressions, six had only first-time regressions, six had only recurring regressions and six mixed both. The histories overlap. This is one repository and one model. We didn't measure human decisions, time saved or repair success.

The [runner](./test/triage/run.js) sent the same routing instructions in 72 fresh local chats. Each presentation order occurred once per category. The script compared sets of failed IDs. The MCP client sent explicit passes and failures and forwarded only the comparison. Both tools' direct ticket lists were checked against each test's three outcomes. Invalid replies counted as failures and were discarded. The [results](./test/triage/results.json) retain normalized lists, grades, prompt hashes and timings.

The [manifest](./test/triage/manifest.json) and scoring rules were committed before sampling. At [f665327](https://github.com/geeknik/map-think-do/commit/f66532702391f4415e034015ec8321afe6b8031a), run `npm ci` and `node test/triage/run.js --verify` to regenerate the comparisons, check hashes and rescore the saved answers without a model. Use `node test/triage/run.js --smoke` to check routing and scoring against a newer build.

To regenerate the input reports, build each listed revision's `src`, `index.ts` and `globals.d.ts` with its `tsconfig.json` and package metadata in an isolated directory using Node 26.14.0 and the dependencies from `31b38e2`. Copy the compiled `dist/test/cognitive-orchestrator.test.js` from `31b38e2` into each build. Run it with a fresh home directory, match each ✗ line to its test name and confirm that the summary accounts for all 54 tests.

</details>

## Compare test runs

**Two runs can show the same failures and call for different triage.** In a controlled rollback of this repository, the runner named `CognitiveOrchestrator` and `ServerTool` on both failing runs after the green build. The MCP client could tell when those failures came back and when they simply continued.

| Build                 | Ordinary runner | `test_run_comparison` with prior runs |
| --------------------- | --------------- | ------------------------------------- |
| First run (`950ad11`) | 15/17 passing   | Baseline                              |
| Update (`379ccf2`)    | 17/17 passing   | 2 fixed                               |
| Rollback (`950ad11`)  | 15/17 passing   | 2 regressed, both recurring           |
| Repeat (`950ad11`)    | 15/17 passing   | 2 still failing, 0 regressed          |

We held all 17 suites at `379ccf2` and changed the implementation under test. The older build lacked behavior those suites expected. All three transitions agreed with a direct comparison of the suite IDs. This demonstrates a way to automate triage over MCP. A local script can make the same comparison. We haven't measured time saved or better repairs.

### Compare from the terminal

Pass 2–8 reports from the same test selection, oldest first. The command compares the last two runs. Earlier reports tell you whether a regression failed before. From a [built checkout](#installation), replace `map-think-do` with `node dist/index.js`.

```bash
map-think-do compare earlier.xml base.xml head.xml
map-think-do compare --json base.json head.json
```

Use one format throughout. Each file must be a regular UTF-8 file with 1–512 distinct tests. The command rejects symlink files. Use `--` before paths that start with a dash.

- JUnit XML up to 256 KiB per report, such as the output of `pytest --junitxml=base.xml`.
- Jest or Vitest JSON up to 1 MiB per report, with at most 64 levels of nesting.
- [Explicit test IDs](#supply-test-ids-directly) in a JSON file per run, such as `{"passed":["cart"],"failed":[],"skipped":[]}`. The same JSON limits apply.

The command labels runs `run-1`, `run-2` and so on. An explicit ID list can supply its own unique `run_id`. With `--json`, stdout contains the [`test_run_comparison` object](#does-mcp-help-triage-failures) directly. Errors go to stderr.

| Exit | Meaning                                                                                                   |
| ---: | --------------------------------------------------------------------------------------------------------- |
|    0 | No confirmed regression. Continuing failures and failures without a baseline result can still be present. |
|    1 | At least one test passed in the baseline and failed in the current run.                                   |
|    2 | Usage error or unreadable, invalid or incompatible reports.                                               |

In CI, preserve the test runner's exit status separately. A comparison can exit 0 even when tests failed. Review test names before sharing logs because they can include input data.

### Compare in GitHub Actions

Add this step to a pull request job after it generates or downloads both reports into the workspace. Use the base revision's report first and the proposed change's report last. Open the workflow run's **Summary** tab to see the breakdown. The [action](./action.yml) runs on the runner with no package install, token input or PR comment permissions.

```yaml
- name: Compare test reports
  id: triage
  if: ${{ !cancelled() }}
  uses: geeknik/map-think-do@57ee2ebe3b71eead67346d880e6ce3926bab8000
  with:
    reports: |
      reports/base.xml
      reports/head.xml
```

The condition lets triage run after a failing test step. Keep the test step's own failure status. The action does not run tests or fetch a baseline. Supply 2–8 [supported files](#compare-from-the-terminal) of one format, oldest first, one workspace-relative path per line. Use regular files without symlinks or `..` components.

- **By default** the action reports counts only. Missing files, malformed reports and invalid inputs fail the step.
- Set `fail-on-regression: 'true'` under `with` to also fail when a test went from passing to failing. A new failing ID without a baseline result stays unclassified.
- Set `show-test-names: 'true'` to include up to ten IDs per category. Test names can contain private inputs. GitHub retains the summary with the run, so enable this only when everyone who can see the run may see those names. The action omits report diagnostics and writes no MCP history.

Later steps can read counts such as `${{ steps.triage.outputs.regressed }}`. The seven outputs are `regressed`, `recurring`, `still-failing`, `unclassified`, `fixed`, `skipped` and `missing`. Recurring failures are already included in `regressed`.

<details>
<summary>Maintaining the bundled CLI</summary>

The action uses Node 24 and a self-contained copy of the comparison CLI. After changing the CLI, comparison engine or dependencies, run `npm ci` and use the esbuild command in [CI](./.github/workflows/ci.yml) with `--outfile=action/compare.cjs`. Check the license notices in the header when dependencies change. CI rebuilds the bundle with esbuild 0.28.2 and compares it byte for byte before exercising the action on sample reports.

</details>

### Compare through MCP

Run the same selection of tests in the same environment. Send 2–8 runs, oldest first. Use one format throughout. Each run can contain 1–512 tests. Keep the entire serialized MCP request under 1 MiB.

**Check reports for private data first.** Your client handles the entire report, including any environment properties, paths, logs and failure messages. The server compares results in memory, discards diagnostics, and never opens report paths. It returns test identifiers to the client. Use [explicit IDs](#supply-test-ids-directly) for large or sensitive reports.

#### Import JUnit XML

Pass the XML text as `report`. For Python, run `pytest --junitxml=base.xml`, then repeat on the next revision with `head.xml`. For Java, use the corresponding JUnit Platform XML report from each build, such as `TEST-junit-jupiter.xml`. With a connected MCP client and two reviewed local reports, send them in one call.

```js
import { readFile } from 'node:fs/promises';

const reply = await client.callTool({
  name: 'map-think-do',
  arguments: {
    thought: 'Compare checkout tests.',
    thought_number: 1,
    total_thoughts: 1,
    next_thought_needed: false,
    test_runs: [
      { run_id: 'base', report: await readFile('base.xml', 'utf8') },
      { run_id: 'head', report: await readFile('head.xml', 'utf8') },
    ],
  },
});
if (reply.isError) throw new Error('Check JUnit reports before triage.');
const { test_run_comparison } = JSON.parse(reply.content[0].text);
```

- Tested with pytest 9.2.0 and JUnit Platform Console 1.11.4. Both `testsuite` and `testsuites` roots work. Each test needs a unique, stable `classname::name` (up to 256 characters). The class name cannot contain `::` or end with a colon.
- A `failure` or `error` counts as failed. A `skipped` element counts as skipped. A test case with none of these elements counts as passed. The server checks any declared `tests`, `failures`, `errors` and `skipped` totals, including nested suites.
- Each report is limited to 256 KiB of UTF-8, 12 levels and 8,192 elements. Empty suites, DTDs, processing instructions, conflicting outcomes and unsupported elements are rejected. Supported test case attributes are `classname`, `name`, `time`, `file`, `line`, `assertions` and `group`. Use explicit IDs for other dialects.

#### Import Jest or Vitest JSON

Save one report per revision. For example, run `npx jest --json --outputFile=base.json` or `npx vitest run --reporter=json --outputFile=base.json` with your project's installed runner. Repeat on the next revision with `head.json`. A failed test can still produce a complete report.

Pass the parsed JSON objects directly. Here is an example with a connected MCP client in Node.js.

```js
import base from './base.json' with { type: 'json' };
import head from './head.json' with { type: 'json' };

const reply = await client.callTool({
  name: 'map-think-do',
  arguments: {
    thought: 'Compare checkout tests.',
    thought_number: 1,
    total_thoughts: 1,
    next_thought_needed: false,
    test_runs: [
      { run_id: 'base', report: base },
      { run_id: 'head', report: head },
    ],
  },
});
if (reply.isError) throw new Error('Check test reports before triage.');
const { test_run_comparison } = JSON.parse(reply.content[0].text);
```

- Tested with Jest 30.2.0 and Vitest 4.1.12. The server matches assertions by exact `fullName` across files. Keep names stable and unique within each run (1–256 characters). Use explicit IDs if names collide or contain sensitive values.
- The server checks test totals against the assertions and rejects interrupted runs, empty suites and inconsistent results. It treats `pending`, `skipped` and `todo` as skipped. A consistent report can still cover only part of a project.

#### Supply test IDs directly

For other runners, pass lists in the `arguments` of a `map-think-do` call. This example tracks one test across three runs.

```json
{
  "thought": "Compare the checkout test across builds.",
  "thought_number": 1,
  "total_thoughts": 1,
  "next_thought_needed": false,
  "test_runs": [
    { "run_id": "build-40", "passed": [], "failed": ["checkout:empty"] },
    { "run_id": "build-41", "passed": ["checkout:empty"], "failed": [] },
    { "run_id": "build-42", "passed": [], "failed": ["checkout:empty"] }
  ]
}
```

Read `test_run_comparison` even if `action_ranking` abstains. Here `regressed` contains `checkout:empty` and `recurring` identifies `build-40` as its last failure. Count it once. A recurring test ID can have a different cause this time.

- The last two runs determine `regressed` (pass → fail), `fixed` (fail → pass), `still_failing` and the `still_passing` count. Earlier runs only establish recurrence.
- For explicit lists, include `passed` and `failed` even when empty. Use `skipped` for tests that didn't run. Tests absent from the latest report appear in `missing` if present in the previous one. Neither counts as a fix. Without a prior pass or failure in the immediately preceding run, the server lists `unclassified_failures` and counts `unclassified_passes`.
- Use distinct run IDs (1–64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit). Each run needs 1–512 distinct, case-sensitive test IDs (explicit IDs use 1–128 characters, same alphabet plus `:` and `/`, with a leading underscore also allowed).
- Send only stable, non-sensitive IDs. Keep logs local. The server runs no tests and retains no report history. Resend the relevant runs each time. The ordinary `thought` is [saved locally](./PRIVACY.md).

<details>
<summary>Reproduce the suite comparison with this repository’s runner</summary>

On Node 22.19.0, build isolated copies of both revisions with `npm ci`. Use a fresh copy of the built `379ccf2` tree for each row. Replace only `dist/src` and `dist/index.js` with the corresponding build from the table. Run `node dist/test/unit-test-runner.js` with a fresh home directory, capturing stdout and stderr together. Expect exit codes 1, 0, 1 and 1. Keep the complete logs, including the summary.

Use this adapter on each trusted local log. Give each row a different run ID, even when the commit repeats. Send the first two reports, then the first three, then all four.

```js
function suiteRun(run_id, log) {
  const passed = Array.from(log.matchAll(/^✅ (\w+) tests completed successfully$/gm), m => m[1]);
  const failed = Array.from(log.matchAll(/^❌ (\w+) tests (?:failed:|had )/gm), m => m[1]);
  const ids = [...passed, ...failed];
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    !log.includes('   Total Suites: ' + ids.length + '\n') ||
    !log.includes('   Passed: ' + passed.length + '\n') ||
    !log.includes('   Failed: ' + failed.length + '\n')
  ) {
    throw new Error('Incomplete or inconsistent suite results');
  }
  return { run_id, passed, failed };
}
```

</details>

## Does repair advice help?

**Ternary Bonsai 27B solved 5 of 26 retries with plain test results and 1 of 26 with the server’s advice added.** Four pairs favored plain feedback. None favored the advice. Both solved the same voting problem in round two.

| Feedback                               | Full passes | Passed public tests only | Failed a public test | Invalid reply |
| -------------------------------------- | ----------: | -----------------------: | -------------------: | ------------: |
| Original, patched and expected outputs |           5 |                        2 |                   19 |             0 |
| Same outputs plus `primary.action`     |           1 |                        2 |                   20 |             3 |

For example, a patch for distributing coins gave the same answer on two inputs that needed different results. The server flagged this correctly. In round one, the assisted retry used absolute distance between players and passed both examples, but failed 574 of 3,780 inputs. The plain retry counted clockwise from the starting player and passed all 3,780.

For this workflow, keep the measured results in the retry prompt. Read [`test_failures`](#debugging-with-a-passing-example) and [`repair_comparison`](#debugging-a-patch) separately. **Repair hints are now opt-in.** The assisted column used the earlier advice, which you can request with `"repair_hints": true`. We have not measured model accuracy with the new default summary.

<details>
<summary>Paired retries, limitations and offline replay</summary>

We [froze the comparison](https://github.com/geeknik/map-think-do/commit/d442263eeddfa181be52af7f11ce16d801eccf34) before sampling. We used all 13 parseable first attempts that failed a public test in the [new bugs study](#do-saved-checks-help-on-new-bugs). Five others passed the public tests and two were invalid. We had already seen these failures while developing the advice.

Each pair started from the same specification, original code, failed expression and two public checks. The assisted prompt appended the action from an isolated MCP session. Each condition got one fresh chat per bug per round. We alternated which condition went first and reversed the order in round two. Full passes were **1 vs 0** in round one and **4 vs 1** in round two, plain first in both tallies. We counted every retry. These are repeated samples on 13 synthetic bugs from one unseeded model. The result cannot isolate why individual retries failed or predict performance on new projects.

The [runner](./test/diagnostics/run.js) interpreted each accepted expression against the full fixture for its bug, covering 23,288 inputs across the 13 tasks. No hidden test results went into prompts. Invalid replies count as failures and their text was discarded. Chat time including CLI overhead totaled 149.3 seconds plain and 178.0 seconds assisted. Generating the 13 actions once took another 2.0 seconds.

See the [manifest](./test/diagnostics/manifest.json) and [replies, actions and grades](./test/diagnostics/results.json). At [950ad11](https://github.com/geeknik/map-think-do/commit/950ad11d69f173b2bcaa2d9229652809a1bcf9ee), run `npm ci` and `node test/diagnostics/run.js --verify` to regenerate the advice, check prompt hashes and rescore the saved expressions offline. Run `node test/diagnostics/run.js --smoke` to check the protocol without sampling.

</details>

## Do saved checks help on new bugs?

**Ternary Bonsai 27B solved the same 5 of 20 bugs with and without saved checks.** The client returned three wrong patches using public tests alone and one with saved checks. It withheld two more patches. Neither extra retry produced a correct fix.

| Client policy                                                              | Full passes | Wrong patches returned | Patches withheld | Repair chats |
| -------------------------------------------------------------------------- | ----------: | ---------------------: | ---------------: | -----------: |
| Public tests and one retry on failure                                      |        5/20 |                      3 |               12 |           35 |
| Public tests plus [MCP regression review](#compare-fixes-with-a-tool-call) |        5/20 |                      1 |               14 |           37 |

The saved checks caught errors in byte alignment and bottle refills. Both patches passed the public examples. On the alignment task, an already aligned record needed zero padding. The model returned a full block, then added parentheses and made the same mistake. The client rejected both versions.

One wrong patch survived. When turning exactly 180 degrees, the saved case required a counterclockwise turn. The patch passed that case but still turned counterclockwise when the preference switched to clockwise. **A saved example can rule out a fix. Passing it cannot establish correctness.**

The [earlier 37/39 result](#does-replaying-a-failure-help) used a menu of archived expressions on previously studied problems. Here the model wrote each repair from scratch. We found no repair gain on this new set. A local JSON file agreed with every MCP decision, so these results give no accuracy advantage to either storage method.

Thirteen first attempts failed a public check and two more replies were invalid. Of the 13 testable failures, six patches left both public outputs unchanged and five broke a previously passing check. Two of those five traded one failure for another. The retries used plain feedback. We later [tested the server’s repair advice](#does-repair-advice-help) on those 13 failures.

<details>
<summary>Prospective protocol, costs and offline replay</summary>

We [froze the protocol](https://github.com/geeknik/map-think-do/commit/9dae1e05de1d3551ce5fa7aa6787ec8044160b0b) before sampling. The [20 synthetic tasks](./test/prospective/cases.js) were new to this project’s repair studies. Each prompt included a specification, a broken JavaScript expression and two public examples, one failing and one passing. The grader checked strict equality on all 34,078 fixture inputs across the tasks. Each task counted once. These small functions do not establish how well the model repairs whole repositories.

We first ran 20 separate discovery chats. For each valid expression we saved the first nonpublic failure in fixture order with a representable output. Fourteen tasks yielded a check, five were solved and one reply was invalid. We recorded the same checks through MCP feedback and in JSON, then closed the writer. All 20 tasks stayed in the comparison. A real project would need a reliable source of expected outputs.

Both policies started from the same 20 fresh answers. Fifteen failed syntax or public tests and received a shared retry using public feedback only. A saved failure could trigger a retry only when the first answer passed the public tests. Each policy had at most one retry per task. The client withheld invalid replies and patches that still failed its checks. Withheld patches counted as unsolved.

The [runner](./test/prospective/run.js) used a fresh server per task. It interpreted expressions locally with a restricted parser and submitted 26 measured results via `regression_results`. It checked the server’s verdicts against direct JSON comparisons. Identical prompts shared a model reply. The client handled tool calls and enforced the verdicts.

Discovery took 107.9 seconds of chat time, separate from the table. The shared repair chats took 206.1 seconds and the two additional chats took 10.0 seconds. MCP sessions including startup and shutdown took about 7.5 seconds outside chat. JSON reads totaled 4 milliseconds, rounded per read. We used LM Studio defaults with reasoning off and no fixed seed.

See the [manifest](./test/prospective/manifest.json) and [saved replies and scores](./test/prospective/results.json). At [e0dc99f](https://github.com/geeknik/map-think-do/commit/e0dc99fe828532e2d0d6498d6b877041eabb6eff), run `npm ci` and `node test/prospective/run.js --verify` to rebuild both histories and replay the decisions and grades offline. Use `node test/prospective/run.js --smoke` to check the protocol without the saved replies.

</details>

## Does replaying a failure help?

**In a retrospective study, Ternary Bonsai 27B went from 30 to 37 correct repairs out of 39 when the client tested proposed fixes against saved failures and retried only the ones that failed.** Asking it to reconsider every answer without those tests yielded 28 correct repairs.

| What the client did                                                       | Full passes | Wrong patches returned | Patches withheld | Extra model calls |
| ------------------------------------------------------------------------- | ----------: | ---------------------: | ---------------: | ----------------: |
| Keep the original answer                                                  |       30/39 |                      9 |                0 |                 0 |
| Ask for a second opinion using public examples                            |       28/39 |                     11 |                0 |                39 |
| [Replay saved tests](#replay-a-failing-example) and retry once on failure |       37/39 |                      1 |                1 |                 8 |

The client caught all eight repeats of known mistakes. It removed failing choices and showed Bonsai the failing input and expected result. Seven retries passed the full fixture, including all three leap-day repairs. One health-check retry failed a public example, so the client withheld it and scored it as unsolved. A different bug slipped through. The saved resize test covered a drag from the right edge. The patch passed it but failed all 257 centered drags.

**What does installing MCP add?** A shared way to save and retrieve tests across sessions. Clients can now [submit measured outputs](#compare-fixes-with-a-tool-call) and let the server identify which candidates failed. The study used a custom client for that comparison. A local JSON file returned the same tests in all 39 comparisons. Both clients produced identical retry prompts, so we used the same model reply for each pair. This shows the benefit of running saved tests on these tasks. It gives no evidence of higher accuracy from MCP over a file. Your client must run the tests and request the retry.

<details>
<summary>Paired comparison, costs and offline replay</summary>

We [froze the protocol](https://github.com/geeknik/map-think-do/commit/de3c3ffd2a5fe16e4230b259d4ce53f7ea337bd0) before collecting second answers. Each policy started with the same 39 unaided answers from the [warning study](#does-failure-recall-prevent-repeat-mistakes) below. These are three rounds on 13 previously studied tasks. The seven gains came from three tasks (leap day, health and padding). We used the first failing fixture input for each of 17 earlier failed expressions, giving 14 distinct checks. Real clients would need to discover and verify those cases themselves.

Each policy could use at most one additional chat per answer. Reconsideration kept the original if the second answer was invalid or failed a public example. The targeted retry had to pass both public and saved checks before the client returned it. When no listed choice survived, Bonsai had to write a new expression. The grader checked every input in the finite fixtures. The design combines filtering, feedback and retrying, so it cannot isolate their individual effects.

The 39 second opinions took 194.0 seconds of chat time. The eight targeted retries took 41.3 seconds. These totals include CLI startup and exclude the original chats. Across 39 lookups, MCP took 9.36 seconds including starting and stopping a fresh process each time. Every JSON lookup rounded to zero milliseconds. A persistent server may have different costs.

See the [manifest](./test/retry/manifest.json), [runner](./test/retry/run.js) and [trial results](./test/retry/results.json). Check out `94c9662` for the pinned build. Then run `npm ci` and `node test/retry/run.js --verify` to recreate both histories, check prompt hashes and rescore the saved replies offline. Run `node test/retry/run.js --smoke` to exercise the protocol without the saved retry replies.

</details>

## Does failure recall prevent repeat mistakes?

**Ternary Bonsai 27B got 30 of 39 repairs right in every condition.** The server retrieved the expected failures in all 39 lookups. Bonsai avoided every flagged expression but chose a different expression with the same wrong behavior eight times. It repeated the same eight mistakes without history.

| What Bonsai saw                   | Full passes | Repeated behavior | Reused failed expression | Model calls | Total elapsed |
| --------------------------------- | ----------: | ----------------: | -----------------------: | ----------: | ------------: |
| No history                        |       30/39 |                 8 |                        1 |          39 |       250.0 s |
| Failed IDs from a local JSON file |       30/39 |                 7 |                        0 |          39 |       263.6 s |
| MCP failure warning               |       30/39 |                 8 |                        0 |          39 |       295.4 s |

**Why the warning fell short.** In the leap-day task, both proposed fixes hard-coded 2012. They both rejected February 29, 2000. Flagging one left another way to make exactly the same mistake. On this task and the health check, every supplied choice reproduced the prior failure. Those two tasks account for six of the eight MCP repeats. Bonsai could write a new fix, but chose a listed option in all 117 chats.

Against no history, MCP gained one correct repair on drag direction and lost one on notification changes. We found no repair advantage over a local file. If you use [failure recall](#check-before-retrying-a-fix), [save a failing example](#replay-a-failing-example) too. Run it against the next patch even if the code looks different.

<details>
<summary>Study design, limitations and offline replay</summary>

We [froze the comparison](https://github.com/geeknik/map-think-do/commit/851510ae4072ed27d6b8092515db5b53e6d4c579) before sampling. To count as an improvement, MCP had to reduce behavioral repeats and increase full passes against each baseline. It did neither.

The [runner](./test/recall/run.js) used all 13 tasks from four earlier studies where at least one patch passed the public examples but failed the full fixture. Each task had up to eight distinct public passes in archive order. We recorded 17 failed expressions from the first round with such a failure for each task, using separate feedback sessions. We closed the writer and restarted the server for each lookup.

We ran three rounds of fresh, unseeded chats per task with the same specification, examples and candidates across conditions. We shuffled candidates deterministically and rotated condition order. One client read an exact match from a JSON file and listed failed IDs. Another sent the same task text and candidates to MCP and passed along its primary action. Neither shared hidden tests or vetoed a choice. This measures responses to supplied warnings with exact wording. The client handled tool calls. We did not test autonomous tool use or paraphrased requests.

A repeat matches a known failed patch on **every** input in that fixture. Expression reuse ignores spaces. The [saved replies](./test/recall/results.json) include choices, warnings, prompt hashes, scores and timings. Elapsed totals include lookup, chat and grading. Starting and closing fresh MCP processes was part of the 14.66 seconds spent on MCP lookups. Chat times also varied. Model loading, warmup and history setup are excluded. These are repeated observations on 13 tasks.

Check out `8dc54ee` for the [pinned sources](./test/recall/manifest.json) and results. Run `npm ci` and `node test/recall/run.js --verify` to rebuild the history, replay lookups and rescore all replies offline. Use `node test/recall/run.js --smoke` to check the protocol without saved replies. For new sampling, load the recorded local model with a 16,384-token context and parallelism 1, then run `node test/recall/run.js --model LOADED_ID`. It writes a fresh report to stdout.

</details>

## Which test is worth running first?

**If several patches pass the examples, check an input where they disagree.** With one trusted answer per task, this caught 18 of 27 bad patches. A local script that took the first disagreement picked exactly the same inputs as the server on all 24 tasks. If you already have that script, this study gives you no reason to replace it.

| How the client chose one extra input                                          | Bad patches caught |
| ----------------------------------------------------------------------------- | -----------------: |
| First legal local boundary check                                              |               8/27 |
| First legal MCP probe from passing examples                                   |               4/27 |
| First disagreement, locally                                                   |              18/27 |
| Most distinct predictions, locally                                            |              18/27 |
| [Smallest worst-case group, via MCP](#choosing-between-competing-predictions) |              18/27 |

For example, nine patches for unit rollover passed the visible tests. Checking what happens at the **highest** unit index exposed four wrong patches at once. Both boundary methods missed all four. On 13 tasks every patch agreed across the whole input pool. Those tasks still contained five bad patches. Agreement alone cannot establish correctness.

<details>
<summary>What the comparison measures and how to replay it</summary>

We reused archived replies from the external, comparison, history and repair studies. We kept every task with at least two distinct expressions passing the visible examples, ignoring spaces. Of 82 expressions, 55 passed every check. This is a retrospective test of detection. We generated no new patches and measured no change in model accuracy.

Each method got one trusted result per task to check all its patches. The first two methods used visible examples and legal input ranges. The last three also evaluated each candidate on **every** unseen input without looking up expected results. That extra work makes sense when predictions are cheap and a trusted answer is expensive. The MCP client sent only one representative per distinct grouping. Ties followed fixture order. When all predictions agreed or no probe applied, the client used the local boundary check, falling back to the first unseen input if needed.

The [frozen criterion](https://github.com/geeknik/map-think-do/commit/2520643b26c04daff78b766f03a3f975292fe737) required the server to beat both local disagreement rules. It failed. The [runner](./test/probes/split.js) independently checks the worst-case bound over the uncompressed pool, then scores the chosen inputs against the reference functions. The [results](./test/probes/split-results.json) include each input and zero-based source reply indexes. After `npm ci`, run `node test/probes/split.js --smoke` for the MCP contract. Replay checks the exact server sources and build. In a checkout of `51172cf`, run `npm ci` and then `node test/probes/split.js --verify` to replay the pinned study offline.

</details>

## Historical bug benchmark

### Can extra checks catch a bad fix?

**With MCP, Ternary Bonsai 27B finished with 36 of 37 repairs correct. A local boundary check followed by the same model finished with 33.** All 37 original repairs passed the examples shown to the model, but only 23 passed the full test set.

| Outcome                  | Local checks | MCP checks and advice |
| ------------------------ | -----------: | --------------------: |
| Flawed repairs detected  |        13/14 |                 14/14 |
| Flawed repairs corrected |        10/14 |                 13/14 |
| Working repairs broken   |         0/23 |                  0/23 |
| Extra inputs tested      |          286 |                   288 |
| Model calls              |           13 |                    14 |
| MCP calls                |            0 |                    25 |

One resize patch allowed a drag exactly on a fixed edge. The server suggested setting the pointer coordinate to zero. The client checked that input, found the error and sent the failing example back for correction. The other two extra fixes were variants of the same band padding bug. One padding repair remained wrong in both runs.

**What you need to use this** — a client that can [apply the proposed checks](#checking-passing-examples) and a trusted way to determine the expected output. The server suggests inputs. The client runs the tests and requests a correction only after a failure.

<details>
<summary>How we tested this and how to replay it</summary>

We used all 37 distinct task and expression pairs that passed both visible examples in the [external](./test/external/results.json) and [comparison](./test/comparison/results.json) runs, ignoring spaces. They cover 11 tasks. This is one retrospective, unseeded run on known cases. The three extra fixes came from two tasks. We cannot separate the effects of test selection, advice and sampling.

Both clients could select up to eight new inputs per repair from the same finite pool and check them against a reference function. The local client tried the smallest and largest legal values, neighbors one step away and boolean flips. The MCP client used the server's ordered proposals, reusing one plan per task. We [froze the procedure](https://github.com/geeknik/map-think-do/commit/007b4c9f63107268de35c42db691ab51a7329585) before the run.

Each client showed Bonsai its first failure, the original expression, specification and two passing examples. The MCP client also requested advice on the mismatch. We alternated which client went first when both found a failure. Each got one attempt. An edit had to pass the visible and selected checks to replace the original. We then graded every final expression on the entire input pool.

After `npm ci`, run `node test/probes/run.js --smoke` for protocol checks and `node test/probes/run.js --detect` for detection alone. To replay the [saved replies](./test/probes/results.json) without a model, use a checkout of `440399d`, run `npm ci`, then `node test/probes/run.js --verify`. Replay checks the exact server sources used for the study. For new replies, load the recorded model and context in LM Studio and run `node test/probes/run.js --model MODEL_ID`. The [runner](./test/probes/run.js) writes a new report to stdout.

</details>

### Did more specific debugging advice help?

**Ternary Bonsai 27B solved 8/18 with the current server, 7/18 with the previous server and 7/18 unaided.** The one extra repair overall does not establish that the [new hints](#debugging-with-a-passing-example) helped.

- **Different advice** on 15 trials. The current version solved 6 and the previous version solved 7. Two fixes were unique to the current version and three to the previous one.
- **Identical advice** on the three Underscore trials. Despite identical prompts, the model solved two with the current version and none with the previous version. Those two successes account for the entire lead.

We ran six new cases three times each. The table counts replies that passed every check for that case.

| Project                                                                                                      | Decision             |  Unaided | Previous |  Current |
| ------------------------------------------------------------------------------------------------------------ | -------------------- | -------: | -------: | -------: |
| [date-fns](https://github.com/date-fns/date-fns/commit/838c09a8228a565e338820fd089578fa9843e0da)             | Weekend endpoint     |      0/3 |      0/3 |      0/3 |
| [Underscore](https://github.com/jashkenas/underscore/commit/07c4a21a2a1dcbe19d9ab4949937882db5c6bce7)        | Large array midpoint |      2/3 |      0/3 |      2/3 |
| [D3 scale](https://github.com/d3/d3-scale/commit/fb5f0b3d9e55dbfd6472524c85215cee6498ed37)                   | Band padding         |      0/3 |      1/3 |      1/3 |
| [pretty-bytes](https://github.com/sindresorhus/pretty-bytes/commit/059c979e92cd24fa5836ef8eb8a07006700ab53a) | Unit rollover        |      1/3 |      2/3 |      2/3 |
| [Fabric.js](https://github.com/fabricjs/fabric.js/commit/f722778ffdf67c44c37927a43de4815e90c53cb1)           | Drag direction       |      2/3 |      2/3 |      1/3 |
| [Chart.js](https://github.com/chartjs/Chart.js/commit/1a1e677699f7b466c970529bbb988dde81f0ad9c)              | Canvas width         |      2/3 |      2/3 |      2/3 |
| **Total**                                                                                                    |                      | **7/18** | **7/18** | **8/18** |

Median time per reply was 5.42 s unaided, 6.00 s with the previous server and 6.13 s with the current server. Each assisted trial started a fresh MCP process. The current server call itself took a median of 0.39 s.

<details>
<summary>Method, saved replies and replay instructions</summary>

We [froze the comparison](./test/comparison/manifest.json) before sampling. We predicted more full passes with [3ed9b6f](https://github.com/geeknik/map-think-do/commit/3ed9b6fcceca59dac979b9cd2663ca3ccc82a54a) than with [7451ed7](https://github.com/geeknik/map-think-do/commit/7451ed7e2557f957b3fcb3ae60f2a328a5247d27). The primary tally includes unchanged advice. Each condition went first, second and third once per case. These are repeated, unseeded samples from one model on six handpicked decisions. The public fixes may have appeared in training.

Each fresh chat saw an old excerpt, a requirement, one failing example and one passing example. Only assisted chats received MCP recommendations. We scored one expression against all inputs for its case. The [six cases](./test/comparison/cases.js) cover 6,541 inputs, including 12 visible examples. Passing just the examples would give 12/18 unaided, 10/18 previous and 12/18 current. We counted rejected replies as failures and discarded their text. We did not run the upstream projects' test suites.

After `npm ci`, run `node test/comparison/run.js --smoke` to test the scorer and schedule. Run `node test/comparison/run.js --verify` to verify prompt hashes and rescore the [saved replies](./test/comparison/results.json) offline. Replay uses recorded advice and cannot reclassify discarded replies.

For fresh sampling, prepare separate trusted checkouts at the two revisions above and run `npm ci` in each. Load the model with the settings in the manifest. From the benchmark checkout, run `node test/comparison/run.js --model MODEL_ID PREVIOUS_DIR CURRENT_DIR`. The [runner](./test/comparison/run.js) checks both builds and prints a new report to stdout.

</details>

### Bugs from eight other projects

**On eight other projects, Ternary Bonsai 27B solved 7 of 16 trials both with and without MCP advice.** The two extra assisted fixes we saw [in this repository](#bugs-in-this-repository) did not carry over to the external sample.

We picked one historical fix per project and ran each case twice. The table counts attempts that passed every check. Each project links to its upstream fix and regression test.

| Project                                                                                                                     | Decision                   |    Plain | With MCP |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------: | -------: |
| [Ramda](https://github.com/ramda/ramda/commit/678c9c1f803998b6986b3e4ff4a9118443e6420c)                                     | Negative move destination  |      0/2 |      2/2 |
| [Moment](https://github.com/moment/moment/commit/6beb383a0ab0d4c8b3bb56d1393d810db79d486e)                                  | Leap day handling          |      0/2 |      0/2 |
| [Leaflet](https://github.com/Leaflet/Leaflet/commit/f24e757426ae2e41a2bc38857f445b986297da0e)                               | Rectangle overlap          |      0/2 |      0/2 |
| [date-fns](https://github.com/date-fns/date-fns/commit/d9f1fa72d613e658c14db545c957f556add989de)                            | UTC offset hours           |      2/2 |      1/2 |
| [D3 scale](https://github.com/d3/d3-scale/commit/d021b6356e88f5479730a082aa8bf2fe5aac06e0)                                  | Clamp endpoint             |      2/2 |      2/2 |
| [Chart.js](https://github.com/chartjs/Chart.js/commit/36d4b917492f4c299199c558a7aa9c12ec4ed25b)                             | Splice insertions          |      1/2 |      0/2 |
| [simple-statistics](https://github.com/simple-statistics/simple-statistics/commit/20c4b1246754e4e9b22568a85ff12428195bc1ac) | Quantile overflow          |      0/2 |      0/2 |
| [Luxon](https://github.com/moment/luxon/commit/11e454c0fdd2da8cc6b5821b89c03c52a7c64b91)                                    | Signed duration conversion |      2/2 |      2/2 |
| **Total**                                                                                                                   |                            | **7/16** | **7/16** |

Only assisted replies handled Ramda's negative destination correctly in both rounds. A move to `-1` in a seven-item list should land at index 6, even though removing the item temporarily shortens the list. Only plain replies solved the first-round date-fns and Chart.js cases. Both approaches solved five paired trials and missed seven.

The 16 MCP calls took 12.0 seconds in total, including a fresh server process each time. **This run showed no net accuracy gain from requesting advice on every case.** The sample is small and handpicked, and public fixes may have appeared in training data.

<details>
<summary>What the comparison tested and how to replay it</summary>

We checked the [case excerpts](./test/external/cases.js) against each fix, its parent and its regression test. We reduced each bug to a single decision and scored generated inputs. This measures expression repair. We did not run the projects' full test suites.

The [external benchmark](./test/external/run.js) uses the same runner as the local study below. Each chat gets the old excerpt, a requirement and two examples. Only the assisted chat gets MCP advice. There are 14,080 inputs across the eight cases, with 16 visible to the model. Passing the examples alone would give 9/16 plain and 8/16 assisted. One plain reply and two assisted replies fell outside the accepted grammar.

After `npm ci`, run `node test/external/run.js --verify` to check the [frozen settings](./test/external/manifest.json) and rescore the [saved replies](./test/external/results.json) offline. Use `node test/external/run.js --smoke` to exercise the local server or `node test/external/run.js --model MODEL_ID` for a fresh run with the matching model, engine and context. The runner needs write access to `test/` for a temporary directory.

</details>

### Bugs in this repository

**Ternary Bonsai 27B passed every check in 8 of 16 trials with MCP advice and 6 of 16 on its own.** We isolated eight decisions from five fixes in this repository. Each chat saw the old code excerpt, a behavioral requirement and two examples. The model had one attempt to write a replacement expression.

| Outcome              | Plain | With MCP |
| -------------------- | ----: | -------: |
| Passed both examples |  8/16 |    11/16 |
| Passed all checks    |  6/16 |     8/16 |
| Rejected replies     |     2 |        0 |
| Model calls          |    16 |       16 |
| MCP calls            |     0 |       16 |

Both approaches solved six paired trials and missed eight. Only assisted replies solved the other two.

- For [prediction expiry](https://github.com/geeknik/map-think-do/commit/028ac4a1e8ec2fcd58893c4b67b7712105bf7358), the assisted expression kept only future predictions. The scorer rejected the plain reply.
- For [date change notifications](https://github.com/geeknik/map-think-do/commit/1436715b7bfdbf4b6d2c3273394a364079a74669), the plain expression passed both examples but incorrectly reported a change when both dates were invalid. The assisted expression handled that case.

**Neither gain repeated in round two.** These handpicked cases measure isolated logic in one project. They give little evidence about full repository repairs. The 16 MCP calls added 8.4 seconds in total on this machine, including a fresh server process for each call.

<details>
<summary>Check the historical sources and replay the scores</summary>

The [cases](./test/history/cases.js) link each decision to a commit and reduce the relevant state to numbers and booleans. The [runner](./test/history/run.js) checks 2,197 inputs across the eight cases, including 2,181 withheld from the prompts. It interprets a restricted expression grammar. Invalid replies fail. Only the assisted chat receives `ai_recommendations` over stdio. Each case runs twice in opposite order with default unseeded sampling and reasoning off.

After `npm ci`, use `node test/history/run.js --verify` to check the [frozen inputs](./test/history/manifest.json) and rescore the [saved replies](./test/history/results.json) using recorded advice, without a model. Rejected text is discarded. Run `node test/history/run.js --history` in a full Git clone to check the before and after excerpts, or `node test/history/run.js --smoke` to exercise the local server and scorer. For fresh chats, use `node test/history/run.js --model MODEL_ID` with the matching model, engine and context from the manifest.

</details>

## Multi-file debugging benchmark

**Ternary Bonsai 27B fixed 11 of 20 cases both with selective MCP advice and with plain review.** We ran ten synthetic JavaScript services twice. Each service has a read-only caller and three virtual files. At least two files need fixes. A patch must satisfy each module's contract and the service tests, including withheld inputs.

| Strategy             | Fully fixed | Passed visible tests | Model calls | MCP calls |
| -------------------- | ----------: | -------------------: | ----------: | --------: |
| Initial draft        |        6/20 |                 8/20 |          20 |         0 |
| Plain review         |       11/20 |                13/20 |          40 |         0 |
| Always ask MCP       |       10/20 |                12/20 |          40 |        20 |
| Let the model choose |       11/20 |                13/20 |          60 |         8 |

Bonsai asked for advice on eight drafts. Compared with plain review, selective review gained two fixes (resuming uploads and calculating overnight fares) and lost two (overtime pay and image scaling). In both losses, the assisted revision fell outside the accepted patch format. The two strategies solved nine trials in common and missed seven in common.

Deciding whether to ask took **20 extra model calls**. Those decisions took 95.8 seconds in total on this machine. The eight selected MCP calls took another 16.0 seconds including fresh server startup. These are measured costs of this setup. The small sample and unseeded generation limit what we can infer about other models or real repositories.

<details>
<summary>Replay the multi-file results or run another comparison</summary>

The [runner](./test/debug/run.js) shows Bonsai the [service code and visible examples](./test/debug/cases.js). It accepts one replacement return expression per edited file and interprets a restricted JavaScript subset. Only 31 of 4,198 service inputs are visible. Another 2,396 checks cover individual modules on distinct inputs traced through the reference implementation.

Each trial starts from one shared draft. A fresh chat sees that draft and its visible test results and chooses `ASK` or `SKIP`. The runner then collects both possible revisions in separate chats, alternating their order. Only the advised chat gets `ai_recommendations` from the server over stdio. Selective review uses the advised revision on `ASK` and the plain revision otherwise. The table counts calls for each strategy separately. Collecting all outcomes required 80 model calls and 20 MCP calls in total.

An invalid draft leaves the original code in place. Invalid revisions and revisions that break a visible pass leave the draft in place. The model submitted one invalid plain revision and five invalid advised revisions. Three of the selected revisions were invalid.

The [frozen settings](./test/debug/manifest.json) record the source hashes, inputs and runtime. Replay checks the [saved decisions, advice and scores](./test/debug/results.json) without a model or API key. Run these commands at [950ad11](https://github.com/geeknik/map-think-do/commit/950ad11d69f173b2bcaa2d9229652809a1bcf9ee) to reproduce the original default advice.

```bash
npm ci
node test/debug/run.js --smoke
node test/debug/run.js --verify
```

For a fresh run, use `node test/debug/run.js --model MODEL_ID` with a loaded local model identifier from `lms ps`. The published run used Ternary Bonsai 2.5 27B (2-bit MLX), a 16,384-token context, reasoning off and default sampling.

</details>

### Does repeating the output format help?

**With MCP advice, repeating the patch instructions cut rejected replies from four to one. Both versions fixed the same 12 drafts.** We reused the 20 drafts above and asked Bonsai for four fresh reviews of each, varying the order. Both assisted reviews received the same MCP advice. The reminder repeated the required format at the end of the prompt.

| Review              | Fully fixed | Rejected replies | `KEEP` replies |
| ------------------- | ----------: | ---------------: | -------------: |
| Plain               |       10/20 |                3 |              2 |
| With MCP            |       12/20 |                4 |              1 |
| Plain + reminder    |        9/20 |                1 |              8 |
| With MCP + reminder |       12/20 |                1 |              5 |

In both comparisons, assisted review fixed three drafts that plain review missed (resumed uploads, usage billing and overnight fares). Without the reminder, plain review also fixed a room reservation bug that assisted review missed. These 80 unseeded reviews reuse ten synthetic services, so the gains need testing on new cases.

<details>
<summary>Inspect rejection reasons and replay the scores</summary>

Both `KEEP` and rejected replies preserve the draft. Without the reminder, three assisted replies named an unknown export and one used an invalid line format. With the reminder, the sole rejected assisted reply used an unsupported expression. The [runner](./test/debug/format.js) saves rejection categories and discards the rejected text. The earlier comparison recorded no categories, so its rejection causes remain unknown.

At [950ad11](https://github.com/geeknik/map-think-do/commit/950ad11d69f173b2bcaa2d9229652809a1bcf9ee), run `npm ci`, `node test/debug/format.js --smoke` and `node test/debug/format.js --verify` without a model. Replay checks the [frozen inputs](./test/debug/format-manifest.json), requests fresh MCP advice and recalculates the [saved scores](./test/debug/format-results.json). It cannot reclassify discarded text. Use `node test/debug/format.js --model MODEL_ID` for a fresh comparison.

</details>

## Bug repair benchmark

**Automatic advice showed no consistent improvement.** We ran two comparisons with Ternary Bonsai 27B. Each comparison used 12 synthetic JavaScript bugs twice per condition. A repair had to pass every test, including cases the model never saw.

| Outcome                         | Original run alone | Original advice | New run alone | Test failure advice |
| ------------------------------- | -----------------: | --------------: | ------------: | ------------------: |
| Fully repaired trials           |              17/24 |           18/24 |         16/24 |               15/24 |
| Fully repaired on the first try |                 15 |              13 |            14 |                  10 |
| Passed the visible tests        |                 20 |              19 |            19 |                  20 |
| Patch submissions               |                 34 |              42 |            37 |                  40 |
| Patch test runs                 |                 33 |              41 |            36 |                  38 |
| Duplicate test runs             |                  3 |               2 |             3 |                   2 |
| MCP tool calls                  |                  0 |              42 |             0 |                  40 |

In the new run, the server identified a failing check and suggested what to examine. The assisted model passed more visible tests, but five of those patches failed withheld cases. For example, a booking check passed both examples and still counted some empty bookings as overlaps.

In 13 pairs both patches worked, and in 6 neither worked. The model succeeded only with advice in 2 pairs and only without it in 3. Compare each run with its own control. The tasks informed development, and the model used unseeded sampling. These small differences cannot establish whether an agent choosing when to call the server will fix more bugs in a real project.

### Does another review catch bugs after the examples pass?

**Both reviews finished at 34/39.** We took all 39 patches that passed visible tests in the second run and asked Bonsai to review each twice, once on its own and once with [MCP suggestions for missing boundary checks](#output-shape). Before review, 31 passed every test.

| Outcome                          | Plain review | Review with MCP |
| -------------------------------- | -----------: | --------------: |
| Flawed patches fixed             |          3/8 |             3/8 |
| Correct patches broken           |         0/31 |            0/31 |
| Invalid or visibly failing edits |            1 |               4 |
| Model calls                      |           39 |              39 |
| MCP tool calls                   |            0 |              39 |

Both reviews fixed pagination and one shipping patch. Only the assisted review fixed empty bookings, and only the plain review fixed wrapping a carousel index. Four patches still failed in both conditions. The extra MCP calls produced no net gain in fully correct patches on this sample.

<details>
<summary>Inspect the patches, replay the scores or run your own comparison</summary>

The [repair runner](./test/repair/run.js) grades each expression against the [tasks and reference functions](./test/repair/cases.js). Use commit `289d255` for the [original settings](./test/repair/baseline/manifest.json) and [results](./test/repair/baseline/results.json), or `db15bdd` for the [test failure settings](./test/repair/manifest.json) and [results](./test/repair/results.json). The current checkout can also rescore the latter with the shared evaluator, without a model or API key.

The [review runner](./test/repair/review.js) uses 39 saved submissions across 11 tasks, including repeats (36 distinct task and expression pairs ignoring spaces). Both conditions see the specification, arguments, patch and visible results. Only the assisted review receives the server's advice. The order alternates. A `KEEP` response, invalid expression or failed visible check leaves the original patch in place. The [review settings](./test/repair/review-manifest.json) pin the inputs. Replay checks the prompt hashes and rescores the [saved answers](./test/repair/review-results.json) against every test.

```bash
npm ci
node test/repair/run.js --smoke
node test/repair/run.js --verify
node test/repair/review.js --smoke
node test/repair/review.js --verify
```

For a fresh comparison, load a local model in LM Studio and replace `MODEL_ID` with its identifier from `lms ps`. Results go to stdout. The published run used Node 26.14.0 and Ternary Bonsai 27B (2-bit MLX) with a 16,384-token context, reasoning off and default sampling. New generations can vary.

```bash
node test/repair/run.js --model MODEL_ID
node test/repair/review.js --model MODEL_ID
```

The review command always starts from the published patches. The following rules apply to the initial repairs.

- Each trial starts with a broken function, its specification and visible test results. Both conditions get up to three attempts. The first patch to pass the visible tests becomes final. Otherwise the last attempt counts. Across the 12 tasks, 27 inputs were visible and 8,376 were withheld.
- Each attempt uses a fresh chat with the public history. In assisted trials the runner also sends that history to a fresh per-trial MCP session over stdio and appends the latest `ai_recommendations` to the prompt. The order reverses in round two.
- The model writes a replacement return expression. The runner parses a restricted JavaScript subset and checks each result against a reference function using strict equality. It never executes arbitrary model code. Rejected submissions consume an attempt without running tests.
- A duplicate test reruns an expression previously tested in that trial, including the original, ignoring spaces. Test counts exclude the initial diagnosis and offline grading. A failed test of a new patch can give useful feedback.

</details>

## Benchmark for spotting repeated work

In 40 synthetic debugging cases, **map-think-do raised half as many false alarms as simple word overlap** while catching the same number of repeats. It flagged a reworded request to rerun a query with the cache disabled and accepted a separate follow-up specifying ten concurrent readers. It still mistook a change from Escape to Enter for a repeat.

| Method                                    | Repeats caught (of 20) | False alarms (of 20) | Correct (of 40) |
| ----------------------------------------- | ---------------------: | -------------------: | --------------: |
| Exact match after normalization           |                      3 |                    0 |              23 |
| Word overlap (Jaccard ≥ 0.5)              |                     15 |                   10 |              25 |
| Server warning before the fix (`8d1330e`) |                     16 |                   12 |              24 |
| Server warning after the fix (`1559c64`)  |                     15 |                    5 |              30 |
| Ternary Bonsai 27B reading both steps     |                     17 |                    0 |              37 |
| Same model with server recommendations    |                     17 |                    2 |              35 |

**Did the advice help the model?** We saw no overall improvement in one paired run. With advice, the model got 2 previously missed cases right, got 4 previously correct cases wrong and gave the same answer on 34. Use the warning as a cue to review a step. This benchmark cannot tell us whether an agent fixes more bugs or finishes sooner.

<details>
<summary>Reproduce the benchmark and inspect the misses</summary>

From a source checkout, run the following commands. The default run needs no model or API key and prints JSON with every prediction, response size and timing.

```bash
npm ci
node test/value-benchmark.js
```

The [runner](./test/value-benchmark.js) starts a fresh server and temporary home for each case. It sends two real MCP calls over stdio. Each of the [20 scenarios](./test/benchmark-cases.js) pairs the same first step separately with a repeat and with a new result, condition or test. A warning means the second response includes “highly similar to a recent step” in `ai_recommendations`. Both text baselines use lowercase alphanumeric words. Jaccard divides the count of shared distinct words by the count of distinct words across both steps.

The first 12 scenarios informed the fix. Accuracy rose from 15/24 to 19/24 on those cases and from 9/16 to 11/16 on eight more scenarios written afterwards. The fix removed seven false alarms and missed one additional repeat (`printing`). Node 22.19.0 and 26.14.0 agreed on every warning. On an Apple M4 Pro with Node 22.19.0, the two calls together took a median 10.84 ms and returned about 6.0 KiB of JSON text, excluding startup and model inference.

To run the optional model comparison, load a local model in LM Studio and replace `MODEL_ID` with its identifier from `lms ps`.

```bash
node test/value-benchmark.js --model MODEL_ID
```

We used `prism-ml/Ternary-Bonsai-2.5-27B-mlx-2bit` on Node 26.14.0 with a 16,384-token context, reasoning off and default sampling. Each case used two fresh chats with identical steps and grading instructions. Only the assisted chat received the second response's `ai_recommendations`. The order alternated by scenario. Invalid replies count as errors. All 80 replies were valid. Sampling can change the results.

- The model improved on the `date` and `network` repeats. It regressed on the `fonts` and `billing` repeats and the `pagination` and `keyboard` progress cases. Both chats missed the `restore` repeat.
- The revised server missed repeats in `fonts`, `billing`, `retry`, `restore` and `printing`. It flagged progress in `pagination`, `resize`, `audio`, `memory` and `keyboard`.
- In an earlier pilot on the first 24 cases with the original server, the model scored 22/24 alone and 20/24 with advice. These small, hand-written examples informed development and provide no independent estimate of real-world accuracy.

</details>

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

Each server process handles one active session at a time. After a final step, the next independent thought starts a fresh session with a new ID and empty history. An explicit branch, revision or evidence report can still refer to the completed session until you start another one. Use separate processes for concurrent conversations.

You can send consecutive checks without a delay. The plugin cooldown still allows the server to analyze and save each step. If the server reports that it could not save a thought, check local storage and restart at step 1. Earlier saved steps remain available for feedback.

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

## Challenge a hypothesis

Suppose step 1 says “Hypothesis: stale cache entries cause retry failures. Hypothesis: stale queue entries cause retry failures.” Pick the queue entry from `hypothesis_ledger` by its statement. Replace the placeholder below with its `id` and send another `map-think-do` call.

```json
{
  "thought": "Retries still failed with an empty queue.",
  "thought_number": 2,
  "total_thoughts": 3,
  "next_thought_needed": true,
  "evidence": {
    "hypothesis_id": "<id of the queue hypothesis>",
    "relation": "contradicts"
  }
}
```

The queue claim becomes `challenged`. The server recommends reproducing the counterexample from step 2 and leaves the cache claim alone. If step 3 reports “Draining the queue restored delivery” with the same ID and `relation` set to `supports`, the claim becomes `contested`. The server suggests replaying both observations under the same conditions. Support alone prompts a negative control. Reported test failures still take priority.

Use an unused step number, at most 500 characters and no branch or revision fields. The server saves the observation as a thought. The link lives only in the current process and session. Treat IDs as opaque and read them from the current ledger. Replacing or dropping a claim invalidates its ID.

## Report the outcome

Check for a JSON-RPC error and then check `result.isError`. On success, parse the JSON string in `result.content[0].text` and keep its `session_id`. Replace the placeholder below with that value when calling `map-think-do-feedback`.

```json
{
  "session_id": "<session_id from the reasoning response>",
  "outcome": "success",
  "score": 1,
  "comment": "The empty-list regression test passes and existing results still render.",
  "reusable_decision": "The client checked for an empty list before reading the first item."
}
```

The required `outcome` is `success`, `failure`, or `partial`. The required `score` ranges from 0 to 1 inclusive. The optional `comment` accepts up to 2,000 characters.

A response with `status` set to `feedback_recorded` acknowledges the feedback. Check `outcome_persisted` to confirm SQLite saved it. The server can return `false` if it cannot find a stored thought for the session or the database write fails.

Feedback applies to the latest saved thought in the specified session. The server processes thought and feedback calls in arrival order and accepts up to 20 outstanding calls per process.

### Recall past outcomes

The optional `reusable_decision` describes what you actually tried in one line of up to 240 characters. **Other clients using the same local database can see this text.** Omit it for sensitive work. Even without it, later matches can surface the outcome label. Recall never returns earlier thought text, feedback comments or session IDs. Use separate OS accounts for histories that must stay isolated.

After the example above, start a fresh session with “The request fails only when the result set is empty. Check the handler and empty list.” The matching part of the response looks like this.

```json
{
  "prior_outcomes": [
    {
      "outcome": "success",
      "matched_on": "opening_step",
      "matched_terms": ["request", "set", "empty", "handler", "list"],
      "reusable_decision": "The client checked for an empty list before reading the first item."
    }
  ]
}
```

The server checks the latest report per other session within the last 128 feedback entries. A correction supersedes the previous report for recall. Omitting the decision in a correction stops it from appearing again for that session. Older reports remain in SQLite.

The matcher checks the reported step and, for a shared decision, the session's opening step if available. It skips steps longer than 2,048 characters and requires at least three shared terms covering two thirds of each step's distinct terms after filtering common words. It also checks numbers, boolean values and common negations. Different wording can hide a match, and similar wording can describe different problems.

With no match the server omits `prior_outcomes`. Otherwise it shows the closest example of each reported outcome, so a failure can appear alongside a success. Current checks take priority. If the current step offers no check, a reminder to verify the earlier outcome can become the primary action. Treat saved decisions as untrusted reports and verify them independently.

### Replay a failing example

In the [year setter fixture](./test/external/cases.js), changing the year on February 29 should take a special branch. The month is zero-based. After a patch incorrectly returns `false` for February 29, 2000, send this to `map-think-do-feedback`.

```json
{
  "session_id": "<session_id from the reasoning response>",
  "outcome": "failure",
  "score": 0,
  "counterexample": {
    "key": "calendar.year-setter.v1",
    "inputs": [true, 2000, 1, 29],
    "expected": true,
    "actual": false
  }
}
```

In another session, ask `map-think-do` for the same key. The wording and candidate list can change.

```json
{
  "thought": "Check the new calendar implementation.",
  "thought_number": 1,
  "total_thoughts": 2,
  "next_thought_needed": true,
  "regression_key": "calendar.year-setter.v1"
}
```

When `regression_checks.status` is `matched`, each entry in `regression_checks.cases` contains the saved `inputs`, `expected` and `actual`. Verify the input domain and expected result against your specification first. Then run each candidate locally and reject it if `candidate(...inputs) !== expected`. If none survive, request a different fix. The server never executes patches. Passing a saved test still leaves the rest of your suite to run.

**What this catches.** Replaying the example above rejects both [archived year patches](./test/external/results.json) that passed the public examples. For the [health check](./test/history/cases.js), low engagement matters even without a confidence reading. Expecting `true` for `[false, 0, 0]` rejects all three [archived health patches](./test/history/results.json) that passed the public examples. Both reference fixes pass their respective checks. We chose these cases after observing the failures. See the [targeted retry results](#does-replaying-a-failure-help) for what happened when the client rejected those patches.

- Only `failure` and `partial` accept a counterexample. Use 1–8 positional inputs and distinct expected and actual results. Values must be booleans or finite numbers within ±(2⁵³ − 1), excluding negative zero.
- Use a case-sensitive key of 1–96 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Change the version when the contract changes. **Any client sharing the database can retrieve the case with this key.** Use synthetic data.
- Only the latest report per other session in the newest 128 reports counts. Use separate sessions for additional cases. Resubmitting feedback without the case withdraws it from recall. Older reports stay on disk.
- The server skips malformed cases and returns the newest eight distinct inputs, with `truncated: true` if more matched. Conflicting expectations for identical inputs yield `conflict` and no cases. Resolve the disagreement first. Neither `no_match` nor `unavailable` confirms a fix. Omitting `regression_key` skips the lookup.

### Compare fixes with a tool call

After the [lookup above](#replay-a-failing-example), run each fix locally. Suppose the first two fixes return `false` for February 29, 2000 and the third returns `true`. Send the measured outputs to `map-think-do` in the next step.

```json
{
  "thought": "Compare the three calendar fixes.",
  "thought_number": 2,
  "total_thoughts": 2,
  "next_thought_needed": false,
  "regression_key": "calendar.year-setter.v1",
  "regression_results": [
    { "inputs": [true, 2000, 1, 29], "expected": true, "outputs": [false, false, true] }
  ]
}
```

Read `regression_checks.review` in the reply.

```json
{
  "status": "mixed",
  "passed": [3],
  "failed": [
    { "candidate": 1, "cases": [1] },
    { "candidate": 2, "cases": [1] }
  ]
}
```

Keep candidate 3 for the full suite. Candidate and case numbers start at one. Case numbers refer to `regression_checks.cases` in **this reply**. Report every input once, in any row order. Copy the verified `inputs` and `expected` and replace `actual` with one to eight outputs. Keep candidates in the same order on every row and in `candidate_decisions` if supplied. The server compares values strictly, so `0` differs from `false`.

- `passed` means every candidate matched the returned cases. For `mixed`, exclude the failed candidates. For `retry`, all candidates failed. Request a different fix and rerun the checks.
- `stale` means the reported inputs or expectations differ from the current set. Verify and rerun the returned cases. For `truncated`, check the full history locally. Neither status supplies a pass list.
- Without a matching set or without `regression_results`, the server omits `review`. Check the lookup status before acting. A missing review gives no verdict.

The server compares reported values only. It cannot verify that a client ran a test. Keep outputs in `regression_results` to avoid saving them in thought text. The [stdio tests](./test/server-tool.test.ts) exercise two historical bugs outside the repair study, [overlapping health checks](https://github.com/geeknik/map-think-do/commit/1d6735d89deb29430cb66c66ac128e5e741de1c5) and [lost steps during cooldown](https://github.com/geeknik/map-think-do/commit/6a8ac821b8304116aeb5b46e764e0521f0e11b4d). They check the comparison logic using isolated decisions.

### Check before retrying a fix

Suppose two sessions tried different fixes for duplicate invoice rows. Each reported `failure` and shared the approach in `reusable_decision`. Ordinary recall shows one failure. To check both fixes before trying them again, send a problem description and a shortlist to `map-think-do`.

```json
{
  "thought": "Invoice export duplicates rows after pagination retries",
  "thought_number": 1,
  "total_thoughts": 2,
  "next_thought_needed": true,
  "candidate_decisions": [
    "Increase the retry count.",
    "Deduplicate invoices by stable row ID.",
    "Skip duplicate pages."
  ]
}
```

Use 1–8 distinct, single-line descriptions of up to 240 characters each. Matching requires both a similar problem under the rules above and an exact match to a shared decision after trimming outer whitespace. Case and punctuation matter. Use consistent wording or a stable identifier when recording and checking an approach. The server discards the shortlist after lookup. It still saves the thought.

Read `decision_check` before acting.

- `matched` means at least one candidate has a report. Each entry in `prior_outcomes` uses a one-based `candidate` index in place of decision text. The server keeps up to one report per outcome **per candidate**. A success and a failure for the same candidate call for comparing conditions.
- `no_match` means no eligible report matched. The problem description may be too short, the wording may differ, or the report may be outside the recall window.
- `unavailable` means the lookup failed. The server still saved the step.

If candidates 1 and 3 have failure reports, check what has changed before retrying either. An absent report for candidate 2 says nothing about its correctness. A current failing assertion still takes priority. The server never runs or blocks a fix. The [restart test](./test/server-tool.test.ts) checks retrieval and corrections across MCP processes. The [failure recall study](#does-failure-recall-prevent-repeat-mistakes) measures what happened when Bonsai saw the warning.

<details>
<summary>Replay with four archived quiet-hours patches</summary>

All four patches passed the two public examples. We used the last expression in `patches` from zero-based rows 6, 7, 30 and 31 of the [saved replies](./test/repair/results.json), in that order. The first two failed 144 and 806 cases respectively.

1. Start with an empty local history. Use “Daily quiet hours wrapping past midnight with equal endpoints” as the thought throughout. A lookup with all four expressions initially returns `no_match`.
2. In separate sessions, report `failure` with score 0 for each of the first two patches. Set `reusable_decision` to the corresponding expression. Check that both reports persisted.
3. Restart the server with the same database. Ordinary recall returned one failure. Supplying all four expressions as `candidate_decisions` returned failures for candidates 1 and 2.
4. Our test client tried the first remaining patch, candidate 3. It passed all 3,456 inputs in the [quiet-hours fixture](./test/repair/cases.js).

This checks that the installed server can recover known failures. We supplied those reports explicitly. A client keeping its own durable list could make the same choice.

</details>

## Output Shape

Check `action_ranking.status` before acting. Both values below indicate a successfully saved step.

| Status        | What the client should do                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `recommended` | Read `primary.action`, `primary.rationale` and `primary.signals`. Run the suggested check yourself.                               |
| `abstained`   | Continue without advice. For compatibility, `primary.action` and the single item in `ai_recommendations` say “No recommendation.” |

For example, “What should I do next?” alone gives the server no check to suggest. A failing example produces a `test_mismatch` recommendation. If you propose stale cache entries in one step and stale queue entries in another, the server can suggest a case where their predictions differ. It uses wording to spot possible alternatives. An unrelated step keeps earlier claims in the ledger without automatically recommending them again.

- [`test_run_comparison`](#compare-test-runs) reports changes when you supply `test_runs`. It is independent of the advice above.
- `hypothesis_ledger` keeps up to six explanations. Each entry records `created_at_thought`, `last_updated_thought` and the latest three distinct observations per side in `supporting_evidence` and `contradicting_evidence`.
- `evidence_sources.supports` and `evidence_sources.contradicts` list the corresponding step numbers and sources in the same order. An `explicit` link comes from the caller. The server can also infer links from a matching “because” clause (`wording`) or a correction (`revision`). Check those interpretations. Use explicit links for ambiguous wording such as “the timeout no longer occurs.” No report automatically proves or disproves a claim.
- `reasoning_mode` and `recent_mode_shifts` track the sequence alongside the step number, branch names and history length.
- `cognitive_interventions` contains optional tradeoff prompts. Its metadata identifies the template, activation reason and decision focus. `detected_biases` shows possible patterns, the matching evidence and suggested checks.
- `ai_recommendations` starts with the primary action and may add one reminder about repeated work or a previous outcome. `recommended_external_tools` lists matching names and sources.

Treat `action_ranking.fallback` and `action_ranking.do_not_do_yet` as optional. For example, if a reported counterexample includes a failing assertion, the assertion takes priority and the counterexample check remains available as a fallback.

**Client migration.** `cognitive_state` now contains only `thought_count`. Remove dependencies on `cognitive_insights`, intervention prose, confidence updates, priority and impact scores, bias severity, tool scores and the former top-level fields `metacognitive_awareness`, `creative_pressure`, `breakthrough_likelihood`, `cognitive_flexibility` and `insight_potential`. The feedback tool still accepts and returns the score you supply.

The default server no longer runs the Phase 5 simulation, randomized metacognitive prompts or the automatic math and creative plugin, which could substitute placeholder inputs. Legacy internal state still uses numeric defaults. These do not measure correctness. Check each study's pinned revision before applying its results to a different version.

### Debugging with a passing example

End a thought with the failing check and a nearby passing check. Use non-sensitive inputs because the server saves thoughts locally.

```text
above(8, 8) expected false, got true
above(8, 7) expected true, got true
```

The default `action_ranking.primary.action` is “First failing check 1 of 2.” Read `action_ranking.primary.test_failures` directly in a client.

```json
{ "first": 1, "count": 1, "total": 2, "checks": [1] }
```

`first` and `checks` use one-based positions. `count` is the number of failures among `total` reported checks in the final block. For more than 32 checks the server omits the list and keeps the counts and first failure. A missing summary does not certify a pass.

The server marks `action_ranking.primary.signals` with `test_mismatch`. A later passing block or trailing summary clears that priority. To request heuristic suggestions for this call only, set `"repair_hints": true` alongside `thought`. Here the hint suggests testing equality with argument 1 and values on either side. For comparisons, use up to 32 rows with the same function name (or omit it throughout) and up to eight numeric or boolean arguments in matching positions.

Single results such as `(2) expected 10, got 9` and two-line `Expected: true` / `Received: false` reports also work. The actual result can be a number, a boolean, or the bare name `TypeError`, `RangeError` or `ReferenceError`. Leave out exception messages and stack traces.

### Debugging a patch

Run the original and the patch on the same inputs. End `thought` with the patched result (`returned`), the trusted answer (`expected`) and the original result (`before`) on each line. These values are saved locally as part of the thought. Omit sensitive inputs and outputs.

```text
(6,4,2) returned 3, expected 2, before 2.
(7,4,2) returned 3, expected 3, before 2.
```

In this [metronome example](./test/prospective/cases.js), clicks occur at ticks 0, 4 and 6. Count only clicks strictly before the stop time in argument 1. The patch fixes check 2 but breaks check 1. The default summary is “First failing check 1 of 2. Check 1 regressed.”

On a mismatch, `action_ranking.primary.repair_comparison` groups one-based check numbers by outcome. Here `regressed` is `[1]` and `fixed` is `[2]`. The other groups are `still_passing`, `unchanged_failures` (same wrong output) and `changed_failures` (different wrong output).

Use 1–32 distinct input tuples for one deterministic function, without function names. Keep the same 1–8 argument positions and types throughout. Use booleans or safe decimal integers throughout, excluding negative zero. The server distinguishes `false` from `0`. Omitting `before` on any row disables the comparison. A missing comparison is never a pass. The server cannot verify the supplied results or diagnose a patch that produced no output.

### Checking passing examples

To ask for another check after the examples pass, keep `next_thought_needed` true and end the thought with two to 32 passing rows without function names. Use one to eight arguments per row. Keep the same argument count and types throughout. Each argument must be a safe integer written in decimal digits with an optional minus sign, or a boolean.

```text
(8, 4) expected 2, got 2
(9, 4) expected 3, got 3
```

Here the server suggests checking zero items and equal arguments. Look for `test_coverage` in `action_ranking.primary.signals` and the suggested checks in `ai_recommendations`. The server only sees the examples you send. Check that each proposed input is valid and derive the expected output from the specification. For pagination that always shows at least one page, zero items need one page even though rounding up zero divided by four gives zero.

For automation, `action_ranking.primary.test_probes` can contain up to 32 proposals. Each changes one argument of one passing example. Both positions start at 1. For example, this proposal turns the first row above into `(0, 4)`.

```json
{ "check": 1, "argument": 1, "change": "zero" }
```

Apply each proposal independently. Numeric operations are `zero`, `negate`, `increment` and `decrement` (by one), plus `minimum` and `maximum` for the legal bounds with all other arguments fixed. Use `toggle` for booleans. Skip unknown operations, unavailable bounds, invalid inputs and duplicates. In the pagination example, a page size of zero is invalid even though zero items is valid. If a check fails, send the mismatch with the passing examples and ask for a correction.

### Choosing between competing predictions

Use this when you have several explanations or implementations and can afford one independent check. For example, four candidates predict three identical outcomes and one different outcome for the first test. For the second test they split two against two. Send the following arguments to `map-think-do`.

```json
{
  "thought": "Which test best separates the four proposed fixes?",
  "thought_number": 1,
  "total_thoughts": 2,
  "next_thought_needed": true,
  "prediction_groups": ["AAAB", "ABAB"]
}
```

Each string represents one test. Keep the same candidate order throughout. Within a row, use the same letter exactly when two candidates predict the same outcome. Letters can change meaning between rows. Use 1–256 rows and 2–16 candidates, with uppercase letters A–P. Keep actual inputs and predictions on the client. The server reduces the labels to a selection and counts before recording the step. The thought itself is still saved.

Look for `prediction_split` in `action_ranking.primary.signals`. Here `primary.prediction_check` is `{ "row": 2, "candidates": 4, "max_remaining": 2 }`. Check the second row against the specification or a trusted observation. At most two candidates can match, and all four could be wrong. The server minimizes this upper bound and takes the first tie, so put cheaper checks first.

Use only deterministic predictions with mutually exclusive outcomes. If all candidates agree on every row, the server abstains. A reported failing assertion takes priority. Submit linked evidence in a separate step.

## Running and storage

```bash
node dist/index.js --debug
```

The server waits for JSON-RPC messages on stdin. Diagnostics go to stderr and can include local paths and session IDs even with redaction enabled. Use `--help` or `-h` to print usage and exit.

**Thoughts and feedback persist across restarts** in `~/.map-think-do/memory.db`. The server also saves prompt values locally. Keep secrets out of these inputs. See [retention and deletion](./PRIVACY.md#retention-and-deletion) and [legacy prompt migration](./docs/configuration.md#legacy-prompts).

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
