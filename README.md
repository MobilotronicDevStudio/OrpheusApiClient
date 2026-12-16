<p align="center">
  <img src="src/media-assets/icons/orpheus-app.png" width="96" height="96" alt="">
</p>

<h1 align="center">Orpheus API</h1>

<p align="center">
  An API client whose assistant does the work and never sees your secrets.
  <br>
  Free, open source and local, for Windows, macOS and Linux.
</p>

<p align="center">
  <a href="https://mobilotronicdevstudio.github.io/OrpheusApiClient/">Website</a> ·
  <a href="https://mobilotronicdevstudio.github.io/OrpheusApiClient/docs/getting-started/install/">Docs</a> ·
  <a href="https://github.com/MobilotronicDevStudio/OrpheusApiClient/releases">Download</a>
</p>

<p align="center">
  <img src="website/src/assets/screenshots/Assistant.png" alt="Orpheus with a request open and the assistant grouping the failed requests of a collection run">
</p>

## Why Orpheus

- **An assistant that does the work.** It sends requests, runs collections, groups failures and writes tests. Every run waits for your approval, and every change arrives as a diff.
- **Secrets it can never see.** Secret variables, credentials, tokens and cookies are redacted before any model sees them, and there is no switch to turn that off. If a request it influenced would go to a host you have never used, Orpheus stops and asks.
- **Your model, or your editor's.** Use your Claude, ChatGPT or GitHub Copilot subscription through Claude Code, Codex or Copilot CLI, on your computer or in WSL, Ollama locally, or Anthropic, OpenAI or Gemini with your own key. Or turn on the local MCP endpoint and drive Orpheus from Claude Code, VS Code or Cursor under the same rules.
- **Every case on one request.** Keep named versions of a body and of its scripts, and pick which one runs.
- **Free, all of it.** No paid tier, no account and no feature held back.

## Also in the box

- Pre and post-request scripts with tests and JSON Schema checks, in a sandbox with no network or file access
- A collection runner with iterations, CSV and JSON data files, and HTML, JSON and JUnit reports
- Execution plans: saved scenarios that run the requests and folders you pick, in your order, with their own settings, variables and data
- Invariant testing: rules that must always hold, checked against random sequences of requests, with each failure cut down to the shortest sequence that breaks it
- An `orpheus` command line for CI and coding agents, installed from the app or as one executable: it runs collections, plans and invariant suites without the app, and lets agents list, show, send and check requests with secrets hidden
- Variables in four scopes, with secret variables and a hover that shows what will be sent
- Timing for DNS, TCP, TLS, first byte and transfer
- Basic, Bearer, API key, NTLM and OAuth 2.0 with PKCE
- Import from Postman, OpenAPI, Swagger and cURL, and export back to Postman
- Code snippets for cURL, fetch, axios, Python, C#, Go and Ruby

Orpheus is in beta. See the [known limitations](https://mobilotronicdevstudio.github.io/OrpheusApiClient/docs/reference/limitations/) before you rely on it.

## Download

Get the installer for your system from the [releases page](https://github.com/MobilotronicDevStudio/OrpheusApiClient/releases). The builds are not signed yet, so your system asks you to confirm the first launch. The [install guide](https://mobilotronicdevstudio.github.io/OrpheusApiClient/docs/getting-started/install/) walks through it.

## Build from source

You need Node.js 22.12 or later and pnpm.

```sh
pnpm install
pnpm dev          # run the app with hot reload
pnpm test         # run the tests
pnpm build        # typecheck, build and package an installer into release/
```

## License

Copyright 2026 MobilotronicDevStudio.

Orpheus is free software under the [GNU General Public License v3.0](LICENSE), and only that version. You can use, change and share it, and any version you distribute must be under the same licence, with its source.

## The name

The licence covers the code, not the name. You're welcome to fork Orpheus, but please give your version a different name and icon, so nobody mistakes it for this project.
