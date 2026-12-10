# Webhooks

> HMAC-validated custom webhook intake rail for generic inbound alerts.

**Part of [FlintTrade](https://github.com/navaneeshnagarajan/FlintTrade):** Open-source self-hosted trading software for manual, automated, algorithmic, and AI-assisted workflows.

**Language:** Python

## Public surface

- `src/flinttrade_webhooks/webhook_receiver.py`: HMAC-validated webhook intake

(See the source for the full surface.)

## Install

This package is part of the FlintTrade monorepo. Install via the workspace from the repo root:

```bash
uv pip install -e packages/integrations/webhooks
```

If you only want to use the package in isolation, the package's `pyproject.toml`,
`Cargo.toml`, or `package.json` lists its dependencies. The supported path is the
root workspace.

## Tests

```bash
python -m pytest packages/integrations/webhooks/tests/ -v --import-mode=importlib
```

Run one command per line. They work unchanged in bash, zsh and Windows
PowerShell. Do not join them with `&&`, which Windows PowerShell 5.1 does not
support.

For the full test matrix, see the contributor guide at [docs/DEVELOPER_GUIDE.md](../../../docs/DEVELOPER_GUIDE.md).

## How this fits in

This package's role in the wider FlintTrade architecture is documented in
[docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md). For the end-user features it provides, see
[docs/USER_GUIDE.md](../../../docs/USER_GUIDE.md).

## Contributing

Contributions are welcome. Read [`CONTRIBUTING.md`](../../../CONTRIBUTING.md) at the repo root before opening a pull request.

## License

AGPL-3.0. Same as the parent repository. See [`LICENSE`](../../../LICENSE) for the full text.
