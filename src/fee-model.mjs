/**
 * Pure fee/friction model for EcoCoach paper-trading research.
 *
 * Rates are decimals (0.005 = 0.5%). Each rate is one proportional charge
 * applied sequentially to the remaining notional.
 * No network, account, credential, or order access exists in this module.
 */

function validateRate(rate, label = "rate") {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate >= 1) {
    throw new RangeError(`${label} must be a finite number in [0, 1).`);
  }
}

function validateRates(rates) {
  if (!Array.isArray(rates)) {
    throw new TypeError("costRates must be an array of decimal rates.");
  }
  rates.forEach((rate, index) => validateRate(rate, `costRates[${index}]`));
}

export function remainingNotionalFactor(costRates) {
  validateRates(costRates);
  return costRates.reduce((factor, rate) => factor * (1 - rate), 1);
}

/**
 * Minimum gross relative-price move required to break even after all charges.
 * targetNetReturn is an optional desired net return after charges.
 */
export function requiredGrossReturn(costRates, targetNetReturn = 0) {
  validateRate(targetNetReturn, "targetNetReturn");
  const factor = remainingNotionalFactor(costRates);
  return (1 + targetNetReturn) / factor - 1;
}

/** Net return after applying the gross move and sequential proportional costs. */
export function netReturnAfterCosts(grossReturn, costRates) {
  if (typeof grossReturn !== "number" || !Number.isFinite(grossReturn) || grossReturn <= -1) {
    throw new RangeError("grossReturn must be a finite number greater than -1.");
  }
  return (1 + grossReturn) * remainingNotionalFactor(costRates) - 1;
}

/**
 * Assess a hypothetical paper-trade signal. This function never places orders.
 * costRates should include every fee on every leg plus estimated spread/slippage.
 */
export function evaluatePaperSignal({
  expectedGrossReturn,
  costRates,
  minimumNetReturn = 0
}) {
  validateRate(minimumNetReturn, "minimumNetReturn");
  const required = requiredGrossReturn(costRates, minimumNetReturn);
  const expectedNet = netReturnAfterCosts(expectedGrossReturn, costRates);

  return Object.freeze({
    requiredGrossReturn: required,
    expectedNetReturn: expectedNet,
    minimumNetReturn,
    eligible: expectedGrossReturn > required
  });
}
