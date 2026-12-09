# FAQ

Answers on install, upgrade, Practice, brokers, static IP, the API and the licence.

## Install

### How do I install FlintTrade?

Run one command. It needs no Python, Node, git or make.

```bash
# macOS / Linux
curl -fsSL https://flinttrade.vercel.app/web-install.sh | bash
```

```powershell
# Windows 10/11
# Run in a normal (non-Administrator) PowerShell window
irm https://flinttrade.vercel.app/web-install.ps1 | iex
```

Open http://127.0.0.1:5100 and complete Setup. No `.env` file is required. See
[Quickstart](setup/QUICKSTART.md) and [Installation](USER_GUIDE.md#1-installation).

### How do I update?

Run the install command again. The installer keeps your workspace and data. See
[Upgrade](setup/upgrade.md).

### How do I uninstall?

One command removes the application and keeps your workspace and data. Add the
purge flag to delete the data as well. See [Uninstall](USER_GUIDE.md#13-uninstall).

### Is FlintTrade ready for production use?

No. The current version is `v0.0.1`. Start with Practice and example data. See
the [disclaimer](../disclaimer.md).

## Practice

### What is Practice?

Practice is a Mode with simulated fills and no real money. Orders run in a local
sandbox and never reach a broker. A fresh login opens in Practice. Practice and
example data work without a broker.

An order is admitted by the decision model first. Then the sandbox fills it at a
live price or at the last stored close, or rests it until a live tick matches.
See [Exercise the practice order path](API.md#61-exercise-the-practice-order-path).

### What is Example?

Example is sample data. It is not a Mode and it never places an order. The Mode
chip reads **Example** for a sample session. See [Product modes](product-modes.mdx).

## Brokers

### Which brokers are available?

The broker list offers Dhan and Kotak Neo. A broker session cannot be started
from the terminal today. A native Dhan or Kotak Neo account shows Connected (read)
after a read check succeeds. Live orders are not sent to any broker. Practice and
example data work without a broker. See
[First broker connection](USER_GUIDE.md#2-first-broker-connection).

### Do I need a static IP?

You register a static IP with your broker before API orders are sent. FlintTrade
does not apply for it. You add the IP in your broker's developer console. See
[Broker static IP](USER_GUIDE.md#broker-static-ip) and
[Static IP setup](setup/static-ip-setup.md).

## API

### Is there a client SDK?

No client SDK is published. Call the HTTP routes directly. The API reference has
a Python `requests` example. See [API reference](API.md#6-example-request--response).

### How are option and futures symbols written?

Underlying, optional day, month, year, then the strike and `CE` or `PE` for an
option, or `FUT` for a future. For example `NIFTY29DEC2626000CE`. See
[Symbol format](SYMBOLS.md).

### Can a script send FlintTrade a signal?

Yes. A signed JSON request to a webhook endpoint logs a `signal` or `alert`.
Webhooks do not place orders. See [Webhooks](WEBHOOKS.md).

## Licence

### What licence does FlintTrade use?

FlintTrade is released under AGPL-3.0. If you modify FlintTrade and run it as a
network service, you must publish your modified source. The repository
[LICENSE](../LICENSE) holds the full text.

### Can I write a plug-in without publishing it?

The plug-in exception covers independent broker, data-source, automation or UI
plug-ins that talk to FlintTrade through documented network APIs, CLI commands or
MCP and tool interfaces. That communication alone does not make the plug-in a
derivative work. The exception does not allow copying, modifying or linking
FlintTrade code under other terms. The text is in
[licenses/plug-in-exception.txt](../licenses/plug-in-exception.txt).
