# Contributing

How to set up, test and submit a change to FlintTrade. For contributors to the code, docs and tests.

Open-source self-hosted trading software for manual, automated, algorithmic, and AI-assisted workflows. Example runs on sample data without a broker. Practice fills market orders on stocks and futures at the live price from a connected broker.

## Contents

- [Before you start](#before-you-start)
- [Development setup](#development-setup)
- [Tests](#tests)
- [Build](#build)
- [Continuous integration](#continuous-integration)
- [Commits and pull requests](#commits-and-pull-requests)
- [Code style](#code-style)
- [Where to help](#where-to-help)
- [Issues](#issues)
- [Licence](#licence)

## Before you start

- [Code of conduct](CODE_OF_CONDUCT.md): Contributor Covenant.
- [Security policy](SECURITY.md): report vulnerabilities privately, never in a public issue.
- [Architecture](docs/ARCHITECTURE.md): how the packages fit together.

## Development setup

Linux, macOS and Windows are all supported for development. CI covers every platform.

### Prerequisites

| Tool | Version | Managed with |
|---|---|---|
| Python | `>=3.14` | [uv](https://docs.astral.sh/uv/): the interpreter and all Python dependencies |
| Node.js | `>=22.23.4` (development target 24) | [pnpm](https://pnpm.io/): the repo pins the package manager |
| Rust | stable | [rustup](https://rustup.rs/): only for the `core/ticks` PyO3 tick engine |

The `[requirements]` table in [`flint.toml`](flint.toml) declares every version floor and target. `tests/test_minimum_requirements_single_source.py` fails, naming the file and value, when a tracked surface disagrees.

The root `package.json` pins pnpm in `packageManager`, integrity-hashed. `packageManagerStrictVersion` in `pnpm-workspace.yaml` turns a mismatch into an error.

```bash
npm install -g pnpm@<version>  # the version in packageManager; works on every Node version
pnpm --version                 # must print that version
```

```bash
corepack enable
```

Corepack is optional. Node removed it from the bundle in 25.0.0, so on a current Node install pnpm directly. `scripts/ft.py` tries Corepack, then a pinned `pnpm` on `PATH`, then `npx --yes pnpm@<version>` with the pinned version.

> [!NOTE]
> All pnpm settings live in `pnpm-workspace.yaml`. From pnpm 10, `.npmrc` is read for registry and auth keys only, so the repo has no `.npmrc` at the root or in `packages/apps/terminal`.

### Install

```bash
git clone https://github.com/navaneeshnagarajan/FlintTrade.git
cd FlintTrade
uv sync
pnpm install
```

Configure brokers, the LLM, notifications and storage in the app's Setup and Settings screens. Copy `.env.example` to `.env` only for Docker or systemd server deployments, or to exercise env fallbacks on purpose.

The Rust tick engine is needed only for changes to it:

```bash
cd packages/core/ticks
cargo build --release
```

User preferences live in `workspace.json` under the FlintTrade home, generated from defaults on first run. [`workspace.example.json`](workspace.example.json) is a commented reference; secrets appear as `_ref` placeholders, never real values.

Platform walkthroughs: [Windows](docs/setup/windows.md), [macOS](docs/setup/macos.md), [Linux](docs/setup/linux.md), [Quickstart](docs/setup/QUICKSTART.md) and [Install options](docs/setup/install-options.md).

## Tests

`python scripts/ft.py <target>` is the cross-platform runner. It needs no make or bash. `make <target>` is the POSIX alias.

```bash
python scripts/ft.py check
python scripts/ft.py check --full
python scripts/ft.py test
python scripts/ft.py test-fast
python -m pytest packages/core/core/tests/ -v --import-mode=importlib
pnpm --filter @flinttrade/terminal test
```

| Command | Runs |
|---|---|
| `check` | Affected checks while editing |
| `check --full` | Full local gate before pushing |
| `test` | All pytest tests |
| `test-fast` | pytest, stopping on the first failure |

One file or one test:

```bash
python -m pytest packages/core/core/tests/test_foo.py -v --import-mode=importlib
python -m pytest packages/core/core/tests/test_foo.py::test_name -v --import-mode=importlib
cd packages/apps/terminal
npx vitest run src/widgets/orderpad/OrderPad.test.tsx
npx vitest run -t "places a market order"
```

Direct `pytest` calls need `--import-mode=importlib` for the flat package layout. The `ft.py` and `make` targets set it.

Both test commands accept paths and pytest flags and use up to four workers. `--workers 0` runs serially; `check --dry-run` prints the affected plan. Selection and required checks: [CI](docs/CI.md).

Lint and type checks:

```bash
python scripts/ft.py lint
pnpm --filter @flinttrade/terminal typecheck
```

`ft.py lint` runs `ruff check packages/ tests/`, then the terminal's `eslint src --max-warnings=0` (`react-hooks/rules-of-hooks` and `react-hooks/exhaustive-deps`), the same command CI runs in `node-core-tests`. Both halves always run and the first non-zero exit code is returned. A missing toolchain is reported and skipped. The hooks half needs `packages/apps/terminal/node_modules`; run `pnpm install --frozen-lockfile` first.

For changes visible in the running terminal or site, verify the flow with Reticle: [`RETICLE.md`](RETICLE.md).

## Build

```bash
pnpm --filter @flinttrade/terminal build
```

```bash
cd packages/core/ticks
cargo build --release
```

The terminal build runs `tsc --noEmit`, then `vite build`. Changes under `packages/apps/terminal/` need a clean build before commit.

## Continuous integration

CI runs on GitHub Actions. Read [CI](docs/CI.md) before adding or editing a workflow. Rules:

- **Per-push CI runs on Linux.** Tests, lint and type checks run on Ubuntu for every push and non-draft PR.
- **macOS and Windows run weekly or on demand.** `nightly-cross-platform.yml` and `workflow_dispatch` only. macOS minutes bill at 10x and Windows at 2x.
- **Every job sets `timeout-minutes`.** Typical values: lint 10, tests 30, cross-platform 45.
- **Least-privilege permissions.** Workflows default to `contents: read`; a job adds only what it needs.
- **`concurrency` with `cancel-in-progress: true`** on push and PR workflows.
- **`test.yml` runs on docs edits.** `python-tests`, `node-core-tests` and `secrets-check` always run. Widget shards, Rust ticks and Electron desktop gate on the `changed-surfaces` classifier.

## Commits and pull requests

Every change reaches `main` through a pull request. Branch protection on `main` requires these checks to pass:

`python-tests`, `node-core-tests`, `node-widget-tests-1`, `node-widget-tests-2a`, `node-widget-tests-2b`, `node-widget-tests-3`, `rust-ticks-tests`, `electron-desktop-tests`, `secrets-check`.

### Pull request title

Pull requests are squash-merged, so the title becomes the commit subject on `main` and feeds release notes. The PR Title check (`.github/workflows/pr-title.yml`) requires [Conventional Commits](https://www.conventionalcommits.org/):

```text
type(scope): summary
```

| Type | Use | Example |
|---|---|---|
| `feat` | New user-visible behaviour | `feat(terminal): add OI profile widget` |
| `fix` | Bug fix | `fix(engine): reset rate limiter after market close` |
| `docs` | Documentation only | `docs: correct preset layout count` |
| `test` | Tests only | `test(screener): cover option chain Greeks edge cases` |
| `chore` | Tooling, dependencies, housekeeping | `chore: bump vite` |
| `refactor` | Restructure, no behaviour change | `refactor(ditto): extract margin calculator` |
| `perf` | Performance | `perf(ticks): avoid per-tick allocation` |
| `ci` | CI configuration | `ci: shard widget tests across four runners` |
| `revert` | Revert a change | `revert: feat(engine): scheduler rework` |

Scope is optional: a package name (`terminal`, `engine`, `gateway`) or an area (`docs`, `ci`, `repo`), lowercase. A `!` after the type or scope marks a breaking change.

### Flow

1. Fork the repository, or branch from `main` with write access. Name the branch after the change: `feat/terminal-sector-rotation`.
2. Keep commits focused, one logical change each. Stage the files you changed, never `git add -A` or `git add .`.
3. Run the tests locally.
4. Open a pull request against `main` and fill in the template checklist.
5. Push follow-up commits for review feedback instead of force-pushing.
6. A maintainer squash-merges once the required checks pass.

Pull requests from forks also run the CLA GPG binding job in `supply-chain.yml`: sign the [CLA](CLA.md) by commenting "I agree to the CLA", and GPG-sign every commit with the fingerprint recorded in `.github/cla-config.yml`.

### Secrets and personal infrastructure

Never commit IP addresses, hostnames, VPN configs, broker account names or IDs, fund amounts, order IDs, API keys or `.env`. Use placeholders such as `<YOUR_HOSTNAME>` and `<YOUR_SERVER_IP>`. Store secrets as keyring or env `_ref` references. The `secrets-check` job is a two-pattern grep, a backstop only; there is no tracked pre-commit secret hook.

## Code style

### Python

- PEP 8, linted with ruff: `python scripts/ft.py lint` (POSIX alias `make lint`) must be clean. It also lints the terminal; see [TypeScript and React](#typescript-and-react).
- Type hints on every public function and class attribute.
- Google-style docstrings (`Args:`, `Returns:`, `Raises:`).
- Absolute imports across packages (`flinttrade_<pkg>`); relative imports inside a package are fine.
- Write to the Python 3.14 floor: `list[int]`, `X | None`.

### TypeScript and React

- Strict mode stays on. No `any`, no `@ts-ignore`, and `@ts-expect-error` only with an issue link.
- New code is `.ts` or `.tsx`.
- Functional components and hooks.
- `shadcn/ui` components and `lucide-react` icons instead of raw `<button>`, `<input>` or `<dialog>`.
- Every widget is registered as a FlexLayout panel in `widgetFactory.tsx`.
- ESLint treats `react-hooks/rules-of-hooks` and `react-hooks/exhaustive-deps` as errors. A dependency-array suppression needs a comment that says why the dependency is stable.

### British English in prose

User-visible strings, errors, ARIA labels, docstrings, comments and docs use British spelling: behaviour, organise, analyse, centred, colour, licence (noun) and license (verb).

Code keeps upstream spelling: identifiers, CSS classes, Tailwind utilities, third-party APIs and brand names. Indian market terms apply everywhere: expiry, lakh, crore, scrip.

## Where to help

Start with the [`good first issue`](https://github.com/navaneeshnagarajan/FlintTrade/labels/good%20first%20issue) and [`help wanted`](https://github.com/navaneeshnagarajan/FlintTrade/labels/help%20wanted) labels. Comment on an issue before starting work on it.

- **Broker adapters:** capability metadata, mocked SDK coverage, error handling, credential-vault tests.
- **Strategy templates:** backtest fixtures, parameter validation, result serialisation, regression coverage.
- **AI workflows:** retrieval, prompt fixtures, local-model fallbacks, diagnostic summaries.
- **Translations:** Hindi and Tamil first. The UI needs an i18n framework.
- **Accessibility:** WCAG AA is in place and AAA is the target: screen readers, keyboard-only flows, contrast, focus.
- **Documentation:** user guides, walkthroughs, API references.

The repository has no mobile or React Native surface. The Chrome extension and Tauri shell are retired.

## Issues

Use the issue templates:

- [Bug report](.github/ISSUE_TEMPLATE/bug_report.md)
- [Feature request](.github/ISSUE_TEMPLATE/feature_request.md)
- [Question](.github/ISSUE_TEMPLATE/question.md)

A bug report needs the OS and version, Python and Node versions, the exact error message and the steps to reproduce. Leave out API keys, broker account names, fund balances, order IDs, IP addresses and hostnames.

Labels in use include `bug`, `enhancement`, `documentation`, `question`, `good first issue`, `help wanted`, `duplicate`, `invalid` and `wontfix`.

Security vulnerabilities go through [SECURITY.md](SECURITY.md).

## Licence

FlintTrade is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). Contributions are licensed under the same terms.

- **Copyleft.** A fork, modification or distribution stays under AGPL-3.0 and keeps the licence.
- **Network use.** Running a modified FlintTrade as a network service (hosted, API or multi-tenant) requires offering the modified source to every user of that service.
- **No warranty.** Full text: [LICENSE](LICENSE).

For a use case AGPL-3.0 does not fit, open a question issue before forking. Contributed code is not relicensed without contributor consent.
