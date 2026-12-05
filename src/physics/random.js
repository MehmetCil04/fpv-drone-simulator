// Small seeded random helpers so physics runs are repeatable.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Standard normal sample (Box-Muller).
export function gauss(r) {
  const u = Math.max(r(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

// Unit-variance Ornstein-Uhlenbeck step: low-pass filtered noise with time
// constant tau (s). Returns the new value.
export function ouStep(x, tau, dt, r) {
  const a = Math.exp(-dt / tau);
  return x * a + Math.sqrt(1 - a * a) * gauss(r);
}
