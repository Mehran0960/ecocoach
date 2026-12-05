/**
 * Offline mean-reversion rotation backtest for EcoCoach pair markets.
 * Uses aligned daily closes and a fixed, current top-of-book fee/spread proxy.
 * No networking, credentials, wallet access, or order placement.
 */

function finitePositive(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
}

function normalizeCandles(candles, label) {
  if (!Array.isArray(candles)) throw new TypeError(`${label} must be an array.`);
  const map = new Map();
  for (const candle of candles) {
    const timestamp = String(candle.timestamp ?? "");
    const close = Number(candle.close);
    if (!timestamp || !Number.isFinite(close) || close <= 0) continue;
    map.set(timestamp, { timestamp, close });
  }
  return [...map.values()].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

export function estimateOneWaySwapCost({
  assetAOrderBook,
  assetBOrderBook,
  feeA = 0.005,
  feeB = 0.005
}) {
  for (const [label, fee] of [["feeA", feeA], ["feeB", feeB]]) {
    if (!Number.isFinite(fee) || fee < 0 || fee >= 1) {
      throw new RangeError(`${label} must be in [0, 1).`);
    }
  }

  const aBid = Number(assetAOrderBook?.bestBid);
  const aAsk = Number(assetAOrderBook?.bestAsk);
  const bBid = Number(assetBOrderBook?.bestBid);
  const bAsk = Number(assetBOrderBook?.bestAsk);
  finitePositive(aBid, "assetAOrderBook.bestBid");
  finitePositive(aAsk, "assetAOrderBook.bestAsk");
  finitePositive(bBid, "assetBOrderBook.bestBid");
  finitePositive(bAsk, "assetBOrderBook.bestAsk");
  if (aBid > aAsk || bBid > bAsk) throw new RangeError("Order book bid must not exceed ask.");

  const aMid = (aBid + aAsk) / 2;
  const bMid = (bBid + bAsk) / 2;
  const executionFactor =
    (aBid / aMid) *
    (bMid / bAsk) *
    (1 - feeA) *
    (1 - feeB);

  return 1 - executionFactor;
}

function maxDrawdown(curve) {
  let peak = -Infinity;
  let max = 0;
  for (const value of curve) {
    peak = Math.max(peak, value);
    if (peak > 0) max = Math.max(max, 1 - value / peak);
  }
  return max;
}

export function backtestMeanReversionRotation({
  candlesA,
  candlesB,
  swapCost,
  lookback = 20,
  zThreshold = 1.5
}) {
  if (!Number.isFinite(swapCost) || swapCost < 0 || swapCost >= 1) {
    throw new RangeError("swapCost must be in [0, 1).");
  }
  if (!Number.isInteger(lookback) || lookback < 5) {
    throw new RangeError("lookback must be an integer of at least 5.");
  }
  if (!Number.isFinite(zThreshold) || zThreshold <= 0) {
    throw new RangeError("zThreshold must be positive.");
  }

  const a = normalizeCandles(candlesA, "candlesA");
  const b = normalizeCandles(candlesB, "candlesB");
  const bByTime = new Map(b.map(candle => [candle.timestamp, candle.close]));
  const aligned = a
    .filter(candle => bByTime.has(candle.timestamp))
    .map(candle => ({
      timestamp: candle.timestamp,
      a: candle.close,
      b: bByTime.get(candle.timestamp)
    }));

  if (aligned.length <= lookback + 2) {
    return {
      status: "insufficient_history",
      candleCount: aligned.length,
      requiredCount: lookback + 3
    };
  }

  const ratios = aligned.map(row => Math.log(row.a / row.b));
  let holding = "A";
  let equity = 1;
  let switches = 0;
  const curve = [1];

  for (let i = 1; i < aligned.length; i++) {
    // Apply the prior close-to-current close return before making the current-close decision.
    const previousPrice = holding === "A" ? aligned[i - 1].a : aligned[i - 1].b;
    const currentPrice = holding === "A" ? aligned[i].a : aligned[i].b;
    equity *= currentPrice / previousPrice;

    if (i >= lookback) {
      const sample = ratios.slice(i - lookback, i);
      const mean = sample.reduce((sum, value) => sum + value, 0) / sample.length;
      const variance = sample.reduce((sum, value) => sum + (value - mean) ** 2, 0) / sample.length;
      const sd = Math.sqrt(variance);
      if (sd > 1e-12) {
        const z = (ratios[i] - mean) / sd;
        const desired = z > zThreshold ? "B" : z < -zThreshold ? "A" : holding;
        if (desired !== holding) {
          equity *= 1 - swapCost;
          switches++;
          holding = desired;
        }
      }
    }

    curve.push(equity);
  }

  const first = aligned[0];
  const last = aligned[aligned.length - 1];
  const buyHoldA = last.a / first.a;
  const buyHoldB = last.b / first.b;

  return {
    status: "ok",
    candleCount: aligned.length,
    start: first.timestamp,
    end: last.timestamp,
    lookback,
    zThreshold,
    oneWaySwapCost: swapCost,
    switches,
    finalHolding: holding,
    strategyReturn: equity - 1,
    buyHoldAReturn: buyHoldA - 1,
    buyHoldBReturn: buyHoldB - 1,
    strategyMaxDrawdown: maxDrawdown(curve),
    buyHoldAMaxDrawdown: maxDrawdown(aligned.map(row => row.a / first.a)),
    buyHoldBMaxDrawdown: maxDrawdown(aligned.map(row => row.b / first.b))
  };
}
