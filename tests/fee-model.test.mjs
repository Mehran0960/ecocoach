import test from "node:test";
import assert from "node:assert/strict";
import {
  remainingNotionalFactor,
  requiredGrossReturn,
  netReturnAfterCosts,
  evaluatePaperSignal
} from "../src/fee-model.mjs";

test("four 0.5% fees produce about 1.985% notional friction", () => {
  const factor = remainingNotionalFactor([0.005, 0.005, 0.005, 0.005]);
  assert.ok(Math.abs(factor - 0.980149500625) < 1e-12);
  assert.ok(Math.abs((1 - factor) - 0.019850499375) < 1e-12);
});

test("four 0.5% fees require about 2.0253% gross movement to break even", () => {
  const result = requiredGrossReturn([0.005, 0.005, 0.005, 0.005]);
  assert.ok(Math.abs(result - 0.020252522051321886) < 1e-12);
});

test("a full cycle using two 1% copper fees and two 0.5% fees", () => {
  const result = requiredGrossReturn([0.01, 0.005, 0.01, 0.005]);
  assert.ok(Math.abs(result - 0.030584127276665596) < 1e-12);
});

test("net return includes fees and spread/slippage charges supplied by caller", () => {
  const result = netReturnAfterCosts(0.03, [0.005, 0.005, 0.001]);
  assert.ok(result < 0.03);
  assert.ok(result > 0);
});

test("paper signal only passes when it clears costs plus safety margin", () => {
  const result = evaluatePaperSignal({
    expectedGrossReturn: 0.03,
    costRates: [0.005, 0.005, 0.005, 0.005],
    minimumNetReturn: 0.005
  });
  assert.equal(result.eligible, true);
  assert.ok(result.expectedNetReturn > 0.005);
});

test("invalid cost rates are rejected", () => {
  assert.throws(() => remainingNotionalFactor([0.5, -0.01]), RangeError);
  assert.throws(() => remainingNotionalFactor("0.5%"), TypeError);
});
