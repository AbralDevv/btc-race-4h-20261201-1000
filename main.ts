// SPDX-License-Identifier: MIT
// Dip-reversion scalper for cbBTC 1-minute bars. Long only, one position.
// Entry: close stretched below a fast EMA by Z_ENTRY ATR-units while the slow EMA is not falling hard.
// Exit: take-profit / stop in ATR units, time stop, or reversion to the EMA.
import { runBars } from './vendor/makefun-bars.ts';

const P = {
  fast: 20,        // EMA span for the "fair" level
  slow: 120,       // EMA span for the trend filter
  atrN: 30,        // ATR span (in bps of price)
  zEntry: 2.0,     // dip depth in ATR units
  tp: 1.6,         // take profit in ATR units above entry
  stop: 2.6,       // stop in ATR units below entry
  maxHold: 25,     // bars
  slopeMin: -6,    // min slow-EMA slope (bps over 30 bars)
  minAtr: 3,       // skip dead markets (bps)
  cooldown: 3,     // bars after exit
  stake: 0.9,      // fraction of equity
};

let emaF = 0, emaS = 0, atr = 0, prev = 0, n = 0;
const slowHist: number[] = [];
let entryPx = 0, entryAtr = 0, heldBars = 0, cool = 0;

await runBars({
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === 'CBBTC');
    if (bar === undefined) return [];
    const c = Number(bar.c);
    n++;
    if (n === 1) { emaF = emaS = c; prev = c; }
    const aF = 2 / (P.fast + 1), aS = 2 / (P.slow + 1), aA = 2 / (P.atrN + 1);
    const move = Math.abs(c - prev) / prev * 1e4;
    atr = n === 1 ? move : atr + aA * (move - atr);
    emaF += aF * (c - emaF);
    emaS += aS * (c - emaS);
    prev = c;
    slowHist.push(emaS);
    if (state.warmingUp || n < P.slow) return [];
    // ATR of 1-bar moves scaled to multi-bar horizon (sqrt(8) ~ typical hold)
    const unit = Math.max(atr, P.minAtr) * Math.sqrt(8);
    const held = state.positions.get('CBBTC');
    if (held !== undefined && held.qty > 0n) {
      heldBars++;
      const pnl = (c - entryPx) / entryPx * 1e4;
      const done = pnl >= P.tp * entryAtr || pnl <= -P.stop * entryAtr || heldBars >= P.maxHold || c >= emaF;
      if (done) { cool = P.cooldown; return [{ side: 'sell', symbol: 'CBBTC', qty: held.qty, max_slippage_bps: 200 }]; }
      return [];
    }
    if (cool > 0) { cool--; return []; }
    const dev = (emaF - c) / c * 1e4;
    const slope = slowHist.length > 30 ? (emaS - slowHist[slowHist.length - 31]) / emaS * 1e4 : 0;
    if (atr < P.minAtr || dev < P.zEntry * unit || slope < P.slopeMin) return [];
    let amt = BigInt(Math.floor(Number(state.equity) * P.stake));
    if (amt > state.cash) amt = state.cash;
    // depth-adaptive: shrink while impact exceeds 20 bps
    for (let i = 0; i < 6; i++) {
      const imp = state.impactBps('CBBTC', amt);
      if (imp === null || imp <= 20n) break;
      amt = (amt * 3n) / 4n;
    }
    if (amt < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    entryPx = c; entryAtr = unit; heldBars = 0;
    return [{ side: 'buy', symbol: 'CBBTC', notional_quote_units: amt, max_slippage_bps: 200 }];
  },
});
