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
  gref: { on: false, mode: "pos", pos: NaN, tol: 0.3, name: "", add: true } }; // the reference peak common to every file

/* ---------- parsing ---------- */
function decode(buf) {
  const b = new Uint8Array(buf instanceof ArrayBuffer ? buf : buf.buffer || buf);
  // UTF-16 (some instruments write it): a byte-order mark, or every other byte 0 in the first part
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) return new TextDecoder(b[0] === 0xff ? "utf-16le" : "utf-16be").decode(buf);
  if (b.length >= 8) {
    let ev = 0, od = 0; const L = Math.min(b.length, 400) & ~1;
    for (let i = 0; i < L; i += 2) { if (b[i] === 0) ev++; if (b[i + 1] === 0) od++; }
    if (od > L / 2 * 0.6 && ev < L / 2 * 0.1) return new TextDecoder("utf-16le").decode(buf);
    if (ev > L / 2 * 0.6 && od < L / 2 * 0.1) return new TextDecoder("utf-16be").decode(buf);
  }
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
  // the delimiter that turns the most lines into "number, number, …" (so a header line that starts with a date does not decide it);
  // with ";" / tab / spaces a decimal comma (10,5) is read as 10.5
  const splitBy = (t, dl) => (dl === "ws" ? t.split(/\s+/) : t.split(dl)).map(f => f.trim().replace(/^["']|["']$/g, "").trim());
  const dec = (f, dl) => (dl !== "," && /^[-+]?\d*,\d+([eE][-+]?\d+)?$/.test(f) ? f.replace(",", ".") : f);
  let delim = null, bestN = 0;
  for (const dl of ["\t", ",", ";", "ws"]) {
    let n = 0;
    for (const l of lines) { const t = l.trim(); if (!t) continue; const f = splitBy(t, dl); if (f.length >= 2 && isNum(dec(f[0], dl)) && isNum(dec(f[1], dl))) n++; }
    if (n > bestN) { bestN = n; delim = dl; }
  }
  if (!delim) return null;
  const split = t => splitBy(t, delim).map(f => dec(f, delim));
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
function median(a) { const s = Float64Array.from(a).sort(), h = s.length >> 1; return !s.length ? NaN : s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; }
// Savitzky–Golay smoothing: a polynomial of the given order fitted by least squares in a moving window of w points (odd), its value at
// the centre; the ends are handled by mirroring the curve. Keeps peak heights and widths better than a plain moving average.
function sgCoef(w, order) {
  const m = (w - 1) >> 1, P = order + 1, A = [];
  for (let i = -m; i <= m; i++) A.push(Array.from({ length: P }, (_, j) => i ** j));
  const N = Array.from({ length: P }, (_, a) => Array.from({ length: P }, (_, b) => A.reduce((s, r) => s + r[a] * r[b], 0)));
  // first row of (AᵀA)⁻¹ by Gauss–Jordan on [N | e0]
  const M = N.map((r, i) => [...r, i === 0 ? 1 : 0]);
  for (let c = 0; c < P; c++) {
    let piv = c; for (let r = c + 1; r < P; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c]; for (let k = c; k <= P; k++) M[c][k] /= d;
    for (let r = 0; r < P; r++) if (r !== c) { const f = M[r][c]; for (let k = c; k <= P; k++) M[r][k] -= f * M[c][k]; }
  }
  const z = M.map(r => r[P]); // (AᵀA)⁻¹ e0 (symmetric, so this is its first row)
  return A.map(r => r.reduce((s, v, j) => s + v * z[j], 0));
}
function sgFilter(y, w, order) {
  const n = y.length;
  w = Math.max(order % 2 === 0 ? order + 1 : order + 2, w | 1); // odd, and more points than the polynomial has terms
  if (n < w) return Float64Array.from(y);
  const c = sgCoef(w, order), m = (w - 1) >> 1, out = new Float64Array(n);
  const at = i => y[i < 0 ? -i : i >= n ? 2 * n - 2 - i : i];
  for (let i = 0; i < n; i++) { let s = 0; for (let k = -m; k <= m; k++) s += c[k + m] * at(i + k); out[i] = s; }
  return out;
}
// noise level of a curve: the robust spread of point-to-point differences (white noise σ)
function noiseOf(y) { const d = []; for (let i = 1; i < y.length; i++) d.push(Math.abs(y[i] - y[i - 1])); return d.length ? median(d) * 1.4826 / Math.SQRT2 : 0; }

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
  if (kind === "ir") { // the fingerprint region by default, unless the data hardly cover it (then all of the data)
    const a = Math.max(lo, 600), b = Math.min(hi, 1800);
    let n = 0; for (const v of x) if (v >= a && v <= b) n++;
    if (b > a && n >= 20) { lo = a; hi = b; }
  }
  return { xmin: +lo.toPrecision(6), xmax: +hi.toPrecision(6), invert: false, bl: "als", lam: d.lam, p: 0.01, model: "pvoigt", prom: 5, maxw: d.maxw, revx: d.revx };
}
function dataRange(sp) {
  let lo = Infinity, hi = -Infinity, n = 0;
  for (let i = 0; i < sp.x.length; i++) { const v = sp.x[i]; if (Number.isFinite(v) && Number.isFinite(sp.y[i])) { if (v < lo) lo = v; if (v > hi) hi = v; n++; } }
  return n ? { lo, hi, n } : null;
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
  const ys = smooth(yc), n = ys.length, found = [];
  // noise level from the point-to-point differences of the raw curve (robust: median absolute difference); a peak must also stand
  // well above it, so a flat, noisy file does not give dozens of "peaks"
  const dif = []; for (let i = 1; i < yc.length; i++) dif.push(Math.abs(yc[i] - yc[i - 1]));
  const noise = dif.length ? median(dif) * 1.4826 / Math.SQRT2 : 0;
  const minProm = Math.max((st.prom || 5) / 100 * (arrMax(ys) - arrMin(ys)), 4 * noise);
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
// thrown from inside the fit loop when the user presses キャンセル; callers put back what they changed
class FitCancelled extends Error { constructor() { super("cancelled"); this.name = "FitCancelled"; } }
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
    if (opts.cancel?.()) throw new FitCancelled();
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
  // transmittance (%T) data: absorptions are dips, so they are turned upward for detection and fitting
  const head = [...(d.colNames || []), ...Object.keys(d.meta || {}), ...Object.values(d.meta || {})].join(" ");
  if (sp.kind === "ir" && /%\s*T\b|transmittance|透過率|透過/i.test(head) && !/absorbance|吸光度|ABS\b/i.test(head)) sp.st.invert = true;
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
// a file's condition as shown in graphs: value and unit ("24 h"), or "" when none is set
const condText = sp => { const p = ptOf(sp); return p ? p.label + (S.axis.unit ? ` ${S.axis.unit}` : "") : ""; };
// a file's label by a graph's choice: its condition ("24 h"), its name, or both; a file without a condition shows its name
function specLabel(sp, by = "cond") {
  const c = condText(sp);
  if (!c || by === "name") return sp.name;
  return by === "both" ? `${c} (${sp.name})` : c;
}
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
  const old = (sp.fit?.peaks || sp.peaks).map(p => ({ c: p.c, w: p.w, src: sp.peaks.find(q => q.id === p.id) || p })).filter(o => o.src && (o.src.name || o.src.phases?.length));
  sp.peaks = detect(x, Float64Array.from(y, (v, i) => v - guess[i]), sp.st).map(p => ({ id: S.nextPeakId++, ...p, eta: 0.5 }));
  // names and phase assignments move to the new peak at (nearly) the same place, so detecting again does not wipe them
  const tol = parseFloat($("gtol")?.value) || 0, taken = new Set();
  for (const o of old.sort((a, b) => a.c - b.c)) {
    let best = null, bd = Infinity;
    for (const p of sp.peaks) { const d = Math.abs(p.c - o.c); if (!taken.has(p) && d < bd) { bd = d; best = p; } }
    if (!best || bd > Math.max(tol, 0.5 * Math.max(o.w || 0, best.w || 0))) continue;
    taken.add(best);
    if (o.src.name) best.name = o.src.name;
    if (o.src.phases?.length) best.phases = o.src.phases.slice();
  }
  sp.refId = null; sp.fit = null;
  applyGlobalRef(sp);
  return sp.peaks.length;
}
// the common reference peak (S.gref): once set, every file uses the peak nearest that position (within ±tol) as its
// reference, named alike; a file without such a peak gets one added there (when allowed). 0 = no reference, 1 = found, 2 = added
// mode "maxArea" / "maxHeight": the largest peak of each file instead (re-chosen after every fit)
function applyGlobalRef(sp) {
  const G = S.gref;
  if (!G?.on) return 0;
  let near = null, added = false;
  if (G.mode === "maxArea" || G.mode === "maxHeight") near = largestPeak(sp, G.mode === "maxArea" ? "area" : "height");
  else {
    if (!Number.isFinite(G.pos)) return 0;
    near = sp.peaks.reduce((b, q) => (!b || Math.abs(q.c - G.pos) < Math.abs(b.c - G.pos) ? q : b), null);
    if (!near || Math.abs(near.c - G.pos) > G.tol) { near = G.add ? insertPeak(sp, G.pos) : null; added = !!near; }
  }
  if (!near) return 0;
  // the common name moves with the reference: a peak that stops being the reference gives it back
  const prev = sp.peaks.find(p => p.id === sp.refId);
  if (prev && prev !== near && G.name && prev.name === G.name) prev.name = "";
  sp.refId = near.id;
  if (G.name) near.name = G.name;
  return added ? 2 : 1;
}
// the largest peak inside the fitted range: by the fitted area / height when the file is fitted, otherwise by the
// detection estimate (pseudo-Voigt area from height and FWHM)
function largestPeak(sp, by) {
  const { x } = working(sp.st, sp);
  const lo = x.length ? Math.min(x[0], x[x.length - 1]) : -Infinity, hi = x.length ? Math.max(x[0], x[x.length - 1]) : Infinity;
  const val = p => {
    const f = sp.fit?.peaks.find(q => q.id === p.id);
    if (by === "height") return f ? f.h : p.h;
    if (f && Number.isFinite(f.area)) return f.area;
    const eta = Number.isFinite(p.eta) ? p.eta : 0.5;
    return p.h * p.w * (eta * Math.PI / 2 + (1 - eta) * Math.sqrt(Math.PI / (4 * Math.LN2)));
  };
  return sp.peaks.filter(p => p.c >= lo && p.c <= hi).reduce((b, p) => (!b || val(p) > val(b) ? p : b), null);
}
// tol > 0: peak set copied from another file → re-estimate heights from this file and keep centers within ±tol
async function fitSpec(sp, { tol = 0, onProgress, cancel = () => S.cancelFit } = {}) {
  const { x, y } = working(sp.st, sp), n = x.length;
  if (n < 5) { sp.fit = null; return null; }
  let init = sp.peaks.filter(p => p.c >= x[0] && p.c <= x[n - 1]);
  if (!init.length) { sp.fit = null; return null; }
  if (tol > 0) {
    const { guess } = prelim(x, y, sp.st);
    const ys = smooth(Float64Array.from(y, (v, i) => v - guess[i])), floor = 1e-3 * (arrMax(ys) - arrMin(ys));
    init = init.map(p => ({ ...p, h: Math.max(ys[Math.min(n - 1, lowerBound(x, p.c))], floor) }));
  }
  const F = await fitCore(x, y, init, sp.st, { centerTol: tol, onProgress, cancel });
  for (const p of F.peaks) {
    const pk = sp.peaks.find(q => q.id === p.id);
    Object.assign(pk, { h: p.h, c: p.c, w: p.w, eta: F.model === "pvoigt" ? p.eta : pk.eta });
  }
  F.file = sp.name;
  sp.fit = F;
  if (S.gref.on && S.gref.mode !== "pos") applyGlobalRef(sp); // "largest peak" is decided on the fitted values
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
// on-screen size of every graph: the figure's viewW / viewH (px; empty = fit the page). Each graph can also be resized by dragging its
// bottom-right corner (CSS resize); the browser then writes the new size into the element's style, which is noticed here and kept.
const plotFig = el => { try { return el.closest("[data-fig]") ? figOf(el) : S.pfigs?.[el.id] || null; } catch { return null; } };
function presize(el) {
  const f = plotFig(el);
  if (!f) return;
  const w = Number.isFinite(f.viewW) ? `${Math.round(f.viewW)}px` : "", h = Number.isFinite(f.viewH) ? `${Math.round(f.viewH)}px` : "";
  if (el.style.width !== w) el.style.width = w;
  if (el.style.height !== h) el.style.height = h;
  el._piSet = { w, h };
  if (!el._piObs) {
    el._piObs = new ResizeObserver(() => {
      if (el._piSet && (el.style.width !== el._piSet.w || el.style.height !== el._piSet.h)) { // dragged by the user
        const g = plotFig(el);
        if (g) {
          if (el.style.width) g.viewW = Math.round(el.offsetWidth);
          if (el.style.height) g.viewH = Math.round(el.offsetHeight);
          el._piSet = { w: el.style.width, h: el.style.height };
          const box = el.closest("[data-fig]") || el.parentElement?.querySelector(".pfset");
          box?.querySelectorAll('[data-k="viewW"], [data-k="viewH"]').forEach(i => { const v = g[i.dataset.k]; i.value = Number.isFinite(v) ? v : ""; });
          clearTimeout(el._piSave); el._piSave = setTimeout(() => { scheduleAutosave(); updateDirty?.(); }, 300);
        }
      }
      cancelAnimationFrame(el._piRaf);
      el._piRaf = requestAnimationFrame(() => { if (el.data && el._fullLayout && el.offsetParent) try { Plotly.Plots.resize(el); } catch {} });
    });
    el._piObs.observe(el);
  }
}
if (window.Plotly) { const react = Plotly.react.bind(Plotly);
  Plotly.react = (gd, ...rest) => { const el = typeof gd === "string" ? document.getElementById(gd) : gd; if (el) presize(el); const r = react(el || gd, ...rest); if (el) { fmtHook(el); Promise.resolve(r).then(() => fmtHook(el), () => {}); } return r; }; }
/* ---------- the format panel (Excel-like): the settings of the graph you touched, on the right ---------- */
// FMT.id: the data-fig id of the graph shown ("3", "s1", "d1", "trend", "t:p1", "p:nmfRecon" …)
const FMT = { id: null, curve: null, scroll: 0 };
const fmtOn = () => document.body.classList.contains("fmt-on");
// the data-fig id that holds a plot's settings
const fmtIdOfPlot = el => { const c = el.closest("[data-fig]"); if (c) return c.dataset.fig; return document.querySelector(`[data-fig="p:${CSS.escape(el.id)}"]`) ? `p:${el.id}` : null; };
const fmtBox = id => (id ? document.querySelector(`[data-fig="${CSS.escape(id)}"]`) : null);
const fmtSetOf = id => fmtBox(id)?.querySelector("details.ovset") || null;
const fmtPlotOf = id => { const b = fmtBox(id); if (!b) return null; return id.startsWith("p:") ? document.getElementById(id.slice(2)) : b.querySelector(".js-plotly-plot"); };
const shownIn = el => !!el && !el.closest("[hidden]") && getComputedStyle(el.closest("section, .grid, main") || el).display !== "none";
function fmtName(id) {
  const b = fmtBox(id); if (!b) return "";
  if (id.startsWith("p:")) return b.closest(".plotbox")?.querySelector(".figbar-t")?.textContent.trim() || "グラフ";
  const t = b.querySelector('.fighead [data-k="title"], [data-k="title"]');
  return (t && (t.value || t.placeholder)) || b.querySelector("h3, h4, .figbar-t")?.textContent.trim() || "グラフ";
}
// the first graph with settings on the page now shown
function fmtFirstShown() {
  for (const d of document.querySelectorAll("details.ovset")) { const box = d.closest("[data-fig]"); if (box && shownIn(box) && !box.closest("details:not([open])")) return box.dataset.fig; }
  return null;
}
function fmtSync() {
  const on = fmtOn();
  let id = FMT.id;
  if (on && (!id || !shownIn(fmtBox(id)))) id = FMT.id = fmtFirstShown();
  const set = on ? fmtSetOf(id) : null;
  document.querySelectorAll("details.ovset.docked").forEach(d => { if (d !== set) d.classList.remove("docked"); });
  document.querySelectorAll(".fmt-sel").forEach(el => { if (!on || el !== fmtPlotOf(id)) el.classList.remove("fmt-sel"); });
  // only touch what changes: the observer below would otherwise wake this again every frame
  if ($("fmtEmpty").hidden !== !!set) $("fmtEmpty").hidden = !!set;
  const nm = set ? fmtName(id) : "グラフを選んでください"; if ($("fmtName").textContent !== nm) $("fmtName").textContent = nm;
  if (!set) return;
  if (!set.classList.contains("docked")) { set.classList.add("docked"); if (!set.open) set.open = true; set.scrollTop = FMT.scroll; }
  fmtPlotOf(id)?.classList.add("fmt-sel");
}
let fmtRaf = 0;
const fmtLater = () => { cancelAnimationFrame(fmtRaf); fmtRaf = requestAnimationFrame(fmtSync); };
new MutationObserver(() => { if (fmtOn()) fmtLater(); }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
document.addEventListener("scroll", e => { if (e.target.classList?.contains("docked")) FMT.scroll = e.target.scrollTop; }, true);
function fmtToggle(on) {
  document.body.classList.toggle("fmt-on", on);
  $("fmtBtn").setAttribute("aria-pressed", String(on));
  uiPref("fmt", on ? "1" : "0");
  fmtSync();
  window.dispatchEvent(new Event("resize")); // graphs take the new page width
}
// open one section (and a curve's row) of the shown graph's settings
function fmtOpen(id, sec, key) {
  FMT.id = id; FMT.scroll = 0;
  const box = fmtBox(id); if (!box) return;
  box.closest("details:not([open])")?.setAttribute("open", "");
  fmtSync();
  const set = fmtSetOf(id); if (!set) return;
  let el = key != null ? set.querySelector(`.ov-names [data-row="${CSS.escape(String(key))}"]`) : null;
  if (!el && sec) el = set.querySelector(`[data-sec="${sec}"]`);
  if (!el) { set.scrollTop = 0; return; }
  set.scrollTop = Math.max(0, el.offsetTop - 8); FMT.scroll = set.scrollTop;
  el.classList.remove("fmt-flash"); void el.offsetWidth; el.classList.add("fmt-flash");
  (key != null ? el.querySelector("[data-scol]") : null)?.focus({ preventScroll: true });
}
// curve and legend clicks come from Plotly; where on the graph a click fell decides the section
function fmtHook(el) {
  if (el._fmtHooked || !el.on) return;
  el._fmtHooked = true;
  el.on("plotly_click", d => { const pt = d?.points?.[0]; FMT.curve = { el, key: pt?.data?.meta ?? null, t: Date.now() }; });
  el.on("plotly_legendclick", d => {
    if (!fmtOn()) return true; // the panel is closed: the legend keeps hiding / showing curves
    FMT.curve = { el, key: d?.data?.[d.curveNumber]?.meta ?? null, t: Date.now(), legend: true };
    return false;
  });
}
// Plotly covers the page while the mouse is down, so the click itself never reaches the graph: a press on a graph and a release
// close to it count as a click; Plotly's own curve / legend events (fired on release) are read a moment later
let fmtDown = null;
document.addEventListener("pointerdown", e => {
  fmtDown = null;
  if (!fmtOn() || e.button !== 0) return;
  const el = e.target.closest?.(".js-plotly-plot");
  if (!el || e.target.closest(".modebar")) return;
  fmtDown = { el, x: e.clientX, y: e.clientY };
}, true);
document.addEventListener("pointerup", e => {
  const d = fmtDown; fmtDown = null;
  if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) return; // a drag (zoom / pan), not a click
  setTimeout(() => fmtClick(d.el, d.x, d.y), 60);
}, true);
function fmtClick(el, cx, cy) {
  const id = fmtIdOfPlot(el); if (!id) return;
  const c = FMT.curve && FMT.curve.el === el && Date.now() - FMT.curve.t < 800 ? FMT.curve : null; FMT.curve = null;
  if (c && c.key != null) return fmtOpen(id, "series", c.key);
  const L = el._fullLayout, r = el.getBoundingClientRect();
  if (!L) return fmtOpen(id);
  const s = L._size, x = cx - r.left, y = cy - r.top;
  const sec = c?.legend ? "series" : y > s.t + s.h ? "x" : x < s.l ? "y" : y < s.t ? "text" : x > s.l + s.w ? "series" : null;
  fmtOpen(id, sec);
}
$("fmtBtn").addEventListener("click", () => fmtToggle(!fmtOn()));
$("fmtClose").addEventListener("click", () => fmtToggle(false));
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
  $("viewSvd").hidden = empty || S.view !== "svd";
  $("count").textContent = empty ? "" : `${S.specs.length} ファイル · フィット済み ${S.specs.filter(s => s.fit).length}`;
  if (empty) return;
  if (S.view === "spec") renderSpec(); else if (S.view === "diff") renderDiff(); else if (S.view === "svd") renderSvd(); else renderCompare();
  scheduleAutosave();
}
function renderTabs() {
  const tabs = S.specs.map(sp => {
    const sel = S.view === "spec" && sp.id === S.activeId;
    return `<div class="tabitem ${sel ? "sel" : ""}" draggable="true" data-drag="${sp.id}" title="ドラッグで順番を変えられます (Alt + ← / → でも移動)">
      <button class="tab" type="button" role="tab" aria-selected="${sel}" data-tab="${sp.id}" title="${esc(sp.name)}">
        <span class="dot ${sp.fit ? "on" : ""}" aria-hidden="true"></span><span class="nm">${esc(sp.name)}</span>${condText(sp) ? `<span class="tabcond">${esc(condText(sp))}</span>` : ""}</button>
      <button class="tabx" type="button" data-close="${sp.id}" aria-label="${esc(sp.name)} を閉じる" title="閉じる">×</button>
    </div>`;
  });
  tabs.push(`<button class="tab add" type="button" data-addtab="1">＋ 追加</button>`);
  $("cmpBtn").hidden = !S.specs.length;
  $("cmpBtn").setAttribute("aria-selected", String(S.view === "cmp"));
  $("diffBtn").hidden = !S.specs.length;
  $("diffBtn").setAttribute("aria-selected", String(S.view === "diff"));
  $("svdBtn").hidden = !S.specs.length;
  $("svdBtn").setAttribute("aria-selected", String(S.view === "svd"));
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
  $("ptHint").textContent = S.axis ? `横軸: ${axisTitle()}` : "左の「⓪ データの条件」で何を変えたかを決めると、ここで値を割り当てられます。";
  $("alsBox").hidden = st.bl !== "als";
  $("lamv").textContent = "1e" + (+st.lam).toFixed(2).replace(/\.?0+$/, "");
  const multi = sp.cols.length > 2;
  $("ycolBox").hidden = !multi; $("splitCols").hidden = !multi;
  if (multi) $("ycol").innerHTML = sp.colNames.slice(1).map((nm, j) => `<option value="${j + 1}" ${j + 1 === sp.ycol ? "selected" : ""}>${esc(nm)}</option>`).join("");
  // step 0: the condition of this file (what was varied, and its value here)
  const nSet = S.specs.filter(s => ptOf(s)).length;
  $("condNow").innerHTML = S.axis
    ? `${esc(S.axis.name)}: <b>${condText(sp) ? esc(condText(sp)) : "このファイルは未設定"}</b><br><span class="hint">${nSet} / ${S.specs.length} ファイルに値あり</span>`
    : `<span class="hint">まだ決まっていません。${S.specs.length >= 2 ? "複数のデータを比べるときは、最初に決めておくと全グラフに反映されます。" : ""}</span>`;
  $("condOpen").textContent = S.axis ? "条件を変更する…" : "条件を設定する…";
  $("condStep").classList.toggle("attn", !S.axis && S.specs.length >= 2);
  // what the data itself covers, next to the range inputs, so the user knows what numbers make sense
  const r = dataRange(sp), u = UNIT(sp.kind);
  document.querySelectorAll("[data-unit]").forEach(e => { e.textContent = u ? `(${u})` : ""; });
  if (r) {
    const { x: wx } = working(st, sp), fmt = v => +v.toPrecision(6);
    const full = !(Number.isFinite(st.xmin) && st.xmin > r.lo + 1e-9) && !(Number.isFinite(st.xmax) && st.xmax < r.hi - 1e-9);
    $("rangeInfo").innerHTML = `データ全体: <b>${fmt(r.lo)} – ${fmt(r.hi)}</b> ${u} (${r.n} 点)<br>解析に使う点: <b>${wx.length}</b> 点${full ? " (全範囲)" : ""}`;
    $("rangeFull").disabled = full;
  } else { $("rangeInfo").textContent = ""; $("rangeFull").disabled = true; }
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
    traces.push({ x, y: F.yfit, mode: "lines", name: "fit", line: { color: css("--fit"), width: 2 }, hoverinfo: "skip" });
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
  // phase assignments: a dotted line above each assigned peak, topped by a coloured mark per phase
  const phShapes = [];
  if (S.showPhase && S.phases.length) {
    const ys = smooth(Float64Array.from(y, (v, i) => v - base[i])), lo = Math.min(x[0], x[x.length - 1]), hi = Math.max(x[0], x[x.length - 1]);
    const marks = (F ? F.peaks : sp.peaks).filter(p => p.c >= lo && p.c <= hi && phasesOfPeak(sp, p.id).length).map(p => {
      const i = Math.min(x.length - 1, lowerBound(x, p.c));
      return { x: p.c, y: F ? base[i] + p.h : base[i] + Math.max(ys[i], 0), phases: phasesOfPeak(sp, p.id), label: esc(peakLabel(sp, p.id)) };
    });
    const pf = pfigOf("plot"), sc = Number.isFinite(pf.phScale) && pf.phScale > 0 ? pf.phScale : 1;
    drawPhaseMarks(marks, PH_GEOM(((arrMax(y) - arrMin(y)) || 1) / 3, sc), traces, phShapes, Number.isFinite(pf.phSize) ? pf.phSize : 10);
  }
  // legend keys: the graph's settings (names, order) follow these
  const KEYS = { data: "data", baseline: "baseline", fit: "fit", 初期ピーク: "init" };
  for (const t of traces) { if (KEYS[t.name]) t.key = KEYS[t.name]; else if (String(t.name || "").startsWith("基準 (=1)")) t.key = "ref"; }
  const keyed = traces.filter(t => t.key), labs = Object.fromEntries(keyed.map(t => [t.key, t.key === "ref" ? "基準ピーク (=1)" : t.key === "init" ? "初期ピーク" : t.name]));
  const cols = Object.fromEntries(keyed.map(t => [t.key, t.line?.color || (typeof t.marker?.color === "string" ? t.marker.color : accent)]));
  const T = figText(pfigOf("plot"));
  drawPfig({ id: "plot", traces, labels: labs, colors: cols, xDef: xlabelOf(sp.kind), yDef: "Intensity", kind: "spec", rev: st.revx, phase: S.showPhase && S.phases.length > 0,
    xExtra: { anchor: "y2" }, yExtra: { domain: F ? [0.27, 1] : [0, 1] },
    layout: { hovermode: "x", dragmode: "zoom", uirevision: sp.id, annotations: ann, shapes: phShapes,
      yaxis2: { ...ovAxis("残差", NaN, NaN, NaN, false, pfigOf("plot").grid, () => {}, T), domain: [0, 0.2], visible: !!F } } }).then(gd => {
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
      ${phaseCell(pk)}
      <td><button class="x" type="button" data-del="${pk.id}" aria-label="ピーク ${i + 1} を削除">✕</button></td>
    </tr>`;
  });
  if (F && sp.peaks.length) rows.push(`<tr class="total"><td class="l">合計</td><td></td><td></td><td></td><td></td><td></td><td></td><td><b>${sig(F.sum, 6)}</b></td><td></td><td>100</td><td></td><td></td><td></td><td></td></tr>`);
  if (!sp.peaks.length) rows.push(`<tr><td class="l muted-cell" colspan="14">ピークがありません。「自動検出」を押すか、グラフ上のピーク位置をクリックしてください。</td></tr>`);
  $("tbody").innerHTML = rows.join("");
  renderPhaseBoxes();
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
// shiftOf(sp) (optional): how far that file's x axis is off; peaks are then matched at c − shift (the multivariate page's alignment)
function buildGroups(specs, tol, shiftOf) {
  const gs = [];
  const add = (g, sp, p) => {
    const c = p.c - (shiftOf ? shiftOf(sp) || 0 : 0);
    g.map.set(sp.id, p); g.sum += c; g.wsum += p.w; g.mean = g.sum / g.map.size; g.w = g.wsum / g.map.size;
    g.lo = Math.min(g.lo, c); g.hi = Math.max(g.hi, c);
    const nm = customName(sp, p.id); if (nm) g.names.add(nm);
  };
  for (const sp of specs) {
    const peaks = sp.fit.peaks, pairs = [], sh = shiftOf ? shiftOf(sp) || 0 : 0;
    peaks.forEach((p, i) => gs.forEach((g, j) => {
      const d = Math.abs(p.c - sh - g.mean), thr = Math.max(tol, 0.5 * Math.max(p.w, g.w));
      const nm = customName(sp, p.id), sameName = !!nm && g.names.has(nm);
      if (d <= thr || (sameName && d <= 5 * thr)) pairs.push({ i, j, d: sameName ? d - 1e9 : d }); // a shared name wins first
    }));
    pairs.sort((a, b) => a.d - b.d);
    const usedP = new Set(), usedG = new Set();
    for (const { i, j } of pairs) { if (usedP.has(i) || usedG.has(j)) continue; usedP.add(i); usedG.add(j); add(gs[j], sp, peaks[i]); }
    peaks.forEach((p, i) => { if (!usedP.has(i)) { const g = { map: new Map(), sum: 0, wsum: 0, mean: p.c - sh, w: p.w, lo: Infinity, hi: -Infinity, names: new Set() }; add(g, sp, p); gs.push(g); } });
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
  renderSch(groups, fitted);
}
// crystallite size by the Scherrer equation for each chosen peak in each fitted XRD file
// β (rad) = instrument-corrected width; D = K λ / (β cos θ); the width's standard error comes from the fit (FWHM) or from the area and height (integral breadth)
function schRows(groups, fitted) {
  const C = S.sch, rows = [], chosen = groups.filter(g => C.keys.includes(seriesKey(g)));
  for (const g of chosen) for (const sp of fitted) {
    const p = g.map.get(sp.id); if (!p) continue;
    const xrd = sp.kind === "xrd";
    let bo, ebo;
    if (C.wtype === "int") { bo = p.h > 0 ? p.area / p.h : NaN; ebo = Number.isFinite(bo) ? bo * Math.hypot((p.areaErr || 0) / p.area, (p.eh || 0) / p.h) : NaN; }
    else { bo = p.w; ebo = Number.isFinite(p.ew) ? p.ew : NaN; }
    const bi = Number.isFinite(C.inst) ? C.inst : 0;
    let b = NaN, db = NaN, note = "";
    if (!(bo > 0)) note = "幅を求められません";
    else if (bo <= bi) note = "装置の広がり以下";
    else if (C.corr === "lorentz") { b = bo - bi; db = 1; }
    else { b = Math.sqrt(bo * bo - bi * bi); db = bo / b; }
    const th = p.c / 2 * Math.PI / 180, br = b * Math.PI / 180;
    const D = xrd && br > 0 ? C.K * C.lam / (br * Math.cos(th)) / 10 : NaN; // Å → nm
    const eb = Number.isFinite(ebo) ? ebo * db : NaN, eD = Number.isFinite(D) && Number.isFinite(eb) ? D * eb / b : NaN;
    rows.push({ g, sp, p, tt: p.c, bo, ebo, b, eb, D, eD, note: !xrd ? "XRD ではありません" : note });
  }
  return { rows, chosen };
}
function renderSch(groups, fitted) {
  const C = S.sch;
  const sel = $("schLamSel"), known = [...sel.options].some(o => o.value !== "custom" && Math.abs(+o.value - C.lam) < 1e-6);
  if (document.activeElement !== sel) sel.value = known && !C.lamCustom ? [...sel.options].find(o => o.value !== "custom" && Math.abs(+o.value - C.lam) < 1e-6).value : "custom";
  $("schLamBox").hidden = sel.value !== "custom";
  if (document.activeElement !== $("schLam")) $("schLam").value = C.lam;
  if (document.activeElement !== $("schK")) $("schK").value = C.K;
  $("schW").value = C.wtype; $("schCorr").value = C.corr;
  if (document.activeElement !== $("schInst")) $("schInst").value = Number.isFinite(C.inst) ? C.inst : "";
  $("schY").querySelectorAll("button").forEach(b => { const on = b.dataset.v === C.y; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
  $("schChips").innerHTML = groups.length ? groups.map((g, k) => `<label class="chip"><input type="checkbox" data-schg="${esc(seriesKey(g))}" ${C.keys.includes(seriesKey(g)) ? "checked" : ""}>
      <span class="sw2" style="background:${PALETTE[k % PALETTE.length]}"></span>${esc(groupLabel(g))}<span class="err">${g.map.size}/${fitted.length}</span></label>`).join("") : '<span class="hint">フィット済みのファイルがありません。</span>';
  const { rows, chosen } = schRows(groups, fitted), size = C.y === "size";
  const nonX = fitted.filter(sp => sp.kind !== "xrd").length;
  $("schSum").innerHTML = !chosen.length ? "計算するピークを上から選んでください (例: 12.58° のピーク)。" :
    `λ = ${sig(C.lam, 5)} Å、K = ${sig(C.K, 3)}、幅 = ${C.wtype === "int" ? "積分幅" : "半値全幅"}、装置の広がり ${Number.isFinite(C.inst) && C.inst > 0 ? `${sig(C.inst, 3)}° を${C.corr === "gauss" ? "二乗で" : "そのまま"}引いています` : "は補正していません (サイズは下限)"}。` +
    (rows.some(r => r.D > 100) ? ` <span class="warnline">100 nm を超える値は、幅が装置の広がりに近く、確かではありません。</span>` : "") +
    (nonX ? ` <span class="warnline">XRD でないファイル ${nonX} 本は計算していません。</span>` : "");
  // graph: one curve per peak, against the data condition (or the file)
  const numAx = S.axis?.kind === "num", traces = [], labels = {}, colors = {};
  const xOf = sp => { const pt = ptOf(sp); return pt ? (numAx ? pt.v : pt.label) : sp.name; };
  const anyPt = rows.some(r => ptOf(r.sp)), useNum = numAx && anyPt;
  chosen.forEach(g => {
    const k = seriesKey(g), col = PALETTE[groups.indexOf(g) % PALETTE.length];
    const rs = rows.filter(r => r.g === g && (!useNum || ptOf(r.sp))).sort((a, b) => (ptOf(a.sp)?.v ?? 0) - (ptOf(b.sp)?.v ?? 0));
    const vs = rs.map(r => (size ? r.D : r.bo)), es = rs.map(r => (size ? r.eD : r.ebo));
    labels[k] = `${groupLabel(g)}°`; colors[k] = col;
    traces.push({ key: k, x: rs.map(r => xOf(r.sp)), y: vs.map(v => (Number.isFinite(v) ? v : null)), mode: "lines+markers", type: "scatter", name: esc(labels[k]),
      line: { width: 1.6, color: col }, marker: { size: 9, color: col }, error_y: { type: "data", array: es.map(e => (Number.isFinite(e) ? e : 0)), visible: true, color: col, thickness: 1, width: 3 },
      customdata: rs.map(r => esc(r.sp.name)), hovertemplate: `%{customdata}<br>${esc(labels[k])}: %{y:.4g}${size ? " nm" : "°"}<extra></extra>` });
  });
  const empty = !traces.length || !rows.some(r => Number.isFinite(size ? r.D : r.bo));
  $("schPlot").hidden = empty; $("schEmpty").hidden = !empty;
  $("schEmpty").textContent = !chosen.length ? "計算するピークを選ぶと、ここにグラフが出ます。" : "計算できる値がありません。";
  if (empty) Plotly.purge("schPlot");
  else drawPfig({ id: "schPlot", traces, labels, colors, xDef: useNum ? axisTitle() : S.axis ? axisTitle() : "ファイル", yDef: size ? "結晶子サイズ D (nm)" : `ピーク幅 β (°, ${C.wtype === "int" ? "積分幅" : "FWHM"}、補正前)`,
    kind: useNum ? "num" : "cat", cats: useNum ? undefined : [...new Set(rows.map(r => xOf(r.sp)))], zeroY: size });
  $("schTbl").innerHTML = !rows.length ? "" : `<thead><tr><th class="l">ファイル</th><th class="l">${esc(axisTitle())}</th><th class="l">ピーク</th><th>2θ (°)</th><th>β 観測 (°)</th><th>β 補正後 (°)</th><th>D (nm)</th><th>± (nm)</th><th class="l">備考</th></tr></thead><tbody>` +
    rows.map(r => `<tr><td class="l">${esc(r.sp.name)}</td><td class="l">${esc(ptText(r.sp))}</td><td class="l">${esc(groupLabel(r.g))}</td><td>${sig(r.tt, 5)}</td><td>${sig(r.bo, 3)}${Number.isFinite(r.ebo) ? ` <span class="err">±${sig(r.ebo, 2)}</span>` : ""}</td><td>${sig(r.b, 3)}</td><td><b>${sig(r.D, 3)}</b></td><td>${sig(r.eD, 2)}</td><td class="l">${esc(r.note)}</td></tr>`).join("") + "</tbody>";
}
const schRedraw = () => { renderSch(S.lastGroups || compareModel().groups, sortedSpecs().filter(s => s.fit)); scheduleAutosave(); };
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
    tr.push(styleTrace({ x: s.pts.map(o => o.x), y: s.pts.map(o => o.v), name: esc(label), legendgroup: `g${s.k}`, legendrank: rank.get(seriesKey(s.g)), mode: "markers", type: "scatter",
      // "not detected" points (0) are drawn as open circles
      marker: { size: 9, color, symbol: s.pts.map(o => (o.zero ? "circle-open" : "circle")), line: { width: s.pts.map(o => (o.zero ? 2 : 1)), color: s.pts.map(o => (o.zero ? color : "#ffffff")) } },
      error_y: { type: "data", array: s.pts.map(o => o.e), visible: showErr, color, thickness: 1, width: 3 },
      customdata: s.pts.map(o => [o.file, o.peak]), hovertemplate: `%{customdata[0]}<br>%{customdata[1]}: %{y:.4g}<extra></extra>` }, f, seriesKey(s.g)));
    if (s.line) { // join the points in axis order; several files at one value are joined through their mean
      const byX = new Map();
      for (const o of s.pts) { if (!byX.has(o.order)) byX.set(o.order, { x: o.x, vs: [] }); byX.get(o.order).vs.push(o.v); }
      const ms = [...byX.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => ({ x: m.x, y: m.vs.reduce((a, b) => a + b, 0) / m.vs.length }));
      tr.push(styleTrace({ x: ms.map(m => m.x), y: ms.map(m => m.y), legendgroup: `g${s.k}`, showlegend: false, mode: "lines", type: "scatter", line: { color, width: 1.6 }, hoverinfo: "skip" }, f, seriesKey(s.g)));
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
  const xaxis = num ? ovAxis(xt, f.xMin, f.xMax, f.xStep, false, f.grid, warn, T, f.xTickMode)
    : { ...ovAxis(xt, NaN, NaN, NaN, false, f.grid, warn, T), type: "category", categoryorder: "array", categoryarray: S.axis.points.map(p => p.label), range: [-0.5, S.axis.points.length - 0.5], autorange: false };
  const yaxis = ovAxis(yt, f.yMin, f.yMax, f.yStep, false, f.grid, warn, T, f.yTickMode);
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
  xAuto: true, yAuto: true, grid: true, legend: true, fontSize: 18, expW: NaN, expH: NaN, viewW: NaN, viewH: NaN, expMode: "scale", expCmW: NaN, expCmH: NaN, expPt: NaN, expLw: NaN, expBg: "white", xTickMode: "start", yTickMode: "start", legendPos: "right", names: {}, order: [], styles: {}, open: false });
S.trendFig = trendDefaults(); S.cmpLayout = { show: "both", cols: 1 };
// the graphs without a card of their own (the file page and SVD steps 2–4) keep the same kind of settings, keyed by their plot id
const pfigDefaults = () => ({ ...trendDefaults(), xDir: "auto", offset: true, gapMode: "pack", gap: NaN, stack: [], gaps: {}, phSize: NaN, phScale: NaN });
S.pfigs = {};
// crystallite size: wavelength (Å), shape factor, kind of width, instrumental broadening (° 2θ) and how it is removed, chosen peaks (group keys)
const schDefaults = () => ({ lam: 1.5406, lamCustom: false, K: 0.9, wtype: "fwhm", inst: NaN, corr: "gauss", keys: [], y: "size" });
S.sch = schDefaults();
function reviveSch(v) {
  v = v && typeof v === "object" ? v : {};
  const num = (x, lo, hi, d) => (x !== null && x !== "" && Number.isFinite(+x) && +x >= lo && +x <= hi ? +x : d);
  return { lam: num(v.lam, 0.1, 5, 1.5406), lamCustom: v.lamCustom === true, K: num(v.K, 0.5, 2, 0.9), wtype: v.wtype === "int" ? "int" : "fwhm", inst: num(v.inst, 0, 5, NaN), corr: v.corr === "lorentz" ? "lorentz" : "gauss",
    keys: Array.isArray(v.keys) ? v.keys.map(String).slice(0, 200) : [], y: v.y === "width" ? "width" : "size" };
}
const pfigOf = id => S.pfigs[id] || (S.pfigs[id] = { ...pfigDefaults(), legendPos: id === "plot" ? "tr" : "right" });
const pfigKey = f => Object.keys(S.pfigs).find(k => S.pfigs[k] === f);
const isPfig = f => !!f && pfigKey(f) !== undefined;
function revivePfig(v) {
  v = v && typeof v === "object" ? v : {};
  const numOr = x => (x === null || x === undefined || x === "" || !Number.isFinite(+x) ? NaN : +x);
  return { ...pfigDefaults(), ...reviveTrend(v), xDir: ["auto", "normal", "reverse"].includes(v.xDir) ? v.xDir : "auto", offset: v.offset !== false,
    gapMode: ["pack", "auto", "clear", "manual"].includes(v.gapMode) ? v.gapMode : "pack", gap: numOr(v.gap), stack: Array.isArray(v.stack) ? v.stack.map(String) : [],
    gaps: v.gaps && typeof v.gaps === "object" ? v.gaps : {}, phSize: numOr(v.phSize), phScale: numOr(v.phScale) };
}
// a saved trend graph's settings (also used for the SVD page's peak graphs), with anything unknown put back to its default
function reviveTrend(tf) {
  tf = tf && typeof tf === "object" ? tf : {};
  const numOr = v => (v === null || v === undefined || v === "" || !Number.isFinite(+v) ? NaN : +v);
  const f = { ...trendDefaults(), ...tf, names: tf.names && typeof tf.names === "object" ? tf.names : {} };
  FIG_NUM.forEach(k => { f[k] = numOr(tf[k]); });
  ["xAuto", "yAuto", "grid", "legend"].forEach(k => { f[k] = tf[k] !== false; });
  FIG_SIZE.forEach(k => { f[k] = numOr(tf[k]); });
  f.fontSize = fontOf(f);
  f.order = Array.isArray(tf.order) ? tf.order.map(String) : [];
  f.styles = reviveStyles(tf.styles);
  if (!LEGEND_POS.some(([v]) => v === f.legendPos)) f.legendPos = "right";
  reviveSlide(f);
  ["xTickMode", "yTickMode"].forEach(k => { if (f[k] !== "round") f[k] = "start"; });
  return f;
}
const seriesKey = g => g.name || sig(g.mean, 4); // legend names follow the peak, by its name or rounded centre
function renderTrendSettings(series) {
  const f = S.trendFig, box = $("trendSet");
  const byKey = new Map(series.map(s => [seriesKey(s.g), s]));
  const rows = byOrder(f.order, [...byKey.keys()]).map(k => { const s = byKey.get(k), label = groupLabel(s.g);
    return [k, label, PALETTE[s.k % PALETTE.length], { value: f.names[k] || "", placeholder: label }]; });
  const key = rows.map(r => r[0]).join("|") + JSON.stringify(f.styles || {});
  if (box.dataset.sig === key && box.innerHTML) return; // rebuilt only when the plotted peaks or their order change
  box.dataset.sig = key; box.open = !!f.open;
  box.innerHTML = settingsHTML(f, legendRows(rows, f.styles) || '<span class="hint">グラフに入れたピークがありません。</span>', true);
}
const ovDefaultName = (sp, f) => specLabel(sp, f?.legendBy || "cond");
const LEGEND_BY = [["cond", "条件の値 (例: 24 h)"], ["both", "条件の値とファイル名"], ["name", "ファイル名"]];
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
// tickMode "start": ticks from the axis start every step (17, 19, 21 …); "round": on multiples of the step (18, 20, 22 …)
function ovAxis(title, min, max, step, reversed, grid, warn, T = figText({}), tickMode = "start") {
  const a = { title: { text: esc(title), font: { size: T.title, color: "#000000" } }, showline: true, linecolor: "#000000", linewidth: 1, mirror: true,
    ticks: "outside", ticklen: 5, tickcolor: "#000000", tickfont: { family: "IBM Plex Mono, monospace", size: T.tick, color: "#000000" },
    showgrid: grid, gridcolor: "#d6dde2", gridwidth: 1, zeroline: false };
  const hasRange = Number.isFinite(min) && Number.isFinite(max) && min !== max;
  if (hasRange) { const lo = Math.min(min, max), hi = Math.max(min, max); a.range = reversed ? [hi, lo] : [lo, hi]; a.autorange = false; }
  else a.autorange = reversed ? "reversed" : true;
  if (Number.isFinite(step) && step > 0) {
    const span = hasRange ? Math.abs(max - min) : Infinity;
    if (span / step > 400) warn(`${title || "軸"}の目盛り間隔が細かすぎるため、自動にしています。`);
    else { a.tickmode = "linear"; a.dtick = step; a.tick0 = hasRange && tickMode !== "round" ? Math.min(min, max) : 0; }
  }
  return a;
}

/* ---------- spectrum figures: any number, each with its own samples and settings ---------- */
// samples: null = every file (including ones added later); otherwise the chosen file ids
// mode: "raw" = measured intensity; "area" / "height" = baseline-subtracted intensity divided by the reference peak's area / height
const figDefaults = () => ({ title: "", samples: null, mode: "raw", xTitle: "", yTitle: "", xMin: NaN, xMax: NaN, xStep: NaN, yMin: NaN, yMax: NaN, yStep: NaN,
  xAuto: true, yAuto: true, grid: true, legend: true, offset: true, showRef: true, showPhase: true, refLabel: "", refStyle: "all", fontSize: 18, expW: NaN, expH: NaN, viewW: NaN, viewH: NaN, expMode: "scale", expCmW: NaN, expCmH: NaN, expPt: NaN, expLw: NaN, expBg: "white", xTickMode: "start", yTickMode: "start", gap: NaN, gapMode: "auto", stack: [], gaps: {}, xDir: "auto", phSize: NaN, phScale: NaN,
  legendPos: "right", legendBy: "cond", names: {}, order: [], styles: {}, open: false });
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
// each curve's own line: colour, dash and width (empty = as the graph draws it; that is a solid line unless the graph gives the
// curve a meaning by its dash, e.g. a reconstruction)
const LINE_DASH = [["", "自動"], ["solid", "実線"], ["dash", "破線"], ["dot", "点線"], ["dashdot", "一点鎖線"], ["longdash", "長い破線"]];
const HEX6 = /^#[0-9a-f]{6}$/i;
function reviveStyles(v) {
  const out = {};
  for (const [k, s] of Object.entries(v && typeof v === "object" ? v : {})) {
    if (!s || typeof s !== "object") continue;
    const o = {};
    if (typeof s.c === "string" && HEX6.test(s.c)) o.c = s.c.toLowerCase();
    if (LINE_DASH.some(([d]) => d && d === s.d)) o.d = s.d;
    if (Number.isFinite(+s.w) && s.w !== null && s.w !== "" && +s.w >= 0.5 && +s.w <= 10) o.w = +s.w;
    if (Object.keys(o).length) out[String(k)] = o;
  }
  return out;
}
const styleOf = (f, k) => (f?.styles && f.styles[String(k)]) || null;
// apply a curve's own line style to a Plotly trace (markers and error bars take the colour too); meta keeps the curve's key for clicks
const LINE_W = 2; // the standard width (px) of a data curve
function styleTrace(t, f, k) {
  t.meta = String(k);
  if (t.line && String(t.mode || "lines").includes("lines") && !t.fill) t.line = { ...t.line, width: Math.max(Number.isFinite(t.line.width) ? t.line.width : LINE_W, LINE_W) };
  const s = styleOf(f, k); if (!s) return t;
  if (s.c) {
    t.line = { ...(t.line || {}), color: s.c };
    if (t.marker) { const m = { ...t.marker, color: s.c }; if (m.line && Array.isArray(m.line.color)) m.line = { ...m.line, color: m.line.color.map(c => (c === "#ffffff" ? c : s.c)) }; t.marker = m; }
    if (t.error_y) t.error_y = { ...t.error_y, color: s.c };
  }
  if (s.d) t.line = { ...(t.line || {}), dash: s.d };
  if (Number.isFinite(s.w)) t.line = { ...(t.line || {}), width: s.w };
  return t;
}
const styleCtl = (k, label, color, st) => { const s = st?.[String(k)] || {}, c = s.c || (HEX6.test(color) ? color : "#000000");
  return `<span class="lstyle"><input type="color" data-scol="${esc(k)}" value="${c}" title="線の色" aria-label="${esc(label)} の線の色">
      <select data-sdash="${esc(k)}" title="線の種類" aria-label="${esc(label)} の線の種類">${LINE_DASH.map(([v, l]) => `<option value="${v}" ${(s.d || "") === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <input type="number" data-swid="${esc(k)}" min="0.5" max="10" step="0.5" value="${Number.isFinite(s.w) ? s.w : ""}" placeholder="太さ" title="線の太さ (px)" aria-label="${esc(label)} の線の太さ">
      <button type="button" data-sreset="${esc(k)}" title="この線の色・種類・太さを自動に戻す" aria-label="${esc(label)} の線の書式を自動に戻す" ${st?.[String(k)] ? "" : "disabled"}>↺</button></span>`; };
const legendRows = (rows, st) => rows.map(([k, label, color, ph], i, all) => `<label data-row="${esc(k)}"><span class="sw2" style="background:${st?.[String(k)]?.c || color}"></span>
      <input type="text" data-name="${esc(k)}" value="${esc(ph.value)}" placeholder="${esc(ph.placeholder)}" aria-label="${esc(label)} の凡例名" autocomplete="off">
      <small>${esc(label)}</small>${styleCtl(k, label, color, st)}
      <span class="ordbtns"><button type="button" data-ord="up" data-key="${esc(k)}" ${i === 0 ? "disabled" : ""} aria-label="${esc(label)} を上へ" title="上へ">↑</button><button type="button" data-ord="down" data-key="${esc(k)}" ${i === all.length - 1 ? "disabled" : ""} aria-label="${esc(label)} を下へ" title="下へ">↓</button></span></label>`).join("");
const FIG_NUM = ["xMin", "xMax", "xStep", "yMin", "yMax", "yStep"], FIG_BOOL = ["xAuto", "yAuto", "grid", "legend", "offset", "showRef", "showPhase"];
// text size (px, on screen and in saved images) and the size of a saved image (px; empty = as on screen)
const FIG_SIZE = ["fontSize", "expW", "expH", "viewW", "viewH"];
// "slide / paper" saving: the picture is made at a real size (cm) with text in pt, so it pastes into PowerPoint or Word at that size
const SLIDE_NUM = { expCmW: [1, 60], expCmH: [1, 60], expPt: [4, 72], expLw: [0.25, 10] };
const SLIDE_PRESETS = [["12,9,12", "スライド半分 (12 × 9 cm, 12 pt)"], ["24,13.5,16", "スライド全幅 16:9 (24 × 13.5 cm, 16 pt)"], ["8.5,6.5,8", "論文 1 段 (8.5 cm, 8 pt)"], ["17.5,9,9", "論文 2 段 (17.5 cm, 9 pt)"]];
const SLIDE_DEF = { cmW: 16, pt: 12 };
function reviveSlide(f) {
  for (const [k, [lo, hi]] of Object.entries(SLIDE_NUM)) { const v = f[k] === null || f[k] === undefined || f[k] === "" ? NaN : +f[k]; f[k] = v >= lo && v <= hi ? v : NaN; }
  if (!["relayout", "slide"].includes(f.expMode)) f.expMode = "scale";
  if (f.expBg !== "clear") f.expBg = "white";
}
const fontOf = f => (Number.isFinite(f.fontSize) && f.fontSize >= 6 && f.fontSize <= 48 ? f.fontSize : 18);
// title, ticks/legend and margins follow the base text size
function figText(f) {
  const fs = fontOf(f), k = fs / 12;
  return { fs, tick: Math.max(6, fs - 1), title: fs + 1, margin: { l: Math.round(66 * k), r: 16, t: Math.round(34 * k), b: Math.round(50 * k) } };
}
S.figs.push({ id: S.nextFigId++, ...figDefaults(), open: true }); // start with one figure showing every file
const figSpecs = (f, all) => (f.samples === null ? all : all.filter(sp => f.samples.includes(sp.id)));
const figTitle = (f, i) => f.title || `図 ${i + 1}`;
// Spectrum figures live in two places with the same cards and settings: the comparison page (S.figs) and the last step of the
// SVD page (S.sfigs, spectra with their phase marks). A "family" says which list, card prefix, container and plot ids to use.
const sfigTitle = (f, i) => f.title || `帰属付きスペクトル ${i + 1}`;
S.sfigs = [{ id: 1, ...figDefaults(), open: false }]; S.nextSfigId = 2;
const FIG_FAM = {
  cmp: { list: () => S.figs, pre: "", box: "figList", plot: "fig-", title: figTitle, newId: () => S.nextFigId++ },
  svd: { list: () => S.sfigs, pre: "s", box: "sfList", plot: "sfig-", title: sfigTitle, newId: () => S.nextSfigId++ },
};
const isSfig = f => S.sfigs.includes(f);
const famOf = f => (isSfig(f) ? FIG_FAM.svd : FIG_FAM.cmp);
const colorOfSpec = (sp, all) => PALETTE[Math.max(0, all.indexOf(sp)) % PALETTE.length]; // a file keeps its colour in every figure
// the x direction: "auto" follows the file (IR spectra run from high to low wavenumber), or always increasing / always reversed
const X_DIRS = [["auto", "自動 (IR は反転)"], ["normal", "左 → 右に増加"], ["reverse", "反転 (右 → 左に増加)"]];
const xReversed = (f, sp) => (f.xDir === "reverse" ? true : f.xDir === "normal" ? false : !!sp?.st.revx);
// how curves are stacked: not at all, offset by the usual spacing (they may overlap a little), or far enough apart never to overlap
const STACK_MODES = [["none", "重ねる (ずらさない)"], ["auto", "ずらして並べる (自動: 一番大きい曲線の高さの 35 %)"], ["clear", "重ならないように並べる (データの最大幅以上空ける)"], ["manual", "間隔を指定して並べる"]];
const stackModeOf = f => (!f.offset ? "none" : ["clear", "manual"].includes(f.gapMode) ? f.gapMode : "auto");
// switches shown right above a graph
const figQuickHTML = (f, isDiff) => `<div class="figquick">
      <label class="f">並べ方<select data-k="stackMode">${STACK_MODES.map(([v, l]) => `<option value="${v}" ${stackModeOf(f) === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="f gapq">曲線の間隔 (縦軸の単位)<input type="number" step="any" min="0" data-k="gap" value="${Number.isFinite(f.gap) ? f.gap : ""}" placeholder="例: 5000"></label>
      <label class="f">横軸の向き<select data-k="xDir">${X_DIRS.map(([v, l]) => `<option value="${v}" ${(f.xDir || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="c"><input type="checkbox" data-k="showPhase" ${f.showPhase ? "checked" : ""}>相・化合物の帰属 (点線と記号) を表示</label>
      <label class="f phq">帰属の記号の大きさ (px)<input type="number" min="2" max="40" step="1" data-k="phSize" value="${Number.isFinite(f.phSize) ? f.phSize : ""}" placeholder="自動"></label>
      <label class="f phq">点線の長さ (倍)<input type="number" min="0.1" max="10" step="0.1" data-k="phScale" value="${Number.isFinite(f.phScale) ? f.phScale : ""}" placeholder="1"></label>
      <span class="ordq"><button type="button" data-sord="reverse" title="曲線を重ねる順を上下反転">⇅ 重ね順を反転</button><button type="button" data-ord="reverse" title="凡例の並び順を上下反転">⇅ 凡例を反転</button></span>
      ${isDiff ? `<label class="c"><input type="checkbox" data-k="showOpt" ${f.showOpt ? "checked" : ""}>k の最適化に使った範囲を色付けする</label>` : ""}</div>`;
const figMoveHTML = (i, n) => `<span class="figmove"><button type="button" data-figact="up" ${i === 0 ? "disabled" : ""} title="このグラフを前へ" aria-label="このグラフを前へ">↑</button><button type="button" data-figact="down" ${i === n - 1 ? "disabled" : ""} title="このグラフを後ろへ" aria-label="このグラフを後ろへ">↓</button></span>`;
const saveBarHTML = (target, base) => `<span class="savebar" data-target="${target}" data-base="${esc(base)}"></span>`;
// the "axes, ticks and legend" panel shared by spectrum figures and the trend graph (isTrend: no offset option, a note for label axes)
// the stacking order (top of the list = top of the graph) of a figure's curves; rows: [key, label, color]
// each row but the lowest can have its own spacing to the curve below it (empty = the common spacing)
const stackRows = (rows, gaps = {}) => rows.map(([k, label, color], i, all) => `<div class="srow" data-srow="${esc(k)}"><span class="sw2" style="background:${color}"></span>
      <span class="slabel">${esc(label)}</span>
      ${i < all.length - 1 ? `<label class="sgap">下との間隔<input type="number" step="any" data-sgap="${esc(k)}" value="${Number.isFinite(gaps[k]) ? gaps[k] : ""}" placeholder="共通" aria-label="${esc(label)} と下の曲線との間隔"></label>` : '<span class="sgap"></span>'}
      <span class="ordbtns"><button type="button" data-sord="up" data-key="${esc(k)}" ${i === 0 ? "disabled" : ""} aria-label="${esc(label)} を上へ" title="上へ">↑</button><button type="button" data-sord="down" data-key="${esc(k)}" ${i === all.length - 1 ? "disabled" : ""} aria-label="${esc(label)} を下へ" title="下へ">↓</button></span></div>`).join("");
function stackHTML(f, rows) {
  return `<fieldset class="stackset" data-sec="stack"><legend>重ねる順と、曲線ごとの間隔 (ずらして並べるとき)</legend>
        <div class="stack-list">${stackRows(rows, f.gaps) || '<span class="hint">表示するものがありません。</span>'}</div>
        <p class="hint">上の行ほどグラフの上に描きます。「下との間隔」はその曲線と 1 つ下の曲線の間隔 (縦軸の単位) で、空欄ならグラフの上で選んだ共通の間隔を使います。
          <button type="button" class="linkish" data-sord="reverse">上下を反転</button> <button type="button" class="linkish" data-sord="legend">凡例の並びに合わせる</button> <button type="button" class="linkish" data-sord="reset">元の順に戻す</button>
          <button type="button" class="linkish" data-sord="cleargaps">個別の間隔をすべて消す</button></p></fieldset>`;
}
// how far each curve is shifted up: the lowest curve stays put, and each one above it sits its own spacing (or the common one)
// above the previous; the first key in the stacking order is drawn on top
function stackOffsets(f, keys, step) {
  const top = byOrder(f.stack, keys).map(String), out = new Map();
  let off = 0;
  for (let i = top.length - 1; i >= 0; i--) {
    if (i < top.length - 1 && f.offset) off += Number.isFinite(f.gaps?.[top[i]]) ? f.gaps[top[i]] : step;
    out.set(top[i], off);
  }
  return out;
}
const fillGapHints = (card, step) => card.querySelectorAll("[data-sgap]").forEach(el => { el.placeholder = step ? `共通 (${sig(step, 3)})` : "共通"; });
function settingsHTML(f, namesHTML, isTrend, isDiff, stackRowsData) {
  const num = k => (Number.isFinite(f[k]) ? f[k] : "");
  const box = (k, label) => `<label class="c"><input type="checkbox" data-k="${k}" ${f[k] ? "checked" : ""}>${label}</label>`;
  const tickSel = k => `<label class="f">目盛りの位置<select data-k="${k}">
            <option value="start" ${f[k] !== "round" ? "selected" : ""}>最小値 (スタート地点) から一定間隔</option>
            <option value="round" ${f[k] === "round" ? "selected" : ""}>きりの良い数字 (目盛り間隔の倍数)</option></select></label>`;
  const field = (k, label) => `<label class="f">${label}<input type="number" step="any" data-k="${k}" value="${num(k)}"></label>`;
  return `<summary>軸・目盛り・凡例の設定</summary>
      <div class="ov-grid">
        <fieldset data-sec="names"><legend>軸の名前</legend>
          <label class="f">横軸名<input type="text" data-k="xTitle" value="${esc(f.xTitle)}" autocomplete="off"></label>
          <label class="f">縦軸名<input type="text" data-k="yTitle" value="${esc(f.yTitle)}" autocomplete="off"></label></fieldset>
        <fieldset data-sec="x"><legend>横軸の範囲と目盛り</legend>${box("xAuto", "自動 (データから決める)")}
          <div class="row3">${field("xMin", "最小")}${field("xMax", "最大")}${field("xStep", "目盛り間隔")}</div>${tickSel("xTickMode")}
          ${isTrend ? '<p class="hint xcat-note" hidden>横軸がラベルのときは、範囲と目盛りは指定できません。</p>' : ""}</fieldset>
        <fieldset data-sec="y"><legend>縦軸の範囲と目盛り</legend>${box("yAuto", "自動 (データから決める)")}
          <div class="row3">${field("yMin", "最小")}${field("yMax", "最大")}${field("yStep", "目盛り間隔")}</div>${tickSel("yTickMode")}</fieldset>
        <fieldset data-sec="show"><legend>表示</legend>${box("grid", "目盛り線 (主目盛りの位置)")}${box("legend", "凡例")}
          <label class="f">凡例の位置<select data-k="legendPos">${LEGEND_POS.map(([v, l]) => `<option value="${v}" ${(f.legendPos || "right") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>${isTrend ? "" :
            `<label class="f">凡例の表記 (自動のとき)<select data-k="legendBy">${LEGEND_BY.map(([v, l]) => `<option value="${v}" ${(f.legendBy || "cond") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>`}${isTrend ? "" : box("offset", "縦にずらして重ねる") + (isDiff ? box("zero", "差スペクトルの 0 の線") : "") + box("showRef", isDiff ? "元のスペクトルの基準ピーク (Si など) の位置を表示" : "基準ピーク (Si など) の位置を表示") + `
          <label class="f">基準ピークの表記<input type="text" data-k="refLabel" value="${esc(f.refLabel || "")}" placeholder="自動 (ピーク名)" autocomplete="off"></label>
          <label class="f">基準ピークの描き方<select data-k="refStyle">${REF_STYLES.map(([v, l]) => `<option value="${v}" ${(f.refStyle || "all") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <p class="hint">表記に {pos} と書くとその位置の数値が入ります (例: Si(111) {pos}°)。</p>`}</fieldset>
        <fieldset data-sec="view"><legend>画面でのグラフの大きさ</legend>
          <div class="row2"><label class="f">幅 (px)<input type="number" min="100" max="6000" step="10" data-k="viewW" value="${num("viewW")}" placeholder="画面に合わせる"></label>
            <label class="f">高さ (px)<input type="number" min="100" max="6000" step="10" data-k="viewH" value="${num("viewH")}" placeholder="標準"></label></div>
          <p class="hint">グラフの右下の角 (◢) をドラッグしても自由に変えられます。変えた大きさはここに出て、プロジェクトに保存されます。保存する画像も、保存時の幅・高さが空欄ならこの大きさになります。</p>
          <div class="btns"><button type="button" class="viewreset">画面に合わせた大きさに戻す</button></div></fieldset>
        <fieldset data-sec="text"><legend>文字と保存サイズ</legend>
          <label class="f">文字の大きさ (px)<input type="number" min="6" max="48" step="1" data-k="fontSize" value="${fontOf(f)}"></label>
          <label class="f">保存時の大きさの決め方<select data-k="expMode">
            <option value="slide" ${f.expMode === "slide" ? "selected" : ""}>スライド・論文用 (cm と pt で指定)</option>
            <option value="scale" ${(f.expMode || "scale") === "scale" ? "selected" : ""}>全体を拡大・縮小 (文字・線・余白も同じ比率で)</option>
            <option value="relayout" ${f.expMode === "relayout" ? "selected" : ""}>描く範囲だけ変える (文字の大きさはそのまま)</option></select></label>
          <div class="slideonly" ${f.expMode === "slide" ? "" : "hidden"}>
            <div class="row3"><label class="f">幅 (cm)<input type="number" min="1" max="60" step="0.1" data-k="expCmW" value="${num("expCmW")}" placeholder="${SLIDE_DEF.cmW}"></label>
              <label class="f">高さ (cm)<input type="number" min="1" max="60" step="0.1" data-k="expCmH" value="${num("expCmH")}" placeholder="縦横比で"></label>
              <label class="f">文字 (pt)<input type="number" min="4" max="72" step="0.5" data-k="expPt" value="${num("expPt")}" placeholder="${SLIDE_DEF.pt}"></label></div>
            <div class="row2"><label class="f">線の太さ (pt)<input type="number" min="0.25" max="10" step="0.25" data-k="expLw" value="${num("expLw")}" placeholder="画面の比率のまま"></label>
              <label class="f">背景<select data-k="expBg"><option value="white" ${f.expBg !== "clear" ? "selected" : ""}>白</option><option value="clear" ${f.expBg === "clear" ? "selected" : ""}>透明 (PNG・SVG)</option></select></label></div>
            <div class="btns slidepre">${SLIDE_PRESETS.map(([v, l]) => `<button type="button" data-slidepreset="${v}">${l}</button>`).join("")}</div>
            <p class="hint">PowerPoint や Word に貼ると、指定した cm の大きさ・pt の文字で入ります (Excel のグラフと同じ考え方)。解像度 (2×, 4×) は細かさだけを変え、貼ったときの大きさは変わりません。いちばんきれいなのは「SVG」で保存して PowerPoint に挿入 (またはドラッグ) する方法で、拡大してもぼやけません。</p></div>
          <div class="row2 pxonly" ${f.expMode === "slide" ? "hidden" : ""}><label class="f">保存時の幅 (px)<input type="number" min="100" max="6000" step="10" data-k="expW" value="${num("expW")}" placeholder="画面と同じ"></label>
            <label class="f">保存時の高さ (px)<input type="number" min="100" max="6000" step="10" data-k="expH" value="${num("expH")}" placeholder="画面と同じ"></label></div>
          <p class="hint pxonly" ${f.expMode === "slide" ? "hidden" : ""}>文字の大きさは画面と保存画像の両方に効きます。「全体を拡大・縮小」では、画面の見た目の縮尺のまま画像全体を指定の大きさにします (幅か高さの片方だけでも可。もう片方は画面の縦横比に合わせます)。幅・高さが空欄なら画面の大きさで保存します。解像度 (2×, 4×) はこの大きさに掛かります。</p></fieldset>
      </div>
      ${isTrend ? "" : stackHTML(f, stackRowsData || [])}
      <fieldset data-sec="series"><legend>凡例名・並び順・線の色と種類</legend><div class="ov-names">${namesHTML}</div>
        <p class="hint">↑↓ で凡例の並び順を変えられます。<button type="button" class="linkish" data-ord="reverse">上下を反転</button> <button type="button" class="linkish" data-ord="reset">元の順に戻す</button></p>
        <p class="hint">色・線の種類・太さ (px) は曲線ごとに変えられます。「自動」はグラフの標準 (基本は実線) です。↺ でその線を自動に戻します。
          <button type="button" class="linkish" data-sall="solid">すべて実線にする</button> <button type="button" class="linkish" data-sall="reset">線の書式をすべて自動に戻す</button></p></fieldset>
      <p class="status figmsg" role="status"></p>
      <div class="btns"><button type="button" data-figact="reset">${isTrend ? "このグラフ" : "この図"}の設定を初期値に戻す</button></div>
      <p class="hint">「自動」のあいだは、データの範囲からきりのよい最小・最大・目盛り間隔 (1, 2, 2.5, 5 × 10ⁿ) を決めて入力欄に表示します。数値を書き換えるとその軸は手動になります。軸名と凡例名は空欄なら自動です。</p>`;
}
function figCardHTML(f, i, all, fam = FIG_FAM.cmp) {
  const shown = figSpecs(f, all), n = fam.list().length;
  const bySid = new Map(shown.map(sp => [String(sp.id), sp]));
  const names = legendRows(byOrder(f.order, [...bySid.keys()]).map(k => { const sp = bySid.get(k);
    return [k, sp.name, colorOfSpec(sp, all), { value: f.names[sp.id] || "", placeholder: ovDefaultName(sp, f) }]; }), f.styles) || '<span class="hint">表示するデータがありません。</span>';
  return `<article class="figcard" data-fig="${fam.pre}${f.id}">
    <div class="fighead">
      <label class="f figname">図の名前<input type="text" data-k="title" value="${esc(f.title)}" placeholder="${esc(fam.title({ title: "" }, i))}" autocomplete="off"></label>
      <label class="f figmode">縦軸の値
        <select data-k="mode">
          <option value="raw" ${f.mode === "raw" ? "selected" : ""}>生データ</option>
          <option value="area" ${f.mode === "area" ? "selected" : ""}>基準ピークの面積で規格化 (面積 = 基準比)</option>
          <option value="height" ${f.mode === "height" ? "selected" : ""}>基準ピークの高さで規格化 (頂点 = 1)</option>
        </select>
      </label>
      <div class="btns">${figMoveHTML(i, n)}${saveBarHTML(`${fam.plot}${f.id}`, fam.title(f, i))}<button type="button" data-figact="dup">複製</button>
        <button type="button" class="danger" data-figact="del" ${n === 1 ? "disabled" : ""}>削除</button></div>
    </div>
    <fieldset class="figsamples"><legend>表示するデータ</legend>
      <label class="c"><input type="checkbox" data-allsamples ${f.samples === null ? "checked" : ""}>すべてのファイル (後から追加したファイルも含む)</label>
      <div class="chips">${all.map(sp => `<label class="chip"><input type="checkbox" data-sample="${sp.id}" ${shown.includes(sp) ? "checked" : ""} ${f.samples === null ? "disabled" : ""}>
        <span class="sw2" style="background:${colorOfSpec(sp, all)}"></span>${esc(sp.name)}${condText(sp) ? ` <small class="chipcond">${esc(condText(sp))}</small>` : ""}</label>`).join("")}</div>
    </fieldset>
    ${figQuickHTML(f, false)}<div class="plotbox figure"><div class="cplot" id="${fam.plot}${f.id}"></div><div class="placeholder figempty" hidden>表示するデータを選んでください。</div></div>
    <details class="ovset" ${f.open ? "open" : ""}>${settingsHTML(f, names, false, false, byOrder(f.stack, [...bySid.keys()]).map(k => [k, bySid.get(k).name, colorOfSpec(bySid.get(k), all)]))}</details>
  </article>`;
}
function renderFigures(all, fam = FIG_FAM.cmp) {
  const list = $(fam.box), figs = fam.list();
  // rebuild the cards only when figures, files or sample choices change, so typing in a card is never interrupted
  const sig = figs.map(f => `${f.id}:${f.samples === null ? "*" : f.samples.join(".")}:${f.legendBy}`).join(",") + "|" + all.map(sp => `${sp.id}:${specLabel(sp, "both")}`).join(",");
  if (list.dataset.sig !== sig) { list.dataset.sig = sig; list.innerHTML = figs.map((f, i) => figCardHTML(f, i, all, fam)).join(""); fillSaveBars(list); }
  figs.forEach((f, i) => renderFigure(f, i, all, fam));
  scheduleAutosave();
}
function renderFigure(f, i, all, fam = FIG_FAM.cmp) {
  const card = $(fam.box).querySelector(`[data-fig="${fam.pre}${f.id}"]`);
  if (!card) return;
  const q = k => card.querySelector(`[data-k="${k}"]`), warns = [];
  const plotDiv = $(`${fam.plot}${f.id}`), empty = card.querySelector(".figempty");
  card.querySelector(`[data-figact="del"]`).disabled = fam.list().length === 1;
  card.querySelector(".savebar").dataset.base = fam.title(f, i);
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
  const step = stackStep(f, series, q);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const rank = new Map(byOrder(f.order, specs.map(sp => String(sp.id))).map((k, i) => [k, i + 1]));
  const level = stackOffsets(f, specs.map(sp => String(sp.id)), step); fillGapHints(card, step);
  const traces = series.map(({ sp, x, y }) => {
    const off = level.get(String(sp.id)), ys = Float64Array.from(y, v => v + off);
    if (x.length) { x0 = Math.min(x0, x[0]); x1 = Math.max(x1, x[x.length - 1]); y0 = Math.min(y0, arrMin(ys)); y1 = Math.max(y1, arrMax(ys)); }
    return styleTrace({ x, y: ys, name: esc(f.names[sp.id] || ovDefaultName(sp, f)), legendrank: rank.get(String(sp.id)), mode: "lines", type: "scatter", line: { width: 1, color: colorOfSpec(sp, all) } }, f, sp.id);
  });
  const refs = f.showRef ? refMarks(series, traces, all) : [];
  const pad = 0.04 * ((y1 - y0) || 1), span0 = (y1 - y0) || 1;
  if (refs.length) y1 = Math.max(y1, ...refs.map(r => r.y + pad * 1.5));
  const phm = f.showPhase && S.phases.length ? phaseMarks(series, traces) : [];
  const phSz = phSizeOf(f, figText(f)), phG = phm.length ? figPhGeom(f, step, series.length, span0, plotDiv, phSz) : null;
  if (phm.length) y1 = Math.max(y1, phaseTop(phm, phG) + pad);
  // automatic axes take nice numbers from the data and show them in the form
  const nx = f.xAuto && niceAxis(x0, x1, 8, false), ny = f.yAuto && niceAxis(y0, y1, 6, true);
  if (nx) Object.assign(f, { xMin: nx.min, xMax: nx.max, xStep: nx.step });
  if (ny) Object.assign(f, { yMin: ny.min, yMax: ny.max, yStep: ny.step });
  q("xTitle").placeholder = xlabelOf(kind0); q("yTitle").placeholder = step ? `${yBase} (offset)` : yBase;
  if (!card.contains(document.activeElement)) { // never overwrite a field being edited
    FIG_NUM.forEach(k => { q(k).value = Number.isFinite(f[k]) ? f[k] : ""; });
  }
  FIG_BOOL.forEach(k => { q(k).checked = !!f[k]; }); // checkboxes always follow (a switch above the graph may change them)
  const xt = f.xTitle || xlabelOf(kind0), yt = f.yTitle || (step ? `${yBase} (offset)` : yBase), T = figText(f);
  const xaxis = ovAxis(xt, f.xMin, f.xMax, f.xStep, xReversed(f, specs[0]), f.grid, m => warns.push(m), T, f.xTickMode);
  const yaxis = ovAxis(yt, f.yMin, f.yMax, f.yStep, false, f.grid, m => warns.push(m), T, f.yTickMode);
  if (f.showRef && !refs.length) warns.push("基準ピークが設定されたファイルが無いため、基準ピークの位置は表示していません。");
  const msg = card.querySelector(".figmsg"); msg.textContent = warns.join(" "); msg.classList.toggle("warn", warns.length > 0);
  const shapes = [], annotations = [];
  drawRefs(f, refs, Math.abs(x1 - x0) || 1, pad, T, traces, shapes, annotations, q);
  if (phm.length) drawPhaseMarks(phm, phG, traces, shapes, phSz);
  const { layout } = plotBase();
  Plotly.react(plotDiv, traces, { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font: { ...layout.font, size: T.fs, color: "#000000" },
    margin: T.margin, title: { text: esc(fam.title(f, i)), font: { size: T.title, color: "#18222b" }, x: 0.02 },
    showlegend: f.legend && specs.length <= 20, legend: legendOf(f, T),
    shapes, annotations, xaxis, yaxis }, PCFG);
}
// the vertical spacing of stacked curves:
//  "auto"   35 % of the tallest curve (curves may overlap a little)
//  "clear"  5 % more than the whole data range (lowest point of any curve to highest of any), so no two curves can ever overlap
//  "manual" the user's value
function stackStep(f, series, q) {
  let auto = 0, lo = Infinity, hi = -Infinity;
  for (const { y } of series) if (y.length) { const a = arrMin(y), b = arrMax(y); auto = Math.max(auto, 0.35 * (b - a)); lo = Math.min(lo, a); hi = Math.max(hi, b); }
  const clear = hi > lo ? 1.05 * (hi - lo) : 0, manual = f.gapMode === "manual" && Number.isFinite(f.gap) && f.gap >= 0;
  const step = !f.offset || series.length < 2 ? 0 : manual ? f.gap : f.gapMode === "clear" ? clear : auto;
  const gq = q("gap"), sm = q("stackMode");
  if (sm && document.activeElement !== sm) sm.value = stackModeOf(f);
  if (gq) { // the field shows the spacing in use; typing a value switches to "manual"
    gq.placeholder = sig(f.gapMode === "clear" ? clear : auto, 3);
    if (document.activeElement !== gq) gq.value = !f.offset ? "" : manual ? f.gap : step ? +sig(step, 4) : "";
    gq.closest("label").classList.toggle("dim", !manual || !f.offset);
  }
  return step;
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
// "trend" is the area-trend graph, "d<n>" a difference graph, plain numbers spectrum figures. They live in #cmpGraphs / #diffGraphs /
// #svdGraphs and share these handlers.
// "s<n>" is a spectrum figure on the SVD page, "t:<key>" a component's peak graph on the SVD page (they live in #svdGraphs).
const figOf = el => { const id = el.closest("[data-fig]")?.dataset.fig;
  if (id === "trend") return S.trendFig;
  if (id?.startsWith("p:")) return pfigOf(id.slice(2));
  if (id?.startsWith("t:")) return svdTrendFig(id.slice(2));
  if (id?.startsWith("d")) return S.dfigs.find(f => `d${f.id}` === id);
  if (id?.startsWith("s")) return S.sfigs.find(f => `s${f.id}` === id);
  return S.figs.find(f => f.id === +id); };
const isDfig = f => S.dfigs.includes(f);
const isTfig = f => !!f && Object.values(S.svd.tfigs || {}).includes(f);
const redrawFig = f => (isPfig(f) ? (pfigKey(f) === "plot" ? renderSpec({ skipTable: true }) : pfigKey(f) === "schPlot" ? schRedraw() : renderSvd()) : f === S.trendFig ? renderCompare() : isDfig(f) ? renderDiff() : isSfig(f) || isTfig(f) ? renderSvd() : renderFigures(sortedSpecs()));
// viewSvd holds svdGraphs (steps 6–7) and the graphs of steps 2–4; the file page holds its own graph's settings
const onGraphs = (type, fn, capture) => ["cmpGraphs", "diffGraphs", "viewSvd", "plotSet", "schBox"].forEach(id => $(id).addEventListener(type, fn, capture));
$("figAdd").addEventListener("click", () => {
  S.figs.push({ id: S.nextFigId++, ...figDefaults(), open: true });
  renderFigures(sortedSpecs());
  $("figList").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("sfigAdd").addEventListener("click", () => {
  S.sfigs.push({ id: S.nextSfigId++, ...figDefaults(), open: true });
  renderSvd();
  $("sfList").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "start" });
});
onGraphs("change", e => {
  const t = e.target, f = figOf(t), all = sortedSpecs();
  if (!f || t.closest("#trendChips")) return; // the peak chips have their own handler
  if (t.dataset.sgap) { // one curve's own spacing to the curve below
    const v = parseFloat(t.value);
    f.gaps = { ...(f.gaps || {}) };
    if (Number.isFinite(v)) { f.gaps[t.dataset.sgap] = v; f.offset = true; } else delete f.gaps[t.dataset.sgap];
    f.yAuto = true;
  } else if (t.hasAttribute("data-alldiffs")) { f.allDiffs = t.checked; if (!t.checked) f.diffIds = S.diffs.map(d => d.id); }
  else if (t.dataset.item) { // difference graphs: one difference ("d<id>") or measured spectrum ("s<id>")
    const id = +t.dataset.item.slice(1), arr = t.dataset.item[0] === "d" ? f.diffIds : f.specIds, at = arr.indexOf(id);
    if (t.checked && at < 0) arr.push(id);
    if (!t.checked && at >= 0) arr.splice(at, 1);
  } else if (t.hasAttribute("data-allsamples")) f.samples = t.checked ? null : all.map(sp => sp.id);
  else if (t.dataset.sample) {
    const id = +t.dataset.sample, cur = new Set(f.samples ?? all.map(sp => sp.id));
    t.checked ? cur.add(id) : cur.delete(id);
    f.samples = all.map(sp => sp.id).filter(x => cur.has(x)); // keep the file-list order
  } else if ("scol" in t.dataset || "sdash" in t.dataset || "swid" in t.dataset) { // one curve's colour, dash or width
    const k = t.dataset.scol ?? t.dataset.sdash ?? t.dataset.swid, s = { ...(f.styles?.[k] || {}) };
    if ("scol" in t.dataset) s.c = t.value.toLowerCase();
    else if ("sdash" in t.dataset) { if (t.value) s.d = t.value; else delete s.d; }
    else { const v = parseFloat(t.value); if (v >= 0.5 && v <= 10) s.w = v; else delete s.w; t.value = Number.isFinite(s.w) ? s.w : ""; }
    f.styles = { ...(f.styles || {}) };
    if (Object.keys(s).length) f.styles[k] = s; else delete f.styles[k];
    rebuildCards(f);
  } else if (t.dataset.name) {
    const v = t.value.trim(); if (v) f.names[t.dataset.name] = v; else delete f.names[t.dataset.name];
  } else if (t.dataset.k) {
    const k = t.dataset.k;
    if (FIG_BOOL.includes(k) || k === "zero" || k === "showOpt") { f[k] = t.checked; t.blur(); }
    else if (k === "stackMode") { f.offset = t.value !== "none"; if (f.offset) f.gapMode = t.value; f.yAuto = true; t.blur(); }
    else if (k === "gap") { const v = parseFloat(t.value); f.gap = v >= 0 ? v : NaN; t.value = Number.isFinite(f.gap) ? f.gap : ""; if (Number.isFinite(f.gap)) { f.offset = true; f.gapMode = "manual"; } f.yAuto = true; }
    else if (k === "phSize" || k === "phScale") {
      const v = parseFloat(t.value);
      f[k] = k === "phSize" ? (v >= 2 && v <= 40 ? v : NaN) : v > 0 && v <= 10 ? v : NaN;
      t.value = Number.isFinite(f[k]) ? f[k] : ""; f.yAuto = true;
    } else if (SLIDE_NUM[k]) {
      const v = parseFloat(t.value), [lo, hi] = SLIDE_NUM[k];
      f[k] = v >= lo && v <= hi ? v : NaN; t.value = Number.isFinite(f[k]) ? f[k] : "";
    } else if (FIG_SIZE.includes(k)) {
      const v = parseFloat(t.value);
      f[k] = k === "fontSize" ? (v >= 6 && v <= 48 ? v : 18) : v >= 100 && v <= 6000 ? v : NaN;
      t.value = Number.isFinite(f[k]) ? f[k] : "";
    } else if (FIG_NUM.includes(k)) { f[k] = parseFloat(t.value); f[k.startsWith("x") ? "xAuto" : "yAuto"] = false; }
    else { f[k] = t.value.trim(); if (k === "mode") f.yAuto = true; if (k === "expMode") slideFields(t.closest("fieldset"), f); } // a new scale needs a fresh automatic y range
  } else return;
  redrawFig(f);
});
function slideFields(fs, f) {
  if (!fs) return;
  fs.querySelectorAll(".slideonly").forEach(el => { el.hidden = f.expMode !== "slide"; });
  fs.querySelectorAll(".pxonly").forEach(el => { el.hidden = f.expMode === "slide"; });
}
onGraphs("click", e => {
  const b = e.target.closest("[data-slidepreset]"), f = b && figOf(b);
  if (!f) return;
  e.preventDefault();
  const [w, h, pt] = b.dataset.slidepreset.split(",").map(Number), fs = b.closest("fieldset");
  Object.assign(f, { expMode: "slide", expCmW: w, expCmH: h, expPt: pt });
  const set = (k, v) => { const el = fs?.querySelector(`[data-k="${k}"]`); if (el) el.value = v; };
  set("expMode", "slide"); set("expCmW", w); set("expCmH", h); set("expPt", pt);
  slideFields(fs, f);
  toastSay(`保存の大きさを ${w} × ${h} cm、文字 ${pt} pt にしました。「画像をコピー」か「画像を保存」でこの大きさになります。`);
});
// ↺ one curve's line back to automatic; all curves solid / all automatic
onGraphs("click", e => {
  const b = e.target.closest("[data-sreset], [data-sall]"), f = b && figOf(b);
  if (!f) return;
  e.preventDefault();
  f.styles = { ...(f.styles || {}) };
  if (b.dataset.sreset != null) delete f.styles[b.dataset.sreset];
  else if (b.dataset.sall === "reset") f.styles = {};
  else {
    const box = b.closest("fieldset")?.querySelector(".ov-names");
    for (const r of box ? box.querySelectorAll("[data-row]") : []) f.styles[r.dataset.row] = { ...(f.styles[r.dataset.row] || {}), d: "solid" };
  }
  rebuildCards(f); redrawFig(f);
});
onGraphs("toggle", e => { const f = e.target.matches?.("details") && figOf(e.target); if (f) f.open = e.target.open; }, true);
const cardOf = f => (isPfig(f) ? document.querySelector(`[data-fig="p:${CSS.escape(pfigKey(f))}"]`) : f === S.trendFig ? $("trendCard") : isTfig(f) ? document.querySelector(`[data-fig="t:${CSS.escape(f.key)}"]`)
  : document.querySelector(`[data-fig="${isDfig(f) ? "d" : isSfig(f) ? "s" : ""}${f.id}"]`));
const rebuildCards = f => { if (isPfig(f)) { const c = cardOf(f); if (c) c.dataset.sig = ""; return; } (f === S.trendFig ? $("trendSet") : isTfig(f) ? $("svdTrends") : isDfig(f) ? $("dfList") : isSfig(f) ? $("sfList") : $("figList")).dataset.sig = ""; };
// legend order: ↑↓ move a row; the order covers the rows shown now, keys not shown keep their place after them
// stacking order (data-sord) works the same way on its own list
onGraphs("click", e => {
  const b = e.target.closest("[data-ord], [data-sord]"), f = b && figOf(b);
  if (!f) return;
  e.preventDefault(); // the buttons sit inside <label>s
  const stack = b.hasAttribute("data-sord"), field = stack ? "stack" : "order", act = stack ? b.dataset.sord : b.dataset.ord, attr = stack ? "data-sord" : "data-ord";
  // the buttons above the graph are outside the settings panel: use the card's own lists
  const box = b.closest("fieldset")?.querySelector(stack ? ".stack-list" : ".ov-names") || cardOf(f)?.querySelector(stack ? ".stack-list" : ".ov-names");
  if (!box) return;
  const keys = [...box.querySelectorAll(stack ? "[data-srow]" : "[data-row]")].map(r => (stack ? r.dataset.srow : r.dataset.row));
  if (act === "reset") f[field] = [];
  else if (act === "reverse") f[field] = [...keys.reverse(), ...(f[field] || []).filter(k => !keys.includes(String(k)))];
  else if (act === "legend") f.stack = byOrder(f.order, keys).map(String);
  else if (act === "cleargaps") f.gaps = {};
  else {
    const i = keys.indexOf(b.dataset.key), j = act === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    f[field] = [...keys, ...(f[field] || []).filter(k => !keys.includes(String(k)))];
  }
  if (stack) f.yAuto = true;
  const again = (act === "up" || act === "down") && `[${attr}="${act}"][data-key="${CSS.escape(b.dataset.key)}"]`;
  rebuildCards(f); redrawFig(f);
  if (again) cardOf(f)?.querySelector(again)?.focus(); // keep the keyboard on the moved row
});
onGraphs("click", e => {
  const b = e.target.closest("[data-figact]"), f = b && figOf(b);
  if (!f) return;
  const act = b.dataset.figact;
  if (isPfig(f)) {
    if (act === "reset") { Object.assign(f, { ...pfigDefaults(), title: f.title, open: true }); rebuildCards(f); redrawFig(f); }
    return;
  }
  if (f === S.trendFig) {
    if (act === "reset") { S.trendFig = { ...trendDefaults(), title: f.title, open: true }; $("trendSet").dataset.sig = ""; renderCompare(); }
    return;
  }
  if (isTfig(f)) {
    if (act === "reset") { Object.assign(f, { ...trendDefaults(), key: f.key, title: f.title, open: true }); rebuildCards(f); renderSvd(); }
    return;
  }
  const list = isDfig(f) ? S.dfigs : isSfig(f) ? S.sfigs : S.figs, i = list.indexOf(f), title = isDfig(f) ? dfigTitle(f, i) : famOf(f).title(f, i);
  if (act === "up" || act === "down") { // move the whole graph card
    const j = act === "up" ? i - 1 : i + 1;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    rebuildCards(f); redrawFig(f);
    cardOf(f)?.querySelector(`[data-figact="${act}"]:not(:disabled)`)?.focus();
    cardOf(f)?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (act === "dup") list.splice(i + 1, 0, { ...structuredClone(f), id: isDfig(f) ? S.nextDfigId++ : famOf(f).newId(), title: `${title} のコピー` });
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
const dfigDefaults = () => ({ ...figDefaults(), allDiffs: true, diffIds: [], specIds: [], zero: true, showOpt: true });
S.diffs = []; S.nextDiffId = 1; S.diffLayout = { cols: 1 };
S.dfigs = [{ id: 1, ...dfigDefaults(), open: true }]; S.nextDfigId = 2;
const specById = id => S.specs.find(sp => sp.id === id);
const diffColor = d => DIFF_COLORS[Math.max(0, S.diffs.indexOf(d)) % DIFF_COLORS.length];
const dfigTitle = (f, i) => f.title || `差スペクトル ${i + 1}`;
// a difference is A − α·B − β·C − … (− c): any number of subtracted spectra, each with its own coefficient
const COEF = "αβγδεζηθικλμ";
const coefName = j => COEF[j] || `k${j + 1}`;
const termsOf = d => (Array.isArray(d.terms) && d.terms.length ? d.terms : [{ b: d.b, k: Number.isFinite(d.k) ? d.k : 1 }]);
// by: how files are named in the automatic name — "name" (file names, the default) or a graph's legend choice ("cond" / "both")
function diffName(d, by = "name") {
  if (d.name) return d.name;
  const label = id => { const sp = specById(id); return sp ? specLabel(sp, by === "both" ? "cond" : by) : "?"; };
  const parts = termsOf(d).map((t, j) => ` − ${d.auto ? `${coefName(j)}×` : t.k !== 1 ? `${sig(t.k, 4)}×` : ""}${label(t.b)}`).join("");
  return `${label(d.a)}${parts}${d.auto ? " (係数最適化)" : ""}`;
}
// "17-18.5, 25–27 ; 30~32" → [[17, 18.5], [25, 27], [30, 32]]
function parseRanges(s) {
  const num = "(-?\\d+(?:\\.\\d*)?(?:[eE][-+]?\\d+)?|-?\\.\\d+)", re = new RegExp(`${num}\\s*(?:-|–|—|~|〜|～|:)\\s*${num}`, "g"), out = [];
  for (const m of String(s || "").matchAll(re)) { const a = +m[1], b = +m[2]; if (Number.isFinite(a) && Number.isFinite(b) && a !== b) out.push([Math.min(a, b), Math.max(a, b)]); }
  return out;
}
const fmtRanges = rs => rs.map(([a, b]) => `${sig(a, 6)}–${sig(b, 6)}`).join(", ");
// the coefficients (and, if asked, a constant c) that make A − Σ kⱼ·Bⱼ − c smallest in the least-squares sense over the chosen
// ranges only, so that the real changes outside them (shifts, new peaks) are not "fitted away". Normal equations, solved by
// Gaussian elimination with partial pivoting.
function optimizeWeights(x, ya, ybs, ranges, withOffset) {
  const m = ybs.length, p = m + (withOffset ? 1 : 0), M = Array.from({ length: p }, () => new Float64Array(p)), v = new Float64Array(p);
  const rows = [];
  for (let i = 0; i < x.length; i++) {
    if (!ranges.some(([lo, hi]) => x[i] >= lo && x[i] <= hi) || ybs.some(yb => !Number.isFinite(yb[i]))) continue;
    const r = ybs.map(yb => yb[i]);
    if (withOffset) r.push(1);
    rows.push([r, ya[i]]);
    for (let a = 0; a < p; a++) { v[a] += r[a] * ya[i]; for (let b = 0; b < p; b++) M[a][b] += r[a] * r[b]; }
  }
  const n = rows.length;
  if (n < p + 2) return { err: "最適化する範囲にデータ点がほとんどありません (A と引く成分がすべて重なる範囲で指定してください)" };
  const scale = Math.max(...M.map((r, a) => Math.abs(r[a]))) || 1;
  for (let col = 0; col < p; col++) {
    let piv = col;
    for (let r = col + 1; r < p; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12 * scale) return { err: "最適化する範囲で引く成分どうし (または一定のずれ) が区別できず、係数を決められません。範囲を広げるか成分を減らしてください" };
    [M[col], M[piv]] = [M[piv], M[col]]; [v[col], v[piv]] = [v[piv], v[col]];
    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      if (!f) continue;
      for (let c2 = col; c2 < p; c2++) M[r][c2] -= f * M[col][c2];
      v[r] -= f * v[col];
    }
  }
  const sol = Array.from({ length: p }, (_, a) => v[a] / M[a][a]);
  let ss = 0;
  for (const [r, a] of rows) { let e = a; for (let j = 0; j < p; j++) e -= sol[j] * r[j]; ss += e * e; }
  return { ks: sol.slice(0, m), c: withOffset ? sol[m] : 0, rms: Math.sqrt(ss / n), n };
}
const optimizeWeight = (x, ya, yb, ranges, withOffset) => { // one subtracted spectrum
  const o = optimizeWeights(x, ya, [yb], ranges, withOffset);
  return o.err ? o : { ...o, k: o.ks[0] };
};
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
// A − Σ kⱼ·Bⱼ − c on A's points where every Bⱼ overlaps, in the given y scale
function diffCurve(d, mode) {
  const A = specById(d.a), terms = termsOf(d);
  if (!A || terms.some(t => !specById(t.b))) return { err: "元のファイルが閉じられています" };
  const ca = curveOf(A, mode);
  if (ca.err) return { err: `A: ${ca.err}` };
  if (ca.x.length < 2) return { err: "データ点が足りません" };
  const ybs = [];
  for (const [j, t] of terms.entries()) {
    const cb = curveOf(specById(t.b), mode);
    if (cb.err) return { err: `${coefName(j)} の成分: ${cb.err}` };
    if (cb.x.length < 2) return { err: "データ点が足りません" };
    ybs.push(interpAt(cb.x, cb.y, ca.x));
  }
  let ks = terms.map(t => (Number.isFinite(t.k) ? t.k : 1)), c = 0, opt = null;
  if (d.auto) { // the coefficients from the residual in the chosen ranges (in this y scale)
    const ranges = parseRanges(d.ranges);
    if (!ranges.length) return { err: "最適化する範囲を「17-18.5, 25-27」のように入れてください" };
    opt = optimizeWeights(ca.x, ca.y, ybs, ranges, !!d.offset);
    if (opt.err) return { err: opt.err };
    ({ ks, c } = opt); opt.ranges = ranges;
  }
  const x = [], y = [];
  for (let i = 0; i < ca.x.length; i++) {
    if (ybs.some(yb => !Number.isFinite(yb[i]))) continue;
    let v = ca.y[i] - c;
    for (let j = 0; j < ybs.length; j++) v -= ks[j] * ybs[j][i];
    x.push(ca.x[i]); y.push(v);
  }
  if (x.length < 2) return { err: "A と引く成分の横軸の範囲が重なっていません" };
  return { x: Float64Array.from(x), y: Float64Array.from(y), ks, k: ks[0], c, opt };
}
const fmtCoefs = (c, d) => c.ks.map((k, j) => `${coefName(j)} = ${sig(k, 5)}`).join(", ") + (d.offset ? `, c = ${sig(c.c, 4)}` : "");
function renderDiffTable() {
  const all = sortedSpecs(), tb = $("diffTable");
  const sg = S.diffs.map(d => `${d.id}:${termsOf(d).length}`).join(",") + "|" + all.map(sp => `${sp.id}:${sp.name}`).join(",");
  if (tb.dataset.sig !== sg) {
    tb.dataset.sig = sg;
    const opts = cur => all.map(sp => `<option value="${sp.id}" ${sp.id === cur ? "selected" : ""}>${esc(sp.name)}</option>`).join("") +
      (specById(cur) ? "" : '<option value="" selected>(閉じたファイル)</option>');
    const termHTML = (d, t, j, n) => `<div class="term" data-ti="${j}"><span class="op">−</span><span class="coef">${coefName(j)}</span>
        <input type="number" step="any" data-tk="${j}" value="${Number.isFinite(t.k) ? t.k : 1}" class="knum" aria-label="係数 ${coefName(j)}"><span class="op">×</span>
        <select data-tb="${j}" aria-label="引く成分 ${j + 1}">${opts(t.b)}</select>
        <button type="button" class="x" data-dact="rmterm" data-ti="${j}" ${n === 1 ? "disabled" : ""} title="この成分を外す" aria-label="成分 ${coefName(j)} を外す">×</button></div>`;
    tb.innerHTML = S.diffs.length ? `<thead><tr><th></th><th>名前 (凡例)</th><th>A (引かれる側)</th><th>引く成分 (係数 × スペクトル)</th><th>計算できる範囲</th><th></th></tr></thead>
      <tbody>${S.diffs.map(d => { const terms = termsOf(d); return `<tr class="drow" data-diff="${d.id}">
        <td><span class="sw2" style="background:${diffColor(d)}"></span></td>
        <td><input type="text" data-dk="name" value="${esc(d.name)}" autocomplete="off" aria-label="差スペクトルの名前"></td>
        <td><select data-dk="a" aria-label="A (引かれる側)">${opts(d.a)}</select></td>
        <td class="terms">${terms.map((t, j) => termHTML(d, t, j, terms.length)).join("")}
          <button type="button" class="linkish" data-dact="addterm">＋ 引く成分を追加</button></td>
        <td class="dstat"></td>
        <td class="acts"><button type="button" data-dact="swap" title="A と 1 つ目の成分を入れ替える">⇄ 入れ替え</button><button type="button" class="danger" data-dact="del">削除</button></td></tr>
        <tr class="optrow" data-diff="${d.id}"><td></td><td colspan="5"><div class="optbox">
          <label class="c"><input type="checkbox" data-dk="auto" ${d.auto ? "checked" : ""}>残差が最小になるように係数を決める</label>
          <label class="f optranges">最小にする範囲 (横軸)<input type="text" data-dk="ranges" value="${esc(d.ranges || "")}" placeholder="例: 17-18.5, 25-27" autocomplete="off"></label>
          <label class="c"><input type="checkbox" data-dk="offset" ${d.offset ? "checked" : ""}>一定のずれ c も合わせる (… − c)</label>
          <span class="optres"></span></div></td></tr>`; }).join("")}</tbody>`
      : '<tbody><tr><td class="hint">まだ差スペクトルがありません。「＋ 差スペクトルを追加」で作れます。</td></tr></tbody>';
  }
  for (const d of S.diffs) { // default name as the placeholder, and where it can be computed (on the raw data)
    const tr = tb.querySelector(`tr.drow[data-diff="${d.id}"]`), orow = tb.querySelector(`tr.optrow[data-diff="${d.id}"]`);
    if (!tr) continue;
    tr.querySelector('[data-dk="name"]').placeholder = diffName({ ...d, name: "" });
    const c = diffCurve(d, "raw"), st = tr.querySelector(".dstat");
    const ov = diffCurve({ ...d, auto: false }, "raw"); // the overlap, whatever happens with the optimization
    st.textContent = ov.err || `${sig(Math.min(ov.x[0], ov.x[ov.x.length - 1]), 5)} – ${sig(Math.max(ov.x[0], ov.x[ov.x.length - 1]), 5)} ${UNIT(specById(d.a)?.kind)} (${ov.x.length} 点)`;
    st.classList.toggle("warn", !!ov.err);
    // coefficients: typed by hand, or the optimized values (shown for the raw data; each graph optimizes in its own y scale)
    termsOf(d).forEach((t, j) => {
      const kin = tr.querySelector(`[data-tk="${j}"]`);
      if (!kin) return;
      kin.disabled = !!d.auto;
      if (d.auto && !c.err) kin.value = sig(c.ks[j], 6);
      else if (!d.auto && document.activeElement !== kin) kin.value = Number.isFinite(t.k) ? t.k : 1;
    });
    orow.querySelector('[data-dk="ranges"]').disabled = !d.auto; orow.querySelector('[data-dk="offset"]').disabled = !d.auto;
    const res = orow.querySelector(".optres");
    res.textContent = !d.auto ? "" : c.err ? c.err
      : `生データでの結果: ${fmtCoefs(c, d)} · 範囲内の残差 (RMS) ${sig(c.opt.rms, 3)} · ${c.opt.n} 点 · ${fmtRanges(c.opt.ranges)}`;
    res.classList.toggle("warn", !!(d.auto && c.err));
  }
}
function dfigItems(f, all) {
  const diffs = (f.allDiffs ? S.diffs : S.diffs.filter(d => f.diffIds.includes(d.id))).map(d => ({ key: `d${d.id}`, d, label: diffName(d), ph: diffName(d, f.legendBy), color: diffColor(d) }));
  const specs = all.filter(sp => f.specIds.includes(sp.id)).map(sp => ({ key: `s${sp.id}`, sp, label: sp.name, ph: ovDefaultName(sp, f), color: colorOfSpec(sp, all) }));
  return [...diffs, ...specs];
}
function dfigCardHTML(f, i, all) {
  const items = dfigItems(f, all), byK = new Map(items.map(it => [it.key, it]));
  const names = legendRows(byOrder(f.order, items.map(it => it.key)).map(k => { const it = byK.get(k);
    return [k, it.label, it.color, { value: f.names[k] || "", placeholder: it.ph || it.label }]; }), f.styles) || '<span class="hint">グラフに載せるものがありません。</span>';
  const chip = (key, on, dis, color, label) => `<label class="chip"><input type="checkbox" data-item="${key}" ${on ? "checked" : ""} ${dis ? "disabled" : ""}>
    <span class="sw2" style="background:${color}"></span>${esc(label)}</label>`;
  return `<article class="figcard" data-fig="d${f.id}">
    <div class="fighead">
      <label class="f figname">グラフの名前<input type="text" data-k="title" value="${esc(f.title)}" placeholder="差スペクトル ${i + 1}" autocomplete="off"></label>
      <label class="f figmode">縦軸の値 (引き算もこの値で行います)
        <select data-k="mode">${MODE_OPTS.map(([v, l]) => `<option value="${v}" ${f.mode === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <div class="btns">${figMoveHTML(i, S.dfigs.length)}${saveBarHTML(`dfig-${f.id}`, dfigTitle(f, i))}<button type="button" data-figact="dup">複製</button>
        <button type="button" class="danger" data-figact="del" ${S.dfigs.length === 1 ? "disabled" : ""}>削除</button></div>
    </div>
    <fieldset class="figsamples"><legend>グラフに載せるもの</legend>
      <label class="c"><input type="checkbox" data-alldiffs ${f.allDiffs ? "checked" : ""}>すべての差スペクトル (後から作ったものも含む)</label>
      <div class="chips">${S.diffs.map(d => chip(`d${d.id}`, f.allDiffs || f.diffIds.includes(d.id), f.allDiffs, diffColor(d), diffName(d))).join("") ||
        '<span class="hint">差スペクトルはまだありません。上の表で作ってください。</span>'}</div>
      <span class="tp-label">一緒に比べる元のスペクトル</span>
      <div class="chips">${all.map(sp => chip(`s${sp.id}`, f.specIds.includes(sp.id), false, colorOfSpec(sp, all), sp.name)).join("")}</div>
    </fieldset>
    ${figQuickHTML(f, true)}<div class="plotbox figure"><div class="cplot" id="dfig-${f.id}"></div><div class="placeholder figempty" hidden></div></div>
    <details class="ovset" ${f.open ? "open" : ""}>${settingsHTML(f, names, false, true, byOrder(f.stack, items.map(it => it.key)).map(k => [k, byK.get(k).label, byK.get(k).color]))}</details>
  </article>`;
}
function renderDiff() {
  renderDiffTable();
  const all = sortedSpecs(), list = $("dfList");
  // rebuild the cards only when graphs, their contents, differences or files change, so typing in a card is never interrupted
  const sg = S.dfigs.map(f => `${f.id}:${f.allDiffs ? "*" : f.diffIds.join(".")}:${f.specIds.join(".")}:${f.legendBy}`).join(",") + "|" +
    S.diffs.map(d => `${d.id}:${diffName(d)}`).join(",") + "|" + all.map(sp => `${sp.id}:${specLabel(sp, "both")}`).join(",");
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
  const infos = [], msg = card.querySelector(".figmsg"), say = () => { msg.textContent = [...infos, ...warns].join(" "); msg.classList.toggle("warn", warns.length > 0); };
  card.querySelector('[data-figact="del"]').disabled = S.dfigs.length === 1;
  card.querySelector(".savebar").dataset.base = dfigTitle(f, i);
  q("mode").value = f.mode;
  const items = dfigItems(f, all), skipped = [];
  const series = items.map(it => {
    const c = it.d ? diffCurve(it.d, f.mode) : curveOf(it.sp, f.mode);
    if (c.err) { skipped.push(`${it.label} (${c.err})`); return null; }
    return { ...it, x: c.x, y: c.y, opt: c.opt, ks: c.ks, cc: c.c };
  }).filter(Boolean);
  plotDiv.hidden = !series.length; empty.hidden = !!series.length;
  empty.textContent = items.length ? "表示できるものがありません。下の注意を見てください。"
    : S.diffs.length ? "グラフに載せる差スペクトルかスペクトルを選んでください。" : "上の表で差スペクトルを作ってください。";
  if (skipped.length) warns.push(`表示できないもの: ${skipped.join(", ")}`);
  // the optimized weights, in this graph's y scale
  for (const s of series) if (s.opt) infos.push(`${f.names[s.key] || s.label}: ${fmtCoefs({ ks: s.ks, c: s.cc }, s.d)} (${fmtRanges(s.opt.ranges)} の残差 RMS ${sig(s.opt.rms, 3)} で最小)。`);
  if (!series.length) { Plotly.purge(plotDiv); say(); return; }
  const sp0 = series.find(s => s.sp)?.sp || specById(series[0].d.a), kind0 = sp0?.kind || "generic";
  const onlyDiff = series.every(s => s.d), yBase = (onlyDiff ? "Δ " : "") + (MODE_Y[f.mode] || "Intensity");
  const step = stackStep(f, series, q);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const rank = new Map(byOrder(f.order, series.map(s => s.key)).map((k, j) => [k, j + 1]));
  const level = stackOffsets(f, series.map(s => s.key), step); fillGapHints(card, step);
  const traces = series.map(s => {
    s.off = level.get(s.key);
    const ys = Float64Array.from(s.y, v => v + s.off), xa = s.x[0], xb = s.x[s.x.length - 1];
    x0 = Math.min(x0, xa, xb); x1 = Math.max(x1, xa, xb); y0 = Math.min(y0, arrMin(ys)); y1 = Math.max(y1, arrMax(ys));
    if (s.d && f.zero) { y0 = Math.min(y0, s.off); y1 = Math.max(y1, s.off); }
    return styleTrace({ x: s.x, y: ys, name: esc(f.names[s.key] || s.ph || s.label), legendrank: rank.get(s.key), mode: "lines", type: "scatter",
      line: { width: s.d ? 1.6 : 1, color: s.color } }, f, s.key);
  });
  const spIdx = series.map((s, k) => (s.sp ? k : -1)).filter(k => k >= 0);
  const refs = f.showRef && spIdx.length ? refMarks(spIdx.map(k => series[k]), spIdx.map(k => traces[k]), all) : [];
  const pad = 0.04 * ((y1 - y0) || 1), span0 = (y1 - y0) || 1;
  if (refs.length) y1 = Math.max(y1, ...refs.map(r => r.y + pad * 1.5));
  const phm = f.showPhase && S.phases.length && spIdx.length ? phaseMarks(spIdx.map(k => series[k]), spIdx.map(k => traces[k])) : [];
  const phSz = phSizeOf(f, figText(f)), phG = phm.length ? figPhGeom(f, step, series.length, span0, plotDiv, phSz) : null;
  if (phm.length) y1 = Math.max(y1, phaseTop(phm, phG) + pad);
  const nx = f.xAuto && niceAxis(x0, x1, 8, false), ny = f.yAuto && niceAxis(y0, y1, 6, false);
  if (nx) Object.assign(f, { xMin: nx.min, xMax: nx.max, xStep: nx.step });
  if (ny) Object.assign(f, { yMin: ny.min, yMax: ny.max, yStep: ny.step });
  const yDef = step ? `${yBase} (offset)` : yBase;
  q("xTitle").placeholder = xlabelOf(kind0); q("yTitle").placeholder = yDef;
  if (!card.contains(document.activeElement)) { // never overwrite a field being edited
    FIG_NUM.forEach(k => { q(k).value = Number.isFinite(f[k]) ? f[k] : ""; });
  }
  [...FIG_BOOL, "zero", "showOpt"].forEach(k => { q(k).checked = !!f[k]; });
  const T = figText(f);
  const xaxis = ovAxis(f.xTitle || xlabelOf(kind0), f.xMin, f.xMax, f.xStep, xReversed(f, sp0), f.grid, m => warns.push(m), T, f.xTickMode);
  const yaxis = ovAxis(f.yTitle || yDef, f.yMin, f.yMax, f.yStep, false, f.grid, m => warns.push(m), T, f.yTickMode);
  if (f.showRef && spIdx.length && !refs.length) warns.push("元のスペクトルに基準ピークが無いため、基準ピークの位置は表示していません。");
  say();
  const shapes = [], annotations = [];
  if (f.zero) { // the zero level of each difference (one line when they are not offset)
    const zs = [...new Map(series.filter(s => s.d).map(s => [s.off, step ? s.color : "#6b7780"])).entries()];
    for (const [yz, color] of zs) shapes.push({ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y", y0: yz, y1: yz, layer: "below", line: { color, width: 1, dash: "dash" } });
  }
  if (f.showOpt) { // the ranges the weights were optimized on, tinted in each difference's colour
    const seen = new Set();
    for (const s of series) for (const [lo, hi] of s.opt?.ranges || []) {
      const key = `${lo}:${hi}:${s.color}`;
      if (seen.has(key)) continue;
      seen.add(key);
      shapes.push({ type: "rect", xref: "x", yref: "paper", x0: lo, x1: hi, y0: 0, y1: 1, layer: "below", fillcolor: s.color, opacity: 0.09, line: { width: 0 } });
    }
  }
  drawRefs(f, refs, Math.abs(x1 - x0) || 1, pad, T, traces, shapes, annotations, q);
  if (phm.length) drawPhaseMarks(phm, phG, traces, shapes, phSz);
  const { layout } = plotBase();
  Plotly.react(plotDiv, traces, { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font: { ...layout.font, size: T.fs, color: "#000000" },
    margin: T.margin, title: { text: esc(dfigTitle(f, i)), font: { size: T.title, color: "#18222b" }, x: 0.02 },
    showlegend: f.legend && series.length <= 30, legend: legendOf(f, T),
    shapes, annotations, xaxis, yaxis }, PCFG);
}
$("diffAdd").addEventListener("click", () => {
  const all = sortedSpecs();
  if (!all.length) return;
  // a new difference starts as (2nd file) − 1 × (1st file); pick the files and add more subtracted spectra in its row
  S.diffs.push({ id: S.nextDiffId++, a: all[Math.min(1, all.length - 1)].id, terms: [{ b: all[0].id, k: 1 }], name: "", auto: false, ranges: "", offset: false });
  renderDiff();
  [...$("diffTable").querySelectorAll("tr.drow")].at(-1)?.querySelector('[data-dk="a"]')?.focus();
});
$("diffTable").addEventListener("change", e => {
  const t = e.target, tr = t.closest("[data-diff]"), d = tr && S.diffs.find(x => x.id === +tr.dataset.diff);
  if (!d) return;
  d.terms = termsOf(d).map(x => ({ ...x }));
  const k = t.dataset.dk;
  if (t.dataset.tk != null) { const v = parseFloat(t.value); d.terms[+t.dataset.tk].k = Number.isFinite(v) ? v : 1; t.value = d.terms[+t.dataset.tk].k; }
  else if (t.dataset.tb != null) d.terms[+t.dataset.tb].b = +t.value;
  else if (k === "name") d.name = t.value.trim();
  else if (k === "ranges") d.ranges = t.value.trim();
  else if (k === "offset") d.offset = t.checked;
  else if (k === "auto") {
    if (!t.checked) { const c = diffCurve(d, "raw"); if (!c.err) d.terms.forEach((x, j) => { x.k = +sig(c.ks[j], 6); }); } // keep the last optimized values to adjust by hand
    d.auto = t.checked;
    if (d.auto && !d.ranges) setTimeout(() => $("diffTable").querySelector(`tr.optrow[data-diff="${d.id}"] [data-dk="ranges"]`)?.focus(), 0);
  } else if (k === "a") d.a = +t.value;
  else return;
  renderDiff();
});
$("diffTable").addEventListener("click", e => {
  const b = e.target.closest("[data-dact]"), tr = b?.closest("[data-diff]"), d = tr && S.diffs.find(x => x.id === +tr.dataset.diff);
  if (!d) return;
  d.terms = termsOf(d).map(x => ({ ...x }));
  const act = b.dataset.dact;
  if (act === "swap") [d.a, d.terms[0].b] = [d.terms[0].b, d.a];
  if (act === "addterm") { // next file not used yet in this difference
    const used = new Set([d.a, ...d.terms.map(x => x.b)]), all = sortedSpecs();
    d.terms.push({ b: (all.find(sp => !used.has(sp.id)) || all[0]).id, k: 1 });
  }
  if (act === "rmterm" && d.terms.length > 1) d.terms.splice(+b.dataset.ti, 1);
  if (act === "del") {
    S.diffs.splice(S.diffs.indexOf(d), 1);
    S.dfigs.forEach(f => { f.diffIds = f.diffIds.filter(id => id !== d.id); delete f.names[`d${d.id}`]; });
  }
  $("diffTable").dataset.sig = "";
  renderDiff();
  if (act === "addterm") $("diffTable").querySelector(`tr.drow[data-diff="${d.id}"] .term:last-of-type select`)?.focus();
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
      <button type="button" class="imgcopy">画像をコピー</button><button type="button" class="imgsave">画像を保存</button>`;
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
  const { lay, data, w, h, k, slide } = exportLayout(gd);
  const name = `${(base || "graph").replace(/[\\/:*?"<>|]+/g, "_")}_${fmtDate(new Date()).replace(/[: ]/g, "-")}.${fmt === "jpeg" ? "jpg" : fmt}`;
  try {
    await saveFile(name, async () => {
      const url = await Plotly.toImage({ data, layout: lay }, { format: fmt, width: w, height: h, scale: fmt === "svg" ? 1 : k * scale });
      if (fmt === "svg") return slide ? svgInCm(url, slide.cmW, slide.cmH) : k !== 1 ? scaleSvg(url, k) : dataUrlToBlob(url);
      return slide && fmt === "png" ? pngWithDpi(dataUrlToBlob(url), 96 * scale) : dataUrlToBlob(url);
    }, "", toastSay);
  } catch { toastSay("画像を作れませんでした。"); }
}
// copy a graph to the clipboard as a PNG (same look and size as a saved image), ready to paste into Word, PowerPoint, Slack…
async function copyPlot(target, scale) {
  const gd = $(target);
  if (!gd || gd.hidden || !gd.data?.length || !gd._fullLayout) { toastSay("コピーできるグラフがありません。先にグラフを表示してください。"); return false; }
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") { toastSay("このブラウザでは画像をコピーできません。「画像を保存」を使ってください。"); return false; }
  const { lay, data, w, h, k, slide } = exportLayout(gd);
  // slide size: pasted at 96 dpi, the picture must be exactly the set cm, so it is made at 1× (and its SVG rides along for apps that take it)
  const sc = slide ? 1 : scale;
  const png = Plotly.toImage({ data, layout: lay }, { format: "png", width: w, height: h, scale: k * sc }).then(u => (slide ? pngWithDpi(dataUrlToBlob(u), 96) : dataUrlToBlob(u)));
  try { // the promise goes straight into the ClipboardItem, so the write still counts as part of the click
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    toastSay(slide ? `グラフの画像をコピーしました (${sig(slide.cmW, 3)} × ${sig(slide.cmH, 3)} cm)。PowerPoint や Word に貼り付けられます (Ctrl+V)。もっときれいにするには「SVG」で保存して挿入してください。` : "グラフの画像をコピーしました。Word や PowerPoint などに貼り付けられます (Ctrl+V)。");
    return true;
  } catch { toastSay("画像をコピーできませんでした (ブラウザが許可していません)。「画像を保存」を使ってください。"); return false; }
}
// the layout of a graph for export: white background, black text, at the figure's saved size
function exportLayout(gd) {
  const f = gd.closest("[data-fig]") ? figOf(gd) : S.pfigs[gd.id] || null, { w, h, k, slide } = exportGeometry(f, gd._fullLayout.width, gd._fullLayout.height);
  const lay = JSON.parse(JSON.stringify(gd.layout)), bg = slide && f.expBg === "clear" ? "rgba(0,0,0,0)" : "#ffffff";
  Object.assign(lay, { paper_bgcolor: bg, plot_bgcolor: bg, width: w, height: h, font: { ...(lay.font || {}), color: "#000000" } });
  // slide size with a set line width (pt): the data curves get it (helpers such as zero lines and bands keep theirs)
  let data = gd.data;
  if (slide && Number.isFinite(f.expLw)) {
    const lw = f.expLw * 96 / 72 / k;
    data = gd.data.map(t => (t.line && String(t.mode || "lines").includes("lines") && !t.fill && t.showlegend !== false ? { ...t, line: { ...t.line, width: lw } } : t));
  }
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
  // a small picture: legend rows packed close, marks (phase symbols, points) a little smaller so they do not crowd the curves
  if (slide) {
    if (lay.legend) Object.assign(lay.legend, { tracegroupgap: 0, itemwidth: 30 });
    data = data.map(t => (t.marker && String(t.mode || "").includes("markers") && Number.isFinite(t.marker.size) && t.marker.size > 6 ? { ...t, marker: { ...t.marker, size: Math.max(6, t.marker.size * 0.75) } } : t));
  }
  return { lay, data, w, h, k, slide };
}
// the saved size of a graph. "scale" (default): the graph is laid out as on screen (same proportions of text, lines and plot)
// and the whole picture is enlarged or reduced to the set width / height; a missing side follows the on-screen proportions.
// "relayout": the graph is laid out afresh at the set size, so text keeps its px size and only the plot area grows or shrinks.
// "slide": the picture is W × H cm at 96 dpi with the base text at the set pt. The graph is laid out at that size divided by
// s = (text px wanted) / (text px on screen), then drawn s times larger, so text, lines and plot keep the on-screen proportions.
function exportGeometry(f, sw, sh) {
  if (f?.expMode === "slide") {
    const cmW = Number.isFinite(f.expCmW) ? f.expCmW : Number.isFinite(f.expCmH) ? f.expCmH * sw / sh : SLIDE_DEF.cmW;
    const cmH = Number.isFinite(f.expCmH) ? f.expCmH : cmW * sh / sw, pt = Number.isFinite(f.expPt) ? f.expPt : SLIDE_DEF.pt;
    const s = (pt * 96 / 72) / fontOf(f), px = cm => cm * 96 / 2.54;
    return { w: Math.max(50, Math.round(px(cmW) / s)), h: Math.max(50, Math.round(px(cmH) / s)), k: s, slide: { cmW, cmH, pt } };
  }
  let W = f && Number.isFinite(f.expW) ? f.expW : NaN, H = f && Number.isFinite(f.expH) ? f.expH : NaN;
  if (f?.expMode === "relayout") return { w: Math.round(W || sw), h: Math.round(H || sh), k: 1 };
  if (!Number.isFinite(W) && !Number.isFinite(H)) return { w: Math.round(sw), h: Math.round(sh), k: 1 };
  if (!Number.isFinite(H)) H = W * sh / sw;
  if (!Number.isFinite(W)) W = H * sw / sh;
  const k = W / sw; // layout width stays the on-screen width; the height follows the requested proportions
  return { w: Math.round(sw), h: Math.round(H / k), k };
}
// a PNG with its resolution written in (pHYs), so PowerPoint / Word place it at its real size
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = CRC_T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
async function pngWithDpi(blob, dpi) {
  const a = new Uint8Array(await blob.arrayBuffer());
  if (a.length < 33 || a[12] !== 0x49 || a[13] !== 0x48) return blob; // not a PNG with IHDR first
  const ppm = Math.round(dpi / 0.0254), c = new Uint8Array(21), dv = new DataView(c.buffer);
  dv.setUint32(0, 9); c.set([0x70, 0x48, 0x59, 0x73], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); c[16] = 1; dv.setUint32(17, crc32(c.subarray(4, 17)));
  const out = new Uint8Array(a.length + 21); out.set(a.subarray(0, 33)); out.set(c, 33); out.set(a.subarray(33), 54);
  return new Blob([out], { type: "image/png" });
}
// an SVG whose display size is in cm (PowerPoint and Word insert it at that size, as a sharp vector picture)
function svgInCm(url, cmW, cmH) {
  const i = url.indexOf(","), head = url.slice(0, i), body = head.includes("base64") ? TD.decode(unb64(url.slice(i + 1))) : decodeURIComponent(url.slice(i + 1));
  const svg = body.replace(/<svg\b[^>]*>/, tag => {
    const w = +(tag.match(/\swidth="([\d.]+)"/)?.[1] || 0), h = +(tag.match(/\sheight="([\d.]+)"/)?.[1] || 0);
    if (!w || !h) return tag;
    let s = tag.replace(/\swidth="[\d.]+"/, ` width="${+cmW.toFixed(3)}cm"`).replace(/\sheight="[\d.]+"/, ` height="${+cmH.toFixed(3)}cm"`);
    if (!/\sviewBox=/.test(s)) s = s.replace(/<svg\b/, `<svg viewBox="0 0 ${w} ${h}"`);
    return s;
  });
  return new Blob([svg], { type: "image/svg+xml" });
}
function scaleSvg(url, k) { // an SVG keeps its drawing and is given a k-times larger (or smaller) display size
  const i = url.indexOf(","), head = url.slice(0, i), body = head.includes("base64") ? TD.decode(unb64(url.slice(i + 1))) : decodeURIComponent(url.slice(i + 1));
  const svg = body.replace(/<svg\b[^>]*>/, tag => {
    const w = +(tag.match(/\swidth="([\d.]+)"/)?.[1] || 0), h = +(tag.match(/\sheight="([\d.]+)"/)?.[1] || 0);
    if (!w || !h) return tag;
    let t = tag.replace(/\swidth="[\d.]+"/, ` width="${Math.round(w * k)}"`).replace(/\sheight="[\d.]+"/, ` height="${Math.round(h * k)}"`);
    if (!/\sviewBox=/.test(t)) t = t.replace(/<svg\b/, `<svg viewBox="0 0 ${w} ${h}"`);
    return t;
  });
  return new Blob([svg], { type: "image/svg+xml" });
}
document.addEventListener("click", e => {
  const v = e.target.closest(".viewreset"), vf = v && figOf(v);
  if (vf) {
    vf.viewW = NaN; vf.viewH = NaN;
    v.closest("fieldset")?.querySelectorAll('[data-k="viewW"], [data-k="viewH"]').forEach(i => { i.value = ""; });
    redrawFig(vf); scheduleAutosave(); return;
  }
  const c = e.target.closest(".imgcopy");
  if (c) { const bar = c.closest(".savebar"); copyPlot(bar.dataset.target, +bar.querySelector(".imgscale").value); return; }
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
/* ---------- fit progress (a bar under the button, with the remaining time and a cancel button) ---------- */
// Remaining time: the fit ends when the per-step improvement drops below 1e-9 (or at 1000 iterations). Over the recent
// iterations, log10(improvement) falls roughly in a straight line, so its slope says how many iterations are still needed;
// times the measured seconds per iteration, that is the estimate (null while there is too little to go on).
// The bar then shows elapsed / (elapsed + remaining), so bar and number agree; it never moves backwards.
function fitTracker() {
  let best = 0;
  const t0 = performance.now(), hist = [];
  return (it, rel) => {
    const now = performance.now(), secs = (now - t0) / 1000;
    hist.push({ it, t: now, lr: Math.log10(Math.max(rel, 1e-15)) });
    if (hist.length > 40) hist.shift();
    let eta = null, maxLeft = null;
    if (hist.length >= 6 && secs > 0.4) {
      const n = hist.length, h0 = hist[0], h1 = hist[n - 1];
      const tpi = (h1.t - h0.t) / 1000 / Math.max(1, h1.it - h0.it);
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const q of hist) { sx += q.it; sy += q.lr; sxx += q.it * q.it; sxy += q.it * q.lr; }
      const slope = (n * sxy - sx * sy) / Math.max(1e-12, n * sxx - sx * sx), lrNow = sy / n + slope * (h1.it - sx / n);
      const capLeft = Math.max(0, 1000 - it);
      const left = slope < -1e-4 ? Math.min(capLeft, Math.max(0, (lrNow + 9) / -slope)) : capLeft;
      eta = left * tpi;
      maxLeft = capLeft * tpi; // the fit stops at 1000 iterations at the latest, so this bound always holds
    }
    const byConv = rel > 0 ? (-Math.log10(Math.max(rel, 1e-12)) - 1) / 8 : 0;
    const frac = eta == null ? Math.min(0.12, Math.max(byConv, it / 1000) * 0.2) : secs / (secs + eta);
    best = Math.min(0.99, Math.max(best, frac));
    return { frac: best, secs, eta, maxLeft };
  };
}
function showProg(id, frac, text) {
  const box = $(id);
  box.hidden = false;
  const pct = Math.round(frac * 100);
  box.querySelector(".prog-bar span").style.width = `${pct}%`;
  box.querySelector(".prog-bar").setAttribute("aria-valuenow", String(pct));
  box.querySelector(".prog-txt").textContent = text;
  const cb = box.querySelector("[data-cancel]");
  if (cb && !S.cancelFit) { cb.disabled = false; cb.textContent = "キャンセル"; }
}
const hideProg = id => { $(id).hidden = true; };
// turns (elapsed, estimated remaining) into the text under the bar; the shown number counts down between updates and
// follows new estimates smoothly, so it does not jump around
function etaClock() {
  const t0 = performance.now();
  let shown = null, last = 0;
  const raws = []; // recent raw estimates; their median (not each one) feeds the number, since single estimates are noisy
  const fmt = v => (v < 10 ? `${Math.round(v)} 秒` : v < 60 ? `${Math.max(5, Math.round(v / 5) * 5)} 秒`
    : `${Math.floor(v / 60)} 分${Math.round((v % 60) / 10) * 10 ? ` ${Math.round((v % 60) / 10) * 10} 秒` : ""}`);
  return (eta, maxLeft = null) => {
    const now = performance.now(), secs = (now - t0) / 1000;
    if (eta != null && Number.isFinite(eta)) {
      // older estimates are aged by the time since they were made, so they stay comparable with fresh ones
      raws.push({ v: eta, t: now }); if (raws.length > 25) raws.shift();
    }
    if (raws.length < 5 || secs < 1.2) return `経過 ${secs.toFixed(1)} 秒 · 残り時間を計算中…`;
    const aged = raws.map(r => Math.max(0, r.v - (now - r.t) / 1000)).sort((a, b) => a - b), med = aged[aged.length >> 1];
    if (shown == null) shown = med;
    else shown = 0.85 * Math.max(0, shown - (now - last) / 1000) + 0.15 * med;
    last = now;
    // rounded more coarsely the longer it is, since the estimate is only a guide; the upper bound is added when it says more
    const rem = shown, remTxt = rem < 2 ? "まもなく終了" : `残り 約 ${fmt(rem)}`;
    const cap = maxLeft != null && Number.isFinite(maxLeft) && maxLeft > Math.max(rem * 1.5, 3) ? ` (最長 約 ${fmt(maxLeft)})` : "";
    return `${remTxt} (目安)${cap} · 経過 ${secs.toFixed(1)} 秒`;
  };
}
// a copy of what a fit (or bulk step) may change, so a cancelled fit can be put back exactly
const snapFitState = sp => ({ peaks: sp.peaks.map(p => ({ ...p, phases: p.phases ? [...p.phases] : p.phases })), fit: sp.fit, st: { ...sp.st }, refId: sp.refId });
const restoreFitState = (sp, s) => { sp.peaks = s.peaks; sp.fit = s.fit; sp.st = s.st; sp.refId = s.refId; };
function cancelFit(btn) {
  if (!S.fitting) return;
  S.cancelFit = true;
  document.querySelectorAll("[data-cancel]").forEach(b => { b.disabled = true; b.textContent = "止めています…"; });
}
document.addEventListener("click", e => { const b = e.target.closest("[data-cancel]"); if (b) cancelFit(b); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && S.fitting && !document.querySelector('.menubtn[aria-expanded="true"]')) cancelFit(); });
async function fitActive() {
  const sp = activeSpec();
  if (S.fitting || !sp) return;
  if (!sp.peaks.length) { setStatus("ピークがありません。自動検出するか、グラフをクリックして追加してください。", true); return; }
  S.cancelFit = false;
  setBusy(true);
  setStatus("");
  const track = fitTracker(), eta = etaClock(), before = snapFitState(sp);
  showProg("fitProg", 0, "フィットを準備しています…");
  let F;
  try {
    F = await fitSpec(sp, { onProgress: (it, sse, rel) => {
      const p = track(it, rel);
      showProg("fitProg", p.frac, `フィット中 ${Math.round(p.frac * 100)}% · ${eta(p.eta, p.maxLeft)}`);
    } });
  } catch (err) {
    if (!(err instanceof FitCancelled)) throw err;
    restoreFitState(sp, before);
    hideProg("fitProg"); setBusy(false); S.cancelFit = false;
    setStatus("フィットをキャンセルしました。フィット前の状態に戻しています。");
    render();
    return;
  }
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
  S.cancelFit = false;
  setBusy(true);
  const t0 = performance.now(), eta = etaClock();
  let done = 0, failed = [], cancelled = false, bestAll = 0;
  const list = kind === "apply" ? [src, ...S.specs.filter(s => s !== src)] : S.specs;
  for (const sp of list) {
    if (S.cancelFit) { cancelled = true; break; }
    const tag = `${done + 1} / ${list.length}  ${sp.name}`;
    const before = snapFitState(sp);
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
    // whole-run estimate: what is left of this file + the files after it at the average time of the finished ones
    // (before any has finished, this file's own expected total stands in)
    const after = list.length - done - 1, avgDone = done ? (performance.now() - t0) / 1000 / done : null;
    const bulkEta = (p = null) => {
      if (p?.eta == null && avgDone == null) return null;
      const cur = p?.eta ?? avgDone, per = avgDone ?? (p.secs + p.eta);
      return cur + after * per;
    };
    bestAll = Math.max(bestAll, done / list.length);
    const allFrac = e => { const secs = (performance.now() - t0) / 1000; if (e != null) bestAll = Math.min(0.99, Math.max(bestAll, secs / (secs + e))); return bestAll; };
    showProg("bulkProg", allFrac(bulkEta()), `${tag} をフィット中… · ${eta(bulkEta())}`);
    renderTabs();
    const track = fitTracker();
    let F;
    try {
      F = await fitSpec(sp, { tol: tolHere, onProgress: (it, sse, rel) => {
        const p = track(it, rel), e = bulkEta(p), all = allFrac(e);
        showProg("bulkProg", all, `全体 ${Math.round(all * 100)}% · ${tag} · ${eta(e)}`);
      } });
    } catch (err) {
      if (!(err instanceof FitCancelled)) throw err;
      restoreFitState(sp, before); // the file being fitted goes back to how it was; finished files keep their results
      cancelled = true;
      break;
    }
    if (!F) failed.push(sp.name);
    done++;
    renderTabs();
  }
  hideProg("bulkProg");
  setBusy(false);
  S.cancelFit = false;
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  if (cancelled) setBulk(`キャンセルしました (${secs} 秒)。終わった ${done} / ${list.length} ファイルの結果は残し、途中だったファイルは元の状態に戻しています。`);
  else setBulk(`${list.length} ファイルを処理しました (${secs} 秒)。` +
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
    const gName = S.gref.on ? S.gref.name : "";
    S.gref = { ...S.gref, on: false };
    S.specs.forEach(sp => { // the common name given by the reference goes with it
      const r = sp.peaks.find(p => p.id === sp.refId);
      if (r && gName && r.name === gName) r.name = "";
      sp.refId = null;
    });
    setBulk(`共通の基準をやめ、${S.specs.length} ファイルの基準ピークを解除しました。`);
    render(); return;
  }
  const pos = parseFloat($("bRefPos").value), tol = parseFloat($("bRefTol").value), name = $("bRefName").value.trim(), mode = $("bRefMode").value;
  const oldName = S.gref.on ? S.gref.name : "";
  if (oldName && oldName !== name) S.specs.forEach(sp => { // the previous common name leaves the previous references
    const r = sp.peaks.find(p => p.id === sp.refId);
    if (r && r.name === oldName) r.name = "";
  });
  if (mode !== "pos") { // the largest peak of each file
    S.gref = { ...S.gref, on: true, mode, name };
    const got = S.specs.filter(sp => applyGlobalRef(sp)), unfitted = got.filter(sp => !sp.fit).length;
    setBulk(`各ファイルで${mode === "maxArea" ? "面積" : "高さ"}が最大のピークを基準 (= 1) にしました (${got.length} / ${S.specs.length} ファイル)。` +
      (unfitted ? ` フィットしていない ${unfitted} ファイルは検出時の見積もりで選んでいます。フィットすると選び直します。` : ""));
    render(); return;
  }
  if (!Number.isFinite(pos)) { setBulk("基準ピークの位置を入力してください。", true); return; }
  if (!(tol > 0)) { setBulk("探す範囲 (±) に 0 より大きい値を入れてください。", true); return; }
  // from now on every file uses this reference: the ones loaded now, and any added or re-detected later
  S.gref = { on: true, mode: "pos", pos, tol, name, add: $("bRefAdd").checked };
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
  const max = G.mode === "maxArea" || G.mode === "maxHeight";
  el.innerHTML = !G.on ? "共通の基準は未設定です。決め方を選んで「共通の基準にして全ファイルに付ける」を押してください。"
    : max ? `<span class="refbadge">共通の基準</span> <b>${esc(G.name || "最大ピーク")}</b> · 各ファイルで${G.mode === "maxArea" ? "面積" : "高さ"}が最大のピーク — 全ファイルで有効`
    : `<span class="refbadge">共通の基準</span> <b>${esc(G.name || "(名前なし)")}</b> · ${sig(G.pos, 6)} ${u} ± ${sig(G.tol, 3)} — 全ファイルで有効`;
  // the form follows the chosen way (while it is not being edited, it shows the active setting)
  if (G.on && document.activeElement !== $("bRefMode")) $("bRefMode").value = G.mode || "pos";
  syncRefMode();
}
function syncRefMode() {
  const max = $("bRefMode").value !== "pos";
  $("bRefPosRow").hidden = max; $("bRefFromCur").hidden = max; $("bRefAddBox").hidden = max; $("bRefMaxNote").hidden = !max;
  $("bRefName").placeholder = max ? "例: 最大ピーク (空欄なら各ピークの名前のまま)" : "例: Si(111)";
}
$("bRefMode").addEventListener("change", syncRefMode);
// this file only: make its largest peak the reference
function refToLargest(by) {
  const sp = activeSpec(), pk = sp && largestPeak(sp, by);
  if (!pk) { setStatus("ピークがありません。", true); return; }
  sp.refId = pk.id;
  setStatus(`${by === "area" ? "面積" : "高さ"}が最大のピーク (${sig(pk.c, 5)}) を基準 (面積 = 1) にしました。` + (sp.fit ? "" : " フィット前のため検出時の見積もりで選んでいます。"));
  render();
}
$("refMaxArea").addEventListener("click", () => refToLargest("area"));
$("refMaxH").addEventListener("click", () => refToLargest("height"));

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
  out.push(`<h1>ピークフィット解析レポート</h1><p class="meta">${fmtDate(now)} 作成 · ${specs.length} ファイル · Peak Analyzer</p>`);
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
  const out = [`# ピークフィット解析レポート`, ``, `${fmtDate(new Date())} 作成 · ${specs.length} ファイル · Peak Analyzer`, ``];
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

/* ---------- phases / compounds: peak assignments, drawn as dotted lines with coloured marks above the peaks ---------- */
// S.phases = [{ id, name, color, symbol }]; a peak (in sp.peaks) carries phases: [phase ids] (one peak may belong to several)
const PHASE_COLORS = ["#d62728", "#1f77b4", "#2ca02c", "#9467bd", "#ff7f0e", "#17becf", "#8c564b", "#e377c2", "#7f7f7f", "#bcbd22"];
const PHASE_SYMBOLS = [["circle", "●"], ["square", "■"], ["diamond", "◆"], ["triangle-up", "▲"], ["star", "★"], ["triangle-down", "▼"], ["hexagon", "⬢"], ["cross", "✚"], ["x", "✖"], ["pentagon", "⬟"]];
S.phases = []; S.nextPhaseId = 1; S.showPhase = true;
const phaseById = id => S.phases.find(p => p.id === id);
const phasesOfPeak = (sp, id) => (sp?.peaks.find(p => p.id === id)?.phases || []).map(phaseById).filter(Boolean);
const phaseNames = (sp, id) => phasesOfPeak(sp, id).map(ph => ph.name).join("、");
const symbolText = v => PHASE_SYMBOLS.find(([s]) => s === v)?.[1] || "●";
function addPhase(name) {
  const i = S.phases.length;
  const ph = { id: S.nextPhaseId++, name: name || `相 ${String.fromCharCode(65 + (i % 26))}`, color: PHASE_COLORS[i % PHASE_COLORS.length], symbol: PHASE_SYMBOLS[i % PHASE_SYMBOLS.length][0] };
  S.phases.push(ph);
  return ph;
}
// the peaks of a drawn curve that carry phases, with the curve's height at each peak; series[k] pairs with traces[k]
function phaseMarks(series, traces) {
  const out = [];
  series.forEach((s, k) => {
    const sp = s.sp, x = s.x, ys = traces[k]?.y;
    if (!sp || !x?.length || !ys) return;
    const lo = Math.min(x[0], x[x.length - 1]), hi = Math.max(x[0], x[x.length - 1]);
    for (const p of sp.fit ? sp.fit.peaks : sp.peaks) {
      const phs = phasesOfPeak(sp, p.id);
      if (!phs.length || !(p.c >= lo && p.c <= hi)) continue;
      let j = 0, best = Infinity;
      for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - p.c); if (d < best) { best = d; j = i; } }
      out.push({ x: p.c, y: ys[j], phases: phs, label: `${esc(sp.name)} · ${esc(peakLabel(sp, p.id))}` });
    }
  });
  return out;
}
// geometry of the phase marks in y units, from a unit u: a third of the y range when the curves are not stacked, else the stacking
// spacing (so the marks shrink and grow with the spacing between the curves); sc stretches the dotted line and the mark spacing,
// mmin keeps marks stacked on one peak from overlapping (their size in y units)
const PH_GEOM = (u, sc = 1, mmin = 0) => ({ gap: 0.045 * u, len: 0.18 * u * sc, step: Math.max(0.135 * u * sc, mmin) });
const phSizeOf = (f, T) => (Number.isFinite(f.phSize) && f.phSize >= 2 ? f.phSize : Math.round(T.fs * 0.8));
function figPhGeom(f, step, nCurves, span0, plotDiv, size) {
  const u = f.offset && step > 0 && nCurves > 1 ? step : span0 / 3, sc = Number.isFinite(f.phScale) && f.phScale > 0 ? f.phScale : 1;
  const hPx = Math.max(120, (plotDiv?.clientHeight || 450) - 90);
  return PH_GEOM(u, sc, size * 1.15 * span0 / hPx);
}
const phaseTop = (marks, g) => marks.reduce((m, k) => Math.max(m, k.y + g.gap + g.len + g.step * k.phases.length), -Infinity);
// a dotted line above each peak (in the phase's colour, grey when the peak has several), topped by one mark per phase; one legend entry per phase
function drawPhaseMarks(marks, g, traces, shapes, size) {
  const by = new Map();
  for (const m of marks) {
    const y0 = m.y + g.gap, yl = y0 + g.len;
    shapes.push({ type: "line", xref: "x", yref: "y", x0: m.x, x1: m.x, y0, y1: yl, line: { color: m.phases.length === 1 ? m.phases[0].color : "#6b7780", width: 1.2, dash: "dot" } });
    m.phases.forEach((ph, k) => {
      let e = by.get(ph.id);
      if (!e) by.set(ph.id, e = { ph, x: [], y: [], t: [] });
      e.x.push(m.x); e.y.push(yl + g.step * (k + 0.5)); e.t.push(m.label);
    });
  }
  for (const { ph, x, y, t } of [...by.values()].sort((a, b) => S.phases.indexOf(a.ph) - S.phases.indexOf(b.ph)))
    traces.push({ x, y, mode: "markers", type: "scatter", name: esc(ph.name), legendgroup: `ph${ph.id}`, legendrank: 9000 + S.phases.indexOf(ph),
      marker: { symbol: ph.symbol, size, color: ph.color, line: { width: 0.6, color: "#ffffff" } }, customdata: t, hovertemplate: `${esc(ph.name)}<br>%{x:.5g}<br>%{customdata}<extra></extra>` });
}
// the phase list (shared by the file page and the SVD page)
function phaseBoxHTML(where) {
  return `<div class="phhead"><b>相・化合物</b><span class="hint">ピークの帰属に使います。1 つのピークに複数の相・化合物を付けられます (全ファイル共通)。</span></div>
    <div class="phlist">${S.phases.map(ph => `<div class="phrow" data-phid="${ph.id}">
      <input type="color" data-phk="color" value="${ph.color}" aria-label="${esc(ph.name)} の色" title="色">
      <select data-phk="symbol" aria-label="${esc(ph.name)} の記号" title="記号">${PHASE_SYMBOLS.map(([v, l]) => `<option value="${v}" ${ph.symbol === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <input type="text" data-phk="name" value="${esc(ph.name)}" aria-label="名前" autocomplete="off">
      <button type="button" class="x" data-phact="del" aria-label="${esc(ph.name)} を削除" title="削除">✕</button></div>`).join("") || '<span class="hint">まだありません。「＋ 相・化合物を追加」で作ってください。</span>'}</div>
    <div class="btns"><button type="button" data-phact="add">＋ 相・化合物を追加</button>
      ${where === "spec" ? `<label class="c"><input type="checkbox" data-phk="show" ${S.showPhase ? "checked" : ""}>このグラフに帰属 (点線と記号) を表示</label>
      <button type="button" data-phact="sync" ${S.phases.length ? "" : "disabled"}>この帰属を全ファイルの同じピークにそろえる</button>` : ""}</div>`;
}
function renderPhaseBoxes(force = false) {
  document.querySelectorAll("[data-phasebox]").forEach(el => {
    if (!force && el.contains(document.activeElement) && el.dataset.sig === String(S.phases.length)) return; // never rebuild under the user's typing
    el.dataset.sig = String(S.phases.length);
    el.innerHTML = phaseBoxHTML(el.dataset.phasebox);
  });
}
const phaseCell = pk => (S.phases.length
  ? `<td class="l phcell">${S.phases.map(ph => `<label class="phchip" title="${esc(ph.name)}"><input type="checkbox" data-pkph="${pk.id}:${ph.id}" ${(pk.phases || []).includes(ph.id) ? "checked" : ""}><span class="phsw" style="color:${ph.color}">${symbolText(ph.symbol)}</span>${esc(ph.name)}</label>`).join("")}</td>`
  : `<td class="l muted-cell">—</td>`);
// copies the active file's assignments to the matching peak (same column of the comparison) in every other fitted file
function syncPhases() {
  const sp = activeSpec();
  if (!sp?.fit) { setStatus("先にこのファイルをフィットしてください。", true); return; }
  const fitted = sortedSpecs().filter(s => s.fit), groups = buildGroups(fitted, parseFloat($("gtol").value) || 0);
  let n = 0;
  for (const g of groups) {
    const p = g.map.get(sp.id), src = p && sp.peaks.find(x => x.id === p.id);
    if (!src) continue;
    for (const [sid, q] of g.map) {
      if (sid === sp.id) continue;
      const tp = specById(sid)?.peaks.find(x => x.id === q.id);
      if (tp) { tp.phases = [...(src.phases || [])]; if (tp.phases.length) n++; }
    }
  }
  setStatus(n ? `ほかのファイルの ${n} 本のピークに、このファイルと同じ帰属を付けました (中心位置で対応づけ、許容幅 ±${$("gtol").value})。帰属のないピークは、ほかのファイルでも帰属なしにそろえています。` : "帰属を写せるピークがほかのファイルにありませんでした。");
  scheduleAutosave();
}
const rerenderView = () => { renderPhaseBoxes(true); if (S.view === "spec") renderSpec(); else if (S.view === "svd") renderSvd(); else render(); };
document.addEventListener("change", e => {
  const t = e.target, box = t.closest("[data-phasebox]");
  if (!box || !t.dataset.phk) return;
  if (t.dataset.phk === "show") { S.showPhase = t.checked; renderSpec(); return; }
  const ph = phaseById(+t.closest("[data-phid]")?.dataset.phid);
  if (!ph) return;
  if (t.dataset.phk === "name") ph.name = t.value.trim() || ph.name;
  else ph[t.dataset.phk] = t.value;
  rerenderView();
});
document.addEventListener("click", e => {
  const b = e.target.closest("[data-phact]");
  if (!b || !b.closest("[data-phasebox]")) return;
  const act = b.dataset.phact;
  if (act === "add") {
    const where = b.closest("[data-phasebox]").dataset.phasebox; // read before the box is rebuilt
    addPhase();
    rerenderView();
    document.querySelector(`[data-phasebox="${where}"] .phrow:last-child [data-phk="name"]`)?.select();
  } else if (act === "del") {
    const id = +b.closest("[data-phid]").dataset.phid;
    S.phases = S.phases.filter(p => p.id !== id);
    for (const sp of S.specs) for (const p of sp.peaks) if (p.phases) p.phases = p.phases.filter(x => x !== id);
    rerenderView();
  } else if (act === "sync") syncPhases();
});

/* ---------- multivariate analysis of a set of spectra: preprocessing → SVD (how many components) → NMF (pure components) ---------- */
// The usual chemometrics flow. (1) Preprocessing: y scale (raw / baseline removed / reference-normalized), x-shift alignment (to the
// reference peak position, or by cross-correlation with the mean pattern), intensity normalization (area or maximum = 1), all on one
// common grid. (2) SVD of that matrix M (spectra × points; optionally mean-centred) = U·Σ·Vᵀ, from the eigen-decomposition of the
// small matrix M·Mᵀ (Jacobi): the number of large singular values estimates how many independently varying components there are
// (Malinowski's IND, with one degree of freedom less after mean-centring, and the 99 % cumulative share). SVD components are an
// orthogonal basis with negative parts, so they are not spectra of substances. (3) NMF (non-negative matrix factorization, HALS
// updates from an NNDSVD start) with that number of components: X ≈ W·H with W, H ≥ 0, i.e. non-negative "pure component" spectra H
// and each spectrum's content W, which read as phases / compounds and their amounts. Names typed by the user belong to these.
// tr: the peak graphs (grouped by component or by assigned phase, which quantity, joined by lines);
// tfigs: each of those graphs' own settings, keyed "c<component index>" or "p<phase id>" ("p0" = not assigned)
const svdDefaults = () => ({ samples: null, mode: "base", xMin: NaN, xMax: NaN, align: "none", maxShift: NaN, norm: "none", dn: "none", sgW: NaN, sgP: 2, center: true, k: NaN, kn: NaN, names: [], compPh: [], phArea: true, reconRaw: false, rcSel: "all", rcBand: true, rcPair: "overlay", rcGap: NaN, conc: "frac",
  tr: { by: "comp", qty: "area", line: true }, tfigs: {} });
S.svd = svdDefaults();
// a (pure, NMF) component's display name: what the user typed (e.g. "product1"), else "成分 1"
const compCustom = j => (S.svd.names?.[j] || "").trim();
const compName = j => compCustom(j) || `成分 ${j + 1}`;
const svdCompName = j => `特異成分 ${j + 1}`;
const SVD_ALIGN = [["none", "補正しない"], ["ref", "基準ピーク (Si など) の位置にそろえる"], ["xcorr", "全体の形が最もよく重なるようにずらす (相互相関)"]];
const SVD_NORM = [["none", "しない"], ["sum", "面積 (範囲内の合計) を 1 にそろえる"], ["max", "最大値を 1 にそろえる"]];
const SVD_DN = [["none", "しない"], ["sg", "平滑化 (Savitzky–Golay)"], ["svd", "SVD で再構成 (③の成分だけを残す)"], ["both", "平滑化 + SVD で再構成"]];
const SVD_CONC = [["frac", "割合 % (強度の比)"], ["abs", "強度 (含有量の目安)"]];
const optText = (list, v) => (list.find(o => o[0] === v) || list[0])[1];
function jacobiEig(A) { // symmetric n×n → eigenvalues and eigenvectors (columns of vecs)
  const n = A.length, a = A.map(r => Float64Array.from(r)), v = Array.from({ length: n }, (_, i) => { const r = new Float64Array(n); r[i] = 1; return r; });
  let scale = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) scale += a[i][j] * a[i][j];
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
    if (off <= 1e-30 * scale || off === 0) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (a[p][q] === 0) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const kp = a[k][p], kq = a[k][q]; a[k][p] = c * kp - s * kq; a[k][q] = s * kp + c * kq; }
      for (let k = 0; k < n; k++) { const pk = a[p][k], qk = a[q][k]; a[p][k] = c * pk - s * qk; a[q][k] = s * pk + c * qk; }
      for (let k = 0; k < n; k++) { const kp = v[k][p], kq = v[k][q]; v[k][p] = c * kp - s * kq; v[k][q] = s * kp + c * kq; }
    }
  }
  return { vals: a.map((r, i) => r[i]), vecs: v };
}
// SVD of rows M (m × n) through the m × m Gram matrix: singular values (descending), U columns, V rows (unit length)
function svdRows(M) {
  const m = M.length, n = M[0].length, G = Array.from({ length: m }, () => new Float64Array(m));
  for (let i = 0; i < m; i++) for (let k = i; k < m; k++) { let s = 0; const a = M[i], b = M[k]; for (let j = 0; j < n; j++) s += a[j] * b[j]; G[i][k] = G[k][i] = s; }
  const E = jacobiEig(G), order = E.vals.map((v, i) => i).sort((a, b) => E.vals[b] - E.vals[a]);
  const lam = order.map(i => Math.max(E.vals[i], 0)), sv = lam.map(Math.sqrt);
  const r = sv.filter(s => s > sv[0] * 1e-10).length, U = [], V = [];
  for (let j = 0; j < r; j++) {
    const u = Float64Array.from(E.vecs, row => row[order[j]]), vj = new Float64Array(n);
    for (let i = 0; i < m; i++) { const ui = u[i], Mi = M[i]; for (let t = 0; t < n; t++) vj[t] += ui * Mi[t]; }
    for (let t = 0; t < n; t++) vj[t] /= sv[j];
    let big = 0; for (let t = 0; t < n; t++) if (Math.abs(vj[t]) > Math.abs(big)) big = vj[t];
    if (big < 0) { for (let t = 0; t < n; t++) vj[t] = -vj[t]; for (let i = 0; i < m; i++) u[i] = -u[i]; } // sign: the largest point of each component spectrum is positive
    U.push(u); V.push(vj);
  }
  return { lam, sv, r, U, V };
}
// Pearson correlation over the pairs where both values are numbers; n = pairs used
function corrN(a, b) {
  const A = [], B = [];
  for (let i = 0; i < a.length; i++) if (Number.isFinite(a[i]) && Number.isFinite(b[i])) { A.push(a[i]); B.push(b[i]); }
  const n = A.length;
  if (n < 2) return { r: NaN, n };
  const ma = A.reduce((s, x) => s + x, 0) / n, mb = B.reduce((s, x) => s + x, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (A[i] - ma) * (B[i] - mb); saa += (A[i] - ma) ** 2; sbb += (B[i] - mb) ** 2; }
  return { r: saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN, n };
}
// two-sided p value of a correlation r from n pairs (t test with n − 2 degrees of freedom, via the regularized incomplete beta)
function betacf(a, b, x) {
  let c = 1, d = 1 - (a + b) * x / (a + 1); d = Math.abs(d) < 1e-300 ? 1e-300 : d; d = 1 / d; let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((a - 1 + m2) * (a + m2));
    d = 1 + aa * d; d = Math.abs(d) < 1e-300 ? 1e-300 : d; c = 1 + aa / c; c = Math.abs(c) < 1e-300 ? 1e-300 : c; d = 1 / d; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + 1 + m2));
    d = 1 + aa * d; d = Math.abs(d) < 1e-300 ? 1e-300 : d; c = 1 + aa / c; c = Math.abs(c) < 1e-300 ? 1e-300 : c; d = 1 / d;
    const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-12) break;
  }
  return h;
}
function lgam(z) { const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = z, y = z, t = x + 5.5; t -= (x + 0.5) * Math.log(t); let s = 1.000000000190015; for (const c of g) s += c / ++y; return -t + Math.log(2.5066282746310005 * s / x); }
function ibeta(a, b, x) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgam(a + b) - lgam(a) - lgam(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}
function corrP(r, n) {
  if (!Number.isFinite(r) || n < 3) return NaN;
  const df = n - 2, rr = Math.min(Math.abs(r), 1 - 1e-15), t2 = rr * rr * df / (1 - rr * rr);
  return ibeta(df / 2, 0.5, df / (df + t2));
}
// |r| needed for p < 0.05 with n pairs (bisection on corrP)
function rCrit(n) { if (n < 3) return NaN; let lo = 0, hi = 1; for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (corrP(mid, n) > 0.05) lo = mid; else hi = mid; } return hi; }
// the curve of one file for the analysis; "base" works without a fit too (the file's own baseline setting is applied)
const SVD_BL = new Map();
function svdCurve(sp, mode) {
  if (mode !== "base" || sp.fit) return curveOf(sp, mode);
  const st = sp.st, key = [st.xmin, st.xmax, st.bl, st.lam, st.p, st.invert, sp.x.length, sp.ycol].join("|");
  const hit = SVD_BL.get(sp.id);
  if (hit && hit.key === key) return hit.c;
  const w = working(st, sp);
  if (w.x.length < 5) return { err: "データなし" };
  const x = Float64Array.from(w.x), y = Float64Array.from(w.y), b = prelim(x, y, st).guess;
  const c = { x, y: Float64Array.from(y, (v, i) => v - b[i]), estBl: true };
  SVD_BL.set(sp.id, { key, c });
  return c;
}
const refCenterOf = sp => { const pk = sp.fit?.peaks.find(p => p.id === sp.refId) || sp.peaks.find(p => p.id === sp.refId); return pk && Number.isFinite(pk.c) ? pk.c : NaN; };
const autoShift = (kind, span) => (kind === "ir" ? 10 : kind === "xrd" ? 0.3 : span * 0.01);
// the shift of one curve that best matches the target on the grid xs (coarse scan, then fine scan, then a parabola through the best)
function bestShift(c, xs, target, maxS) {
  const dx = (xs[xs.length - 1] - xs[0]) / Math.max(1, xs.length - 1);
  const score = d => corrN(interpAt(c.x, c.y, Float64Array.from(xs, v => v + d)), target).r;
  let best = 0, bs = score(0);
  const scan = (from, to, step) => { for (let d = from; d <= to + 1e-12; d += step) { const s = score(d); if (s > bs) { bs = s; best = d; } } };
  scan(-maxS, maxS, Math.max(dx, maxS / 60));
  const st = Math.max(dx, maxS / 60) / 10; scan(best - 10 * st, best + 10 * st, st);
  const a = score(best - st), b2 = score(best + st), den = a - 2 * bs + b2;
  if (Number.isFinite(den) && den < 0) { const off = 0.5 * st * (a - b2) / den; if (Math.abs(off) <= st) best += off; }
  return Math.max(-maxS, Math.min(maxS, best));
}
function svdModel() {
  const cfg = S.svd, all = sortedSpecs(), chosen = cfg.samples === null ? all : all.filter(sp => cfg.samples.includes(sp.id));
  const skipped = [], curves = [], notes = [];
  for (const sp of chosen) {
    const c = svdCurve(sp, cfg.mode);
    if (c.err || !c.x?.length) skipped.push(`${sp.name} (${c.err || "データなし"})`); else curves.push({ sp, x: c.x, y: c.y, est: !!c.estBl, d: 0 });
  }
  const base = { chosen, skipped, curves, notes };
  if (curves.length < 2) return { ...base, err: "解析できるスペクトルが 2 つ以上必要です。" };
  const kind = curves[0].sp.kind, ext = c => [Math.min(c.x[0], c.x[c.x.length - 1]), Math.max(c.x[0], c.x[c.x.length - 1])];
  const overlap = sh => { let lo = -Infinity, hi = Infinity; for (const c of curves) { const [a, b] = ext(c); lo = Math.max(lo, a - (sh ? c.d : 0)); hi = Math.min(hi, b - (sh ? c.d : 0)); } return [lo, hi]; };
  let [lo, hi] = overlap(false);
  if (Number.isFinite(cfg.xMin)) lo = Math.max(lo, cfg.xMin);
  if (Number.isFinite(cfg.xMax)) hi = Math.min(hi, cfg.xMax);
  if (!(hi > lo)) return { ...base, err: "すべてのスペクトルが重なる範囲がありません。範囲を見直してください。" };
  const maxS = Number.isFinite(cfg.maxShift) && cfg.maxShift > 0 ? cfg.maxShift : autoShift(kind, hi - lo);
  // (1b) x-shift alignment: d = how far each curve sits to the right of the common position; the curve is used at x − d
  if (cfg.align === "ref") {
    const cs = curves.map(c => refCenterOf(c.sp)), ok = cs.filter(Number.isFinite);
    if (ok.length < 2) notes.push("基準ピークのあるファイルが 2 つ未満なので、位置のずれは補正していません (基準ピークは各ファイルの「基準ピーク」欄か、全データ比較解析の「基準ピーク (全ファイル共通)」で決めます)。");
    else {
      const med = median(ok), miss = [];
      curves.forEach((c, i) => { if (Number.isFinite(cs[i])) c.d = cs[i] - med; else miss.push(c.sp.name); });
      if (miss.length) notes.push(`基準ピークがないため補正していないファイル: ${miss.join("、")}`);
    }
  } else if (cfg.align === "xcorr") {
    const a = lo + maxS, b = hi - maxS;
    if (!(b > a)) notes.push("範囲が狭すぎるため、位置のずれは補正していません。");
    else {
      const g = Float64Array.from(Array.from(curves[0].x).filter(v => v >= a && v <= b).sort((p, q) => p - q));
      for (let pass = 0; pass < 2; pass++) { // target = the mean of the curves as they are now aligned
        const tg = new Float64Array(g.length);
        for (const c of curves) { const v = interpAt(c.x, c.y, Float64Array.from(g, x => x + c.d)); for (let t = 0; t < g.length; t++) tg[t] += (v[t] || 0) / curves.length; }
        for (const c of curves) c.d = bestShift(c, g, tg, maxS);
        const md = median(curves.map(c => c.d)); for (const c of curves) c.d -= md; // keep the common position where most curves are
      }
    }
  }
  if (cfg.align !== "none") {
    [lo, hi] = overlap(true);
    if (Number.isFinite(cfg.xMin)) lo = Math.max(lo, cfg.xMin);
    if (Number.isFinite(cfg.xMax)) hi = Math.min(hi, cfg.xMax);
    if (!(hi > lo)) return { ...base, err: "ずれを補正すると重なる範囲がなくなります。補正の幅か範囲を見直してください。" };
  }
  const c0 = curves[0], xs = Float64Array.from(Array.from(c0.x, v => v - c0.d).filter(v => v >= lo && v <= hi).sort((a, b) => a - b));
  const m = curves.length, n = xs.length;
  if (n < m + 2) return { ...base, err: "範囲内の測定点が少なすぎます。" };
  const X = curves.map(c => interpAt(Float64Array.from(c.x, v => v - c.d), c.y, xs));
  for (const r of X) for (let t = 0; t < n; t++) if (!Number.isFinite(r[t])) r[t] = 0;
  // (1c) intensity normalization
  const nf = curves.map(() => 1);
  if (cfg.norm !== "none") X.forEach((r, i) => {
    const s = cfg.norm === "sum" ? trapz(xs, r) : arrMax(r);
    if (s > 0) { nf[i] = s; for (let t = 0; t < n; t++) r[t] /= s; } else notes.push(`${curves[i].sp.name} は${cfg.norm === "sum" ? "面積" : "最大値"}が 0 以下のため規格化していません。`);
  });
  // (1d) noise removal, part 1: Savitzky–Golay smoothing of each curve on the common grid
  const X0 = X.map(r => Float64Array.from(r)); // measured after preprocessing, before noise removal (for the reconstruction check)
  const noise0 = X.reduce((s, r) => s + noiseOf(r), 0) / m, useSG = cfg.dn === "sg" || cfg.dn === "both";
  // how wide the narrowest peaks are on this grid (in points): the automatic window is about 0.7 of that (peaks lose only ~1 % height)
  const dxg = (xs[n - 1] - xs[0]) / Math.max(1, n - 1), fw = curves.flatMap(c => (c.sp.fit?.peaks || c.sp.peaks).map(p => p.w).filter(w => w > 0));
  const fwhmPts = fw.length ? Math.min(...fw.sort((a, b) => a - b).slice(0, Math.max(1, Math.ceil(fw.length * 0.25)))) / dxg : NaN;
  const sgAuto = Number.isFinite(fwhmPts) ? Math.max(5, Math.min(51, Math.round(fwhmPts * 0.7))) | 1 : 7;
  const sgW = Number.isFinite(cfg.sgW) && cfg.sgW >= 3 ? Math.min(201, Math.round(cfg.sgW)) | 1 : sgAuto, sgP = cfg.sgP === 3 ? 3 : 2;
  if (useSG) for (let i = 0; i < m; i++) X[i] = sgFilter(X[i], sgW, sgP);
  // (2) SVD
  const M = X.map(r => Float64Array.from(r)), mean = new Float64Array(n);
  if (cfg.center) {
    for (let j = 0; j < n; j++) { let s = 0; for (let i = 0; i < m; i++) s += M[i][j]; mean[j] = s / m; }
    for (const r of M) for (let j = 0; j < n; j++) r[j] -= mean[j];
  }
  const D = svdRows(M), mEff = cfg.center ? m - 1 : m, r = Math.max(1, Math.min(D.r, mEff));
  const lam = D.lam.slice(0, Math.max(r, 1)), sv = D.sv.slice(0, lam.length), total = lam.reduce((a, b) => a + b, 0) || 1;
  const U = D.U.slice(0, r), V = D.V.slice(0, r), scores = curves.map((c, i) => U.map((u, j) => u[i] * sv[j]));
  const pct = lam.map(l => 100 * l / total), cum = pct.map((p, j) => pct.slice(0, j + 1).reduce((a, b) => a + b, 0));
  const tail = k => lam.slice(k).reduce((a, b) => a + b, 0);
  const ind = lam.map((l, j) => { const k = j + 1; return k < mEff ? Math.sqrt(tail(k) / (n * (mEff - k))) / ((mEff - k) ** 2) : NaN; });
  const rms = lam.map((l, j) => Math.sqrt(tail(j + 1) / (m * n)));
  let kInd = 1, best = Infinity;
  ind.forEach((v, j) => { if (Number.isFinite(v) && v < best) { best = v; kInd = j + 1; } });
  kInd = Math.min(kInd, r);
  const k99 = Math.min(r, (cum.findIndex(c => c >= 99) + 1) || r);
  const k = Number.isFinite(cfg.k) && cfg.k >= 1 ? Math.min(Math.round(cfg.k), r) : kInd;
  // (1d) noise removal, part 2: rebuild the data from the mean and the k kept SVD components only; the rest (small singular values)
  // is taken as noise. The NMF and the preview then use the rebuilt data; the SVD itself (and so the choice of k) does not change.
  if (cfg.dn === "svd" || cfg.dn === "both") for (let i = 0; i < m; i++) {
    const r = X[i];
    for (let t = 0; t < n; t++) { let s = cfg.center ? mean[t] : 0; for (let j = 0; j < k; j++) s += scores[i][j] * V[j][t]; r[t] = s; }
  }
  const noise1 = X.reduce((s, r) => s + noiseOf(r), 0) / m;
  return { ...base, noise0, noise1, sgW, sgP, sgAuto, fwhmPts, xs, X, X0, M, mean, nf, lo, hi, maxS, sv, lam, pct, cum, ind, rms, U, V, scores, r, kInd, k99, k, m, n, mEff, few: mEff < 4 };
}
// (3) NMF by HALS (hierarchical alternating least squares) from an NNDSVD start; deterministic, cached on the data and k
const NMF_CACHE = new Map();
function nmfModel(R, kOver) {
  const cfg = S.svd, m = R.m, n = R.n;
  const kAuto = Math.max(1, Math.min(m, cfg.center ? R.k + 1 : R.k)); // mean-centring removes one component: the pure ones are one more
  const k = Number.isFinite(kOver) && kOver >= 1 ? Math.min(Math.round(kOver), m) : Number.isFinite(cfg.kn) && cfg.kn >= 1 ? Math.min(Math.round(cfg.kn), m) : kAuto;
  const X = R.X.map(r => Float64Array.from(r, v => (v > 0 ? v : 0)));
  let h = 0, xx = 0;
  for (let i = 0; i < m; i++) { const r = X[i]; for (let t = 0; t < n; t++) { xx += r[t] * r[t]; if (t % 5 === 0) h = (h * 1000003 + Math.round(r[t] * 1e6)) % 2147483647; } }
  const key = `${k}|${m}|${n}|${h}|${xx}`;
  if (NMF_CACHE.has(key)) return NMF_CACHE.get(key);
  const D = svdRows(X), W = Array.from({ length: m }, () => new Float64Array(k)), H = Array.from({ length: k }, () => new Float64Array(n));
  let avg = 0; for (const r of X) for (let t = 0; t < n; t++) avg += r[t]; avg /= m * n;
  const nrm = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0));
  for (let j = 0; j < k; j++) {
    const u = D.U[j], v = D.V[j], s = D.sv[j] || 0;
    if (!u) { for (let i = 0; i < m; i++) W[i][j] = avg; for (let t = 0; t < n; t++) H[j][t] = avg * (0.5 + ((t * 7919 + j * 104729) % 1000) / 1000); continue; }
    let uu = Array.from(u), vv = Array.from(v);
    if (j > 0) {
      const up = uu.map(x => Math.max(x, 0)), un = uu.map(x => Math.max(-x, 0)), vp = vv.map(x => Math.max(x, 0)), vn = vv.map(x => Math.max(-x, 0));
      const pp = nrm(up) * nrm(vp), nn = nrm(un) * nrm(vn), useP = pp >= nn, a = useP ? up : un, b = useP ? vp : vn, na = nrm(a) || 1, nb = nrm(b) || 1, sc = Math.sqrt(s * (useP ? pp : nn));
      uu = a.map(x => sc * x / na); vv = b.map(x => sc * x / nb);
    } else { const sc = Math.sqrt(s); uu = uu.map(x => sc * Math.abs(x)); vv = vv.map(x => sc * Math.abs(x)); }
    for (let i = 0; i < m; i++) W[i][j] = uu[i] > 0 ? uu[i] : avg * 0.01; // NNDSVDa-like: no exact zeros, so HALS can still move them
    for (let t = 0; t < n; t++) H[j][t] = vv[t] > 0 ? vv[t] : avg * 0.01;
  }
  const eps = 1e-12 * (avg || 1);
  let prev = Infinity, err = NaN, it = 0;
  for (it = 1; it <= 1500; it++) {
    // H rows
    const WtW = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => { let s = 0; for (let i = 0; i < m; i++) s += W[i][a] * W[i][b]; return s; }));
    const WtX = Array.from({ length: k }, (_, a) => { const o = new Float64Array(n); for (let i = 0; i < m; i++) { const w = W[i][a], r = X[i]; if (w) for (let t = 0; t < n; t++) o[t] += w * r[t]; } return o; });
    for (let j = 0; j < k; j++) {
      const Hj = H[j], d = WtW[j][j] || eps;
      for (let t = 0; t < n; t++) { let s = WtX[j][t]; for (let l = 0; l < k; l++) s -= WtW[j][l] * H[l][t]; Hj[t] = Math.max(eps, Hj[t] + s / d); }
    }
    // W columns
    const HHt = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => { let s = 0; const p = H[a], q = H[b]; for (let t = 0; t < n; t++) s += p[t] * q[t]; return s; }));
    const XHt = X.map(r => Array.from({ length: k }, (_, a) => { let s = 0; const q = H[a]; for (let t = 0; t < n; t++) s += r[t] * q[t]; return s; }));
    for (let j = 0; j < k; j++) {
      const d = HHt[j][j] || eps;
      for (let i = 0; i < m; i++) { let s = XHt[i][j]; for (let l = 0; l < k; l++) s -= W[i][l] * HHt[l][j]; W[i][j] = Math.max(0, W[i][j] + s / d); }
    }
    if (it % 10 === 0 || it === 1500) { // ‖X − WH‖² = ‖X‖² − 2 tr(Wᵀ X Hᵀ) + tr(WᵀW HHᵀ)
      let cross = 0, quad = 0;
      for (let i = 0; i < m; i++) for (let a = 0; a < k; a++) cross += W[i][a] * XHt[i][a];
      const WtW2 = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => { let s = 0; for (let i = 0; i < m; i++) s += W[i][a] * W[i][b]; return s; }));
      for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) quad += WtW2[a][b] * HHt[a][b];
      err = Math.max(0, xx - 2 * cross + quad);
      if (prev - err <= 1e-7 * xx) break;
      prev = err;
    }
  }
  // scale: each pure spectrum's maximum = 1 (its content carries the size)
  for (let j = 0; j < k; j++) { const mx = arrMax(H[j]) || 1; for (let t = 0; t < n; t++) H[j][t] /= mx; for (let i = 0; i < m; i++) W[i][j] *= mx; }
  // order: by where along the series each component is strongest (first the one that is there at the start, e.g. the starting material)
  const cen = Array.from({ length: k }, (_, j) => { let s = 0, w = 0; for (let i = 0; i < m; i++) { s += i * W[i][j]; w += W[i][j]; } return w > 0 ? s / w : 0; });
  const ord = cen.map((c, j) => j).sort((a, b) => cen[a] - cen[b] || a - b);
  const Ho = ord.map(j => H[j]), Wo = W.map(r => Float64Array.from(ord, j => r[j]));
  const area = Ho.map(hj => trapz(R.xs, hj));
  const I = Wo.map(r => Float64Array.from(r, (w, j) => w * area[j])), frac = I.map(r => { const s = r.reduce((a, b) => a + b, 0); return Float64Array.from(r, v => (s > 0 ? 100 * v / s : NaN)); });
  let neg = 0, tot = 0; for (const r of R.X) for (let t = 0; t < n; t++) { tot += Math.abs(r[t]); if (r[t] < 0) neg += -r[t]; }
  const res = { k, kAuto, W: Wo, H: Ho, I, frac, area, lof: xx > 0 ? 100 * Math.sqrt(err / xx) : NaN, iters: Math.min(it, 1500), negPct: tot > 0 ? 100 * neg / tot : 0 };
  NMF_CACHE.set(key, res); while (NMF_CACHE.size > 10) NMF_CACHE.delete(NMF_CACHE.keys().next().value);
  return res;
}
// a peak area in the analysis' y scale (so correlations are not driven by sample amount when the spectra are normalized)
function areaInMode(sp, p, mode, nf) {
  if (!p || !Number.isFinite(p.area)) return NaN;
  let a = p.area;
  if (mode === "area" || mode === "height") { const ref = sp.fit?.peaks.find(q => q.id === sp.refId); if (!ref || !(ref.area > 0) || !(ref.h > 0)) return NaN; a /= mode === "area" ? ref.area : ref.h; }
  return a / (nf || 1);
}
// peaks against the pure components: for each matched peak (aligned positions), the share of each component in the intensity at its
// centre (from the pure spectra and the mean contents), and the correlation of its area with each component's content (missing peaks
// and unfitted files are left out, not counted as 0), with the number of pairs and the p value
function svdPeakRows(R, N) {
  const fitted = R.curves.filter(c => c.sp.fit);
  if (!fitted.length || !N) return { groups: [], rows: [], useCorr: false, nMax: 0 };
  const shift = new Map(R.curves.map(c => [c.sp.id, c.d || 0]));
  const groups = buildGroups(fitted.map(c => c.sp), parseFloat($("gtol").value) || 0, sp => shift.get(sp.id) || 0);
  const k = N.k, mW = Array.from({ length: k }, (_, j) => N.W.reduce((s, r) => s + r[j], 0) / N.W.length);
  const rows = groups.map(g => {
    const pos = g.mean, inR = pos >= R.lo && pos <= R.hi;
    const hv = N.H.map(hj => (inR ? interpAt(R.xs, hj, [pos])[0] : NaN)), tot = hv.reduce((s, v, j) => s + v * mW[j], 0);
    const share = hv.map((v, j) => (inR && tot > 0 ? 100 * v * mW[j] / tot : NaN));
    const areas = R.curves.map((c, i) => (c.sp.fit ? areaInMode(c.sp, g.map.get(c.sp.id), S.svd.mode, R.nf[i]) : NaN));
    const cs = Array.from({ length: k }, (_, j) => corrN(areas, N.W.map(r => r[j])));
    const cor = cs.map(o => o.r), nn = cs.map(o => o.n), p = cs.map(o => corrP(o.r, o.n));
    const keyS = share.map(v => (Number.isFinite(v) ? v : -1)), top = keyS.some(v => v >= 0) ? keyS.indexOf(Math.max(...keyS))
      : cor.some(Number.isFinite) ? cor.map(v => (Number.isFinite(v) ? v : -2)).indexOf(Math.max(...cor.map(v => (Number.isFinite(v) ? v : -2)))) : -1;
    return { g, share, cor, n: nn, p, top, areas };
  });
  const nMax = Math.max(0, ...rows.flatMap(r => r.n));
  return { groups, rows, useCorr: nMax >= 3, nMax };
}
const groupPeaks = g => [...g.map].map(([sid, p]) => specById(sid)?.peaks.find(x => x.id === p.id)).filter(Boolean);
function renderSvdSet(all) {
  const cfg = S.svd, box = $("svdSet");
  const sigKey = all.map(sp => `${sp.id}:${specLabel(sp, "both")}`).join(",") + "|" + (cfg.samples === null ? "*" : cfg.samples.join("."));
  if (box.dataset.sig !== sigKey) {
    box.dataset.sig = sigKey;
    const num = k => (Number.isFinite(cfg[k]) ? cfg[k] : "");
    box.innerHTML = `<fieldset class="figsamples"><legend>解析するスペクトル (5 本以上がおすすめ)</legend>
        <label class="c"><input type="checkbox" data-svdall ${cfg.samples === null ? "checked" : ""}>すべてのファイル</label>
        <div class="chips">${all.map(sp => `<label class="chip"><input type="checkbox" data-svdsample="${sp.id}" ${cfg.samples === null || cfg.samples.includes(sp.id) ? "checked" : ""} ${cfg.samples === null ? "disabled" : ""}>
          <span class="sw2" style="background:${colorOfSpec(sp, all)}"></span>${esc(sp.name)}${condText(sp) ? ` <small class="chipcond">${esc(condText(sp))}</small>` : ""}</label>`).join("")}</div></fieldset>
      <div class="svdrow">
        <label class="f">範囲の下限<input type="number" step="any" data-svdk="xMin" value="${num("xMin")}" placeholder="自動"></label>
        <label class="f">範囲の上限<input type="number" step="any" data-svdk="xMax" value="${num("xMax")}" placeholder="自動"></label>
        <span class="hint">変化を見たい領域に絞ると精度が上がります (例: 基板や装置由来のピークだけの領域は外す)。</span>
      </div>`;
  }
}
// step 2: preprocessing settings
function renderSvdPre(R) {
  const cfg = S.svd, box = $("svdPre"), sigKey = [cfg.mode, cfg.align, cfg.norm, cfg.maxShift, cfg.dn, cfg.sgW, cfg.sgP].join("|");
  if (box.dataset.sig !== sigKey) {
    box.dataset.sig = sigKey;
    const opt = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${l}</option>`).join("");
    box.innerHTML = `<div class="svdpre">
      <div class="svdpre-item"><b>a. 背景 (縦軸の値)</b><select data-svdk="mode">${opt(MODE_OPTS.map(([v, l]) => [v, v === "base" ? "ベースラインを引いた強度 (おすすめ)" : l]), cfg.mode)}</select>
        <span class="hint">「ベースラインを引いた強度」は、各ファイルの ② ベースラインの設定で背景を引きます (フィット前でも使えます)。基準ピークで規格化すると、試料量や装置の強度のふれも消えます (要フィット)。</span></div>
      <div class="svdpre-item"><b>b. 横軸のずれ補正</b><select data-svdk="align">${opt(SVD_ALIGN, cfg.align)}</select>
        <label class="f">補正する最大の幅<input type="number" step="any" min="0" data-svdk="maxShift" value="${Number.isFinite(cfg.maxShift) ? cfg.maxShift : ""}" placeholder="自動"></label>
        <span class="hint">試料の高さ・格子の伸び縮み・装置の校正で、ピーク全体が少しずれることがあります。ずれたままだと、物質は同じなのに見かけの成分が 1 つ増えます。</span></div>
      <div class="svdpre-item"><b>c. 強度の規格化</b><select data-svdk="norm">${opt(SVD_NORM, cfg.norm)}</select>
        <span class="hint">試料量や測定時間の違いで全体の強さが変わるときに使います。全体の強さの変化そのものを見たいときは「しない」にします。</span></div>
      <div class="svdpre-item"><b>d. ノイズ除去</b><select data-svdk="dn">${opt(SVD_DN, cfg.dn)}</select>
        <div class="svdrow" ${cfg.dn === "sg" || cfg.dn === "both" ? "" : "hidden"}>
          <label class="f">窓の幅 (点)<input type="number" min="3" max="201" step="2" data-svdk="sgW" value="${Number.isFinite(cfg.sgW) ? cfg.sgW : ""}" placeholder="自動"></label>
          <label class="f">多項式の次数<select data-svdk="sgP"><option value="2" ${cfg.sgP !== 3 ? "selected" : ""}>2 次</option><option value="3" ${cfg.sgP === 3 ? "selected" : ""}>3 次</option></select></label></div>
        <span class="hint">平滑化は、前後の点に曲線を当てはめてギザギザをならします。窓を広げるほど滑らかになりますが、広げすぎるとピークが低く太くなります (窓はいちばん細いピークの幅より狭く)。SVD で再構成は、③で決めた成分だけでデータを作り直し、残りをノイズとして捨てます (④の NMF と上のグラフに使います)。</span>
        <span class="hint" id="svdDnInfo"></span></div>
    </div>`;
  }
  const di = $("svdDnInfo");
  if (di && R && !R.err) {
    const wq = box.querySelector('[data-svdk="sgW"]');
    if (wq && document.activeElement !== wq) wq.placeholder = `自動 (${R.sgAuto})`;
    const on = cfg.dn !== "none", wide = (cfg.dn === "sg" || cfg.dn === "both") && Number.isFinite(R.fwhmPts) && R.sgW > 1.2 * R.fwhmPts;
    di.innerHTML = `ノイズの大きさ (推定): ${sig(R.noise0, 3)}${on ? ` → <b>${sig(R.noise1, 3)}</b> (${R.noise0 > 0 ? Math.round(100 * (1 - R.noise1 / R.noise0)) : 0} % 減)` : ""}` +
      (Number.isFinite(R.fwhmPts) ? `。細いピークの幅 ≈ ${sig(R.fwhmPts, 2)} 点` : "") +
      (wide ? ` <span class="warnline">窓 (${R.sgW} 点) がピークの幅より広いため、ピークが低く太くなります。窓を狭くしてください。</span>` : "");
  }
  const mq = box.querySelector('[data-svdk="maxShift"]');
  if (R && !R.err && mq && document.activeElement !== mq) mq.placeholder = `自動 (${sig(R.maxS, 3)} ${UNIT(R.curves[0].sp.kind)})`;
  if (mq) mq.disabled = cfg.align === "none";
}
// rows drawn one above another (the first at the top), each shifted so they do not overlap
function stacked(xs, rows, names, colors, hoverUnit) {
  const out = [];
  let off = 0;
  for (let j = rows.length - 1; j >= 0; j--) {
    const r = rows[j], mn = arrMin(r), mx = arrMax(r), o = off - mn;
    out.unshift({ x: xs, y: Float64Array.from(r, v => v + o), customdata: Array.from(r), mode: "lines", type: "scatter", name: names[j], line: { width: 1.4, color: colors[j] },
      hovertemplate: `${names[j]}<br>%{x:.5g}: %{customdata:.4g}${hoverUnit || ""}<extra></extra>` });
    off = o + mx + Math.max(mx - mn, 1e-12) * 0.12;
  }
  return out;
}
// raw (unstacked) curves for drawPfig, which stacks them by the graph's own settings
const rawCurves = (xs, rows, keys, names, colors, hoverUnit) => rows.map((r, j) => ({ key: keys[j], x: xs, y: Array.from(r), customdata: Array.from(r), mode: "lines", type: "scatter",
  name: names[j], line: { width: 1.4, color: colors[j] }, hovertemplate: `${names[j]}<br>%{x:.5g}: %{customdata:.4g}${hoverUnit || ""}<extra></extra>` }));
const P_STACK = [["none", "重ねる (ずらさない)"], ["pack", "重ならないように詰めて並べる (曲線ごとの高さで)"], ["auto", "ずらして並べる (自動: 一番大きい曲線の高さの 35 %)"],
  ["clear", "重ならないように並べる (データの最大幅以上空ける)"], ["manual", "間隔を指定して並べる"]];
const pStackMode = f => (!f.offset ? "none" : ["pack", "auto", "clear", "manual"].includes(f.gapMode) ? f.gapMode : "pack");
// offsets of stacked curves; "pack" puts each curve just above the one below it (12 % of the lower curve's height apart, or its own spacing)
function pfigOffsets(f, keys, ys, step) {
  if (!f.offset || keys.length < 2) return new Map(keys.map(k => [k, 0]));
  if (pStackMode(f) !== "pack") return stackOffsets(f, keys, step);
  const top = byOrder(f.stack, keys).map(String), out = new Map();
  let next = 0, prevH = 0;
  for (let i = top.length - 1; i >= 0; i--) {
    const y = ys.get(top[i]) || [0], mn = arrMin(y), mx = arrMax(y), g = Number.isFinite(f.gaps?.[top[i]]) ? f.gaps[top[i]] : 0.12 * prevH;
    const o = (i === top.length - 1 ? 0 : next + g) - mn;
    out.set(top[i], o); next = o + mx; prevH = Math.max(mx - mn, 1e-12);
  }
  return out;
}
function pfigSetHTML(f, rows, srows, o) {
  const quick = `<div class="figquick">` +
    (o.stack ? `<label class="f">並べ方<select data-k="stackMode">${P_STACK.map(([v, l]) => `<option value="${v}" ${pStackMode(f) === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="f gapq">曲線の間隔 (縦軸の単位)<input type="number" step="any" min="0" data-k="gap" value="${Number.isFinite(f.gap) ? f.gap : ""}" placeholder="自動"></label>` : "") +
    (o.kind === "spec" ? `<label class="f">横軸の向き<select data-k="xDir">${X_DIRS.map(([v, l]) => `<option value="${v}" ${(f.xDir || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>` : "") +
    (o.phase ? `<label class="f phq">帰属の記号の大きさ (px)<input type="number" min="2" max="40" step="1" data-k="phSize" value="${Number.isFinite(f.phSize) ? f.phSize : ""}" placeholder="自動"></label>
      <label class="f phq">点線の長さ (倍)<input type="number" min="0.1" max="10" step="0.1" data-k="phScale" value="${Number.isFinite(f.phScale) ? f.phScale : ""}" placeholder="1"></label>` : "") +
    `<span class="ordq">${o.stack ? '<button type="button" data-sord="reverse" title="曲線を重ねる順を上下反転">⇅ 重ね順を反転</button>' : ""}<button type="button" data-ord="reverse" title="凡例の並び順を上下反転">⇅ 凡例を反転</button></span></div>`;
  return quick + `<details class="ovset" ${f.open ? "open" : ""}>${settingsHTML(f, legendRows(rows, f.styles) || '<span class="hint">表示するものがありません。</span>', true)}${o.stack ? stackHTML(f, srows) : ""}</details>`;
}
// draw one of these graphs with its settings (axis names, ranges and ticks, grid, legend names / order / position, text size, saved size,
// x direction, and for stacked curves the stacking order and spacing). o: { id, traces (with .key), labels {key: default name}, colors {key},
// xDef, yDef, kind "spec" | "num" | "cat", cats, rev, stack, logY, zeroY, zeroLine, legend, phase, layout (extra layout), xExtra, yExtra }
function drawPfig(o) {
  const f = pfigOf(o.id), div = $(o.id), box = document.querySelector(`[data-fig="p:${o.id}"]`);
  if (!div) return null;
  const uniq = [...new Set(o.traces.filter(t => t.key != null).map(t => String(t.key)))];
  if (box) {
    const sigKey = [uniq.map(k => `${k}=${o.labels[k] || ""}`).join("|"), (f.order || []).join("."), (f.stack || []).join("."), o.kind, !!o.stack, !!o.phase, JSON.stringify(f.styles || {})].join("#");
    if (box.dataset.sig !== sigKey) {
      box.dataset.sig = sigKey;
      const rows = byOrder(f.order, uniq).map(k => [k, o.labels[k] || k, o.colors?.[k] || "#8a949c", { value: f.names[k] || "", placeholder: o.labels[k] || k }]);
      const srows = byOrder(f.stack, uniq).map(k => [k, o.labels[k] || k, o.colors?.[k] || "#8a949c"]);
      box.innerHTML = pfigSetHTML(f, rows, srows, o);
      fillSaveBars(box);
    }
  }
  const q = k => box?.querySelector(`[data-k="${k}"]`) || null, warns = [], warn = m => warns.push(m), T = figText(f);
  const traces = o.traces.map(t => ({ ...t }));
  if (o.stack) {
    const ys = new Map(uniq.map(k => [k, traces.find(t => String(t.key) === k).y]));
    const step = stackStep(f, uniq.map(k => ({ y: ys.get(k) })), q);
    const gq = q("gap"); if (gq && pStackMode(f) === "pack") gq.placeholder = "曲線ごと";
    if (box) fillGapHints(box, pStackMode(f) === "pack" ? 0 : step);
    const off = pfigOffsets(f, uniq, ys, step);
    for (const t of traces) { const d = t.key != null ? off.get(String(t.key)) : 0; if (d) t.y = Array.from(t.y, v => v + d); }
  }
  const rank = new Map(byOrder(f.order, uniq).map((k, i) => [k, i + 1]));
  // a curve's own style goes to its legend trace only (helpers sharing the key, e.g. a reconstruction or a zero line, keep theirs)
  for (const t of traces) if (t.key != null) { const k = String(t.key); if (f.names[k]) t.name = esc(f.names[k]); t.legendrank = rank.get(k);
    if (t.showlegend !== false && !t.fill && t.visible !== false) styleTrace(t, f, k);
    else { t.meta = k; if (t.line && String(t.mode || "").includes("lines") && !t.fill && (!t.line.dash || t.line.dash === "solid") && (t.line.width || 0) > 1) t.line = { ...t.line, width: Math.max(t.line.width, LINE_W) }; }
    delete t.key; }
  const numX = o.kind !== "cat";
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const t of traces) {
    if (t.noRange) { delete t.noRange; continue; }
    if (numX && t.x) for (const v of t.x) if (Number.isFinite(+v)) { x0 = Math.min(x0, +v); x1 = Math.max(x1, +v); }
    if (t.yaxis !== "y2" && t.y) for (const v of t.y) if (Number.isFinite(v) && (!o.logY || v > 0)) { y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
  }
  if (f.xAuto && numX && x1 > x0) { const nx = niceAxis(x0, x1, 8, false); if (nx) Object.assign(f, { xMin: nx.min, xMax: nx.max, xStep: nx.step }); }
  if (f.yAuto && y1 > y0) {
    if (o.logY) Object.assign(f, { yMin: +sig(y0, 3), yMax: +sig(y1, 3), yStep: NaN });
    else { const ny = niceAxis(y0, y1, 6, !!o.zeroY); if (ny) Object.assign(f, { yMin: ny.min, yMax: ny.max, yStep: ny.step }); }
  }
  if (box) {
    if (q("title")) q("title").placeholder = o.title || "";
    if (q("xTitle")) q("xTitle").placeholder = o.xDef; if (q("yTitle")) q("yTitle").placeholder = o.yDef;
    ["xAuto", "xMin", "xMax", "xStep"].forEach(k => { if (q(k)) q(k).disabled = !numX; });
    if (q("yStep")) q("yStep").disabled = !!o.logY;
    const xn = box.querySelector(".xcat-note"); if (xn) xn.hidden = numX;
    if (!box.contains(document.activeElement)) {
      FIG_NUM.forEach(k => { if (q(k)) q(k).value = Number.isFinite(f[k]) ? f[k] : ""; });
      FIG_BOOL.forEach(k => { if (q(k)) q(k).checked = !!f[k]; });
      if (q("title")) q("title").value = f.title;
    }
  }
  const rev = f.xDir === "reverse" ? true : f.xDir === "normal" ? false : !!o.rev, xt = f.xTitle || o.xDef, yt = f.yTitle || o.yDef;
  const xaxis = numX ? ovAxis(xt, f.xMin, f.xMax, f.xStep, rev, f.grid, warn, T, f.xTickMode)
    : { ...ovAxis(xt, NaN, NaN, NaN, false, f.grid, warn, T), type: "category", categoryorder: "array", categoryarray: o.cats };
  if (numX && o.kind !== "spec" && f.xAuto && xaxis.range) { const p = (f.xMax - f.xMin) * 0.04; xaxis.range = rev ? [f.xMax + p, f.xMin - p] : [f.xMin - p, f.xMax + p]; }
  let yaxis;
  if (o.logY) {
    yaxis = { ...ovAxis(yt, NaN, NaN, NaN, false, f.grid, warn, T), type: "log" };
    if (f.yMin > 0 && f.yMax > f.yMin) { const p = (Math.log10(f.yMax) - Math.log10(f.yMin)) * (f.yAuto ? 0.08 : 0); yaxis.range = [Math.log10(f.yMin) - p, Math.log10(f.yMax) + p]; yaxis.autorange = false; }
  } else {
    yaxis = ovAxis(yt, f.yMin, f.yMax, f.yStep, false, f.grid, warn, T, f.yTickMode);
    if (f.yAuto && yaxis.range) { const p = (f.yMax - f.yMin) * 0.04; yaxis.range = [f.yMin - p, f.yMax + p]; }
  }
  if (o.zeroLine) Object.assign(yaxis, { zeroline: true, zerolinecolor: "#9aa5ad" });
  Object.assign(xaxis, o.xExtra || {}); Object.assign(yaxis, o.yExtra || {});
  const msg = box?.querySelector(".figmsg"); if (msg) { msg.textContent = warns.join(" "); msg.classList.toggle("warn", warns.length > 0); }
  const { layout } = plotBase(), hasTitle = !!f.title;
  const lay = { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font: { ...layout.font, size: T.fs, color: "#000000" },
    margin: { ...T.margin, t: hasTitle ? T.margin.t : Math.round(T.margin.t * 0.45) }, showlegend: f.legend && o.legend !== false, legend: legendOf(f, T), xaxis, yaxis, ...(o.layout || {}) };
  if (hasTitle) lay.title = { text: esc(f.title), font: { size: T.title, color: "#18222b" }, x: 0.02 };
  return Plotly.react(div, traces, lay, PCFG);
}
// step 3: the estimated number of components, large, with the input that sets how many are used
function renderSvdCard(R) {
  const card = $("svdKCard");
  if (!card.querySelector('[data-svdk="k"]')) {
    card.innerHTML = `<div class="lbl">推定される変化の成分の数</div><div class="big" id="svdKBig"></div><div class="sub" id="svdKSub"></div>
      <label class="f">使う成分の数<input type="number" min="1" step="1" data-svdk="k" placeholder="自動"></label>
      <label class="c"><input type="checkbox" data-svdk="center">平均スペクトルを引いてから SVD する (試料間の変化だけを見る。おすすめ)</label>
      <div class="sub" id="svdKWarn"></div>`;
  }
  const kq = card.querySelector('[data-svdk="k"]');
  if (document.activeElement !== kq) kq.value = Number.isFinite(S.svd.k) ? S.svd.k : "";
  kq.placeholder = `自動 (${R.kInd})`; kq.max = R.r;
  card.querySelector('[data-svdk="center"]').checked = S.svd.center;
  $("svdKBig").innerHTML = `${R.kInd}<small>成分 (IND 法)</small>`;
  $("svdKSub").innerHTML = `累積寄与率 99 % で数えると <b>${R.k99}</b> 成分<br>上位 ${R.kInd} 成分で全体の <b>${R.cum[R.kInd - 1].toFixed(2)} %</b> を説明<br>今使っている成分: <b>${R.k}</b>` +
    (S.svd.center ? `<br>平均を引いているので、純粋成分 (NMF) は <b>${R.k} + 1 = ${R.k + 1}</b> 個で探します。` : "");
  $("svdKWarn").innerHTML = R.few ? `<span class="warnline">スペクトルが ${R.m} 本なので、成分の数の推定は参考値です。5 本以上あると確かになります。</span>` : "";
}
// step 4: NMF settings, the name box of each pure component
function renderNmf(R, N) {
  const cfg = S.svd, set = $("nmfSet");
  if (!set.querySelector('[data-svdk="kn"]')) {
    set.innerHTML = `<div class="svdrow">
      <label class="f">純粋成分の数<input type="number" min="1" step="1" data-svdk="kn" placeholder="自動"></label>
      <label class="f">含有率の表し方<select data-svdk="conc">${SVD_CONC.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
      <span class="hint">空欄なら ③ の成分の数から自動で決めます。純粋成分のスペクトルが似た形に割れたり、ノイズのような形になったりするときは、数を 1 つ減らしてみてください。</span></div>`;
  }
  const kq = set.querySelector('[data-svdk="kn"]');
  if (document.activeElement !== kq) kq.value = Number.isFinite(cfg.kn) ? cfg.kn : "";
  kq.placeholder = `自動 (${N.kAuto})`; kq.max = R.m;
  set.querySelector('[data-svdk="conc"]').value = cfg.conc;
  const box = $("svdComps"), sigKey = `${N.k}|${S.phases.map(p => `${p.id}:${p.name}`).join(",")}`;
  if (box.dataset.sig !== sigKey) {
    box.dataset.sig = sigKey;
    const cph = S.svd.compPh || [];
    box.innerHTML = `<p class="hint">純粋成分のスペクトルのピーク位置を文献値や標準試料と照らして、名前を付けます (例: ZIF-8、product1)。名前はグラフの凡例・ピークの表・Excel に使われます。成分は、系列の初めに多いものから順に並びます。
      「相」で、その成分がどの相・化合物かを選ぶと、同じ相の成分を足し合わせた「相ごとの含有率」のグラフになります (同じ相の強度比の違いが別の成分に分かれたときなど)。</p>
      <div class="svdnames">${Array.from({ length: N.k }, (_, j) => `<label class="svdname"><span class="sw" style="background:${PALETTE[j % PALETTE.length]}"></span>
        <span class="no">成分 ${j + 1}</span><input type="text" data-svdname="${j}" value="${esc(S.svd.names[j] || "")}" placeholder="成分 ${j + 1}" maxlength="60" autocomplete="off" aria-label="成分 ${j + 1} の名前">
        <select data-svdcph="${j}" aria-label="成分 ${j + 1} の相・化合物"><option value="">相: 未選択</option>${S.phases.map(ph => `<option value="${ph.id}" ${cph[j] === ph.id ? "selected" : ""}>相: ${esc(ph.name)}</option>`).join("")}</select>
        <span class="pct" data-svdpct="${j}"></span></label>`).join("")}</div>`;
  }
  const mf = Array.from({ length: N.k }, (_, j) => N.frac.reduce((s, r) => s + (Number.isFinite(r[j]) ? r[j] : 0), 0) / N.frac.length);
  box.querySelectorAll("[data-svdpct]").forEach(e => { const j = +e.dataset.svdpct; e.textContent = `平均 ${mf[j].toFixed(1)} %`; });
}
// reconstruction check: each spectrum rebuilt from the pure spectra and their contents (X̂ᵢ = Σⱼ Wᵢⱼ Hⱼ), and its difference from the
// measured spectrum (after preprocessing, before noise removal). raw: multiply back by the normalization factor (original intensity scale).
function nmfRecon(R, N, raw) {
  const meas = [], rec = [], res = [], stat = [];
  for (let i = 0; i < R.m; i++) {
    const sc = raw ? R.nf[i] || 1 : 1, x0 = R.X0 ? R.X0[i] : R.X[i], a = new Float64Array(R.n), b = new Float64Array(R.n), d = new Float64Array(R.n);
    let ss = 0, sm = 0, mx = 0, mxd = 0;
    for (let t = 0; t < R.n; t++) {
      let s = 0; for (let j = 0; j < N.k; j++) s += N.W[i][j] * N.H[j][t];
      a[t] = x0[t] * sc; b[t] = s * sc; d[t] = a[t] - b[t];
      ss += d[t] * d[t]; sm += a[t] * a[t]; mx = Math.max(mx, Math.abs(a[t])); mxd = Math.max(mxd, Math.abs(d[t]));
    }
    meas.push(a); rec.push(b); res.push(d);
    stat.push({ rmsPct: sm > 0 ? 100 * Math.sqrt(ss / sm) : NaN, maxPct: mx > 0 ? 100 * mxd / mx : NaN });
  }
  return { meas, rec, res, stat };
}
// the difference compared with each spectrum's own noise (σ from point-to-point differences of the measured spectrum)
function reconStats(R, N, raw) {
  const RC = nmfRecon(R, N, raw);
  RC.stat.forEach((s, i) => {
    const d = RC.res[i], sg = noiseOf(RC.meas[i]); let ss = 0, mx = 0, at = 0;
    for (let t = 0; t < d.length; t++) { ss += d[t] * d[t]; if (Math.abs(d[t]) > mx) { mx = Math.abs(d[t]); at = t; } }
    Object.assign(s, { sigma: sg, rmsSig: sg > 0 ? Math.sqrt(ss / d.length) / sg : NaN, maxSig: sg > 0 ? mx / sg : NaN, maxAt: R.xs[at] });
  });
  return RC;
}
const rcGrade = v => !Number.isFinite(v) ? { c: "", t: "—", s: "" } : v <= 1.5 ? { c: "rc-ok", t: "◎ ノイズ程度", s: "ok" } : v <= 3 ? { c: "rc-mid", t: "○ 小さな差が残る", s: "mid" } : { c: "rc-bad", t: "△ 説明しきれていない", s: "bad" };
// content of each phase in each spectrum: (1) from NMF, the components given to the same phase added up (components not given a phase
// stay as they are); (2) from the fits, the areas of the peaks assigned to each phase as a share of all assigned peak areas
// (a peak with several phases is split equally among them). Both are shares of intensity, not weight %.
function phaseContent(R, N) {
  const frac = S.svd.conc === "frac", src = frac ? N.frac : N.I, m = R.curves.length, cph = S.svd.compPh || [];
  const out = [], byPh = new Map();
  for (let j = 0; j < N.k; j++) {
    const ph = cph[j] != null ? phaseById(cph[j]) : null;
    if (ph) {
      let e = byPh.get(ph.id);
      if (!e) { e = { key: `ph${ph.id}`, ph, label: ph.name, color: ph.color, symbol: ph.symbol, comps: [], v: new Array(m).fill(0) }; byPh.set(ph.id, e); out.push(e); }
      e.comps.push(j); for (let i = 0; i < m; i++) e.v[i] += Number.isFinite(src[i][j]) ? src[i][j] : 0;
    } else out.push({ key: `u${j}`, ph: null, label: `${compName(j)} (相が未選択)`, color: PALETTE[j % PALETTE.length], symbol: "circle", comps: [j], v: Array.from({ length: m }, (_, i) => src[i][j]) });
  }
  // peak areas
  const area = new Map(), tot = new Array(m).fill(0);
  R.curves.forEach((c, i) => {
    const sp = c.sp;
    if (!sp.fit) { tot[i] = NaN; return; }
    for (const p of sp.fit.peaks) {
      const phs = phasesOfPeak(sp, p.id);
      if (!phs.length || !(p.area > 0)) continue;
      tot[i] += p.area;
      for (const ph of phs) { let a = area.get(ph.id); if (!a) area.set(ph.id, a = { ph, v: new Array(m).fill(0) }); a.v[i] += p.area / phs.length; }
    }
  });
  const areaOut = S.phases.filter(ph => area.has(ph.id)).map(ph => ({ key: `pa${ph.id}`, ph, label: `${ph.name} (ピーク面積から)`, color: ph.color, symbol: ph.symbol,
    v: area.get(ph.id).v.map((a, i) => (tot[i] > 0 ? (100 * a) / tot[i] : NaN)) }));
  return { nmf: out, area: areaOut, frac, assigned: byPh.size };
}
// step 5: is the decomposition good? measured vs rebuilt (Σ content × pure spectrum), the difference, and a verdict against the noise
function renderRecon(R, N, o) {
  const { labels, preKeys, preCol, kind, rev, kv } = o, raw = !!S.svd.reconRaw, RC = reconStats(R, N, raw), yU = raw ? "強度" : "強度 (前処理後)";
  $("reconRaw").checked = raw; $("rcBand").checked = S.svd.rcBand !== false;
  const sel = $("rcSel"), opts = `<option value="all">すべて (縦にずらして表示)</option>` + R.curves.map((c, i) => `<option value="${c.sp.id}">${labels[i]}</option>`).join("");
  if (sel.dataset.sig !== opts) { sel.innerHTML = opts; sel.dataset.sig = opts; }
  let si = S.svd.rcSel === "all" ? -1 : R.curves.findIndex(c => String(c.sp.id) === String(S.svd.rcSel));
  sel.value = si >= 0 ? String(R.curves[si].sp.id) : "all";
  const band = S.svd.rcBand !== false, bandCol = "rgba(110,122,134,0.20)";
  const bandTrace = (key, s, name, legend) => ({ key, x: [...R.xs, ...Array.from(R.xs).reverse()], y: [...Array.from(R.xs, () => 2 * s), ...Array.from(R.xs, () => -2 * s)], mode: "lines", type: "scatter", fill: "toself",
    fillcolor: bandCol, line: { width: 0 }, hoverinfo: "skip", name, showlegend: legend, noRange: true });
  // verdict
  const G = RC.stat.map(s => rcGrade(s.rmsSig)), nOk = G.filter(g => g.s === "ok").length, nMid = G.filter(g => g.s === "mid").length, nBad = G.filter(g => g.s === "bad").length;
  const worst = RC.stat.reduce((w, s, i) => (Number.isFinite(s.rmsSig) && (w < 0 || s.rmsSig > RC.stat[w].rmsSig) ? i : w), -1);
  const vs = nBad ? "bad" : nMid > R.m / 2 ? "mid" : "ok", vb = $("rcVerdict");
  vb.className = `rcverdict ${vs}`;
  vb.innerHTML = `<div class="big">${vs === "ok" ? "◎ 純粋成分 " + N.k + " 個で、実測をほぼ説明できています" : vs === "mid" ? "○ 純粋成分 " + N.k + " 個で大部分を説明できていますが、小さな差が残ります" : "△ 純粋成分 " + N.k + " 個では説明しきれていないスペクトルがあります"}</div>` +
    `全体の残差 <b>${sig(N.lof, 3)} %</b>。差の大きさ (ノイズに対する倍率): <span class="rc-ok">◎ ${nOk} 本</span>、<span class="rc-mid">○ ${nMid} 本</span>、<span class="rc-bad">△ ${nBad} 本</span> (全 ${R.m} 本)。` +
    (worst >= 0 && G[worst].s !== "ok" ? `<br>差がいちばん大きいのは <b>${labels[worst]}</b> (ノイズの ${sig(RC.stat[worst].rmsSig, 2)} 倍、最大の差は ${sig(RC.stat[worst].maxAt, 4)} 付近)。下の差スペクトルで、ピークの形・S 字形・うねりのどれが残っているかを見てください (「差スペクトルの読み方」)。` : "");
  const lab = kv(preKeys, R.curves.map(c => specLabel(c.sp, "cond"))), col = kv(preKeys, preCol);
  const ovOn = id => pfigOf(id).offset !== false;
  // measured and reconstruction of the same sample: on top of each other, or the reconstruction raised by a gap
  const shift = S.svd.rcPair === "shift", gapIn = $("rcGap");
  $("rcPair").querySelectorAll("button").forEach(b => { const on = b.dataset.v === (shift ? "shift" : "overlay"); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
  gapIn.closest(".rcgap").hidden = !shift;
  const autoGap = i => { const a = RC.meas[i]; return 0.3 * ((arrMax(a) - arrMin(a)) || 1); };
  const gapOf = i => !shift ? 0 : Number.isFinite(S.svd.rcGap) ? S.svd.rcGap : autoGap(i);
  if (document.activeElement !== gapIn) gapIn.value = Number.isFinite(S.svd.rcGap) ? S.svd.rcGap : "";
  gapIn.placeholder = `自動 (${sig(autoGap(si >= 0 ? si : 0), 2)})`;
  if (si < 0) {
    const o1 = ovOn("nmfRecon"), o2 = ovOn("nmfResid");
    $("rcT1").textContent = `実測 (実線) と再構成 (黒の実線)${shift ? "。再構成を上にずらして表示" : ""}${o1 ? "" : "。条件どうしは重ねて表示"}`; $("rcT2").textContent = `差スペクトル (実測 − 再構成)。${o2 ? "点線がそれぞれの 0" : "重ねて表示"}${band ? "、灰色の帯がノイズの幅 ±2σ" : ""}`;
    const rT = [];
    R.curves.forEach((c, i) => {
      const g = gapOf(i);
      // invisible helper first: it gives this sample's pair its full height, so stacked samples do not run into each other
      if (g) rT.push({ key: preKeys[i], x: [R.xs[0], R.xs[R.n - 1]], y: [Math.min(arrMin(RC.meas[i]), arrMin(RC.rec[i]) + g), Math.max(arrMax(RC.meas[i]), arrMax(RC.rec[i]) + g)], mode: "lines", type: "scatter", visible: false, showlegend: false, hoverinfo: "skip" });
      rT.push({ key: preKeys[i], x: R.xs, y: Array.from(RC.meas[i]), customdata: Array.from(RC.meas[i]), mode: "lines", type: "scatter", name: labels[i], line: { width: 1.4, color: preCol[i] },
        hovertemplate: `${labels[i]} 実測<br>%{x:.5g}: %{customdata:.4g}<extra></extra>` });
      rT.push({ key: preKeys[i], x: R.xs, y: Array.from(RC.rec[i], v => v + g), customdata: Array.from(RC.rec[i]), mode: "lines", type: "scatter", name: `${labels[i]} 再構成`, showlegend: false, line: { width: 2, color: "#000000", dash: "solid" },
        hovertemplate: `${labels[i]} 再構成<br>%{x:.5g}: %{customdata:.4g}<extra></extra>` });
    });
    rT.push({ x: [null], y: [null], mode: "lines", type: "scatter", name: "再構成 (成分スペクトル × 含有率)", line: { width: 2, color: "#000000", dash: "solid" }, noRange: true, hoverinfo: "skip" });
    drawPfig({ id: "nmfRecon", traces: rT, labels: lab, colors: col, xDef: xlabelOf(kind), yDef: o1 ? `${yU}、ずらして表示` : yU, kind: "spec", rev, stack: true });
    const dT = [];
    R.curves.forEach((c, i) => {
      dT.push({ key: preKeys[i], x: R.xs, y: Array.from(RC.res[i]), customdata: Array.from(RC.res[i]), mode: "lines", type: "scatter", name: labels[i], line: { width: 1.3, color: preCol[i] },
        hovertemplate: `${labels[i]} 実測 − 再構成<br>%{x:.5g}: %{customdata:.4g}<extra></extra>` });
      if (band && o2) dT.push(bandTrace(preKeys[i], RC.stat[i].sigma, "ノイズの幅 ±2σ", false));
      if (o2) dT.push({ key: preKeys[i], x: [R.xs[0], R.xs[R.n - 1]], y: [0, 0], mode: "lines", type: "scatter", showlegend: false, hoverinfo: "skip", line: { width: 1, color: "#9aa5ad", dash: "dot" } });
    });
    if (!o2) {
      if (band) dT.unshift({ ...bandTrace(null, Math.max(...RC.stat.map(s => s.sigma).filter(Number.isFinite), 0), "ノイズの幅 ±2σ (いちばん大きい σ)", true) });
      dT.push({ x: [R.xs[0], R.xs[R.n - 1]], y: [0, 0], mode: "lines", type: "scatter", showlegend: false, hoverinfo: "skip", line: { width: 1, color: "#9aa5ad", dash: "dot" } });
    }
    drawPfig({ id: "nmfResid", traces: dT, labels: lab, colors: col, xDef: xlabelOf(kind), yDef: o2 ? `実測 − 再構成 (${yU})、ずらして表示` : `実測 − 再構成 (${yU})`, kind: "spec", rev, stack: true });
  } else {
    const i = si, sc = raw ? R.nf[i] || 1 : 1, L = labels[i];
    const g = gapOf(i);
    $("rcT1").textContent = `${specLabel(R.curves[i].sp, "cond")}: 実測、再構成 (黒の実線)、成分ごとの寄与 (細線)${g ? "。再構成と寄与を上にずらして表示" : ""}`;
    $("rcT2").textContent = `${specLabel(R.curves[i].sp, "cond")}: 差スペクトル (実測 − 再構成)${band ? "。灰色の帯がノイズの幅 ±2σ" : ""}`;
    const cl = {}, cc = {};
    const rT = [{ key: "meas", x: R.xs, y: Array.from(RC.meas[i]), mode: "lines", type: "scatter", name: "実測", line: { width: 1.6, color: preCol[i] }, hovertemplate: `${L} 実測<br>%{x:.5g}: %{y:.4g}<extra></extra>` },
      { key: "rec", x: R.xs, y: Array.from(RC.rec[i], v => v + g), customdata: Array.from(RC.rec[i]), mode: "lines", type: "scatter", name: "再構成 (合計)", line: { width: 1.3, color: "#000000", dash: "solid" }, hovertemplate: `${L} 再構成<br>%{x:.5g}: %{customdata:.4g}<extra></extra>` }];
    cl.meas = "実測"; cc.meas = preCol[i]; cl.rec = "再構成 (合計)"; cc.rec = "#000000";
    for (let j = 0; j < N.k; j++) {
      const k = `c${j}`, nm = `${compName(j)} の寄与`, w = N.W[i][j];
      rT.push({ key: k, x: R.xs, y: Array.from(N.H[j], h => w * h * sc + g), customdata: Array.from(N.H[j], h => w * h * sc), mode: "lines", type: "scatter", name: esc(nm), line: { width: 1, color: PALETTE[j % PALETTE.length] },
        hovertemplate: `${esc(nm)}<br>%{x:.5g}: %{customdata:.4g}<extra></extra>` });
      cl[k] = nm; cc[k] = PALETTE[j % PALETTE.length];
    }
    drawPfig({ id: "nmfRecon", traces: rT, labels: cl, colors: cc, xDef: xlabelOf(kind), yDef: yU, kind: "spec", rev });
    const dT = [{ key: "res", x: R.xs, y: Array.from(RC.res[i]), mode: "lines", type: "scatter", name: "実測 − 再構成", line: { width: 1.3, color: preCol[i] }, hovertemplate: `${L} 実測 − 再構成<br>%{x:.5g}: %{y:.4g}<extra></extra>` }];
    if (band) dT.push(bandTrace("band", RC.stat[i].sigma, "ノイズの幅 ±2σ", true));
    dT.push({ x: [R.xs[0], R.xs[R.n - 1]], y: [0, 0], mode: "lines", type: "scatter", showlegend: false, hoverinfo: "skip", line: { width: 1, color: "#9aa5ad", dash: "dot" } });
    drawPfig({ id: "nmfResid", traces: dT, labels: { res: "実測 − 再構成", band: "ノイズの幅 ±2σ" }, colors: { res: preCol[i], band: "#9aa5ad" }, xDef: xlabelOf(kind), yDef: `実測 − 再構成 (${yU})`, kind: "spec", rev });
  }
  $("reconTbl").innerHTML = `<thead><tr><th class="l">スペクトル</th><th>差の RMS<br><small>(実測に対する %)</small></th><th>差の最大<br><small>(実測の最大に対する %)</small></th><th>差の RMS ÷ ノイズ σ</th><th>差の最大 ÷ ノイズ σ</th><th>差が最大の位置</th><th class="l">判定</th></tr></thead><tbody>` +
    R.curves.map((c, i) => { const s = RC.stat[i]; return `<tr data-rcsel="${c.sp.id}" class="${i === si ? "sel" : ""}" title="押すとこの条件だけを表示"><td class="l">${labels[i]}</td><td>${sig(s.rmsPct, 3)}</td><td>${sig(s.maxPct, 3)}</td><td>${sig(s.rmsSig, 3)}</td><td>${sig(s.maxSig, 3)}</td><td>${sig(s.maxAt, 4)}</td><td class="l ${G[i].c}">${G[i].t}</td></tr>`; }).join("") + "</tbody>";
  const ks = `${R.m}|${R.n}|${N.k}|${N.lof}|${raw}`, kt = $("rcKTbl");
  if (kt.dataset.sig && kt.dataset.sig !== ks) { kt.innerHTML = `<caption class="hint">設定が変わりました。もう一度「計算する」を押してください。</caption>`; kt.dataset.sig = ""; }
  kt.dataset.cur = ks;
}
function runReconK() {
  const kt = $("rcKTbl"), btn = $("rcKBtn");
  const R = svdModel(); if (R.err) { kt.innerHTML = `<caption class="hint">${esc(R.err)}</caption>`; return; }
  btn.disabled = true; kt.innerHTML = `<caption class="hint">計算中…</caption>`;
  setTimeout(() => {
    try {
      const N0 = nmfModel(R), kMax = Math.min(R.m, Math.max(N0.k + 2, 4)), rows = [];
      for (let k = 1; k <= kMax; k++) {
        const N = nmfModel(R, k), RC = reconStats(R, N, false), v = RC.stat.map(s => s.rmsSig).filter(Number.isFinite).sort((a, b) => a - b);
        rows.push({ k, lof: N.lof, med: v.length ? v[v.length >> 1] : NaN, mx: v.length ? v[v.length - 1] : NaN, ok: RC.stat.filter(s => s.rmsSig <= 1.5).length });
      }
      kt.innerHTML = `<thead><tr><th>純粋成分の数</th><th>全体の残差 %</th><th>前の数からの減り</th><th>差 ÷ ノイズ (中央値)</th><th>差 ÷ ノイズ (最大)</th><th>◎ の本数</th></tr></thead><tbody>` +
        rows.map((r, i) => `<tr class="${r.k === N0.k ? "cur" : ""}"><td>${r.k}${r.k === N0.k ? " (今の設定)" : ""}</td><td>${sig(r.lof, 3)}</td><td>${i ? `${sig(rows[i - 1].lof - r.lof, 3)} ポイント` : "—"}</td><td>${sig(r.med, 3)}</td><td>${sig(r.mx, 3)}</td><td>${r.ok} / ${R.m}</td></tr>`).join("") + "</tbody>";
      kt.dataset.sig = kt.dataset.cur || "";
    } catch (e) { kt.innerHTML = `<caption class="hint">計算できませんでした: ${esc(String(e.message || e))}</caption>`; }
    btn.disabled = false;
  }, 30);
}
function renderSvd() {
  renderFigures(sortedSpecs(), FIG_FAM.svd); // step 7: spectra with their phase marks (needs no decomposition)
  const res = renderSvdCore();
  renderSvdTrends(res?.R, res?.P, res?.N);
  scheduleAutosave();
}
function renderSvdCore() {
  const all = sortedSpecs();
  const nSet = all.filter(sp => ptOf(sp)).length;
  $("svdCond").innerHTML = S.axis
    ? `データの条件: <b>${esc(axisTitle())}</b> (${nSet} / ${all.length} ファイルに値あり)。含有率・スコア・ピークの変化のグラフの横軸になります。 <button type="button" class="linkish" data-opencond>変更…</button>`
    : `<span class="warnline">データの条件 (各データで何を変えたか) がまだ決まっていません。決めると、含有率やピークの変化のグラフの横軸がその値 (例: 反応時間) になります。</span> <button type="button" class="primary-soft" data-opencond>条件を設定する…</button>`;
  renderSvdSet(all);
  renderPhaseBoxes();
  const guideOpen = uiPref("svdguide") !== "0";
  $("svdGuide").hidden = !guideOpen;
  $("svdGuideBtn").textContent = guideOpen ? "やり方を隠す" : "やり方を見る";
  $("svdGuideBtn").setAttribute("aria-expanded", String(guideOpen));
  const R = svdModel(), sum = $("svdSum");
  renderSvdPre(R);
  const lq = $("svdSet").querySelector('[data-svdk="xMin"]'), hq = $("svdSet").querySelector('[data-svdk="xMax"]');
  const ids = ["svdPrePlot", "svdScree", "svdComp", "svdScore", "svdMap", "nmfSpec", "nmfConc", "phaseConc", "nmfRecon", "nmfResid"];
  if (R.err) {
    const msg = R.err + (R.skipped.length ? ` 使えなかったもの: ${R.skipped.join(", ")}` : "");
    sum.textContent = msg; sum.style.color = "var(--warn)"; $("svdPreSum").textContent = msg; $("svdPreSum").style.color = "var(--warn)";
    $("svdKCard").innerHTML = `<div class="lbl">推定される成分の数</div><div class="sub">${esc(R.err)}</div>`;
    $("svdComps").innerHTML = ""; $("svdComps").dataset.sig = ""; $("nmfSet").innerHTML = ""; $("nmfSum").textContent = ""; $("svdPeakHint").textContent = "";
    $("svdTbl").innerHTML = ""; $("svdPeaks").innerHTML = ""; $("svdBulk").innerHTML = ""; ids.forEach(id => Plotly.purge(id));
    return null;
  }
  sum.style.color = ""; $("svdPreSum").style.color = "";
  if (lq && document.activeElement !== lq) lq.placeholder = `自動 (${sig(R.lo, 5)})`;
  if (hq && document.activeElement !== hq) hq.placeholder = `自動 (${sig(R.hi, 5)})`;
  const kind = R.curves[0].sp.kind, unit = UNIT(kind), rev = !!R.curves[0].sp.st.revx;
  const { layout } = plotBase(), font = { ...layout.font, color: "#000000", size: 13 };
  const ax = t => ({ title: { text: t }, color: "#000000", linecolor: "#000000", gridcolor: "#e3e8ec", zerolinecolor: "#9aa5ad", showline: true, mirror: true, ticks: "outside" });
  const base = { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font, margin: { l: 74, r: 18, t: 40, b: 56 } };
  const legendTop = { orientation: "h", x: 0, y: 1.02, xanchor: "left", yanchor: "bottom", bgcolor: "rgba(255,255,255,0)" };
  const xAx = { ...ax(xlabelOf(kind)), autorange: rev ? "reversed" : true };
  const yHidden = t => ({ ...ax(t), showticklabels: false, ticks: "", zeroline: false });
  // step 2: the preprocessed spectra
  const labels = R.curves.map(c => esc(specLabel(c.sp, "cond")));
  const preKeys = R.curves.map(c => String(c.sp.id)), preCol = R.curves.map(c => colorOfSpec(c.sp, all));
  const kv = (keys, vals) => Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
  drawPfig({ id: "svdPrePlot", traces: rawCurves(R.xs, R.X, preKeys, labels, preCol), labels: kv(preKeys, R.curves.map(c => specLabel(c.sp, "cond"))), colors: kv(preKeys, preCol),
    xDef: xlabelOf(kind), yDef: "強度 (前処理後、ずらして表示)", kind: "spec", rev, stack: true });
  const shifts = R.curves.filter(c => c.d).map(c => `${esc(specLabel(c.sp, "cond"))} ${c.d > 0 ? "−" : "+"}${sig(Math.abs(c.d), 3)}`);
  $("svdPreSum").innerHTML = `${R.m} スペクトル × ${R.n} 点 (${sig(R.lo, 5)}–${sig(R.hi, 5)} ${unit})。背景: ${esc(modeText(S.svd.mode))}${R.curves.some(c => c.est) ? " (フィット前のファイルは各ファイルのベースライン設定で推定)" : ""}。` +
    ` 横軸のずれ補正: ${esc(optText(SVD_ALIGN, S.svd.align))}${S.svd.align !== "none" ? (shifts.length ? ` (動かした量 [${unit}]: ${shifts.join("、")})` : " (ずれは見つかりませんでした)") : ""}。` +
    ` 強度の規格化: ${esc(optText(SVD_NORM, S.svd.norm))}。 ノイズ除去: ${esc(optText(SVD_DN, S.svd.dn))}${S.svd.dn === "sg" || S.svd.dn === "both" ? ` (窓 ${R.sgW} 点・${R.sgP} 次)` : ""}${S.svd.dn === "svd" || S.svd.dn === "both" ? ` (${R.k} 成分${S.svd.center ? " + 平均" : ""}で再構成)` : ""}。` + (R.notes.length ? ` <span class="warnline">${R.notes.map(esc).join(" ")}</span>` : "") +
    (R.skipped.length ? ` <span class="warnline">使えなかったもの: ${esc(R.skipped.join(", "))}</span>` : "");
  // step 3: SVD
  renderSvdCard(R);
  sum.textContent = (S.svd.center ? "平均スペクトルを引いて解析しています。特異値は「試料の間の変化」の大きさです。" : "平均を引いていないので、特異成分 1 はほぼ全スペクトルの平均の形です。") +
    " 類似度マップでは、近くにある点どうしが似たスペクトルです。系列に沿って点がたどる道筋から、変化の進み方 (一方向か、途中で向きが変わるか) がわかります。";
  $("svdTbl").innerHTML = `<thead><tr><th class="l">特異成分</th><th>特異値</th><th>寄与率 %</th><th>累積 %</th><th>IND</th><th>残差 RMS (この数で再構成)</th></tr></thead><tbody>` +
    R.sv.map((s, j) => `<tr class="${j < R.k ? "on" : ""}"><td class="l">${j + 1}${j + 1 === R.kInd ? ' <span class="refbadge">IND 最小</span>' : ""}</td><td>${sig(s, 5)}</td><td>${R.pct[j].toFixed(3)}</td><td>${R.cum[j].toFixed(3)}</td><td>${Number.isFinite(R.ind[j]) ? sig(R.ind[j], 3) : "—"}</td><td>${sig(R.rms[j], 3)}</td></tr>`).join("") + "</tbody>";
  const idx = R.sv.map((s, j) => j + 1), used = "#0f6b74", rest = "#b9c2c9";
  drawPfig({ id: "svdScree", traces: [{ key: "sv", x: idx, y: R.sv, mode: "lines+markers", type: "scatter", name: "特異値", line: { color: "#7d8b95", width: 1.2 },
    marker: { size: idx.map(j => (j <= R.k ? 12 : 8)), color: idx.map(j => (j <= R.k ? used : rest)), line: { color: "#ffffff", width: 1 } },
    hovertemplate: "特異成分 %{x}: %{y:.5g}<extra></extra>" }], labels: { sv: "特異値" }, colors: { sv: used },
    xDef: "特異成分の番号", yDef: "特異値", kind: "num", logY: true, legend: false,
    layout: { shapes: [{ type: "line", xref: "x", yref: "paper", x0: R.k + 0.5, x1: R.k + 0.5, y0: 0, y1: 1, line: { color: "#c4504f", width: 1.2, dash: "dot" } }],
      annotations: [{ xref: "x", yref: "paper", x: R.k + 0.5, y: 1, yanchor: "bottom", xanchor: "left", showarrow: false, text: ` ← 使う ${R.k} 成分`, font: { size: 12, color: "#c4504f" } }] } });
  const kS = Math.min(R.k, R.V.length);
  const cKeys = Array.from({ length: kS }, (_, j) => `c${j}`), cNames = Array.from({ length: kS }, (_, j) => svdCompName(j)), cCols = Array.from({ length: kS }, (_, j) => PALETTE[j % PALETTE.length]);
  drawPfig({ id: "svdComp", traces: rawCurves(R.xs, R.V.slice(0, kS), cKeys, cNames, cCols), labels: kv(cKeys, cNames), colors: kv(cKeys, cCols),
    xDef: xlabelOf(kind), yDef: "特異成分 (ずらして表示)", kind: "spec", rev, stack: true });
  const numAxis = S.axis?.kind === "num" && R.curves.every(c => ptOf(c.sp));
  const sx = R.curves.map(c => (numAxis ? +ptOf(c.sp).v : specLabel(c.sp, "cond"))), condDef = S.axis ? axisTitle() : "スペクトル";
  drawPfig({ id: "svdScore", traces: Array.from({ length: kS }, (_, j) => ({ key: cKeys[j], x: sx, y: R.scores.map(s => s[j]), mode: "lines+markers", type: "scatter", name: cNames[j],
    line: { width: 1.5, color: cCols[j] }, marker: { size: 9 }, text: R.curves.map(c => c.sp.name), hovertemplate: `${cNames[j]}<br>%{text}: %{y:.4g}<extra></extra>` })),
    labels: kv(cKeys, cNames), colors: kv(cKeys, cCols), xDef: condDef, yDef: "スコア", kind: numAxis ? "num" : "cat", cats: sx, zeroLine: true });
  // similarity map: the spectra as points in the plane of the first two SVD components, joined in series order
  const two = R.V.length >= 2, cv = R.curves.map((c, i) => (numAxis ? +ptOf(c.sp).v : i));
  drawPfig({ id: "svdMap", traces: [{ key: "map", x: R.scores.map(s => s[0]), y: two ? R.scores.map(s => s[1]) : R.scores.map(() => 0), mode: "lines+markers+text", type: "scatter", text: labels, textposition: "top center",
    name: "スペクトル", line: { color: "#b9c2c9", width: 1, dash: "dot" }, marker: { size: 12, color: cv, colorscale: "Viridis", showscale: numAxis, colorbar: numAxis ? { title: { text: esc(axisTitle()) }, thickness: 12 } : undefined, line: { color: "#ffffff", width: 1 } },
    customdata: R.curves.map(c => c.sp.name), hovertemplate: "%{customdata}<br>(%{x:.4g}, %{y:.4g})<extra></extra>" }], labels: { map: "スペクトル" }, colors: { map: "#b9c2c9" },
    xDef: `特異成分 1 のスコア (${R.pct[0].toFixed(1)} %)`, yDef: two ? `特異成分 2 のスコア (${R.pct[1].toFixed(1)} %)` : "(特異成分が 1 つだけです)", kind: "num", legend: false,
    zeroLine: true, xExtra: { zeroline: true, zerolinecolor: "#9aa5ad" } });
  // step 4: NMF
  const N = nmfModel(R);
  renderNmf(R, N);
  const cn = Array.from({ length: N.k }, (_, j) => esc(compName(j))), cc = Array.from({ length: N.k }, (_, j) => PALETTE[j % PALETTE.length]);
  const nKeys = Array.from({ length: N.k }, (_, j) => `n${j}`);
  drawPfig({ id: "nmfSpec", traces: rawCurves(R.xs, N.H, nKeys, cn, cc), labels: kv(nKeys, Array.from({ length: N.k }, (_, j) => compName(j))), colors: kv(nKeys, cc),
    xDef: xlabelOf(kind), yDef: "純粋成分 (最大 = 1、ずらして表示)", kind: "spec", rev, stack: true });
  const frac = S.svd.conc === "frac";
  drawPfig({ id: "nmfConc", traces: cn.map((nm, j) => ({ key: nKeys[j], x: sx, y: (frac ? N.frac : N.I).map(r => r[j]), mode: "lines+markers", type: "scatter", name: nm, line: { width: 1.8, color: cc[j] }, marker: { size: 9 },
    text: R.curves.map(c => c.sp.name), hovertemplate: `${nm}<br>%{text}: %{y:.4g}${frac ? " %" : ""}<extra></extra>` })),
    labels: kv(nKeys, Array.from({ length: N.k }, (_, j) => compName(j))), colors: kv(nKeys, cc), xDef: condDef, yDef: frac ? "含有率 (強度の割合 %)" : "強度 (含有量の目安)",
    kind: numAxis ? "num" : "cat", cats: sx, zeroY: true });
  // phases against the series: NMF components added up per phase (solid), and the share of assigned peak areas (dashed)
  const PC = phaseContent(R, N), showArea = S.svd.phArea !== false && PC.frac && PC.area.length;
  $("phAreaOn").checked = S.svd.phArea !== false; $("phAreaOn").disabled = !PC.frac;
  const pcT = [], pcL = {}, pcC = {}, fileNames = R.curves.map(c => c.sp.name);
  for (const s of PC.nmf) {
    pcT.push({ key: s.key, x: sx, y: s.v, mode: "lines+markers", type: "scatter", name: esc(s.label), line: { width: 2, color: s.color }, marker: { size: 10, symbol: s.symbol, color: s.color, line: { color: "#ffffff", width: 1 } },
      text: fileNames, hovertemplate: `${esc(s.label)} (NMF${s.comps.length > 1 ? `: 成分 ${s.comps.map(j => j + 1).join(" + ")}` : ""})<br>%{text}: %{y:.4g}${PC.frac ? " %" : ""}<extra></extra>` });
    pcL[s.key] = s.label; pcC[s.key] = s.color;
  }
  if (showArea) for (const s of PC.area) {
    pcT.push({ key: s.key, x: sx, y: s.v, mode: "lines+markers", type: "scatter", name: esc(s.label), line: { width: 1.6, color: s.color, dash: "dash" }, marker: { size: 9, symbol: `${s.symbol}-open`, color: s.color, line: { width: 2, color: s.color } },
      text: fileNames, hovertemplate: `${esc(s.label)}<br>%{text}: %{y:.4g} %<extra></extra>` });
    pcL[s.key] = s.label; pcC[s.key] = s.color;
  }
  drawPfig({ id: "phaseConc", traces: pcT, labels: pcL, colors: pcC, xDef: condDef, yDef: PC.frac ? "含有率 (強度の割合 %)" : "強度 (含有量の目安)", kind: numAxis ? "num" : "cat", cats: sx, zeroY: true });
  $("phaseConcNote").innerHTML = (!PC.assigned ? `<span class="warnline">④ の「相」で各成分がどの相・化合物かを選ぶと、同じ相の成分が 1 本にまとまります。</span> ` : "") +
    (PC.frac ? (PC.area.length ? "実線は NMF (同じ相の成分の含有率の合計)、破線は各ファイルで帰属したピークの面積の合計を、帰属したピーク全体に対する割合にしたものです (複数の相に帰属したピークは等分)。2 つの方法が近いほど確かな結果です。" : "⑥ でピークを相・化合物に帰属すると、ピーク面積から求めた割合も破線で重ねられます。")
      : "「含有率の表し方」が「強度」のときは、ピーク面積からの割合は描きません。") +
    " どちらも強度の割合で、重量 % とは一致しません。";
  renderRecon(R, N, { labels, preKeys, preCol, kind, rev, kv });
  $("nmfSum").innerHTML = `純粋成分 ${N.k} 個で、元のデータを残差 <b>${sig(N.lof, 3)} %</b> で再現しています (${N.iters} 回の反復)。` +
    (N.lof > 5 ? ` <span class="warnline">残差が大きめです。成分を 1 つ増やすか、前処理 (背景・ずれ補正) を見直してください。</span>` : "") +
    (N.negPct > 2 ? ` <span class="warnline">前処理後のデータに負の値が ${sig(N.negPct, 2)} % あります (背景の引きすぎなど)。NMF では 0 として扱っています。</span>` : "") +
    " 含有率 % は強度の割合で、重量 % とは一致しません。";
  // step 5: peaks against the pure components, with the phase assignment of each matched peak
  const P = svdPeakRows(R, N);
  const rc = rCrit(P.nMax);
  $("svdPeakHint").innerHTML = !P.rows.length ? "" :
    `各成分の欄の大きな数字は「<b>そのピーク位置の強度のうち、その純粋成分が占める割合</b>」(純粋成分のスペクトルと平均の含有率から計算) です。色が濃いほど、その成分のピークです。` +
    ` 小さな数字は、ピーク面積の変化とその成分の含有率の相関 r と、使ったスペクトルの数 n です (ピークが見つからないファイルやフィットしていないファイルは除いています)。` +
    (P.nMax < 5 ? ` <span class="warnline">スペクトルが ${P.nMax} 本なので、相関は参考値です。偶然でないと言うには |r| ≥ ${Number.isFinite(rc) ? rc.toFixed(3) : "—"} が必要です。帰属は割合 % を主に使ってください。</span>` : ` |r| ≥ ${rc.toFixed(2)} なら偶然とは言いにくい関係です (p &lt; 0.05)。`) +
    " チェックはそのピークの全ファイル分に付きます。";
  if (!P.rows.length) { $("svdPeaks").innerHTML = `<tbody><tr><td class="l muted-cell">ピークの表は、解析するスペクトルをフィットすると表示されます。</td></tr></tbody>`; $("svdBulk").innerHTML = ""; return { R, P, N }; }
  const comps = Array.from({ length: N.k }, (_, j) => j), shade = v => (Number.isFinite(v) ? `background:rgba(59,130,196,${(0.06 + 0.5 * Math.min(1, v / 100)).toFixed(2)})` : "");
  $("svdPeaks").innerHTML = `<thead><tr><th class="l">ピーク</th><th>ファイル数</th>${comps.map(j => `<th><span class="sw2" style="background:${PALETTE[j % PALETTE.length]}"></span>${esc(compName(j))}<br><small>割合 % / 相関 r (n)</small></th>`).join("")}<th>主な成分</th><th class="l">帰属 (このピークの全ファイル分)</th></tr></thead><tbody>` +
    P.rows.map((row, gi) => {
      const pks = groupPeaks(row.g), part = row.g.map.size < R.curves.length;
      const chips = S.phases.length ? S.phases.map(ph => {
        const n = pks.filter(p => (p.phases || []).includes(ph.id)).length;
        return `<label class="phchip"><input type="checkbox" data-grph="${gi}:${ph.id}" ${n && n === pks.length ? "checked" : ""} ${n && n < pks.length ? 'data-mixed="1"' : ""}><span class="phsw" style="color:${ph.color}">${symbolText(ph.symbol)}</span>${esc(ph.name)}</label>`;
      }).join("") : '<span class="hint">上で相・化合物を追加してください</span>';
      return `<tr><td class="l">${esc(groupLabel(row.g))}</td><td>${row.g.map.size}${part ? ' <span class="partmark" title="一部のファイルでだけ見つかったピーク">一部</span>' : ""}</td>${comps.map(j => {
          const r = row.cor[j], sig5 = Number.isFinite(row.p[j]) && row.p[j] < 0.05;
          return `<td style="${shade(row.share[j])}${j === row.top ? ";font-weight:600" : ""}">${Number.isFinite(row.share[j]) ? row.share[j].toFixed(0) + " %" : "—"}<br><small class="corr ${r < 0 ? "neg" : ""}">${Number.isFinite(r) ? `r = ${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}${sig5 ? "*" : ""} (${row.n[j]})` : "r —"}</small></td>`; }).join("")}
        <td>${row.top >= 0 ? esc(compName(row.top)) : "—"}</td><td class="l phcell">${chips}</td></tr>`;
    }).join("") + "</tbody>";
  $("svdPeaks").querySelectorAll("[data-mixed]").forEach(el => { el.indeterminate = true; });
  $("svdPeaks")._rows = P.rows;
  renderSvdBulk(P, comps);
  return { R, P, N };
}
const onSvdSetting = e => {
  const t = e.target, cfg = S.svd, all = sortedSpecs();
  if (t.hasAttribute("data-svdall")) { cfg.samples = t.checked ? null : all.map(sp => sp.id); $("svdSet").dataset.sig = ""; }
  else if (t.dataset.svdsample) {
    const cur = new Set(cfg.samples ?? all.map(sp => sp.id)), id = +t.dataset.svdsample;
    t.checked ? cur.add(id) : cur.delete(id);
    cfg.samples = all.map(sp => sp.id).filter(x => cur.has(x));
  } else if (t.dataset.svdk === "center") cfg.center = t.checked;
  else if (["mode", "align", "norm", "conc", "dn"].includes(t.dataset.svdk)) cfg[t.dataset.svdk] = t.value;
  else if (t.dataset.svdk) { const v = parseFloat(t.value); cfg[t.dataset.svdk] = Number.isFinite(v) ? v : NaN; }
  else return;
  renderSvd();
};
["svdSet", "svdPre", "svdKCard", "nmfSet"].forEach(id => $(id).addEventListener("change", onSvdSetting));
document.querySelector(".svdtoc").addEventListener("click", e => {
  const a = e.target.closest("a[href^='#']"); if (!a) return;
  e.preventDefault(); $(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("svdComps").addEventListener("change", e => {
  const t = e.target.closest("[data-svdcph]");
  if (!t) return;
  const j = +t.dataset.svdcph, a = S.svd.compPh || (S.svd.compPh = []);
  while (a.length <= j) a.push(null);
  a[j] = t.value === "" ? null : +t.value;
  while (a.length && a[a.length - 1] == null) a.pop();
  renderSvd();
});
$("phAreaOn").addEventListener("change", e => { S.svd.phArea = e.target.checked; renderSvd(); });
$("reconRaw").addEventListener("change", e => { S.svd.reconRaw = e.target.checked; renderSvd(); });
$("rcBand").addEventListener("change", e => { S.svd.rcBand = e.target.checked; renderSvd(); });
$("rcSel").addEventListener("change", e => { S.svd.rcSel = e.target.value; renderSvd(); });
$("reconTbl").addEventListener("click", e => { const tr = e.target.closest("tr[data-rcsel]"); if (!tr) return; S.svd.rcSel = S.svd.rcSel === tr.dataset.rcsel ? "all" : tr.dataset.rcsel; renderSvd(); });
$("rcKBtn").addEventListener("click", runReconK);
$("schChips").addEventListener("change", e => { const k = e.target.dataset.schg; if (k == null) return; const s = new Set(S.sch.keys); e.target.checked ? s.add(k) : s.delete(k); S.sch.keys = [...s]; schRedraw(); });
$("schLamSel").addEventListener("change", e => { S.sch.lamCustom = e.target.value === "custom"; if (e.target.value !== "custom") S.sch.lam = +e.target.value; $("schLamBox").hidden = e.target.value !== "custom"; schRedraw(); });
$("schLam").addEventListener("change", e => { const v = parseFloat(e.target.value); if (v >= 0.1 && v <= 5) S.sch.lam = v; schRedraw(); });
$("schK").addEventListener("change", e => { const v = parseFloat(e.target.value); S.sch.K = v >= 0.5 && v <= 2 ? v : 0.9; schRedraw(); });
$("schW").addEventListener("change", e => { S.sch.wtype = e.target.value; schRedraw(); });
$("schCorr").addEventListener("change", e => { S.sch.corr = e.target.value; schRedraw(); });
$("schInst").addEventListener("change", e => { const v = parseFloat(e.target.value); S.sch.inst = v >= 0 && v <= 5 ? v : NaN; schRedraw(); });
$("schY").addEventListener("click", e => { const b = e.target.closest("button[data-v]"); if (!b) return; S.sch.y = b.dataset.v; pfigOf("schPlot").yAuto = true; schRedraw(); });
if (uiPref("fmt") === "1") setTimeout(() => fmtToggle(true), 0);
$("rcPair").addEventListener("click", e => { const b = e.target.closest("button[data-v]"); if (!b) return; S.svd.rcPair = b.dataset.v; pfigOf("nmfRecon").yAuto = true; renderSvd(); });
$("rcGap").addEventListener("change", e => { const v = e.target.value.trim(); S.svd.rcGap = v === "" || !(+v >= 0) ? NaN : +v; pfigOf("nmfRecon").yAuto = true; renderSvd(); });
let svdNameTimer = 0;
$("svdComps").addEventListener("input", e => {
  const t = e.target.closest("[data-svdname]");
  if (!t) return;
  const j = +t.dataset.svdname, names = S.svd.names;
  while (names.length <= j) names.push("");
  names[j] = t.value.slice(0, 60);
  while (names.length && !names[names.length - 1]) names.pop();
  clearTimeout(svdNameTimer);
  svdNameTimer = setTimeout(renderSvd, 250); // the name boxes stay in place; plots, tables and the saved project pick the name up
});
/* ---------- step 5: how each component's (or phase's) peaks change across the spectra ---------- */
const SVD_TQ = [["area", "面積"], ["ratio", "基準ピークとの面積比"], ["rel", "面積の変化率 (最初のスペクトル = 1)"], ["c", "中心位置 (ピークの位置)"], ["dc", "中心のずれ (最初のスペクトルとの差)"]];
const svdTqLabel = q => (SVD_TQ.find(([v]) => v === q) || SVD_TQ[0])[1];
function svdTrendFig(key) { // each graph keeps its own axis / legend settings, made on first use
  const T = S.svd.tfigs || (S.svd.tfigs = {});
  if (!T[key]) T[key] = { ...trendDefaults(), key };
  return T[key];
}
// the graphs: one per component (peaks whose strongest relation is that component; those moving the other way are drawn dashed)
// or one per assigned phase (plus one for peaks not assigned yet)
function svdTrendGroups(N, P) {
  const by = S.svd.tr.by;
  if (by === "phase") {
    const out = S.phases.map(ph => ({ key: `p${ph.id}`, title: `${ph.name} のピーク`, color: ph.color,
      rows: P.rows.filter(r => groupPeaks(r.g).some(p => (p.phases || []).includes(ph.id))).map(r => ({ row: r, neg: false })) }));
    const none = P.rows.filter(r => !groupPeaks(r.g).some(p => (p.phases || []).length));
    if (none.length) out.push({ key: "p0", title: "未帰属のピーク", color: "#7d8b95", rows: none.map(r => ({ row: r, neg: false })) });
    return out;
  }
  return Array.from({ length: N.k }, (_, j) => ({ key: `c${j}`, title: `${compName(j)} のピーク`, color: PALETTE[j % PALETTE.length],
    rows: P.rows.filter(r => r.top === j).map(r => { const v = r.cor[j]; return { row: r, neg: Number.isFinite(v) && v < 0 }; }) }));
}
// one peak's values over the analysed spectra in the chosen quantity
function svdTrendPoints(row, curves, qty, numAxis) {
  const pts = curves.map(({ sp }) => {
    const p = row.g.map.get(sp.id), pt = ptOf(sp);
    const x = numAxis ? +pt.v : specLabel(sp, "cond");
    let v = null, e = 0;
    if (qty === "area" || qty === "rel") { v = p ? p.area : sp.fit ? 0 : null; e = p ? p.areaErr || 0 : 0; }
    else if (qty === "ratio") { const q = p ? qtyOf(sp, p, "ratio") : null; v = q ? q.v : sp.fit && sp.fit.peaks.some(t => t.id === sp.refId) && !p ? 0 : null; e = q ? q.e || 0 : 0; }
    else if (qty === "c" || qty === "dc") v = p ? p.c : null;
    return { x, v, e, zero: !p && v === 0, file: sp.name };
  });
  if (qty === "rel" || qty === "dc") { // relative to the first spectrum that has the peak
    const base = pts.find(o => Number.isFinite(o.v) && (qty === "dc" || o.v > 0))?.v;
    for (const o of pts) if (Number.isFinite(o.v) && Number.isFinite(base)) { o.v = qty === "rel" ? o.v / base : o.v - base; o.e = qty === "rel" ? o.e / base : 0; } else o.v = null;
  }
  return pts.filter(o => Number.isFinite(o.v));
}
function renderSvdTrends(R, P, N) {
  const bar = $("svdTrBar"), box = $("svdTrends"), tr = S.svd.tr;
  const numAxis = !!R && S.axis?.kind === "num" && R.curves.every(c => ptOf(c.sp));
  const condNote = !S.axis ? `<span class="warnline">データの条件 (横軸) がまだ決まっていないため、ファイル名で並べています。</span>`
    : R && !R.curves.every(c => ptOf(c.sp)) ? `<span class="warnline">条件の値が入っていないファイルがあるため、ラベルとして並べています。</span>` : `<span>横軸: <b>${esc(axisTitle())}</b></span>`;
  bar.innerHTML = `<label class="f">グラフの分け方<select data-svdtr="by"><option value="comp" ${tr.by === "comp" ? "selected" : ""}>純粋成分ごと (⑥の表の「主な成分」)</option>
      <option value="phase" ${tr.by === "phase" ? "selected" : ""}>帰属した相・化合物ごと</option></select></label>
    <label class="f">縦軸<select data-svdtr="qty">${SVD_TQ.map(([v, l]) => `<option value="${v}" ${tr.qty === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <label class="c"><input type="checkbox" data-svdtr="line" ${tr.line ? "checked" : ""}>点を線で結ぶ</label>
    <span class="svdtr-cond">${condNote} <button type="button" class="linkish" data-opencond>データの条件を設定・変更…</button></span>`;
  if (!R || !P || !P.rows.length) {
    box.dataset.sig = ""; box.innerHTML = `<p class="hint">${!R ? "特異値解析ができると表示されます。" : "解析するスペクトルをフィットすると表示されます。"}</p>`;
    return;
  }
  const groups = svdTrendGroups(N, P), curves = R.curves;
  if (!groups.length) { box.dataset.sig = ""; box.innerHTML = `<p class="hint">相・化合物がまだありません。⑥で追加して帰属するか、分け方を「純粋成分ごと」にしてください。</p>`; return; }
  const sigKey = tr.by + "|" + groups.map(G => `${G.key}:${G.title}:${G.rows.map(o => seriesKey(o.row.g) + (o.neg ? "-" : "")).join(".")}`).join("|") + "|" + groups.map(G => (svdTrendFig(G.key).order || []).join(".")).join("|");
  if (box.dataset.sig !== sigKey) {
    box.dataset.sig = sigKey;
    box.innerHTML = groups.map(G => {
      const f = svdTrendFig(G.key), keys = byOrder(f.order, G.rows.map(o => seriesKey(o.row.g)));
      const byK = new Map(G.rows.map(o => [seriesKey(o.row.g), o]));
      const rows = keys.map(k => { const o = byK.get(k), label = groupLabel(o.row.g) + (o.neg ? " (逆)" : "");
        return [k, label, PALETTE[P.rows.indexOf(o.row) % PALETTE.length], { value: f.names[k] || "", placeholder: label }]; });
      return `<article class="figcard" data-fig="t:${G.key}">
        <div class="fighead"><label class="f figname">グラフの名前<input type="text" data-k="title" value="${esc(f.title)}" autocomplete="off"></label>
          <span class="tcount"><span class="sw2" style="background:${G.color}"></span>${G.rows.length} 本のピーク</span>
          <div class="btns">${saveBarHTML(`svdtr-${G.key}`, G.title)}</div></div>
        <div class="plotbox figure"><div class="cplot" id="svdtr-${G.key}"></div><div class="placeholder figempty" hidden></div></div>
        <details class="ovset" ${f.open ? "open" : ""}>${settingsHTML(f, legendRows(rows, f.styles) || '<span class="hint">ピークがありません。</span>', true)}</details></article>`;
    }).join("");
    fillSaveBars(box);
  }
  const { layout } = plotBase(), showErr = $("showErr").checked && ["area", "ratio", "rel"].includes(tr.qty);
  const cats = curves.map(c => specLabel(c.sp, "cond"));
  for (const G of groups) {
    const f = svdTrendFig(G.key), card = box.querySelector(`[data-fig="t:${G.key}"]`), div = $(`svdtr-${G.key}`);
    if (!card || !div) continue;
    const q = k => card.querySelector(`[data-k="${k}"]`), warns = [], empty = card.querySelector(".figempty");
    const defTitle = `${G.title}: ${svdTqLabel(tr.qty)}`;
    q("title").placeholder = defTitle; card.querySelector(".savebar").dataset.base = f.title || defTitle;
    if (!G.rows.length) {
      div.hidden = true; empty.hidden = false; empty.textContent = "この成分が主な成分になっているピークはありません。";
      Plotly.purge(div); continue;
    }
    div.hidden = false; empty.hidden = true;
    const rank = new Map(byOrder(f.order, G.rows.map(o => seriesKey(o.row.g))).map((k, i) => [k, i + 1]));
    const traces = [];
    let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
    for (const o of G.rows) {
      const pts = svdTrendPoints(o.row, curves, tr.qty, numAxis), k = seriesKey(o.row.g), color = PALETTE[P.rows.indexOf(o.row) % PALETTE.length];
      if (!pts.length) continue;
      for (const t of pts) { const e = showErr ? t.e : 0; y0 = Math.min(y0, t.v - e); y1 = Math.max(y1, t.v + e); if (numAxis) { x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x); } }
      traces.push(styleTrace({ x: pts.map(t => t.x), y: pts.map(t => t.v), name: esc(f.names[k] || groupLabel(o.row.g) + (o.neg ? " (逆)" : "")), legendrank: rank.get(k),
        mode: tr.line ? "lines+markers" : "markers", type: "scatter", line: { color, width: 1.6, dash: o.neg ? "dash" : "solid" },
        marker: { size: 8, color, symbol: pts.map(t => (t.zero ? "circle-open" : "circle")), line: { width: pts.map(t => (t.zero ? 2 : 1)), color: pts.map(t => (t.zero ? color : "#ffffff")) } },
        error_y: { type: "data", array: pts.map(t => t.e), visible: showErr, color, thickness: 1, width: 3 },
        customdata: pts.map(t => t.file), hovertemplate: `%{customdata}<br>${esc(groupLabel(o.row.g))}: %{y:.4g}<extra></extra>` }, f, k));
    }
    if (f.xAuto && numAxis) { const nx = niceAxis(x0, x1, 8, false); if (nx) Object.assign(f, { xMin: nx.min, xMax: nx.max, xStep: nx.step }); }
    if (f.yAuto) { const ny = niceAxis(y0, y1, 6, ["area", "ratio"].includes(tr.qty)); if (ny) Object.assign(f, { yMin: ny.min, yMax: ny.max, yStep: ny.step }); }
    const xDefault = numAxis ? axisTitle() : S.axis ? axisTitle() : "スペクトル", yDefault = svdTqLabel(tr.qty);
    q("xTitle").placeholder = xDefault; q("yTitle").placeholder = yDefault;
    ["xAuto", "xMin", "xMax", "xStep"].forEach(k => { q(k).disabled = !numAxis; });
    card.querySelector(".xcat-note").hidden = numAxis;
    if (!card.contains(document.activeElement)) {
      if (document.activeElement !== q("title")) q("title").value = f.title;
      FIG_NUM.forEach(k => { if (q(k)) q(k).value = Number.isFinite(f[k]) ? f[k] : ""; });
      FIG_BOOL.forEach(k => { if (q(k)) q(k).checked = !!f[k]; });
    }
    const T = figText(f), xt = f.xTitle || xDefault, yt = f.yTitle || yDefault, warn = m => warns.push(m);
    const xaxis = numAxis ? ovAxis(xt, f.xMin, f.xMax, f.xStep, false, f.grid, warn, T, f.xTickMode)
      : { ...ovAxis(xt, NaN, NaN, NaN, false, f.grid, warn, T), type: "category", categoryorder: "array", categoryarray: cats };
    const yaxis = ovAxis(yt, f.yMin, f.yMax, f.yStep, false, f.grid, warn, T, f.yTickMode);
    if (f.xAuto && numAxis && xaxis.range) { const pad = (f.xMax - f.xMin) * 0.04; xaxis.range = [f.xMin - pad, f.xMax + pad]; }
    if (f.yAuto && yaxis.range) { const pad = (f.yMax - f.yMin) * 0.04; yaxis.range = [f.yMin - pad, f.yMax + pad]; }
    if (tr.qty === "ratio" && !traces.length) warns.push("基準ピークが設定されていないため表示できません。縦軸を「面積」にしてください。");
    const msg = card.querySelector(".figmsg"); msg.textContent = warns.join(" "); msg.classList.toggle("warn", warns.length > 0);
    Plotly.react(div, traces, { ...layout, paper_bgcolor: "#ffffff", plot_bgcolor: "#ffffff", font: { ...layout.font, size: T.fs, color: "#000000" },
      margin: T.margin, title: { text: esc(f.title || defTitle), font: { size: T.title, color: "#18222b" }, x: 0.02 },
      showlegend: f.legend, legend: legendOf(f, T), xaxis, yaxis }, PCFG);
  }
}
$("svdTrBar").addEventListener("change", e => {
  const t = e.target.closest("[data-svdtr]");
  if (!t) return;
  const k = t.dataset.svdtr;
  S.svd.tr[k] = k === "line" ? t.checked : t.value;
  if (k === "qty") Object.values(S.svd.tfigs).forEach(f => { f.yAuto = true; }); // a new quantity needs a fresh y range
  $("svdTrends").dataset.sig = "";
  renderSvd();
});
$("svdGuideBtn").addEventListener("click", () => {
  uiPref("svdguide", $("svdGuide").hidden ? "1" : "0");
  renderSvd();
});
/* step 4 bulk assignment: one rule ("peaks that move with component j, at least this strongly") → add / remove a phase on all of them */
const SVDB = { comp: 0, by: "share", minShare: 60, dir: "pos", min: 0.7, top: true, ph: null, undo: null, P: null };
// which rows a rule picks: by the component's share of the intensity at the peak (default), or by the correlation of the peak area with
// the component's content
function svdBulkTargets(P = SVDB.P) {
  if (!P) return [];
  return P.rows.filter(row => {
    if (SVDB.top && row.top !== SVDB.comp) return false;
    if (SVDB.by === "share") { const v = row.share[SVDB.comp]; return Number.isFinite(v) && v >= SVDB.minShare; }
    const v = row.cor[SVDB.comp];
    if (!Number.isFinite(v) || Math.abs(v) < SVDB.min) return false;
    return SVDB.dir === "pos" ? v > 0 : SVDB.dir === "neg" ? v < 0 : true;
  });
}
function renderSvdBulk(P, comps) {
  SVDB.P = P;
  if (SVDB.comp >= comps.length) SVDB.comp = 0;
  if (!S.phases.some(ph => ph.id === SVDB.ph)) SVDB.ph = S.phases[0]?.id ?? null;
  const box = $("svdBulk");
  if (!S.phases.length) { box.innerHTML = `<span class="hint">まとめて帰属するには、上で相・化合物を追加してください。</span>`; return; }
  const n = svdBulkTargets(P).length, opt = (v, cur, t) => `<option value="${v}" ${String(v) === String(cur) ? "selected" : ""}>${t}</option>`, share = SVDB.by === "share";
  box.innerHTML = `<b class="svdbulk-t">まとめて帰属</b>
    <label class="f">成分<select data-svdb="comp">${comps.map(j => opt(j, SVDB.comp, esc(compName(j)))).join("")}</select></label>
    <label class="f">選び方<select data-svdb="by">${opt("share", SVDB.by, "強度に占める割合で (おすすめ)")}${opt("corr", SVDB.by, "含有率との相関で")}</select></label>
    <label class="f" ${share ? "" : "hidden"}>割合<span class="inl"><input type="number" data-svdb="minShare" min="0" max="100" step="5" value="${SVDB.minShare}">% 以上</span></label>
    <label class="f" ${share ? "hidden" : ""}>動き方<select data-svdb="dir">${opt("pos", SVDB.dir, "一緒に増える (r が正)")}${opt("neg", SVDB.dir, "逆に動く (r が負)")}${opt("both", SVDB.dir, "どちらも")}</select></label>
    <label class="f" ${share ? "hidden" : ""}>相関の強さ (絶対値)<span class="inl"><input type="number" data-svdb="min" min="0" max="1" step="0.05" value="${SVDB.min}">以上</span></label>
    <label class="chk"><input type="checkbox" data-svdb="top" ${SVDB.top ? "checked" : ""}>「主な成分」がこの成分のピークだけ</label>
    <label class="f">相・化合物<select data-svdb="ph">${S.phases.map(ph => opt(ph.id, SVDB.ph, `${symbolText(ph.symbol)} ${esc(ph.name)}`)).join("")}</select></label>
    <span class="svdbulk-n">対象: <b>${n}</b> 本のピーク</span>
    <button type="button" class="primary" data-svdbact="add" ${n ? "" : "disabled"}>帰属を付ける</button>
    <button type="button" data-svdbact="del" ${n ? "" : "disabled"}>この相の帰属を外す</button>
    <button type="button" data-svdbact="undo" ${SVDB.undo ? "" : "disabled"}>元に戻す</button>
    <button type="button" class="danger" data-svdbact="reset" ${S.specs.some(sp => sp.peaks.some(p => p.phases?.length)) ? "" : "disabled"}>帰属をすべて初期化</button>`;
  svdBulkMark();
}
// light up the rows the rule picks, so it is visible before pressing
function svdBulkMark() {
  const pick = new Set(svdBulkTargets()), n = pick.size;
  const nb = $("svdBulk").querySelector(".svdbulk-n b"); if (nb) nb.textContent = n;
  $("svdBulk").querySelectorAll("[data-svdbact=add],[data-svdbact=del]").forEach(b => { b.disabled = !n; });
  $("svdPeaks").querySelectorAll("tbody tr").forEach((tr, gi) => tr.classList.toggle("bulkpick", pick.has(SVDB.P?.rows[gi])));
}
$("svdBulk").addEventListener("input", e => {
  const t = e.target.closest("[data-svdb]"); if (!t) return;
  const k = t.dataset.svdb;
  if (k === "top") SVDB.top = t.checked;
  else if (k === "min" || k === "minShare") { const v = parseFloat(t.value); if (!Number.isFinite(v)) return; SVDB[k] = Math.min(k === "min" ? 1 : 100, Math.max(0, v)); }
  else if (k === "comp" || k === "ph") SVDB[k] = +t.value;
  else SVDB[k] = t.value;
  if (k === "by") { renderSvdBulk(SVDB.P, Array.from({ length: SVDB.P?.rows[0]?.share.length || 1 }, (_, j) => j)); return; }
  svdBulkMark();
});
$("svdBulk").addEventListener("click", e => {
  const b = e.target.closest("[data-svdbact]"); if (!b || b.disabled) return;
  const act = b.dataset.svdbact;
  if (act === "reset") { // every assignment of every file goes; the list of phases stays. One step back with 元に戻す
    const snap = [];
    for (const sp of S.specs) for (const p of sp.peaks) if (p.phases?.length) snap.push([p, p.phases.slice()]);
    if (!snap.length) return;
    if (!window.confirm(`全ファイルのピーク ${snap.length} 個の帰属 (相・化合物) をすべて外します。相・化合物の一覧は残ります。\n直後なら「元に戻す」で戻せます。よろしいですか？`)) return;
    for (const [p] of snap) delete p.phases;
    SVDB.undo = { snap };
    renderSvd(); scheduleAutosave();
    toastSay(`ピーク ${snap.length} 個の帰属をすべて外しました。`); return;
  }
  if (act === "undo") { // take back only what that step changed (later edits by hand stay)
    const U = SVDB.undo; SVDB.undo = null;
    if (!U) return;
    if (U.snap) { // after a reset: put each peak's assignment back, keeping anything added since
      let n = 0, ids = new Set(S.phases.map(x => x.id));
      for (const [p, ph] of U.snap) {
        if (!S.specs.some(sp => sp.peaks.includes(p))) continue;
        const set = new Set([...(p.phases || []), ...ph.filter(id => ids.has(id))]);
        p.phases = S.phases.map(x => x.id).filter(id => set.has(id)); n++;
      }
      renderSvd(); scheduleAutosave();
      toastSay(n ? `ピーク ${n} 個の帰属を元に戻しました。` : "元に戻せるピークがありません (ピークを検出し直したため)。"); return;
    }
    let n = 0;
    for (const p of U.peaks) {
      if (!S.specs.some(sp => sp.peaks.includes(p))) continue; // the peak was re-detected since
      const set = new Set(p.phases || []);
      U.add ? set.delete(U.ph) : set.add(U.ph);
      p.phases = S.phases.map(x => x.id).filter(id => set.has(id)); n++;
    }
    renderSvd(); scheduleAutosave();
    toastSay(n ? "まとめて帰属を元に戻しました。" : "元に戻せるピークがありません (ピークを検出し直したため)。"); return;
  }
  const rows = svdBulkTargets(), ph = S.phases.find(x => x.id === SVDB.ph);
  if (!rows.length || !ph) return;
  const changed = [];
  let nPk = 0;
  for (const row of rows) for (const p of groupPeaks(row.g)) {
    const set = new Set(p.phases || []), had = set.has(ph.id);
    if (act === "add" ? had : !had) continue; // only peaks this step really changes can be taken back
    act === "add" ? set.add(ph.id) : set.delete(ph.id);
    p.phases = S.phases.map(x => x.id).filter(id => set.has(id)); changed.push(p); nPk++;
  }
  SVDB.undo = changed.length ? { peaks: changed, ph: ph.id, add: act === "add" } : null;
  renderSvd(); scheduleAutosave();
  toastSay(`${rows.length} 本のピーク (全ファイルで ${nPk} 個を変更) ${act === "add" ? `に「${ph.name}」を帰属しました` : `から「${ph.name}」を外しました`}。`);
});
$("svdPeaks").addEventListener("change", e => {
  const t = e.target.closest("[data-grph]");
  if (!t) return;
  const [gi, pid] = t.dataset.grph.split(":").map(Number), row = $("svdPeaks")._rows?.[gi];
  if (!row) return;
  for (const p of groupPeaks(row.g)) {
    const set = new Set(p.phases || []);
    t.checked ? set.add(pid) : set.delete(pid);
    p.phases = S.phases.map(ph => ph.id).filter(id => set.has(id));
  }
  renderSvd();
});

/* ---------- Excel export: everything in one workbook ---------- */
// Sheets: 概要 · one sheet per file · 比較 · 差スペクトル. Each sheet: short notes in A:B, tables with their names in row 1 and one
// kind of data per column (ready for Excel graphs). Values this app computed sit under a light-blue header, measured or entered
// values under a grey one. Whatever Excel can recompute is a formula (peak curves, fit curve, residual, areas, ratios,
// normalizations, differences; the comparison sheet points at the file sheets); column formulas are Excel shared formulas.
// Font: Yu Gothic throughout. ExcelJS loads only when a workbook is made.
const EXCELJS = { src: "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js", sri: "sha384-Pqp51FUN2/qzfxZxBCtF0stpc9ONI6MYZpVqmo8m20SoaQCzf+arZvACkLkirlPz" };
let excelP = null;
function loadExcelJS() {
  return (excelP ||= new Promise((res, rej) => {
    if (window.ExcelJS) { res(window.ExcelJS); return; }
    const s = document.createElement("script");
    Object.assign(s, { src: EXCELJS.src, integrity: EXCELJS.sri, crossOrigin: "anonymous" });
    s.onload = () => (window.ExcelJS ? res(window.ExcelJS) : rej(new Error("load")));
    s.onerror = () => { excelP = null; rej(new Error("load")); };
    document.head.appendChild(s);
  }));
}
const XL = {
  font: "游ゴシック", size: 10,
  head: "FFF2F2F2",   // header of measured / entered values
  calc: "FFDDEBF7",   // header of values calculated by this app
  line: "FFBFBFBF",
};
const xlFont = (o = {}) => ({ name: XL.font, size: XL.size, ...o });
const xlFill = argb => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const xlNum = v => (typeof v === "number" ? (Number.isFinite(v) ? v : null) : v);
// a cell value: a plain value, or { f: formula without "=", v: its value now } so Excel shows it before recalculating
const xlVal = v => (v && typeof v === "object" && "f" in v ? { formula: v.f, result: xlNum(v.v) ?? undefined } : xlNum(v));
const colL = n => { let s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const A1 = (c, r, abs) => (abs ? `$${colL(c)}$${r}` : `${colL(c)}${r}`);
const sheetRef = (ws, addr) => `'${ws.name.replace(/'/g, "''")}'!${addr}`;
const strW = s => [...String(s ?? "")].reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
// a sheet name: at most 31 characters, none of : \ / ? * [ ], unique in the workbook
function sheetName(wb, base) {
  let s = String(base).replace(/[:\\/?*[\]]/g, "_").slice(0, 31) || "Sheet";
  for (let i = 2; wb.getWorksheet(s); i++) s = `${String(base).replace(/[:\\/?*[\]]/g, "_").slice(0, 27)} (${i})`;
  return s;
}
// Every sheet has the same shape, so a graph can be made by selecting columns: row 1 holds the names, one column holds one kind
// of data, and the short notes sit in columns A:B on the left. Gridlines stay on; the only colours are the two header fills.
function xlSheet(wb, name) {
  const ws = wb.addWorksheet(sheetName(wb, name), { views: [{ state: "frozen", ySplit: 1, showGridLines: true }] });
  const W = { ws, widths: [] };
  W.width = (c, w) => { W.widths[c] = Math.max(W.widths[c] || 9, Math.min(46, w)); };
  W.head = (c, text, calc) => {
    const h = ws.getCell(1, c);
    h.value = text; h.font = xlFont({ bold: true }); h.fill = xlFill(calc ? XL.calc : XL.head);
    h.border = { bottom: { style: "thin", color: { argb: XL.line } } };
    W.width(c, strW(text) + 2);
  };
  // the notes in A:B: rows of [label, value, bold]; a label starting with ■ is a small heading. Row i lands on sheet row i + 2.
  W.info = rows => {
    W.head(1, "項目"); W.head(2, "内容");
    rows.forEach(([k, v, bold], i) => {
      const a = ws.getCell(i + 2, 1), b = ws.getCell(i + 2, 2);
      if (k != null && k !== "") { a.value = k; a.font = xlFont({ bold: bold || String(k).startsWith("■") }); W.width(1, strW(k) + 2); }
      if (v != null && v !== "") { b.value = xlVal(v); b.font = xlFont(); W.width(2, strW(typeof v === "object" ? "" : v) + 2); }
    });
  };
  // a table whose header is row 1 and whose data start on row 2, from column c0. cols = [{ h, calc, shared }]; a shared column holds
  // the same formula on every row (only the row numbers change), written once as an Excel shared formula. Returns the next free
  // column after one empty column.
  W.table = (c0, cols, rows) => {
    cols.forEach((cd, j) => { W.head(c0 + j, cd.h, cd.calc); W.width(c0 + j, 11); });
    cols.forEach((cd, j) => {
      const c = c0 + j, L = colL(c), shared = cd.shared && rows.length > 1 && rows.every(r => r[j] && typeof r[j] === "object" && "f" in r[j]);
      rows.forEach((row, i) => {
        const cell = ws.getCell(i + 2, c), v = row[j];
        if (shared) cell.value = i === 0 ? { formula: v.f, result: xlNum(v.v) ?? undefined, shareType: "shared", ref: `${L}2:${L}${rows.length + 1}` }
          : { sharedFormula: `${L}2`, result: xlNum(v.v) ?? undefined };
        else cell.value = xlVal(v);
        cell.font = xlFont();
        if (typeof v === "string") W.width(c, strW(v) + 2);
      });
    });
    return c0 + cols.length + 1;
  };
  W.finish = () => { W.widths.forEach((w, c) => { if (w) ws.getColumn(c).width = w; }); };
  return W;
}
// collects the A:B note rows and hands out the absolute address of each value cell
function xlNotes() {
  const rows = [];
  const add = (k, v, bold) => { rows.push([k, v, bold]); return `$B$${rows.length + 1}`; };
  return { rows, add, gap: () => rows.push(["", ""]) };
}
const blText = st => (st.bl === "als" ? `ALS (λ = 10^${st.lam}, p = ${st.p})` : st.bl === "linear" ? "直線 (ピークと同時にフィット)" : "なし");
const modeText = m => ({ raw: "生データ", base: "ベースライン除去後", area: "面積で規格化", height: "高さで規格化" }[m] || m);
const META_KEYS = /^(FILE_SAMPLE|FILE_COMMENT|FILE_MEMO|HW_XG_TARGET_NAME|HW_XG_WAVE_LENGTH_ALPHA1|MEAS_SCAN_SPEED|MEAS_SCAN_STEP|MEAS_SCAN_START_TIME)$|^(sample|title|date|comment)/i;
const XL_COLOR_NOTE = [["見出しが灰色", "測定値・入力値"], ["見出しが青", "アプリで計算した値"], ["「式」", "Excel の計算式 (セルを選ぶと数式バーで確認できます)"], ["「値」", "Excel の式では再現できない計算のため数値"]];
// one file: notes on the left, then the fitted peaks, then every curve point by point. Returns the addresses the comparison sheet uses.
function xlFileSheet(wb, sp) {
  const F = sp.fit, W = xlSheet(wb, `個別_${sp.name}`), u = UNIT(sp.kind), ref = F?.peaks.find(p => p.id === sp.refId);
  const out = { ws: W.ws, peaks: new Map(), r2: null }, N = xlNotes(), xh = `横軸 (${u || "x"})`;
  N.add("ファイル", sp.name);
  N.add("種類", sp.kind === "xrd" ? "XRD" : sp.kind === "ir" ? "IR" : "その他");
  N.add("解析範囲", `${sig(sp.st.xmin, 6)} – ${sig(sp.st.xmax, 6)} ${u}`);
  N.add("ベースライン", blText(sp.st));
  N.add("ピーク関数", MODEL_LABEL[sp.st.model] || sp.st.model);
  N.add("強度の符号", sp.st.invert ? "反転して解析" : "そのまま");
  N.add(axisTitle(), ptText(sp) || "(未割り当て)");
  N.add("フィット", F ? `済み (${F.iters} 回反復)` : "未フィット");
  if (F) { out.r2 = sheetRef(W.ws, N.add("決定係数 R²", F.r2).replace(/\$/g, "")); N.add("基準ピーク", ref ? peakLabel(sp, ref.id) : "なし"); }
  for (const [k, v] of Object.entries(sp.meta || {}).filter(([k, v]) => META_KEYS.test(k) && String(v).trim()).slice(0, 12)) N.add(k, String(v));
  if (!F) {
    W.info(N.rows);
    const { x, y } = working(sp.st, sp);
    W.table(4, [{ h: xh }, { h: "強度" }], Array.from(x, (v, i) => [v, y[i]]));
    W.finish(); return out;
  }
  // where everything goes: peak table from column D, the data table to its right (each needs the other's positions)
  const nP = F.peaks.length, n = F.x.length, norm = !!(ref && ref.area > 0);
  const PK = ["no", "name", "c", "ec", "w", "ew", "h", "eh", "eta", "area", "earea", "pct", "inr", "ratio", "eratio", "ref", "phase"];
  const P = Object.fromEntries(PK.map((k, i) => [k, 4 + i]));
  const pkFirst = 2, pkLast = nP + 1, pkSum = nP + 2;
  const D = {}; let dc = 4 + PK.length + 1;
  for (const k of ["x", "y", "bl", "fit", "res", "sub", ...(norm ? ["na", "nh"] : [])]) D[k] = dc++;
  const pk0 = dc, dFirst = 2, dLast = n + 1;
  const refRow = ref ? pkFirst + F.peaks.indexOf(ref) : null;
  const pr = (k, row, abs = true) => A1(P[k], row, abs);
  const KGf = "SQRT(PI()/(4*LN(2)))";
  N.gap(); N.add("■ 列の内容");
  for (const [k, v] of XL_COLOR_NOTE) N.add(k, v);
  N.add("中心・FWHM・高さ", "値: フィットで求めた値");
  N.add("η", sp.st.model === "pvoigt" ? "値: Lorentz 成分の割合 (フィット)" : `固定 (${sp.st.model === "gauss" ? "Gauss: 0" : "Lorentz: 1"})`);
  N.add("± の列", "値: 標準誤差 (面積・面積比は誤差伝播)");
  N.add("面積", "式: h×w×(η×π/2+(1−η)×√(π/(4ln2)))");
  N.add("面積 %", "式: 面積 ÷ 面積の合計 × 100");
  N.add("範囲内の面積", "式: ピーク曲線を台形公式で積分 (解析範囲)");
  N.add("基準との面積比", ref ? `式: 面積 ÷ 基準ピーク (${peakLabel(sp, ref.id)}) の面積` : "基準ピークなし");
  N.add("ベースライン", `値: ${blText(sp.st)}`);
  N.add("フィット曲線", "式: ベースライン + ピーク曲線の和");
  N.add("残差", "式: 強度 − フィット曲線");
  N.add("ベースライン除去後", "式: 強度 − ベースライン");
  if (norm) { N.add("面積で規格化", "式: ベースライン除去後 ÷ 基準ピークの面積"); N.add("高さで規格化", "式: ベースライン除去後 ÷ 基準ピークの高さ"); }
  N.add("帰属", "入力: 相・化合物 (複数は「、」区切り)");
  N.add("ピーク …", "式: 擬Voigt h·(η/(1+4u²)+(1−η)·exp(−4ln2·u²))");
  N.add("", "u = (x − c)/w。h, c, w, η はピーク表の値");
  W.info(N.rows);
  const pkCols = [{ h: "No." }, { h: "名前" }, { h: `中心 (${u})`, calc: true }, { h: "中心 ±", calc: true }, { h: `FWHM (${u})`, calc: true }, { h: "FWHM ±", calc: true },
    { h: "高さ", calc: true }, { h: "高さ ±", calc: true }, { h: "η", calc: true }, { h: "面積", calc: true }, { h: "面積 ±", calc: true }, { h: "面積 %", calc: true },
    { h: "範囲内の面積", calc: true }, { h: "基準との面積比", calc: true }, { h: "面積比 ±", calc: true }, { h: "基準" }, { h: "帰属 (相・化合物)" }];
  const dx = colL(D.x);
  const pkRows = F.peaks.map((p, k) => {
    const r = pkFirst + k, rat = ref ? ratioOf(p, ref, F) : null, col = colL(pk0 + k);
    out.peaks.set(p.id, { area: sheetRef(W.ws, pr("area", r, false)), earea: sheetRef(W.ws, pr("earea", r, false)), pct: sheetRef(W.ws, pr("pct", r, false)),
      ratio: ref ? sheetRef(W.ws, pr("ratio", r, false)) : null, eratio: ref ? sheetRef(W.ws, pr("eratio", r, false)) : null, c: sheetRef(W.ws, pr("c", r, false)) });
    return [peakNo(sp, p.id), peakName(sp, p.id), p.c, p.ec, p.w, p.ew, p.h, p.eh, p.eta,
      { f: `${pr("h", r, false)}*${pr("w", r, false)}*(${pr("eta", r, false)}*PI()/2+(1-${pr("eta", r, false)})*${KGf})`, v: p.area }, p.areaErr,
      { f: `${pr("area", r, false)}/${pr("area", pkSum)}*100`, v: 100 * p.area / F.sum },
      { f: `SUMPRODUCT(${dx}${dFirst + 1}:${dx}${dLast}-${dx}${dFirst}:${dx}${dLast - 1},${col}${dFirst + 1}:${col}${dLast}+${col}${dFirst}:${col}${dLast - 1})/2`, v: p.inRange },
      ref ? { f: `${pr("area", r, false)}/${pr("area", refRow)}`, v: rat.r } : "", rat ? rat.e : "", p.id === sp.refId ? "基準" : "", phaseNames(sp, p.id)];
  });
  pkRows.push(["合計", "", "", "", "", "", "", "", "", { f: `SUM(${pr("area", pkFirst, false)}:${pr("area", pkLast, false)})`, v: F.sum }, "",
    { f: `SUM(${pr("pct", pkFirst, false)}:${pr("pct", pkLast, false)})`, v: 100 }, "", "", "", "", ""]);
  W.table(4, pkCols, pkRows);
  const peakF = (k, row) => { // pseudo-Voigt with the parameters from the peak table
    const r = pkFirst + k, uu = `((${A1(D.x, row)}-${pr("c", r)})/${pr("w", r)})`;
    return `${pr("h", r)}*(${pr("eta", r)}/(1+4*${uu}^2)+(1-${pr("eta", r)})*EXP(-4*LN(2)*${uu}^2))`;
  };
  const dCols = [{ h: xh }, { h: sp.st.invert ? "強度 (符号反転)" : "強度" }, { h: "ベースライン", calc: true },
    { h: "フィット曲線", calc: true, shared: true }, { h: "残差", calc: true, shared: true }, { h: "ベースライン除去後", calc: true, shared: true },
    ...(norm ? [{ h: "面積で規格化", calc: true, shared: true }, { h: "高さで規格化", calc: true, shared: true }] : []),
    ...F.peaks.map(p => ({ h: `ピーク ${peakLabel(sp, p.id)}`, calc: true, shared: true }))];
  const dRows = Array.from(F.x, (x, i) => {
    const row = dFirst + i, y = A1(D.y, row), bl = A1(D.bl, row), sub = F.y[i] - F.baseline[i];
    return [x, F.y[i], F.baseline[i],
      { f: `${bl}+SUM(${A1(pk0, row)}:${A1(pk0 + nP - 1, row)})`, v: F.yfit[i] },
      { f: `${y}-${A1(D.fit, row)}`, v: F.resid[i] },
      { f: `${y}-${bl}`, v: sub },
      ...(norm ? [{ f: `${A1(D.sub, row)}/${pr("area", refRow)}`, v: sub / ref.area }, { f: `${A1(D.sub, row)}/${pr("h", refRow)}`, v: sub / ref.h }] : []),
      ...F.peaks.map((p, k) => ({ f: peakF(k, row), v: p.comp[i] }))];
  });
  W.table(D.x, dCols, dRows);
  W.finish();
  return out;
}
// the comparison: one row per file; for each matched peak its area, area % and ratio (each followed by its ±), pointing at the file sheets
function xlCompareSheet(wb, refs) {
  const { fitted, groups } = compareModel(), W = xlSheet(wb, "比較"), N = xlNotes();
  N.add("フィット済み", `${fitted.length} / ${S.specs.length} ファイル`);
  N.add("ピーク対応の許容幅 (±)", +$("gtol").value);
  N.add("横軸", S.axis ? axisTitle() : "未設定");
  N.add("共通の基準ピーク", S.gref.on ? (S.gref.mode === "pos" ? `${S.gref.name || "(名前なし)"} · ${sig(S.gref.pos, 6)} ± ${sig(S.gref.tol, 3)}` : `各ファイルの最大ピーク (${S.gref.mode === "maxArea" ? "面積" : "高さ"})`) : "なし");
  N.gap(); N.add("■ 列の内容");
  for (const [k, v] of XL_COLOR_NOTE) N.add(k, v);
  N.add("面積・面積 %・面積比", refs.size ? "式: 各ファイルのシートのピーク表を参照" : "値 (このシートだけを出力)");
  N.add("ピークの列", "中心位置で対応づけた同じピーク");
  N.add("0", "そのファイルで検出されなかったピーク");
  N.add("右の表", "全ピークの一覧 (1 行 1 ピーク)");
  if (S.sch.keys.length) N.add("いちばん右の表", `結晶子サイズ (シェラーの式 D = Kλ / (β cos θ)、K = ${S.sch.K}、λ = ${S.sch.lam} Å)`);
  W.info(N.rows);
  if (!fitted.length) { W.finish(); return; }
  const link = (addr, v) => (addr ? { f: addr, v } : v);
  const QS = [["area", "面積", "area", "earea"], ["pct", "面積 %", "pct", null], ["ratio", "面積比", "ratio", "eratio"]];
  const cols = [{ h: "ファイル" }, { h: axisTitle() }, { h: "R²", calc: true }, { h: "基準ピーク位置", calc: true },
    ...QS.flatMap(([, lab]) => groups.flatMap(g => [{ h: `${lab} ${groupLabel(g)}`, calc: true }, { h: `${lab} ± ${groupLabel(g)}`, calc: true }]))];
  const rows = fitted.map(sp => {
    const R = refs.get(sp.id), ref = sp.fit.peaks.find(p => p.id === sp.refId);
    return [sp.name, ptOf(sp) && S.axis?.kind === "num" ? +ptOf(sp).v : ptText(sp), link(R?.r2, sp.fit.r2), ref ? link(R?.peaks.get(ref.id)?.c, ref.c) : "",
      ...QS.flatMap(([qty, , key, ekey]) => groups.flatMap(g => {
        const p = g.map.get(sp.id), q = p ? qtyOf(sp, p, qty) : { v: 0, e: 0 };
        if (!q) return ["", ""];
        if (!p) return [0, 0];
        const a = R?.peaks.get(p.id);
        return [link(a?.[key], q.v), ekey ? link(a?.[ekey], q.e) : q.e];
      }))];
  });
  const next = W.table(4, cols, rows);
  const lcols = [{ h: "ファイル" }, { h: axisTitle() }, { h: "ピーク列 (平均中心)", calc: true }, { h: "名前" }, { h: "中心", calc: true }, { h: "FWHM", calc: true },
    { h: "η", calc: true }, { h: "面積", calc: true }, { h: "面積 ±", calc: true }, { h: "面積 %", calc: true }, { h: "基準との面積比", calc: true }, { h: "面積比 ±", calc: true }, { h: "基準" }, { h: "帰属 (相・化合物)" }];
  const lrows = [];
  for (const sp of fitted) {
    const F = sp.fit, ref = F.peaks.find(p => p.id === sp.refId), R = refs.get(sp.id);
    for (const p of [...F.peaks].sort((a, b) => a.c - b.c)) {
      const g = groups.find(gr => gr.map.get(sp.id) === p), r = ref ? ratioOf(p, ref, F) : null, a = R?.peaks.get(p.id);
      lrows.push([sp.name, ptText(sp), g ? g.mean : "", peakName(sp, p.id), link(a?.c, p.c), p.w, p.eta, link(a?.area, p.area), link(a?.earea, p.areaErr),
        link(a?.pct, 100 * p.area / F.sum), r ? link(a?.ratio, r.r) : "", r ? link(a?.eratio, r.e) : "", p.id === sp.refId ? "基準" : "", phaseNames(sp, p.id)]);
    }
  }
  const after = W.table(next, lcols, lrows);
  { // crystallite sizes of the chosen peaks
    const { rows: sr } = schRows(groups, fitted), C = S.sch;
    if (sr.length) W.table(after, [{ h: "ファイル" }, { h: axisTitle() }, { h: "ピーク列" }, { h: "2θ (°)", calc: true }, { h: `β 観測 (°, ${C.wtype === "int" ? "積分幅" : "FWHM"})`, calc: true }, { h: "β 観測 ±", calc: true },
      { h: `β 補正後 (°, 装置 ${Number.isFinite(C.inst) ? C.inst : 0}°, ${C.corr === "gauss" ? "二乗で引く" : "そのまま引く"})`, calc: true }, { h: `結晶子サイズ D (nm, K=${C.K}, λ=${C.lam} Å)`, calc: true }, { h: "D ± (nm)", calc: true }, { h: "備考" }],
      sr.map(r => [r.sp.name, ptText(r.sp), groupLabel(r.g), r.tt, r.bo, Number.isFinite(r.ebo) ? r.ebo : "", Number.isFinite(r.b) ? r.b : "", Number.isFinite(r.D) ? r.D : "", Number.isFinite(r.eD) ? r.eD : "", r.note]));
  }
  W.finish();
}
// the differences: definitions and coefficient cells on the left, then each difference (in every y scale a difference graph uses)
// as its own block of columns: x, A, the interpolated spectra, and the difference as a formula of them and the coefficient cells
function xlDiffSheet(wb) {
  const W = xlSheet(wb, "差スペクトル"), N = xlNotes(), modes = [...new Set(["raw", ...S.dfigs.map(f => f.mode)])];
  N.add("差スペクトル", "式: A − α×B − β×C − … − c");
  N.add("引く成分", "値: A の横軸の点に直線補間");
  N.add("係数 (残差最小)", "値: 指定範囲で差の二乗和が最小 (最小二乗法)");
  for (const [k, v] of XL_COLOR_NOTE.slice(0, 2)) N.add(k, v);
  const blocks = [];
  for (const d of S.diffs) {
    const terms = termsOf(d), A = specById(d.a), name = diffName(d);
    const formula = `${A?.name ?? "?"}${terms.map((t, j) => ` − ${coefName(j)}×${specById(t.b)?.name ?? "?"}`).join("")}${d.auto && d.offset ? " − c" : ""}`;
    for (const mode of modes) {
      const c = diffCurve(d, mode);
      N.gap(); N.add(`■ ${name} [${modeText(mode)}]`);
      N.add("式", formula);
      N.add("係数の決め方", d.auto ? `残差最小 (${fmtRanges(parseRanges(d.ranges))})` : "手入力");
      if (c.err) { N.add("状態", c.err); continue; }
      if (c.opt) N.add("範囲内の残差 RMS", c.opt.rms);
      const coef = [...terms.map((t, j) => N.add(`係数 ${coefName(j)} (${specById(t.b)?.name ?? "?"})`, c.ks[j])), N.add("一定のずれ c", c.c || 0)];
      blocks.push({ mode, c, name, terms, A, coef });
    }
  }
  W.info(N.rows);
  let col = 4;
  for (const { mode, c, name, terms, A, coef } of blocks) {
    const ybs = terms.map(t => { const cb = curveOf(specById(t.b), mode); return interpAt(cb.x, cb.y, c.x); });
    const ca = curveOf(A, mode), ya = interpAt(ca.x, ca.y, c.x), tag = mode === "raw" ? "" : ` [${modeText(mode)}]`;
    const cols = [{ h: `横軸 (${UNIT(A.kind) || "x"})${tag}` }, { h: `A: ${A.name}${tag}`, calc: mode !== "raw" },
      ...terms.map((t, j) => ({ h: `${coefName(j)}: ${specById(t.b).name}${tag}`, calc: true })), { h: `${name}${tag}`, calc: true, shared: true }];
    const rows = Array.from(c.x, (x, i) => {
      const row = 2 + i;
      const f = `${A1(col + 1, row)}${terms.map((t, j) => `-${coef[j]}*${A1(col + 2 + j, row)}`).join("")}-${coef[terms.length]}`;
      return [x, ya[i], ...ybs.map(yb => yb[i]), { f, v: c.y[i] }];
    });
    col = W.table(col, cols, rows);
  }
  W.finish();
}
function xlSummarySheet(W, made) { // written last (it lists the other sheets), but created first so it is the first tab
  const N = xlNotes();
  N.add("Peak Analyzer 解析結果", "", true);
  N.add("プロジェクト", PROJ.name || defaultProjName()); N.add("出力日時", fmtDate(new Date()));
  N.add("ファイル数", S.specs.length); N.add("フィット済み", S.specs.filter(s => s.fit).length); N.add("差スペクトル", S.diffs.length);
  N.gap(); N.add("■ 表の見方");
  N.add("1 行目", "データ名 (グラフにするときは列ごと選択)");
  for (const [k, v] of XL_COLOR_NOTE) N.add(k, v);
  N.gap(); N.add("■ シート");
  for (const [s, what] of made) N.add(s, what);
  if (S.phases.length) {
    N.gap(); N.add("■ 相・化合物");
    for (const ph of S.phases) N.add(ph.name, `記号 ${symbolText(ph.symbol)}、色 ${ph.color}、帰属したピーク ${S.specs.reduce((n, sp) => n + sp.peaks.filter(p => (p.phases || []).includes(ph.id)).length, 0)} 本`);
  }
  W.info(N.rows);
  W.table(4, [{ h: "ファイル" }, { h: "種類" }, { h: "解析範囲" }, { h: "ベースライン" }, { h: "ピーク関数" }, { h: "ピーク数" }, { h: "R²", calc: true }, { h: "基準ピーク" }],
    sortedSpecs().map(sp => [sp.name, sp.kind.toUpperCase(), `${sig(sp.st.xmin, 6)} – ${sig(sp.st.xmax, 6)} ${UNIT(sp.kind)}`, blText(sp.st),
      MODEL_LABEL[sp.st.model] || sp.st.model, sp.peaks.length, sp.fit ? sp.fit.r2 : "未フィット", sp.refId != null ? peakLabel(sp, sp.refId) : "なし"]));
  W.finish();
}
// the multivariate analysis: settings on the left; then the preprocessed spectra, the singular values, the SVD scores, the pure (NMF)
// component spectra, the contents, and the peaks against the pure components with their assignments
function xlSvdSheet(wb, R) {
  const W = xlSheet(wb, "特異値解析"), N = xlNotes(), M = nmfModel(R), P = svdPeakRows(R, M), u = UNIT(R.curves[0].sp.kind) || "x";
  N.add("解析したスペクトル", `${R.m} 個`);
  N.add("範囲", `${sig(R.lo, 6)} – ${sig(R.hi, 6)} ${UNIT(R.curves[0].sp.kind)} (${R.n} 点)`);
  N.add("■ 前処理");
  N.add("背景 (縦軸の値)", modeText(S.svd.mode) + (R.curves.some(c => c.est) ? " (フィット前のファイルは各ファイルのベースライン設定で推定)" : ""));
  N.add("横軸のずれ補正", optText(SVD_ALIGN, S.svd.align) + (S.svd.align !== "none" ? ` (最大 ${sig(R.maxS, 3)})` : ""));
  N.add("強度の規格化", optText(SVD_NORM, S.svd.norm));
  N.add("ノイズ除去", optText(SVD_DN, S.svd.dn) + (S.svd.dn === "sg" || S.svd.dn === "both" ? ` (Savitzky–Golay 窓 ${R.sgW} 点・${R.sgP} 次)` : "") + (S.svd.dn === "svd" || S.svd.dn === "both" ? ` (${R.k} 成分${S.svd.center ? " + 平均" : ""}で再構成)` : ""));
  N.add("ノイズの大きさ (推定)", `${sig(R.noise0, 3)} → ${sig(R.noise1, 3)}`);
  N.add("■ SVD");
  N.add("平均を引く", S.svd.center ? "する" : "しない");
  N.add("推定成分数 (IND 法)", R.kInd);
  N.add("推定成分数 (累積 99 %)", R.k99);
  N.add("使った成分数", R.k);
  N.add("■ NMF");
  N.add("純粋成分の数", M.k);
  N.add("再現の残差 %", +M.lof.toPrecision(4));
  for (let j = 0; j < M.k; j++) if (compCustom(j)) N.add(`成分 ${j + 1} の名前`, compName(j));
  if (R.skipped.length) N.add("使えなかったもの", R.skipped.join(", "));
  if (R.notes.length) N.add("注意", R.notes.join(" "));
  N.gap(); N.add("■ 列の内容");
  for (const [k, v] of XL_COLOR_NOTE.slice(0, 2)) N.add(k, v);
  N.add("すべて", "値: 多変量解析の結果 (Excel の式では再現できないため数値)");
  N.add("前処理後", "背景・ずれ補正・規格化をしたあと、共通の横軸に直線補間した値");
  N.add("ずれ", "各スペクトルの横軸から引いた量");
  N.add("SVD", "M (スペクトル × 測定点) = U・Σ・Vᵀ。スコア = U × 特異値");
  N.add("IND", "Malinowski の指標関数 (平均を引いたときは自由度を 1 減らす)。最小の数が成分数の目安");
  N.add("NMF", "X ≈ W・H (W, H ≥ 0)。H = 純粋成分のスペクトル (最大 = 1)、W = 含有量");
  N.add("再構成", "W・H (含有量 × 純粋成分のスペクトル) で作り直したスペクトル。前処理後の単位");
  N.add("実測 − 再構成", "前処理後 (ノイズ除去の前) の実測から再構成を引いた差スペクトル。RMS % は実測の RMS に対する割合");
  N.add("含有率 %", "W × 純粋成分の面積 の、成分間での割合。強度の割合で、重量 % とは一致しない");
  N.add("割合 % (ピーク表)", "そのピーク位置の強度のうち、各純粋成分が占める割合 (平均の含有量で計算)");
  N.add("相関 r と n", "ピーク面積と含有量の相関係数と、使ったスペクトルの数 (ピークのないファイルは除く)");
  N.add("p 値", "相関が偶然である確率の目安 (t 検定、自由度 n − 2)");
  W.info(N.rows);
  let col = W.table(4, [{ h: "スペクトル" }, { h: axisTitle() }, { h: `ずれ (${u})`, calc: true }, { h: "規格化で割った値", calc: true }],
    R.curves.map((c, i) => [c.sp.name, ptOf(c.sp) && S.axis?.kind === "num" ? +ptOf(c.sp).v : ptText(c.sp), c.d || 0, R.nf[i]]));
  col = W.table(col, [{ h: `横軸 (${u})` }, ...R.curves.map(c => ({ h: `前処理後 ${c.sp.name}`, calc: true }))],
    Array.from(R.xs, (x, t) => [x, ...R.X.map(r => r[t])]));
  col = W.table(col, [{ h: "特異成分" }, { h: "特異値", calc: true }, { h: "寄与率 %", calc: true }, { h: "累積 %", calc: true }, { h: "IND", calc: true }, { h: "残差 RMS", calc: true }],
    R.sv.map((s, j) => [j + 1, s, R.pct[j], R.cum[j], Number.isFinite(R.ind[j]) ? R.ind[j] : "", R.rms[j]]));
  const kS = Math.min(R.k, R.V.length);
  col = W.table(col, [{ h: "スペクトル" }, { h: axisTitle() }, ...Array.from({ length: kS }, (_, j) => ({ h: `スコア ${svdCompName(j)}`, calc: true }))],
    R.curves.map((c, i) => [c.sp.name, ptOf(c.sp) && S.axis?.kind === "num" ? +ptOf(c.sp).v : ptText(c.sp), ...R.scores[i].slice(0, kS)]));
  col = W.table(col, [{ h: `横軸 (${u})` }, ...Array.from({ length: kS }, (_, j) => ({ h: svdCompName(j), calc: true })), ...Array.from({ length: M.k }, (_, j) => ({ h: `純粋成分 ${compName(j)}`, calc: true }))],
    Array.from(R.xs, (x, t) => [x, ...R.V.slice(0, kS).map(v => v[t]), ...M.H.map(h => h[t])]));
  { const RC = nmfRecon(R, M, false);
    col = W.table(col, [{ h: `横軸 (${u})` }, ...R.curves.map(c => ({ h: `再構成 ${c.sp.name}`, calc: true })), ...R.curves.map(c => ({ h: `実測 − 再構成 ${c.sp.name}`, calc: true }))],
      Array.from(R.xs, (x, t) => [x, ...RC.rec.map(r => r[t]), ...RC.res.map(r => r[t])]));
    const RS = reconStats(R, M, false);
    col = W.table(col, [{ h: "スペクトル" }, { h: "差の RMS %", calc: true }, { h: "差の最大 %", calc: true }, { h: "ノイズ σ", calc: true }, { h: "差の RMS ÷ σ", calc: true }, { h: "差の最大 ÷ σ", calc: true }, { h: `差が最大の位置 (${u})`, calc: true }, { h: "判定" }],
      R.curves.map((c, i) => { const s = RS.stat[i]; return [c.sp.name, s.rmsPct, s.maxPct, s.sigma, Number.isFinite(s.rmsSig) ? s.rmsSig : "", Number.isFinite(s.maxSig) ? s.maxSig : "", s.maxAt, rcGrade(s.rmsSig).t]; })); }
  col = W.table(col, [{ h: "スペクトル" }, { h: axisTitle() }, ...Array.from({ length: M.k }, (_, j) => ({ h: `含有率 % ${compName(j)}`, calc: true })), ...Array.from({ length: M.k }, (_, j) => ({ h: `強度 ${compName(j)}`, calc: true }))],
    R.curves.map((c, i) => [c.sp.name, ptOf(c.sp) && S.axis?.kind === "num" ? +ptOf(c.sp).v : ptText(c.sp), ...Array.from(M.frac[i]), ...Array.from(M.I[i])]));
  { // phases: NMF components added up per phase, and the share of assigned peak areas
    const PC = phaseContent(R, M), un = PC.frac ? " %" : "";
    col = W.table(col, [{ h: "スペクトル" }, { h: axisTitle() }, ...PC.nmf.map(s => ({ h: `${s.ph ? `相 ${s.label}` : s.label} (NMF${s.comps.length > 1 ? ` 成分 ${s.comps.map(j => j + 1).join("+")} の合計` : ""})${un}`, calc: true })),
      ...PC.area.map(s => ({ h: `${s.label} %`, calc: true }))],
      R.curves.map((c, i) => [c.sp.name, ptOf(c.sp) && S.axis?.kind === "num" ? +ptOf(c.sp).v : ptText(c.sp), ...PC.nmf.map(s => (Number.isFinite(s.v[i]) ? s.v[i] : "")), ...PC.area.map(s => (Number.isFinite(s.v[i]) ? s.v[i] : ""))]));
  }
  const num = v => (Number.isFinite(v) ? v : "");
  if (P.rows.length) W.table(col, [{ h: "ピーク" }, { h: "平均中心", calc: true }, { h: "ファイル数" },
      ...Array.from({ length: M.k }, (_, j) => [{ h: `割合 % ${compName(j)}`, calc: true }, { h: `相関 r ${compName(j)}`, calc: true }, { h: `n ${compName(j)}`, calc: true }, { h: `p ${compName(j)}`, calc: true }]).flat(),
      { h: "主な成分", calc: true }, { h: "帰属 (相・化合物)" }],
    P.rows.map(row => {
      const names = [...new Set(groupPeaks(row.g).flatMap(p => (p.phases || []).map(id => phaseById(id)?.name).filter(Boolean)))].join("、");
      return [groupLabel(row.g), row.g.mean, row.g.map.size, ...Array.from({ length: M.k }, (_, j) => [num(row.share[j]), num(row.cor[j]), row.n[j], num(row.p[j])]).flat(), row.top >= 0 ? compName(row.top) : "", names];
    }));
  W.finish();
}
// scope: "all" (every sheet), "one" (the open file), "cmp" (comparison), "diff" (differences), "svd" (singular value analysis)
async function exportExcel(scope = "all", btn = $("xlsxBtn")) {
  if (!S.specs.length) { toastSay("出力するデータがありません。"); return; }
  const sp = activeSpec(), clean = s => String(s).replace(/[\\/:*?"<>|]+/g, "_");
  if (scope === "diff" && !S.diffs.length) { toastSay("差スペクトルがありません。先に「＋ 差スペクトルを追加」で作ってください。"); return; }
  if (scope === "cmp" && !S.specs.some(s => s.fit)) { toastSay("フィット済みのファイルがありません。"); return; }
  let svd = null;
  if (scope === "svd" || scope === "all") {
    svd = svdModel();
    if (svd.err) { if (scope === "svd") { toastSay(`特異値解析: ${svd.err}`); return; } svd = null; }
  }
  const btns = [...document.querySelectorAll("[data-xlsx]")], label = btn.textContent;
  btns.forEach(b => { b.disabled = true; }); btn.textContent = "Excel 作成中…";
  const base = clean(PROJ.name || defaultProjName());
  const fname = { all: `${base}_解析結果`, one: `${clean(sp?.name.replace(/\.[^.]+$/, "") || "ファイル")}_解析`, cmp: `${base}_比較`, diff: `${base}_差スペクトル`, svd: `${base}_特異値解析` }[scope];
  try {
    await saveFile(`${fname}.xlsx`, async () => {
      toastSay("Excel ファイルを作っています… 「保存しました」と出るまでファイルを開かないでください。");
      await new Promise(r => setTimeout(r, 30));
      const ExcelJS = await loadExcelJS();
      const wb = new ExcelJS.Workbook();
      wb.creator = "Peak Analyzer"; wb.created = new Date();
      wb.calcProperties.fullCalcOnLoad = true; // Excel recalculates every formula when the file is opened
      if (scope === "one") xlFileSheet(wb, sp);
      else if (scope === "cmp") xlCompareSheet(wb, new Map()); // on its own: the values themselves (there are no file sheets to point at)
      else if (scope === "diff") xlDiffSheet(wb);
      else if (scope === "svd") xlSvdSheet(wb, svd);
      else {
        const summary = xlSheet(wb, "概要"), refs = new Map();
        const made = [["概要", "このシート"]];
        for (const s of sortedSpecs()) { refs.set(s.id, xlFileSheet(wb, s)); made.push([wb.worksheets.at(-1).name, "条件・ピーク表・全データ点"]); }
        xlCompareSheet(wb, refs); made.push(["比較", "ファイルごとの面積・面積 %・面積比"]);
        if (S.diffs.length) { xlDiffSheet(wb); made.push(["差スペクトル", "係数と差スペクトルのデータ"]); }
        if (svd) { xlSvdSheet(wb, svd); made.push(["特異値解析", "特異値・成分スペクトル・スコア・ピークとの関係"]); }
        xlSummarySheet(summary, made);
      }
      return new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    }, "Excel で開けます。", toastSay);
  } catch (e) {
    toastSay(e?.message === "load" ? "Excel 出力用の部品を読み込めませんでした。ネットワーク接続を確認してください。" : "Excel ファイルを作れませんでした。");
  } finally { btns.forEach(b => { b.disabled = false; }); btn.textContent = label; }
}
document.querySelectorAll("[data-xlsx]").forEach(b => b.addEventListener("click", () => exportExcel(b.dataset.xlsx, b)));

/* ---------- projects: whole-workspace snapshot ---------- */
const PROJ_APP = "peak-integrator", PROJ_V = 1;
function snapshotProject() {
  return { app: PROJ_APP, v: PROJ_V, savedAt: new Date().toISOString(),
    view: S.view, activeId: S.activeId, axis: S.axis, sel: [...S.sel], lineKeys: [...S.lineKeys], figs: S.figs, trendFig: S.trendFig, layout: S.cmpLayout, gref: S.gref,
    diffs: S.diffs, dfigs: S.dfigs, diffLayout: S.diffLayout, phases: S.phases, showPhase: S.showPhase, svd: S.svd, sfigs: S.sfigs, pfigs: S.pfigs, sch: S.sch,
    ui: { gtol: $("gtol").value, ctol: $("ctol").value, bRefTol: $("bRefTol").value, qty: $("qty").value, showErr: $("showErr").checked },
    specs: S.specs.map(sp => ({ id: sp.id, name: sp.name, kind: sp.kind, meta: sp.meta, colNames: sp.colNames,
      cols: sp.cols.map(c => Array.from(c, v => (Number.isFinite(v) ? v : null))), ycol: sp.ycol, pt: sp.pt, st: sp.st,
      peaks: sp.peaks.map(p => ({ id: p.id, c: p.c, h: p.h, w: p.w, eta: p.eta, name: p.name || "", ...(p.phases?.length ? { phases: p.phases } : {}) })), refId: sp.refId, fitted: !!sp.fit,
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
    f.styles = reviveStyles(o.styles);
    f.stack = Array.isArray(o.stack) ? o.stack.map(String) : [];
    f.gaps = Object.fromEntries(Object.entries(o.gaps && typeof o.gaps === "object" ? o.gaps : {}).filter(([, v]) => Number.isFinite(v)));
    f.gap = numOr(o.gap);
    f.refLabel = typeof o.refLabel === "string" ? o.refLabel : "";
    if (!REF_STYLES.some(([v]) => v === f.refStyle)) f.refStyle = "all";
    if (!MODE_OPTS.some(([v]) => v === f.mode)) f.mode = "raw";
    if (!LEGEND_POS.some(([v]) => v === f.legendPos)) f.legendPos = "right";
    if (!LEGEND_BY.some(([v]) => v === f.legendBy)) f.legendBy = "cond";
    reviveSlide(f);
    ["xTickMode", "yTickMode"].forEach(k => { if (f[k] !== "round") f[k] = "start"; });
    if (!X_DIRS.some(([v]) => v === f.xDir)) f.xDir = "auto";
    if (!["clear", "manual"].includes(f.gapMode)) f.gapMode = Number.isFinite(f.gap) ? "manual" : "auto"; // older files: a typed spacing meant "manual"
    return f;
  };
  S.figs = figs.map((o, i) => ({ ...revive(o, i, figDefaults), samples: Array.isArray(o.samples) ? o.samples : null }));
  S.nextFigId = maxOf(S.figs, f => f.id) + 1;
  $("figList").dataset.sig = "";
  // spectrum figures with phase marks at the end of the SVD page
  const sfs = Array.isArray(P.sfigs) && P.sfigs.length ? P.sfigs : [{ id: 1 }];
  S.sfigs = sfs.map((o, i) => ({ ...revive(o, i, figDefaults), samples: Array.isArray(o.samples) ? o.samples : null }));
  S.nextSfigId = maxOf(S.sfigs, f => f.id) + 1;
  $("sfList").dataset.sig = "";
  // difference spectra and their graphs
  S.diffs = (Array.isArray(P.diffs) ? P.diffs : []).filter(d => d && Number.isFinite(+d.id))
    .map(d => ({ id: +d.id, a: +d.a, b: +d.b, k: Number.isFinite(+d.k) && d.k !== null && d.k !== "" ? +d.k : 1, name: typeof d.name === "string" ? d.name : "",
      auto: !!d.auto, ranges: typeof d.ranges === "string" ? d.ranges : "", offset: !!d.offset,
      // subtracted spectra: earlier versions had one (b, k)
      terms: (Array.isArray(d.terms) && d.terms.length ? d.terms : [{ b: d.b, k: d.k }]).map(t => ({ b: +t.b, k: Number.isFinite(+t.k) && t.k !== null && t.k !== "" ? +t.k : 1 })) }));
  S.nextDiffId = maxOf(S.diffs, d => d.id) + 1;
  const dfs = Array.isArray(P.dfigs) && P.dfigs.length ? P.dfigs : [{ id: 1, open: true }];
  const ids = v => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : []);
  S.dfigs = dfs.map((o, i) => ({ ...revive(o, i, dfigDefaults), allDiffs: o.allDiffs !== false, diffIds: ids(o.diffIds), specIds: ids(o.specIds), zero: o.zero !== false, showOpt: o.showOpt !== false }));
  S.nextDfigId = maxOf(S.dfigs, f => f.id) + 1;
  S.diffLayout = { cols: P.diffLayout?.cols === 2 ? 2 : 1 };
  $("dfList").dataset.sig = ""; $("diffTable").dataset.sig = "";
  const ui = P.ui || {};
  ["gtol", "ctol", "bRefTol"].forEach(id => { if (ui[id] != null) $(id).value = ui[id]; });
  if (["0.15", "0.2", "8"].includes(String(ui.gtol))) $("gtol").value = 0.5; // earlier default tolerances become the current default
  if (ui.qty) $("qty").value = ui.qty;
  S.trendFig = reviveTrend(P.trendFig);
  $("trendSet").dataset.sig = "";
  const g = P.gref || {};
  S.gref = { on: !!g.on, mode: ["maxArea", "maxHeight"].includes(g.mode) ? g.mode : "pos", pos: numOr(g.pos), tol: Number.isFinite(+g.tol) && +g.tol > 0 ? +g.tol : 0.3, name: g.name || "", add: g.add !== false };
  if (S.gref.on) { $("bRefPos").value = S.gref.pos; $("bRefTol").value = S.gref.tol; $("bRefName").value = S.gref.name; $("bRefAdd").checked = S.gref.add; }
  S.cmpLayout = { show: ["both", "trend", "spectra"].includes(P.layout?.show) ? P.layout.show : "both", cols: P.layout?.cols === 2 ? 2 : 1 };
  $("showErr").checked = ui.showErr !== false;
  S.activeId = S.specs.some(s => s.id === P.activeId) ? P.activeId : S.specs[0]?.id ?? null;
  // phases / compounds, peak assignments (kept in the peaks) and the SVD settings
  S.phases = (Array.isArray(P.phases) ? P.phases : []).filter(p => p && Number.isFinite(+p.id)).map((p, i) => ({ id: +p.id, name: String(p.name || `相 ${i + 1}`),
    color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : PHASE_COLORS[i % PHASE_COLORS.length], symbol: PHASE_SYMBOLS.some(([v]) => v === p.symbol) ? p.symbol : PHASE_SYMBOLS[i % PHASE_SYMBOLS.length][0] }));
  S.nextPhaseId = maxOf(S.phases, p => p.id) + 1;
  const phIds = new Set(S.phases.map(p => p.id));
  for (const sp of S.specs) for (const p of sp.peaks) { p.phases = (Array.isArray(p.phases) ? p.phases.map(Number) : []).filter(id => phIds.has(id)); if (!p.phases.length) delete p.phases; }
  S.showPhase = P.showPhase !== false;
  S.pfigs = Object.fromEntries(Object.entries(P.pfigs && typeof P.pfigs === "object" ? P.pfigs : {}).map(([k, v]) => [k, revivePfig(v)]));
  S.sch = reviveSch(P.sch);
  document.querySelectorAll(".pfset").forEach(el => { el.dataset.sig = ""; });
  const sv = P.svd || {};
  SVDB.undo = null;
  S.svd = { ...svdDefaults(), samples: Array.isArray(sv.samples) ? ids(sv.samples) : null, mode: MODE_OPTS.some(([v]) => v === sv.mode) ? sv.mode : "base",
    xMin: numOr(sv.xMin), xMax: numOr(sv.xMax), center: sv.center == null ? true : !!sv.center, k: numOr(sv.k), kn: numOr(sv.kn), maxShift: numOr(sv.maxShift),
    align: SVD_ALIGN.some(([v]) => v === sv.align) ? sv.align : "none", norm: SVD_NORM.some(([v]) => v === sv.norm) ? sv.norm : "none", conc: sv.conc === "abs" ? "abs" : "frac",
    dn: SVD_DN.some(([v]) => v === sv.dn) ? sv.dn : "none", sgW: sv.sgW != null && Number.isFinite(+sv.sgW) && +sv.sgW >= 3 ? Math.min(201, Math.round(+sv.sgW)) | 1 : NaN, sgP: +sv.sgP === 3 ? 3 : 2,
    names: Array.isArray(sv.names) ? sv.names.slice(0, 60).map(s => (typeof s === "string" ? s.slice(0, 60) : "")) : [],
    compPh: Array.isArray(sv.compPh) ? sv.compPh.slice(0, 60).map(v => (v === null || v === "" || !Number.isFinite(+v) ? null : +v)) : [], phArea: sv.phArea !== false, reconRaw: sv.reconRaw === true, rcSel: typeof sv.rcSel === "string" ? sv.rcSel : "all", rcBand: sv.rcBand !== false, rcPair: sv.rcPair === "shift" ? "shift" : "overlay", rcGap: Number.isFinite(+sv.rcGap) && sv.rcGap !== null && sv.rcGap !== "" && +sv.rcGap >= 0 ? +sv.rcGap : NaN,
    tr: { by: sv.tr?.by === "phase" ? "phase" : "comp", qty: SVD_TQ.some(([v]) => v === sv.tr?.qty) ? sv.tr.qty : "area", line: sv.tr?.line !== false },
    tfigs: Object.fromEntries(Object.entries(sv.tfigs && typeof sv.tfigs === "object" ? sv.tfigs : {}).filter(([k]) => /^[cp]\d+$/.test(k)).map(([k, o]) => [k, { ...reviveTrend(o), key: k }])) };
  $("svdSet").dataset.sig = ""; $("svdComps").dataset.sig = ""; $("svdTrends").dataset.sig = "";
  S.view = ["cmp", "diff", "svd"].includes(P.view) ? P.view : "spec";
  render();
  // fits whose saved result could not be used: re-run them from the saved peak parameters (they start at the optimum, so this is quick)
  const todo = S.specs.filter(s => s._refit), dropped = todo.length;
  if (todo.length && refit) {
    setBusy(true);
    for (const [i, sp] of todo.entries()) { say?.(`フィットを再計算しています… ${i + 1} / ${todo.length}  ${sp.name}`); await fitSpec(sp, { cancel: () => false }); renderTabs(); }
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

/* ---------- project files (.pint): the whole workspace as one file on the user's computer ---------- */
// The site keeps nothing between visits: every visit starts empty, and work lives in project files the user saves and opens.
// File layout: "PINTPRJ" · version (1) · flags (bit 0: password, bit 1: gzip) · [salt 16 B · PBKDF2 iterations u32] · iv 12 B · AES-256-GCM ciphertext.
// Without a password the contents are encrypted with a key built into this app, so other programs see only random bytes
// (anyone with this app can still open it); with a password the key comes from the password and the file cannot be opened without it.
const PINT_MAGIC = "PINTPRJ", PINT_EXT = ".pint", PINT_VER = 1;
const PROJ = { name: "", handle: null, pass: null, savedSig: null, savedAt: 0, dirty: false, busy: false, pending: null, timer: 0 };
const projSay = (msg, warn = false) => { const el = $("projMsg"); el.textContent = msg; el.classList.toggle("warn", warn); };
const fmtBytes = n => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const defaultProjName = () => `${S.specs[0]?.name.replace(/\.[^.]+$/, "") || "解析"}${S.specs.length > 1 ? ` ほか ${S.specs.length - 1} 件` : ""}`;
const isProjFile = f => /\.(pint|pij\.json)$/i.test(f.name);
let appKeyP = null;
const appKey = () => (appKeyP ||= crypto.subtle.digest("SHA-256", TE.encode("peak-integrator/project-file/v1"))
  .then(h => crypto.subtle.importKey("raw", h, "AES-GCM", false, ["encrypt", "decrypt"])));
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
async function packProject(P, pass) {
  let bytes = TE.encode(JSON.stringify(P)), flags = pass ? 1 : 0;
  if (window.CompressionStream) { bytes = await streamBytes(bytes, new CompressionStream("gzip")); flags |= 2; }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, pass ? pass.key : await appKey(), bytes));
  const head = new Uint8Array([...TE.encode(PINT_MAGIC), PINT_VER, flags, ...(pass ? [...pass.salt, ...u32(pass.iter)] : [])]);
  return new Blob([head, iv, ct], { type: "application/octet-stream" });
}
function readPint(buf) { // the parts of a .pint file, or null when it is not one
  const b = new Uint8Array(buf);
  if (b.length < 30 || TD.decode(b.subarray(0, 7)) !== PINT_MAGIC) return null;
  const ver = b[7], flags = b[8];
  let o = 9, salt = null, iter = 0;
  if (flags & 1) { salt = b.slice(o, o + 16); o += 16; iter = ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; o += 4; }
  return { ver, flags, salt, iter, iv: b.slice(o, o + 12), ct: b.slice(o + 12) };
}
async function unpackPint(f, key) { // a wrong key fails the GCM tag check and throws
  let bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: f.iv }, key, f.ct));
  if (f.flags & 2) bytes = await streamBytes(bytes, new DecompressionStream("gzip"));
  return JSON.parse(TD.decode(bytes));
}
// "unsaved changes": the workspace compared with what was last saved or opened (the open tab and the measured columns do not count)
const workSig = () => JSON.stringify(snapshotProject(), (k, v) => (k === "savedAt" || k === "view" || k === "activeId" ? undefined : k === "cols" ? v.length : v));
function scheduleAutosave() { clearTimeout(PROJ.timer); PROJ.timer = setTimeout(updateDirty, 500); }
const hasWork = () => S.specs.some(s => !s.sample); // the bundled sample alone is not the user's work
function updateDirty() { PROJ.dirty = hasWork() && workSig() !== PROJ.savedSig; renderProjState(); scheduleSession(); }
function renderProjState() {
  const name = PROJ.name || (S.specs.length ? "無題のプロジェクト" : "");
  $("projState").innerHTML = name ? `${esc(name)}${PROJ.dirty ? '<span class="unsaved">● 未保存の変更あり</span>' : PROJ.savedAt ? '<span class="saved">保存済み</span>' : ""}` : "";
  $("projDot").className = "lockdot" + (PROJ.dirty ? " dirty" : PROJ.savedAt ? " open" : "");
  document.title = name ? `${name}${PROJ.dirty ? " *" : ""} — Peak Analyzer` : "Peak Analyzer";
  $("projSaveTop").disabled = !S.specs.length || PROJ.busy;
  renderProjectDialog();
}
function renderProjectDialog() {
  ["projSave", "projSaveAs"].forEach(id => { $(id).disabled = PROJ.busy || !S.specs.length || !canSave(); });
  $("projSave").textContent = PROJ.handle ? "上書き保存" : "保存";
  const on = $("projPassOn").checked;
  $("projPassBox").hidden = !on || !!PROJ.pass;
  $("projPassNote").textContent = on
    ? PROJ.pass ? "このプロジェクトはパスワードで保護されています。上書き保存でも同じパスワードを使います。" : "パスワードを忘れると、このファイルは誰にも開けません。"
    : "パスワードなし: Peak Analyzer ならだれでも開けます (ほかのソフトでは中身を読めません)。";
  if (!canSave() && !$("projMsg").textContent) projSay("この画面ではファイルを保存できません。プロジェクトを開くことはできます。");
}
function openProjectDialog() {
  $("projDlg").hidden = false;
  if (!$("projName").value) $("projName").value = PROJ.name || defaultProjName();
  renderProjectDialog();
  $(PROJ.pending ? "projUnlockPass" : "projClose").focus();
}
const canPickOpen = () => typeof window.showOpenFilePicker === "function" && !window.claude && window.isSecureContext;
const PINT_TYPES = [{ description: "Peak Analyzer プロジェクト", accept: { "application/x-peak-integrator": [PINT_EXT] } }];
// save: "overwrite" writes back into the file this project came from (when the browser allows it), otherwise asks where to save
async function saveProject(asNew) {
  if (PROJ.busy || !S.specs.length) return;
  if (S.fitting) { projSay("フィットが終わってから保存してください。", true); toastSay("フィットが終わってから保存してください。"); return; }
  const wantPass = $("projPassOn").checked, pass = $("projPass").value;
  if (wantPass && !PROJ.pass && pass.length < 8) { openProjectDialog(); projSay("パスワードを 8 文字以上で入れてください。", true); $("projPass").focus(); return; }
  if (!wantPass) PROJ.pass = null;
  const name = ($("projName").value.trim() || PROJ.name || defaultProjName()).replace(/\.pint$/i, "");
  const fname = name.replace(/[\\/:*?"<>|]+/g, "_") + PINT_EXT;
  let handle = asNew ? null : PROJ.handle;
  PROJ.busy = true; renderProjState();
  try {
    if (!handle && canPickFolder()) { // the dialog must open while the click still counts as the user's gesture
      try { handle = await window.showSaveFilePicker({ suggestedName: fname, id: "peak-integrator-project", startIn: "documents", types: PINT_TYPES }); }
      catch (e) { if (e?.name === "AbortError") { projSay("保存をキャンセルしました。"); return; } handle = null; }
    }
    if (wantPass && !PROJ.pass) {
      projSay("パスワードから鍵を作っています…");
      const salt = crypto.getRandomValues(new Uint8Array(16));
      PROJ.pass = { key: await deriveKey(pass, salt, KDF_ITER), salt, iter: KDF_ITER };
      $("projPass").value = "";
    }
    projSay("保存しています…");
    const sig = workSig(), blob = await packProject(snapshotProject(), PROJ.pass);
    let saved;
    if (handle) {
      // a file handle kept through a reload needs the browser's permission again before it can be overwritten
      if (handle.queryPermission && (await handle.queryPermission({ mode: "readwrite" })) !== "granted"
        && (await handle.requestPermission({ mode: "readwrite" })) !== "granted") throw new Error("permission");
      const w = await handle.createWritable(); await w.write(blob); await w.close();
      PROJ.handle = handle; saved = handle.name;
    } else { // browsers without the save dialog: an ordinary download
      if (!(await saveFile(fname, blob, "", () => {}))) throw new Error("download");
      saved = fname;
    }
    Object.assign(PROJ, { name: saved.replace(/\.pint$/i, ""), savedSig: sig, savedAt: Date.now() });
    $("projName").value = PROJ.name;
    const msg = `「${saved}」に保存しました (${fmtBytes(blob.size)}${PROJ.pass ? "・パスワード保護" : ""})。`;
    projSay(msg); if ($("projDlg").hidden) toastSay(msg);
  } catch { projSay("保存できませんでした。保存先を変えてもう一度試してください。", true); toastSay("保存できませんでした。"); }
  finally { PROJ.busy = false; updateDirty(); }
}
async function pickProject() {
  if (!canPickOpen()) { $("projFileIn").click(); return; }
  let h;
  try { [h] = await window.showOpenFilePicker({ id: "peak-integrator-project", types: PINT_TYPES }); }
  catch (e) { if (e?.name !== "AbortError") $("projFileIn").click(); return; }
  await openProjectFile(await h.getFile(), h);
}
async function openProjectFile(file, handle = null) {
  if (PROJ.busy) return;
  if (S.specs.length && PROJ.dirty && !window.confirm("保存していない変更があります。プロジェクトを開くと、今の作業は置き換わります。\n続けますか？ (残したいときは「キャンセル」して先に保存するか、新しい画面で開いてください)")) return;
  let buf;
  try { buf = await file.arrayBuffer(); } catch { projSay("ファイルを読めませんでした。", true); return; }
  const f = readPint(buf);
  if (!f) { // earlier versions saved password-protected .pij.json files
    let old = null;
    try { old = JSON.parse(TD.decode(buf)); } catch { /* not JSON */ }
    if (old?.format === "peak-integrator-project" && old.enc?.salt && old.data) { askPassword({ old, file }); return; }
    const m = `「${file.name}」は Peak Analyzer のプロジェクトファイルではありません。`;
    projSay(m, true); toastSay(m); return;
  }
  if (f.ver > PINT_VER) { const m = "新しい版の Peak Analyzer で保存されたファイルです。ページを再読み込みしてから開いてください。"; projSay(m, true); toastSay(m); return; }
  if (f.flags & 1) { askPassword({ f, file, handle }); return; }
  try { await finishOpen(await unpackPint(f, await appKey()), file, handle, null); }
  catch { const m = "ファイルが壊れているため開けませんでした。"; projSay(m, true); toastSay(m); }
}
function askPassword(pending) {
  PROJ.pending = pending;
  $("projUnlockLabel").textContent = `「${pending.file.name}」のパスワード`;
  $("projUnlock").hidden = false; $("projUnlockPass").value = "";
  projSay("このプロジェクトはパスワードで保護されています。");
  openProjectDialog();
}
async function finishOpen(P, file, handle, pass) {
  PROJ.busy = true;
  try { await restoreProject(P, projSay); }
  finally { PROJ.busy = false; }
  Object.assign(PROJ, { name: file.name.replace(/\.(pint|pij\.json|json)$/i, ""), handle: /\.pint$/i.test(file.name) ? handle : null, pass, savedAt: Date.now(), pending: null });
  $("projPassOn").checked = !!pass; $("projName").value = PROJ.name; $("projUnlock").hidden = true;
  PROJ.savedSig = workSig(); updateDirty();
  const m = `「${file.name}」を開きました。`;
  projSay(m); toastSay(m);
}
$("projUnlock").addEventListener("submit", async e => {
  e.preventDefault();
  const p = PROJ.pending;
  if (!p || PROJ.busy) return;
  projSay("確認しています…");
  try {
    const pw = $("projUnlockPass").value;
    if (p.old) {
      const key = await deriveKey(pw, unb64(p.old.enc.salt), p.old.enc.iter);
      await finishOpen(await openJSON({ iv: p.old.enc.iv, z: p.old.enc.z, ct: p.old.data }, key), p.file, null, null);
    } else if (p.session) { // the copy kept through a reload
      const key = await deriveKey(pw, p.f.salt, p.f.iter);
      await finishSession(await unpackPint(p.f, key), p.session, { key, salt: p.f.salt, iter: p.f.iter });
    } else {
      const key = await deriveKey(pw, p.f.salt, p.f.iter);
      await finishOpen(await unpackPint(p.f, key), p.file, p.handle, { key, salt: p.f.salt, iter: p.f.iter });
    }
  } catch { projSay("パスワードが違うか、ファイルが壊れています。", true); }
  $("projUnlockPass").value = "";
});
$("projUnlockCancel").addEventListener("click", () => {
  const wasSession = !!PROJ.pending?.session;
  PROJ.pending = null; $("projUnlock").hidden = true; projSay("");
  if (wasSession) { writeSession(); render(); } // declined: the kept copy is dropped and the page starts empty
});
$("projBtn").addEventListener("click", openProjectDialog);
$("projSaveTop").addEventListener("click", () => saveProject(false));
$("projSave").addEventListener("click", () => saveProject(false));
$("projSaveAs").addEventListener("click", () => saveProject(true));
$("projOpen").addEventListener("click", pickProject);
$("projNew").addEventListener("click", () => window.open(location.href.split("#")[0], "_blank", "noopener"));
$("projFileIn").addEventListener("change", e => { const f = e.target.files[0]; e.target.value = ""; if (f) openProjectFile(f); });
$("projPassOn").addEventListener("change", () => { if (!$("projPassOn").checked) PROJ.pass = null; renderProjectDialog(); scheduleAutosave(); });
$("projName").addEventListener("change", () => { if (!PROJ.handle) PROJ.name = $("projName").value.trim(); renderProjState(); });
$("projClose").addEventListener("click", () => { $("projDlg").hidden = true; });
$("projDlg").addEventListener("click", e => { if (e.target === $("projDlg")) $("projDlg").hidden = true; });
// a new, empty project in this window (the current work is replaced, after asking if it has unsaved changes)
async function newProject() {
  if (PROJ.busy || S.fitting) { toastSay("処理中です。終わってからもう一度選んでください。"); return; }
  if (hasWork() && workSig() !== PROJ.savedSig
    && !window.confirm("保存していない変更があります。新規プロジェクトにすると、今の作業は消えます。\n続けますか？ (残したいときは「キャンセル」して先に保存してください)")) return;
  await restoreProject({ app: PROJ_APP, v: PROJ_V, specs: [] }, null, { refit: false });
  Object.assign(PROJ, { name: "", handle: null, pass: null, savedAt: 0, pending: null });
  $("projName").value = ""; $("projPassOn").checked = false; $("projPass").value = "";
  ["bRefPos", "bRefName"].forEach(id => { $(id).value = ""; });
  PROJ.savedSig = workSig(); updateDirty();
  window.scrollTo({ top: 0 });
  toastSay("新しいプロジェクトを始めました。「ファイル → データファイルを追加」でデータを読み込んでください。");
}
/* ---------- menu bar: ファイル / 書き出し / 表示 ---------- */
const setView = v => { S.view = v; render(); window.scrollTo({ top: 0 }); };
const MENU_CMDS = {
  new: newProject, newwin: () => window.open(location.href.split("#")[0], "_blank", "noopener"), open: pickProject,
  save: () => saveProject(false), saveas: () => saveProject(true), add: () => $("fileIn").click(), props: openProjectDialog,
  "xlsx-all": () => exportExcel("all", $("xlsxBtn")), "xlsx-one": () => exportExcel("one", $("xlsxBtn")), "xlsx-cmp": () => exportExcel("cmp", $("xlsxBtn")),
  "xlsx-diff": () => exportExcel("diff", $("xlsxBtn")), "xlsx-svd": () => exportExcel("svd", $("xlsxBtn")),
  "rep-one": () => openReport([activeSpec()]), "rep-all": () => openReport(sortedSpecs()),
  "view-spec": () => setView("spec"), "view-cmp": () => setView("cmp"), "view-diff": () => setView("diff"), "view-svd": () => setView("svd"),
  cond: () => openCond(), guide: openGuide, svdguide: () => { uiPref("svdguide", "1"); setView("svd"); requestAnimationFrame(() => $("svdGuide").scrollIntoView({ block: "start", behavior: "smooth" })); },
  "tip-5000": () => setTipDelay(5000), "tip-1500": () => setTipDelay(1500), "tip-500": () => setTipDelay(500), "tip-0": () => setTipDelay(0),
};
function menuEnabled(cmd) {
  const has = S.specs.length > 0;
  if (["save", "saveas"].includes(cmd)) return has && !PROJ.busy && canSave();
  if (cmd === "xlsx-cmp") return S.specs.some(s => s.fit);
  if (cmd === "xlsx-diff") return S.diffs.length > 0;
  if (cmd === "xlsx-svd") return S.specs.length >= 2;
  if (cmd === "svdguide") return S.specs.length >= 2;
  if (cmd === "cond") return S.specs.length > 0;
  if (cmd.startsWith("xlsx") || cmd.startsWith("rep") || cmd.startsWith("view")) return has;
  return true;
}
/* ---------- small UI preferences (kept in this browser; not part of a project) ---------- */
function uiPref(k, v) {
  try { if (v === undefined) return localStorage.getItem("pi-ui-" + k); localStorage.setItem("pi-ui-" + k, v); } catch { return null; }
  return v;
}
/* ---------- the basic how-to dialog (ヘルプ → 基本の使い方) ---------- */
function openGuide() { $("guideDlg").hidden = false; $("guideClose").focus(); }
const closeGuide = () => { $("guideDlg").hidden = true; };
$("guideClose").addEventListener("click", closeGuide);
$("guideDlg").addEventListener("click", e => { if (e.target === $("guideDlg")) closeGuide(); });
$("guideDlg").addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); closeGuide(); } });

/* ---------- data conditions: what was varied in the measurements and each file's value ---------- */
// One table for the whole set: it writes the same axis (S.axis: name, unit, kind, values) and per-file assignment (sp.pt) the
// comparison page uses, so every graph — trends, legends ("24 h"), the SVD scores and peak graphs, the file order — follows it.
const condMsg = (t, warn) => { $("condMsg").textContent = t; $("condMsg").classList.toggle("warn", !!warn); };
function openCond() {
  if (!S.specs.length) { toastSay("先にデータファイルを追加してください。"); return; }
  const A = S.axis;
  $("condName").value = A?.name || ""; $("condUnit").value = A?.unit || ""; $("condKind").value = A?.kind || "num";
  $("condRows").innerHTML = sortedSpecs().map(sp => `<tr><td class="l">${esc(sp.name)}</td>
    <td class="l"><input type="text" data-condv="${sp.id}" value="${esc(ptText(sp))}" autocomplete="off" aria-label="${esc(sp.name)} の値"></td>
    <td class="l condprev" data-condprev="${sp.id}"></td></tr>`).join("");
  condMsg(""); condPreview();
  $("condRemove").hidden = !A;
  $("condDlg").hidden = false;
  (A ? $("condRows").querySelector("input") : $("condName")).focus();
}
function condPreview() {
  const unit = $("condUnit").value.trim(), num = $("condKind").value === "num";
  $("condRows").querySelectorAll("[data-condv]").forEach(inp => {
    const v = inp.value.trim(), cell = $("condRows").querySelector(`[data-condprev="${inp.dataset.condv}"]`), bad = !!v && num && !isNum(v);
    inp.placeholder = num ? "例: 24" : "例: A";
    inp.classList.toggle("bad", bad);
    cell.textContent = !v ? "未設定 (ファイル名で表示)" : bad ? "数値として読めません" : `${num ? String(+v) : v}${unit ? " " + unit : ""}`;
    cell.classList.toggle("warn", bad); cell.classList.toggle("muted-cell", !v);
  });
}
const closeCond = () => { $("condDlg").hidden = true; };
// after the conditions change, every list that names or orders files is rebuilt
function afterCondChange() {
  ["figList", "sfList", "dfList", "svdSet", "svdTrends", "trendSet", "diffTable"].forEach(id => { if ($(id)) $(id).dataset.sig = ""; });
  render();
  scheduleAutosave();
}
function applyCond() {
  const name = $("condName").value.trim(), unit = $("condUnit").value.trim(), kind = $("condKind").value;
  const rows = [...$("condRows").querySelectorAll("[data-condv]")].map(i => ({ sp: specById(+i.dataset.condv), v: i.value.trim() })).filter(r => r.sp);
  const filled = rows.filter(r => r.v);
  if (!filled.length) { condMsg("少なくとも 1 つのファイルに値を入れてください。条件を使わない場合は「条件を使わない (解除)」を押してください。", true); return; }
  if (kind === "num") {
    const bad = filled.filter(r => !isNum(r.v));
    if (bad.length) { condMsg(`数値として読めない値があります: ${bad.map(r => r.sp.name).join("、")}。文字で区別する場合は「値の種類」を「ラベル」にしてください。`, true); return; }
  }
  const key = v => (kind === "num" ? String(+v) : v);
  const labels = kind === "num" ? [...new Set(filled.map(r => key(r.v)))].sort((a, b) => +a - +b) : [...new Set(filled.map(r => r.v))];
  const old = S.axis?.points || []; // values that stay keep their ids, so selections on the comparison page stay put
  const points = labels.map((l, i) => ({ label: l, v: kind === "num" ? +l : i, id: old.find(o => o.label === l)?.id ?? S.nextPtId++ }));
  S.axis = { name: name || "条件", unit, kind, points };
  for (const r of rows) r.sp.pt = r.v ? points.find(p => p.label === key(r.v)).id : null;
  closeCond();
  afterCondChange();
  toastSay(`条件「${axisTitle()}」を ${filled.length} / ${rows.length} ファイルに設定しました。全グラフの横軸・凡例・並び順に使われます。`);
}
$("condRows").addEventListener("input", () => { if ($("condMsg").classList.contains("warn")) condMsg(""); condPreview(); });
["condUnit", "condKind"].forEach(id => $(id).addEventListener("input", condPreview));
$("condKind").addEventListener("change", condPreview);
document.querySelector(".condpresets").addEventListener("click", e => {
  const b = e.target.closest("[data-preset]"); if (!b) return;
  const [n, u, k] = b.dataset.preset.split("|");
  $("condName").value = n; $("condUnit").value = u; $("condKind").value = k; condPreview();
});
$("condFromName").addEventListener("click", () => {
  const num = $("condKind").value === "num";
  let n = 0;
  $("condRows").querySelectorAll("[data-condv]").forEach(inp => {
    if (inp.value.trim()) return;
    const sp = specById(+inp.dataset.condv), v = num ? valueFromName(sp.name, null) : null;
    if (v != null) { inp.value = String(v); n++; }
  });
  condPreview();
  condMsg(n ? `${n} ファイルの値をファイル名の数字から入れました。違っていれば直してください。` : num ? "ファイル名から読み取れる数字はありませんでした (空欄のファイルだけが対象です)。" : "ラベルのときはファイル名から読み取れません。値を入力してください。", !n);
});
$("condClearVals").addEventListener("click", () => { $("condRows").querySelectorAll("[data-condv]").forEach(i => { i.value = ""; }); condPreview(); });
$("condRemove").addEventListener("click", () => {
  if (!window.confirm("データの条件を解除します。推移グラフなどの横軸の割り当ても外れます。よろしいですか？")) return;
  S.axis = null; S.specs.forEach(sp => { sp.pt = null; });
  closeCond(); afterCondChange(); toastSay("データの条件を解除しました。");
});
$("condApply").addEventListener("click", applyCond);
$("condCancel").addEventListener("click", closeCond);
$("condClose").addEventListener("click", closeCond);
$("condDlg").addEventListener("keydown", e => {
  if (e.key === "Escape") { e.stopPropagation(); closeCond(); }
  if (e.key === "Enter" && e.target.matches("input")) { e.preventDefault(); applyCond(); }
});
document.addEventListener("click", e => { if (e.target.closest("[data-opencond]")) openCond(); });

/* ---------- explanation popups: hold the pointer on a button or field and a short explanation appears ---------- */
// Texts come from (in order) data-tip, the element's id, a matching selector, then its own title / aria-label. Native title tooltips
// are taken over (moved to data-tip-title) so the browser's own small tooltip does not appear on top. Once one popup has been
// shown, moving straight to a neighbouring control shows its popup at once (like desktop applications).
const TIP_ID = {
  xlsxBtn: "全ファイル・比較・差スペクトル・特異値解析を、シートに分けて 1 つの Excel ファイルに出力します。",
  projSaveTop: "作業全体 (データ・設定・フィット結果・グラフ) を .pint ファイルとしてパソコンに保存します。2 回目からは同じファイルに上書きします。(Ctrl+S)",
  projBtn: "プロジェクトの保存・開く・名前・パスワードの画面を開きます。",
  openBtn: "XRD (.ras) や IR (.csv / .txt) のデータファイルを読み込みます。画面へのドロップでも追加できます。",
  cmpBtn: "全ファイルのピーク面積を表とグラフで比べ、スペクトルを重ねて描く画面を開きます。",
  diffBtn: "スペクトルどうしを引き算した差スペクトルを作って比べる画面を開きます。",
  svdBtn: "複数のスペクトルを特異値分解し、いくつの成分 (相・化合物) で説明できるか、各ピークがどの成分と動くかを調べる画面を開きます。",
  xmin: "フィットに使う横軸の下限です。これより左のデータは使いません。",
  xmax: "フィットに使う横軸の上限です。これより右のデータは使いません。",
  rangeFull: "下限・上限を、このデータが持つ全範囲に戻します。",
  rangeAll: "今の下限・上限を全ファイルに設定し、上で選んだ方法でフィットし直します。",
  rangeAfter: "全ファイルに範囲を適用したあとの処理です。範囲を狭めたなら「今のピークで再フィット」、広げたなら「検出し直して」が向いています。",
  ycol: "データに強度の列が複数あるとき、どの列を使うかを選びます。",
  splitCols: "選んでいない残りの強度の列を、それぞれ別のファイル (タブ) として追加します。",
  ptSel: "このファイルを、全データ比較の推移グラフで横軸のどの値 (時間・温度など) に置くかを選びます。",
  invert: "強度の符号を反転します。透過率のようにピークが下向きのデータで使います。",
  revx: "グラフの横軸を右から左へ大きくなる向きにします (IR の慣例)。計算には影響しません。",
  blmode: "ピークの下にある背景 (ベースライン) の決め方です。通常は曲線 (ALS) がおすすめです。",
  lam: "ベースラインの滑らかさです。右へ動かすほど、なめらかでピークに引っぱられにくい線になります。",
  alsp: "ALS の非対称度です。小さいほどベースラインがデータの下側に沿います。通常は変えなくてかまいません。",
  detectBtn: "データからピークを自動で見つけます。見つけたピークはグラフに縦線で表示され、右の表に並びます。",
  clearBtn: "このファイルのピークをすべて消します (直後なら「元に戻す」で戻せます)。",
  clickAdd: "オンのとき、グラフをクリックした位置にピークを 1 本追加します。",
  prom: "自動検出で拾うピークの最小の高さ (データの強度幅に対する %) です。下げると小さいピークも拾います。",
  maxw: "フィットでピークの幅 (FWHM) がこれより広がらないように制限します。空欄なら制限なしです。",
  refSel: "面積を 1 とする基準のピーク (Si 内部標準など) を選びます。他のピークの面積はこの面積との比でも表示されます。",
  refName: "基準ピークの名前です。グラフと表に表示されます (例: Si(111))。",
  refMaxArea: "このファイルで面積が最も大きいピークを基準 (面積 = 1) にします。",
  refMaxH: "このファイルで高さが最も大きいピークを基準 (面積 = 1) にします。",
  model: "ピークの形を表す関数です。擬Voigt は Gauss と Lorentz の混ぜ具合 (η) もフィットするので、たいていのデータに合います。",
  fitBtn: "今のピークを出発点に、ピークの位置・高さ・幅をデータに合わせ、各ピークの面積を求めます。途中でキャンセルできます。",
  detectAllBtn: "全ファイルで、それぞれピークを検出してフィットし、面積を求めます。途中でキャンセルでき、終わったファイルの結果は残ります。",
  bSameSet: "オンなら、全ファイルの範囲・ベースライン・関数を今のファイルと同じにしてから処理します。",
  bRefMode: "全ファイル共通の基準ピークの決め方です。位置で指定するか、各ファイルの最大ピークにします。",
  bRefPos: "全ファイルで基準にするピークの位置です (例: Si(111) なら 28.44)。",
  bRefTol: "指定した位置から、この幅の中でいちばん近いピークを基準にします。",
  bRefName: "共通の基準ピークに付ける名前です。",
  bRefAdd: "オンなら、指定位置にピークがないファイルには、その位置にピークを追加します。",
  bRefFromCur: "今のファイルで基準にしているピークの位置と名前を、上の欄に入れます。",
  bRefApply: "上の設定で、全ファイルに共通の基準ピークを付けます。あとから追加したファイルにも付きます。",
  bRefClear: "共通の基準をやめ、全ファイルの基準ピークを解除します。",
  applyAllBtn: "このファイルのピークの組を全ファイルにコピーしてフィットします。下の「中心の許容幅」の範囲でピーク位置が動けます。",
  fitAllBtn: "全ファイルを、それぞれ今のピークのままフィットし直します。",
  alignBtn: "ピークの名前と基準を、位置の近いピークどうしで全ファイルにそろえます。フィットはしません。",
  ctol: "ピークの組を他のファイルにコピーしたとき、各ピークの中心がこの幅まで動けます。",
  reportAllBtn: "全ファイルの結果をまとめたレポート (表とグラフ) を作ります。Word へのコピーや PDF 保存ができます。",
  reportOne: "このファイルの結果のレポートを作ります。",
  reportCmp: "全ファイルの結果をまとめたレポートを作ります。",
  xlsxOne: "このファイルの解析条件・ピーク表・全データ点 (計算式付き) を Excel に出力します。",
  xlsxCmp: "全ファイルのピーク面積・面積比の比較表を Excel に出力します。",
  xlsxDiff: "差スペクトルの式・係数・データを Excel に出力します。",
  xlsxSvd: "特異値・成分スペクトル・スコア・ピークとの関係を Excel に出力します。",
  copyTbl: "ピーク表をコピーします。Excel にそのまま貼り付けられます。",
  copyCurve: "横軸・データ・ベースライン・フィット曲線の列をコピーします。",
  copyWide: "比較表 (ファイル × ピーク) をコピーします。",
  copyLong: "1 行に 1 ピークの縦長の形でコピーします。ピボットテーブルに向いています。",
  axName: "推移グラフの横軸の名前です (例: 反応時間)。",
  axUnit: "推移グラフの横軸の単位です (例: h)。",
  axKind: "横軸を数値として扱うか、ラベル (文字) として扱うかを選びます。",
  autoAssign: "ファイル名に含まれる数字 (例: ZIF_24h → 24) から、横軸の値を自動で割り当てます。",
  axisEdit: "推移グラフの横軸の名前・単位・種類を変えます。",
  axCancel: "横軸の編集をやめます。",
  qty: "表とグラフで比べる量 (面積・面積 %・基準との面積比など) を選びます。",
  gtol: "ファイル間で同じピークとみなす中心位置の差です。これより近いピークを同じ列にまとめます。",
  showErr: "フィットの誤差 (±) を表とグラフに表示します。",
  selAll: "表のすべてのピークを推移グラフに載せます。",
  selNone: "推移グラフに載せる点の選択をすべて外します。",
  lineAll: "選んだ列の点を、すべて線で結びます。",
  lineNone: "点を結ぶ線をすべて外します。",
  figAdd: "スペクトルの重ね描きの図をもう 1 つ追加します。図ごとに載せるファイルや設定を変えられます。",
  diffAdd: "差スペクトル (A − α×B − …) を 1 つ追加します。",
  dfigAdd: "差スペクトルを比べるグラフをもう 1 つ追加します。",
  svdGuideBtn: "特異値解析の手順とグラフの読み方の説明を、表示・非表示にします。",
  emptyOpen: "データファイルを読み込みます。",
  repImg: "レポートにグラフの画像を入れます。",
  repCopyRich: "レポートを Word に貼り付けられる形でコピーします。",
  repCopyMd: "レポートを Markdown の文字としてコピーします。",
  repCopyTsv: "レポートの表を Excel に貼り付けられる形でコピーします。",
  repSave: "レポートを HTML ファイルとして保存します。",
  repSaveMd: "レポートを Markdown ファイルとして保存します。",
  repPdf: "印刷画面を開きます。プリンターで「PDF に保存」を選ぶと PDF になります。",
  repClose: "レポートを閉じます。",
  projClose: "この画面を閉じます。",
  projSave: "同じファイルに上書き保存します。",
  projSaveAs: "別の名前・場所に .pint ファイルとして保存します。",
  projOpen: "保存した .pint ファイルを開きます。",
  projNew: "別のタブで空のプロジェクトを開きます。並行して別の解析ができます。",
  projName: "プロジェクトの名前です。保存するファイル名にも使われます。",
  projPassOn: "オンにすると、パスワードなしではこのファイルを開けなくなります (忘れると戻せません)。",
  oldRestore: "以前の版がブラウザに自動保存した作業を読み込みます。",
  oldDelete: "以前の版の自動保存データをブラウザから消去します。",
  undoBtn: "直前の削除を取り消します。",
  guideClose: "この説明を閉じます。",
  sfigAdd: "帰属の印を付けたスペクトルの図をもう 1 つ追加します。図ごとに載せるファイルや設定を変えられます。",
  condName: "各データで変えたものの名前です (例: 反応時間)。グラフの横軸名になります。",
  condUnit: "値の単位です (例: h)。凡例やグラフに「24 h」のように表示されます。",
  condKind: "数値ならグラフで実際の間隔どおりに並び、ラベル (文字) なら表の順に等間隔で並びます。",
  condFromName: "値が空欄のファイルについて、ファイル名に含まれる数字 (例: ZIF_24h → 24) を値として入れます。",
  condClearVals: "表の値をすべて空欄にします (「この条件を全グラフに使う」を押すまで反映されません)。",
  condRemove: "データの条件を使わないようにします。推移グラフなどの横軸の割り当ても外れます。",
  condApply: "この条件と値を、推移グラフ・特異値解析の横軸、スペクトルの凡例、ファイルの並び順、Excel などすべてに使います。",
  condCancel: "変更せずに閉じます。",
  condClose: "変更せずに閉じます。",
};
const TIP_SEL = [
  [".menubtn", el => ({ "ファイル": "新規・開く・保存などのプロジェクト操作のメニューです。", "書き出し": "Excel やレポートに出力するメニューです。", "表示": "解析・比較・差スペクトル・特異値解析の画面を切り替えます。", "ヘルプ": "使い方の説明と、この説明ポップの設定です。" })[el.textContent.trim()]],
  ["[data-cmd=new]", "今の画面を空にして新しく始めます。保存していない変更があれば先に確認します。"],
  ["[data-cmd=newwin]", "別のタブで空のプロジェクトを開きます。"],
  ["[data-cmd=open]", "保存した .pint ファイルを開きます。"],
  ["[data-cmd=save]", "同じファイルに上書き保存します。初回だけ保存場所を聞きます。"],
  ["[data-cmd=saveas]", "別の名前・場所に保存します。"],
  ["[data-cmd=add]", "データファイル (.ras / .csv / .txt) を読み込みます。"],
  ["[data-cmd=props]", "プロジェクトの名前とパスワード保護を設定します。"],
  ["[data-cmd^=xlsx]", "選んだ範囲を Excel ファイルに出力します。"],
  ["[data-cmd^=rep]", "結果をまとめたレポートを作ります。"],
  ["[data-cmd^=view]", "この画面に切り替えます。"],
  ["[data-cmd=guide]", "このアプリの基本の流れを説明します。"],
  ["[data-cmd=svdguide]", "特異値解析の画面を開き、やり方の説明を表示します。"],
  ["[data-cmd^=tip]", "カーソルを合わせてから、この説明ポップが出るまでの時間を選びます。"],
  ["[data-opencond]", "各データで何を変えたか (反応時間など) と、各ファイルの値を表で決めます。全グラフの横軸・凡例・並び順に使われます。"],
  ["[data-cmd=cond]", "各データで何を変えたか (反応時間など) と、各ファイルの値を表で決めます。"],
  ["[data-preset]", "変えたものの名前・単位・種類を、この例で入れます。"],
  ["[data-condv]", "このファイルの値です (例: 24)。空欄のファイルは条件なしとしてファイル名で表示されます。"],
  ["[data-svdb=comp]", "まとめて帰属する対象を、どの純粋成分との関係で選ぶかです。"],
  ["[data-svdb=by]", "「強度に占める割合」は、純粋成分のスペクトルから、そのピーク位置の強度のうちこの成分が何 % かで選びます。スペクトルの本数が少なくても使えます。「含有率との相関」は、ピーク面積が含有率と一緒に動くかで選びます (5 本以上あるときに向きます)。"],
  ["[data-svdb=minShare]", "ピーク位置の強度のうち、この成分が占める割合がこの値以上のピークを対象にします。50〜80 % くらいが目安です。"],
  ["[data-svdb=dir]", "含有率と一緒に増えるピーク (r が正)、逆に動くピーク (r が負)、またはその両方を対象にします。"],
  ["[data-svdb=min]", "相関 r の絶対値がこの値以上のピークだけを対象にします。表の説明に出る「偶然でないと言える |r|」を目安にしてください。"],
  ["[data-svdb=top]", "オンにすると、表の「主な成分」がこの成分になっているピークだけを対象にします。ほかの成分のピークを誤って含めないためです。"],
  ["[data-svdk=mode]", "解析に使う縦軸の値です。背景を引くと、背景の形の違いが見かけの成分になるのを防げます。"],
  ["[data-svdk=align]", "ファイルごとの横軸のずれをそろえます。基準ピーク (Si など) があればその位置で、なければ全体の形の重なりでそろえます。"],
  ["[data-svdk=maxShift]", "ずれを探す最大の幅です (横軸の単位)。空欄なら XRD 0.3°、IR 10 cm⁻¹ です。"],
  ["[data-svdk=norm]", "各スペクトルの強度を、面積または最大値でそろえます。試料量や測定時間の違いを消したいときに使います。"],
  ["[data-svdk=center]", "全スペクトルの平均を引いてから SVD します。試料間で変わった部分だけを見るので、成分の数を決めやすくなります。"],
  ["[data-svdk=k]", "SVD で使う変化の成分の数です。空欄なら IND 法の推定値を使います。"],
  ["[data-svdk=dn]", "前処理でノイズを減らします。平滑化 (Savitzky–Golay) は各スペクトルのギザギザをならし、SVD で再構成は③で決めた成分以外をノイズとして捨てます。"],
  ["[data-svdk=sgW]", "平滑化で一度に使う点の数 (奇数) です。大きいほど滑らかですが、いちばん細いピークの幅 (点) より狭くしてください。"],
  ["[data-svdk=sgP]", "窓の中で当てはめる多項式の次数です。3 次のほうがピークの形を保ちやすく、2 次のほうが強くならします。"],
  ["[data-svdk=kn]","NMF で取り出す純粋成分の数です。空欄なら ③ の数から自動で決めます (平均を引いたときは +1)。"],
  ["[data-svdk=conc]", "含有率のグラフを、強度の割合 % で描くか、強度 (含有量の目安) で描くかを選びます。"],
  [".svdtoc a", "その手順の場所へ移動します。"],
  ["[data-svdb=ph]", "対象のピークに付ける (または外す) 相・化合物です。"],
  ["[data-svdbact=add]", "条件に合うピーク (表で左に青い線が付いた行) すべてに、全ファイル分まとめてこの相・化合物を帰属します。ほかの帰属はそのまま残ります。"],
  ["[data-svdbact=del]", "条件に合うピークすべてから、この相・化合物の帰属だけを外します。"],
  ["[data-svdbact=reset]", "全ファイルのすべてのピークから、相・化合物の帰属を外して最初の状態に戻します (相・化合物の一覧は残ります)。直後なら「元に戻す」で戻せます。"],
  ["[data-svdbact=undo]","直前のまとめて帰属 (付ける・外す) を取り消して、その前の状態に戻します。"],
  ["[data-svdtr=by]","グラフを純粋成分ごとに分けるか、⑥で帰属した相・化合物ごとに分けるかを選びます。"],
  ["[data-svdtr=qty]", "縦軸に描く量です。ピークの大きさが違うものを同じグラフで比べるなら「変化率」、位置の変化を見るなら「中心のずれ」が向いています。"],
  ["[data-svdtr=line]", "同じピークの点を横軸の順に線で結びます。"],
  ["[data-k=legendBy]", "凡例名を自動で付けるときの表記です。条件の値 (例: 24 h)、ファイル名、またはその両方を選べます。"],
  ["[data-cancel]", "実行中のフィットを止めます。止めたファイルはフィット前の状態に戻ります。(Esc キーでも止められます)"],
  [".tab[data-tab]", el => `「${el.dataset.tipTitle || el.textContent.trim()}」の解析画面に切り替えます。`],
  [".tab.add", "データファイルを追加します。"],
  [".tabx", "このファイルを閉じます (直後なら「元に戻す」で戻せます)。"],
  ["[data-del]", "このピークを削除します。"],
  ["[data-open]", "このファイルの解析画面を開きます。"],
  ["[data-rm]", "このファイルを比較の一覧から外します (ファイルは消えません)。"],
  ["[data-ord=up], [data-sord=up]", "この行を 1 つ上へ動かします。"],
  ["[data-ord=down], [data-sord=down]", "この行を 1 つ下へ動かします。"],
  ["[data-ord=reset], [data-sord=reset]", "並び順を最初の順に戻します。"],
  ["[data-sord=legend]", "曲線を重ねる順を、凡例の並びと同じにします。"],
  ["[data-sord=cleargaps]", "曲線ごとに入れた間隔をすべて消し、共通の間隔に戻します。"],
  ["[data-figact=up]", "このグラフを 1 つ前 (上・左) へ動かします。"],
  ["[data-figact=down]", "このグラフを 1 つ後ろ (下・右) へ動かします。"],
  ["[data-figact=reset]", "このグラフの設定をすべて初期値に戻します。"],
  ["[data-figact=dup]", "このグラフを同じ設定でもう 1 つ作ります。"],
  ["[data-figact=del]", "このグラフを削除します。"],
  ["[data-dact=addterm]", "引くスペクトル (− β × C など) をもう 1 つ増やします。"],
  ["[data-dact=rmterm]", "この引く成分を外します。"],
  ["[data-dact=swap]", "A と 1 つ目の引く成分を入れ替えます。"],
  ["[data-dact=del]", "この差スペクトルを削除します。"],
  ["[data-dk=auto]", "指定した範囲で残差が最小になるように、係数 α, β, … を自動で決めます。"],
  ["[data-dk=ranges]", "係数を決めるのに使う横軸の範囲です。変化しないはずの領域を「17-18.5, 25-27」のように書きます。"],
  ["[data-dk=offset]", "一定のずれ c も合わせて、A − α×B − … − c の形で決めます。"],
  [".imgsave", "このグラフを画像 (PNG / SVG / JPEG) で保存します。大きさと解像度は横の設定で変えられます。"],
  [".imgcopy", "このグラフを PNG 画像としてクリップボードにコピーします。Word や PowerPoint などにそのまま貼り付けられます (Ctrl+V)。大きさと解像度は保存と同じです。"],
  ["[data-k=viewW], [data-k=viewH]", "画面に表示するグラフの幅・高さ (px) です。空欄なら画面に合わせます。グラフの右下の角をドラッグしても変えられます。"],
  [".viewreset", "グラフの大きさを、画面に合わせた標準の大きさに戻します。"],
  ["[data-phact=add]", "相・化合物 (例: ZIF-8) を登録します。色と記号を決めて、ピークに帰属できます。"],
  ["[data-phact=del]", "この相・化合物を削除します。ピークの帰属からも外れます。"],
  ["[data-phact=sync]", "このファイルのピークの帰属を、位置の近い他のファイルのピークにもそろえます。"],
  ["[data-show]", "比較画面に表示するものを切り替えます。"],
  ["[data-cols], [data-dcols]", "グラフを縦に並べるか、横に並べるかを切り替えます。"],
  ["[data-svdname]", "この成分の名前です (例: product1)。グラフの凡例・表・Excel に使われます。"],
  ["[data-svdcph]", "この成分がどの相・化合物かを選びます。同じ相を選んだ成分は「相ごとの含有率」のグラフで 1 本に合計されます。"],
  ["[data-scol]", "この曲線の線の色を選びます (記号や誤差棒も同じ色になります)。"],
  ["[data-sdash]", "この曲線の線の種類 (実線・破線・点線・一点鎖線・長い破線) を選びます。「自動」はグラフの標準です。"],
  ["[data-swid]", "この曲線の線の太さ (px) です。空欄なら自動です。"],
  ["[data-sall=solid]", "このグラフのすべての曲線を実線にします。"],
  ["[data-sall=reset]", "このグラフのすべての曲線の色・種類・太さを自動に戻します。"],
  ["#schLamSel", "測定に使った X 線の波長です。Cu 管球なら Cu Kα1 (1.5406 Å) が一般的です。"],
  ["#schK", "シェラーの式の形状因子 K です。球形の結晶子で 0.89〜0.94 程度、一般に 0.9 を使います。積分幅を使うときは 1 とすることもあります。"],
  ["#schW", "ピーク幅として、フィットで求めた半値全幅 (FWHM) を使うか、積分幅 (面積 ÷ 高さ) を使うかを選びます。"],
  ["#schInst", "装置による広がり (標準試料の幅、° 2θ) を入れると、観測した幅から差し引いてから結晶子サイズを計算します。"],
  ["#schCorr", "装置の広がりの引き方です。ガウス型のピークでは二乗で引き、ローレンツ型ではそのまま引きます。迷ったら二乗で引く方 (よく使われる方) にしてください。"],
  ["#schY", "グラフの縦軸を、結晶子サイズ (nm) にするか、観測したピーク幅 (°) にするかを選びます。"],
  ["#fmtBtn", "右側に書式設定のパネルを開きます。グラフを押すとそのグラフの設定が出て、曲線・凡例を押せばその線、軸を押せば軸、タイトルを押せば文字の設定に移ります。"],
  ["#rcSel", "すべての条件を縦にずらして表示するか、1 つの条件だけを大きく表示するかを選びます。1 つだけのときは、成分ごとの寄与 (含有量 × 成分スペクトル) も細線で描きます。"],
  ["#rcBand", "差スペクトルに、ノイズの幅 (±2σ) を灰色の帯で重ねます。差がこの帯の中に収まっていれば、ノイズ程度です。"],
  ["#rcPair [data-v='overlay']", "同じ試料の実測と再構成を、ずらさずに重ねます。ぴったり重なっていれば、よく再現できています。"],
  ["#rcPair [data-v='shift']", "同じ試料の再構成を、実測の少し上にずらして描きます。2 本の形を別々に見比べられます。試料どうしの並べ方は変わりません。"],
  ["#rcGap", "実測と再構成の間隔 (縦軸の単位) です。空欄なら、その試料の高さの 30 % ずらします。"],
  ["#rcKBtn", "純粋成分の数を 1 から順に変えて NMF をやり直し、差の大きさを表で比べます。成分の数が足りているかを確かめられます。"],
  ["#reconRaw", "縦軸を、規格化する前の強度 (元の測定値の大きさ) に戻して表示します。前処理の背景除去とずれ補正はそのままです。"],
  ["#phAreaOn", "各ファイルで、帰属したピークの面積を相ごとに合計し、その割合を破線で重ねます。NMF とは別の方法なので、照らし合わせに使えます。"],
  ["[data-svdk=k]", "グラフと表に使う成分の数です。空欄なら推定値 (IND 法) を使います。"],
  ["[data-svdk=center]", "全スペクトルの平均を引いてから解析します。試料の間で何が変わったかを見たいときに向いています。"],
  ["[data-svdk=mode]", "解析に使う強度の値 (生データ・ベースライン除去後・規格化後) を選びます。"],
  ["[data-svdk=xMin], [data-svdk=xMax]", "解析に使う横軸の範囲です。空欄なら全スペクトルが重なる範囲を使います。"],
  ["[data-svdall]", "オンなら、全ファイルを解析に使います。外すと 1 つずつ選べます。"],
  ["[data-grph]", "このピーク (全ファイル分) をこの相・化合物に帰属します。"],
  ["[data-k=stackMode]", "スペクトルの並べ方です。重ねる・ずらす・重ならないように並べる・間隔を指定する、から選べます。"],
  ["[data-k=gap]", "スペクトルどうしの間隔 (縦軸の単位) です。入れると「間隔を指定して並べる」になります。"],
  ["[data-k=phSize]", "帰属の記号 (● ■ など) の大きさ (px) です。空欄なら文字の大きさに合わせます。"],
  ["[data-k=phScale]", "帰属の点線の長さと、記号どうしの縦の間隔を何倍にするかです。点線の長さはスペクトルの間隔に比例して変わります。"],
  ["[data-sord=reverse]", "スペクトルを重ねる順 (上下) を反転します。"],
  ["[data-ord=reverse]", "凡例の並び順を上下反転します。"],
  ["[data-k=xDir]", "横軸の向きです。IR は自動で右から左へ大きくなる向きになります。"],
  ["[data-k=showPhase]", "相・化合物を帰属したピークの上に、点線と色付きの印を表示します。"],
  ["[data-k=showOpt]", "差スペクトルの係数を決めるのに使った範囲を、色付きで表示します。"],
  ["[data-k=legendPos]", "凡例を置く場所を選びます。"],
  ["[data-k=fontSize]", "グラフの文字の大きさ (px) です。"],
  ["[data-k=expW], [data-k=expH]", "画像として保存するときの幅・高さ (px) です。片方だけでもかまいません。"],
  ["[data-k=expMode]", "保存時の大きさの決め方です。「スライド・論文用」は cm と pt で決め、PowerPoint や Word にその大きさで入ります。「全体を拡大・縮小」なら見た目の比率を保ったまま大きさだけ変わります。"],
  ["[data-slidepreset]", "よく使う大きさ (幅・高さ cm と文字 pt) をまとめて入れます。"],
  ["[data-k=expLw]", "保存する画像の線の太さ (pt) です。空欄なら画面の見た目の比率のままです。"],
  ["[data-k=expBg]", "保存する画像の背景です。「透明」にするとスライドの背景の色がそのまま見えます。"],
  ["[data-k=refLabel]", "基準ピークの表記です。{pos} と書くと位置の数値が入ります。"],
  ["[data-k=refStyle]", "基準ピークの描き方 (点線・▼・名前) を選びます。"],
  ["[data-k=title]", "グラフの名前です。"],
  ["[data-k=xTitle]", "横軸の名前です。"],
  ["[data-k=yTitle]", "縦軸の名前です。"],
  ["[data-k=mode]", "縦軸に使う値 (生データ・ベースライン除去後・規格化後) です。"],
];
const TIP = { delay: (() => { const v = +uiPref("tipdelay"); return [0, 500, 1500, 5000].includes(v) && uiPref("tipdelay") !== null ? v : 5000; })(), timer: 0, el: null, warmUntil: 0 };
function setTipDelay(ms) { TIP.delay = ms; uiPref("tipdelay", String(ms)); hideTip(); toastSay(ms ? `説明ポップは ${ms >= 1000 ? ms / 1000 + " 秒" : "すぐ"}で表示します。` : "説明ポップを出さないようにしました。"); }
function tipText(el) {
  if (el.dataset.tip) return el.dataset.tip;
  if (el.id && TIP_ID[el.id]) return TIP_ID[el.id];
  for (const [sel, t] of TIP_SEL) if (el.matches(sel)) { const v = typeof t === "function" ? t(el) : t; if (v) return v; }
  return el.dataset.tipTitle || el.getAttribute("aria-label") || "";
}
const tipTarget = node => node?.closest?.("button, select, input:not([type=hidden]), summary, [data-tip]");
function hideTip() {
  clearTimeout(TIP.timer);
  const pop = $("tipPop");
  if (!pop.hidden) TIP.warmUntil = performance.now() + 800;
  pop.classList.remove("on"); pop.hidden = true; TIP.el = null;
}
function showTip(el) {
  if (!el.isConnected || el.closest("[hidden]")) return;
  const text = tipText(el);
  if (!text) return;
  const pop = $("tipPop");
  pop.textContent = text;
  pop.hidden = false;
  const r = el.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight, vw = innerWidth, vh = innerHeight;
  let top = r.bottom + 8;
  if (top + h > vh - 6) top = Math.max(6, r.top - h - 8);
  const left = Math.min(Math.max(6, r.left + r.width / 2 - w / 2), vw - w - 6);
  pop.style.top = `${top}px`; pop.style.left = `${left}px`;
  requestAnimationFrame(() => pop.classList.add("on"));
}
document.addEventListener("mouseover", e => {
  const el = tipTarget(e.target);
  if (el === TIP.el) return;
  if (TIP.el) hideTip();
  if (!el || !TIP.delay || el.closest(".modebar, .js-plotly-plot .main-svg")) return;
  if (el.hasAttribute("title")) { el.dataset.tipTitle = el.getAttribute("title"); el.removeAttribute("title"); } // our popup replaces the native one
  TIP.el = el;
  const wait = performance.now() < TIP.warmUntil ? 150 : TIP.delay;
  TIP.timer = setTimeout(() => { if (TIP.el === el) showTip(el); }, wait);
});
document.addEventListener("mouseout", e => { if (TIP.el && !TIP.el.contains(e.relatedTarget)) hideTip(); });
["mousedown", "keydown", "wheel"].forEach(ev => document.addEventListener(ev, () => { if (TIP.el) { hideTip(); TIP.warmUntil = 0; } }, { capture: true, passive: true }));
addEventListener("scroll", () => { if (TIP.el) hideTip(); }, { capture: true, passive: true });

const menus = () => [...$("menubar").querySelectorAll(".menu")];
function closeMenus(focusBtn) {
  menus().forEach(m => { m.querySelector(".menupop").hidden = true; m.querySelector(".menubtn").setAttribute("aria-expanded", "false"); });
  focusBtn?.focus();
}
function openMenu(m, focusFirst) {
  closeMenus();
  const pop = m.querySelector(".menupop");
  pop.querySelectorAll("[data-cmd]").forEach(b => {
    b.disabled = !menuEnabled(b.dataset.cmd);
    if (b.getAttribute("role") === "menuitemradio") b.setAttribute("aria-checked", String(b.dataset.cmd === `view-${S.view}` || b.dataset.cmd === `tip-${TIP.delay}`));
  });
  pop.hidden = false; m.querySelector(".menubtn").setAttribute("aria-expanded", "true");
  if (focusFirst) pop.querySelector("[data-cmd]:not(:disabled)")?.focus();
}
$("menubar").addEventListener("click", e => {
  const btn = e.target.closest(".menubtn"), item = e.target.closest("[data-cmd]");
  if (btn) { const m = btn.closest(".menu"); m.querySelector(".menupop").hidden ? openMenu(m, e.detail === 0) : closeMenus(); return; }
  if (item && !item.disabled) { closeMenus(); MENU_CMDS[item.dataset.cmd]?.(); }
});
$("menubar").addEventListener("mouseover", e => { // with one menu open, pointing at another opens that one
  const btn = e.target.closest(".menubtn"), open = menus().find(m => !m.querySelector(".menupop").hidden);
  if (btn && open && open !== btn.closest(".menu")) openMenu(btn.closest(".menu"), false);
});
$("menubar").addEventListener("keydown", e => {
  const m = e.target.closest(".menu");
  if (!m) return;
  const items = [...m.querySelectorAll("[data-cmd]:not(:disabled)")], i = items.indexOf(e.target), all = menus(), mi = all.indexOf(m);
  if (e.key === "Escape") { e.preventDefault(); closeMenus(m.querySelector(".menubtn")); }
  else if (e.key === "ArrowDown") { e.preventDefault(); if (m.querySelector(".menupop").hidden) openMenu(m, true); else items[(i + 1) % items.length]?.focus(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    const next = all[(mi + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length];
    if (m.querySelector(".menupop").hidden) next.querySelector(".menubtn").focus(); else openMenu(next, true);
  }
});
document.addEventListener("pointerdown", e => { if (!e.target.closest("#menubar")) closeMenus(); });
document.addEventListener("focusin", e => { if (!e.target.closest("#menubar")) closeMenus(); });
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("projDlg").hidden) $("projDlg").hidden = true;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (!mod) return;
  if (k === "s" && !e.altKey) { e.preventDefault(); saveProject(e.shiftKey); }       // Ctrl+S / Ctrl+Shift+S
  else if (k === "o" && !e.shiftKey && !e.altKey) { e.preventDefault(); pickProject(); } // Ctrl+O
  else if (k === "n" && e.altKey && !e.shiftKey) { e.preventDefault(); newProject(); }  // Ctrl+Alt+N (Ctrl+N belongs to the browser)
});
// leaving with unsaved work: the browser asks before closing the tab
window.addEventListener("beforeunload", e => {
  clearTimeout(PROJ.timer);
  if (hasWork() && workSig() !== PROJ.savedSig) { e.preventDefault(); e.returnValue = ""; }
});

// work that earlier versions auto-saved in this browser (IndexedDB) is offered once, so nothing is lost by the switch to project files
const OLD = { db: null, rec: null };
function idbReq(req) { return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); }); }
async function checkOldAutosave() {
  try {
    if (!window.indexedDB?.databases) return;
    if (!(await indexedDB.databases()).some(d => d.name === "peak-integrator")) return;
    const db = await idbReq(indexedDB.open("peak-integrator", 1));
    if (!db.objectStoreNames.contains("kv")) { db.close(); return; }
    const rec = await idbReq(db.transaction("kv").objectStore("kv").get("workspace"));
    if (!rec?.box) { db.close(); return; }
    Object.assign(OLD, { db, rec });
    $("secOld").hidden = false;
    $("undoBtn").hidden = true;
    showToast(`以前の版が自動保存した作業 (${fmtDate(new Date(rec.savedAt))}) がこのブラウザに残っています。「プロジェクト」から復元できます。`);
  } catch { /* storage blocked: nothing to offer */ }
}
$("oldRestore").addEventListener("click", async () => {
  if (!OLD.rec || PROJ.busy) return;
  try {
    const key = await idbReq(OLD.db.transaction("kv").objectStore("kv").get("devkey"));
    const P = await openJSON(OLD.rec.box, key);
    PROJ.busy = true;
    try { await restoreProject(P, projSay); } finally { PROJ.busy = false; }
    Object.assign(PROJ, { name: "", handle: null, pass: null, savedSig: null, savedAt: 0 });
    $("projName").value = defaultProjName(); updateDirty();
    projSay("以前の作業を復元しました。「名前を付けて保存」でプロジェクトファイルにしてください。保存できたら「消去する」でブラウザの中のデータを消せます。");
  } catch { projSay("以前の作業を復元できませんでした。", true); }
});
/* ---------- keeping the open project through a page reload (this browser tab only) ---------- */
// The open work is kept in this browser's IndexedDB under an id that lives in sessionStorage, so it belongs to this tab: a reload
// brings it back, a new tab starts empty, and "新規プロジェクト" or closing every file removes it. The copy is a .pint box (sealed with
// the app key, or with the project's password key, in which case the password is asked again after a reload).
const SESS_DB = "peak-integrator-session", SESS_KEY = "pi-session-id", SESS_DAYS = 7;
let sessDbP = null, sessTimer = 0, sessBusy = false, sessAgain = false;
const sessId = (() => {
  try {
    let id = sessionStorage.getItem(SESS_KEY);
    if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""); sessionStorage.setItem(SESS_KEY, id); }
    return id;
  } catch { return null; }
})();
function sessDb() {
  return (sessDbP ||= new Promise((res, rej) => {
    const r = indexedDB.open(SESS_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("tabs");
    r.onsuccess = () => res(r.result); r.onerror = () => { sessDbP = null; rej(r.error); };
  }));
}
async function sessPut(rec) {
  const db = await sessDb(), tx = db.transaction("tabs", "readwrite"), st = tx.objectStore("tabs");
  rec ? st.put(rec, sessId) : st.delete(sessId);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
}
function scheduleSession() { if (!sessId) return; clearTimeout(sessTimer); sessTimer = setTimeout(writeSession, 400); }
async function writeSession() {
  if (!sessId || PROJ.pending?.session || S.fitting) { if (S.fitting) scheduleSession(); return; } // keep the stored copy while its password is being asked
  if (sessBusy) { sessAgain = true; return; }
  sessBusy = true;
  try {
    if (!hasWork()) await sessPut(null);
    else await sessPut({ at: Date.now(), box: await packProject(snapshotProject(), PROJ.pass), name: PROJ.name, handle: PROJ.handle || null,
      dirty: PROJ.dirty, savedAt: PROJ.savedAt, pass: !!PROJ.pass });
  } catch { /* storage blocked or full: a reload then starts empty, as before */ }
  finally { sessBusy = false; if (sessAgain) { sessAgain = false; scheduleSession(); } }
}
async function sweepSessions() { // copies of tabs closed long ago
  try {
    const db = await sessDb(), st = db.transaction("tabs", "readwrite").objectStore("tabs"), old = Date.now() - SESS_DAYS * 864e5;
    st.openCursor().onsuccess = e => { const c = e.target.result; if (!c) return; if (c.key !== sessId && !(c.value?.at > old)) c.delete(); c.continue(); };
  } catch { /* nothing to sweep */ }
}
async function finishSession(P, rec, pass) {
  PROJ.busy = true;
  try { await restoreProject(P, toastSay); } finally { PROJ.busy = false; }
  Object.assign(PROJ, { name: rec.name || "", handle: rec.handle || null, pass, savedAt: rec.savedAt || 0, pending: null });
  $("projPassOn").checked = !!pass; $("projName").value = PROJ.name; $("projUnlock").hidden = true;
  PROJ.savedSig = rec.dirty ? null : workSig(); updateDirty();
  toastSay(`前回開いていた作業「${PROJ.name || "無題のプロジェクト"}」を復元しました。${rec.dirty ? " 保存していない変更も含みます。" : ""}`);
}
async function restoreSession() { // true when this tab had work open before the reload (restored, or waiting for its password)
  if (!sessId || !window.indexedDB) return false;
  let rec;
  try { rec = await idbReq((await sessDb()).transaction("tabs").objectStore("tabs").get(sessId)); } catch { return false; }
  if (!rec?.box) return false;
  try {
    const f = readPint(await rec.box.arrayBuffer());
    if (!f) return false;
    if (f.flags & 1) { // password-protected: ask again
      PROJ.pending = { f, file: { name: `${rec.name || "無題のプロジェクト"}.pint` }, handle: rec.handle || null, session: rec };
      $("projUnlockLabel").textContent = `「${rec.name || "無題のプロジェクト"}」のパスワード (再読み込みしたため、もう一度入れてください)`;
      $("projUnlock").hidden = false; $("projUnlockPass").value = "";
      projSay("パスワードで保護されたプロジェクトを開いていました。パスワードを入れると続きから再開します。「やめる」を選ぶと空の状態から始めます。");
      openProjectDialog();
      return true;
    }
    await finishSession(await unpackPint(f, await appKey()), rec, null);
    return true;
  } catch { return false; }
}
$("oldDelete").addEventListener("click", async () => {
  if (!window.confirm("このブラウザに残っている以前の自動保存データを消去します。元に戻せません。よろしいですか？")) return;
  try { OLD.db?.close(); } catch {}
  try { await idbReq(indexedDB.deleteDatabase("peak-integrator")); } catch {}
  Object.assign(OLD, { db: null, rec: null });
  $("secOld").hidden = true;
  projSay("以前の自動保存データを消去しました。");
});

/* ---------- wiring ---------- */
const onSetting = () => { const sp = activeSpec(); readDom(sp); sp.fit = null; renderSpec(); renderTabs(); };
["xmin", "xmax", "invert", "blmode", "alsp", "model", "maxw"].forEach(id => $(id).addEventListener("change", onSetting));
$("lam").addEventListener("input", onSetting);
$("rangeFull").addEventListener("click", () => {
  const sp = activeSpec(); if (!sp) return;
  const r = dataRange(sp); if (!r) return;
  $("xmin").value = +r.lo.toPrecision(8); $("xmax").value = +r.hi.toPrecision(8);
  onSetting();
});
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
// one analysis range (lower / upper limit) for every file, then optionally re-fit them all
async function applyRangeAll() {
  const sp = activeSpec();
  if (!sp || S.fitting) return;
  readDom(sp);
  const lo = sp.st.xmin, hi = sp.st.xmax;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) { setStatus("下限と上限を数値で入れてください (下限 < 上限)。", true); return; }
  const after = $("rangeAfter").value, short = [];
  for (const s of S.specs) {
    s.st = { ...s.st, xmin: lo, xmax: hi };
    s.fit = null;
    const { x } = working(s.st, s);
    if (x.length < 5) short.push(s.name);
  }
  const note = short.length ? ` この範囲にデータがほとんどないファイル: ${short.join(", ")}` : "";
  if (after === "none") {
    setStatus(`全 ${S.specs.length} ファイルの範囲を ${sig(lo, 6)} – ${sig(hi, 6)} にしました。フィットし直してください。${note}`, short.length > 0);
    render(); return;
  }
  if (after === "detect") S.specs.forEach(s => detectSpec(s));
  setStatus(`全 ${S.specs.length} ファイルの範囲を ${sig(lo, 6)} – ${sig(hi, 6)} にしました。${note}`, short.length > 0);
  await bulk("fit");
}
$("rangeAll").addEventListener("click", applyRangeAll);
$("detectAllBtn").addEventListener("click", () => bulk("detect"));
$("openBtn").addEventListener("click", () => $("fileIn").click());
$("fileIn").addEventListener("change", async e => { if (e.target.files.length) await readFiles([...e.target.files]); e.target.value = ""; });
// the comparison button sits beside the file tabs in the bar that stays at the top of the screen
$("cmpBtn").addEventListener("click", () => { S.view = "cmp"; render(); window.scrollTo({ top: 0 }); });
$("diffBtn").addEventListener("click", () => { S.view = "diff"; render(); window.scrollTo({ top: 0 }); });
$("svdBtn").addEventListener("click", () => { S.view = "svd"; render(); window.scrollTo({ top: 0 }); });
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
  const ph = e.target.closest("[data-pkph]");
  if (ph) { // a phase assignment of one peak
    const [pid, phid] = ph.dataset.pkph.split(":").map(Number), pk = sp.peaks.find(p => p.id === pid);
    if (!pk) return;
    const set = new Set(pk.phases || []);
    ph.checked ? set.add(phid) : set.delete(phid);
    pk.phases = S.phases.map(x => x.id).filter(id => set.has(id));
    renderSpec({ skipTable: true });
    return;
  }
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
  html: ["text/html", "HTML ファイル"], md: ["text/markdown", "Markdown ファイル"], pint: ["application/x-peak-integrator", "Peak Analyzer プロジェクト"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Excel ブック"] };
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
  const files = [...e.dataTransfer.files], proj = files.find(isProjFile), data = files.filter(f => !isProjFile(f));
  if (proj) { await openProjectFile(proj); return; } // a project file replaces the workspace; data files are added to it
  if (data.length) await readFiles(data);
});
const rerenderTheme = () => S.specs.length && render();
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", rerenderTheme);
new MutationObserver(rerenderTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

async function boot() {
  // a new tab starts afresh; a reload brings back the work this tab had open (until "新規" or closing every file)
  checkOldAutosave();
  renderProjState();
  sweepSessions();
  if (await restoreSession()) { if (!S.specs.length) render(); return; }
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
