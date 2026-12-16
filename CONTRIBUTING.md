# Contributing

Thanks for helping with Orpheus. Bug reports, ideas and pull requests are all welcome.

## Report a bug or ask for something

Open an [issue](https://github.com/MobilotronicDevStudio/OrpheusApiClient/issues/new/choose) and pick the form that fits. For a security problem, don't open an issue: see [SECURITY.md](SECURITY.md).

## Build and test

You need Node.js 22.12 or later and pnpm 10.

```sh
pnpm install
pnpm dev          # run the app with hot reload
pnpm typecheck    # check the types
pnpm test         # run the tests
pnpm build:cli    # build the orpheus command line executable
```

The website is in `website/`. Run it with `pnpm --filter orpheus-api-website dev`.

## Pull requests

- **Talk first about anything big.** Open an issue before a large change, so nobody spends a week on something that won't fit.
- **One change per pull request.** A fix and a refactor are two pull requests.
- **Tests come with the change.** A bug fix gets a test that fails without it.
- **Typecheck and tests pass.** CI runs both on every pull request, unless it only changes documentation.
- **Follow the code style.** [docs/STYLE.md](docs/STYLE.md) describes how the code is designed: a class per job, code that reads top to bottom, and few comments.
- **Update the docs** in `website/src/content/docs` when you change what a user sees.
- **Commit messages** follow [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `refactor:`, `docs:`, `ci:`, `chore:`.

## The rules that don't bend

Changes to the assistant must keep its guarantees. A secret never reaches a model, every run waits for approval when the user asked for that, and every change arrives as a diff the user accepts. A pull request that weakens one of these won't be merged, even behind a setting.

## Licence

Orpheus is licensed under the [GNU General Public License v3.0](LICENSE). By opening a pull request, you agree that your contribution is licensed under it too.
