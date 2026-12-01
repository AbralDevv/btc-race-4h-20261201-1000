// SPDX-License-Identifier: MIT
// v2: exposure-targeting scalper for cbBTC 1-minute bars. Long only, one position.
// Lesson from v1 (dip-reversion lost 0/10): round trips of full size cost more than 1-minute edges earn.
// So: hold a core long (captures the window drift) and dither the exposure in minimum-size (100 USDC)
// steps with a short-trend overlay, because cost scales with notional while the trade count does not.
import { runBars } from './vendor/makefun-bars.ts';

const P = {
  base: 8,       // core exposure, in 100-USDC steps
  amp: 1,        // overlay amplitude, in steps
  fast: 5,       // EMA span (short)
  mid: 20,       // EMA span (medium)
  scale: 3,      // overlay saturation, bps of price between the two EMAs
  maxSteps: 10,
};

const STEP = 100_000_000n; // 100 USDC in raw units (6 decimals)
let eF = 0, eM = 0, n = 0;

await runBars({
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === 'CBBTC');
    if (bar === undefined) return [];
    const c = Number(bar.c);
    if (n === 0) { eF = eM = c; }
    n++;
    eF += (2 / (P.fast + 1)) * (c - eF);
    eM += (2 / (P.mid + 1)) * (c - eM);
    if (state.warmingUp || n < 10) return [];

    const z = ((eF - eM) / c) * 1e4 / P.scale;
    const overlay = Math.max(-P.amp, Math.min(P.amp, Math.round(z * P.amp)));
    const target = Math.max(0, Math.min(P.maxSteps, P.base + overlay));

    const held = state.positions.get('CBBTC');
    const heldQty = held === undefined ? 0n : held.qty;
    const value = state.value('CBBTC', heldQty);
    const haveSteps = Math.round(Number(value) / Number(STEP));
    const delta = target - haveSteps;
    if (delta === 0) return [];
    if (delta > 0) {
      let amt = BigInt(delta) * STEP;
      if (amt > state.cash) amt = state.cash;
      if (amt < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      return [{ side: 'buy', symbol: 'CBBTC', notional_quote_units: amt, max_slippage_bps: 150 }];
    }
    if (heldQty > 0n && value > 0n) {
      // sell whole steps; pad 2 USDC so the fill clears the 100 USDC minimum after impact
      const sellValue = BigInt(-delta) * STEP + 2_000_000n;
      const qty = target === 0 || sellValue >= value ? heldQty : (heldQty * sellValue) / value;
      return qty > 0n ? [{ side: 'sell', symbol: 'CBBTC', qty, max_slippage_bps: 150 }] : [];
    }
    return [];
  },
});
