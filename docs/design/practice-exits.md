# Practice exits: server-side stop loss, target and trailing stop

Status: built on `feat/practice-exits` (#484). Design PASS and Tester PASS are
still owed.

## Goal

In Practice, a position can be protected by a stop loss, a target and a
trailing stop that the server enforces. Exits hold while the terminal is
closed and across restarts, never fire twice, and handle a position that grew
or partly closed. Live is unchanged: the Live bracket route still refuses a
stop and target together and trailing stops.

## Model

One table, `exits`, in the Practice book (`state.sqlite`).

| Field | Leg exit | Position exit |
|---|---|---|
| `legs` | one `(exchange, symbol, product)` | two or more, sorted |
| `stop` | price | most combined open P&L may lose, ₹ |
| `target` | price | combined open P&L to take, ₹ |
| `trail` | points from the best price | ₹ give-back from the best combined P&L |
| `trail_ref` | best price seen | best combined P&L seen |
| `status` | `ACTIVE` → `TRIGGERED` / `CLOSED` / `CANCELLED` | same |

One active exit per leg and per exact leg set; setting again edits it. Rules
live in `flinttrade_data/practice_exits.py` (pure) and the book in
`SandboxEngine`.

## Firing

Every live price that reaches the book runs the check for exits on that
instrument:

1. `process_tick` from tick capture (when it runs).
2. `POST /v1/sandbox/exits/marks` from the open terminal. It reads the same
   tick atoms the Order Pad fills at, never the book's own mark.
3. The server price feed (below) when the operator has granted one.

A stop is checked before a target, so a gap through both reads as a stop. When
an exit fires, one transaction claims it (`ACTIVE` → `TRIGGERED`, checked by
row count), cancels pending orders on its legs, places a market fill for the
whole open quantity of each leg at the live price, and records the order ids.
A second price cannot claim it again, so there is no duplicate exit. The
quantity is read at that moment, so an added or partly closed position is
closed in full. A flat leg retires its exit as `CLOSED`.

## Server price feed

The server had no price source of its own: native tick capture is unavailable
and the production HTTP read path has no quote read. The feed reuses the
protection-grant pattern:

- The operator grants, on this machine with a fresh full session, one account
  selector, an end time (at most 24 hours), a read budget (at most 100,000)
  and an interval (1 to 60 seconds). Stored durably in
  `workspace/practice/exit_feed.sqlite` with a revision.
- A worker reads the quote of each instrument an active exit watches, during
  market hours only. Each read rechecks the grant and runtime, spends one read,
  binds an exact read port, is audited as `PRACTICE_EXIT_QUOTE`, checks the
  session and credential versions, and revokes the port.
- The grant is reads only. The exit fill is a Practice book fill.
- The worker closes with the app's shared owners on shutdown.

## Screens

**Positions (table, Practice).** Each open row gets **Exits** (muted) or
**Exits on** (accent) with the levels as its tooltip, for example
`SL 95.00 · Target 120.00 · Trail 5.00 (stop now 103.00)`. The header gets
**P&L exit…** / **P&L exit on** for every open position together. Both open
one dialog.

**Exit dialog.** Title `Exits for INFY` or `Exit on combined P&L`. The leg
form shows `Live price 100.50` (or `Waiting for a live price…`), then
**Stop loss**, **Target**, **Trailing stop (points)**, each with a one-line
hint. The position form labels them **Max loss (₹)**, **Target (₹)**,
**Trailing stop (₹)**. An existing exit shows `Now: …` and **Remove exits**.
Refusals are one sentence in `text-loss` under the form. A footer line says
exits need live prices and points to the feed in Settings.

**Order Pad (Practice).** When the selected contract has an open position, a
row reads `Exits SL 95.00 · Trail 2.00 (stop now 99.00)` or
`Exits None on this position` with **Edit** / **Set exits**, opening the same
dialog.

**Settings → Practice.** A **Server price feed for exits** card. Off: account,
For (hours), Every (seconds), Most reads, **Turn on**. On:
`On until 15:30 · 12 of 20,000 reads used · every 5s` and **Turn off**. A failed
last read says `The last price read failed. Exits wait for the next price.`

**Notification.** When an exit fires: title `Practice exit filled`, body
`Practice · INFY closed on its trailing stop.`

## Not in this change

- Setting exits in the Order Pad before the entry fills. The Practice place
  route still refuses `stop_loss_price` and `target_price`; exits are set on
  the open position.
- Live server-side exits.
- Before and after screenshots for Design review.
