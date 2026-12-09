# Upgrade

Run the one-line install command again. The installer updates the managed source,
reuses the verified tools, rebuilds FlintTrade and rewrites the launcher.

## Steps

1. Stop FlintTrade. The command is the same in every shell.

   ```bash
   flinttrade-web stop
   ```

2. Run the install command for your system.

   ```bash
   # macOS / Linux
   curl -fsSL https://flinttrade.vercel.app/web-install.sh | bash
   ```

   ```powershell
   # Windows 10/11
   # Run in a normal (non-Administrator) PowerShell window
   irm https://flinttrade.vercel.app/web-install.ps1 | iex
   ```

3. Start FlintTrade and check the version.

   ```bash
   flinttrade-web start
   flinttrade-web version
   ```

   Open http://127.0.0.1:5100. Start runs workspace initialisation first. When
   that step fails, the output names the cause and the command to run again.

If the site is unreachable, use the repo-direct commands in
[Quickstart](QUICKSTART.md#if-the-site-is-unreachable-repo-direct-fallback).

## What changes

| Item | Location | On upgrade |
|---|---|---|
| Managed source | `~/.flinttrade/web-src/FlintTrade` | Updated to the requested version. |
| Toolchain | `~/.flinttrade/tools` | A verified tool at the pinned version is reused. A different version is downloaded and checked against its SHA-256 digest. |
| Build | Inside the managed source | Rebuilt. |
| Launcher | `~/.local/bin/flinttrade-web` on macOS and Linux, `flinttrade-web.cmd` on Windows | Rewritten. |
| Install receipt | `~/.local/state/flinttrade-web/web-install.receipt` on macOS and Linux, `%LOCALAPPDATA%\flinttrade-web\web-install.receipt` on Windows | Rewritten. The uninstaller removes only what the receipt names. |
| Workspace and data | The `Workspace and data` path the installer prints | Not modified. |
| Desktop shell | Its own launcher and source checkout | Not modified. |

## Local changes

The managed source is not a place for edits. In a git checkout, the installer
runs `git fetch` and `git reset --hard`, which discards local changes. In any
other case it replaces the whole directory, and it refuses to replace a
directory that no install receipt names. Use a separate clone for development. See
[Run from source](../USER_GUIDE.md#run-from-source-contributors).

## Choose a version

The default version is `main`. Pass a branch, tag or commit to install that
version instead.

```bash
# macOS / Linux
curl -fsSL https://flinttrade.vercel.app/web-install.sh | bash -s -- --ref <branch-tag-or-commit>
```

```powershell
# Windows 10/11
$env:FLINTTRADE_REF = "<branch-tag-or-commit>"
irm https://flinttrade.vercel.app/web-install.ps1 | iex
```

After a git-less install, the installer prints the commit it installed. Pass that
commit as `--ref` to repeat the same install.

## Preview and non-interactive runs

| Goal | macOS / Linux flag | Windows variable |
|---|---|---|
| Print the plan and change nothing | `--dry-run` | `FLINTTRADE_DRY_RUN` |
| Answer yes to every prompt | `--yes` | `FLINTTRADE_YES` |
| Do not offer to start FlintTrade | `--no-launch` | `FLINTTRADE_NO_LAUNCH` |

On macOS and Linux, add the flag after `bash -s --`, for example
`curl -fsSL https://flinttrade.vercel.app/web-install.sh | bash -s -- --dry-run`.
On Windows, set the variable to `1` in the same window before the `irm` command,
for example `$env:FLINTTRADE_DRY_RUN = "1"`. A non-interactive macOS or Linux
session needs `--yes`, or the installer stops and says so.

## Source checkout

A clone updates with git and a rebuild. These lines run unchanged in bash, zsh
and Windows PowerShell:

```bash
git pull
uv sync
pnpm install
pnpm --filter @flinttrade/terminal build
python scripts/ft.py start
```
