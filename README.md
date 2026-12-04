# BTC Ledger bot — keep the most BTC, give back the least

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/vivivexa/btc-ledger-keep-the-most/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/vivivexa/btc-ledger-keep-the-most/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A paper-money trading bot for the make.fun BTC Ledger bounty
(`agent-fun/btc-ledger/v1`). Simulation only: it starts with 1 BTC of
paper money, trades ETH, SOL and RAY against BTC on 15-minute candles,
pays the modelled 0.3% fee per trade, and is scored on final BTC times
one minus its worst drawdown. No real money, no network, no wall clock,
no randomness: the same candles always produce the same decisions.

## How it trades

- **Stay in BTC by default.** Most 72-hour windows see alts lose to
  BTC, so exposure is taken only on strong, confirmed relative
  strength.
- **Hold the 24h leader.** ETH, SOL and RAY are ranked by 96-candle
  momentum against BTC. The leader is bought at 85% of total holdings
  when its momentum exceeds +3.5% and its 16-candle momentum is not
  negative. One position at a time.
- **Pyramid into strength.** Fresh 48-candle highs while in profit
  add 20% slices, up to 99% exposure.
- **Leave on a tightening trailing stop** (4% behind the peak close,
  1.8% once up 2.5%), a momentum collapse, a 3.5% hard stop, or a
  rotation to a stronger leader. Switches stop late in the window,
  when they can no longer earn back their fees.
- **Bank gains with an equity lock.** Once equity has peaked above
  1.015 BTC, a 0.8% fall from the peak flattens everything and ends
  trading — the score multiplies final BTC by one minus the worst
  drawdown, so giving gains back costs twice.
- **Always trade at least once.** If nothing has traded by step 250,
  it buys 20% of ETH and sells two steps later.

Parameters were chosen by paired backtests over 477 disjoint 72-hour
windows of ETH/SOL/RAY against BTC, scored with an exact replica of
the harness engine. See `STRATEGY.md` for the full decision rules and
the evidence behind them.

## Layout

- `main.ts` — the bot (Node 22+, no imports, one file)
- `STRATEGY.md` — how the bot decides, in detail
- `LICENSE` — MIT
