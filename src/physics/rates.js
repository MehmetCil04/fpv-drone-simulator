// Betaflight "Betaflight rates" formula. Returns deg/s for a stick value in [-1, 1].
export function bfRate(rc, rcRate, superRate, expo) {
  const abs = Math.abs(rc);
  if (expo) rc = rc * abs * abs * abs * expo + rc * (1 - expo);
  let r = rcRate;
  if (r > 2) r += (r - 2) * 14.54;
  let angleRate = 200 * r * rc;
  if (superRate) {
    const factor = 1 / Math.min(Math.max(1 - abs * superRate, 0.01), 1);
    angleRate *= factor;
  }
  return angleRate;
}

export function maxRate(rcRate, superRate, expo) {
  return Math.round(bfRate(1, rcRate, superRate, expo));
}
