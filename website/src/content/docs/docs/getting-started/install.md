---
title: Install
description: Download Orpheus for Windows, macOS or Linux.
---

Download the installer for your system from the [releases page](https://github.com/MobilotronicDevStudio/OrpheusApiClient/releases).

| System | File | Notes |
|---|---|---|
| Windows 10 and 11 | `.exe` installer, x64 | You can choose the install folder. |
| Windows 10 and 11 | `-portable.exe`, x64 | No install needed. It takes longer to start, and keeps its data in the [same folder](/OrpheusApiClient/docs/getting-started/data/) as the installed app. |
| macOS, Apple Silicon and Intel | `.dmg` disk image | macOS 13 or later. Drag Orpheus into Applications. |
| Ubuntu, Debian and Linux Mint | `.deb` package, x86_64 | Adds Orpheus to your applications. |
| Fedora | `.rpm` package, x86_64 | Adds Orpheus to your applications. |
| Other Linux | `.AppImage`, x86_64 | No install needed. |

## The first launch

Orpheus is in beta and the builds are not signed by a verified developer yet, so your system will ask before opening it the first time.

- **Windows:** SmartScreen shows "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS:** Gatekeeper blocks the app. Open it once and close the message, then go to **System Settings > Privacy & Security**, scroll down to **Security** and choose **Open Anyway**.

## Linux

Install the package from the folder you downloaded it to, then open **Orpheus API** from your applications:

```sh
sudo apt install ./OrpheusApi-*.deb   # Ubuntu, Debian and Linux Mint
sudo dnf install ./OrpheusApi-*.rpm   # Fedora
```

To remove it, run `sudo apt remove orpheus-api`, or `sudo dnf remove orpheus-api` on Fedora. Your collections and settings stay.

On other distributions, make the AppImage executable and run it:

```sh
chmod +x OrpheusApi-*.AppImage
./OrpheusApi-*.AppImage
```

## Light or dark

Orpheus follows your system's light or dark setting, and switches when the system does. To choose one yourself, open **Settings > Theme** in the menu bar and pick **Light**, **Dark** or **System**. Your choice is kept between launches.

## The command line

To run collections from a terminal, in CI or from a coding agent, put the `orpheus` command on your `PATH` from the app, or download it on its own. See [Command line](/OrpheusApiClient/docs/guides/command-line/#get-it).

## Updating

There is no auto-update yet. Download the new version and install it over the old one. Your collections, environments and settings are kept.

## Build from source

You need Node.js 22.12 or later and pnpm 10. To package the app on Linux, you also need `rpmbuild`: install `rpm` on Ubuntu, or `rpm-build` on Fedora.

```sh
git clone https://github.com/MobilotronicDevStudio/OrpheusApiClient.git
cd OrpheusApiClient
pnpm install
pnpm dev      # run with hot reload
pnpm test     # run the tests
pnpm build    # type-check, build and package an installer into release/
```
