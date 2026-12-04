# Strategy — 24h-momentum rotation with an equity lock

## What decides the prize

Final BTC × (1 − worst drawdown) over 288 fifteen-minute candles of
ETH, SOL and RAY quoted in BTC, with at least one filled trade. The
bot is long-only against BTC, pays 0.3% per trade, and must trade at
least 20% of total holdings per order, filling at the next candle's
open. Two consequences drive the design:

1. Giving back gains costs twice: a fall from the equity peak both
   lowers the final BTC and deepens the drawdown multiplier. Locking
   in a gain is worth more than squeezing the last part of a move.
2. Most 72-hour windows see alts lose to BTC. A bot that trades every
   wiggle bleeds fees and drawdown; the default state must be BTC,
   with exposure taken only on strong, confirmed relative strength.

## Decision rules

State is tracked exactly as the harness tracks it (BigInt pBTC,
pending orders fill at the next candle's open, equity marked at the
latest closes), so sizing and exits use the replay's own numbers.

**Ranking.** Each asset's 96-candle (24h) momentum against BTC,
`close / close[-96] − 1`. The leader is the highest. Before 97
candles exist there is no ranking and no entry: the first day is
observation only.

**Entry.** When flat everywhere and the line's asset is the leader:
buy 85% of total holdings if its 96-candle momentum exceeds +3.5%
and its 16-candle momentum is above −0.2%. One position at a time.

**Pyramid.** While holding the leader in profit above +1%, a fresh
48-candle high adds a 20% slice (at most two adds, at least eight
steps apart, exposure capped at 99%).

**Exits** (whole position, in this order):

- Trailing stop: close below the peak close since entry by 4%, or by
  1.8% once the unrealised gain exceeds +2.5%.
- Momentum collapse: 96-candle momentum below −1.5% (disabled from
  step 260, when riding to the end is cheaper than paying to leave).
- Hard stop: unrealised loss beyond −3.5%.
- Rotation: another asset's momentum leads the held asset's by more
  than 2 points (disabled from step 235; a late switch cannot earn
  back its 0.6% round-trip fees).

After an exit, entries pause for four steps.

**Equity lock.** Once equity (BTC plus positions at latest closes)
has peaked above 1.015 BTC, a fall of 0.8% from that peak sells
everything and ends trading for the window. The score already earned
is banked instead of being handed back to the drawdown multiplier.

**Guaranteed trade.** If no trade has filled by step 250, buy 20% of
ETH and sell it two steps later: a filled trade at a cost of roughly
0.12% of equity in fees plus two candles of ETH exposure, instead of
ranking below every entry that traded.

**Endgame.** No new entries from step 284 (an order on the last step
never fills, and one just before it only buys liquidation fees).

## How the parameters were chosen

An exact integer replica of the harness engine was validated against
the official local grader (identical score to the pBTC on the
practice window). Candidates were compared pairwise on 477 disjoint
72-hour windows of Binance ETH/SOL/RAY against BTC from 2023–2026,
split into strong-up (basket above +4%), mild-up and down regimes,
against buy-and-hold and minimal-trade references and a field-top
proxy (the best of seven diverse reference strategies per window).

Findings that shaped the final parameters:

- Trend-following variants that trade frequently scored a median of
  about 0.959 across windows; the minimal one-round-trip reference
  scored 0.998. Selectivity, not activity, is what survives: raising
  the entry gate to +3.5% of 24h momentum and holding a single
  leader lifted the median to about 0.984 and the down-regime median
  to about 0.995.
- The equity lock was the largest single improvement: it raised the
  share of windows beating the field-top proxy from about 6% to
  about 12–17% across variants, by converting open gains into banked
  score before reversals deepened the drawdown.
- Late-window rotation switches were a measurable leak (each costs
  0.6% in fees plus adverse selection at local highs); disabling
  switches from step 235 and momentum exits from step 260 improved
  every regime.
- The final configuration beats the field-top proxy in about 12% of
  all windows and about 17% of 2026 windows, and clears
  regime-specific top-3 plausibility thresholds (≥1.03 in strong-up,
  ≥1.01 in mild-up, ≥0.995 in down windows) in about 31% of windows
  overall. On the practice window it scores 0.9810 with four trades:
  the practice rally ignited late, after this bot's 24h gate had
  already spent its one early position, which is the known cost of
  the selectivity that protects the other regimes.
