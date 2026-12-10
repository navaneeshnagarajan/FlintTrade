<p align="center">
  <img src="docs/assets/logo.svg" alt="FlintTrade logo" width="56" height="56">
</p>

# FlintTrade

Open-source self-hosted trading software for manual, automated, algorithmic, and AI-assisted workflows.
The FlintTrade backend serves the terminal and API from a single origin
(port 5100), and an optional desktop shell wraps the same backend.

Example runs on sample data without a broker. Practice fills market orders on stocks and futures at the live price from a connected broker. The public roadmap is
[ROADMAP.md](ROADMAP.md).

<p align="center">
  <a href="https://github.com/navaneeshnagarajan/FlintTrade/actions/workflows/test.yml"><img alt="CI: Test workflow on main" src="https://github.com/navaneeshnagarajan/FlintTrade/actions/workflows/test.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/github/license/navaneeshnagarajan/FlintTrade?style=flat"></a>
  <a href="docs/COMPATIBILITY.md"><img alt="Python 3.14" src="https://img.shields.io/badge/python-3.14-3776AB?style=flat"></a>
  <a href="docs/COMPATIBILITY.md"><img alt="Node 22.23.4+" src="https://img.shields.io/badge/node-22.23.4%2B-339933?style=flat"></a>
  <a href="docs/COMPATIBILITY.md"><img alt="Platform: macOS, Linux, Windows" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-555555?style=flat"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> · <a href="docs/USER_GUIDE.md">User Guide</a> · <a href="https://flinttrade.vercel.app/download">Download</a> · <a href="ROADMAP.md">Roadmap</a> · <a href="docs/API.md">API</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/desk-dark-2560.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/desk-light-2560.png">
    <img alt="FlintTrade desk with Example data: watchlist, chart, positions and orders" src="docs/assets/readme/desk-dark-2560.png" width="100%">
  </picture>
  <br>
  <sub>Example data, dark theme. Light follows your GitHub theme.</sub>
</p>

## Quickstart

1. Install. The installer provisions its own Python, Node and pnpm under `~/.flinttrade/tools`.

   ```bash
   # macOS / Linux
   curl -fsSL https://flinttrade.vercel.app/web-install.sh | bash
   ```

   ```powershell
   # Windows 10/11, normal (non-Administrator) PowerShell
   irm https://flinttrade.vercel.app/web-install.ps1 | iex
   ```

2. Open <http://127.0.0.1:5100> and finish Setup. No `.env` file is required.
3. Pick Example for sample data without a broker, or Practice with a connected broker.

Desktop, source, Docker, uninstall and the site-unreachable fallback: [Install options](docs/setup/install-options.md).

> [!WARNING]
> v0.0.1 is pre-release and not production ready. Trading involves the risk of loss, and nothing here is financial advice. Read the [disclaimer](DISCLAIMER.md) before enabling Live mode.

## Desk

Practice and Live are the session Modes. Connected (read) is a broker status. In that state FlintTrade reads the account and places no orders. Example is sample data.

| Area | Fact |
|---|---|
| **9 workspaces** | Terminal, Testing, Portfolio, Automation, Reports, Learn, Brokers, Settings, System |
| **71 widgets** | Chart, option chain, OI, Greeks, IV smile, order pad, positions, orders, scanners |
| **9 chart timeframes** | 1m, 3m, 5m, 15m, 30m, 1h, 4h, 1D and 1W, with indicators and replay |
| **1 Decision model** | Checks orders before they reach a broker. Starts Down; shows Ready, Degraded or Down. |
| **Brokers** | Supported brokers, status and limits: [Compatibility](docs/COMPATIBILITY.md#brokers). |

## Supported versions

| Runtime | Floor | Target |
|---|---|---|
| Python | `>=3.14` | 3.14 |
| Node | `>=22.23.4` | 24 |
| Linux | Ubuntu 26.04 LTS | 26.04 |
| macOS | macOS 13+ | universal `.dmg` |
| Windows | Windows 10/11 x64 | `.exe` and PowerShell installers |

The Ubuntu floor applies to Linux source installs. Floors and targets are declared in `flint.toml`. Detail: [Install options](docs/setup/install-options.md#supported-versions-in-detail).

## Documentation

| Guide | Use it to |
|---|---|
| [User Guide](docs/USER_GUIDE.md) | Install, connect, place a Practice order |
| [Developer Guide](docs/DEVELOPER_GUIDE.md) | Set up, add widgets, add strategies |
| [Architecture](docs/ARCHITECTURE.md) | Follow data flow, Modes and auth |
| [API](docs/API.md) | Call the HTTP routes and WebSockets |
| [Compatibility](docs/COMPATIBILITY.md) | Check brokers, exchanges and runtimes |
| [Roadmap](ROADMAP.md) | See what works and what comes next |

Every other page: [documentation index](docs/README.md).

## Build from source

```bash
git clone https://github.com/navaneeshnagarajan/FlintTrade.git
cd FlintTrade
uv sync
pnpm install
pnpm --filter @flinttrade/terminal build
python scripts/ft.py start
```

Needs git, Python 3.14+, Node 22.23.4+, `uv` and `pnpm`. The source-built web app and the four Electron installers are separate paths: [Install options](docs/setup/install-options.md#desktop-app).

## Project

- [Contributing](CONTRIBUTING.md): pull request flow, required checks, commit format.
- [Security](SECURITY.md): private vulnerability reports.
- [Code of conduct](CODE_OF_CONDUCT.md): Contributor Covenant.
- [Changelog](CHANGELOG.md): changes by version.
- Licence: [AGPL-3.0](LICENSE). Running a modified FlintTrade as a network service requires publishing the modified source. Attribution for adapted modules: [notice](notice).
