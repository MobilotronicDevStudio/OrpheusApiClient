---
title: Overview and setup
description: Set up the assistant with a local model, a cloud model, or a coding CLI you already use, and see what it can do.
---

The assistant is a chat panel on the right of the window. Toggle it with the **Assistant** button in the toolbar, or <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>I</kbd>.

It works through a fixed set of tools inside Orpheus, the same way you would: it can read your collections, send requests, run collections and propose changes. It never gets your files, your secrets or a way to call an address you have not used. See [How your secrets stay safe](/OrpheusApiClient/docs/assistant/safety/).

## Choose a provider

Pick the provider and model in the chat header. Providers are grouped by how you pay for them: your subscriptions, API keys, and models on this computer. Each shows whether it is ready to use.

| Provider | What you need |
|---|---|
| Ollama | [Ollama](https://ollama.com) running on your computer, and a model that supports tools. No key, nothing leaves your machine. |
| Anthropic | An API key. |
| OpenAI | An API key. |
| Gemini | An API key. |
| Claude Code | [Claude Code](https://code.claude.com) installed and signed in. Uses your own Claude subscription. |
| Codex | [Codex](https://developers.openai.com/codex) installed and signed in with ChatGPT. Uses your own ChatGPT plan. |
| Copilot | [GitHub Copilot CLI](https://docs.github.com/copilot/how-tos/copilot-cli) installed and signed in. Uses your own Copilot plan. |

The model list shows each model's context size and, where Orpheus knows it, its price or free tier. Models that cannot use tools are marked, since the assistant needs them.

### API keys

Enter keys in **Assistant settings** (the sliders icon in the chat header), on the **Providers** tab: select the provider in the list to see its setup. A key is encrypted by your operating system (DPAPI on Windows, the Keychain on macOS, libsecret or KWallet on Linux) and is never shown again or sent to the window.

You can also set a key with an environment variable before starting Orpheus:

| Provider | Variable |
|---|---|
| Anthropic | `ANTHROPIC_API_KEY` |
| OpenAI | `OPENAI_API_KEY` |
| Gemini | `GEMINI_API_KEY` or `GOOGLE_API_KEY` |

### Coding CLIs

Instead of an API key, the assistant can use a coding CLI you have installed and signed in to, on your own subscription and within its usage limits. The model list is the CLI's own, exactly as its model picker shows it. **Assistant settings** shows whether each CLI was found, its version, and whether it is signed in.

Orpheus needs at least these versions:

| CLI | Oldest version |
|---|---|
| Claude Code | 2.1.348 |
| Codex | 0.174.0 |
| Copilot CLI | 1.0.128 |

If the CLI isn't signed in, or is too old for Orpheus, the chat panel says so and offers **Sign in in a terminal** (or **Update in a terminal**). This opens a terminal window running the CLI's own sign-in (`claude auth login` for Claude Code, `codex login` for Codex, `copilot login` for Copilot). You sign in there with your own account; Orpheus never signs in for you and never reads the CLI's sign-in. Orpheus notices when you're done and loads your models. You can also run the command yourself and select **Check again**.

Orpheus runs the CLI with all of the CLI's own tools switched off (no shell, no files, no web), so the model can only use Orpheus's tools, under the same rules as the other providers. Your conversations go to the CLI's vendor. Orpheus asks the CLI not to save them on your computer. Copilot has no setting for that and keeps them in its own history; Orpheus turns off its sync to your GitHub account for them.

The CLI stays open for as long as the conversation does. If it stops unexpectedly, send your next message: Orpheus starts it again and tells it what was said so far. A conversation ends when you start a new chat or close Orpheus.

Switching the chat to or from a CLI, or moving the CLI between Windows and WSL, starts a new conversation, because the CLI holds the conversation itself.

Orpheus finds the CLI on your `PATH` and in the folder its installer uses. To use another copy, set its path in **Assistant settings**. On Windows, use the CLI's native build: a copy installed with npm can only run through a command shell, which Orpheus does not use.

#### CLIs in WSL

On Windows, Orpheus can use a CLI you installed and signed in to inside a WSL distribution. In **Assistant settings**, select the CLI and choose the distribution under **Runs in**. Orpheus finds the CLI on the `PATH` your login shell sets up there; to use another copy, enter its Linux path.

Everything else works the same: sign-in and updates open a terminal in that distribution, and the CLI can still only use Orpheus's tools. It reaches them through a small Orpheus program that it starts on Windows, so nothing is opened to the network and WSL's networking needs no changes. This needs WSL's Windows interop, which is on unless you turned it off in `/etc/wsl.conf`.

When you have a WSL distribution, the chat header shows where the CLI runs, such as **Codex (Ubuntu)** or **Codex (Windows)**.

Checking a CLI starts its distribution if it isn't running, so the first check can take a little longer.

### Ollama settings

In **Assistant settings** you can change the Ollama address (default `http://127.0.0.1:11434`) and the context size. Larger contexts let the assistant keep more of a long response in view, at the cost of memory and speed.

## Approval mode

On the **Approvals** tab of **Assistant settings**, **Before running requests** has two choices:

- **Ask me every time** (the default): every send and every collection run shows a card with the request, its host and the environment. You approve or deny it.
- **Run without asking**: runs go ahead, and you still see each one in the chat.

Proposed edits to requests and scripts follow the same setting. Deleting a request always asks.

## What it can do

| Area | Tools |
|---|---|
| Read | List collections and environments, show a request, show the last response, read part of a large body, show the last collection run. Collections list their execution plans and invariant suites, with variable and rule names but not values. Show how variables pass between a collection's requests, and show a suite or plan in full: a plan's variables and data by name only. |
| Run | Send a saved request, run a collection or folder, run a saved execution plan, explore a saved [invariant suite](/OrpheusApiClient/docs/guides/invariant-testing/#with-the-assistant). |
| Write | Change a request, create a request or folder, move a request, delete a request, set or remove variables. Create or change an [execution plan](/OrpheusApiClient/docs/guides/execution-plans/#with-the-assistant) or an [invariant suite](/OrpheusApiClient/docs/guides/invariant-testing/#with-the-assistant). |
| Tests | Infer a JSON Schema from a real response, to write a contract test. |

Things to try:

- "Run the orders folder and tell me what failed."
- "Why did Create order return 422?"
- "Write tests for this response."
- "Add a contract test for List open orders."

The buttons above a response (**Write tests for this**, **Add a contract test**) and **Analyse this run** in the collection runner start these conversations for you.
