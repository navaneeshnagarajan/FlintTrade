# Install options

Every way to install, run and remove FlintTrade. The [README](../../README.md#quickstart) covers the default one-line install.

## Contents

- [One-line web install](#one-line-web-install)
- [Uninstall and purge](#uninstall-and-purge)
- [If the site is unreachable](#if-the-site-is-unreachable)
- [Desktop app](#desktop-app)
- [Run from source](#run-from-source)
- [Docker](#docker)
- [Contributor commands](#contributor-commands)
- [Supported versions in detail](#supported-versions-in-detail)

## One-line web install

FlintTrade runs as a self-hosted web app. One backend process serves the terminal UI and the API on a single origin, port 5100. The installer runs in the shell the OS already ships: bash or zsh on macOS and Linux, built-in PowerShell on Windows. It needs no Python, Node, git or make.

```bash
# macOS / Linux
curl -fsSL https://flinttrade.vercel.app/web-install.sh | bash
```

```powershell
# Windows 10/11
# Run in a normal (non-Administrator) PowerShell window
irm https://flinttrade.vercel.app/web-install.ps1 | iex
```

The installer provisions a pinned, checksum-verified toolchain (`uv`, Python 3.14, Node and pnpm) under `~/.flinttrade/tools`. It builds FlintTrade from a managed source checkout at `~/.flinttrade/web-src/FlintTrade` and installs a `flinttrade-web` launcher:

| OS | Launcher |
|---|---|
| macOS and Linux | `~/.local/bin/flinttrade-web` |
| Windows | `%LOCALAPPDATA%\Programs\FlintTradeWeb\flinttrade-web.cmd` and a **FlintTrade Web** Start Menu shortcut |

The Electron desktop shell keeps its own launcher and source checkout, so the two installs stay separate. Open http://127.0.0.1:5100 and complete the in-app Setup flow. No `.env` file is required.

## Uninstall and purge

Uninstall keeps the workspace and data:

```bash
# macOS / Linux
curl -fsSL https://flinttrade.vercel.app/uninstall.sh | bash
```

```powershell
# Windows 10/11
irm https://flinttrade.vercel.app/uninstall.ps1 | iex
```

The purge flag (`--purge` on macOS and Linux, `-Purge` on Windows) also deletes recognised FlintTrade data. Purge is irreversible and asks for explicit confirmation.

> [!WARNING]
> Purge deletes recognised FlintTrade data and cannot be undone. Back up first: see [Backup](backup.md).

```bash
# macOS / Linux
curl -fsSL https://flinttrade.vercel.app/uninstall.sh | bash -s -- --purge
```

```powershell
# Windows 10/11
& ([scriptblock]::Create((irm https://flinttrade.vercel.app/uninstall.ps1))) -Purge
```

## If the site is unreachable

Use the repo-direct commands whenever a `flinttrade.vercel.app` command fails. Those URLs redirect to the scripts in this repository. During a site outage, or on a deployment without an immutable source commit, they answer `503`, and `curl … | bash` would pipe that error page into the shell. These commands fetch the same scripts from GitHub:

```bash
# macOS / Linux: install
curl -fsSL https://raw.githubusercontent.com/navaneeshnagarajan/FlintTrade/main/scripts/install/flinttrade-web-install.sh | bash
```

```powershell
# Windows 10/11: install
# Run in a normal (non-Administrator) PowerShell window
irm https://raw.githubusercontent.com/navaneeshnagarajan/FlintTrade/main/scripts/install/flinttrade-web-install.ps1 | iex
```

Replace `flinttrade-web-install` with `flinttrade-uninstall` to remove FlintTrade the same way. The uninstaller takes `--purge` / `-Purge`. The installer flags are `--ref`, `--yes`, `--no-launch` and `--dry-run`. To read the script before running it, clone the repository and run it from the checkout:

```bash
git clone https://github.com/navaneeshnagarajan/FlintTrade.git
cd FlintTrade
bash scripts/install/flinttrade-web-install.sh
```

## Desktop app

The desktop app is an Electron wrapper around the same backend. On first launch it verifies pinned tools, builds an inspectable local source checkout under `~/.flinttrade/src/FlintTrade`, starts the source guardian, and opens the terminal once its loopback health check passes.

The [download page](https://flinttrade.vercel.app/download) separates the source-built web app from the Electron-shell installers. It accepts and exposes an Electron release only when it contains all four canonical installers plus `SHA256SUMS.txt`. Retired Tauri and PyInstaller assets never satisfy that gate.

| OS | Electron installer | Architectures |
|---|---|---|
| macOS 13+ | universal `.dmg` | Apple Silicon (arm64) and Intel (x64) |
| Windows | `.exe` (NSIS, per-user) | x64; Windows 11 on ARM uses emulation |
| Linux | `.AppImage` | x64 and arm64 |

For a release that passes that gate, the desktop install is one command:

```bash
# macOS / Linux
curl -fsSL https://flinttrade.vercel.app/install.sh | bash
```

```powershell
# Windows 10/11
irm https://flinttrade.vercel.app/install.ps1 | iex
```

The desktop uninstall uses the same commands as [Uninstall and purge](#uninstall-and-purge), with the same `--purge` / `-Purge` flag. If the site is unreachable, run the desktop installer repo-direct as in [If the site is unreachable](#if-the-site-is-unreachable), with `flinttrade-install` as the script name.

To build and verify the shell locally (these lines run unchanged in bash, zsh and Windows PowerShell):

```bash
git clone https://github.com/navaneeshnagarajan/FlintTrade.git
cd FlintTrade
pnpm install --frozen-lockfile
python scripts/ft.py desktop-test
python scripts/ft.py desktop-package
```

On macOS and Linux, `make desktop-test` and `make desktop-package` are aliases for the same two targets.

Output lands in `packages/apps/desktop/release/electron/`. Local macOS packages are ad-hoc sealed. An ad-hoc seal verifies bundle integrity; it is not Developer ID trust. Distribution signing and notarisation run only in release CI, with the complete Apple secret sets configured. Source bootstrap, update, install and uninstall contracts: [Desktop app](../DESKTOP.md).

## Run from source

For work on FlintTrade itself. This path needs git, Python 3.14+, Node 22.23.4+, `uv` and `pnpm`.

```bash
git clone https://github.com/navaneeshnagarajan/FlintTrade.git
cd FlintTrade
uv sync
pnpm install
pnpm --filter @flinttrade/terminal build
python scripts/ft.py start
```

The same six lines run unchanged in Windows PowerShell. Run them one per line: Windows PowerShell 5.1 has no `&&` operator, so use `;` to put them on one line.

- **Build the terminal.** The backend serves the UI only when `packages/apps/terminal/dist/index.html` exists. Without `pnpm --filter @flinttrade/terminal build` the API runs with no interface.
- **`python scripts/ft.py <target>` is the cross-platform runner.** It needs no make or bash and behaves the same on Windows, macOS and Linux. `make <target>` is the POSIX alias.

Then open http://127.0.0.1:5100 and complete the in-app Setup flow. No `.env` file is required.

## Docker

`make docker-up` needs make (macOS and Linux only) and Docker. For a first install, use the one-line installer or the source checkout. The Docker app stack needs no `.env` file. Nginx serves the UI at http://localhost:8080 and port 5100 serves the API only. The optional observability stack starts with `docker compose --profile monitoring up`.

## Contributor commands

```bash
python scripts/ft.py setup
python scripts/ft.py dev
```

`python scripts/ft.py <target>` is the cross-platform entry point; `make <target>` is the POSIX alias.

| Command | Runs |
|---|---|
| `python scripts/ft.py test` | Python pytest suites |
| `python scripts/ft.py check` | Affected checks while editing |
| `python scripts/ft.py check --full` | Full local gate before pushing (POSIX alias: `make full-check`) |
| `python scripts/ft.py lint` | Ruff over Python packages and tests |
| `pnpm --filter @flinttrade/terminal build` | Terminal typecheck and Vite build |
| `pnpm --filter @flinttrade/terminal test` | Vitest |

Architecture and package map: [Architecture](../ARCHITECTURE.md) and [Developer guide](../DEVELOPER_GUIDE.md). Dependency purposes and version sources: [Technology stack](../TECH_STACK.md).

## Supported versions in detail

Each runtime has a floor and a target. The floor is the lowest version that must work. The target is what development and CI exercise. Both are declared once, in the `[requirements]` table of `flint.toml`; `tests/test_minimum_requirements_single_source.py` fails if a manifest disagrees.

- Python's floor and target are the same 3.14 series.
- Node's floor is 22.23.4 and its target is 24. Electron 45.2.3 bundles Node 24.22.2.
- Ubuntu 26.04 LTS is the Linux floor because it ships Python 3.14. The Ubuntu floor applies only to Linux source installs.
- macOS 13+ ships as a universal `.dmg`. Windows 10/11 x64 ships as an `.exe` and through the PowerShell installer, with ARM through emulation.
- The one-line installer provisions its own Python, Node and pnpm under `~/.flinttrade/tools`. The Python and Node floors apply to source installs and contributors on every platform.

Back to [documentation](../README.md)
