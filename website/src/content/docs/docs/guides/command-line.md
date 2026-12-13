---
title: Run from the command line
description: Run collections without the app, in CI, from a script or from a coding agent, with the orpheus executable.
---

`orpheus` runs a collection the way the [collection runner](/OrpheusApiClient/docs/guides/runner/) does, without the app. It can also list a collection's requests, show one, send one, and check a collection for problems. The app can put it on your `PATH`, and it also comes as a single executable with nothing to install, so it suits CI, scripts and [coding agents](#use-with-coding-agents) such as Claude Code and Codex.

```sh
orpheus run "Storefront API.json" -e Staging.json --env-var token=$API_TOKEN
```

## Get it

### With the app

If Orpheus API is installed, choose **Command line and coding agents** in the toolbar (the terminal icon), then **Install**. That puts an `orpheus` command on your `PATH` that runs the app's own copy of the command line, so it is always the app's version and there is nothing else to download.

- **Windows:** the command goes in `%LOCALAPPDATA%\Orpheus API\bin`, which is added to your user `PATH`. It works in PowerShell, cmd and Git Bash. Terminals that were already open don't see the change: open a new one.
- **macOS and Linux:** the command goes in `~/.local/bin`. If a new terminal doesn't find it, add that folder to your `PATH` in your shell profile:

  ```sh
  export PATH="$HOME/.local/bin:$PATH"
  ```

  On macOS, move the app to Applications first. The command points to where the app is.

The Windows portable version and the Linux AppImage can't install the command, as they don't stay in one place: download the executable instead. **Remove**, in the same dialog, takes the command off again.

### As a separate executable

For CI, or a computer without the app, each [release](https://github.com/MobilotronicDevStudio/OrpheusApiClient/releases) has an executable for each system:

| System | File |
|---|---|
| Windows, x64 | `orpheus-cli-<version>-win-x64.exe` |
| macOS, Apple Silicon | `orpheus-cli-<version>-mac-arm64` |
| Linux, x64 | `orpheus-cli-<version>-linux-x64` |

Rename it to `orpheus` if you like, and put it somewhere on your `PATH`. On macOS and Linux, make it executable first:

```sh
chmod +x orpheus
```

The executables are not signed yet. On macOS, a file downloaded in a browser is blocked the first time; clear that with `xattr -d com.apple.quarantine orpheus`. Files downloaded with `curl`, as in CI, are not affected. The Linux executable needs a glibc-based distribution, such as Ubuntu or Debian, not Alpine.

## Run a collection

```sh
orpheus run <collection> [options]
```

The collection is an Orpheus collection file, JSON or YAML, as saved or [exported](/OrpheusApiClient/docs/guides/import-export/) by the app. To run a Postman collection, import it into Orpheus and export it again.

| Option | What it does |
|---|---|
| `-e, --environment <file>` | An Orpheus or Postman environment. |
| `--env-var <name=value>` | Sets a variable, overriding the environment. Repeat it for more. |
| `-g, --globals <file>` | Global variables. |
| `--folder <path>` | Runs one folder, such as `Orders` or `Orders/Admin`. |
| `-p, --plan <name|id>` | Runs one of the collection's [execution plans](#run-an-execution-plan). |
| `--plan-var <name=value>` | Sets a plan variable, overriding the plan's. Repeat it for more. Needs `--plan`. |
| `--strict` | With `--plan`, fails the run when a step's request or folder is gone. |
| `-n, --iterations <n>` | Runs the selection n times. |
| `-d, --data <file>` | A CSV or JSON [data file](/OrpheusApiClient/docs/guides/runner/#data-driven-runs), one iteration per row. |
| `--parallel` | Sends requests at the same time. `--concurrency <n>` sets how many, 5 by default. `--serial`, the default, sends them one after another. |
| `--delay <ms>` | Waits this long between requests. In a parallel run, it is the least time between two requests starting. |
| `--bail` | Stops at the first failure. `--no-bail` keeps going, the default. |
| `-k, --insecure` | Doesn't verify TLS certificates. |
| `--max-response-size <MB>` | Accepts responses up to this size for every request. Without it, each request's own limit applies, 20 MB by default. |
| `-r, --reporters <list>` | `cli`, `json`, `html` and `junit`, separated by commas. `cli` by default. |
| `--reporter-<name>-export <file>` | Where to write a report. `orpheus-results.json`, `.html` or `.xml` by default. |
| `--export-environment <file>` | Saves the environment after the run, with what the scripts changed. |
| `--export-globals <file>` | Saves the globals after the run. |
| `--no-color` | Plain output. Colour is also off when the output isn't a terminal, or `NO_COLOR` is set. |

`orpheus help` and `orpheus run --help` list the options, and `orpheus version` prints the version.

## Run an execution plan

An [execution plan](/OrpheusApiClient/docs/guides/execution-plans/) saved in the collection runs with `--plan` and its name or id:

```sh
orpheus run "Storefront API.json" --plan "Smoke test" -e Staging.json
```

The plan's steps, settings, variables and data rows apply. Options given on the command line override them: `--parallel` or `--serial`, `--concurrency`, `-n`, `--delay`, `--bail` or `--no-bail`, and `-d`, which replaces the plan's data rows. `--plan-var` overrides a plan variable. A plan already says what to run, so `--plan` and `--folder` don't go together.

A plan's environment lives in the app, not in the collection file, so pass it with `-e`. Without one, `orpheus` notes that the plan has one and runs without it.

Steps whose request or folder was deleted are skipped with a warning. Add `--strict` to make that fail the run, with exit code 1, so a plan that drifted from its collection doesn't pass unnoticed.

`orpheus plans` lists a collection's plans, with their ids, step counts, mode and iterations. `--json` prints the list as JSON.

```sh
orpheus plans "Storefront API.json"
```

## Explore an invariant suite

An [invariant suite](/OrpheusApiClient/docs/guides/invariant-testing/) saved in the collection runs with `orpheus explore`:

```sh
orpheus explore "Ledger API.json" --suite Money -e Local.json --preset ci --junit explore.xml
```

It replays the suite's saved failures, then explores, and prints the rule that broke with the shortest sequence that breaks it.

| Option | What it does |
|---|---|
| `-s, --suite <name|id>` | The suite to run. Not needed when the collection has one. |
| `-e, --environment <file>`, `--env-var`, `-g, --globals` | As for `orpheus run`. |
| `--preset <name>` | `quick`, `ci` or `deep`, in place of the suite's own. |
| `--seed <n>` | Starts from this seed, to send the same requests as an earlier run. |
| `--budget <calls>` | The most requests to send while exploring. |
| `--steps <n>` | The most actions in one sequence. |
| `--in-range` | Makes up only values the inputs allow, as the **Stay in range** setting does. |
| `--replay-only` | Only replays the saved failures. |
| `--save-failures` | Saves a new failure in the collection file, so later runs replay it. |
| `--allow-exploration` | Explores with an environment that doesn't allow it. |
| `--junit <file>` | Also writes the result as JUnit XML: one test case per saved failure, and one for exploring, with the sequence in its failure. |
| `--json` | Prints the result as JSON. |

Exploring sends many requests that change data, so it refuses an environment that doesn't allow it. An Orpheus environment saved by the app carries the app's **Allow exploration** switch. A Postman environment can't, so pass `--allow-exploration` with it, and only for data you can lose.

The exit code is 0 when no rule broke, 1 when one did or a saved failure is still broken, and 2 when the suite can't run: a wrong option, an environment that doesn't allow exploring, or a rules script that fails.

`orpheus suites` lists a collection's suites, with their ids and rules. `--json` prints the list as JSON.

## Find what there is

`orpheus list` finds the collections, environments and globals files in a folder and its subfolders (the current folder by default). Folders whose name starts with `.` and `node_modules` are skipped. It shows variable names, and which ones are secret, never their values.

```sh
orpheus list api
```

`orpheus requests` lists a collection's requests, each with its address: its folders and name, joined by `/`. Add `--folder` to list one folder.

```sh
orpheus requests api/Storefront.json --folder Orders
```

```
GET     Orders/List open orders  {{baseUrl}}/{{apiVersion}}/orders
GET     Orders/Get order         {{baseUrl}}/{{apiVersion}}/orders/{{orderId}}
POST    Orders/Create order      {{baseUrl}}/{{apiVersion}}/orders
DELETE  Orders/Cancel order      {{baseUrl}}/{{apiVersion}}/orders/{{orderId}}
```

Other commands name a request by its address. When two requests share one, each address ends in `#` and its position, such as `Orders/Get order#2`. A request saved by the app also has an id, shown with `--json`, which keeps working when the request is renamed or moved.

`orpheus show` prints how a request is saved, as JSON: method, URL, headers, query, how it authenticates, its body versions and selected body, and its scripts.

```sh
orpheus show api/Storefront.json "Orders/Get order" -e api/Staging.json
```

## Send one request

`orpheus send` sends one request the way the **Send** button does: with the auth it inherits from its folders and collection, its pre-request and test scripts, and cookies. It prints the status, the test results and the body.

```sh
orpheus send api/Storefront.json "Orders/Get order" -e api/Staging.json --env-var token=$API_TOKEN
```

It exits with 0 when the request succeeded and its tests passed, and 1 when not. `--body-version` and `--script-version` send another of the request's body or script versions, without changing which one is selected in the file.

## Check a collection

`orpheus check` reads a collection and reports what would go wrong when it runs, without sending anything. Run it after editing a collection file by hand.

```sh
orpheus check api/Storefront.json -e api/Staging.json
```

| Finding | Kind |
|---|---|
| An execution plan step whose request or folder is gone | Error |
| An invariant suite that can't run, and why | Error |
| A variable a request uses that nothing defines: not the collection, the request, a script, a plan or a suite, nor the environment and globals given | Warning |
| Two requests at the same address | Warning |

It exits with 1 when there is an error, and 0 when there are only warnings.

## Output for programs

Add `--json` to `list`, `requests`, `show`, `send`, `check` or `run` to get JSON on standard output, for a script or an agent to read. `run --json` prints a summary and one row per request in place of the console output; reports given with `-r` are still written.

What `show`, `send` and `run --json` print has secret values hidden, shown as `[REDACTED:name]`, as the in-app assistant shows them to its model. That covers variables the environment marks secret or whose name says credential (token, password, key and the like), including ones passed with `--env-var`, as well as auth credentials, credential headers and values a script marks secret.

`send` prints a large response body shortened: its structure and its start. `run --json` leaves bodies out. Add `--save-bodies <folder>` to either to write each body there in full, secrets hidden; the output says which file holds which body.

```sh
orpheus run api/Storefront.json -e api/Staging.json --json --save-bodies results/bodies
```

## Use with coding agents

Coding agents such as Claude Code, Codex, Copilot CLI and Gemini CLI run commands in a terminal, so they can use `orpheus` directly: find a collection's requests, send them, run a folder or a plan, and check a collection after editing it. Nothing has to be set up beyond [putting `orpheus` on your `PATH`](#get-it).

`orpheus agent-guide` prints instructions written for an agent: which commands to use, and its rules, such as not trying to recover hidden secrets and asking before sending requests that change data. Put them in the file your agent reads at the start, `AGENTS.md` for Codex and most other agents, or `CLAUDE.md` for Claude Code:

```sh
orpheus agent-guide --write AGENTS.md --write CLAUDE.md
```

Or in the app, choose **Command line and coding agents**, then **Choose project folder…**. A new file is created; in an existing one, the instructions go at the end and the rest is left as it was. Write them again after updating Orpheus to bring them up to date: the copy written before is replaced.

Keep in mind:

- **The agent can read your files.** Orpheus hides secrets in what it prints, but an agent can open an environment file itself. Keep tokens and passwords out of the files in the project, and pass them with `--env-var`, as in CI.
- **Your agent decides what runs.** Orpheus doesn't ask before sending a request from the command line; the agent's own approval does. Claude Code asks before running a command you haven't allowed. Codex's sandbox blocks network access unless you approve it.
- **The agent changes collections by editing their files.** Review those changes as you would any other, and have the agent run `orpheus check` afterwards.

## Secrets

Keep tokens and passwords out of the files you commit, and pass them with `--env-var` from your CI's secret store. Variables passed this way are left out of `--export-environment`, so they are not written back to disk.

## Results

While it runs, `orpheus` prints each request as it finishes, with its tests, then a summary that repeats the failures.

The exit code tells CI how the run went:

| Code | Meaning |
|---|---|
| 0 | Every request passed. |
| 1 | At least one request failed: a test failed, the status was an error, or a script stopped it. |
| 2 | The command or one of its files was wrong, or `--plan` named no plan, or more than one. Nothing was run. |

For CI, add the `junit` reporter. JUnit XML is the format CI systems read test results from: each folder is a test suite and each request a test case. A plan run names its suites after the plan, and each case after its step.

## In GitHub Actions

```yaml
- name: Download orpheus
  run: |
    curl -fsSL -o orpheus https://github.com/MobilotronicDevStudio/OrpheusApiClient/releases/download/v<version>/orpheus-cli-<version>-linux-x64
    chmod +x orpheus

- name: Run the API tests
  run: ./orpheus run api/Storefront.json -e api/Staging.json --env-var token=${{ secrets.API_TOKEN }} -r cli,junit --reporter-junit-export results.xml

- name: Keep the results
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: api-test-results
    path: results.xml
```

Pin the version in the URL, so a pipeline keeps the same `orpheus` until you change it.

## What it doesn't do yet

- **NTLM** authentication is only available in the app. A request that uses it fails with a message saying so, rather than going out without its credentials.
- **OAuth 2.0 grants that open a sign-in window**, authorization code and implicit, can't run without one. Client credentials and password grants work. For the others, get a token another way and pass it with `--env-var`.
- **Response bodies** from `run` are not printed to the console. Use `run --json --save-bodies`, the `json` or `html` reporter, or `orpheus send` for one request.
