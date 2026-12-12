/**
 * Dependency-free Natural Cubic Spline solver using the Thomas Algorithm in O(n) time.
 * Matches `scipy.interpolate.CubicSpline(x, y, bc_type="natural")` on [x_0, x_{n-1}],
 * with flat boundary clamping outside the known knot interval to avoid polynomial divergence.
 */
export class NaturalCubicSpline {
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly a: Float64Array;
  private readonly b: Float64Array;
  private readonly c: Float64Array;
  private readonly d: Float64Array;
  private readonly mode: 'constant' | 'linear' | 'cubic';

  constructor(xs: Float64Array, ys: Float64Array) {
    const n = xs.length;
    if (n === 0 || n !== ys.length) {
      throw new Error('CubicSpline erfordert mindestens einen gültigen Stützpunkt.');
    }

    for (let i = 1; i < n; i++) {
      if (xs[i] <= xs[i - 1]) {
        throw new Error('Stützpunkt-Zeitstempel müssen streng monoton steigend sein.');
      }
    }

    this.xs = xs;
    this.ys = ys;
    this.a = new Float64Array(n);
    this.b = new Float64Array(n);
    this.c = new Float64Array(n);
    this.d = new Float64Array(n);

    if (n === 1) {
      this.mode = 'constant';
      this.a[0] = ys[0];
      return;
    }

    if (n < 4) {
      this.mode = 'linear';
      for (let i = 0; i < n - 1; i++) {
        this.a[i] = ys[i];
        this.b[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
      }
      return;
    }

    this.mode = 'cubic';
    const segments = n - 1;
    const h = new Float64Array(segments);
    for (let i = 0; i < segments; i++) {
      h[i] = xs[i + 1] - xs[i];
    }

    // Tridiagonal system for interior second derivatives M[1 .. n-2]
    // Natural boundary conditions: M[0] = 0, M[n-1] = 0
    const m = n - 2;
    const sub = new Float64Array(m);
    const diag = new Float64Array(m);
    const sup = new Float64Array(m);
    const rhs = new Float64Array(m);

    for (let k = 0; k < m; k++) {
      const i = k + 1;
      sub[k] = k > 0 ? h[i - 1] : 0;
      diag[k] = 2 * (h[i - 1] + h[i]);
      sup[k] = k < m - 1 ? h[i] : 0;
      rhs[k] = 6 * ((ys[i + 1] - ys[i]) / h[i] - (ys[i] - ys[i - 1]) / h[i - 1]);
    }

    // Thomas Algorithm: Forward elimination in O(n)
    for (let k = 1; k < m; k++) {
      const w = sub[k] / diag[k - 1];
      diag[k] -= w * sup[k - 1];
      rhs[k] -= w * rhs[k - 1];
    }

    // Thomas Algorithm: Back substitution in O(n)
    const M = new Float64Array(n);
    M[m] = rhs[m - 1] / diag[m - 1];
    for (let k = m - 2; k >= 0; k--) {
      M[k + 1] = (rhs[k] - sup[k] * M[k + 2]) / diag[k];
    }

    // Compute polynomial coefficients for each segment [xs[i], xs[i+1]]
    for (let i = 0; i < segments; i++) {
      this.a[i] = ys[i];
      this.c[i] = M[i] / 2;
      this.d[i] = (M[i + 1] - M[i]) / (6 * h[i]);
      this.b[i] = (ys[i + 1] - ys[i]) / h[i] - (h[i] * (2 * M[i] + M[i + 1])) / 6;
    }
  }

  public evaluate(x: number): number {
    const n = this.xs.length;
    if (this.mode === 'constant' || x <= this.xs[0]) {
      return this.ys[0];
    }
    if (x >= this.xs[n - 1]) {
      return this.ys[n - 1];
    }

    const i = this.findSegment(x);
    const dx = x - this.xs[i];

    if (this.mode === 'linear') {
      return this.a[i] + this.b[i] * dx;
    }

    return this.a[i] + dx * (this.b[i] + dx * (this.c[i] + dx * this.d[i]));
  }

  private findSegment(x: number): number {
    let low = 0;
    let high = this.xs.length - 2;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (x < this.xs[mid]) {
        high = mid - 1;
      } else if (x >= this.xs[mid + 1]) {
        low = mid + 1;
      } else {
        return mid;
      }
    }
    return Math.max(0, Math.min(this.xs.length - 2, low));
  }
}

export function clampAndRoundBpm(
  rawBpm: number,
  minBpm = 30,
  maxBpm = 230
): { value: number; wasClamped: boolean } {
  const rounded = Math.round(rawBpm);
  if (rounded < minBpm) {
    return { value: minBpm, wasClamped: true };
  }
  if (rounded > maxBpm) {
    return { value: maxBpm, wasClamped: true };
  }
  return { value: rounded, wasClamped: false };
}
