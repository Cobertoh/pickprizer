// ===== PickHit engine v2 (NBA first) =====
// One model instead of layered corrections:
//   minutes projection  x  per-minute rate  ->  mean
//   minutes uncertainty + count noise (negative binomial, dispersion fitted on real games)  ->  P(over line)
//   one calibration step fitted on real outcomes (per pick type)
// Everything uses ONLY games before the one being predicted.
const E2 = (() => {
  const LN = Math.log;
  // log-gamma (Lanczos) for the negative binomial
  const G = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  function lgamma(x){ if (x < 0.5) return LN(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x); x -= 1; let a = 0.99999999999980993; const t = x + 7.5; for (let i = 0; i < 8; i++) a += G[i] / (x + i + 1); return 0.5 * LN(2 * Math.PI) + (x + 0.5) * LN(t) - t + LN(a); }
  // P(X <= k) for NB with mean mu and size r (var = mu + mu^2/r)
  function nbCdf(k, mu, r){
    if (k < 0) return 0; if (mu <= 1e-9) return 1;
    const p = r / (r + mu); let s = 0, lp = r * LN(p);   // pmf(0)
    let pmf = Math.exp(lp); s = pmf;
    for (let x = 1; x <= k; x++) { pmf *= (x - 1 + r) / x * (1 - p); s += pmf; if (s >= 1 - 1e-12) return 1; }
    return Math.min(1, s);
  }
  // Gauss-Hermite nodes/weights (probabilists', 9 points) for integrating over minutes
  const GH = [[-4.512745863399783, 2.23458440077466e-5], [-3.205429002856470, 0.002789141321231], [-2.076847978677830, 0.049916406765218], [-1.023255663789133, 0.244097502894939], [0, 0.406349206349206], [1.023255663789133, 0.244097502894939], [2.076847978677830, 0.049916406765218], [3.205429002856470, 0.002789141321231], [4.512745863399783, 2.23458440077466e-5]];
  const ew = (arr, hl) => { let s = 0, w = 0; arr.forEach((v, i) => { const k = Math.pow(0.5, i / hl); s += k * v; w += k; }); return w ? s / w : null; };
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((x, v) => x + (v - m) ** 2, 0) / Math.max(1, a.length - 1)); };

  // DISPERSION per stat (size r of the negative binomial at the per-game level, given minutes). Fitted on real games
  // by fitDispersion(); these are the starting values until a fit is stored.
  let DISP = {};
  const dispOf = stat => DISP[stat] ?? 12;

  // core projection from prior games (most recent first). opts: {full: 48, mAdj: minutes multiplier, rAdj: rate multiplier}
  function project(prior, f, minKey, opts = {}){
    const g = prior.filter(x => x[minKey] != null && x[minKey] >= 3 && f(x) != null).slice(0, 82);
    if (g.length < 8) return null;
    const mins = g.map(x => x[minKey]), vals = g.map(f);
    // minutes: recent-weighted (half-life 4 games) blended with the 20-game mean
    const m20 = mean(mins.slice(0, 20)), mE = ew(mins.slice(0, 20), 4);
    let mProj = (0.65 * mE + 0.35 * m20) * (opts.mAdj || 1);
    mProj = Math.min(opts.full || 48, Math.max(4, mProj));
    const resid = mins.slice(0, 20).map(m => m - m20), sdM = Math.max(3, sd(resid.length > 2 ? resid : [0, 3]));
    // per-minute rate: weighted (half-life 12 games), shrunk to the long-run rate with 150 pseudo-minutes
    let ws = 0, wm = 0; g.slice(0, 40).forEach((x, i) => { const k = Math.pow(0.5, i / 12); ws += k * f(x); wm += k * x[minKey]; });
    const longRate = vals.reduce((a, b) => a + b, 0) / mins.reduce((a, b) => a + b, 0);
    const rate = ((ws + 150 * longRate) / (wm + 150)) * (opts.rAdj || 1);
    return {mProj, sdM, rate, mu: mProj * rate, n: g.length, longRate};
  }
  // P(stat > line): integrate NB tail over minutes ~ Normal(mProj, sdM) truncated to [0, full]
  function pOver(pr, line, stat, full = 48){
    const r = dispOf(stat), k = Math.floor(line);   // over means X >= k+1 for x.5 lines, X > line for whole lines
    let s = 0, w = 0;
    for (const [z, wt] of GH) {
      const m = Math.min(full, Math.max(0, pr.mProj + pr.sdM * z)), mu = pr.rate * m;
      s += wt * (1 - nbCdf(k, mu, r)); w += wt;
    }
    return s / w;
  }
  function pUnder(pr, line, stat, full = 48){
    const r = dispOf(stat), k = Number.isInteger(line) ? line - 1 : Math.floor(line);
    let s = 0, w = 0;
    for (const [z, wt] of GH) { const m = Math.min(full, Math.max(0, pr.mProj + pr.sdM * z)); s += wt * nbCdf(k, pr.rate * m, r); w += wt; }
    return s / w;
  }
  // fit NB size per stat by maximizing likelihood of real outcomes given each projection (grid search)
  function fitDispersion(rows){   // rows: {stat, pr, actual}
    const by = {}; for (const r of rows) (by[r.stat] ||= []).push(r);
    const out = {};
    for (const [stat, xs] of Object.entries(by)) {
      if (xs.length < 80) continue;
      let best = null;
      for (const r of [1.5, 2, 3, 4, 6, 8, 12, 18, 30, 60, 200]) {
        let ll = 0;
        for (const x of xs) { const k = Math.round(x.actual); const pk = Math.max(1e-6, (nbCdf(k, x.pr.mu, r) - nbCdf(k - 1, x.pr.mu, r))); ll += Math.log(pk); }
        if (!best || ll > best.ll) best = {r, ll};
      }
      out[stat] = best.r;
    }
    return out;
  }
  // calibration: logistic on logit(p), per pick type, fitted by Newton's method
  let CAL = {};
  const logit = p => Math.log(p / (1 - p)), sig = z => 1 / (1 + Math.exp(-z));
  function fitCal(rows){   // rows: {type, p, hit}
    const out = {};
    for (const type of ["standard", "goblin", "demon"]) {
      const xs = rows.filter(r => r.type === type).map(r => ({x: logit(Math.min(0.98, Math.max(0.02, r.p))), y: r.hit}));
      if (xs.length < 150) continue;
      let a = 0, b = 1;
      for (let it = 0; it < 25; it++) {
        let ga = 0, gb = 0, haa = 0, hab = 0, hbb = 0;
        for (const {x, y} of xs) { const q = sig(a + b * x), w = q * (1 - q); ga += y - q; gb += (y - q) * x; haa += w; hab += w * x; hbb += w * x * x; }
        haa += 1e-6; hbb += 1e-6; const det = haa * hbb - hab * hab; a += (hbb * ga - hab * gb) / det; b += (haa * gb - hab * ga) / det;
      }
      out[type] = {a: +a.toFixed(4), b: +b.toFixed(4), n: xs.length};
    }
    return out;
  }
  const calibrate = (p, type) => { const c = CAL[type]; if (!c) return p; return sig(c.a + c.b * logit(Math.min(0.98, Math.max(0.02, p)))); };
  return {project, pOver, pUnder, fitDispersion, fitCal, calibrate, setDisp: d => { DISP = d; }, setCal: c => { CAL = c; }, get DISP(){ return DISP; }, get CAL(){ return CAL; }, nbCdf};
})();
