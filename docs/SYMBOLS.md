# Symbol format

FlintTrade reads symbols in the exchange spelling: uppercase, no spaces. The
broker's instrument master decides whether a contract exists. This page covers
how FlintTrade splits a symbol and which type it assigns. The examples are
illustrative.

## Symbol types

| Type | Format | Example |
|---|---|---|
| Index | Index name | `NIFTY`, `BANKNIFTY`, `SENSEX` |
| Equity | Ticker, punctuation kept | `RELIANCE`, `M&M`, `BAJAJ-AUTO` |
| Future | Underlying, optional day, month, year, `FUT` | `NIFTY29DEC26FUT`, `NIFTYDEC26FUT` |
| Option | Underlying, optional day, month, year, strike, `CE` or `PE` | `NIFTY29DEC2626000CE`, `NIFTYDEC2626000PE` |
| Currency | Currency pair | `USDINR` |
| Commodity | Commodity name | `GOLD` |

A symbol that is not an option, a future or a known index, currency or
commodity name is an equity. The known currency names are `USDINR`, `EURINR`,
`GBPINR`, `JPYINR`, `USDCHF` and `EURUSD`. The known commodity names are `GOLD`,
`SILVER`, `CRUDE`, `CRUDEOIL`, `COPPER`, `ZINC`, `LEAD`, `ALUMINIUM`, `NATURALGAS`,
`COTTON` and `PEPPER`.

## Index

An index symbol is the index name. FlintTrade removes `_` and `-` from an index
name, so `BANK-NIFTY` is read as `BANKNIFTY`. `NIFTY50` and `NIFTY_50` are read as
`NIFTY`. The list covers the NSE and BSE indices, including `NIFTY`, `BANKNIFTY`,
`FINNIFTY`, `MIDCPNIFTY`, `NIFTYNXT50`, `SENSEX`, `SENSEX50` and `BANKEX`.

## Futures

`UNDERLYING` + `DD` (optional) + `MMM` + `YY` (optional) + `FUT`

| Symbol | Underlying | Expiry |
|---|---|---|
| `NIFTY29DEC26FUT` | `NIFTY` | `29DEC26` |
| `NIFTYDEC26FUT` | `NIFTY` | `DEC26` |
| `SENSEX31DEC26FUT` | `SENSEX` | `31DEC26` |
| `RELIANCEDEC26FUT` | `RELIANCE` | `DEC26` |

## Options

`UNDERLYING` + `DD` (optional) + `MMM` + `YY` + strike + `CE` or `PE`

| Symbol | Underlying | Expiry | Strike | Type |
|---|---|---|---|---|
| `NIFTY29DEC2626000CE` | `NIFTY` | `29DEC26` | 26000 | `CE` |
| `NIFTYDEC2626000PE` | `NIFTY` | `DEC26` | 26000 | `PE` |
| `SENSEX31DEC2685000PE` | `SENSEX` | `31DEC26` | 85000 | `PE` |
| `RELIANCEDEC261400CE` | `RELIANCE` | `DEC26` | 1400 | `CE` |
| `RELIANCEDEC261400.5PE` | `RELIANCE` | `DEC26` | 1400.5 | `PE` |

Rules:

- The month is a three-letter abbreviation: `JAN`, `FEB`, `MAR`, `APR`, `MAY`, `JUN`,
  `JUL`, `AUG`, `SEP`, `OCT`, `NOV`, `DEC`.
- The day is optional and has one or two digits.
- The two digits after the month are always the year. Always write the year.
  `RELIANCE26DEC1400CE` is read as expiry `26DEC14` with strike 0.
- The strike is digits with an optional decimal part. It has no separator.
- Trailing zeros are dropped when FlintTrade builds a symbol, so a strike of
  `26000.0` is written `26000`.

## Expiry dates

The expiry parser accepts three spellings:

| Spelling | Example | Date |
|---|---|---|
| `DDMMMYY` | `29DEC26`, `5JAN27` | 29 December 2026, 5 January 2027 |
| `YYMMDD` | `261229` | 29 December 2026 |
| ISO date | `2026-12-29` | 29 December 2026 |

Two-digit years from 00 to 68 are read as 2000 to 2068 in `YYMMDD`. In
`DDMMMYY`, the year is always 20YY.

## Exchange codes

Orders carry the symbol and the exchange as separate fields. The segment
helper accepts these exchange codes and no others:

| Segment | Exchange codes |
|---|---|
| Cash | `NSE`, `BSE` |
| Equity derivatives | `NFO`, `BFO` |
| Currency derivatives | `CDS`, `BCD` |
| Commodities | `MCX`, `NCDEX` |
| Index | `NSE_INDEX`, `BSE_INDEX` |

Other exchange codes raise `Unknown exchange`. FlintTrade covers NSE, BSE and MCX
instruments.

## Where symbols are used

- Order routes take `symbol` and `exchange`. See
  [Exercise the practice order path](API.md#61-exercise-the-practice-order-path).
- Expiry fields use the `DDMMMYY` spelling in the API examples, for example
  `28MAY26`.
- The lot size for an underlying comes from the instrument master. A quantity
  that is not a multiple of the lot is refused. See
  [Error responses](API.md#7-error-responses).
