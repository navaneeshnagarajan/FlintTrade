---
name: indian_market_hours
category: data
description: NSE/BSE/MCX/CDS trading hours, pre-market, post-market, holidays, and IST timezone
---
# Indian Market Trading Hours (IST = UTC+5:30)

## Equity (NSE / BSE)

SEBI Closing Auction Session (CAS) has been live from 3 Aug 2026 for
F&O underlyings. Hours below are as of Aug 2026. Cash is never green "open" (continuous) after 15:15 on CAS
names; CAS is not closed. Non-CAS cash still trades continuous to 15:30.
The September 2026 consultation is not product UI. Closing price is the
CAS auction, not a VWAP of the last 30 minutes.

| Session | Time (IST) | Notes |
|---|---|---|
| Pre-open call auction | 09:00–09:08 | Order entry only, no matching |
| Pre-open matching | 09:08–09:15 | Price discovery, block matching |
| Continuous | ~09:15–15:15 | Continuous matching on CAS names |
| CAS | 15:15–15:35 | Closing Auction Session (F&O underlyings) |
| Matching | ~15:35–15:50 | Auction match; not continuous, not closed |
| Post-close | 15:50–16:00 | Post-close session |
| Closed | after 16:00 | Day session over |
| Non-CAS cash continuous | 09:15–15:30 | Names not in CAS still CTS to 15:30 |

TopBar shows one active chip — Continuous · CAS · Matching · Post-close ·
Closed — with tooltip/title as the window (for example
`CAS · 15:15–15:35 (as of Aug 2026)`). Market Clock follows the same
timeline. Never emit flat "Market open until 15:30" or "VWAP last 30 min"
closing-price copy.

## F&O (NSE Futures & Options — NFO segment)

| Session | Time (IST) |
|---|---|
| Continuous | 09:15–15:40 |
| Expiry auto-square-off | 15:20–15:25 on expiry day |

Equity F&O remains open until 15:40 while cash CAS runs. UI may show a
secondary `F&O open · till 15:40` chip after cash continuous ends.

**Weekly expiry:** Tuesday for Nifty 50 (NSE), Thursday for Sensex (BSE)
**Monthly expiry:** Last Tuesday of the month for NSE, last Thursday for BSE
**Holiday:** If the expiry day is a trading holiday, expiry moves to the previous trading day

## From 7 December 2026 (NSE)

NSE/CMTR/77355 and NSE/FAOP/77356, following SEBI circular
HO/47/11/11(3)2025-MRD-POD2/I/23843/2026 (15 October 2026). Dates before
7 December 2026 keep the tables above. The Muhurat session still overrides
this clock. BSE equity derivatives use the same closes. SEBI sections
4.2.4 and 4.2.5 apply to every recognised exchange. Cash auction order
entry stops from 15:38 because it can close at random; equity derivatives
are not in that auction. Matching is 15:40–15:45 and 15:45–15:50 is the
transition.

| Session | Time (IST) | Notes |
|---|---|---|
| Continuous | 09:15–15:30 | Cash continuous, including CAS names |
| CAS | 15:30–15:40 | Closing auction. Market orders 15:31–15:36, then limit orders only |
| Matching | 15:40–15:45 | Order matching. Transition to post-close runs to 15:50 |
| Post-close | 15:50–16:00 | Unchanged |
| NSE equity derivatives | 09:15–15:45 | Stock derivatives, every day including expiry |
| Expiring index contract | until 15:30 | The expiry written on that contract's symbol |

An index contract stops at 15:30 on the expiry written on its symbol. A
supplied expiry calendar confirms that date. A new order stays closed when
the expiry cannot be read, or when a supplied calendar does not list it.
The secondary chip reads `F&O open · till 15:45`. Expiry settlement
for expiring contracts is the underlying VWAP from 15:00–15:30; this clock
does not compute that price.

## Currency Derivatives (CDS)

- Trading hours: 09:00–17:00 IST (extended vs equity)
- USDINR, EURINR, GBPINR, JPYINR pairs

## Commodities (MCX)

| Commodity | Session (IST) |
|---|---|
| Agri (non-perishable) | 09:00–21:00 / 09:00–17:00 (Fridays) |
| Metals (Gold, Silver, Copper) | 09:00–23:30 |
| Energy (Crude, NG) | 09:00–23:30 |
| MCX iCOMDEX | 09:00–23:30 |

Note: MCX hours follow US/international market hours — crude oil and metals trade until 23:30 IST on weekdays.

## Market Holidays

NSE/BSE observe approximately 14–16 holidays per year. Key recurring holidays:
Republic Day (26 Jan), Holi, Good Friday, Ambedkar Jayanti, Maharashtra Day, Independence Day (15 Aug), Gandhi Jayanti (2 Oct), Dussehra, Diwali Laxmi Puja, Gurunanak Jayanti, Christmas (25 Dec).

Exact holiday list changes annually. Fetch programmatically:
```
Read the NSE/BSE exchange holiday calendar
```

## Time Zone Handling

Always store timestamps in UTC internally. Convert to IST for display.
```python
from zoneinfo import ZoneInfo
IST = ZoneInfo("Asia/Kolkata")
# UTC+5:30 — no DST
```

## Intraday Cutoffs

- Last entry for intraday (MIS) positions: 15:15 IST
- MIS auto-square-off by broker: typically 15:15–15:20 IST
- Always close before 15:10 IST to avoid slippage at auto-square-off
