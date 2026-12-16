# Security

Orpheus's main promise is that the assistant never sees your secrets. A way around that is a security bug, and so is anything else that puts your credentials or your machine at risk.

## Report a vulnerability

Please don't open a public issue. Report it privately instead: on the repository's **Security** tab, choose **Report a vulnerability**. Only the maintainers can see the report.

Say what an attacker could do, and how to reproduce it. A collection or a response that shows it is the most useful thing you can send. You'll hear back within a week.

## What counts

- A secret reaching a model: a secret variable, credential, token or cookie that gets past the redaction, in the app, the MCP endpoint or the `orpheus` command line.
- A run or a change that skips its approval, or a request the assistant influenced going to a new host without asking.
- Something other than you calling the MCP endpoint: a web page, another program without the access token.
- A pre or post-request script reaching the network, your files or anything outside its sandbox.
- Claude Code, Codex or Copilot, run as the assistant, using a tool of its own instead of Orpheus's.
- API keys or the endpoint token stored without the operating system's encryption.

Some things are known and not vulnerabilities. Credentials typed into a collection or an environment are saved in its file as plain text, and the builds are not signed yet. Both are on the [known limitations](https://mobilotronicdevstudio.github.io/OrpheusApiClient/docs/reference/limitations/) page. A coding agent running `orpheus` from your project can open your files itself; see [Coding agents using the command line](https://mobilotronicdevstudio.github.io/OrpheusApiClient/docs/assistant/safety/#coding-agents-using-the-command-line).

## Supported versions

Fixes go into the next release. Orpheus is in beta, so only the latest version is supported.
