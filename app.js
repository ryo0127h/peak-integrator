"use strict";
const SAMPLE_NAME = "XRD.txt";
const SAMPLE_TEXT = "__SAMPLE__";

const $ = id => document.getElementById(id);
const AG = 4 * Math.LN2, KG = Math.sqrt(Math.PI / (4 * Math.LN2));
const PALETTE = ["#3b82c4", "#e08a2e", "#4f9d5d", "#c4504f", "#8a6cc4", "#8c6d4f", "#d277b4", "#7f8c8d", "#b5b23a", "#3bb2bf", "#2f5f9e", "#c46f2e"];
// axis: null until the user defines it → { name, unit, kind: "num" | "cat", points: [{ id, label, v }] }; each spectrum points at one via sp.pt
const S = { specs: [], activeId: null, view: "spec", nextSpecId: 1, nextPeakId: 1, nextPtId: 1, fitting: false, axis: null,
  sel: new Set(), lineKeys: new Set(), lastGroups: [],
  figs: [], nextFigId: 1,
  gref: { on: false, pos: NaN, tol: 0.3, name: "", add: true } }; // the reference peak common to every file

/* ---------- parsing ---------- */
function decode(buf) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { return new TextDecoder("shift_jis").decode(buf); }
}
const isNum = s => s !== "" && s != null && Number.isFinite(Number(s));
function parseMeta(text) {
  const meta = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    let m = line.match(/^\*([\w-]+)\s+"(.*)"$/);
    if (m) { meta[m[1]] = m[2]; continue; }
    m = raw.match(/^([^\t]+)\t(.+)$/);
    if (m && !isNum(m[1].trim())) meta[m[1].trim()] = m[2].trim();
  }
  return meta;
}
function parseTable(lines) {
  let delim = null;
  for (const l of lines) {
    const t = l.trim();
    if (!/^["']?[-+]?\.?\d/.test(t)) continue;
    delim = t.includes("\t") ? "\t" : t.includes(",") ? "," : t.includes(";") ? ";" : "ws";
    break;
  }
  if (!delim) return null;
  const split = t => (delim === "ws" ? t.split(/\s+/) : t.split(delim)).map(f => f.trim().replace(/^["']|["']$/g, "").trim());
  const rows = [];
  let header = null, lastText = null;
  for (const l of lines) {
    const t = l.trim();
    if (!t) continue;
    const f = split(t);
    while (f.length && f[f.length - 1] === "") f.pop();
    if (f.length >= 2 && isNum(f[0]) && isNum(f[1])) {
      if (!rows.length) header = lastText;
      rows.push(f.map(v => (isNum(v) ? +v : NaN)));
    } else if (!rows.length) lastText = f;
  }
  if (rows.length < 5) return null;
  const freq = {};
  rows.forEach(r => { freq[r.length] = (freq[r.length] || 0) + 1; });
  const ncols = +Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0];
  const keep = rows.filter(r => r.length >= ncols);
  const cols = Array.from({ length: ncols }, (_, j) => Float64Array.from(keep, r => r[j]));
  const colNames = header && header.length >= ncols ? header.slice(0, ncols).map((h, j) => h || `列 ${j + 1}`) : cols.map((_, j) => (j ? `列 ${j + 1}` : "x"));
  return { cols, colNames };
}
// returns one entry per spectrum (a .ras file can hold several scans)
function parseFile(name, text) {
  const out = [];
  if (/\*RAS_/.test(text)) {
    const blocks = text.split(/\*RAS_DATA_START/).filter(b => /\*RAS_INT_START/.test(b));
    blocks.forEach((b, k) => {
      const meta = parseMeta(b), t = parseTable(b.split(/\r?\n/).filter(l => !l.trim().startsWith("*")));
      if (!t) return;
      out.push({ name: blocks.length > 1 ? `${name} [${k + 1}]` : name, kind: "xrd", meta, cols: t.cols.slice(0, 2), colNames: ["2θ", "強度"] });
    });
    return out;
  }
  const meta = parseMeta(text), t = parseTable(text.split(/\r?\n/));
  if (!t) return out;
  const head = [...t.colNames, ...Object.keys(meta), ...Object.values(meta)].join(" ");
  let kind = "generic";
  if (/1\/CM|cm-1|cm⁻¹|cm\^-1|wavenumber|INFRARED|波数/i.test(head)) kind = "ir";
  else if (/2θ|2theta|2-theta|two.?theta|angle|角度/i.test(head)) kind = "xrd";
  out.push({ name, kind, meta, cols: t.cols, colNames: t.colNames });
  return out;
}
function metaLine(sp) {
  const m = sp.meta, first = s => (s || "").split("|")[0];
  if (sp.kind === "xrd" && m.HW_XG_TARGET_NAME) {
    const parts = [first(m.HW_GONIOMETER_NAME), `${m.HW_XG_TARGET_NAME} Kα1 λ = ${m.HW_XG_WAVE_LENGTH_ALPHA1} Å`,
      m.MEAS_SCAN_STEP && `${+m.MEAS_SCAN_STEP}° step`, m.MEAS_SCAN_SPEED && `${+m.MEAS_SCAN_SPEED}°/min`];
    return "XRD · " + parts.filter(Boolean).join(" · ");
  }
  if (sp.kind === "ir" && m["機種名"]) {
    const parts = [m["機種名"], m["付属品名"], m["分解"] && `分解 ${m["分解"]}`, m["積算回数"] && `積算 ${m["積算回数"]} 回`, m.YUNITS];
    return "IR · " + parts.filter(Boolean).join(" · ");
  }
  const label = { xrd: "XRD", ir: "IR", generic: "表形式" }[sp.kind];
  return `${label} · ${sp.cols.length} 列` + (sp.cols.length > 2 ? ` · y = ${sp.colNames[sp.ycol]}` : "");
}

/* ---------- numerics ---------- */
function solvePenta(a0, a1, a2, b) { // symmetric pentadiagonal LDLᵀ
  const n = a0.length, d = new Float64Array(n), l1 = new Float64Array(n), l2 = new Float64Array(n), z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (i >= 2) l2[i] = a2[i - 2] / d[i - 2];
    if (i >= 1) l1[i] = (a1[i - 1] - (i >= 2 ? l2[i] * l1[i - 1] * d[i - 2] : 0)) / d[i - 1];
    d[i] = a0[i] - (i >= 1 ? l1[i] * l1[i] * d[i - 1] : 0) - (i >= 2 ? l2[i] * l2[i] * d[i - 2] : 0);
  }
  for (let i = 0; i < n; i++) z[i] = b[i] - (i >= 1 ? l1[i] * z[i - 1] : 0) - (i >= 2 ? l2[i] * z[i - 2] : 0);
  for (let i = 0; i < n; i++) z[i] /= d[i];
  for (let i = n - 1; i >= 0; i--) z[i] -= (i + 1 < n ? l1[i + 1] * z[i + 1] : 0) + (i + 2 < n ? l2[i + 2] * z[i + 2] : 0);
  return z;
}
function als(y, lam, p, niter = 10) { // Eilers & Boelens asymmetric least squares
  const n = y.length;
  if (n < 5) return new Float64Array(n);
  const a0 = new Float64Array(n), a1 = new Float64Array(n - 1), a2 = new Float64Array(n - 2);
  for (let k = 0; k < n - 2; k++) { a0[k] += 1; a0[k + 1] += 4; a0[k + 2] += 1; a1[k] -= 2; a1[k + 1] -= 2; a2[k] += 1; }
  for (let i = 0; i < n; i++) a0[i] *= lam;
  for (let i = 0; i < n - 1; i++) a1[i] *= lam;
  for (let i = 0; i < n - 2; i++) a2[i] *= lam;
  const w = new Float64Array(n).fill(1);
  let z = null;
  for (let it = 0; it < niter; it++) {
    const A0 = new Float64Array(n), b = new Float64Array(n);
    for (let i = 0; i < n; i++) { A0[i] = a0[i] + w[i]; b[i] = w[i] * y[i]; }
    z = solvePenta(A0, a1, a2, b);
    for (let i = 0; i < n; i++) w[i] = y[i] > z[i] ? p : 1 - p;
  }
  return z;
}
function chol(A, P) {
  const L = new Float64Array(P * P);
  for (let i = 0; i < P; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * P + j];
    for (let k = 0; k < j; k++) s -= L[i * P + k] * L[j * P + k];
    if (i === j) { if (!(s > 0)) return null; L[i * P + i] = Math.sqrt(s); }
    else L[i * P + j] = s / L[j * P + j];
  }
  return L;
}
function cholSolve(L, b, P) {
  const y = new Float64Array(P);
  for (let i = 0; i < P; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * P + k] * y[k]; y[i] = s / L[i * P + i]; }
  for (let i = P - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < P; k++) s -= L[k * P + i] * y[k]; y[i] = s / L[i * P + i]; }
  return y;
}
const lowerBound = (x, v) => { let lo = 0, hi = x.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x[m] < v) lo = m + 1; else hi = m; } return lo; };
function trapz(x, y) { let s = 0; for (let i = 1; i < x.length; i++) s += (x[i] - x[i - 1]) * (y[i] + y[i - 1]) / 2; return s; }
function smooth(y) { // 5-point Savitzky–Golay (quadratic)
  const n = y.length, o = Float64Array.from(y);
  for (let i = 2; i < n - 2; i++) o[i] = (-3 * y[i - 2] + 12 * y[i - 1] + 17 * y[i] + 12 * y[i + 1] - 3 * y[i + 2]) / 35;
  return o;
}
function arrMax(a) { let m = -Infinity; for (const v of a) if (v > m) m = v; return m; }
function arrMin(a) { let m = Infinity; for (const v of a) if (v < m) m = v; return m; }

/* ---------- peak shapes ---------- */
function pv(x, h, c, w, eta) {
  const u = (x - c) / w;
  return h * (eta / (1 + 4 * u * u) + (1 - eta) * Math.exp(-AG * u * u));
}
function peakArea(h, w, eta) { return h * w * (eta * Math.PI / 2 + (1 - eta) * KG); }
function areaGrad(model, h, w, eta) { // d(area)/d(h, c, w[, eta])
  const A = peakArea(h, w, eta), g = [A / h, 0, A / w];
  if (model === "pvoigt") g.push(h * w * (Math.PI / 2 - KG));
  return g;
}

/* ---------- per-file working data ---------- */
function defaultSt(kind, x) {
  const d = { xrd: { lam: 5, maxw: 0.6, revx: false }, ir: { lam: 8, maxw: 60, revx: true }, generic: { lam: 6, maxw: NaN, revx: false } }[kind];
  let lo = x[0], hi = x[x.length - 1];
  if (kind === "ir") { lo = Math.max(lo, 600); hi = Math.min(hi, 1800); }
  return { xmin: +lo.toPrecision(6), xmax: +hi.toPrecision(6), invert: false, bl: "als", lam: d.lam, p: 0.01, model: "pvoigt", prom: 5, maxw: d.maxw, revx: d.revx };
}
function working(st, sp) {
  const lo = Number.isFinite(st.xmin) ? st.xmin : -Infinity, hi = Number.isFinite(st.xmax) ? st.xmax : Infinity;
  const a = Math.min(lo, hi), b = Math.max(lo, hi), x = [], y = [];
  for (let i = 0; i < sp.x.length; i++) {
    const xv = sp.x[i], yv = sp.y[i];
    if (xv >= a && xv <= b && Number.isFinite(yv)) { x.push(xv); y.push(st.invert ? -yv : yv); }
  }
  return { x: Float64Array.from(x), y: Float64Array.from(y) };
}
function edgeLine(x, y) {
  const n = x.length, k = Math.max(3, Math.floor(n / 50));
  let x0 = 0, y0 = 0, x1 = 0, y1 = 0;
  for (let i = 0; i < k; i++) { x0 += x[i]; y0 += y[i]; x1 += x[n - 1 - i]; y1 += y[n - 1 - i]; }
  x0 /= k; y0 /= k; x1 /= k; y1 /= k;
  return Float64Array.from(x, xv => y0 + (y1 - y0) * (xv - x0) / (x1 - x0));
}
function prelim(x, y, st) { // pre: subtracted before fitting; guess: baseline for detection & preview
  const n = x.length;
  if (st.bl === "als") { const b = als(y, Math.pow(10, st.lam), st.p || 0.01); return { pre: b, guess: b }; }
  if (st.bl === "linear") return { pre: new Float64Array(n), guess: edgeLine(x, y) };
  return { pre: new Float64Array(n), guess: new Float64Array(n) };
}
const wcapOf = (st, x) => (Number.isFinite(st.maxw) && st.maxw > 0 ? st.maxw : x[x.length - 1] - x[0]);

/* ---------- peak detection ---------- */
function estimateAt(x, ys, c, maxw) {
  const n = x.length, dx = (x[n - 1] - x[0]) / (n - 1);
  const i0 = Math.min(n - 1, lowerBound(x, c));
  let ip = i0;
  for (let j = Math.max(0, i0 - 3); j <= Math.min(n - 1, i0 + 3); j++) if (ys[j] > ys[ip]) ip = j;
  const h = ys[ip], half = h / 2;
  let l = ip, r = ip;
  while (l > 0 && ys[l] > half && ys[l - 1] <= ys[l] + Math.abs(h) * 0.02) l--;
  while (r < n - 1 && ys[r] > half && ys[r + 1] <= ys[r] + Math.abs(h) * 0.02) r++;
  let w = x[r] - x[l];
  const cap = Number.isFinite(maxw) && maxw > 0 ? maxw : x[n - 1] - x[0];
  if (!(w > 0)) w = cap / 4;
  w = Math.min(Math.max(w, 3 * dx), 0.9 * cap);
  return { c: x[ip], h: h > 0 ? h : (arrMax(ys) - arrMin(ys)) * 0.01, w };
}
function detect(x, yc, st) {
  const ys = smooth(yc), n = ys.length, minProm = (st.prom || 5) / 100 * (arrMax(ys) - arrMin(ys)), found = [];
  for (let i = 1; i < n - 1; i++) {
    if (!(ys[i] > ys[i - 1] && ys[i] >= ys[i + 1])) continue;
    let lmin = ys[i], rmin = ys[i];
    for (let j = i - 1; j >= 0 && ys[j] <= ys[i]; j--) if (ys[j] < lmin) lmin = ys[j];
    for (let j = i + 1; j < n && ys[j] <= ys[i]; j++) if (ys[j] < rmin) rmin = ys[j];
    if (ys[i] - Math.max(lmin, rmin) >= minProm) found.push(i);
  }
  return found.map(i => estimateAt(x, ys, x[i], st.maxw));
}

/* ---------- Levenberg–Marquardt fit ---------- */
// init: [{id, h, c, w, eta}]. opts.centerTol limits each center to c0 ± tol (used when a peak set is copied from another file)
async function fitCore(x, y, init, st, opts = {}) {
  const n = x.length, peaks = init, tol = opts.centerTol > 0 ? opts.centerTol : 0;
  const { pre, guess } = prelim(x, y, st);
  const yt = Float64Array.from(y, (v, i) => v - pre[i]);
  const model = st.model, np = model === "pvoigt" ? 4 : 3, K = peaks.length, fixedEta = model === "gauss" ? 0 : 1;
  const dx = (x[n - 1] - x[0]) / (n - 1), wcap = wcapOf(st, x);
  const xm = (x[0] + x[n - 1]) / 2, lin = st.bl === "linear";

  const P0 = [], lo = [], hi = [];
  for (const pk of peaks) {
    P0.push(Math.max(pk.h, 1e-12), pk.c, Math.min(Math.max(pk.w, dx), wcap));
    lo.push(0, tol ? Math.max(x[0], pk.c - tol) : x[0], dx);
    hi.push(Infinity, tol ? Math.min(x[n - 1], pk.c + tol) : x[n - 1], wcap);
    if (np === 4) { P0.push(Math.min(Math.max(pk.eta ?? 0.5, 0), 1)); lo.push(0); hi.push(1); }
  }
  if (lin) {
    const slope = (guess[n - 1] - guess[0]) / (x[n - 1] - x[0]);
    P0.push(guess[0] + slope * (xm - x[0]), slope); lo.push(-Infinity, -Infinity); hi.push(Infinity, Infinity);
  }
  const P = P0.length;
  const clamp = v => v.map((t, i) => Math.min(Math.max(t, lo[i]), hi[i]));
  const etaAt = (Q, o) => (np === 4 ? Q[o + 3] : fixedEta);
  const evalModel = Q => {
    const f = new Float64Array(n);
    for (let k = 0; k < K; k++) {
      const o = k * np, h = Q[o], c = Q[o + 1], w = Q[o + 2], eta = etaAt(Q, o);
      for (let i = 0; i < n; i++) f[i] += pv(x[i], h, c, w, eta);
    }
    if (lin) { const a = Q[K * np], b = Q[K * np + 1]; for (let i = 0; i < n; i++) f[i] += a + b * (x[i] - xm); }
    return f;
  };
  const sseOf = f => { let s = 0; for (let i = 0; i < n; i++) { const r = yt[i] - f[i]; s += r * r; } return s; };
  const jacobian = Q => { // sparse columns {s, e, v}
    const cols = [], W = model === "gauss" ? 6 : 40;
    for (let k = 0; k < K; k++) {
      const o = k * np, h = Q[o], c = Q[o + 1], w = Q[o + 2], eta = etaAt(Q, o);
      const s = lowerBound(x, c - W * w), e = lowerBound(x, c + W * w), m = e - s;
      const vh = new Float64Array(m), vc = new Float64Array(m), vw = new Float64Array(m), ve = np === 4 ? new Float64Array(m) : null;
      for (let j = 0; j < m; j++) {
        const u = (x[s + j] - c) / w, g = Math.exp(-AG * u * u), l = 1 / (1 + 4 * u * u);
        vh[j] = eta * l + (1 - eta) * g;
        vc[j] = h * (eta * 8 * u * l * l + (1 - eta) * 2 * AG * u * g) / w;
        vw[j] = h * (eta * 8 * u * u * l * l + (1 - eta) * 2 * AG * u * u * g) / w;
        if (ve) ve[j] = h * (l - g);
      }
      cols.push({ s, e, v: vh }, { s, e, v: vc }, { s, e, v: vw });
      if (ve) cols.push({ s, e, v: ve });
    }
    if (lin) cols.push({ s: 0, e: n, v: new Float64Array(n).fill(1) }, { s: 0, e: n, v: Float64Array.from(x, t => t - xm) });
    return cols;
  };
  const normal = (cols, r) => {
    const A = new Float64Array(P * P), g = new Float64Array(P);
    for (let a = 0; a < P; a++) {
      const ca = cols[a];
      let sg = 0; for (let i = ca.s; i < ca.e; i++) sg += ca.v[i - ca.s] * r[i]; g[a] = sg;
      for (let b = 0; b <= a; b++) {
        const cb = cols[b], s = Math.max(ca.s, cb.s), e = Math.min(ca.e, cb.e);
        let sum = 0; for (let i = s; i < e; i++) sum += ca.v[i - ca.s] * cb.v[i - cb.s];
        A[a * P + b] = A[b * P + a] = sum;
      }
    }
    return { A, g };
  };

  let Q = clamp(P0), f = evalModel(Q), sse = sseOf(f), lam = 1e-3, it = 0;
  const t0 = performance.now();
  for (; it < 1000; it++) {
    const r = Float64Array.from(yt, (v, i) => v - f[i]);
    const { A, g } = normal(jacobian(Q), r);
    let dmax = 0; for (let i = 0; i < P; i++) dmax = Math.max(dmax, A[i * P + i]);
    let improved = false, rel = 0;
    while (lam < 1e14) {
      const M = Float64Array.from(A);
      for (let i = 0; i < P; i++) M[i * P + i] += lam * Math.max(A[i * P + i], 1e-12 * dmax);
      const L = chol(M, P);
      if (!L) { lam *= 10; continue; }
      const d = cholSolve(L, g, P), Qn = clamp(Q.map((t, i) => t + d[i])), fn = evalModel(Qn), sn = sseOf(fn);
      if (sn < sse) { rel = (sse - sn) / sse; Q = Qn; f = fn; sse = sn; lam = Math.max(lam / 3, 1e-12); improved = true; break; }
      lam *= 4;
    }
    if (it % 2 === 0) { opts.onProgress?.(it, sse, rel); await new Promise(res => setTimeout(res, 0)); }
    if (!improved || rel < 1e-9) break;
  }

  // covariance = s² (JᵀJ)⁻¹
  const r = Float64Array.from(yt, (v, i) => v - f[i]);
  const { A } = normal(jacobian(Q), r);
  const s2 = sse / Math.max(1, n - P);
  let L = null, ridge = 0;
  while (!L && ridge < 1e-2) {
    const M = Float64Array.from(A);
    if (ridge) for (let i = 0; i < P; i++) M[i * P + i] *= 1 + ridge;
    L = chol(M, P); ridge = ridge ? ridge * 10 : 1e-12;
  }
  const cov = new Float64Array(P * P).fill(NaN);
  if (L) for (let j = 0; j < P; j++) {
    const e = new Float64Array(P); e[j] = 1;
    const col = cholSolve(L, e, P);
    for (let i = 0; i < P; i++) cov[i * P + j] = col[i] * s2;
  }

  return assembleFit(x, y, pre, st, peaks.map(p => p.id), Q, cov, { iters: it + 1, secs: (performance.now() - t0) / 1000, tol, at: new Date() });
}
// everything a fit shows follows from its final parameters Q and covariance: used right after fitting, and to bring back a saved fit without re-running it
function assembleFit(x, y, pre, st, ids, Q, cov, meta) {
  const n = x.length, model = st.model, np = model === "pvoigt" ? 4 : 3, K = ids.length, P = Q.length, fixedEta = model === "gauss" ? 0 : 1;
  const lin = st.bl === "linear", xm = (x[0] + x[n - 1]) / 2, wcap = wcapOf(st, x);
  const baseline = Float64Array.from(pre, (v, i) => v + (lin ? Q[K * np] + Q[K * np + 1] * (x[i] - xm) : 0));
  const yfit = Float64Array.from(baseline);
  const out = ids.map((id, k) => {
    const o = k * np, h = Q[o], c = Q[o + 1], w = Q[o + 2], eta = np === 4 ? Q[o + 3] : fixedEta;
    const err = j => Math.sqrt(Math.max(0, cov[(o + j) * P + o + j]));
    const ag = areaGrad(model, h, w, eta);
    let va = 0; for (let a = 0; a < np; a++) for (let b = 0; b < np; b++) va += ag[a] * ag[b] * cov[(o + a) * P + o + b];
    const comp = Float64Array.from(x, xv => pv(xv, h, c, w, eta));
    for (let i = 0; i < n; i++) yfit[i] += comp[i];
    return { id, o, h, c, w, eta, eh: err(0), ec: err(1), ew: err(2),
      area: peakArea(h, w, eta), areaErr: Math.sqrt(Math.max(0, va)), inRange: trapz(x, comp), comp, ag };
  });
  const resid = Float64Array.from(y, (v, i) => v - yfit[i]);
  let sse = 0, mean = 0, tot = 0;
  for (let i = 0; i < n; i++) { sse += resid[i] * resid[i]; mean += y[i] - baseline[i]; }
  mean /= n;
  for (let i = 0; i < n; i++) tot += (y[i] - baseline[i] - mean) ** 2;
  return { model, np, P, cov, x, y, baseline, yfit, resid, peaks: out, r2: 1 - sse / tot,
    sum: out.reduce((s, p) => s + p.area, 0), dataInt: trapz(x, Float64Array.from(y, (v, i) => v - baseline[i])),
    bl: st.bl, st: { ...st }, sse, Q: Array.from(Q), ids: [...ids], ...meta,
    atCap: out.filter(p => Math.abs(p.w - wcap) / wcap < 1e-3).length };
}
// saving a fit: its parameters plus the upper triangle of the covariance. FIT_VERSION changes whenever the fitting itself changes,
// so results saved by an older calculation are dropped instead of being shown as if current
const FIT_VERSION = 1;
const fitKey = st => JSON.stringify(["xmin", "xmax", "invert", "bl", "lam", "p", "model", "maxw"].map(k => (typeof st[k] === "number" && !Number.isFinite(st[k]) ? null : st[k] ?? null)));
function packFit(F) {
  const P = F.P, tri = [];
  for (let i = 0; i < P; i++) for (let j = i; j < P; j++) { const v = F.cov[i * P + j]; tri.push(Number.isFinite(v) ? +v.toPrecision(10) : null); }
  return { v: FIT_VERSION, key: fitKey(F.st), Q: F.Q, ids: F.ids, tri, st: F.st, iters: F.iters, secs: F.secs, tol: F.tol, at: new Date(F.at).toISOString() };
}
function unpackFit(sp, pf) { // null when the saved result no longer matches this file's data, settings, peaks or the fitting itself
  if (!pf || pf.v !== FIT_VERSION || pf.key !== fitKey(sp.st) || !pf.ids.every(id => sp.peaks.some(p => p.id === id))) return null;
  const { x, y } = working(sp.st, sp);
  if (x.length < 5) return null;
  const P = pf.Q.length, cov = new Float64Array(P * P);
  let t = 0;
  for (let i = 0; i < P; i++) for (let j = i; j < P; j++) { const v = pf.tri[t++]; cov[i * P + j] = cov[j * P + i] = v == null ? NaN : v; }
  const F = assembleFit(x, y, prelim(x, y, sp.st).pre, sp.st, pf.ids, Float64Array.from(pf.Q), cov, { iters: pf.iters, secs: pf.secs, tol: pf.tol, at: new Date(pf.at) });
  F.file = sp.name;
  return F;
}
function ratioOf(p, ref, F) {
  if (p.id === ref.id) return { r: 1, e: 0 };
  const P = F.P, np = F.np, r = p.area / ref.area;
  const a = p.ag.map(v => v / ref.area), b = ref.ag.map(v => -p.area * v / (ref.area * ref.area));
  let v = 0;
  for (let i = 0; i < np; i++) for (let j = 0; j < np; j++) {
    v += a[i] * a[j] * F.cov[(p.o + i) * P + p.o + j] + b[i] * b[j] * F.cov[(ref.o + i) * P + ref.o + j]
       + 2 * a[i] * b[j] * F.cov[(p.o + i) * P + ref.o + j];
  }
  return { r, e: Math.sqrt(Math.max(0, v)) };
}

/* ---------- spectrum objects ---------- */
function valueFromName(name, fallback) { // first number in the file name, e.g. "ZIF8_24h.ras" → 24
  const m = name.replace(/\.[^.]+$/, "").match(/-?\d+(?:\.\d+)?/);
  return m ? +m[0] : fallback;
}
function setY(sp, k) {
  sp.ycol = k;
  const x = [], y = [];
  for (let i = 0; i < sp.cols[0].length; i++) {
    const xv = sp.cols[0][i], yv = sp.cols[k][i];
    if (Number.isFinite(xv) && Number.isFinite(yv)) { x.push(xv); y.push(yv); }
  }
  sp.x = Float64Array.from(x); sp.y = Float64Array.from(y);
}
function makeSpec(d, fallbackValue) {
  const n = d.cols[0].length, ord = Array.from({ length: n }, (_, i) => i).sort((a, b) => d.cols[0][a] - d.cols[0][b]);
  const sp = { id: S.nextSpecId++, name: d.name, kind: d.kind, meta: d.meta, colNames: d.colNames,
    cols: d.cols.map(c => Float64Array.from(ord, i => c[i])), pt: null,
    peaks: [], refId: null, fit: null, sample: false };
  setY(sp, 1);
  sp.st = defaultSt(sp.kind, sp.x);
  return sp;
}
const activeSpec = () => S.specs.find(s => s.id === S.activeId) || null;
// every peak shows a name: the user's own (pk.name) or, until one is typed, an automatic one from its center
function autoName(sp, pk) {
  if (!pk) return "";
  if (sp.kind === "xrd") return `${pk.c.toFixed(2)}°`;
  if (sp.kind === "ir") return `${pk.c.toFixed(0)} cm⁻¹`;
  return sig(pk.c, 5);
}
const customName = (sp, id) => sp?.peaks.find(p => p.id === id)?.name || "";
const peakName = (sp, id) => { const pk = sp.peaks.find(p => p.id === id); return pk ? pk.name || autoName(sp, pk) : ""; };
const peakNo = (sp, id) => sp.peaks.findIndex(p => p.id === id) + 1;
const peakLabel = (sp, id) => peakName(sp, id) || `#${peakNo(sp, id)}`;
const axisTitle = () => (S.axis ? S.axis.name + (S.axis.unit ? ` (${S.axis.unit})` : "") : "横軸");
const ptOf = sp => S.axis?.points.find(p => p.id === sp.pt) || null;
const ptText = sp => ptOf(sp)?.label ?? "";
const ptIndex = sp => { const i = S.axis ? S.axis.points.findIndex(p => p.id === sp.pt) : -1; return i < 0 ? Infinity : i; };
// files follow the axis order; unassigned files go last in the order they were added
// axis order first; otherwise (and among files sharing an axis value) the tab order the user arranged
const sortedSpecs = () => S.specs.map((sp, i) => [sp, i]).sort((a, b) => (ptIndex(a[0]) - ptIndex(b[0])) || a[1] - b[1]).map(([sp]) => sp);
const ptOptions = sp => `<option value="">未割り当て</option>` + (S.axis?.points || []).map(p => `<option value="${p.id}" ${p.id === sp.pt ? "selected" : ""}>${esc(p.label)}${S.axis.unit ? " " + esc(S.axis.unit) : ""}</option>`).join("");
const metaTxt = sp => `${metaLine(sp)} · ${sp.x.length} 点 · ${sig(sp.x[0], 5)}–${sig(sp.x[sp.x.length - 1], 5)}`;

function detectSpec(sp) {
  const { x, y } = working(sp.st, sp);
  if (x.length < 5) { sp.peaks = []; return 0; }
  const { guess } = prelim(x, y, sp.st);
  sp.peaks = detect(x, Float64Array.from(y, (v, i) => v - guess[i]), sp.st).map(p => ({ id: S.nextPeakId++, ...p, eta: 0.5 }));
  sp.refId = null; sp.fit = null;
  applyGlobalRef(sp);
  return sp.peaks.length;
}
// the common reference peak (S.gref): once set, every file uses the peak nearest that position (within ±tol) as its
// reference, named alike; a file without such a peak gets one added there (when allowed). 0 = no reference, 1 = found, 2 = added
function applyGlobalRef(sp) {
  const G = S.gref;
  if (!G?.on || !Number.isFinite(G.pos)) return 0;
  let near = sp.peaks.reduce((b, q) => (!b || Math.abs(q.c - G.pos) < Math.abs(b.c - G.pos) ? q : b), null), added = false;
  if (!near || Math.abs(near.c - G.pos) > G.tol) { near = G.add ? insertPeak(sp, G.pos) : null; added = !!near; }
  if (!near) return 0;
  sp.refId = near.id;
  if (G.name) near.name = G.name;
  return added ? 2 : 1;
}
// tol > 0: peak set copied from another file → re-estimate heights from this file and keep centers within ±tol
async function fitSpec(sp, { tol = 0, onProgress } = {}) {
  const { x, y } = working(sp.st, sp), n = x.length;
  if (n < 5) { sp.fit = null; return null; }
  let init = sp.peaks.filter(p => p.c >= x[0] && p.c <= x[n - 1]);
  if (!init.length) { sp.fit = null; return null; }
  if (tol > 0) {
    const { guess } = prelim(x, y, sp.st);
    const ys = smooth(Float64Array.from(y, (v, i) => v - guess[i])), floor = 1e-3 * (arrMax(ys) - arrMin(ys));
    init = init.map(p => ({ ...p, h: Math.max(ys[Math.min(n - 1, lowerBound(x, p.c))], floor) }));
  }
  const F = await fitCore(x, y, init, sp.st, { centerTol: tol, onProgress });
  for (const p of F.peaks) {
    const pk = sp.peaks.find(q => q.id === p.id);
    Object.assign(pk, { h: p.h, c: p.c, w: p.w, eta: F.model === "pvoigt" ? p.eta : pk.eta });
  }
  F.file = sp.name;
  sp.fit = F;
  return F;
}

/* ---------- rendering helpers ---------- */
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const sig = (v, d = 5) => Number.isFinite(v) ? (Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(d - 1) : +v.toPrecision(d) + "") : "—";
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function setStatus(msg, warn = false) { const el = $("status"); el.textContent = msg; el.classList.toggle("warn", warn); }
function setBulk(msg, warn = false) { const el = $("bulkStatus"); el.textContent = msg; el.classList.toggle("warn", warn); }
function colorOf(sp, id) { const i = sp.peaks.findIndex(p => p.id === id); return PALETTE[(i < 0 ? 0 : i) % PALETTE.length]; }
const xlabelOf = kind => (kind === "xrd" ? "2θ / °" : kind === "ir" ? "Wavenumber / cm⁻¹" : "x");
const UNIT = kind => (kind === "xrd" ? "°" : kind === "ir" ? "cm⁻¹" : "");
function plotBase() {
  const ink = css("--ink"), muted = css("--muted"), line = css("--line");
  return {
    ax: { gridcolor: line, zerolinecolor: line, linecolor: line, color: muted, tickfont: { family: "IBM Plex Mono, monospace", size: 11 } },
    layout: { paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)", font: { family: css("--font-ui"), color: ink, size: 12 } },
    muted,
  };
}
const PCFG = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ["lasso2d", "select2d", "toImage"] }; // images are saved through the save bars
function setBusy(b) {
  S.fitting = b;
  ["fitBtn", "applyAllBtn", "fitAllBtn", "detectAllBtn"].forEach(id => { $(id).disabled = b; });
}

function render() {
  const empty = !S.specs.length;
  if (!empty && !activeSpec()) S.activeId = S.specs[0].id;
  renderTabs();
  $("viewEmpty").hidden = !empty;
  $("viewSpec").hidden = empty || S.view !== "spec";
  $("viewCmp").hidden = empty || S.view !== "cmp";
  $("viewDiff").hidden = empty || S.view !== "diff";
  $("count").textContent = empty ? "" : `${S.specs.length} ファイル · フィット済み ${S.specs.filter(s => s.fit).length}`;
  if (empty) return;
  if (S.view === "spec") renderSpec(); else if (S.view === "diff") renderDiff(); else renderCompare();
  scheduleAutosave();
}
function renderTabs() {
  const tabs = S.specs.map(sp => {
    const sel = S.view === "spec" && sp.id === S.activeId;
    return `<div class="tabitem ${sel ? "sel" : ""}" draggable="true" data-drag="${sp.id}" title="ドラッグで順番を変えられます (Alt + ← / → でも移動)">
      <button class="tab" type="button" role="tab" aria-selected="${sel}" data-tab="${sp.id}" title="${esc(sp.name)}">
        <span class="dot ${sp.fit ? "on" : ""}" aria-hidden="true"></span><span class="nm">${esc(sp.name)}</span></button>
      <button class="tabx" type="button" data-close="${sp.id}" aria-label="${esc(sp.name)} を閉じる" title="閉じる">×</button>
    </div>`;
  });
  tabs.push(`<button class="tab add" type="button" data-addtab="1">＋ 追加</button>`);
  $("cmpBtn").hidden = !S.specs.length;
  $("cmpBtn").setAttribute("aria-selected", String(S.view === "cmp"));
  $("diffBtn").hidden = !S.specs.length;
  $("diffBtn").setAttribute("aria-selected", String(S.view === "diff"));
  $("tabs").innerHTML = tabs.join("");
}

/* ---------- closing files (with undo) ---------- */
let undoState = null, toastTimer = 0;
function showToast(msg) {
  $("toastMsg").textContent = msg; $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; undoState = null; }, 10000);
}
function removeSpec(id) {
  if (S.fitting) { showToast("フィット中は閉じられません。終わってからもう一度押してください。"); $("undoBtn").hidden = true; return; }
  const idx = S.specs.findIndex(s => s.id === id);
  if (idx < 0) return;
  const [sp] = S.specs.splice(idx, 1);
  undoState = { sp, idx, wasActive: S.activeId === id };
  if (S.activeId === id) S.activeId = S.specs[Math.min(idx, S.specs.length - 1)]?.id ?? null;
  $("undoBtn").hidden = false;
  showToast(`${sp.name} を閉じました。`);
  render();
}
function undoRemove() {
  if (!undoState) return;
  const { sp, idx, wasActive } = undoState;
  S.specs.splice(Math.min(idx, S.specs.length), 0, sp);
  if (wasActive || !activeSpec()) S.activeId = sp.id;
  undoState = null;
  clearTimeout(toastTimer); $("toast").hidden = true;
  render();
}

/* ---------- analysis view ---------- */
function syncDom(sp) {
  const st = sp.st;
  $("xmin").value = st.xmin; $("xmax").value = st.xmax; $("invert").checked = st.invert; $("revx").checked = st.revx;
  $("blmode").value = st.bl; $("lam").value = st.lam; $("alsp").value = st.p; $("model").value = st.model;
  $("prom").value = st.prom; $("maxw").value = Number.isFinite(st.maxw) ? st.maxw : "";
  $("ptSel").innerHTML = S.axis ? ptOptions(sp) : `<option value="">横軸が未設定</option>`;
  $("ptSel").disabled = !S.axis;
  renderGref();
  $("ptHint").textContent = S.axis ? `横軸: ${axisTitle()}` : "「全データ比較解析」で横軸を設定すると、ここで値を割り当てられます。";
  $("alsBox").hidden = st.bl !== "als";
  $("lamv").textContent = "1e" + (+st.lam).toFixed(2).replace(/\.?0+$/, "");
  const multi = sp.cols.length > 2;
  $("ycolBox").hidden = !multi; $("splitCols").hidden = !multi;
  if (multi) $("ycol").innerHTML = sp.colNames.slice(1).map((nm, j) => `<option value="${j + 1}" ${j + 1 === sp.ycol ? "selected" : ""}>${esc(nm)}</option>`).join("");
  $("refHint").innerHTML = sp.kind === "xrd"
    ? "Si 内部標準なら、Cu Kα で Si(111) は <code>28.44°</code>、(220) は <code>47.30°</code> 付近です。"
    : "選んだピークの面積を 1 として、全ピークの面積比を表示します。";
}
function readDom(sp) {
  const num = id => parseFloat($(id).value);
  Object.assign(sp.st, { xmin: num("xmin"), xmax: num("xmax"), invert: $("invert").checked, revx: $("revx").checked,
    bl: $("blmode").value, lam: num("lam"), p: num("alsp") || 0.01, model: $("model").value, prom: num("prom") || 5, maxw: num("maxw") });
}
function renderSpec({ skipTable = false } = {}) {
  const sp = activeSpec();
  if (!sp) return;
  syncDom(sp);
  $("fname").textContent = sp.name;
  $("fmeta").textContent = metaTxt(sp) + (sp.sample ? " · 読み込み済みサンプル" : "");
  const st = sp.st, F = sp.fit, { x, y } = F ? F : working(st, sp);
  if (!x.length) { setStatus("この範囲にデータがありません。下限・上限を見直してください。", true); return; }
  const base = F ? F.baseline : prelim(x, y, st).guess;
  const { ax, layout, muted } = plotBase();
  const traces = [{ x, y, mode: "markers", type: "scatter", name: "data", marker: { size: 3, color: css("--data") }, hovertemplate: "%{x:.4f}, %{y:.5g}<extra></extra>" }];
  if (st.bl !== "none") traces.push({ x, y: base, mode: "lines", name: "baseline", line: { color: muted, dash: "dash", width: 1 }, hoverinfo: "skip" });
  const ann = [], accent = css("--accent");
  if (F) {
    for (const p of F.peaks) {
      const s = lowerBound(x, p.c - 8 * p.w), e = Math.min(x.length, Math.max(s + 2, lowerBound(x, p.c + 8 * p.w)));
      const px = [], py = [];
      for (let i = s; i < e; i++) { px.push(x[i]); py.push(p.comp[i] + base[i]); }
      for (let i = e - 1; i >= s; i--) { px.push(x[i]); py.push(base[i]); }
      const isRef = p.id === sp.refId;
      traces.push(isRef
        ? { x: px, y: py, fill: "toself", mode: "lines", line: { width: 2, color: accent }, fillcolor: accent + "55", fillpattern: { shape: "/", fgcolor: accent, size: 6, solidity: 0.25 }, name: `基準 (=1): ${esc(peakName(sp, p.id))}`, hoverinfo: "skip" }
        : { x: px, y: py, fill: "toself", mode: "lines", line: { width: 0 }, fillcolor: colorOf(sp, p.id) + "55", hoverinfo: "skip", showlegend: false });
      if (isRef) {
        const i = Math.min(x.length - 1, lowerBound(x, p.c));
        ann.push({ x: p.c, y: base[i] + p.h, yref: "y", text: `<b>基準 (=1)</b><br>${esc(peakName(sp, p.id))}`, showarrow: true, arrowhead: 0, arrowcolor: accent, ax: 0, ay: -34,
          font: { size: 11, color: css("--accent-ink") }, bgcolor: accent, bordercolor: accent, borderpad: 3 });
      } else if (p.id && customName(sp, p.id)) {
        const i = Math.min(x.length - 1, lowerBound(x, p.c));
        ann.push({ x: p.c, y: base[i] + p.h, text: esc(customName(sp, p.id)), showarrow: true, arrowhead: 0, arrowcolor: muted, ax: 0, ay: -20, font: { size: 11, color: css("--ink") } });
      }
    }
    traces.push({ x, y: F.yfit, mode: "lines", name: "fit", line: { color: css("--fit"), width: 1.6 }, hoverinfo: "skip" });
    traces.push({ x, y: F.resid, mode: "lines", name: "residual", yaxis: "y2", line: { color: muted, width: 0.8 }, hoverinfo: "skip", showlegend: false });
  } else {
    const ys = smooth(Float64Array.from(y, (v, i) => v - base[i]));
    const mk = sp.peaks.filter(p => p.c >= x[0] && p.c <= x[x.length - 1]);
    const yAt = p => { const i = Math.min(x.length - 1, lowerBound(x, p.c)); return base[i] + Math.max(ys[i], 0); };
    traces.push({ x: mk.map(p => p.c), y: mk.map(yAt),
      mode: "markers", name: "初期ピーク", marker: { symbol: "triangle-down", size: 10, color: mk.map(p => (p.id === sp.refId ? accent : colorOf(sp, p.id))), line: { width: mk.map(p => (p.id === sp.refId ? 2 : 0)), color: accent } }, hoverinfo: "skip" });
    for (const p of mk) if (p.name && p.id !== sp.refId) ann.push({ x: p.c, y: yAt(p), text: esc(p.name), showarrow: true, arrowhead: 0, arrowcolor: muted, ax: 0, ay: -24, font: { size: 11, color: css("--ink") } });
    const rp = mk.find(p => p.id === sp.refId);
    if (rp) ann.push({ x: rp.c, y: yAt(rp), text: `<b>基準 (=1)</b><br>${esc(peakName(sp, rp.id))}`, showarrow: true, arrowhead: 0, arrowcolor: accent, ax: 0, ay: -40,
      font: { size: 11, color: css("--accent-ink") }, bgcolor: accent, bordercolor: accent, borderpad: 3 });
  }
  Plotly.react("plot", traces, {
    ...layout, margin: { l: 64, r: 12, t: 10, b: 44 }, hovermode: "x", dragmode: "zoom", uirevision: sp.id, annotations: ann,
    legend: { orientation: "h", x: 1, xanchor: "right", y: 1.02, yanchor: "bottom", font: { size: 11 } },
    xaxis: { ...ax, title: { text: xlabelOf(sp.kind) }, autorange: st.revx ? "reversed" : true, anchor: "y2" },
    yaxis: { ...ax, domain: F ? [0.27, 1] : [0, 1], title: { text: "Intensity" } },
    yaxis2: { ...ax, domain: [0, 0.2], title: { text: "残差" }, visible: !!F },
  }, PCFG).then(gd => {
    if (gd._clickBound) return;
    gd._clickBound = true;
    gd.on("plotly_click", ev => { if ($("clickAdd").checked && !S.fitting && ev.points?.length) addPeakAt(ev.points[0].x); });
  });
  if (skipTable) renderRefLine(sp); else renderPeakTable(sp); // skipTable keeps focus in the table while typing names
  $("sR2").textContent = F ? F.r2.toFixed(4) : "—";
  $("sN").textContent = sp.peaks.length || "—";
  $("sSum").textContent = F ? sig(F.sum, 6) : "—";
  $("sInt").textContent = F ? sig(F.dataInt, 6) : "—";
}
function renderPeakTable(sp) {
  const F = sp.fit, byId = F ? Object.fromEntries(F.peaks.map(p => [p.id, p])) : {};
  const ref = F && sp.refId != null ? byId[sp.refId] : null;
  const rows = sp.peaks.map((pk, i) => {
    const r = byId[pk.id], isRef = pk.id === sp.refId, rat = r && ref ? ratioOf(r, ref, F) : null;
    const etaTxt = F ? (F.model === "pvoigt" ? (r ? r.eta.toFixed(3) : "—") : F.model === "gauss" ? "0" : "1") : "—";
    return `<tr class="${isRef ? "ref" : ""}">
      <td class="l"><span class="sw" style="background:${colorOf(sp, pk.id)}"></span>${i + 1}</td>
      <td class="l"><input class="pname ${pk.name ? "" : "auto"}" type="text" data-name="${pk.id}" value="${esc(peakName(sp, pk.id))}" title="${pk.name ? "自分で付けた名前 (空にすると自動の名前に戻ります)" : "自動の名前 (中心位置)。書き換えられます"}" aria-label="ピーク ${i + 1} の名前"></td>
      <td class="refcell">${isRef ? '<span class="refbadge">基準 = 1</span> ' : ""}<input type="radio" name="ref" aria-label="ピーク ${i + 1} を基準 (面積 1) にする" data-ref="${pk.id}" ${isRef ? "checked" : ""}></td>
      <td>${r ? sig(r.c, 6) + ` <span class="err">±${sig(r.ec, 2)}</span>` : sig(pk.c, 6)}</td>
      <td>${r ? sig(r.w, 4) : "—"}</td><td>${r ? sig(r.h, 4) : "—"}</td><td>${etaTxt}</td>
      <td><b>${r ? sig(r.area, 6) : "—"}</b></td><td class="err">${r ? sig(r.areaErr, 3) : ""}</td>
      <td>${r ? (100 * r.area / F.sum).toFixed(2) : "—"}</td>
      <td>${isRef && r ? "<b>1</b>" : rat ? rat.r.toFixed(4) : "—"}</td><td class="err">${rat && rat.e ? rat.e.toFixed(4) : ""}</td>
      <td><button class="x" type="button" data-del="${pk.id}" aria-label="ピーク ${i + 1} を削除">✕</button></td>
    </tr>`;
  });
  if (F && sp.peaks.length) rows.push(`<tr class="total"><td class="l">合計</td><td></td><td></td><td></td><td></td><td></td><td></td><td><b>${sig(F.sum, 6)}</b></td><td></td><td>100</td><td></td><td></td><td></td></tr>`);
  if (!sp.peaks.length) rows.push(`<tr><td class="l muted-cell" colspan="13">ピークがありません。「自動検出」を押すか、グラフ上のピーク位置をクリックしてください。</td></tr>`);
  $("tbody").innerHTML = rows.join("");
  renderRefLine(sp);
}
function renderRefLine(sp) {
  const pk = sp.peaks.find(p => p.id === sp.refId), r = sp.fit?.peaks.find(p => p.id === sp.refId);
  scheduleAutosave();
  $("refLine").classList.toggle("on", !!pk);
  $("refLine").innerHTML = pk
    ? `<span class="refbadge">基準 = 1</span> <b>${esc(peakName(sp, pk.id))}</b> (${sig(pk.c, 6)} ${UNIT(sp.kind)})${r ? `、面積 ${sig(r.area, 6)}` : ""}。他のピークはこの面積に対する比を「基準比」列に表示しています。`
    : "基準ピーク (面積 = 1) は未指定です。左の「基準ピーク」か、表の「基準 (=1)」列で選んでください。";
  $("refSel").innerHTML = `<option value="">指定しない</option>` +
    [...sp.peaks].sort((a, b) => a.c - b.c).map(p => `<option value="${p.id}" ${p.id === sp.refId ? "selected" : ""}>${esc(peakName(sp, p.id))}${p.name ? ` (${sig(p.c, 5)})` : ""}</option>`).join("");
  const rn = $("refName");
  rn.disabled = !pk;
  rn.placeholder = pk ? `${autoName(sp, pk)} (自動の名前)` : "先に基準ピークを選んでください";
  if (document.activeElement !== rn) rn.value = pk?.name || "";
  // the bulk form starts from this file's reference until the user types their own values
  if (pk && $("bRefPos").value === "") $("bRefPos").value = +pk.c.toPrecision(6);
  if (pk?.name && $("bRefName").value === "") $("bRefName").value = pk.name;
}

/* ---------- comparison view ---------- */
// align peaks across files by center: a new column starts when the gap exceeds tol or the file already has a peak in it
// Peaks of different files are the same peak when their centres differ by at most max(tolerance, half the wider FWHM),
// or when they carry the same name the user gave them (then up to 5× that distance). Each file's peaks are matched one-to-one,
// nearest pairs first, so a file never puts two peaks in one column and a slow drift cannot chain unrelated peaks together.
function buildGroups(specs, tol) {
  const gs = [];
  const add = (g, sp, p) => {
    g.map.set(sp.id, p); g.sum += p.c; g.wsum += p.w; g.mean = g.sum / g.map.size; g.w = g.wsum / g.map.size;
    g.lo = Math.min(g.lo, p.c); g.hi = Math.max(g.hi, p.c);
    const nm = customName(sp, p.id); if (nm) g.names.add(nm);
  };
  for (const sp of specs) {
    const peaks = sp.fit.peaks, pairs = [];
    peaks.forEach((p, i) => gs.forEach((g, j) => {
      const d = Math.abs(p.c - g.mean), thr = Math.max(tol, 0.5 * Math.max(p.w, g.w));
      const nm = customName(sp, p.id), sameName = !!nm && g.names.has(nm);
      if (d <= thr || (sameName && d <= 5 * thr)) pairs.push({ i, j, d: sameName ? d - 1e9 : d }); // a shared name wins first
    }));
    pairs.sort((a, b) => a.d - b.d);
    const usedP = new Set(), usedG = new Set();
    for (const { i, j } of pairs) { if (usedP.has(i) || usedG.has(j)) continue; usedP.add(i); usedG.add(j); add(gs[j], sp, peaks[i]); }
    peaks.forEach((p, i) => { if (!usedP.has(i)) { const g = { map: new Map(), sum: 0, wsum: 0, mean: p.c, w: p.w, lo: p.c, hi: p.c, names: new Set() }; add(g, sp, p); gs.push(g); } });
  }
  gs.sort((a, b) => a.mean - b.mean);
  for (const g of gs) { // column name = the most common peak name in the column
    const cnt = {};
    for (const [sid, p] of g.map) { const nm = customName(S.specs.find(s => s.id === sid), p.id); if (nm) cnt[nm] = (cnt[nm] || 0) + 1; }
    g.name = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || "";
  }
  return gs;
}
const groupLabel = g => (g.name ? `${g.name} (${sig(g.mean, 5)})` : sig(g.mean, 5));
const QTY_LABEL = { area: "面積", pct: "面積 %", ratio: "基準ピークとの面積比" };
function qtyOf(sp, p, qty) {
  const F = sp.fit;
  if (qty === "area") return { v: p.area, e: p.areaErr };
  if (qty === "pct") return { v: 100 * p.area / F.sum, e: 100 * p.areaErr / F.sum };
  const ref = F.peaks.find(q => q.id === sp.refId);
  if (!ref) return null;
  const r = ratioOf(p, ref, F);
  return { v: r.r, e: r.e };
}
function compareModel() {
  const qty = $("qty").value, gtol = parseFloat($("gtol").value) || 0;
  const specs = sortedSpecs(), fitted = specs.filter(s => s.fit);
  const groups = buildGroups(fitted, gtol);
  const refGroups = new Set(groups.map((g, k) => ({ k, n: fitted.filter(sp => g.map.get(sp.id)?.id === sp.refId).length })).filter(o => o.n).map(o => o.k));
  return { qty, specs, fitted, groups, refGroups };
}
function renderAxis(editing = false) {
  const show = editing || !S.axis;
  $("axisForm").hidden = !show;
  $("axisSummary").hidden = show;
  $("axCancel").hidden = !S.axis;
  if (show && S.axis && editing) {
    $("axName").value = S.axis.name; $("axUnit").value = S.axis.unit; $("axKind").value = S.axis.kind;
    $("axPts").value = S.axis.points.map(p => p.label).join(", ");
  }
  if (S.axis) {
    $("axisTxt").textContent = `${axisTitle()} : ${S.axis.points.map(p => p.label).join(", ")}`;
    const n = S.specs.filter(sp => ptOf(sp)).length;
    $("assignCount").textContent = `${n} / ${S.specs.length} ファイルに割り当て済み`;
  }
}
function applyAxis(e) {
  e.preventDefault();
  const name = $("axName").value.trim() || "条件", unit = $("axUnit").value.trim(), kind = $("axKind").value;
  const labels = [...new Set($("axPts").value.split(/[,\n、，\t]+/).map(s => s.trim()).filter(Boolean))];
  const msg = (t) => { $("axMsg").textContent = t; $("axMsg").classList.add("warn"); };
  if (!labels.length) { msg("値を 1 つ以上入力してください。"); return; }
  let points;
  if (kind === "num") {
    const bad = labels.filter(l => !isNum(l));
    if (bad.length) { msg(`数値として読めない値があります: ${bad.join(", ")}。ラベルとして使う場合は種類を「ラベル」にしてください。`); return; }
    points = labels.map(l => ({ label: String(+l), v: +l })).sort((a, b) => a.v - b.v);
  } else points = labels.map((l, i) => ({ label: l, v: i }));
  // keep ids of values that survive an edit so existing assignments stay put
  const old = S.axis?.points || [];
  points.forEach(p => { p.id = old.find(o => o.label === p.label)?.id ?? S.nextPtId++; });
  const lost = S.specs.filter(sp => sp.pt != null && !points.some(p => p.id === sp.pt));
  lost.forEach(sp => { sp.pt = null; });
  S.axis = { name, unit, kind, points };
  $("axMsg").textContent = ""; $("axMsg").classList.remove("warn");
  cmpStatus(`横軸「${axisTitle()}」を設定しました。` + (lost.length ? ` 値が無くなったため ${lost.length} ファイルの割り当てを外しました。` : " 表の「横軸」列で各ファイルに値を割り当ててください。"), lost.length > 0);
  renderCompare(true);
}
function autoAssign() { // match the first number in the file name (numeric axis) or a label contained in it
  let n = 0;
  for (const sp of S.specs) {
    if (sp.pt != null) continue;
    let hit = null;
    if (S.axis.kind === "num") { const v = valueFromName(sp.name, null); hit = v == null ? null : S.axis.points.find(p => p.v === v); }
    else hit = [...S.axis.points].sort((a, b) => b.label.length - a.label.length).find(p => sp.name.includes(p.label));
    if (hit) { sp.pt = hit.id; n++; }
  }
  renderCompare(true);
  cmpStatus(n ? `${n} ファイルをファイル名から割り当てました。違っていれば表の「横軸」列で直してください。` : "ファイル名から割り当てられるファイルはありませんでした。", !n);
}
// points on the trend are chosen cell by cell: key "specId:peakId" in S.sel; S.lineKeys marks peaks whose column is joined by a line
const selKey = (sp, p) => `${sp.id}:${p.id}`;
const groupKeys = g => [...g.map].map(([sid, p]) => `${sid}:${p.id}`);
const plottableKeys = g => [...g.map].filter(([sid]) => ptOf(S.specs.find(s => s.id === sid))).map(([sid, p]) => `${sid}:${p.id}`);
function trendSeries(groups, qty) {
  return groups.map((g, k) => {
    const pts = [];
    for (const [sid, p] of g.map) {
      const sp = S.specs.find(s => s.id === sid), pt = sp && ptOf(sp);
      if (!pt || !S.sel.has(selKey(sp, p))) continue;
      const q = qtyOf(sp, p, qty);
      if (q) pts.push({ x: S.axis.kind === "num" ? pt.v : pt.label, order: pt.v, v: q.v, e: q.e, file: sp.name, peak: peakName(sp, p.id) });
    }
    // once a column is on the graph, every fitted file on the axis that lacks this peak counts as 0
    if (pts.length) for (const sp of S.specs) {
      const pt = ptOf(sp);
      if (!sp.fit || !pt || g.map.has(sp.id)) continue;
      pts.push({ x: S.axis.kind === "num" ? pt.v : pt.label, order: pt.v, v: 0, e: 0, file: sp.name, peak: "検出なし (0)", zero: true });
    }
    pts.sort((a, b) => a.order - b.order);
    return { k, g, pts, line: groupKeys(g).some(key => S.lineKeys.has(key)) };
  }).filter(s => s.pts.length);
}
function renderCompare(keepStatus = false) {
  applyLayout();
  renderAxis();
  const { qty, specs, fitted, groups, refGroups } = compareModel(), showErr = $("showErr").checked;
  S.lastGroups = groups;
  const noRef = fitted.filter(sp => !sp.fit.peaks.some(p => p.id === sp.refId));
  if (keepStatus !== true) cmpStatus(`${fitted.length} / ${specs.length} ファイルがフィット済み · ${groups.length} 種類のピーク · グラフに選んだ点 ${[...S.sel].filter(k => groups.some(g => groupKeys(g).includes(k))).length} 個` +
    (qty === "ratio" && noRef.length ? ` · 基準ピーク未指定: ${noRef.map(s => s.name).join(", ")}` : ""), false);

  let html = `<thead><tr><th class="l">ファイル</th><th class="l">${esc(axisTitle())}</th><th>R²</th><th>基準ピーク</th>` +
    groups.map((g, k) => {
      const keys = plottableKeys(g), all = keys.length && keys.every(key => S.sel.has(key)), line = groupKeys(g).some(key => S.lineKeys.has(key));
      return `<th class="${refGroups.has(k) ? "refcol" : ""}" title="中心 ${sig(g.lo, 6)}〜${sig(g.hi, 6)} (${g.map.size} ファイル) を同じピークとしています">${refGroups.has(k) ? '<span class="refbadge">基準 = 1</span><br>' : ""}<span class="sw" style="background:${PALETTE[k % PALETTE.length]}"></span>${g.name ? esc(g.name) + "<br>" : ""}${sig(g.mean, 5)}<br><span class="err">${g.map.size}/${fitted.length}</span>
        <div class="colctl"><label title="横軸を割り当てた全ファイルのこのピークをグラフに入れる"><input type="checkbox" data-colsel="${k}" ${all ? "checked" : ""} ${keys.length ? "" : "disabled"}>全選択</label><label title="このピークの点を横軸の順に線で結ぶ"><input type="checkbox" data-line="${k}" ${line ? "checked" : ""}>線</label></div></th>`;
    }).join("") +
    `<th></th></tr></thead><tbody>`;
  for (const sp of specs) {
    const ref = sp.fit?.peaks.find(p => p.id === sp.refId), canPlot = !!ptOf(sp);
    const rowKeys = canPlot ? groups.map(g => g.map.get(sp.id)).filter(Boolean).map(p => selKey(sp, p)) : [];
    const rowAll = rowKeys.length && rowKeys.every(k => S.sel.has(k));
    html += `<tr><td class="l name"><button class="link" type="button" data-open="${sp.id}">${esc(sp.name)}</button>
      <label class="rowsel" title="このファイルの全ピークをグラフに入れる"><input type="checkbox" data-rowsel="${sp.id}" ${rowAll ? "checked" : ""} ${rowKeys.length ? "" : "disabled"}>全ピーク</label></td>
      <td class="l">${S.axis ? `<select class="ptsel" data-pt="${sp.id}" aria-label="${esc(sp.name)} の横軸の値">${ptOptions(sp)}</select>` : '<span class="muted-cell">横軸未設定</span>'}</td>
      <td>${sp.fit ? sp.fit.r2.toFixed(4) : '<span class="muted-cell">未フィット</span>'}</td>
      <td>${ref ? esc(peakName(sp, ref.id)) : '<span class="muted-cell">—</span>'}</td>` +
      groups.map((g, k) => {
        const p = sp.fit && g.map.get(sp.id), q = p ? qtyOf(sp, p, qty) : null;
        const key = p ? selKey(sp, p) : "", on = p && S.sel.has(key);
        const cls = [refGroups.has(k) ? "refcol" : "", on ? "picked" : ""].join(" ");
        if (!p && !sp.fit) return `<td class="${cls}"><span class="muted-cell">—</span></td>`;
        if (!p) { // fitted, but no peak here: counts as 0, and joins the graph whenever this column does
          const joins = canPlot && plottableKeys(g).some(k2 => S.sel.has(k2));
          return `<td class="${cls} zero" title="このファイルではピークが検出されていないため 0 としています。この列の点をグラフに入れると、0 として一緒に表示されます。"><label class="pick"><input type="checkbox" ${joins ? "checked" : ""} disabled aria-label="${esc(sp.name)} の ${esc(groupLabel(g))} は検出なし (0)">0</label></td>`;
        }
        const val = q ? sig(q.v, 4) + (showErr ? ` <span class="err">±${sig(q.e, 2)}</span>` : "") : '<span class="muted-cell">基準なし</span>';
        return `<td class="${cls}"><label class="pick" title="${canPlot ? "推移グラフに入れる" : "横軸の値を割り当てるとグラフに入れられます"}"><input type="checkbox" data-sel="${key}" ${on ? "checked" : ""} ${canPlot ? "" : "disabled"} aria-label="${esc(sp.name)} の ${esc(groupLabel(g))} をグラフに入れる">${val}</label></td>`;
      }).join("") +
      `<td><button class="x" type="button" data-rm="${sp.id}" aria-label="${esc(sp.name)} を一覧から外す">✕</button></td></tr>`;
  }
  if (!fitted.length) html += `<tr><td class="l muted-cell" colspan="${groups.length + 5}">まだフィットしたファイルがありません。各ファイルのタブでフィットするか、「全ファイルに適用してフィット」を使ってください。</td></tr>`;
  $("matrix").innerHTML = html + "</tbody>";
  renderTrendChips(groups, fitted);
  renderTrend(qty, fitted, groups);
  renderFigures(specs);
}
// every peak found in any compared file is offered here; picking one adds it for every file on the axis (files without it count as 0)
function renderTrendChips(groups, fitted) {
  const axisOK = !!S.axis && S.specs.some(sp => ptOf(sp));
  $("trendChips").innerHTML = groups.length ? groups.map((g, k) => {
    const keys = plottableKeys(g), on = keys.filter(x => S.sel.has(x)).length;
    return `<label class="chip" title="中心 ${sig(g.lo, 6)}〜${sig(g.hi, 6)} を同じピークとしています · ${g.map.size} / ${fitted.length} ファイルで検出">
      <input type="checkbox" data-gpick="${k}" ${keys.length && on === keys.length ? "checked" : ""} ${axisOK && keys.length ? "" : "disabled"} data-partial="${on > 0 && on < keys.length ? 1 : 0}">
      <span class="sw2" style="background:${PALETTE[k % PALETTE.length]}"></span>${esc(groupLabel(g))}<span class="err">${g.map.size}/${fitted.length}</span></label>`;
  }).join("") : '<span class="hint">フィット済みのファイルがありません。</span>';
  $("trendChips").querySelectorAll('[data-partial="1"]').forEach(el => { el.indeterminate = true; }); // some files of this peak picked
  $("trendPickHint").textContent = !S.axis ? "(横軸を設定すると選べます)" : !axisOK ? "(ファイルに横軸の値を割り当てると選べます)" : "(クリックで追加・解除。少しずれた同じピークは 1 つにまとめています)";
}
$("trendChips").addEventListener("change", e => {
  const g = S.lastGroups[+e.target.dataset.gpick];
  if (!g) return;
  plottableKeys(g).forEach(k => (e.target.checked ? S.sel.add(k) : S.sel.delete(k)));
  renderCompare();
});
function renderTrend(qty, fitted, groups) {
  const series = S.axis ? trendSeries(groups, qty) : [];
  const anySel = [...S.sel].some(k => groups.some(g => groupKeys(g).includes(k)));
  let why = "";
  if (!S.axis) why = "推移グラフは、横軸を設定してファイルに値を割り当てると表示されます。";
  else if (!S.specs.some(sp => ptOf(sp))) why = "まだどのファイルにも横軸の値が割り当てられていません。表の「横軸」列か各ファイルのタブで割り当ててください。";
  else if (!fitted.some(sp => ptOf(sp))) why = "横軸を割り当てたファイルがまだフィットされていません。";
  else if (!anySel) why = "表のセルにチェックを入れると、そのピーク面積がここに点で表示されます。各ファイルで 1 本でも複数本でも選べます。列見出しの「全選択」で同じピークを全ファイル分まとめて選び、「線」で点を結べます。";
  else if (!series.length) why = qty === "ratio" ? "選んだ点のファイルに基準ピークがありません。基準ピークを指定するか、比較する量を「面積」にしてください。" : "表示できる点がありません。";
  const f = S.trendFig, card = $("trendCard"), q = k => card.querySelector(`[data-k="${k}"]`), warns = [];
  const defTitle = `${QTY_LABEL[qty]}の推移`;
  renderTrendSettings(series);
  card.querySelector(".savebar").dataset.base = f.title || defTitle;
  q("title").placeholder = defTitle;
  if (document.activeElement !== q("title")) q("title").value = f.title;
  $("trend").hidden = !!why; $("trendEmpty").hidden = !why; $("trendEmpty").textContent = why;
  if (why) { Plotly.purge("trend"); return; }
  const showErr = $("showErr").checked, tr = [];
  const rank = new Map(byOrder(f.order, series.map(s => seriesKey(s.g))).map((k, i) => [k, i + 1]));
  for (const s of series) {
    const color = PALETTE[s.k % PALETTE.length], label = f.names[seriesKey(s.g)] || groupLabel(s.g);
    tr.push({ x: s.pts.map(o => o.x), y: s.pts.map(o => o.v), name: esc(label), legendgroup: `g${s.k}`, legendrank: rank.get(seriesKey(s.g)), mode: "markers", type: "scatter",
      // "not detected" points (0) are drawn as open circles
      marker: { size: 9, color, symbol: s.pts.map(o => (o.zero ? "circle-open" : "circle")), line: { width: s.pts.map(o => (o.zero ? 2 : 1)), color: s.pts.map(o => (o.zero ? color : "#ffffff")) } },
      error_y: { type: "data", array: s.pts.map(o => o.e), visible: showErr, color, thickness: 1, width: 3 },
      customdata: s.pts.map(o => [o.file, o.peak]), hovertemplate: `%{customdata[0]}<br>%{customdata[1]}: %{y:.4g}<extra></extra>` });
    if (s.line) { // join the points in axis order; several files at one value are joined through their mean
      const byX = new Map();
      for (const o of s.pts) { if (!byX.has(o.order)) byX.set(o.order, { x: o.x, vs: [] }); byX.get(o.order).vs.push(o.v); }
      const ms = [...byX.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => ({ x: m.x, y: m.vs.reduce((a, b) => a + b, 0) / m.vs.length }));
      tr.push({ x: ms.map(m => m.x), y: ms.map(m => m.y), legendgroup: `g${s.k}`, showlegend: false, mode: "lines", type: "scatter", line: { color, width: 1.6 }, hoverinfo: "skip" });
    }
  }
  // automatic ranges: x spans every defined axis value (even ones without points), y spans the points and their error bars
  const num = S.axis.kind === "num";
  if (f.xAuto && num) { const vs = S.axis.points.map(p => p.v), nx = niceAxis(Math.min(...vs), Math.max(...vs), 8, false); if (nx) Object.assign(f, { xMin: nx.min, xMax: nx.max, xStep: nx.step }); }
  let y0 = Infinity, y1 = -Infinity;
  for (const s of series) for (const o of s.pts) { const e = showErr ? o.e || 0 : 0; y0 = Math.min(y0, o.v - e); y1 = Math.max(y1, o.v + e); }
  if (f.yAuto) { const ny = niceAxis(y0, y1, 6, true); if (ny) Object.assign(f, { yMin: ny.min, yMax: ny.max, yStep: ny.step }); }
  q("xTitle").placeholder = axisTitle(); q("yTitle").placeholder = QTY_LABEL[qty];
  ["xAuto", "xMin", "xMax", "xStep"].forEach(k => { q(k).disabled = !num; });
  card.querySelector(".xcat-note").hidden = num;
  if (!card.contains(document.activeElement)) { // never overwrite a field being edited
    FIG_NUM.forEach(k => { if (q(k)) q(k).value = Number.isFinite(f[k]) ? f[k] : ""; });
    FIG_BOOL.forEach(k => { if (q(k)) q(k).checked = !!f[k]; });
  }
  const warn = m => warns.push(m), xt = f.xTitle || axisTitle(), yt = f.yTitle || QTY_LABEL[qty], T = figText(f);
  const xaxis = num ? ovAxis(xt, f.xMin, f.xMax, f.xStep, false, f.grid, warn, T)
    : { ...ovAxis(xt, NaN, NaN, NaN, false, f.grid, warn, T), type: "category", categoryorder: "array", categoryarray: S.axis.points.map(p => p.label), range: [-0.5, S.axis.points.length - 0.5], autorange: false };
  const yaxis = ovAxis(yt, f.yMin, f.yMax, f.yStep, false, f.grid, warn, T);
  // a little room beyond the automatic range so points on its ends are not cut in half
  if (f.xAuto && num && xaxis.range) { const pad = (f.xMax - f.xMin) * 0.04; xaxis.range = [f.xMin - pad, f.xMax + pad]; }
  if (f.yAuto && yaxis.range) { const pad = (f.yMax - f.yMin) * 0.04; yaxis.range = [f.yMin - pad, f.yMax + pad]; }
  const msg = card.querySelector(".figmsg"); msg.textContent = warns.join(" "); msg.classList.toggle("warn", warns.length > 0);
  const { layout } = plotBase();
  Plotly.react("trend", tr, { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font: { ...layout.font, size: T.fs, color: "#000000" },
    margin: T.margin, title: { text: esc(f.title || defTitle), font: { size: T.title, color: "#18222b" }, x: 0.02 },
    showlegend: f.legend, legend: legendOf(f, T), xaxis, yaxis }, PCFG);
}
// the trend graph's own settings: same fields as a spectrum figure, legend names per plotted peak
const trendDefaults = () => ({ title: "", xTitle: "", yTitle: "", xMin: NaN, xMax: NaN, xStep: NaN, yMin: NaN, yMax: NaN, yStep: NaN,
  xAuto: true, yAuto: true, grid: true, legend: true, fontSize: 12, expW: NaN, expH: NaN, legendPos: "right", names: {}, order: [], open: false });
S.trendFig = trendDefaults(); S.cmpLayout = { show: "both", cols: 1 };
const seriesKey = g => g.name || sig(g.mean, 4); // legend names follow the peak, by its name or rounded centre
function renderTrendSettings(series) {
  const f = S.trendFig, box = $("trendSet");
  const byKey = new Map(series.map(s => [seriesKey(s.g), s]));
  const rows = byOrder(f.order, [...byKey.keys()]).map(k => { const s = byKey.get(k), label = groupLabel(s.g);
    return [k, label, PALETTE[s.k % PALETTE.length], { value: f.names[k] || "", placeholder: label }]; });
  const key = rows.map(r => r[0]).join("|");
  if (box.dataset.sig === key && box.innerHTML) return; // rebuilt only when the plotted peaks or their order change
  box.dataset.sig = key; box.open = !!f.open;
  box.innerHTML = settingsHTML(f, legendRows(rows) || '<span class="hint">グラフに入れたピークがありません。</span>', true);
}
const ovDefaultName = sp => sp.name + (ptOf(sp) ? ` (${ptText(sp)})` : "");
// "nice" axis numbers: a step of 1, 2, 2.5 or 5 × 10ⁿ giving about `target` ticks, and a range snapped outward to that step
const tidy = v => +v.toPrecision(12);
function niceStep(span, target) {
  if (!(span > 0)) return 1;
  const raw = span / target, mag = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / mag;
  return tidy((n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag);
}
function niceAxis(min, max, target, fromZero) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (fromZero && min >= 0 && min < 0.3 * max) min = 0; // intensity plots read best from zero
  if (min === max) { min -= 1; max += 1; }
  const step = niceStep(max - min, target);
  return { min: tidy(Math.floor(min / step + 1e-9) * step), max: tidy(Math.ceil(max / step - 1e-9) * step), step };
}
// one axis of a spectrum figure: black box frame, optional fixed range, ticks every `step`, grey gridlines on the major ticks
function ovAxis(title, min, max, step, reversed, grid, warn, T = figText({})) {
  const a = { title: { text: esc(title), font: { size: T.title, color: "#000000" } }, showline: true, linecolor: "#000000", linewidth: 1, mirror: true,
    ticks: "outside", ticklen: 5, tickcolor: "#000000", tickfont: { family: "IBM Plex Mono, monospace", size: T.tick, color: "#000000" },
    showgrid: grid, gridcolor: "#d6dde2", gridwidth: 1, zeroline: false };
  const hasRange = Number.isFinite(min) && Number.isFinite(max) && min !== max;
  if (hasRange) { const lo = Math.min(min, max), hi = Math.max(min, max); a.range = reversed ? [hi, lo] : [lo, hi]; a.autorange = false; }
  else a.autorange = reversed ? "reversed" : true;
  if (Number.isFinite(step) && step > 0) {
    const span = hasRange ? Math.abs(max - min) : Infinity;
    if (span / step > 400) warn(`${title || "軸"}の目盛り間隔が細かすぎるため、自動にしています。`);
    else { a.tickmode = "linear"; a.dtick = step; a.tick0 = hasRange ? Math.min(min, max) : 0; }
  }
  return a;
}

/* ---------- spectrum figures: any number, each with its own samples and settings ---------- */
// samples: null = every file (including ones added later); otherwise the chosen file ids
// mode: "raw" = measured intensity; "area" / "height" = baseline-subtracted intensity divided by the reference peak's area / height
const figDefaults = () => ({ title: "", samples: null, mode: "raw", xTitle: "", yTitle: "", xMin: NaN, xMax: NaN, xStep: NaN, yMin: NaN, yMax: NaN, yStep: NaN,
  xAuto: true, yAuto: true, grid: true, legend: true, offset: true, showRef: true, refLabel: "", refStyle: "all", fontSize: 12, expW: NaN, expH: NaN,
  legendPos: "right", names: {}, order: [], open: false });
// where the legend sits: outside on the right (Plotly's default), or inside a corner of the plot
const LEGEND_POS = [["right", "グラフの右 (外側)"], ["tr", "グラフ内の右上"], ["tl", "グラフ内の左上"], ["br", "グラフ内の右下"], ["bl", "グラフ内の左下"]];
function legendOf(f, T) {
  const L = { font: { size: T.tick, color: "#000000" }, bgcolor: "rgba(255,255,255,0.85)" }, p = f.legendPos || "right";
  if (p === "right") return L;
  return { ...L, x: p[1] === "r" ? 0.99 : 0.01, xanchor: p[1] === "r" ? "right" : "left", y: p[0] === "t" ? 0.99 : 0.01, yanchor: p[0] === "t" ? "top" : "bottom",
    bordercolor: "#c8d0d6", borderwidth: 1 };
}
const REF_STYLES = [["all", "点線 + ▼ + 名前"], ["line", "点線 + 名前"], ["mark", "▼ + 名前"], ["nolabel", "点線 + ▼ (名前なし)"]];
// legend order: the keys in `order` come first in that order, any others after them in their natural order
function byOrder(order, keys) {
  const pos = new Map((order || []).map((k, i) => [String(k), i]));
  return keys.map((k, i) => [k, pos.has(String(k)) ? pos.get(String(k)) : 1e6 + i]).sort((a, b) => a[1] - b[1]).map(a => a[0]);
}
const legendRows = rows => rows.map(([k, label, color, ph], i, all) => `<label data-row="${esc(k)}"><span class="sw2" style="background:${color}"></span>
      <input type="text" data-name="${esc(k)}" value="${esc(ph.value)}" placeholder="${esc(ph.placeholder)}" aria-label="${esc(label)} の凡例名" autocomplete="off">
      <small>${esc(label)}</small>
      <span class="ordbtns"><button type="button" data-ord="up" data-key="${esc(k)}" ${i === 0 ? "disabled" : ""} aria-label="${esc(label)} を上へ" title="上へ">↑</button><button type="button" data-ord="down" data-key="${esc(k)}" ${i === all.length - 1 ? "disabled" : ""} aria-label="${esc(label)} を下へ" title="下へ">↓</button></span></label>`).join("");
const FIG_NUM = ["xMin", "xMax", "xStep", "yMin", "yMax", "yStep"], FIG_BOOL = ["xAuto", "yAuto", "grid", "legend", "offset", "showRef"];
// text size (px, on screen and in saved images) and the size of a saved image (px; empty = as on screen)
const FIG_SIZE = ["fontSize", "expW", "expH"];
const fontOf = f => (Number.isFinite(f.fontSize) && f.fontSize >= 6 && f.fontSize <= 48 ? f.fontSize : 12);
// title, ticks/legend and margins follow the base text size
function figText(f) {
  const fs = fontOf(f), k = fs / 12;
  return { fs, tick: Math.max(6, fs - 1), title: fs + 1, margin: { l: Math.round(66 * k), r: 16, t: Math.round(34 * k), b: Math.round(50 * k) } };
}
S.figs.push({ id: S.nextFigId++, ...figDefaults(), open: true }); // start with one figure showing every file
const figSpecs = (f, all) => (f.samples === null ? all : all.filter(sp => f.samples.includes(sp.id)));
const figTitle = (f, i) => f.title || `図 ${i + 1}`;
const colorOfSpec = (sp, all) => PALETTE[Math.max(0, all.indexOf(sp)) % PALETTE.length]; // a file keeps its colour in every figure
const saveBarHTML = (target, base) => `<span class="savebar" data-target="${target}" data-base="${esc(base)}"></span>`;
// the "axes, ticks and legend" panel shared by spectrum figures and the trend graph (isTrend: no offset option, a note for label axes)
function settingsHTML(f, namesHTML, isTrend, isDiff) {
  const num = k => (Number.isFinite(f[k]) ? f[k] : "");
  const box = (k, label) => `<label class="c"><input type="checkbox" data-k="${k}" ${f[k] ? "checked" : ""}>${label}</label>`;
  const field = (k, label) => `<label class="f">${label}<input type="number" step="any" data-k="${k}" value="${num(k)}"></label>`;
  return `<summary>軸・目盛り・凡例の設定</summary>
      <div class="ov-grid">
        <fieldset><legend>軸の名前</legend>
          <label class="f">横軸名<input type="text" data-k="xTitle" value="${esc(f.xTitle)}" autocomplete="off"></label>
          <label class="f">縦軸名<input type="text" data-k="yTitle" value="${esc(f.yTitle)}" autocomplete="off"></label></fieldset>
        <fieldset><legend>横軸の範囲と目盛り</legend>${box("xAuto", "自動 (データから決める)")}
          <div class="row3">${field("xMin", "最小")}${field("xMax", "最大")}${field("xStep", "目盛り間隔")}</div>
          ${isTrend ? '<p class="hint xcat-note" hidden>横軸がラベルのときは、範囲と目盛りは指定できません。</p>' : ""}</fieldset>
        <fieldset><legend>縦軸の範囲と目盛り</legend>${box("yAuto", "自動 (データから決める)")}
          <div class="row3">${field("yMin", "最小")}${field("yMax", "最大")}${field("yStep", "目盛り間隔")}</div></fieldset>
        <fieldset><legend>表示</legend>${box("grid", "目盛り線 (主目盛りの位置)")}${box("legend", "凡例")}
          <label class="f">凡例の位置<select data-k="legendPos">${LEGEND_POS.map(([v, l]) => `<option value="${v}" ${(f.legendPos || "right") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>${isTrend ? "" : box("offset", "縦にずらして重ねる") + (isDiff ? box("zero", "差スペクトルの 0 の線") : "") + box("showRef", isDiff ? "元のスペクトルの基準ピーク (Si など) の位置を表示" : "基準ピーク (Si など) の位置を表示") + `
          <label class="f">基準ピークの表記<input type="text" data-k="refLabel" value="${esc(f.refLabel || "")}" placeholder="自動 (ピーク名)" autocomplete="off"></label>
          <label class="f">基準ピークの描き方<select data-k="refStyle">${REF_STYLES.map(([v, l]) => `<option value="${v}" ${(f.refStyle || "all") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <p class="hint">表記に {pos} と書くとその位置の数値が入ります (例: Si(111) {pos}°)。</p>`}</fieldset>
        <fieldset><legend>文字と保存サイズ</legend>
          <label class="f">文字の大きさ (px)<input type="number" min="6" max="48" step="1" data-k="fontSize" value="${fontOf(f)}"></label>
          <div class="row2"><label class="f">保存時の幅 (px)<input type="number" min="100" max="6000" step="10" data-k="expW" value="${num("expW")}" placeholder="画面と同じ"></label>
            <label class="f">保存時の高さ (px)<input type="number" min="100" max="6000" step="10" data-k="expH" value="${num("expH")}" placeholder="画面と同じ"></label></div>
          <p class="hint">文字の大きさは画面と保存画像の両方に効きます。保存時の幅・高さを空欄にすると画面の大きさで保存します。解像度 (2×, 4×) はこの大きさに掛かります。</p></fieldset>
      </div>
      <fieldset><legend>凡例名と並び順</legend><div class="ov-names">${namesHTML}</div>
        <p class="hint">↑↓ で凡例の並び順を変えられます。<button type="button" class="linkish" data-ord="reset">元の順に戻す</button></p></fieldset>
      <p class="status figmsg" role="status"></p>
      <div class="btns"><button type="button" data-figact="reset">${isTrend ? "このグラフ" : "この図"}の設定を初期値に戻す</button></div>
      <p class="hint">「自動」のあいだは、データの範囲からきりのよい最小・最大・目盛り間隔 (1, 2, 2.5, 5 × 10ⁿ) を決めて入力欄に表示します。数値を書き換えるとその軸は手動になります。軸名と凡例名は空欄なら自動です。</p>`;
}
function figCardHTML(f, i, all) {
  const shown = figSpecs(f, all);
  const bySid = new Map(shown.map(sp => [String(sp.id), sp]));
  const names = legendRows(byOrder(f.order, [...bySid.keys()]).map(k => { const sp = bySid.get(k);
    return [k, sp.name, colorOfSpec(sp, all), { value: f.names[sp.id] || "", placeholder: ovDefaultName(sp) }]; })) || '<span class="hint">表示するデータがありません。</span>';
  return `<article class="figcard" data-fig="${f.id}">
    <div class="fighead">
      <label class="f figname">図の名前<input type="text" data-k="title" value="${esc(f.title)}" placeholder="図 ${i + 1}" autocomplete="off"></label>
      <label class="f figmode">縦軸の値
        <select data-k="mode">
          <option value="raw" ${f.mode === "raw" ? "selected" : ""}>生データ</option>
          <option value="area" ${f.mode === "area" ? "selected" : ""}>基準ピークの面積で規格化 (面積 = 基準比)</option>
          <option value="height" ${f.mode === "height" ? "selected" : ""}>基準ピークの高さで規格化 (頂点 = 1)</option>
        </select>
      </label>
      <div class="btns">${saveBarHTML(`fig-${f.id}`, figTitle(f, i))}<button type="button" data-figact="dup">複製</button>
        <button type="button" class="danger" data-figact="del" ${S.figs.length === 1 ? "disabled" : ""}>削除</button></div>
    </div>
    <fieldset class="figsamples"><legend>表示するデータ</legend>
      <label class="c"><input type="checkbox" data-allsamples ${f.samples === null ? "checked" : ""}>すべてのファイル (後から追加したファイルも含む)</label>
      <div class="chips">${all.map(sp => `<label class="chip"><input type="checkbox" data-sample="${sp.id}" ${shown.includes(sp) ? "checked" : ""} ${f.samples === null ? "disabled" : ""}>
        <span class="sw2" style="background:${colorOfSpec(sp, all)}"></span>${esc(sp.name)}</label>`).join("")}</div>
    </fieldset>
    <div class="plotbox figure"><div class="cplot" id="fig-${f.id}"></div><div class="placeholder figempty" hidden>表示するデータを選んでください。</div></div>
    <details class="ovset" ${f.open ? "open" : ""}>${settingsHTML(f, names, false)}</details>
  </article>`;
}
function renderFigures(all) {
  const list = $("figList");
  // rebuild the cards only when figures, files or sample choices change, so typing in a card is never interrupted
  const sig = S.figs.map(f => `${f.id}:${f.samples === null ? "*" : f.samples.join(".")}`).join(",") + "|" + all.map(sp => `${sp.id}:${ovDefaultName(sp)}`).join(",");
  if (list.dataset.sig !== sig) { list.dataset.sig = sig; list.innerHTML = S.figs.map((f, i) => figCardHTML(f, i, all)).join(""); fillSaveBars(list); }
  S.figs.forEach((f, i) => renderFigure(f, i, all));
  scheduleAutosave();
}
function renderFigure(f, i, all) {
  const card = $("figList").querySelector(`[data-fig="${f.id}"]`);
  if (!card) return;
  const q = k => card.querySelector(`[data-k="${k}"]`), warns = [];
  const plotDiv = $(`fig-${f.id}`), empty = card.querySelector(".figempty");
  card.querySelector(`[data-figact="del"]`).disabled = S.figs.length === 1;
  card.querySelector(".savebar").dataset.base = figTitle(f, i);
  q("mode").value = f.mode;
  // normalized views need a fit and a reference peak in each file; files without them are left out and named
  const chosen = figSpecs(f, all), skipped = [];
  const series = chosen.map(sp => {
    const c = curveOf(sp, f.mode);
    if (c.err) { skipped.push(sp.name); return null; }
    return { sp, ...c };
  }).filter(Boolean);
  const specs = series.map(s => s.sp);
  plotDiv.hidden = !specs.length; empty.hidden = !!specs.length;
  empty.textContent = chosen.length ? "規格化するには、表示するファイルをフィットして基準ピーク (面積 = 1) を選んでください。" : "表示するデータを選んでください。";
  if (skipped.length) warns.push(`基準ピークが無い (またはフィットしていない) ため表示していないファイル: ${skipped.join(", ")}`);
  if (!specs.length) { Plotly.purge(plotDiv); const m = card.querySelector(".figmsg"); m.textContent = warns.join(" "); m.classList.toggle("warn", warns.length > 0); return; }
  const kind0 = specs[0].kind || "generic";
  const yBase = f.mode === "area" ? "Normalized intensity (/ A_ref)" : f.mode === "height" ? "Normalized intensity (/ I_ref)" : "Intensity";
  let step = 0;
  if (f.offset) for (const { y } of series) if (y.length) step = Math.max(step, 0.35 * (arrMax(y) - arrMin(y)));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const rank = new Map(byOrder(f.order, specs.map(sp => String(sp.id))).map((k, i) => [k, i + 1]));
  const traces = series.map(({ sp, x, y }, k) => {
    const ys = Float64Array.from(y, v => v + k * step);
    if (x.length) { x0 = Math.min(x0, x[0]); x1 = Math.max(x1, x[x.length - 1]); y0 = Math.min(y0, arrMin(ys)); y1 = Math.max(y1, arrMax(ys)); }
    return { x, y: ys, name: esc(f.names[sp.id] || ovDefaultName(sp)), legendrank: rank.get(String(sp.id)), mode: "lines", type: "scatter", line: { width: 1, color: colorOfSpec(sp, all) } };
  });
  const refs = f.showRef ? refMarks(series, traces, all) : [];
  const pad = 0.04 * ((y1 - y0) || 1);
  if (refs.length) y1 = Math.max(y1, ...refs.map(r => r.y + pad * 1.5));
  // automatic axes take nice numbers from the data and show them in the form
  const nx = f.xAuto && niceAxis(x0, x1, 8, false), ny = f.yAuto && niceAxis(y0, y1, 6, true);
  if (nx) Object.assign(f, { xMin: nx.min, xMax: nx.max, xStep: nx.step });
  if (ny) Object.assign(f, { yMin: ny.min, yMax: ny.max, yStep: ny.step });
  q("xTitle").placeholder = xlabelOf(kind0); q("yTitle").placeholder = step ? `${yBase} (offset)` : yBase;
  if (!card.contains(document.activeElement)) { // never overwrite a field being edited
    FIG_NUM.forEach(k => { q(k).value = Number.isFinite(f[k]) ? f[k] : ""; });
    FIG_BOOL.forEach(k => { q(k).checked = !!f[k]; });
  }
  const xt = f.xTitle || xlabelOf(kind0), yt = f.yTitle || (step ? `${yBase} (offset)` : yBase), T = figText(f);
  const xaxis = ovAxis(xt, f.xMin, f.xMax, f.xStep, !!specs[0].st.revx, f.grid, m => warns.push(m), T);
  const yaxis = ovAxis(yt, f.yMin, f.yMax, f.yStep, false, f.grid, m => warns.push(m), T);
  if (f.showRef && !refs.length) warns.push("基準ピークが設定されたファイルが無いため、基準ピークの位置は表示していません。");
  const msg = card.querySelector(".figmsg"); msg.textContent = warns.join(" "); msg.classList.toggle("warn", warns.length > 0);
  const shapes = [], annotations = [];
  drawRefs(f, refs, Math.abs(x1 - x0) || 1, pad, T, traces, shapes, annotations, q);
  const { layout } = plotBase();
  Plotly.react(plotDiv, traces, { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font: { ...layout.font, size: T.fs, color: "#000000" },
    margin: T.margin, title: { text: esc(figTitle(f, i)), font: { size: T.title, color: "#18222b" }, x: 0.02 },
    showlegend: f.legend && specs.length <= 20, legend: legendOf(f, T),
    shapes, annotations, xaxis, yaxis }, PCFG);
}
// reference peak: a dotted line with its name, and a ▼ above the peak in each file
function drawRefs(f, refs, span, pad, T, traces, shapes, annotations, q) {
  const autoRef = [...new Set(refs.map(r => r.name))].join(" / ");
  if (q("refLabel")) q("refLabel").placeholder = autoRef ? `自動: ${autoRef}` : "自動 (ピーク名)";
  if (refs.length) {
    const style = f.refStyle || "all", cs = refs.map(r => r.c);
    const lines = Math.max(...cs) - Math.min(...cs) < 0.02 * span ? [{ c: cs.reduce((a, b) => a + b, 0) / cs.length, color: REF_COLOR }] : refs.map(r => ({ c: r.c, color: r.color }));
    if (style !== "mark") for (const l of lines) shapes.push({ type: "line", xref: "x", yref: "paper", x0: l.c, x1: l.c, y0: 0, y1: 1, layer: "below", line: { color: l.color, width: 1, dash: "dot" } });
    // the label: the user's own wording ({pos} = the position), or the peak name(s)
    const text = f.refLabel ? f.refLabel.split("{pos}").join(sig(lines[0].c, 4)) : autoRef;
    if (style !== "nolabel" && text) annotations.push({ x: lines[0].c, xref: "x", y: 1, yref: "paper", yanchor: "top", xanchor: "left", xshift: 3, showarrow: false, text: esc(text),
      font: { size: T.tick, color: REF_COLOR }, bgcolor: "rgba(255,255,255,0.85)", borderpad: 2 });
    if (style !== "line") traces.push({ x: refs.map(r => r.c), y: refs.map(r => r.y + pad), mode: "markers", type: "scatter", showlegend: false, name: "基準ピーク",
      marker: { symbol: "triangle-down", size: Math.round(T.fs * 0.75), color: refs.map(r => r.color), line: { width: 0 } },
      customdata: refs.map(r => [r.file, r.name]), hovertemplate: `%{customdata[0]}<br>基準 %{customdata[1]}: %{x:.4g}<extra></extra>` });
  }
}
// one file's curve in a figure's y scale; { err } says why it cannot be drawn
function curveOf(sp, mode) {
  if (mode === "raw" || !mode) return working(sp.st, sp);
  const F = sp.fit;
  if (!F) return { err: "フィットしていません" };
  if (mode === "base") return { x: F.x, y: Float64Array.from(F.y, (v, j) => v - F.baseline[j]) };
  const ref = F.peaks.find(p => p.id === sp.refId);
  if (!ref || !(ref.area > 0) || !(ref.h > 0)) return { err: "基準ピークがありません" };
  const div = mode === "area" ? ref.area : ref.h;
  return { x: F.x, y: Float64Array.from(F.y, (v, j) => (v - F.baseline[j]) / div) };
}
const REF_COLOR = "#0f6b74";
// where each drawn file's reference peak sits on its (offset / normalized) curve
function refMarks(series, traces, all) {
  const G = S.gref, out = [];
  series.forEach(({ sp, x }, k) => {
    if (sp.refId == null || !x.length) return;
    const pk = sp.fit?.peaks.find(p => p.id === sp.refId) || sp.peaks.find(p => p.id === sp.refId);
    if (!pk || !Number.isFinite(pk.c)) return;
    const lo = Math.min(x[0], x[x.length - 1]), hi = Math.max(x[0], x[x.length - 1]);
    if (pk.c < lo || pk.c > hi) return;
    let j = 0, best = Infinity;
    for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - pk.c); if (d < best) { best = d; j = i; } }
    out.push({ c: pk.c, y: traces[k].y[j], name: (G.on && G.name) || peakName(sp, sp.refId) || "基準", color: colorOfSpec(sp, all), file: esc(sp.name) });
  });
  return out;
}
// "trend" is the area-trend graph, "d<n>" a difference graph, plain numbers spectrum figures. They live in #cmpGraphs / #diffGraphs and share these handlers.
const figOf = el => { const id = el.closest("[data-fig]")?.dataset.fig;
  return id === "trend" ? S.trendFig : id?.startsWith("d") ? S.dfigs.find(f => `d${f.id}` === id) : S.figs.find(f => f.id === +id); };
const isDfig = f => S.dfigs.includes(f);
const redrawFig = f => (f === S.trendFig ? renderCompare() : isDfig(f) ? renderDiff() : renderFigures(sortedSpecs()));
const onGraphs = (type, fn, capture) => ["cmpGraphs", "diffGraphs"].forEach(id => $(id).addEventListener(type, fn, capture));
$("figAdd").addEventListener("click", () => {
  S.figs.push({ id: S.nextFigId++, ...figDefaults(), open: true });
  renderFigures(sortedSpecs());
  $("figList").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "start" });
});
onGraphs("change", e => {
  const t = e.target, f = figOf(t), all = sortedSpecs();
  if (!f || t.closest("#trendChips")) return; // the peak chips have their own handler
  if (t.hasAttribute("data-alldiffs")) { f.allDiffs = t.checked; if (!t.checked) f.diffIds = S.diffs.map(d => d.id); }
  else if (t.dataset.item) { // difference graphs: one difference ("d<id>") or measured spectrum ("s<id>")
    const id = +t.dataset.item.slice(1), arr = t.dataset.item[0] === "d" ? f.diffIds : f.specIds, at = arr.indexOf(id);
    if (t.checked && at < 0) arr.push(id);
    if (!t.checked && at >= 0) arr.splice(at, 1);
  } else if (t.hasAttribute("data-allsamples")) f.samples = t.checked ? null : all.map(sp => sp.id);
  else if (t.dataset.sample) {
    const id = +t.dataset.sample, cur = new Set(f.samples ?? all.map(sp => sp.id));
    t.checked ? cur.add(id) : cur.delete(id);
    f.samples = all.map(sp => sp.id).filter(x => cur.has(x)); // keep the file-list order
  } else if (t.dataset.name) {
    const v = t.value.trim(); if (v) f.names[t.dataset.name] = v; else delete f.names[t.dataset.name];
  } else if (t.dataset.k) {
    const k = t.dataset.k;
    if (FIG_BOOL.includes(k) || k === "zero") { f[k] = t.checked; t.blur(); }
    else if (FIG_SIZE.includes(k)) {
      const v = parseFloat(t.value);
      f[k] = k === "fontSize" ? (v >= 6 && v <= 48 ? v : 12) : v >= 100 && v <= 6000 ? v : NaN;
      t.value = Number.isFinite(f[k]) ? f[k] : "";
    } else if (FIG_NUM.includes(k)) { f[k] = parseFloat(t.value); f[k.startsWith("x") ? "xAuto" : "yAuto"] = false; }
    else { f[k] = t.value.trim(); if (k === "mode") f.yAuto = true; } // a new scale needs a fresh automatic y range
  } else return;
  redrawFig(f);
});
onGraphs("toggle", e => { const f = e.target.matches?.("details") && figOf(e.target); if (f) f.open = e.target.open; }, true);
const cardOf = f => (f === S.trendFig ? $("trendCard") : document.querySelector(`[data-fig="${isDfig(f) ? "d" : ""}${f.id}"]`));
const rebuildCards = f => { (f === S.trendFig ? $("trendSet") : isDfig(f) ? $("dfList") : $("figList")).dataset.sig = ""; };
// legend order: ↑↓ move a row; the order covers the rows shown now, keys not shown keep their place after them
onGraphs("click", e => {
  const b = e.target.closest("[data-ord]"), f = b && figOf(b);
  if (!f) return;
  e.preventDefault(); // the buttons sit inside <label>s
  const box = b.closest("fieldset").querySelector(".ov-names");
  const keys = [...box.querySelectorAll("[data-row]")].map(r => r.dataset.row);
  if (b.dataset.ord === "reset") f.order = [];
  else {
    const i = keys.indexOf(b.dataset.key), j = b.dataset.ord === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    f.order = [...keys, ...(f.order || []).filter(k => !keys.includes(String(k)))];
  }
  const again = b.dataset.ord !== "reset" && `[data-ord="${b.dataset.ord}"][data-key="${CSS.escape(b.dataset.key)}"]`;
  rebuildCards(f); redrawFig(f);
  if (again) cardOf(f)?.querySelector(again)?.focus(); // keep the keyboard on the moved row
});
onGraphs("click", e => {
  const b = e.target.closest("[data-figact]"), f = b && figOf(b);
  if (!f) return;
  const act = b.dataset.figact;
  if (f === S.trendFig) {
    if (act === "reset") { S.trendFig = { ...trendDefaults(), title: f.title, open: true }; $("trendSet").dataset.sig = ""; renderCompare(); }
    return;
  }
  const list = isDfig(f) ? S.dfigs : S.figs, i = list.indexOf(f), title = isDfig(f) ? dfigTitle(f, i) : figTitle(f, i);
  if (act === "dup") list.splice(i + 1, 0, { ...structuredClone(f), id: isDfig(f) ? S.nextDfigId++ : S.nextFigId++, title: `${title} のコピー` });
  if (act === "del" && list.length > 1) list.splice(i, 1);
  if (act === "reset") Object.assign(f, isDfig(f)
    ? { ...dfigDefaults(), title: f.title, allDiffs: f.allDiffs, diffIds: f.diffIds, specIds: f.specIds, open: true }
    : { ...figDefaults(), title: f.title, samples: f.samples, open: true });
  rebuildCards(f); // settings changed wholesale: rebuild the cards
  redrawFig(f);
});

/* ---------- difference spectra: A − k × B, compared with each other and with the measured spectra ---------- */
const DIFF_COLORS = ["#b8322a", "#5b3aa0", "#0b7a5c", "#b05f00", "#1d3f63", "#a3376e", "#5f6f0e", "#0f6b8f"];
const MODE_Y = { raw: "Intensity", base: "Intensity (baseline-subtracted)", area: "Normalized intensity (/ A_ref)", height: "Normalized intensity (/ I_ref)" };
const MODE_OPTS = [["raw", "生データ"], ["base", "ベースラインを引いた強度 (要フィット)"], ["area", "基準ピークの面積で規格化"], ["height", "基準ピークの高さで規格化 (頂点 = 1)"]];
// allDiffs: every difference (also ones made later); otherwise diffIds. specIds: measured spectra drawn alongside.
const dfigDefaults = () => ({ ...figDefaults(), allDiffs: true, diffIds: [], specIds: [], zero: true });
S.diffs = []; S.nextDiffId = 1; S.diffLayout = { cols: 1 };
S.dfigs = [{ id: 1, ...dfigDefaults(), open: true }]; S.nextDfigId = 2;
const specById = id => S.specs.find(sp => sp.id === id);
const diffColor = d => DIFF_COLORS[Math.max(0, S.diffs.indexOf(d)) % DIFF_COLORS.length];
const dfigTitle = (f, i) => f.title || `差スペクトル ${i + 1}`;
function diffName(d) {
  const A = specById(d.a), B = specById(d.b), k = Number.isFinite(d.k) ? d.k : 1;
  return d.name || `${A ? A.name : "?"} − ${k !== 1 ? `${sig(k, 4)} × ` : ""}${B ? B.name : "?"}`;
}
// y(x) of a curve at the points xs by straight-line interpolation; NaN outside its range. x may run either way.
function interpAt(x, y, xs) {
  const n = x.length, asc = x[0] <= x[n - 1];
  const X = asc ? x : Float64Array.from(x).reverse(), Y = asc ? y : Float64Array.from(y).reverse(), out = new Float64Array(xs.length);
  for (let i = 0; i < xs.length; i++) {
    const v = xs[i];
    if (!(v >= X[0] && v <= X[n - 1])) { out[i] = NaN; continue; }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (X[mid] <= v) lo = mid; else hi = mid; }
    const t = X[hi] === X[lo] ? 0 : (v - X[lo]) / (X[hi] - X[lo]);
    out[i] = Y[lo] + t * (Y[hi] - Y[lo]);
  }
  return out;
}
// A − k × B on A's points where B overlaps, in the given y scale
function diffCurve(d, mode) {
  const A = specById(d.a), B = specById(d.b);
  if (!A || !B) return { err: "元のファイルが閉じられています" };
  const ca = curveOf(A, mode), cb = curveOf(B, mode);
  if (ca.err) return { err: `A: ${ca.err}` };
  if (cb.err) return { err: `B: ${cb.err}` };
  if (ca.x.length < 2 || cb.x.length < 2) return { err: "データ点が足りません" };
  const yb = interpAt(cb.x, cb.y, ca.x), k = Number.isFinite(d.k) ? d.k : 1, x = [], y = [];
  for (let i = 0; i < ca.x.length; i++) if (Number.isFinite(yb[i])) { x.push(ca.x[i]); y.push(ca.y[i] - k * yb[i]); }
  if (x.length < 2) return { err: "A と B の横軸の範囲が重なっていません" };
  return { x: Float64Array.from(x), y: Float64Array.from(y) };
}
function renderDiffTable() {
  const all = sortedSpecs(), tb = $("diffTable");
  const sg = S.diffs.map(d => d.id).join(",") + "|" + all.map(sp => `${sp.id}:${sp.name}`).join(",");
  if (tb.dataset.sig !== sg) {
    tb.dataset.sig = sg;
    const opts = cur => all.map(sp => `<option value="${sp.id}" ${sp.id === cur ? "selected" : ""}>${esc(sp.name)}</option>`).join("") +
      (specById(cur) ? "" : '<option value="" selected>(閉じたファイル)</option>');
    tb.innerHTML = S.diffs.length ? `<thead><tr><th></th><th>名前 (凡例)</th><th>A (引かれる側)</th><th></th><th>k</th><th></th><th>B (引く側)</th><th>計算できる範囲</th><th></th></tr></thead>
      <tbody>${S.diffs.map(d => `<tr data-diff="${d.id}">
        <td><span class="sw2" style="background:${diffColor(d)}"></span></td>
        <td><input type="text" data-dk="name" value="${esc(d.name)}" autocomplete="off" aria-label="差スペクトルの名前"></td>
        <td><select data-dk="a" aria-label="A (引かれる側)">${opts(d.a)}</select></td><td class="op">−</td>
        <td><input type="number" step="any" data-dk="k" value="${d.k}" class="knum" aria-label="倍率 k"></td><td class="op">×</td>
        <td><select data-dk="b" aria-label="B (引く側)">${opts(d.b)}</select></td>
        <td class="dstat"></td>
        <td class="acts"><button type="button" data-dact="swap" title="A と B を入れ替える">⇄ 入れ替え</button><button type="button" class="danger" data-dact="del">削除</button></td></tr>`).join("")}</tbody>`
      : '<tbody><tr><td class="hint">まだ差スペクトルがありません。「＋ 差スペクトルを追加」で作れます。</td></tr></tbody>';
  }
  for (const d of S.diffs) { // default name as the placeholder, and where it can be computed (on the raw data)
    const tr = tb.querySelector(`[data-diff="${d.id}"]`);
    if (!tr) continue;
    tr.querySelector('[data-dk="name"]').placeholder = diffName({ ...d, name: "" });
    const c = diffCurve(d, "raw"), st = tr.querySelector(".dstat");
    st.textContent = c.err || `${sig(Math.min(c.x[0], c.x[c.x.length - 1]), 5)} – ${sig(Math.max(c.x[0], c.x[c.x.length - 1]), 5)} ${UNIT(specById(d.a)?.kind)} (${c.x.length} 点)`;
    st.classList.toggle("warn", !!c.err);
  }
}
function dfigItems(f, all) {
  const diffs = (f.allDiffs ? S.diffs : S.diffs.filter(d => f.diffIds.includes(d.id))).map(d => ({ key: `d${d.id}`, d, label: diffName(d), color: diffColor(d) }));
  const specs = all.filter(sp => f.specIds.includes(sp.id)).map(sp => ({ key: `s${sp.id}`, sp, label: sp.name, ph: ovDefaultName(sp), color: colorOfSpec(sp, all) }));
  return [...diffs, ...specs];
}
function dfigCardHTML(f, i, all) {
  const items = dfigItems(f, all), byK = new Map(items.map(it => [it.key, it]));
  const names = legendRows(byOrder(f.order, items.map(it => it.key)).map(k => { const it = byK.get(k);
    return [k, it.label, it.color, { value: f.names[k] || "", placeholder: it.ph || it.label }]; })) || '<span class="hint">グラフに載せるものがありません。</span>';
  const chip = (key, on, dis, color, label) => `<label class="chip"><input type="checkbox" data-item="${key}" ${on ? "checked" : ""} ${dis ? "disabled" : ""}>
    <span class="sw2" style="background:${color}"></span>${esc(label)}</label>`;
  return `<article class="figcard" data-fig="d${f.id}">
    <div class="fighead">
      <label class="f figname">グラフの名前<input type="text" data-k="title" value="${esc(f.title)}" placeholder="差スペクトル ${i + 1}" autocomplete="off"></label>
      <label class="f figmode">縦軸の値 (引き算もこの値で行います)
        <select data-k="mode">${MODE_OPTS.map(([v, l]) => `<option value="${v}" ${f.mode === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <div class="btns">${saveBarHTML(`dfig-${f.id}`, dfigTitle(f, i))}<button type="button" data-figact="dup">複製</button>
        <button type="button" class="danger" data-figact="del" ${S.dfigs.length === 1 ? "disabled" : ""}>削除</button></div>
    </div>
    <fieldset class="figsamples"><legend>グラフに載せるもの</legend>
      <label class="c"><input type="checkbox" data-alldiffs ${f.allDiffs ? "checked" : ""}>すべての差スペクトル (後から作ったものも含む)</label>
      <div class="chips">${S.diffs.map(d => chip(`d${d.id}`, f.allDiffs || f.diffIds.includes(d.id), f.allDiffs, diffColor(d), diffName(d))).join("") ||
        '<span class="hint">差スペクトルはまだありません。上の表で作ってください。</span>'}</div>
      <span class="tp-label">一緒に比べる元のスペクトル</span>
      <div class="chips">${all.map(sp => chip(`s${sp.id}`, f.specIds.includes(sp.id), false, colorOfSpec(sp, all), sp.name)).join("")}</div>
    </fieldset>
    <div class="plotbox figure"><div class="cplot" id="dfig-${f.id}"></div><div class="placeholder figempty" hidden></div></div>
    <details class="ovset" ${f.open ? "open" : ""}>${settingsHTML(f, names, false, true)}</details>
  </article>`;
}
function renderDiff() {
  renderDiffTable();
  const all = sortedSpecs(), list = $("dfList");
  // rebuild the cards only when graphs, their contents, differences or files change, so typing in a card is never interrupted
  const sg = S.dfigs.map(f => `${f.id}:${f.allDiffs ? "*" : f.diffIds.join(".")}:${f.specIds.join(".")}`).join(",") + "|" +
    S.diffs.map(d => `${d.id}:${diffName(d)}`).join(",") + "|" + all.map(sp => `${sp.id}:${ovDefaultName(sp)}`).join(",");
  if (list.dataset.sig !== sg) { list.dataset.sig = sg; list.innerHTML = S.dfigs.map((f, i) => dfigCardHTML(f, i, all)).join(""); fillSaveBars(list); }
  const g = $("diffGraphs"), two = S.diffLayout.cols === 2, changed = g.classList.contains("cols-2") !== two;
  g.classList.toggle("cols-2", two);
  document.querySelectorAll("[data-dcols]").forEach(b => b.setAttribute("aria-pressed", String(+b.dataset.dcols === S.diffLayout.cols)));
  S.dfigs.forEach((f, i) => renderDiffFigure(f, i, all));
  if (changed) requestAnimationFrame(() => g.querySelectorAll(".cplot").forEach(dv => { if (dv.data) try { Plotly.Plots.resize(dv); } catch {} }));
  scheduleAutosave();
}
function renderDiffFigure(f, i, all) {
  const card = $("dfList").querySelector(`[data-fig="d${f.id}"]`);
  if (!card) return;
  const q = k => card.querySelector(`[data-k="${k}"]`), warns = [], plotDiv = $(`dfig-${f.id}`), empty = card.querySelector(".figempty");
  const msg = card.querySelector(".figmsg"), say = () => { msg.textContent = warns.join(" "); msg.classList.toggle("warn", warns.length > 0); };
  card.querySelector('[data-figact="del"]').disabled = S.dfigs.length === 1;
  card.querySelector(".savebar").dataset.base = dfigTitle(f, i);
  q("mode").value = f.mode;
  const items = dfigItems(f, all), skipped = [];
  const series = items.map(it => {
    const c = it.d ? diffCurve(it.d, f.mode) : curveOf(it.sp, f.mode);
    if (c.err) { skipped.push(`${it.label} (${c.err})`); return null; }
    return { ...it, x: c.x, y: c.y };
  }).filter(Boolean);
  plotDiv.hidden = !series.length; empty.hidden = !!series.length;
  empty.textContent = items.length ? "表示できるものがありません。下の注意を見てください。"
    : S.diffs.length ? "グラフに載せる差スペクトルかスペクトルを選んでください。" : "上の表で差スペクトルを作ってください。";
  if (skipped.length) warns.push(`表示できないもの: ${skipped.join(", ")}`);
  if (!series.length) { Plotly.purge(plotDiv); say(); return; }
  const sp0 = series.find(s => s.sp)?.sp || specById(series[0].d.a), kind0 = sp0?.kind || "generic";
  const onlyDiff = series.every(s => s.d), yBase = (onlyDiff ? "Δ " : "") + (MODE_Y[f.mode] || "Intensity");
  let step = 0;
  if (f.offset && series.length > 1) for (const { y } of series) if (y.length) step = Math.max(step, 0.35 * (arrMax(y) - arrMin(y)));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const rank = new Map(byOrder(f.order, series.map(s => s.key)).map((k, j) => [k, j + 1]));
  const traces = series.map((s, k) => {
    s.off = k * step;
    const ys = Float64Array.from(s.y, v => v + s.off), xa = s.x[0], xb = s.x[s.x.length - 1];
    x0 = Math.min(x0, xa, xb); x1 = Math.max(x1, xa, xb); y0 = Math.min(y0, arrMin(ys)); y1 = Math.max(y1, arrMax(ys));
    if (s.d && f.zero) { y0 = Math.min(y0, s.off); y1 = Math.max(y1, s.off); }
    return { x: s.x, y: ys, name: esc(f.names[s.key] || s.ph || s.label), legendrank: rank.get(s.key), mode: "lines", type: "scatter",
      line: { width: s.d ? 1.6 : 1, color: s.color } };
  });
  const spIdx = series.map((s, k) => (s.sp ? k : -1)).filter(k => k >= 0);
  const refs = f.showRef && spIdx.length ? refMarks(spIdx.map(k => series[k]), spIdx.map(k => traces[k]), all) : [];
  const pad = 0.04 * ((y1 - y0) || 1);
  if (refs.length) y1 = Math.max(y1, ...refs.map(r => r.y + pad * 1.5));
  const nx = f.xAuto && niceAxis(x0, x1, 8, false), ny = f.yAuto && niceAxis(y0, y1, 6, false);
  if (nx) Object.assign(f, { xMin: nx.min, xMax: nx.max, xStep: nx.step });
  if (ny) Object.assign(f, { yMin: ny.min, yMax: ny.max, yStep: ny.step });
  const yDef = step ? `${yBase} (offset)` : yBase;
  q("xTitle").placeholder = xlabelOf(kind0); q("yTitle").placeholder = yDef;
  if (!card.contains(document.activeElement)) { // never overwrite a field being edited
    FIG_NUM.forEach(k => { q(k).value = Number.isFinite(f[k]) ? f[k] : ""; });
    [...FIG_BOOL, "zero"].forEach(k => { q(k).checked = !!f[k]; });
  }
  const T = figText(f);
  const xaxis = ovAxis(f.xTitle || xlabelOf(kind0), f.xMin, f.xMax, f.xStep, !!sp0?.st.revx, f.grid, m => warns.push(m), T);
  const yaxis = ovAxis(f.yTitle || yDef, f.yMin, f.yMax, f.yStep, false, f.grid, m => warns.push(m), T);
  if (f.showRef && spIdx.length && !refs.length) warns.push("元のスペクトルに基準ピークが無いため、基準ピークの位置は表示していません。");
  say();
  const shapes = [], annotations = [];
  if (f.zero) { // the zero level of each difference (one line when they are not offset)
    const zs = [...new Map(series.filter(s => s.d).map(s => [s.off, step ? s.color : "#6b7780"])).entries()];
    for (const [yz, color] of zs) shapes.push({ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y", y0: yz, y1: yz, layer: "below", line: { color, width: 1, dash: "dash" } });
  }
  drawRefs(f, refs, Math.abs(x1 - x0) || 1, pad, T, traces, shapes, annotations, q);
  const { layout } = plotBase();
  Plotly.react(plotDiv, traces, { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font: { ...layout.font, size: T.fs, color: "#000000" },
    margin: T.margin, title: { text: esc(dfigTitle(f, i)), font: { size: T.title, color: "#18222b" }, x: 0.02 },
    showlegend: f.legend && series.length <= 30, legend: legendOf(f, T),
    shapes, annotations, xaxis, yaxis }, PCFG);
}
$("diffAdd").addEventListener("click", () => {
  const all = sortedSpecs();
  if (!all.length) return;
  // a new difference starts as (2nd file) − (1st file); pick the files in its row
  S.diffs.push({ id: S.nextDiffId++, a: all[Math.min(1, all.length - 1)].id, b: all[0].id, k: 1, name: "" });
  renderDiff();
  $("diffTable").querySelector("tbody tr:last-child select")?.focus();
});
$("diffTable").addEventListener("change", e => {
  const t = e.target, tr = t.closest("[data-diff]"), d = tr && S.diffs.find(x => x.id === +tr.dataset.diff), k = t.dataset.dk;
  if (!d || !k) return;
  if (k === "name") d.name = t.value.trim();
  else if (k === "k") { const v = parseFloat(t.value); d.k = Number.isFinite(v) ? v : 1; t.value = d.k; }
  else d[k] = +t.value;
  renderDiff();
});
$("diffTable").addEventListener("click", e => {
  const b = e.target.closest("[data-dact]"), tr = b?.closest("[data-diff]"), d = tr && S.diffs.find(x => x.id === +tr.dataset.diff);
  if (!d) return;
  if (b.dataset.dact === "swap") [d.a, d.b] = [d.b, d.a];
  if (b.dataset.dact === "del") {
    S.diffs.splice(S.diffs.indexOf(d), 1);
    S.dfigs.forEach(f => { f.diffIds = f.diffIds.filter(id => id !== d.id); delete f.names[`d${d.id}`]; });
  }
  $("diffTable").dataset.sig = "";
  renderDiff();
});
$("viewDiff").querySelector(".layoutbar").addEventListener("click", e => {
  const b = e.target.closest("button[data-dcols]");
  if (!b) return;
  S.diffLayout.cols = +b.dataset.dcols;
  renderDiff();
});
$("dfigAdd").addEventListener("click", () => {
  S.dfigs.push({ id: S.nextDfigId++, ...dfigDefaults(), open: true });
  renderDiff();
  $("dfList").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "start" });
});

// which graphs are shown, and whether they sit side by side or stacked
function applyLayout() {
  const L = S.cmpLayout;
  document.querySelectorAll(".layoutbar [data-show]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.show === L.show)));
  document.querySelectorAll(".layoutbar [data-cols]").forEach(b => b.setAttribute("aria-pressed", String(+b.dataset.cols === L.cols)));
  $("trendCard").hidden = L.show === "spectra";
  $("figList").hidden = L.show === "trend";
  $("figAdd").hidden = L.show === "trend";
  const g = $("cmpGraphs"), before = g.className;
  g.classList.toggle("cols-2", L.cols === 2);
  if (g.className !== before || g.dataset.show !== L.show) { // the plots changed size: let them fill their new boxes
    g.dataset.show = L.show;
    requestAnimationFrame(() => document.querySelectorAll("#cmpGraphs .cplot").forEach(d => { if (d.data && !d.closest("[hidden]")) try { Plotly.Plots.resize(d); } catch {} }));
  }
}
document.querySelector(".layoutbar").addEventListener("click", e => {
  const b = e.target.closest("button[data-show], button[data-cols]");
  if (!b) return;
  if (b.dataset.show) S.cmpLayout.show = b.dataset.show; else S.cmpLayout.cols = +b.dataset.cols;
  renderCompare();
});

/* ---------- saving any graph as an image ---------- */
// each save bar: format + resolution + button; exports always use a white background and black text, whatever the theme
const IMG_FORMATS = [["png", "PNG"], ["svg", "SVG"], ["jpeg", "JPEG"]], IMG_SCALES = [[1, "1×"], [2, "2×"], [4, "4× (印刷用)"]];
function fillSaveBars(root = document) {
  root.querySelectorAll(".savebar:not([data-ready])").forEach(bar => {
    bar.dataset.ready = "1";
    bar.innerHTML = `<select class="imgfmt" aria-label="画像の形式">${IMG_FORMATS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
      <select class="imgscale" aria-label="解像度">${IMG_SCALES.map(([v, l]) => `<option value="${v}" ${v === 2 ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button type="button" class="imgsave">画像を保存</button>`;
  });
}
function dataUrlToBlob(url) {
  const i = url.indexOf(","), head = url.slice(5, i), body = url.slice(i + 1), mime = head.split(";")[0];
  const bytes = head.includes("base64") ? Uint8Array.from(atob(body), c => c.charCodeAt(0)) : TE.encode(decodeURIComponent(body));
  return new Blob([bytes], { type: mime });
}
const toastSay = msg => { $("undoBtn").hidden = true; showToast(msg); };
async function exportPlot(target, base, fmt, scale) {
  const gd = $(target);
  if (!gd || gd.hidden || !gd.data?.length || !gd._fullLayout) { toastSay("保存できるグラフがありません。先にグラフを表示してください。"); return; }
  // a figure's own "saved size" wins over its size on screen; the text keeps its px size, so a bigger image reads smaller text
  const f = gd.closest("[data-fig]") ? figOf(gd) : null;
  const w = Math.round(f && Number.isFinite(f.expW) ? f.expW : gd._fullLayout.width), h = Math.round(f && Number.isFinite(f.expH) ? f.expH : gd._fullLayout.height);
  const lay = JSON.parse(JSON.stringify(gd.layout));
  Object.assign(lay, { paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", width: w, height: h, font: { ...(lay.font || {}), color: "#000000" } });
  for (const k of Object.keys(lay)) if (/^[xy]axis\d*$/.test(k)) {
    const a = lay[k];
    a.color = "#000000"; a.linecolor = "#000000"; a.tickcolor = "#000000";
    if (a.gridcolor !== undefined || a.showgrid !== false) a.gridcolor = "#d6dde2";
    a.zerolinecolor = "#d6dde2";
    a.tickfont = { ...(a.tickfont || {}), color: "#000000" };
    if (a.title) a.title = { ...(typeof a.title === "string" ? { text: a.title } : a.title), font: { ...(a.title.font || {}), color: "#000000" } };
  }
  if (lay.legend) lay.legend.font = { ...(lay.legend.font || {}), color: "#000000" };
  if (lay.title?.font) lay.title.font.color = "#18222b";
  const name = `${(base || "graph").replace(/[\\/:*?"<>|]+/g, "_")}_${fmtDate(new Date()).replace(/[: ]/g, "-")}.${fmt === "jpeg" ? "jpg" : fmt}`;
  try {
    await saveFile(name, async () => dataUrlToBlob(await Plotly.toImage({ data: gd.data, layout: lay }, { format: fmt, width: w, height: h, scale: fmt === "svg" ? 1 : scale })), "", toastSay);
  } catch { toastSay("画像を作れませんでした。"); }
}
document.addEventListener("click", e => {
  const b = e.target.closest(".imgsave");
  if (!b) return;
  const bar = b.closest(".savebar");
  exportPlot(bar.dataset.target, bar.dataset.base, bar.querySelector(".imgfmt").value, +bar.querySelector(".imgscale").value);
});
fillSaveBars();
function wideTSV() {
  const { qty, fitted, groups } = compareModel(), withErr = $("showErr").checked;
  if (!fitted.length) return null;
  const head = ["file", axisTitle(), "R2", "reference_center"];
  groups.forEach(g => { head.push(groupLabel(g)); if (withErr) head.push("err"); });
  const lines = [`# quantity=${QTY_LABEL[qty]}\tpeak_match_tolerance=${$("gtol").value}`, head.join("\t")];
  for (const sp of fitted) {
    const ref = sp.fit.peaks.find(p => p.id === sp.refId);
    const row = [sp.name, ptText(sp), +sp.fit.r2.toFixed(6), ref ? +ref.c.toPrecision(6) : ""];
    groups.forEach(g => { // a peak this fitted file lacks counts as 0
      const p = g.map.get(sp.id), q = p ? qtyOf(sp, p, qty) : { v: 0, e: 0 };
      row.push(q ? +q.v.toPrecision(8) : ""); if (withErr) row.push(q ? +q.e.toPrecision(4) : "");
    });
    lines.push(row.join("\t"));
  }
  return lines.join("\n");
}
function longTSV() {
  const { fitted, groups } = compareModel();
  if (!fitted.length) return null;
  const lines = [["file", axisTitle(), "peak_group", "peak_name", "center", "fwhm", "eta", "area", "area_err", "area_percent", "ratio_to_ref", "ratio_err", "is_reference"].join("\t")];
  for (const sp of fitted) {
    const F = sp.fit, ref = F.peaks.find(p => p.id === sp.refId);
    for (const p of [...F.peaks].sort((a, b) => a.c - b.c)) {
      const g = groups.find(gr => gr.map.get(sp.id) === p), rat = ref ? ratioOf(p, ref, F) : null;
      lines.push([sp.name, ptText(sp), g ? +g.mean.toPrecision(6) : "", peakName(sp, p.id), p.c, p.w, p.eta, p.area, p.areaErr, 100 * p.area / F.sum, rat ? rat.r : "", rat ? rat.e : "", p.id === sp.refId ? 1 : 0]
        .map(v => (typeof v === "number" ? +v.toPrecision(8) : v)).join("\t"));
    }
  }
  return lines.join("\n");
}

/* ---------- actions ---------- */
function insertPeak(sp, xv) { // adds a peak near xv (snapped to the local maximum) and invalidates the fit
  const { x, y } = working(sp.st, sp);
  if (x.length < 5 || xv < x[0] || xv > x[x.length - 1]) return null;
  const { guess } = prelim(x, y, sp.st);
  const pk = { id: S.nextPeakId++, ...estimateAt(x, smooth(Float64Array.from(y, (v, i) => v - guess[i])), xv, sp.st.maxw), eta: 0.5 };
  sp.peaks.push(pk);
  sp.peaks.sort((a, b) => a.c - b.c);
  sp.fit = null;
  return pk;
}
function addPeakAt(xv) {
  const pk = insertPeak(activeSpec(), xv);
  if (!pk) return;
  setStatus(`${sig(pk.c, 5)} にピークを追加しました。`);
  render();
}
/* ---------- fit progress (a thin bar under the button) ---------- */
// the iteration count is unknown up front, so progress follows convergence: the fit stops once the relative
// improvement per step drops below 1e-9, so -log10(improvement) going from ~1 to 9 maps onto 0–100 %; it never moves backwards
function fitTracker() {
  let best = 0;
  const t0 = performance.now();
  return (it, rel) => {
    const byConv = rel > 0 ? (-Math.log10(Math.max(rel, 1e-12)) - 1) / 8 : 0;
    best = Math.min(0.99, Math.max(best, byConv, it / 1000));
    return { frac: best, secs: (performance.now() - t0) / 1000 };
  };
}
function showProg(id, frac, text) {
  const box = $(id);
  box.hidden = false;
  const pct = Math.round(frac * 100);
  box.querySelector(".prog-bar span").style.width = `${pct}%`;
  box.querySelector(".prog-bar").setAttribute("aria-valuenow", String(pct));
  box.querySelector(".prog-txt").textContent = text;
}
const hideProg = id => { $(id).hidden = true; };
async function fitActive() {
  const sp = activeSpec();
  if (S.fitting || !sp) return;
  if (!sp.peaks.length) { setStatus("ピークがありません。自動検出するか、グラフをクリックして追加してください。", true); return; }
  setBusy(true);
  setStatus("");
  const track = fitTracker();
  showProg("fitProg", 0, "フィットを準備しています…");
  const F = await fitSpec(sp, { onProgress: (it, sse, rel) => {
    const p = track(it, rel);
    showProg("fitProg", p.frac, `フィット中… ${Math.round(p.frac * 100)}% · 反復 ${it + 1} · ${p.secs.toFixed(1)} 秒`);
  } });
  hideProg("fitProg");
  setBusy(false);
  if (!F) setStatus("この範囲にピークがありません。", true);
  else setStatus(`完了: ${F.iters} 回反復、${F.secs.toFixed(1)} 秒` + (F.atCap ? `。${F.atCap} 本の FWHM が上限に達しています` : ""), F.atCap > 0);
  render();
}
async function bulk(kind) {
  if (S.fitting) return;
  const src = activeSpec(), tol = parseFloat($("ctol").value) || 0;
  const doSet = $("bSet").checked, doPk = $("bPk").checked, doRef = $("bRef").checked;
  if (kind === "apply" && doPk && !src.peaks.length) { setBulk("このファイルにピークがありません。先にピークを検出してください。", true); return; }
  setBusy(true);
  const t0 = performance.now();
  let done = 0, failed = [];
  const list = kind === "apply" ? [src, ...S.specs.filter(s => s !== src)] : S.specs;
  for (const sp of list) {
    const tag = `${done + 1} / ${list.length}  ${sp.name}`;
    let tolHere = 0;
    if (kind === "apply" && sp !== src) {
      if (doSet) sp.st = { ...src.st };
      if (doPk) {
        const map = new Map();
        sp.peaks = src.peaks.map(p => { const q = { ...p, id: S.nextPeakId++ }; map.set(p.id, q.id); return q; });
        sp.refId = doRef && src.refId != null ? map.get(src.refId) ?? null : null;
        tolHere = tol;
      } else if (doRef && src.refId != null) {
        const refC = src.peaks.find(p => p.id === src.refId)?.c;
        const near = sp.peaks.reduce((b, p) => (!b || Math.abs(p.c - refC) < Math.abs(b.c - refC) ? p : b), null);
        sp.refId = near && Math.abs(near.c - refC) <= Math.max(tol, 1e-9) * 3 ? near.id : null;
      }
      sp.fit = null;
    }
    // fit everything at once: each file finds and fits its own peaks (optionally with this file's range, baseline and function)
    if (kind === "detect" && sp !== src && $("bSameSet").checked) { sp.st = { ...src.st }; sp.fit = null; }
    if (kind === "detect" || !sp.peaks.length) detectSpec(sp); // also attaches the common reference peak, if one is set
    if (kind === "apply" && sp === src && sp.fit) { done++; continue; }
    setBulk("");
    showProg("bulkProg", done / list.length, `${tag} をフィット中…`);
    renderTabs();
    const track = fitTracker();
    const F = await fitSpec(sp, { tol: tolHere, onProgress: (it, sse, rel) => {
      const p = track(it, rel), all = (done + p.frac) / list.length;
      showProg("bulkProg", all, `全体 ${Math.round(all * 100)}% · ${tag} (反復 ${it + 1})`);
    } });
    if (!F) failed.push(sp.name);
    done++;
    renderTabs();
  }
  hideProg("bulkProg");
  setBusy(false);
  setBulk(`${list.length} ファイルを処理しました (${((performance.now() - t0) / 1000).toFixed(1)} 秒)。` +
    (failed.length ? ` フィットできなかったファイル: ${failed.join(", ")}` : " 「全データ比較解析」で面積を比べられます。"), failed.length > 0);
  render();
}
function loadFiles(files, { sample = false } = {}) {
  if (!sample) S.specs = S.specs.filter(s => !s.sample);
  const fresh = !S.specs.length, added = [], bad = [];
  for (const { name, text } of files) {
    const parsed = parseFile(name, text);
    if (!parsed.length) { bad.push(name); continue; }
    for (const d of parsed) { const sp = makeSpec(d, S.specs.length + 1); sp.sample = sample; S.specs.push(sp); added.push(sp); }
  }
  if (!added.length) {
    if (bad.length) setBulk(`${bad.join(", ")} から数値データを読み取れませんでした。x, y の 2 列以上の数値があるか確認してください。`, true);
    render(); return [];
  }
  if (fresh) {
    const k = added[0].kind, x = added[0].x;
    $("ctol").value = k === "xrd" ? 0.1 : k === "ir" ? 5 : +((x[x.length - 1] - x[0]) * 0.005).toPrecision(2);
    $("gtol").value = 0.5; // half the wider FWHM is also allowed, so this mainly covers narrow peaks
    $("bRefTol").value = k === "xrd" ? 0.3 : k === "ir" ? 10 : +((x[x.length - 1] - x[0]) * 0.01).toPrecision(2);
  }
  added.forEach(detectSpec);
  S.activeId = added[0].id; S.view = "spec";
  const mixed = new Set(S.specs.map(s => s.kind)).size > 1;
  setBulk(`${added.length} 件を読み込み、ピークを自動検出しました。` + (bad.length ? ` 読めなかったファイル: ${bad.join(", ")}。` : "") +
    (mixed ? " XRD と IR など種類の違うデータが混ざっています。" : ""), bad.length > 0 || mixed);
  render();
  return added;
}
async function readFiles(fileList) {
  const files = [];
  for (const f of fileList) files.push({ name: f.name, text: decode(await f.arrayBuffer()) });
  files.sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true }));
  loadFiles(files);
}
async function copyText(text, what, statusFn = setStatus) {
  try { await navigator.clipboard.writeText(text); statusFn(`${what}をコピーしました。Excel に貼り付けできます。`); $("copybox").hidden = true; }
  catch { const box = $("copybox"); box.hidden = false; box.value = text; box.focus(); box.select(); statusFn("自動コピーできなかったため、ページ下部の欄を選択しました。Ctrl+C でコピーしてください。", true); }
}
function peakTSV(sp) {
  const F = sp.fit;
  if (!F) return null;
  const ref = F.peaks.find(p => p.id === sp.refId);
  const head = ["peak", "name", "center", "center_err", "fwhm", "fwhm_err", "height", "height_err", "eta", "area", "area_err", "area_percent", "area_in_range", "ratio_to_ref", "ratio_err"];
  const lines = [`# file=${sp.name}\tmodel=${F.model}\tbaseline=${F.bl}\tR2=${F.r2.toFixed(6)}${ref ? `\treference=${peakLabel(sp, ref.id)} (area = 1)` : ""}`, head.join("\t")];
  F.peaks.forEach(p => {
    const rat = ref ? ratioOf(p, ref, F) : null;
    lines.push([peakNo(sp, p.id), peakName(sp, p.id), p.c, p.ec, p.w, p.ew, p.h, p.eh, p.eta, p.area, p.areaErr, 100 * p.area / F.sum, p.inRange,
      rat ? rat.r : "", rat ? rat.e : ""].map(v => (typeof v === "number" ? +v.toPrecision(8) : v)).join("\t"));
  });
  lines.push(["total", "", "", "", "", "", "", "", "", +F.sum.toPrecision(8), "", 100].join("\t"));
  return lines.join("\n");
}
function curveTSV(sp) {
  const F = sp.fit;
  if (!F) return null;
  const out = [["x", "y_data", "y_fit", "baseline", "residual", ...F.peaks.map((p, i) => "peak" + (i + 1))].join("\t")];
  for (let i = 0; i < F.x.length; i++) out.push([F.x[i], F.y[i], F.yfit[i], F.baseline[i], F.resid[i], ...F.peaks.map(p => p.comp[i] + F.baseline[i])].map(v => +v.toPrecision(7)).join("\t"));
  return out.join("\n");
}

/* ---------- names & reference across files ---------- */
// copy peak names and the reference choice from the open file to the nearest peak (within the match tolerance) in every other file
function alignNamesRef() {
  const src = activeSpec(), tol = parseFloat($("gtol").value) || (parseFloat($("ctol").value) || 0) * 1.5;
  const marked = src.peaks.filter(p => p.name || p.id === src.refId);
  if (!marked.length) { setBulk("このファイルに名前付きのピークも基準ピークもありません。表の「名前」か「基準 (=1)」を先に設定してください。", true); return; }
  let hits = 0, misses = [];
  for (const sp of S.specs) {
    if (sp === src) continue;
    for (const p of marked) {
      const near = sp.peaks.reduce((b, q) => (!b || Math.abs(q.c - p.c) < Math.abs(b.c - p.c) ? q : b), null);
      if (!near || Math.abs(near.c - p.c) > tol) { misses.push(`${sp.name}: ${p.name || "基準"} (${sig(p.c, 5)})`); continue; }
      if (p.name) near.name = p.name;
      if (p.id === src.refId) sp.refId = near.id;
      hits++;
    }
  }
  setBulk(`${hits} 件の名前・基準をそろえました (許容幅 ±${sig(tol, 3)})。` + (misses.length ? ` 対応するピークが見つからなかったもの: ${misses.slice(0, 6).join(" / ")}${misses.length > 6 ? " ほか" : ""}` : ""), misses.length > 0);
  render();
}

// set (or clear) the reference in every file: the peak nearest to the given position within ±tol, optionally renamed
function bulkRef(clear) {
  if (clear) {
    S.gref = { ...S.gref, on: false };
    S.specs.forEach(sp => { sp.refId = null; });
    setBulk(`共通の基準をやめ、${S.specs.length} ファイルの基準ピークを解除しました。`);
    render(); return;
  }
  const pos = parseFloat($("bRefPos").value), tol = parseFloat($("bRefTol").value), name = $("bRefName").value.trim();
  if (!Number.isFinite(pos)) { setBulk("基準ピークの位置を入力してください。", true); return; }
  if (!(tol > 0)) { setBulk("探す範囲 (±) に 0 より大きい値を入れてください。", true); return; }
  // from now on every file uses this reference: the ones loaded now, and any added or re-detected later
  S.gref = { on: true, pos, tol, name, add: $("bRefAdd").checked };
  let hits = 0; const misses = [], added = [];
  for (const sp of S.specs) {
    const r = applyGlobalRef(sp);
    if (!r) { misses.push(sp.name); continue; }
    if (r === 2) added.push(sp.name);
    hits++;
  }
  const u = UNIT(S.specs[0]?.kind);
  setBulk(`${sig(pos, 6)} ${u} 付近のピーク${name ? ` 「${name}」` : ""}を全ファイル共通の基準にしました (${hits} / ${S.specs.length} ファイル)。` +
    (added.length ? ` ピークが無かったため追加したファイル (フィットが必要): ${added.join(", ")}。` : "") +
    (misses.length ? ` 基準を付けられなかったファイル: ${misses.join(", ")}` : ""), misses.length > 0 || added.length > 0);
  render();
}
function renderGref() {
  const G = S.gref, el = $("grefState"), u = UNIT(S.specs[0]?.kind);
  el.classList.toggle("on", !!G.on);
  el.innerHTML = G.on
    ? `<span class="refbadge">共通の基準</span> <b>${esc(G.name || "(名前なし)")}</b> · ${sig(G.pos, 6)} ${u} ± ${sig(G.tol, 3)} — 全ファイルで有効`
    : "共通の基準は未設定です。位置 (と名前) を入れて「共通の基準にして全ファイルに付ける」を押してください。";
}

/* ---------- reports ---------- */
const MODEL_LABEL = { pvoigt: "擬Voigt (Lorentz 比 η もフィット)", gauss: "Gauss", lorentz: "Lorentz" };
const fmtDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const pm = (v, e, d = 5) => `${sig(v, d)} ± ${sig(e, 2)}`;
function blLabel(st) {
  if (st.bl === "als") return `ALS 法 (λ = 1e${+(+st.lam).toFixed(2)}, p = ${st.p})、フィット前に差し引き`;
  return st.bl === "linear" ? "直線 (ピークと同時にフィット)" : "なし";
}
function conditionRows(sp) {
  const F = sp.fit, st = F.st, u = UNIT(sp.kind), ref = F.peaks.find(p => p.id === sp.refId);
  return [
    ["データ範囲", `${sig(F.x[0], 6)} – ${sig(F.x[F.x.length - 1], 6)} ${u} (${F.x.length} 点)`],
    ["強度の符号反転", st.invert ? "あり" : "なし"],
    ["ベースライン", blLabel(st)],
    ["ピーク関数", MODEL_LABEL[st.model]],
    ["FWHM の上限", Number.isFinite(st.maxw) && st.maxw > 0 ? `${st.maxw} ${u}` : "なし"],
    ["ピーク中心の制約", F.tol > 0 ? `コピー元の位置 ± ${F.tol} ${u}` : "なし"],
    ["フィット方法", `Levenberg–Marquardt 法、${F.iters} 回反復`],
    ["R² (ピーク成分)", F.r2.toFixed(5)],
    ["フィット面積の合計", sig(F.sum, 6)],
    ["実測 − ベースラインの積分", sig(F.dataInt, 6)],
    ["基準ピーク (面積 = 1)", ref ? `${peakLabel(sp, ref.id)} (${sig(ref.c, 6)} ${u})、面積 ${pm(ref.area, ref.areaErr, 6)}` : "未指定"],
    ["フィット日時", fmtDate(F.at)],
  ];
}
function peakRows(sp) {
  const F = sp.fit, ref = F.peaks.find(p => p.id === sp.refId);
  return [...F.peaks].sort((a, b) => a.c - b.c).map(p => {
    const rat = ref ? ratioOf(p, ref, F) : null;
    return { no: peakNo(sp, p.id), name: peakName(sp, p.id), p, rat, isRef: p.id === sp.refId, pct: 100 * p.area / F.sum };
  });
}
const PEAK_HEAD = ["#", "名前", "中心", "FWHM", "高さ", "η", "面積", "面積 %", "基準比 (基準 = 1)"];
const peakCells = (r, model) => [r.no, r.name || "", pm(r.p.c, r.p.ec, 6), pm(r.p.w, r.p.ew, 4), sig(r.p.h, 4),
  model === "pvoigt" ? r.p.eta.toFixed(3) : model === "gauss" ? "0" : "1", pm(r.p.area, r.p.areaErr, 6), r.pct.toFixed(2),
  r.rat ? (r.isRef ? "1 (基準)" : pm(r.rat.r, r.rat.e, 4)) : "—"];
function reportFigure(sp) { // fixed light palette: the report is a document, not the themed UI
  const F = sp.fit, x = F.x, base = F.baseline, tr = [];
  tr.push({ x, y: F.y, mode: "markers", type: "scatter", name: "data", marker: { size: 3, color: "#7a8690" } });
  if (F.st.bl !== "none") tr.push({ x, y: base, mode: "lines", name: "baseline", line: { color: "#5d6b76", dash: "dash", width: 1 } });
  const ann = [];
  for (const p of F.peaks) {
    const s = lowerBound(x, p.c - 8 * p.w), e = Math.min(x.length, Math.max(s + 2, lowerBound(x, p.c + 8 * p.w))), px = [], py = [];
    for (let i = s; i < e; i++) { px.push(x[i]); py.push(p.comp[i] + base[i]); }
    for (let i = e - 1; i >= s; i--) { px.push(x[i]); py.push(base[i]); }
    const isRef = p.id === sp.refId;
    tr.push(isRef
      ? { x: px, y: py, fill: "toself", mode: "lines", line: { width: 2, color: "#0f6b74" }, fillcolor: "#0f6b7455", fillpattern: { shape: "/", fgcolor: "#0f6b74", size: 6, solidity: 0.25 }, name: `基準 (=1): ${esc(peakName(sp, p.id))}` }
      : { x: px, y: py, fill: "toself", mode: "lines", line: { width: 0 }, fillcolor: colorOf(sp, p.id) + "55", showlegend: false });
    if (customName(sp, p.id) || isRef) {
      const i = Math.min(x.length - 1, lowerBound(x, p.c));
      ann.push(isRef
        ? { x: p.c, y: base[i] + p.h, text: `<b>基準 (=1)</b><br>${esc(peakName(sp, p.id))}`, showarrow: true, arrowhead: 0, arrowcolor: "#0f6b74", ax: 0, ay: -34, font: { size: 11, color: "#ffffff" }, bgcolor: "#0f6b74", borderpad: 3 }
        : { x: p.c, y: base[i] + p.h, text: esc(peakName(sp, p.id)), showarrow: true, arrowhead: 0, ax: 0, ay: -22, font: { size: 11, color: "#18222b" } });
    }
  }
  tr.push({ x, y: F.yfit, mode: "lines", name: "fit", line: { color: "#cf3b2c", width: 1.4 } });
  tr.push({ x, y: F.resid, mode: "lines", name: "residual", yaxis: "y2", line: { color: "#5d6b76", width: 0.8 }, showlegend: false });
  const ax = { gridcolor: "#e3e8eb", linecolor: "#b9c2c8", zerolinecolor: "#d6dde2", color: "#4d5a64" };
  return { data: tr, layout: { width: 960, height: 520, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", annotations: ann,
    font: { family: "IBM Plex Sans JP, Meiryo, sans-serif", size: 12, color: "#18222b" }, margin: { l: 70, r: 16, t: 16, b: 50 },
    legend: { orientation: "h", x: 1, xanchor: "right", y: 1.02, yanchor: "bottom" },
    xaxis: { ...ax, title: { text: xlabelOf(sp.kind) }, autorange: F.st.revx ? "reversed" : true, anchor: "y2" },
    yaxis: { ...ax, domain: [0.27, 1], title: { text: "Intensity" } }, yaxis2: { ...ax, domain: [0, 0.2], title: { text: "残差" } } } };
}
async function figurePNG(sp) { try { return await Plotly.toImage(reportFigure(sp), { format: "png", width: 960, height: 520, scale: 1.5 }); } catch { return null; } }

const REPORT_CSS = `
.report{background:#fff;color:#18222b;font-family:"IBM Plex Sans JP","Hiragino Sans","Yu Gothic UI",Meiryo,sans-serif;font-size:13px;line-height:1.6;max-width:1000px;margin:0 auto;padding:32px 28px;border:1px solid #d6dde2;border-radius:6px}
.report h1{font-size:22px;margin:0 0 2px;font-weight:600}
.report h2{font-size:17px;margin:32px 0 6px;padding-bottom:4px;border-bottom:2px solid #18222b;font-weight:600;overflow-wrap:anywhere}
.report h3{font-size:12px;margin:18px 0 6px;color:#4d5a64;letter-spacing:.08em;font-weight:600}
.report p{margin:4px 0}
.report .meta,.report .note{color:#5d6b76;font-size:12px}
.report .tw{overflow-x:auto}
.report table{border-collapse:collapse;width:100%;font-size:12.5px;font-variant-numeric:tabular-nums}
.report th,.report td{border-bottom:1px solid #dfe4e7;padding:4px 8px;text-align:right;white-space:nowrap;font-family:inherit;font-size:12.5px;color:#18222b;letter-spacing:0}
.report th{background:#f1f4f6;font-weight:600;color:#3b4852;position:static}
.report td.l,.report th.l{text-align:left}
.report table.kv td{text-align:left;white-space:normal}
.report table.kv td:first-child{color:#5d6b76;width:210px}
.report tr.ref td{background:#e5f0f1}
.report img{display:block;max-width:100%;height:auto;border:1px solid #dfe4e7;margin:6px 0}
@media print{.report{border:0;padding:0}.report section.file{break-before:page}}`;

function htmlTable(head, rows, refFlags = []) {
  return `<div class="tw"><table><thead><tr>${head.map((h, j) => `<th class="${j < 2 ? "l" : ""}">${esc(h)}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((r, i) => `<tr class="${refFlags[i] ? "ref" : ""}">${r.map((c, j) => `<td class="${j < 2 ? "l" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("") + "</tbody></table></div>";
}
function summaryData(specs) {
  const fitted = specs.filter(s => s.fit);
  const qty = fitted.length && fitted.every(sp => sp.fit.peaks.some(p => p.id === sp.refId)) ? "ratio" : "area";
  const groups = buildGroups(fitted, parseFloat($("gtol").value) || 0);
  const list = specs.map(sp => {
    const ref = sp.fit?.peaks.find(p => p.id === sp.refId);
    return [sp.name, ptText(sp) || "—", sp.fit ? sp.fit.r2.toFixed(4) : "未フィット", ref ? `${peakLabel(sp, ref.id)} (${sig(ref.c, 5)})` : "—", ref ? sig(ref.area, 6) : "—", sp.fit ? String(sp.fit.peaks.length) : "—"];
  });
  const mHead = ["ファイル", axisTitle(), ...groups.map(groupLabel)];
  const mRows = fitted.map(sp => [sp.name, ptText(sp) || "—", ...groups.map(g => { const p = g.map.get(sp.id); if (!p) return "0"; const q = qtyOf(sp, p, qty); return q ? pm(q.v, q.e, 4) : "—"; })]);
  return { qty, list, mHead, mRows };
}
async function reportHTML(specs, withImg) {
  const now = new Date(), out = [];
  out.push(`<h1>ピークフィット解析レポート</h1><p class="meta">${fmtDate(now)} 作成 · ${specs.length} ファイル · Peak Integrator</p>`);
  if (specs.length > 1) {
    const s = summaryData(specs);
    out.push(`<section><h2>概要</h2>${htmlTable(["ファイル", axisTitle(), "R²", "基準ピーク", "基準の面積", "ピーク数"], s.list)}`);
    out.push(`<h3>ピークごとの${s.qty === "ratio" ? "面積比 (各ファイルの基準ピーク = 1)" : "面積"}</h3>${htmlTable(s.mHead, s.mRows)}`);
    out.push(`<p class="note">列はピーク中心でそろえています (許容幅 ±${esc($("gtol").value)} ${UNIT(specs[0].kind)})。${s.qty === "area" ? "基準ピークが未指定のファイルがあるため、面積で示しています。" : ""}</p></section>`);
  }
  for (const sp of specs) {
    out.push(`<section class="file"><h2>${esc(sp.name)}</h2><p class="meta">${esc(metaTxt(sp))}${ptOf(sp) ? ` · ${esc(axisTitle())}: ${esc(ptText(sp))}` : ""}</p>`);
    if (!sp.fit) { out.push(`<p class="note">このファイルはフィットされていません。</p></section>`); continue; }
    out.push(`<h3>フィット条件</h3><div class="tw"><table class="kv"><tbody>${conditionRows(sp).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</tbody></table></div>`);
    if (withImg) { const png = await figurePNG(sp); if (png) out.push(`<h3>フィット結果</h3><img src="${png}" alt="${esc(sp.name)} のフィット結果">`); }
    const rows = peakRows(sp);
    out.push(`<h3>ピーク一覧</h3>${htmlTable(PEAK_HEAD, rows.map(r => peakCells(r, sp.fit.model)), rows.map(r => r.isRef))}`);
    out.push(`<p class="note">面積は −∞〜+∞ の解析積分、± は 1σ (共分散行列から)。基準比の誤差には基準ピークとの相関を含みます。</p></section>`);
  }
  return `<div class="report">${out.join("")}</div>`;
}
function reportMarkdown(specs) {
  const mdTable = (head, rows) => [`| ${head.join(" | ")} |`, `|${head.map(() => " --- ").join("|")}|`, ...rows.map(r => `| ${r.map(c => String(c).replace(/\|/g, "\\|")).join(" | ")} |`)].join("\n");
  const out = [`# ピークフィット解析レポート`, ``, `${fmtDate(new Date())} 作成 · ${specs.length} ファイル · Peak Integrator`, ``];
  if (specs.length > 1) {
    const s = summaryData(specs);
    out.push(`## 概要`, ``, mdTable(["ファイル", axisTitle(), "R²", "基準ピーク", "基準の面積", "ピーク数"], s.list), ``,
      `### ピークごとの${s.qty === "ratio" ? "面積比 (各ファイルの基準ピーク = 1)" : "面積"}`, ``, mdTable(s.mHead, s.mRows), ``);
  }
  for (const sp of specs) {
    out.push(`## ${sp.name}`, ``, `${metaTxt(sp)}${ptOf(sp) ? ` · ${axisTitle()}: ${ptText(sp)}` : ""}`, ``);
    if (!sp.fit) { out.push(`このファイルはフィットされていません。`, ``); continue; }
    out.push(`### フィット条件`, ``, mdTable(["項目", "値"], conditionRows(sp)), ``, `### ピーク一覧`, ``,
      mdTable(PEAK_HEAD, peakRows(sp).map(r => peakCells(r, sp.fit.model))), ``);
  }
  return out.join("\n");
}
let reportSpecs = [];
async function openReport(specs) {
  reportSpecs = specs;
  if (!specs.some(s => s.fit)) {
    const msg = specs.length > 1 ? "フィット済みのファイルがありません。先にフィットしてください。" : "先にこのファイルをフィットしてください。";
    specs.length > 1 ? setBulk(msg, true) : setStatus(msg, true);
    if (S.view === "cmp") $("cmpSum").textContent = msg;
    return;
  }
  $("reportTitle").textContent = specs.length > 1 ? `全ファイルのレポート (${specs.length} 件)` : `レポート: ${specs[0].name}`;
  updateSaveButtons();
  $("reportModal").hidden = false;
  $("reportView").innerHTML = `<p class="status">レポートを作成中…</p>`;
  $("repStatus").textContent = "";
  $("reportView").innerHTML = await reportHTML(specs, $("repImg").checked);
  $("repClose").focus();
}
const reportDoc = body => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ピークフィット解析レポート</title><style>body{margin:0;padding:24px 16px;background:#eef1f3}${REPORT_CSS}</style></head><body>${body}</body></html>`;
function repStatus(msg, warn = false) { const el = $("repStatus"); el.textContent = msg; el.classList.toggle("warn", warn); }
async function copyRich() {
  const body = $("reportView").innerHTML, md = reportMarkdown(reportSpecs);
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([reportDoc(body)], { type: "text/html" }), "text/plain": new Blob([md], { type: "text/plain" }) })]);
    repStatus("レポートをコピーしました。Word や PowerPoint にそのまま貼り付けられます。");
  } catch {
    const range = document.createRange(); range.selectNodeContents($("reportView"));
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    repStatus("自動コピーできなかったため、レポート全体を選択しました。Ctrl+C でコピーして Word に貼り付けてください。", true);
  }
}

/* ---------- projects: whole-workspace snapshot ---------- */
const PROJ_APP = "peak-integrator", PROJ_V = 1;
function snapshotProject() {
  return { app: PROJ_APP, v: PROJ_V, savedAt: new Date().toISOString(),
    view: S.view, activeId: S.activeId, axis: S.axis, sel: [...S.sel], lineKeys: [...S.lineKeys], figs: S.figs, trendFig: S.trendFig, layout: S.cmpLayout, gref: S.gref,
    diffs: S.diffs, dfigs: S.dfigs, diffLayout: S.diffLayout,
    ui: { gtol: $("gtol").value, ctol: $("ctol").value, bRefTol: $("bRefTol").value, qty: $("qty").value, showErr: $("showErr").checked },
    specs: S.specs.map(sp => ({ id: sp.id, name: sp.name, kind: sp.kind, meta: sp.meta, colNames: sp.colNames,
      cols: sp.cols.map(c => Array.from(c, v => (Number.isFinite(v) ? v : null))), ycol: sp.ycol, pt: sp.pt, st: sp.st,
      peaks: sp.peaks.map(p => ({ id: p.id, c: p.c, h: p.h, w: p.w, eta: p.eta, name: p.name || "" })), refId: sp.refId, fitted: !!sp.fit,
      fit: sp.fit ? packFit(sp.fit) : null, sample: !!sp.sample })) };
}
const numOr = v => (v == null || v === "" ? NaN : +v);
// opts.refit: re-run fits whose saved result cannot be used (opening a project); off for the silent restore after a reload. Returns how many fits were dropped.
async function restoreProject(P, say, { refit = true } = {}) {
  if (!P || P.app !== PROJ_APP || !Array.isArray(P.specs)) throw new Error("format");
  if (S.fitting) throw new Error("busy");
  S.specs = P.specs.map(d => {
    const sp = { id: d.id, name: d.name, kind: d.kind, meta: d.meta || {}, colNames: d.colNames || [], cols: d.cols.map(c => Float64Array.from(c, numOr)),
      pt: d.pt ?? null, peaks: (d.peaks || []).map(p => ({ ...p })), refId: d.refId ?? null, fit: null, sample: !!d.sample,
      st: { ...d.st, xmin: numOr(d.st.xmin), xmax: numOr(d.st.xmax), maxw: numOr(d.st.maxw), lam: +d.st.lam, p: +d.st.p, prom: +d.st.prom }, _refit: !!d.fitted };
    setY(sp, Math.min(d.ycol || 1, sp.cols.length - 1));
    sp.fit = d.fitted ? unpackFit(sp, d.fit) : null; // saved results come back as they were, without re-fitting
    sp._refit = !!d.fitted && !sp.fit;
    return sp;
  });
  const maxOf = (arr, f) => arr.reduce((m, x) => Math.max(m, f(x)), 0);
  S.nextSpecId = maxOf(S.specs, s => s.id) + 1;
  S.nextPeakId = maxOf(S.specs.flatMap(s => s.peaks), p => p.id) + 1;
  S.axis = P.axis || null;
  S.nextPtId = maxOf(S.axis?.points || [], p => p.id) + 1;
  S.sel = new Set(P.sel || []); S.lineKeys = new Set(P.lineKeys || []);
  // figures (older project files carry one overlay setting instead: it becomes the first figure)
  const figs = Array.isArray(P.figs) && P.figs.length ? P.figs : [{ ...(P.ov || {}), offset: P.ui?.offset !== false }];
  const revive = (o, i, defaults) => {
    const f = { ...defaults(), ...o, id: o.id ?? i + 1, names: o.names || {} };
    FIG_NUM.forEach(k => { f[k] = numOr(o[k]); });
    FIG_BOOL.forEach(k => { f[k] = o[k] !== false; });
    FIG_SIZE.forEach(k => { f[k] = numOr(o[k]); });
    f.fontSize = fontOf(f);
    f.order = Array.isArray(o.order) ? o.order.map(String) : [];
    f.refLabel = typeof o.refLabel === "string" ? o.refLabel : "";
    if (!REF_STYLES.some(([v]) => v === f.refStyle)) f.refStyle = "all";
    if (!MODE_OPTS.some(([v]) => v === f.mode)) f.mode = "raw";
    if (!LEGEND_POS.some(([v]) => v === f.legendPos)) f.legendPos = "right";
    return f;
  };
  S.figs = figs.map((o, i) => ({ ...revive(o, i, figDefaults), samples: Array.isArray(o.samples) ? o.samples : null }));
  S.nextFigId = maxOf(S.figs, f => f.id) + 1;
  $("figList").dataset.sig = "";
  // difference spectra and their graphs
  S.diffs = (Array.isArray(P.diffs) ? P.diffs : []).filter(d => d && Number.isFinite(+d.id))
    .map(d => ({ id: +d.id, a: +d.a, b: +d.b, k: Number.isFinite(+d.k) && d.k !== null && d.k !== "" ? +d.k : 1, name: typeof d.name === "string" ? d.name : "" }));
  S.nextDiffId = maxOf(S.diffs, d => d.id) + 1;
  const dfs = Array.isArray(P.dfigs) && P.dfigs.length ? P.dfigs : [{ id: 1, open: true }];
  const ids = v => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : []);
  S.dfigs = dfs.map((o, i) => ({ ...revive(o, i, dfigDefaults), allDiffs: o.allDiffs !== false, diffIds: ids(o.diffIds), specIds: ids(o.specIds), zero: o.zero !== false }));
  S.nextDfigId = maxOf(S.dfigs, f => f.id) + 1;
  S.diffLayout = { cols: P.diffLayout?.cols === 2 ? 2 : 1 };
  $("dfList").dataset.sig = ""; $("diffTable").dataset.sig = "";
  const ui = P.ui || {};
  ["gtol", "ctol", "bRefTol"].forEach(id => { if (ui[id] != null) $(id).value = ui[id]; });
  if (["0.15", "0.2", "8"].includes(String(ui.gtol))) $("gtol").value = 0.5; // earlier default tolerances become the current default
  if (ui.qty) $("qty").value = ui.qty;
  const tf = P.trendFig || {};
  S.trendFig = { ...trendDefaults(), ...tf, names: tf.names || {} };
  FIG_NUM.forEach(k => { S.trendFig[k] = numOr(tf[k]); });
  ["xAuto", "yAuto", "grid", "legend"].forEach(k => { S.trendFig[k] = tf[k] !== false; });
  FIG_SIZE.forEach(k => { S.trendFig[k] = numOr(tf[k]); });
  S.trendFig.fontSize = fontOf(S.trendFig);
  S.trendFig.order = Array.isArray(tf.order) ? tf.order.map(String) : [];
  if (!LEGEND_POS.some(([v]) => v === S.trendFig.legendPos)) S.trendFig.legendPos = "right";
  $("trendSet").dataset.sig = "";
  const g = P.gref || {};
  S.gref = { on: !!g.on, pos: numOr(g.pos), tol: Number.isFinite(+g.tol) && +g.tol > 0 ? +g.tol : 0.3, name: g.name || "", add: g.add !== false };
  if (S.gref.on) { $("bRefPos").value = S.gref.pos; $("bRefTol").value = S.gref.tol; $("bRefName").value = S.gref.name; $("bRefAdd").checked = S.gref.add; }
  S.cmpLayout = { show: ["both", "trend", "spectra"].includes(P.layout?.show) ? P.layout.show : "both", cols: P.layout?.cols === 2 ? 2 : 1 };
  $("showErr").checked = ui.showErr !== false;
  S.activeId = S.specs.some(s => s.id === P.activeId) ? P.activeId : S.specs[0]?.id ?? null;
  S.view = ["cmp", "diff"].includes(P.view) ? P.view : "spec";
  render();
  // fits whose saved result could not be used: re-run them from the saved peak parameters (they start at the optimum, so this is quick)
  const todo = S.specs.filter(s => s._refit), dropped = todo.length;
  if (todo.length && refit) {
    setBusy(true);
    for (const [i, sp] of todo.entries()) { say?.(`フィットを再計算しています… ${i + 1} / ${todo.length}  ${sp.name}`); await fitSpec(sp); renderTabs(); }
    setBusy(false);
  }
  S.specs.forEach(s => delete s._refit);
  render();
  return refit ? 0 : dropped;
}

/* ---------- encryption (Web Crypto: PBKDF2-SHA-256 → AES-256-GCM, gzip before encrypting) ---------- */
const TE = new TextEncoder(), TD = new TextDecoder();
const KDF_ITER = 600000;
function b64(buf) { const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf); let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); }
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pass, salt, iter) {
  const base = await crypto.subtle.importKey("raw", TE.encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function streamBytes(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
async function sealJSON(obj, key) {
  let bytes = TE.encode(JSON.stringify(obj)), z = false;
  if (window.CompressionStream) { bytes = await streamBytes(bytes, new CompressionStream("gzip")); z = true; }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: b64(iv), z, ct: b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes)) };
}
async function openJSON(box, key) { // a wrong key fails the GCM tag check and throws
  let bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(box.iv) }, key, unb64(box.ct)));
  if (box.z) bytes = await streamBytes(bytes, new DecompressionStream("gzip"));
  return JSON.parse(TD.decode(bytes));
}

/* ---------- storage backends: the claude.ai artifact database, or Supabase on the standalone site ---------- */
// both keep only what this page has already encrypted: a vault record (salt + encrypted check value) and encrypted projects
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej({ code: "timeout" }), ms))]);
const CHUNK = 180000; // claude.ai documents are capped at 256 KiB, so ciphertext is split across documents
function claudeBackend(db, uid) {
  const vaultRef = () => db.doc(`data/users/${uid}/vault`), col = () => db.collection(`data/users/${uid}`);
  return {
    kind: "claude", needsLogin: false,
    async getVault() { const s = await withTimeout(vaultRef().get(), 15000); return s.exists ? s.data() : null; },
    async setVault(doc) { await withTimeout(vaultRef().set(doc), 20000); },
    async list() {
      const snap = await withTimeout(col().where("kind", "==", "project").get(), 15000);
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    },
    async save(id, rec, old, progress) {
      id = id || `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const meta = col().doc(id), chunks = meta.collection("c"), ver = Date.now().toString(36), n = Math.ceil(rec.ct.length / CHUNK);
      // new chunks go under a new version tag; the project points at them only once all are written
      for (let i = 0; i < n; i++) { progress?.(i + 1, n); await withTimeout(chunks.doc(`${ver}_${i}`).set({ d: rec.ct.slice(i * CHUNK, (i + 1) * CHUNK) }), 20000); }
      await withTimeout(meta.set({ kind: "project", v: PROJ_V, savedAt: Date.now(), size: rec.ct.length, n, ver, iv: rec.iv, z: rec.z, head: rec.head }), 20000);
      if (old?.ver) for (let i = 0; i < old.n; i++) await chunks.doc(`${old.ver}_${i}`).delete().catch(() => {});
      return id;
    },
    async load(m, progress) {
      const chunks = col().doc(m.id).collection("c");
      let ct = "";
      for (let i = 0; i < m.n; i++) {
        progress?.(i + 1, m.n);
        const s = await withTimeout(chunks.doc(`${m.ver}_${i}`).get(), 20000);
        if (!s.exists) throw { code: "missing" };
        ct += s.data().d;
      }
      return { iv: m.iv, z: m.z, ct };
    },
    async remove(m) {
      const meta = col().doc(m.id);
      await withTimeout(meta.delete(), 20000);
      for (let i = 0; i < (m.n || 0); i++) await meta.collection("c").doc(`${m.ver}_${i}`).delete().catch(() => {});
    },
  };
}
// Supabase: row-level security (supabase/schema.sql) limits every row to its owner; rows hold ciphertext only
function supabaseBackend(sb) {
  const must = ({ data, error }) => { if (error) throw error; return data; };
  return {
    kind: "supabase", needsLogin: true,
    async getVault() {
      const r = must(await withTimeout(sb.from("vaults").select("salt, iter, check_box").maybeSingle(), 15000));
      return r ? { v: 1, salt: r.salt, iter: r.iter, check: r.check_box } : null;
    },
    async setVault(doc) { must(await withTimeout(sb.from("vaults").insert({ salt: doc.salt, iter: doc.iter, check_box: doc.check }), 20000)); },
    async list() {
      const rows = must(await withTimeout(sb.from("projects").select("id, saved_at, size, iv, z, head").order("saved_at", { ascending: false }), 15000));
      return rows.map(r => ({ id: r.id, savedAt: Date.parse(r.saved_at), size: r.size, iv: r.iv, z: r.z, head: r.head }));
    },
    async save(id, rec, old, progress) {
      progress?.(1, 1);
      const row = { size: rec.ct.length, iv: rec.iv, z: rec.z, head: rec.head, ct: rec.ct, saved_at: new Date().toISOString() };
      if (id) { must(await withTimeout(sb.from("projects").update(row).eq("id", id), 60000)); return id; }
      return must(await withTimeout(sb.from("projects").insert(row).select("id").single(), 60000)).id;
    },
    async load(m, progress) {
      progress?.(1, 1);
      return must(await withTimeout(sb.from("projects").select("iv, z, ct").eq("id", m.id).single(), 60000));
    },
    async remove(m) { must(await withTimeout(sb.from("projects").delete().eq("id", m.id), 20000)); },
  };
}

/* ---------- vault (account) state ---------- */
const CLOUD = { tried: false, back: null, sb: null, authUser: null, recovery: false, vault: undefined, key: null, name: "", current: null, list: [], busy: false, confirm: null, lastActive: Date.now() };
const CFG = window.PI_CONFIG || {};
const cloudOK = () => !!CLOUD.back && (!CLOUD.back.needsLogin || !!CLOUD.authUser);
function dbErr(e) {
  const c = e?.code;
  if (c === "invalid_argument" || c === "42501") return "保存する権限がないか、データが大きすぎます。" + (CLOUD.back?.kind === "claude" ? "共有レベルが「投稿者 (Contributor)」以上か確認してください。" : "");
  if (c === "quota_exceeded") return "保存容量の上限に達しました。使わないプロジェクトを削除してください。";
  if (c === "timeout") return "保存先から応答がありません。時間をおいてもう一度試してください。";
  if (c === "revoked" || c === "not_granted") return "この画面では保存先に接続できなくなりました。ページを開き直してください。";
  if (c === "PGRST301" || /JWT|session/i.test(e?.message || "")) return "ログインの有効期限が切れました。もう一度ログインしてください。";
  return "保存先でエラーが起きました。もう一度試してください。" + (e?.message ? ` (${e.message})` : "");
}
const say = id => (msg, warn = false) => { const el = $(id); el.textContent = msg; el.classList.toggle("warn", warn); };
const sayVault = say("vaultMsg"), sayProj = say("projMsg"), sayFile = say("fileMsg"), sayAuth = say("authMsg");
const fmtSize = n => (n > 1e6 ? `${(n * 0.75 / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n * 0.75 / 1e3))} KB`);
const defaultProjName = () => `${S.specs[0]?.name.replace(/\.[^.]+$/, "") || "解析"}${S.specs.length > 1 ? ` ほか ${S.specs.length - 1} 件` : ""} (${fmtDate(new Date())})`;
const touch = () => { CLOUD.lastActive = Date.now(); };

async function handleAuth(event, session) {
  const u = session?.user || null, changed = (u?.id || null) !== (CLOUD.authUser?.id || null);
  CLOUD.authUser = u;
  if (event === "PASSWORD_RECOVERY") CLOUD.recovery = true;
  if (changed) { // another person (or nobody): forget everything that belonged to the previous one
    Object.assign(CLOUD, { key: null, list: [], current: null, vault: undefined, confirm: null });
    if (u) { try { CLOUD.vault = await CLOUD.back.getVault(); } catch { CLOUD.vault = undefined; } }
  }
  renderAcct(); renderProjectDialog();
}
(async () => {
  try {
    if (CFG.supabaseUrl && CFG.supabaseKey && window.supabase?.createClient) {
      const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: true, detectSessionInUrl: true } });
      Object.assign(CLOUD, { sb, back: supabaseBackend(sb) });
      // run outside the auth callback: supabase-js must not be called from inside it
      sb.auth.onAuthStateChange((ev, s) => setTimeout(() => handleAuth(ev, s), 0));
      await handleAuth("INITIAL", (await sb.auth.getSession()).data.session);
    } else {
      const [db, user] = await Promise.all([window.claude?.use?.("db"), window.claude?.use?.("user")]);
      const uid = user ? await user.id() : null;
      if (db && uid) { CLOUD.back = claudeBackend(db, uid); CLOUD.vault = await CLOUD.back.getVault(); }
    }
  } catch { /* vault stays undefined: the dialog says it could not be read */ }
  CLOUD.tried = true;
  renderAcct(); renderProjectDialog();
})();

function renderAcct() {
  const ok = cloudOK();
  $("acctDot").className = "lockdot" + (CLOUD.key ? " open" : ok && CLOUD.vault ? " locked" : "");
  $("acctTxt").textContent = CLOUD.back?.needsLogin && !CLOUD.authUser ? "ログイン" : !ok ? "プロジェクト"
    : CLOUD.vault === null ? "保存庫を作成" : CLOUD.key ? `${CLOUD.name || "保存庫"}・開いています` : CLOUD.vault ? "保存庫・ロック中" : "プロジェクト";
}
const confirmLabel = (act, id, normal, armed) => (CLOUD.confirm?.act === act && CLOUD.confirm?.id === id ? armed : normal);
function renderProjectDialog() {
  const ok = cloudOK(), sbMode = CLOUD.back?.kind === "supabase";
  // login (standalone site only)
  $("secAuth").hidden = !sbMode;
  if (sbMode) {
    const u = CLOUD.authUser;
    $("authInfo").textContent = u ? `${u.email} でログインしています。` : "ログインすると、暗号化した解析をクラウドに保存できます。ログインパスワードと保存庫のパスワードは別のものです。";
    $("authForm").hidden = !!u || CLOUD.recovery;
    $("authIn").hidden = !u || !$("authNewPass").hidden;
    $("auSignup").hidden = !CFG.allowSignup;
    if (CLOUD.recovery && u) $("authNewPass").hidden = false;
  }
  let info;
  if (!CLOUD.tried) info = "保存庫を確認しています…";
  else if (sbMode && !CLOUD.authUser) info = "ログインすると保存庫を使えます。";
  else if (!ok) info = location.protocol === "file:" || !window.claude ? "この版ではクラウド保存は使えません。下の暗号化ファイルを使ってください。"
    : "この画面ではクラウド保存を使えません。claude.ai にログインし、このページの共有レベルが「投稿者 (Contributor)」以上のときに使えます。暗号化ファイルは使えます。";
  else if (CLOUD.vault === undefined) info = "保存庫を読み込めませんでした。ページを開き直してください。";
  else if (CLOUD.vault === null) info = "まだ保存庫がありません。表示名とパスワードを決めて作成してください。あなたのアカウント専用の領域に作られ、" + (sbMode ? "サーバーの管理者を含め他の人は中身を読めません。" : "このページの作成者を含め他の人は読めません。");
  else if (!CLOUD.key) info = "保存庫はロックされています。パスワードを入れて開いてください。";
  else info = `${CLOUD.name ? CLOUD.name + " さんの" : ""}保存庫を開いています。30 分操作がないと自動でロックします。`;
  $("vaultInfo").textContent = info;
  $("vaultCreate").hidden = !(ok && CLOUD.vault === null);
  $("vaultUnlock").hidden = !(ok && CLOUD.vault && !CLOUD.key);
  $("vaultOpen").hidden = !(ok && CLOUD.key);
  $("secCloud").hidden = !(ok && CLOUD.key);
  $("projRows").innerHTML = CLOUD.list.length ? CLOUD.list.map(p => `<tr class="${CLOUD.current?.id === p.id ? "ref" : ""}">
      <td class="l name" title="${esc(p.files.join(", "))}">${esc(p.name)}</td><td>${p.files.length}</td><td>${fmtDate(new Date(p.savedAt))}</td><td>${fmtSize(p.size)}</td>
      <td><div class="btns"><button type="button" data-popen="${esc(p.id)}" ${p.readable && !CLOUD.busy ? "" : "disabled"}>${confirmLabel("open", p.id, "開く", "今の作業と置き換えて開く")}</button>
      <button type="button" class="danger" data-pdel="${esc(p.id)}" ${CLOUD.busy ? "disabled" : ""}>${confirmLabel("del", p.id, "削除", "本当に削除する")}</button></div></td></tr>`).join("")
    : `<tr><td class="l muted-cell" colspan="5">保存した解析はまだありません。</td></tr>`;
  ["projSave", "projSaveAs"].forEach(id => { $(id).disabled = CLOUD.busy || !S.specs.length; });
  $("projSave").textContent = CLOUD.current ? "上書き保存" : "保存";
  $("fileUseVaultBox").hidden = !CLOUD.key;
  $("filePassBox").hidden = !!(CLOUD.key && $("fileUseVault").checked);
  $("fileSave").disabled = CLOUD.busy || !S.specs.length || !canSave();
  if (!canSave() && !$("fileMsg").textContent) sayFile("この画面ではファイルを保存できません。暗号化ファイルを開くことはできます。");
}
function openProjectDialog() {
  $("projDlg").hidden = false;
  if (!$("projName").value) $("projName").value = CLOUD.current?.name || defaultProjName();
  renderProjectDialog();
  if (CLOUD.key) refreshList();
  const first = [["authForm", "auEmail"], ["vaultCreate", "vcName"], ["vaultUnlock", "vuPass"]].find(([f]) => !$(f).hidden && !$(f).closest("[hidden]"));
  $(first ? first[1] : "projClose").focus();
}
function lockVault() {
  CLOUD.key = null; CLOUD.list = []; CLOUD.confirm = null;
  renderAcct(); renderProjectDialog();
}
async function refreshList() {
  try {
    const rows = [];
    for (const m of await CLOUD.back.list()) {
      let head = null;
      try { head = await openJSON(m.head, CLOUD.key); } catch { /* saved under another password */ }
      rows.push({ ...m, name: head?.name ?? "(このパスワードでは読めません)", files: head?.files || [], readable: !!head });
    }
    CLOUD.list = rows.sort((a, b) => b.savedAt - a.savedAt);
  } catch (e) { sayProj(dbErr(e), true); }
  renderProjectDialog();
}
async function cloudSave(asNew) {
  if (CLOUD.busy || !CLOUD.key) return;
  CLOUD.busy = true; renderProjectDialog();
  try {
    const name = $("projName").value.trim() || defaultProjName();
    sayProj("暗号化しています…");
    const box = await sealJSON(snapshotProject(), CLOUD.key);
    const head = await sealJSON({ name, files: S.specs.map(s => s.name) }, CLOUD.key);
    const keepId = !asNew && CLOUD.current?.id;
    const id = await CLOUD.back.save(keepId || null, { ...box, head }, CLOUD.list.find(p => p.id === keepId), (i, n) => sayProj(`保存しています… ${i} / ${n}`));
    CLOUD.current = { id, name }; $("projName").value = name;
    sayProj(`「${name}」を暗号化して保存しました (${fmtSize(box.ct.length)})。`);
    await refreshList();
  } catch (e) { sayProj(dbErr(e), true); }
  CLOUD.busy = false; renderProjectDialog();
}
async function cloudLoad(id) {
  const m = CLOUD.list.find(p => p.id === id);
  if (!m || CLOUD.busy) return;
  CLOUD.busy = true; renderProjectDialog();
  try {
    const box = await CLOUD.back.load(m, (i, n) => sayProj(`読み込んでいます… ${i} / ${n}`));
    const P = await openJSON(box, CLOUD.key);
    await restoreProject(P, sayProj);
    CLOUD.current = { id, name: m.name }; $("projName").value = m.name;
    sayProj(`「${m.name}」を開きました。`);
  } catch (e) { sayProj(e?.code === "missing" ? "このプロジェクトのデータの一部が見つかりません。" : e?.code || e?.message ? dbErr(e) : "プロジェクトを開けませんでした。", true); }
  CLOUD.busy = false; renderProjectDialog();
}
async function cloudDelete(id) {
  const m = CLOUD.list.find(p => p.id === id);
  if (!m || CLOUD.busy) return;
  CLOUD.busy = true; renderProjectDialog();
  try {
    await CLOUD.back.remove(m);
    if (CLOUD.current?.id === id) CLOUD.current = null;
    sayProj(`「${m.name}」を削除しました。`);
    await refreshList();
  } catch (e) { sayProj(dbErr(e), true); }
  CLOUD.busy = false; renderProjectDialog();
}

/* ---------- login (standalone site, Supabase Auth) ---------- */
const backTo = () => location.origin + location.pathname;
$("authForm").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("auEmail").value.trim(), password = $("auPass").value;
  if (!email || !password) { sayAuth("メールアドレスとパスワードを入れてください。", true); return; }
  sayAuth("ログインしています…");
  const { error } = await CLOUD.sb.auth.signInWithPassword({ email, password });
  $("auPass").value = "";
  sayAuth(error ? (/confirm/i.test(error.message) ? "メールアドレスの確認がまだです。届いたメールのリンクを開いてください。" : "メールアドレスかパスワードが違います。") : "", !!error);
});
$("auSignup").addEventListener("click", async () => {
  const email = $("auEmail").value.trim(), password = $("auPass").value;
  if (!email || password.length < 8) { sayAuth("メールアドレスと 8 文字以上のパスワードを入れてから押してください。", true); return; }
  const { error } = await CLOUD.sb.auth.signUp({ email, password, options: { emailRedirectTo: backTo() } });
  $("auPass").value = "";
  sayAuth(error ? `登録できませんでした (${error.message})` : "確認メールを送りました。メールのリンクを開くと登録が完了します。", !!error);
});
$("auForgot").addEventListener("click", async () => {
  const email = $("auEmail").value.trim();
  if (!email) { sayAuth("メールアドレスを入れてから押してください。", true); return; }
  const { error } = await CLOUD.sb.auth.resetPasswordForEmail(email, { redirectTo: backTo() });
  sayAuth(error ? `送れませんでした (${error.message})` : "ログインパスワードを再設定するメールを送りました (登録されているアドレスの場合)。", !!error);
});
$("auChange").addEventListener("click", () => { $("authNewPass").hidden = false; $("authIn").hidden = true; $("auNew").focus(); });
$("auNewCancel").addEventListener("click", () => { $("authNewPass").hidden = true; CLOUD.recovery = false; renderProjectDialog(); });
$("authNewPass").addEventListener("submit", async e => {
  e.preventDefault();
  const password = $("auNew").value;
  if (password.length < 8) { sayAuth("8 文字以上にしてください。", true); return; }
  const { error } = await CLOUD.sb.auth.updateUser({ password });
  $("auNew").value = "";
  if (!error) { $("authNewPass").hidden = true; CLOUD.recovery = false; }
  sayAuth(error ? `変更できませんでした (${error.message})` : "ログインパスワードを変更しました。保存庫のパスワードは変わりません。", !!error);
  renderProjectDialog();
});
$("auOut").addEventListener("click", async () => { await CLOUD.sb.auth.signOut(); sayAuth("ログアウトしました。"); });

/* ---------- encrypted project files ---------- */
let pendingFile = null;
async function fileSave() {
  if (CLOUD.busy) return;
  const useVault = !!(CLOUD.key && $("fileUseVault").checked);
  const pass = $("filePass").value;
  if (!useVault && pass.length < 8) { sayFile("ファイルのパスワードを 8 文字以上で入れてください。", true); return; }
  CLOUD.busy = true; renderProjectDialog();
  try {
    const name = ($("projName").value.trim() || defaultProjName()).replace(/[\\/:*?"<>|]+/g, "_");
    await saveFile(`${name}.pij.json`, async () => { // encrypted only after the save location is chosen
      sayFile("暗号化しています…");
      let key, salt, iter;
      if (useVault) { key = CLOUD.key; salt = CLOUD.vault.salt; iter = CLOUD.vault.iter; }
      else { const s = crypto.getRandomValues(new Uint8Array(16)); key = await deriveKey(pass, s, KDF_ITER); salt = b64(s); iter = KDF_ITER; }
      const box = await sealJSON(snapshotProject(), key);
      return JSON.stringify({ format: "peak-integrator-project", v: PROJ_V, enc: { alg: "AES-256-GCM", kdf: "PBKDF2-SHA256", iter, salt, iv: box.iv, z: box.z }, data: box.ct });
    }, "パスワードがないと開けません。", sayFile);
    $("filePass").value = "";
  } catch { sayFile("暗号化ファイルを作れませんでした。", true); }
  CLOUD.busy = false; renderProjectDialog();
}
async function fileOpenWith(key) {
  const f = pendingFile;
  const P = await openJSON({ iv: f.enc.iv, z: f.enc.z, ct: f.data }, key);
  pendingFile = null; $("fileUnlock").hidden = true;
  await restoreProject(P, sayFile);
  CLOUD.current = null;
  sayFile("暗号化ファイルを開きました。");
}
async function filePicked(file) {
  try {
    const f = JSON.parse(await file.text());
    if (f?.format !== "peak-integrator-project" || !f.enc?.salt || !f.data) throw 0;
    pendingFile = f;
  } catch { sayFile("Peak Integrator の暗号化ファイルではありません。", true); return; }
  if (CLOUD.key && pendingFile.enc.salt === CLOUD.vault?.salt) { // saved with this vault's password: no need to ask again
    try { await fileOpenWith(CLOUD.key); return; } catch { /* fall through and ask */ }
  }
  $("fileUnlockLabel").textContent = `「${file.name}」のパスワード`;
  $("fileUnlock").hidden = false; $("fuPass").value = ""; $("fuPass").focus();
  sayFile("開くと、今の作業と置き換わります。", false);
}

$("acctBtn").addEventListener("click", openProjectDialog);
$("projClose").addEventListener("click", () => { $("projDlg").hidden = true; });
$("projDlg").addEventListener("click", e => { if (e.target === $("projDlg")) $("projDlg").hidden = true; });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("projDlg").hidden) $("projDlg").hidden = true; });
$("vaultCreate").addEventListener("submit", async e => {
  e.preventDefault();
  const name = $("vcName").value.trim(), p1 = $("vcPass").value, p2 = $("vcPass2").value;
  if (p1.length < 8) { sayVault("パスワードは 8 文字以上にしてください。", true); return; }
  if (p1 !== p2) { sayVault("確認用のパスワードが一致しません。", true); return; }
  if (CLOUD.busy) return;
  CLOUD.busy = true; sayVault("保存庫を作成しています…");
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(p1, salt, KDF_ITER);
    const doc = { v: 1, kdf: "PBKDF2-SHA256", iter: KDF_ITER, salt: b64(salt), check: await sealJSON({ ok: PROJ_APP, name }, key), created: new Date().toISOString() };
    await CLOUD.back.setVault(doc);
    Object.assign(CLOUD, { vault: doc, key, name }); touch();
    $("vcPass").value = $("vcPass2").value = "";
    sayVault("保存庫を作成しました。パスワードは復元できないので、忘れないよう管理してください。");
    CLOUD.list = [];
  } catch (err) { sayVault(dbErr(err), true); }
  CLOUD.busy = false; renderAcct(); renderProjectDialog();
});
$("vaultUnlock").addEventListener("submit", async e => {
  e.preventDefault();
  if (CLOUD.busy) return;
  CLOUD.busy = true; sayVault("確認しています…");
  try {
    const v = CLOUD.vault, key = await deriveKey($("vuPass").value, unb64(v.salt), v.iter);
    const c = await openJSON(v.check, key);
    if (c.ok !== PROJ_APP) throw 0;
    Object.assign(CLOUD, { key, name: c.name || "" }); touch();
    $("vuPass").value = ""; sayVault("");
    CLOUD.busy = false; renderAcct(); renderProjectDialog();
    await refreshList();
  } catch { sayVault("パスワードが違います。", true); CLOUD.busy = false; renderProjectDialog(); }
});
$("vaultLock").addEventListener("click", () => { lockVault(); sayVault("保存庫をロックしました。"); });
$("projSave").addEventListener("click", () => cloudSave(false));
$("projSaveAs").addEventListener("click", () => cloudSave(true));
$("projRows").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  const act = b.dataset.popen ? "open" : b.dataset.pdel ? "del" : null, id = b.dataset.popen || b.dataset.pdel;
  if (!act) return;
  // two presses: the first arms the button, the second acts
  if (CLOUD.confirm?.act === act && CLOUD.confirm?.id === id) { CLOUD.confirm = null; act === "open" ? cloudLoad(id) : cloudDelete(id); return; }
  CLOUD.confirm = { act, id }; renderProjectDialog();
  setTimeout(() => { if (CLOUD.confirm?.act === act && CLOUD.confirm?.id === id) { CLOUD.confirm = null; renderProjectDialog(); } }, 5000);
});
$("fileUseVault").addEventListener("change", renderProjectDialog);
$("fileSave").addEventListener("click", fileSave);
$("fileOpen").addEventListener("click", () => $("projFileIn").click());
$("projFileIn").addEventListener("change", e => { const f = e.target.files[0]; if (f) filePicked(f); e.target.value = ""; });
$("fileUnlock").addEventListener("submit", async e => {
  e.preventDefault();
  if (!pendingFile || CLOUD.busy) return;
  CLOUD.busy = true; sayFile("確認しています…");
  try { await fileOpenWith(await deriveKey($("fuPass").value, unb64(pendingFile.enc.salt), pendingFile.enc.iter)); }
  catch { sayFile("パスワードが違うか、ファイルが壊れています。", true); }
  $("fuPass").value = ""; CLOUD.busy = false; renderProjectDialog();
});
$("fuCancel").addEventListener("click", () => { pendingFile = null; $("fileUnlock").hidden = true; sayFile(""); });
["pointerdown", "keydown"].forEach(ev => document.addEventListener(ev, touch, { passive: true }));
setInterval(() => { // auto-lock: forget the key after 30 idle minutes
  if (CLOUD.key && Date.now() - CLOUD.lastActive > 30 * 60 * 1000) { lockVault(); $("undoBtn").hidden = true; showToast("30 分操作がなかったため、保存庫をロックしました。"); }
}, 60000);

/* ---------- auto-save in this browser (IndexedDB) ---------- */
// the whole workspace (files, settings, peaks, fits, figures) is kept so a reload or an app update picks up where the user left off.
// It is encrypted with an AES key generated here as non-extractable: the key itself can never be read out, only used by this page.
var AUTO = { on: true, ready: false, dbp: null, key: null, timer: 0, savedAt: 0, busy: false };
const AUTO_PREF = "peak-integrator-autosave";
function idbOpen() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("peak-integrator", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await AUTO.dbp;
  return new Promise((res, rej) => { const req = fn(db.transaction("kv", mode).objectStore("kv")); req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
}
const idbGet = k => idbDo("readonly", s => s.get(k)), idbPut = (k, v) => idbDo("readwrite", s => s.put(v, k)), idbDel = k => idbDo("readwrite", s => s.delete(k));
async function deviceKey() {
  let k = await idbGet("devkey");
  if (!k) { k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]); await idbPut("devkey", k); }
  return k;
}
function renderAutoTxt() {
  const el = $("autoTxt");
  if (!el) return;
  el.textContent = !AUTO.on ? "自動保存: オフ" : !AUTO.key ? "" : AUTO.savedAt ? `自動保存済み ${fmtDate(new Date(AUTO.savedAt)).slice(11)}` : "";
  $("autoOn").checked = AUTO.on;
}
function scheduleAutosave() {
  if (!AUTO?.ready || !AUTO.on || !AUTO.key) return;
  clearTimeout(AUTO.timer);
  AUTO.timer = setTimeout(doAutosave, 1500);
}
async function doAutosave() {
  if (!AUTO.on || !AUTO.key) return;
  if (S.fitting || AUTO.busy) { scheduleAutosave(); return; } // never save a half-finished fit
  AUTO.busy = true;
  try {
    await idbPut("workspace", { v: 1, savedAt: Date.now(), box: await sealJSON(snapshotProject(), AUTO.key) });
    AUTO.savedAt = Date.now();
  } catch { $("autoTxt").textContent = "自動保存できませんでした"; }
  AUTO.busy = false;
  renderAutoTxt();
}
async function restoreAutosave() { // true when a saved workspace was brought back
  try { AUTO.on = localStorage.getItem(AUTO_PREF) !== "off"; } catch { AUTO.on = true; }
  try {
    AUTO.dbp = idbOpen();
    AUTO.key = await deviceKey();
    const rec = AUTO.on ? await idbGet("workspace") : null;
    if (!rec?.box) return false;
    const P = await openJSON(rec.box, AUTO.key);
    if (!P?.specs?.length) return false;
    const dropped = await restoreProject(P, null, { refit: false });
    AUTO.savedAt = rec.savedAt;
    $("undoBtn").hidden = true;
    showToast(`前回の作業を復元しました (${fmtDate(new Date(rec.savedAt))} の状態)。` +
      (dropped ? ` アプリの更新でフィットの計算が変わったため、${dropped} 件のフィット結果は消しました。もう一度フィットしてください。` : ""));
    return true;
  } catch { return false; } // storage blocked (private window, preview, …): the app works without it
  finally { AUTO.ready = true; renderAutoTxt(); }
}
$("autoOn").addEventListener("change", async () => {
  AUTO.on = $("autoOn").checked;
  try { localStorage.setItem(AUTO_PREF, AUTO.on ? "on" : "off"); } catch { /* preference just won't persist */ }
  if (AUTO.on) { await doAutosave(); say("autoMsg")("自動保存をオンにしました。今の作業を保存しました。"); }
  else { try { await idbDel("workspace"); } catch {} AUTO.savedAt = 0; say("autoMsg")("自動保存をオフにし、このブラウザに保存していた作業を消去しました。"); }
  renderAutoTxt();
});
$("autoClear").addEventListener("click", async () => {
  try { await idbDel("workspace"); } catch {}
  AUTO.savedAt = 0; clearTimeout(AUTO.timer);
  say("autoMsg")(AUTO.on ? "このブラウザに保存していた作業を消去しました。画面の作業は残っています (次に操作すると、また自動保存されます)。" : "このブラウザに保存していた作業を消去しました。");
  renderAutoTxt();
});

/* ---------- wiring ---------- */
const onSetting = () => { const sp = activeSpec(); readDom(sp); sp.fit = null; renderSpec(); renderTabs(); };
["xmin", "xmax", "invert", "blmode", "alsp", "model", "maxw"].forEach(id => $(id).addEventListener("change", onSetting));
$("lam").addEventListener("input", onSetting);
$("prom").addEventListener("change", () => readDom(activeSpec()));
$("revx").addEventListener("change", () => { readDom(activeSpec()); renderSpec(); });
$("ptSel").addEventListener("change", () => { activeSpec().pt = $("ptSel").value ? +$("ptSel").value : null; });
$("ycol").addEventListener("change", () => { const sp = activeSpec(); setY(sp, +$("ycol").value); sp.fit = null; detectSpec(sp); render(); });
$("splitCols").addEventListener("click", () => {
  const sp = activeSpec(), added = [];
  sp.cols.forEach((c, j) => {
    if (j === 0 || j === sp.ycol) return;
    const d = { name: `${sp.name} : ${sp.colNames[j]}`, kind: sp.kind, meta: sp.meta, cols: [sp.cols[0], c], colNames: [sp.colNames[0], sp.colNames[j]] };
    const ns = makeSpec(d, S.specs.length + 1); ns.st = { ...sp.st }; detectSpec(ns); S.specs.push(ns); added.push(ns);
  });
  sp.name = `${sp.name} : ${sp.colNames[sp.ycol]}`; sp.cols = [sp.cols[0], sp.cols[sp.ycol]]; sp.colNames = [sp.colNames[0], sp.colNames[sp.ycol]]; setY(sp, 1);
  setBulk(`${added.length} 列を別ファイルとして追加しました。`);
  render();
});
$("detectBtn").addEventListener("click", () => { const sp = activeSpec(); readDom(sp); const n = detectSpec(sp); setStatus(`${n} 本のピークを検出しました。「このファイルをフィット」で面積を計算します。`); render(); });
$("clearBtn").addEventListener("click", () => { const sp = activeSpec(); sp.peaks = []; sp.refId = null; sp.fit = null; setStatus("全ピークを削除しました。"); render(); });
$("fitBtn").addEventListener("click", fitActive);
$("applyAllBtn").addEventListener("click", () => bulk("apply"));
$("fitAllBtn").addEventListener("click", () => bulk("fit"));
$("detectAllBtn").addEventListener("click", () => bulk("detect"));
$("openBtn").addEventListener("click", () => $("fileIn").click());
$("fileIn").addEventListener("change", async e => { if (e.target.files.length) await readFiles([...e.target.files]); e.target.value = ""; });
// the comparison button sits beside the file tabs in the bar that stays at the top of the screen
$("cmpBtn").addEventListener("click", () => { S.view = "cmp"; render(); window.scrollTo({ top: 0 }); });
$("diffBtn").addEventListener("click", () => { S.view = "diff"; render(); window.scrollTo({ top: 0 }); });
/* reorder files by dragging their tabs (or Alt + ←/→ on a focused tab) */
const DRAG_TYPE = "application/x-peak-integrator-file";
function moveSpec(id, toIndex) {
  const from = S.specs.findIndex(s => s.id === id);
  if (from < 0) return;
  const [sp] = S.specs.splice(from, 1);
  S.specs.splice(Math.max(0, Math.min(toIndex > from ? toIndex - 1 : toIndex, S.specs.length)), 0, sp);
  render();
}
const clearDropMarks = () => $("tabs").querySelectorAll(".drop-before, .drop-after, .dragging").forEach(el => el.classList.remove("drop-before", "drop-after", "dragging"));
$("tabs").addEventListener("dragstart", e => {
  const item = e.target.closest?.("[data-drag]");
  if (!item || S.fitting) { e.preventDefault(); return; }
  e.dataTransfer.setData(DRAG_TYPE, item.dataset.drag);
  e.dataTransfer.effectAllowed = "move";
  item.classList.add("dragging");
});
$("tabs").addEventListener("dragover", e => {
  if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = "move";
  const item = e.target.closest("[data-drag]");
  $("tabs").querySelectorAll(".drop-before, .drop-after").forEach(el => el.classList.remove("drop-before", "drop-after"));
  if (item) { const r = item.getBoundingClientRect(); item.classList.add(e.clientX < r.left + r.width / 2 ? "drop-before" : "drop-after"); }
});
$("tabs").addEventListener("drop", e => {
  if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
  e.preventDefault(); e.stopPropagation();
  const id = +e.dataTransfer.getData(DRAG_TYPE), item = e.target.closest("[data-drag]");
  clearDropMarks();
  if (!item) { moveSpec(id, S.specs.length); return; } // dropped past the last tab
  const r = item.getBoundingClientRect(), at = S.specs.findIndex(s => s.id === +item.dataset.drag);
  moveSpec(id, e.clientX < r.left + r.width / 2 ? at : at + 1);
});
$("tabs").addEventListener("dragend", clearDropMarks);
$("tabs").addEventListener("keydown", e => {
  const t = e.target.closest("[data-tab]");
  if (!t || !e.altKey || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
  e.preventDefault();
  const id = +t.dataset.tab, i = S.specs.findIndex(s => s.id === id);
  moveSpec(id, e.key === "ArrowLeft" ? i - 1 : i + 2);
  $("tabs").querySelector(`[data-tab="${id}"]`)?.focus();
});
$("tabs").addEventListener("click", e => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.close) { removeSpec(+t.dataset.close); return; }
  if (t.dataset.addtab) { $("fileIn").click(); return; }
  if (t.dataset.cmptab) { S.view = "cmp"; render(); return; }
  if (t.dataset.tab) { S.activeId = +t.dataset.tab; S.view = "spec"; setStatus(""); render(); }
});
$("tbody").addEventListener("click", e => {
  const del = e.target.closest("[data-del]");
  if (!del) return;
  const sp = activeSpec(), id = +del.dataset.del;
  sp.peaks = sp.peaks.filter(p => p.id !== id);
  if (sp.refId === id) sp.refId = null;
  sp.fit = null;
  setStatus("ピークを削除しました。再フィットしてください。");
  render();
});
$("tbody").addEventListener("change", e => {
  const sp = activeSpec();
  const r = e.target.closest("[data-ref]");
  if (r) { sp.refId = +r.dataset.ref; renderSpec(); return; }
  const nm = e.target.closest("[data-name]");
  if (nm) {
    const pk = sp.peaks.find(p => p.id === +nm.dataset.name);
    if (!pk) return;
    const v = nm.value.trim();
    pk.name = v && v !== autoName(sp, pk) ? v : ""; // emptying the field brings the automatic name back
    nm.value = peakName(sp, pk.id);
    nm.classList.toggle("auto", !pk.name);
    renderSpec({ skipTable: true });
  }
});
$("refSel").addEventListener("change", () => { const sp = activeSpec(); sp.refId = $("refSel").value ? +$("refSel").value : null; renderSpec(); });
$("refName").addEventListener("change", () => {
  const sp = activeSpec(), pk = sp.peaks.find(p => p.id === sp.refId);
  if (!pk) return;
  const v = $("refName").value.trim();
  pk.name = v && v !== autoName(sp, pk) ? v : "";
  $("refName").blur();
  renderSpec();
});
$("bRefFromCur").addEventListener("click", () => {
  const sp = activeSpec(), pk = sp.peaks.find(p => p.id === sp.refId);
  if (!pk) { setBulk("このファイルでは基準ピークが選ばれていません。", true); return; }
  $("bRefPos").value = +pk.c.toPrecision(6); $("bRefName").value = pk.name || "";
});
$("bRefApply").addEventListener("click", () => bulkRef(false));
$("bRefClear").addEventListener("click", () => bulkRef(true));
$("copyTbl").addEventListener("click", () => { const t = peakTSV(activeSpec()); t ? copyText(t, "ピーク面積の表") : setStatus("先にフィットしてください。", true); });
$("copyCurve").addEventListener("click", () => { const t = curveTSV(activeSpec()); t ? copyText(t, "フィット曲線データ") : setStatus("先にフィットしてください。", true); });

const cmpStatus = (msg, warn) => { $("cmpSum").textContent = msg; $("cmpSum").style.color = warn ? "var(--warn)" : ""; };
["qty", "gtol", "showErr"].forEach(id => $(id).addEventListener("change", renderCompare));
$("matrix").addEventListener("click", e => {
  const o = e.target.closest("[data-open]");
  if (o) { S.activeId = +o.dataset.open; S.view = "spec"; render(); return; }
  const rm = e.target.closest("[data-rm]");
  if (rm) removeSpec(+rm.dataset.rm);
});
$("undoBtn").addEventListener("click", undoRemove);
$("axisForm").addEventListener("submit", applyAxis);
$("axisEdit").addEventListener("click", () => { renderAxis(true); $("axName").focus(); });
$("axCancel").addEventListener("click", () => { $("axMsg").textContent = ""; renderAxis(); });
$("autoAssign").addEventListener("click", autoAssign);
$("lineAll").addEventListener("click", () => {
  S.lastGroups.filter(g => groupKeys(g).some(k => S.sel.has(k))).forEach(g => groupKeys(g).forEach(k => S.lineKeys.add(k)));
  renderCompare();
});
$("lineNone").addEventListener("click", () => { S.lineKeys.clear(); renderCompare(); });
$("selAll").addEventListener("click", () => {
  const keys = S.lastGroups.flatMap(plottableKeys);
  if (!keys.length) { cmpStatus(S.axis ? "横軸を割り当てたフィット済みのファイルがありません。" : "先に横軸を設定し、ファイルに値を割り当ててください。", true); return; }
  keys.forEach(k => S.sel.add(k));
  renderCompare();
});
$("selNone").addEventListener("click", () => { S.sel.clear(); renderCompare(); });
document.head.insertAdjacentHTML("beforeend", `<style>${REPORT_CSS}</style>`);
$("alignBtn").addEventListener("click", alignNamesRef);
$("reportOne").addEventListener("click", () => openReport([activeSpec()]));
$("reportAllBtn").addEventListener("click", () => openReport(sortedSpecs()));
$("reportCmp").addEventListener("click", () => openReport(sortedSpecs()));
$("repClose").addEventListener("click", () => { $("reportModal").hidden = true; });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("reportModal").hidden) $("reportModal").hidden = true; });
$("repImg").addEventListener("change", () => openReport(reportSpecs));
$("repCopyRich").addEventListener("click", copyRich);
$("repCopyMd").addEventListener("click", () => copyText(reportMarkdown(reportSpecs), "Markdown 形式のレポート", repStatus));
$("repCopyTsv").addEventListener("click", () => copyText(reportSpecs.filter(s => s.fit).map(peakTSV).join("\n\n"), "全ピークの表", repStatus));
// saving files: the artifact viewer grants it through the `downloads` capability; the local copy (file://) uses a plain download
let DL = null;
(async () => { try { DL = (await window.claude?.use?.("downloads")) || null; } catch { DL = null; } updateSaveButtons(); })();
const canSave = () => !!DL || location.protocol === "file:" || !window.claude; // the standalone site downloads directly
function updateSaveButtons() {
  ["repSave", "repSaveMd"].forEach(id => { $(id).hidden = !canSave(); });
  $("repPdf").hidden = !!window.claude; // claude.ai cannot open the print dialog; the standalone and local copies can
  renderProjectDialog?.();
}
// PDF: print only the report; in the print dialog choose "Save as PDF", which also lets the user pick where it goes
$("repPdf").addEventListener("click", () => {
  document.body.classList.add("printing-report");
  repStatus("印刷画面の送信先で「PDF に保存」を選ぶと、保存先を選んで PDF にできます。");
  window.print();
});
window.addEventListener("afterprint", () => document.body.classList.remove("printing-report"));
const reportFileName = ext => `peak_report_${fmtDate(new Date()).replace(/[: ]/g, "-")}.${ext}`;
// On the standalone site in Chrome / Edge every save opens the system "Save as" dialog, so the user picks folder and name
// (the dialog remembers the last folder). It must open while the click still counts as the user's gesture, so it opens
// first and the file is produced afterwards: `data` may be the contents, or a function that makes them.
const SAVE_TYPES = { png: ["image/png", "PNG 画像"], svg: ["image/svg+xml", "SVG 画像"], jpg: ["image/jpeg", "JPEG 画像"],
  html: ["text/html", "HTML ファイル"], md: ["text/markdown", "Markdown ファイル"], json: ["application/json", "暗号化プロジェクト"] };
const canPickFolder = () => typeof window.showSaveFilePicker === "function" && !window.claude && window.isSecureContext;
async function saveFile(filename, data, note, say = repStatus) {
  const make = async () => (typeof data === "function" ? await data() : data);
  if (canPickFolder()) {
    let handle;
    try {
      const ext = filename.split(".").pop().toLowerCase(), [mime, desc] = SAVE_TYPES[ext] || ["application/octet-stream", "ファイル"];
      handle = await window.showSaveFilePicker({ suggestedName: filename, id: "peak-integrator", startIn: "downloads", types: [{ description: desc, accept: { [mime]: ["." + ext] } }] });
    } catch (e) {
      if (e?.name === "AbortError") { say("保存をキャンセルしました。"); return false; }
      handle = null; // the dialog is unavailable here: fall back to an ordinary download below
    }
    if (handle) {
      try {
        const body = await make(), w = await handle.createWritable();
        await w.write(body instanceof Blob ? body : new Blob([body])); await w.close();
        say(`${handle.name} を保存しました。${note}`); return true;
      } catch { say("ファイルを書き込めませんでした。保存先を変えてもう一度試してください。", true); return false; }
    }
  }
  data = await make();
  if (DL) {
    try { await DL.save({ filename, data }); say(`${filename} を保存しました。${note}`); return true; }
    catch (e) {
      const code = e?.code;
      if (code === "declined") say("保存をキャンセルしました。");
      else if (code === "rate_limited") say("保存の確認がまだ開いています。少し待ってからもう一度押してください。", true);
      else { say("この画面ではファイルを保存できません。", true); if (!["bad_request", "too_large"].includes(code)) { DL = null; updateSaveButtons(); } }
      return false;
    }
  }
  if (location.protocol !== "file:" && window.claude) { say("この画面ではファイルを保存できません。", true); return false; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type: "text/plain" }));
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  say(`${filename} を保存しました。${note}`);
  return true;
}
$("repSave").addEventListener("click", () => saveFile(reportFileName("html"), reportDoc($("reportView").innerHTML), "ブラウザで開いて印刷すれば PDF にもできます。"));
$("repSaveMd").addEventListener("click", () => saveFile(reportFileName("md"), reportMarkdown(reportSpecs), ""));
$("emptyOpen").addEventListener("click", () => $("fileIn").click());
$("matrix").addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.sel) { t.checked ? S.sel.add(t.dataset.sel) : S.sel.delete(t.dataset.sel); renderCompare(); return; }
  if (t.dataset.rowsel) {
    const sp = S.specs.find(s => s.id === +t.dataset.rowsel);
    if (sp && ptOf(sp)) S.lastGroups.map(g => g.map.get(sp.id)).filter(Boolean).forEach(p => (t.checked ? S.sel.add(selKey(sp, p)) : S.sel.delete(selKey(sp, p))));
    renderCompare(); return;
  }
  if (t.dataset.colsel) {
    const g = S.lastGroups[+t.dataset.colsel];
    if (g) plottableKeys(g).forEach(k => (t.checked ? S.sel.add(k) : S.sel.delete(k)));
    renderCompare(); return;
  }
  if (t.dataset.line) {
    const g = S.lastGroups[+t.dataset.line];
    if (g) groupKeys(g).forEach(k => (t.checked ? S.lineKeys.add(k) : S.lineKeys.delete(k)));
    renderCompare(); return;
  }
  const sel = t.closest("[data-pt]");
  if (!sel) return;
  const sp = S.specs.find(s => s.id === +sel.dataset.pt);
  if (sp) { sp.pt = sel.value ? +sel.value : null; renderCompare(); }
});
$("copyWide").addEventListener("click", () => { const t = wideTSV(); t ? copyText(t, "比較表", cmpStatus) : cmpStatus("フィット済みのファイルがありません。", true); });
$("copyLong").addEventListener("click", () => { const t = longTSV(); t ? copyText(t, "縦長形式の表", cmpStatus) : cmpStatus("フィット済みのファイルがありません。", true); });

let dragDepth = 0;
window.addEventListener("dragenter", e => { if (e.dataTransfer?.types?.includes("Files")) { dragDepth++; $("drop").hidden = false; } });
window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("drop").hidden = true; });
window.addEventListener("dragover", e => e.preventDefault());
window.addEventListener("drop", async e => {
  e.preventDefault(); dragDepth = 0; $("drop").hidden = true;
  if (e.dataTransfer.files.length) await readFiles([...e.dataTransfer.files]);
});
const rerenderTheme = () => S.specs.length && render();
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", rerenderTheme);
new MutationObserver(rerenderTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

async function boot() {
  if (await restoreAutosave()) return; // the previous session's work takes priority over the sample
  // builds without a bundled sample (the standalone site) start on the empty "add a file" screen
  if (SAMPLE_TEXT.startsWith("__")) { render(); return; }
  const [sp] = loadFiles([{ name: SAMPLE_NAME, text: SAMPLE_TEXT }], { sample: true });
  if (!sp) return;
  sp.st.xmin = 5.8;
  detectSpec(sp);
  setBulk("ファイルを追加すると、このサンプルと入れ替わります。");
  render();
  await fitActive();
}
if (window.Plotly) boot();
else setBulk("グラフライブラリを読み込めませんでした。ネットワーク接続を確認してください。", true);
