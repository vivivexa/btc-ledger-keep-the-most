// BTC Ledger bot for make.fun harness btc-ledger/v1.
//
// Strategy in one paragraph: rank ETH, SOL and RAY by their 96-candle
// (24-hour) momentum against BTC and hold only the leader, and only
// when that momentum exceeds +3.5% with the 16-candle momentum not
// negative. The position is 85% of total holdings, topped up by 20%
// slices on fresh 48-candle highs while it is in profit. It exits on a
// trailing stop (4% behind the peak close, tightening to 1.8% once the
// gain passes +2.5%), on a 96-candle momentum collapse below -1.5%, on
// a 3.5% hard stop, or by rotating to another asset whose momentum
// leads by more than 2 points. An equity lock banks the result: once
// equity has peaked above 1.015 BTC, a fall of 0.8% from that peak
// flattens everything and ends trading, because the score is final BTC
// times one minus the worst drawdown and giving gains back costs
// twice. Late in the window rotation switches stop (step 235) and
// momentum exits stop (step 260), since a switch then has no time to
// earn back its 0.6% round-trip fees. If nothing has traded by step
// 250, the bot buys 20% of ETH and sells it two steps later, so the
// entry always carries a filled trade at minimal cost.
//
// Parameters were chosen by paired backtests over 477 disjoint 72-hour
// windows of ETH/SOL/RAY against BTC (2023-2026), scored exactly as
// the harness scores, against buy-and-hold and minimal-trade
// references; see STRATEGY.md.
//
// Accounting mirrors the harness exactly (BigInt pBTC, fills at the
// next candle's open, 0.3% fee as 9970/10000, equity marked at latest
// closes), so the bot's view of balances and pending orders matches
// the replay's. Signals use float64 closes derived from the integer
// prices; every decision is a pure function of the lines read so far,
// so two runs on the same candles answer identically.
//
// Protocol: one JSON candle per stdin line, one JSON decision per line
// out, flushed before the next line is read. A line it cannot parse is
// answered with a hold, keeping lockstep whatever arrives.

const STEP_MS = 15 * 60_000;
const PBTC = 1_000_000_000_000n;
const HOLD = '{"action":"hold"}\n';

// Strategy constants.
const MOM_N = 96; // ranking / trend momentum, candles (24h)
const ENTRY_GATE = 0.035; // leader momentum must exceed +3.5%
const FAST_N = 16;
const FAST_GATE = -0.002; // 16-candle momentum must not be below -0.2%
const PCT = 85;
const DON_N = 48; // breakout lookback for pyramid adds
const ADD_PCT = 20;
const MAX_ADDS = 2;
const ADD_MIN_UNREAL = 0.01;
const ADD_GAP = 8;
const MAX_EXPOSURE = 0.99;
const TRAIL = 0.04;
const LOCK_GAIN = 0.025;
const TRAIL_LOCK = 0.018;
const MOM_EXIT = -0.015;
const HARD_STOP = 0.035;
const SWITCH_MARGIN = 0.02;
const COOLDOWN = 4;
const LOCK_ARM = 1.015; // equity lock arms above this equity peak
const LOCK_TRAIL = 0.008; // ...and flattens 0.8% below the peak
const LATE_STEP = 235; // no rotation switches from here
const VERY_LATE_STEP = 260; // no momentum exits from here
const NO_ENTRY_AFTER = 284;
const GUARANTEE_STEP = 250;
const GUARANTEE_EXIT_AFTER = 2;

const value = (q: bigint, p: bigint): bigint => (q * p) / PBTC;
const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;

interface Pending {
  side: "buy" | "sell";
  amount: bigint;
  decidedT: number;
}

interface AssetState {
  closes: number[];
  qty: bigint;
  latest: bigint | null;
  pending: Pending | null;
  entryFill: number | null;
  peakClose: number;
  adds: number;
  lastAddStep: number;
}

class Bot {
  private btc: bigint = PBTC;
  private assets = new Map<string, AssetState>();
  private stepIdx = -1;
  private curT: number | null = null;
  private trades = 0;
  private eqPeak = 1.0;
  private locked = false;
  private cooldownUntil = -1;
  private guaranteeDone = false;
  private guaranteeStep = -1;

  private state(asset: string): AssetState {
    let s = this.assets.get(asset);
    if (!s) {
      s = { closes: [], qty: 0n, latest: null, pending: null, entryFill: null, peakClose: 0, adds: 0, lastAddStep: -99 };
      this.assets.set(asset, s);
    }
    return s;
  }

  private equity(): bigint {
    let e = this.btc;
    for (const s of this.assets.values()) {
      if (s.qty > 0n && s.latest !== null) e += value(s.qty, s.latest);
    }
    return e;
  }

  private resolvePending(s: AssetState, t: number, open: bigint): void {
    const p = s.pending;
    s.pending = null;
    if (!p || t !== p.decidedT + STEP_MS) return;
    if (p.side === "buy") {
      const q = (afterFee(p.amount) * PBTC) / open;
      if (q === 0n) return;
      this.btc -= p.amount;
      s.qty += q;
      this.trades += 1;
      if (s.entryFill === null) {
        s.entryFill = Number(open) / 1e12;
        s.peakClose = s.entryFill;
        s.adds = 0;
      }
    } else {
      const proceeds = afterFee(value(p.amount, open));
      s.qty -= p.amount;
      this.btc += proceeds;
      this.trades += 1;
      if (s.qty <= 0n) {
        s.qty = 0n;
        s.entryFill = null;
        s.adds = 0;
      }
    }
  }

  private buy(s: AssetState, t: number, pct: number, equity: bigint): string {
    const spend = (equity * BigInt(pct)) / 100n;
    let waiting = 0n;
    for (const a of this.assets.values()) {
      if (a.pending?.side === "buy") waiting += a.pending.amount;
    }
    if (spend <= 0n || spend > this.btc - waiting) return HOLD;
    s.pending = { side: "buy", amount: spend, decidedT: t };
    return `{"action":"buy","pct":${pct}}\n`;
  }

  private sellAll(s: AssetState, t: number): string {
    if (s.qty <= 0n) return HOLD;
    s.pending = { side: "sell", amount: s.qty, decidedT: t };
    return '{"action":"sell","pct":100}\n';
  }

  private mom(s: AssetState, n: number): number | null {
    const xs = s.closes;
    return xs.length > n ? xs[xs.length - 1] / xs[xs.length - 1 - n] - 1 : null;
  }

  decide(asset: string, t: number, open: bigint, close: bigint): string {
    if (t !== this.curT) {
      this.curT = t;
      this.stepIdx += 1;
    }
    const s = this.state(asset);
    this.resolvePending(s, t, open);
    s.latest = close;
    const c = Number(close) / 1e12;
    s.closes.push(c);
    const held = s.qty > 0n;
    if (held && c > s.peakClose) s.peakClose = c;

    const equity = this.equity();
    const eq = Number(equity) / 1e12;
    if (eq > this.eqPeak) this.eqPeak = eq;
    if (this.eqPeak > LOCK_ARM && eq < this.eqPeak * (1 - LOCK_TRAIL)) this.locked = true;

    if (this.locked) {
      if (held) return this.sellAll(s, t);
      return this.guarantee(asset, t, equity);
    }

    // Rank assets by 96-candle momentum (only assets with enough history).
    let top: string | null = null;
    let topMom = -Infinity;
    const moms = new Map<string, number>();
    for (const [a2, s2] of this.assets) {
      const m = this.mom(s2, MOM_N);
      if (m !== null) {
        moms.set(a2, m);
        if (m > topMom) {
          topMom = m;
          top = a2;
        }
      }
    }
    const myMom = moms.get(asset) ?? null;
    const momF = this.mom(s, FAST_N);
    const n = s.closes.length;
    const breakout = n > DON_N && c >= Math.max(...s.closes.slice(n - 1 - DON_N, n - 1));

    if (held) {
      const unreal = s.entryFill !== null ? c / s.entryFill - 1 : 0;
      const trail = unreal > LOCK_GAIN ? TRAIL_LOCK : TRAIL;
      let exit = false;
      if (c < s.peakClose * (1 - trail)) exit = true;
      else if (this.stepIdx < VERY_LATE_STEP && myMom !== null && myMom < MOM_EXIT) exit = true;
      else if (unreal < -HARD_STOP) exit = true;
      else if (
        this.stepIdx < LATE_STEP && top !== null && top !== asset && myMom !== null &&
        topMom > myMom + SWITCH_MARGIN
      ) exit = true;
      if (exit) {
        this.cooldownUntil = this.stepIdx + COOLDOWN;
        s.adds = 0;
        return this.sellAll(s, t);
      }
      // Guarantee position: sell it two steps after its buy decision.
      if (asset === "ETH" && this.guaranteeStep >= 0 && this.stepIdx >= this.guaranteeStep + GUARANTEE_EXIT_AFTER) {
        return this.sellAll(s, t);
      }
      if (
        breakout && top === asset && unreal > ADD_MIN_UNREAL && s.adds < MAX_ADDS &&
        this.stepIdx - s.lastAddStep >= ADD_GAP && this.stepIdx < NO_ENTRY_AFTER
      ) {
        const invested = equity > 0n ? 1 - Number(this.btc) / Number(equity) : 0;
        if (invested < MAX_EXPOSURE - 0.19) {
          s.adds += 1;
          s.lastAddStep = this.stepIdx;
          return this.buy(s, t, ADD_PCT, equity);
        }
      }
      return HOLD;
    }

    // Flat in this asset.
    if (asset !== top) return this.guarantee(asset, t, equity);
    if (this.stepIdx < this.cooldownUntil || this.stepIdx >= NO_ENTRY_AFTER) {
      return this.guarantee(asset, t, equity);
    }
    let anyHeld = false;
    for (const s2 of this.assets.values()) if (s2.qty > 0n) anyHeld = true;
    if (anyHeld) return this.guarantee(asset, t, equity);
    if (myMom === null || myMom < ENTRY_GATE) return this.guarantee(asset, t, equity);
    if (momF !== null && momF < FAST_GATE) return this.guarantee(asset, t, equity);
    return this.buy(s, t, PCT, equity);
  }

  private guarantee(asset: string, t: number, equity: bigint): string {
    if (
      asset === "ETH" && this.trades === 0 && !this.guaranteeDone &&
      this.stepIdx >= GUARANTEE_STEP && this.state("ETH").qty === 0n &&
      this.state("ETH").pending === null
    ) {
      const out = this.buy(this.state("ETH"), t, 20, equity);
      if (out !== HOLD) {
        this.guaranteeDone = true;
        this.guaranteeStep = this.stepIdx;
      }
      return out;
    }
    return HOLD;
  }
}

function parsePrice(x: unknown): bigint | null {
  if (typeof x !== "string" || x.length === 0 || x.length > 20) return null;
  for (let i = 0; i < x.length; i++) {
    const ch = x.charCodeAt(i);
    if (ch < 48 || ch > 57) return null;
  }
  return BigInt(x);
}

const bot = new Bot();

function answer(line: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return HOLD;
  const o = parsed as Record<string, unknown>;
  const asset = o.asset;
  const t = o.t;
  const open = parsePrice(o.open);
  const close = parsePrice(o.close);
  if (typeof asset !== "string" || typeof t !== "number" || !Number.isInteger(t) || open === null || close === null) {
    return HOLD;
  }
  return bot.decide(asset, t, open, close);
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(answer(line))) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}
