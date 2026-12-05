import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateOneWaySwapCost,
  backtestMeanReversionRotation
} from "../src/swap-backtest.mjs";

test("one-way swap cost includes bid/ask friction and two trading fees", () => {
  const cost = estimateOneWaySwapCost({
    assetAOrderBook: { bestBid: 99, bestAsk: 101 },
    assetBOrderBook: { bestBid: 49, bestAsk: 51 },
    feeA: 0.005,
    feeB: 0.005
  });
  assert.ok(cost > 0.038);
  assert.ok(cost < 0.041);
});

test("rejects invalid or one-sided order books", () => {
  assert.throws(() => estimateOneWaySwapCost({
    assetAOrderBook: { bestBid: 0, bestAsk: 10 },
    assetBOrderBook: { bestBid: 1, bestAsk: 2 }
  }), RangeError);
});

test("mean-reversion backtest aligns candles and returns benchmark metrics", () => {
  const a = [];
  const b = [];
  for (let i = 0; i < 50; i++) {
    const ratio = i < 25 ? 2 : 2 + (i - 25) * 0.04;
    const date = new Date(Date.UTC(2026, 0, i + 1)).toISOString();
    a.push({ timestamp: date, close: ratio * 100 });
    b.push({ timestamp: date, close: 100 });
  }
  const result = backtestMeanReversionRotation({
    candlesA: a,
    candlesB: b,
    swapCost: 0.01,
    lookback: 10,
    zThreshold: 1.2
  });
  assert.equal(result.status, "ok");
  assert.equal(result.candleCount, 50);
  assert.ok(Number.isFinite(result.strategyReturn));
  assert.ok(result.switches >= 0);
});

test("returns a clean insufficient-history result", () => {
  const candles = Array.from({ length: 8 }, (_, i) => ({
    timestamp: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
    close: 100 + i
  }));
  const result = backtestMeanReversionRotation({
    candlesA: candles,
    candlesB: candles,
    swapCost: 0.01,
    lookback: 10
  });
  assert.equal(result.status, "insufficient_history");
});

test("rejects malformed configuration", () => {
  assert.throws(() => backtestMeanReversionRotation({
    candlesA: [], candlesB: [], swapCost: -0.01
  }), RangeError);
});
