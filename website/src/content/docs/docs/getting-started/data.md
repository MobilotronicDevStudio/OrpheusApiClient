---
title: Where your data lives
description: Every file Orpheus writes, and where to find it.
---

Orpheus keeps everything on your computer. There is no account and no cloud sync.

## The data folder

Most files live in a `data` folder inside the app's user data folder:

| System | User data folder |
|---|---|
| Windows | `%APPDATA%\Orpheus API` |
| macOS | `~/Library/Application Support/Orpheus API` |
| Linux | `~/.config/Orpheus API` |

## What is in it

| File | What it holds |
|---|---|
| `data/collections.json` | The list of open collections and where each file is. |
| `data/collections/` | Collections that were created or imported without a chosen location. |
| `data/environments.json` | The list of environments and which one is selected. |
| `data/environments/` | One JSON file per environment. |
| `data/globals.json` | Global variables. |
| `data/cookies.json` | The cookie jar. |
| `data/session.json` | Open tabs, so they come back after a restart. |
| `data/appearance.json` | The theme chosen under **Settings > Theme**. |
| `data/last-folder.json` | The folder you last opened a file from or saved one to, where the next file dialog starts. |
| `data/assistant-settings.json` | Assistant provider, model and approval mode, and where each coding CLI runs. |
| `data/assistant-keys.json` | Provider API keys, encrypted by your operating system. |
| `data/assistant-endpoint.json` | The access token of the [MCP endpoint](/OrpheusApiClient/docs/assistant/external/), encrypted by your operating system. |
| `data/assistant-known-origins.json` | Hosts you have sent requests to, used by the [egress check](/OrpheusApiClient/docs/assistant/safety/#no-new-destinations). |

Next to `data`, the user data folder also holds `assistant-cli`: an empty working folder for each [coding CLI](/OrpheusApiClient/docs/assistant/overview/#coding-clis) the assistant runs. A CLI that runs in WSL has its folder in the distribution instead, in `~/.cache/orpheus-api`.

Orpheus doesn't save chats with the assistant: they are gone when you close it. Copilot keeps its own copy, in its own folder.

A collection you saved to a location of your choice stays there. Orpheus only remembers its path.

## The orpheus command

If you [install the `orpheus` command](/OrpheusApiClient/docs/guides/command-line/#with-the-app) from the app, its scripts go in `%LOCALAPPDATA%\Orpheus API\bin` on Windows, which is added to your user `PATH`, and in `~/.local/bin` on macOS and Linux. **Remove** in the same dialog deletes them.

## Keeping collections in git

Collections and environments are formatted JSON, so they diff well and can live next to your code.

:::caution
Credentials you type into a collection or environment, such as passwords, bearer tokens and secret variables, are stored in those files as plain text. Check a file before you commit or share it.
:::
