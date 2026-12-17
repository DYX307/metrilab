/* MetriLab 空间计量内核
 * 空间权重矩阵（反距离 / 反距离平方 / K 近邻 / 距离阈值）、
 * 全局与局部 Moran's I、LM 检验、SAR / SEM / SDM / SLX 极大似然估计、
 * 直接—间接—总效应分解、空间面板（个体固定效应，期内邻接）。
 * 全部在浏览器本地计算。
 */
(function (global) {
  'use strict';
  var B = global.MLStats;
  var qr = B.qrSolve, inv = B.inverse, xtx = B.xtx, normCdf = B.normCdf;
  var chi2P = B.chi2Pvalue, stars = B.stars, dot = B.dot, tP = B.tPvalue;

  function zeros(k) { var a = new Array(k); for (var i = 0; i < k; i++) a[i] = 0; return a; }
  function zerosM(k, m) { var A = []; for (var i = 0; i < k; i++) A.push(zeros(m)); return A; }
  function haversine(lat1, lon1, lat2, lon2) {
    var R = 6371.0088, rad = Math.PI / 180;
    var dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  /* ---------- 权重矩阵 ---------- */
  function build(opts) {
    var lat = opts.lat, lon = opts.lon, n = lat.length;
    if (!n) throw new Error('没有可用的经纬度观测');
    var ent = opts.ent, time = opts.time;
    var isPanel = !!(ent && time);
    var entIdx = {}, entList = [];
    var map = new Array(n);
    if (isPanel) {
      for (var i = 0; i < n; i++) {
        if (entIdx[ent[i]] == null) { entIdx[ent[i]] = entList.length; entList.push(ent[i]); }
        map[i] = entIdx[ent[i]];
      }
    } else {
      for (var i2 = 0; i2 < n; i2++) map[i2] = i2;
      entList = lat.map(function (_, k) { return k; });
    }
    var Ne = entList.length;
    var eLat = new Array(Ne), eLon = new Array(Ne);
    var firstRow = {};
    for (var i3 = 0; i3 < n; i3++) {
      var e = map[i3];
      if (eLat[e] == null) { eLat[e] = lat[i3]; eLon[e] = lon[i3]; firstRow[e] = i3; }
    }
    // 实体距离
    var dist = zerosM(Ne, Ne), dmin = Infinity, dmax = 0;
    for (var a = 0; a < Ne; a++) {
      for (var b = a + 1; b < Ne; b++) {
        var d = haversine(eLat[a], eLon[a], eLat[b], eLon[b]);
        dist[a][b] = d; dist[b][a] = d;
        if (d > 0) { if (d < dmin) dmin = d; if (d > dmax) dmax = d; }
      }
    }
    if (!isFinite(dmin)) dmin = 1;
    var rowsE = [], links = 0;
    var type = opts.type || 'inverse';
    for (var i4 = 0; i4 < Ne; i4++) {
      var cand = [];
      for (var j = 0; j < Ne; j++) if (j !== i4) cand.push({ j: j, d: dist[i4][j] });
      if (type === 'knn') {
        var k = Math.max(1, Math.min(opts.k || 5, Ne - 1));
        cand.sort(function (x, y) { return x.d - y.d; });
        cand = cand.slice(0, k);
      } else if (type === 'band') {
        var th = opts.threshold || (dmax * 0.25 || 100);
        cand = cand.filter(function (c) { return c.d <= th; });
        if (!cand.length) {
          cand = dist[i4].map(function (d2, j2) { return { j: j2, d: d2 }; })
            .filter(function (c2) { return c2.j !== i4; })
            .sort(function (x, y) { return x.d - y.d; }).slice(0, 1);
        }
      }
      var row = [];
      cand.forEach(function (c) {
        var w = type === 'inverse' ? 1 / Math.max(c.d, 0.5)
          : type === 'inverse2' ? 1 / Math.pow(Math.max(c.d, 0.5), 2) : 1;
        row.push([c.j, w]);
      });
      if (opts.rowStd !== false && row.length) {
        var s = 0;
        row.forEach(function (p) { s += p[1]; });
        row.forEach(function (p) { p[1] = p[1] / s; });
      }
      links += row.length;
      rowsE.push(row);
    }
    // 展开到观测层面（面板：期内邻接）
    var rows = new Array(n), pos = null;
    if (isPanel) {
      pos = {};
      for (var i5 = 0; i5 < n; i5++) pos[time[i5] + '|' + map[i5]] = i5;
      for (var i6 = 0; i6 < n; i6++) {
        var r = [];
        var er = rowsE[map[i6]];
        for (var q = 0; q < er.length; q++) {
          var key = time[i6] + '|' + er[q][0];
          if (pos[key] != null) r.push([pos[key], er[q][1]]);
        }
        var srow = 0;
        r.forEach(function (p) { srow += p[1]; });
        if (opts.rowStd !== false && srow > 0 && r.length) r.forEach(function (p) { p[1] = p[1] / srow; });
        rows[i6] = r;
      }
    } else {
      rows = rowsE;
    }
    var S0 = 0, avgLinks = 0;
    for (var i7 = 0; i7 < n; i7++) {
      avgLinks += rows[i7].length;
      for (var j2 = 0; j2 < rows[i7].length; j2++) S0 += rows[i7][j2][1];
    }
    avgLinks = avgLinks / n;
    var times = null, T = 1;
    if (isPanel) {
      times = [];
      var seen = {};
      for (var i8 = 0; i8 < n; i8++) if (!seen[time[i8]]) { seen[time[i8]] = 1; times.push(time[i8]); }
      T = times.length;
    }
    var W = {
      n: n, Ne: Ne, rows: rows, rowsE: rowsE, map: map, S0: S0,
      rowStd: opts.rowStd !== false, type: type, isPanel: isPanel, T: T,
      info: {
        type: type, Ne: Ne, T: T, avgLinks: avgLinks, links: links,
        dmin: dmin, dmax: dmax, k: opts.k || null, threshold: opts.threshold || null
      },
      _logdet: null
    };
    prepareLogdet(W, Ne);
    return W;
  }

  function denseFromRows(rowsE) {
    var n = rowsE.length, M = zerosM(n, n);
    for (var i = 0; i < n; i++) for (var q = 0; q < rowsE[i].length; q++) M[i][rowsE[i][q][0]] = rowsE[i][q][1];
    return M;
  }
  function prepareLogdet(W, Ne) {
    var M = denseFromRows(W.rowsE);
    W._denseE = M;
    if (Ne <= 140) {
      W._logdetMode = 'lu';
      return;
    }
    // 预计算 tr(W^k)，用于 ln|I-ρW| 的级数展开
    var m = 120, traces = new Array(m + 1);
    var P = M.map(function (r) { return r.slice(); });
    for (var k = 1; k <= m; k++) {
      var tr = 0;
      for (var i = 0; i < Ne; i++) tr += P[i][i];
      traces[k] = tr;
      if (k === m) break;
      var Q = zerosM(Ne, Ne);
      for (var i2 = 0; i2 < Ne; i2++) {
        var rowP = P[i2], out = Q[i2];
        for (var j = 0; j < Ne; j++) {
          var pv = rowP[j];
          if (pv === 0) continue;
          var wrow = W.rowsE[j];
          for (var q = 0; q < wrow.length; q++) out[wrow[q][0]] += pv * wrow[q][1];
        }
      }
      P = Q;
      var small = true;
      if (Math.abs(tr) > 1e-10) small = false;
      if (small && k > 10) { traces.length = k + 1; break; }
    }
    W._traces = traces;
    W._logdetMode = 'series';
  }
  function logdetEntity(W, rho) {
    var Ne = W.Ne;
    if (W._logdetMode === 'lu') {
      var M = W._denseE.map(function (r) { return r.slice(); });
      for (var i = 0; i < Ne; i++) {
        for (var j = 0; j < Ne; j++) M[i][j] = (i === j ? 1 : 0) - rho * W._denseE[i][j];
      }
      var ld = 0;
      for (var c = 0; c < Ne; c++) {
        var piv = c, big = Math.abs(M[c][c]);
        for (var r = c + 1; r < Ne; r++) if (Math.abs(M[r][c]) > big) { big = Math.abs(M[r][c]); piv = r; }
        if (big < 1e-12) return -Infinity;
        if (piv !== c) { var t = M[c]; M[c] = M[piv]; M[piv] = t; }
        var d = M[c][c];
        ld += Math.log(Math.abs(d));
        for (var r2 = c + 1; r2 < Ne; r2++) {
          var f = M[r2][c] / d;
          if (f === 0) continue;
          for (var c2 = c; c2 < Ne; c2++) M[r2][c2] -= f * M[c][c2];
        }
      }
      return ld;
    }
    var tr = W._traces, s = 0, pw = 1;
    for (var k = 1; k < tr.length; k++) {
      pw *= rho;
      s -= pw * tr[k] / k;
    }
    return s;
  }
  function logdet(W, rho) {
    var ld = logdetEntity(W, rho);
    if (!isFinite(ld)) return ld;
    var scale = W.isPanel ? W.n / W.Ne : 1;
    return ld * scale;
  }

  function apply(W, v) {
    var n = W.n, out = new Array(n);
    for (var i = 0; i < n; i++) {
      var row = W.rows[i], s = 0;
      for (var q = 0; q < row.length; q++) s += row[q][1] * v[row[q][0]];
      out[i] = s;
    }
    return out;
  }
  function traceWW(W) {
    var t1 = 0, i, q;
    for (i = 0; i < W.n; i++) for (q = 0; q < W.rows[i].length; q++) t1 += W.rows[i][q][1] * W.rows[i][q][1];
    var t2 = 0;
    for (i = 0; i < W.n; i++) {
      var row = W.rows[i];
      for (q = 0; q < row.length; q++) {
        var j = row[q][0], w = row[q][1];
        // (W²)_ii 中的 w_ij * w_ji
        for (var q2 = 0; q2 < W.rows[j].length; q2++) {
          if (W.rows[j][q2][0] === i) { t2 += w * W.rows[j][q2][1]; break; }
        }
      }
    }
    return { trWW: t1, trW2: t2 };
  }

  /* ---------- 全局 / 局部 Moran ---------- */
  function moran(v, W, perms) {
    var n = v.length, m = B.mean(v), z = v.map(function (x) { return x - m; });
    var s2 = 0;
    for (var i = 0; i < n; i++) s2 += z[i] * z[i];
    if (s2 <= 0) throw new Error('变量没有变异，无法计算 Moran 指数');
    function stat(vec) {
      var wz = apply(W, vec), s = 0;
      for (var q = 0; q < n; q++) s += vec[q] * wz[q];
      return (n / W.S0) * (s / (function () {
        var ss = 0;
        for (var q2 = 0; q2 < n; q2++) ss += vec[q2] * vec[q2];
        return ss;
      })());
    }
    var I = stat(z);
    var E = -1 / (n - 1);
    // 精确计算 S1、S2（稀疏矩阵）
    var colSum = new Array(n).fill(0);
    for (var a = 0; a < n; a++) {
      for (var q0 = 0; q0 < W.rows[a].length; q0++) colSum[W.rows[a][q0][0]] += W.rows[a][q0][1];
    }
    var S2 = 0;
    for (var i0 = 0; i0 < n; i0++) {
      var rs = 0;
      for (var q1 = 0; q1 < W.rows[i0].length; q1++) rs += W.rows[i0][q1][1];
      var tot = rs + colSum[i0];
      S2 += tot * tot;
    }
    var S1 = 0;
    for (var i1 = 0; i1 < n; i1++) {
      var rowI = W.rows[i1];
      for (var q2 = 0; q2 < rowI.length; q2++) {
        var jj = rowI[q2][0], wij = rowI[q2][1], wji = 0;
        for (var q3 = 0; q3 < W.rows[jj].length; q3++) {
          if (W.rows[jj][q3][0] === i1) { wji = W.rows[jj][q3][1]; break; }
        }
        S1 += (wij + wji) * (wij + wji);
      }
    }
    S1 = S1 / 2;
    var S0 = W.S0;
    var kurt = 0;
    for (var i3 = 0; i3 < n; i3++) kurt += Math.pow(z[i3], 4);
    kurt = (kurt / n) / Math.pow(s2 / n, 2);
    var varN = (n * ((n * n - 3 * n + 3) * S1 - n * S2 + 3 * S0 * S0)) /
      ((n - 1) * (n - 2) * (n - 3) * S0 * S0) -
      (kurt * ((n * n - n) * S1 - 2 * n * S2 + 6 * S0 * S0)) / ((n - 2) * (n - 3) * S0 * S0) -
      E * E;
    if (!(varN > 0)) varN = NaN;
    var zs = isFinite(varN) ? (I - E) / Math.sqrt(varN) : NaN;
    // 置换检验
    var perm = perms || 999, cnt = 0, cntG = 0, arr = z.slice(), dist = [];
    var rnd = mulberry32(20261217);
    for (var p = 0; p < perm; p++) {
      for (var s = arr.length - 1; s > 0; s--) {
        var t = Math.floor(rnd() * (s + 1)), tmp = arr[s]; arr[s] = arr[t]; arr[t] = tmp;
      }
      var Ip = stat(arr);
      dist.push(Ip);
      if (Math.abs(Ip) >= Math.abs(I)) cnt++;
      if (Ip >= I) cntG++;
    }
    var zFinal = zs;
    if (!isFinite(zFinal)) {
      var pm = 0;
      for (var d1 = 0; d1 < dist.length; d1++) pm += dist[d1];
      pm /= dist.length;
      var pv = 0;
      for (var d2 = 0; d2 < dist.length; d2++) pv += Math.pow(dist[d2] - pm, 2);
      pv = Math.sqrt(pv / Math.max(dist.length - 1, 1));
      zFinal = pv > 0 ? (I - pm) / pv : NaN;
    }
    return {
      I: I, E: E, sd: isFinite(varN) ? Math.sqrt(varN) : NaN, z: zFinal,
      p: isFinite(varN) ? 2 * (1 - normCdf(Math.abs(zFinal))) : NaN,
      pPerm: (cnt + 1) / (perm + 1), pPermPos: (cntG + 1) / (perm + 1),
      perms: perm, n: n, S0: S0
    };
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function localMoran(v, W, perms) {
    var n = v.length, m = B.mean(v), z = v.map(function (x) { return x - m; });
    var m2 = 0;
    for (var i = 0; i < n; i++) m2 += z[i] * z[i];
    m2 = m2 / n;
    if (m2 <= 0) throw new Error('变量没有变异，无法计算局部 Moran');
    var wz = apply(W, z);
    var Ii = z.map(function (zi, i2) { return zi / m2 * wz[i2]; });
    var perm = Math.min(perms || 199, 499);
    var rnd = mulberry32(777);
    var out = [];
    for (var k = 0; k < n; k++) {
      var row = W.rows[k], nb = row.map(function (p) { return p[0]; });
      var obs = Ii[k], cnt = 0;
      if (nb.length) {
        for (var p = 0; p < perm; p++) {
          // 只打乱邻居取值（条件置换）
          var vals = nb.map(function (j) { return z[j]; });
          for (var s = vals.length - 1; s > 0; s--) {
            var t = Math.floor(rnd() * (s + 1)), tmp = vals[s]; vals[s] = vals[t]; vals[t] = tmp;
          }
          var lag = 0;
          for (var q = 0; q < row.length; q++) lag += row[q][1] * vals[q];
          var val = z[k] / m2 * lag;
          if (Math.abs(val) >= Math.abs(obs)) cnt++;
        }
      }
      var quad = z[k] >= 0 ? (wz[k] >= 0 ? 'HH' : 'HL') : (wz[k] >= 0 ? 'LH' : 'LL');
      out.push({
        i: k, Ii: obs, z: z[k], lag: wz[k], quad: quad,
        p: nb.length ? (cnt + 1) / (perm + 1) : NaN
      });
    }
    return out;
  }

  /* ---------- LM 检验（Anselin） ---------- */
  function lmTests(y, X, W) {
    var n = y.length, k = X[0].length;
    var beta = qr(X, y), e = [], ssr = 0;
    for (var i = 0; i < n; i++) { var r = y[i] - dot(X[i], beta); e.push(r); ssr += r * r; }
    var s2 = ssr / n;
    var Wy = apply(W, y), We = apply(W, e), fitted = X.map(function (row) { return dot(row, beta); });
    var Wfit = apply(W, fitted);
    var eWy = 0, eWe = 0, fWf = 0;
    for (i = 0; i < n; i++) { eWy += e[i] * Wy[i]; eWe += e[i] * We[i]; fWf += Wfit[i] * Wfit[i]; }
    var tr = traceWW(W);
    var T = tr.trWW + tr.trW2;
    var D = fWf / s2;
    var zLag = eWy / s2, zErr = eWe / s2;
    var lmLag = zLag * zLag / Math.max(D + T, 1e-10);
    var lmErr = zErr * zErr / Math.max(T, 1e-10);
    var den1 = T - D, den2 = T - T * T / (D + T);
    var rlmLag = den1 > 1e-6 ? Math.pow(zLag - zErr, 2) / den1 : NaN;
    var rlmErr = den2 > 1e-6 ? Math.pow(zErr - T / (D + T) * zLag, 2) / den2 : NaN;
    return {
      n: n, T: T, D: D,
      lag: { stat: lmLag, df: 1, p: chi2P(lmLag, 1) },
      err: { stat: lmErr, df: 1, p: chi2P(lmErr, 1) },
      rlag: { stat: rlmLag, df: 1, p: isFinite(rlmLag) ? chi2P(rlmLag, 1) : NaN, na: !isFinite(rlmLag) },
      rerr: { stat: rlmErr, df: 1, p: isFinite(rlmErr) ? chi2P(rlmErr, 1) : NaN, na: !isFinite(rlmErr) }
    };
  }

  /* ---------- 似然优化 ---------- */
  function profileSearch(objFn, lo, hi) {
    var best = null, step = (hi - lo) / 40;
    for (var v = lo; v <= hi + 1e-12; v += step) {
      var o = objFn(v);
      if (o && o.ll > -Infinity && (!best || o.ll > best.ll)) best = o;
    }
    if (!best) throw new Error('空间模型似然优化失败');
    var a = Math.max(lo, best.rho - step), b = Math.min(hi, best.rho + step);
    var gr = 0.6180339887498949;
    var c = b - gr * (b - a), d = a + gr * (b - a);
    var fc = objFn(c), fd = objFn(d);
    for (var it = 0; it < 40; it++) {
      if (!fc || !fd) break;
      if (fc.ll > fd.ll) { b = d; d = c; fd = fc; c = b - gr * (b - a); fc = objFn(c); }
      else { a = c; c = d; fc = fd; d = a + gr * (b - a); fd = objFn(d); }
    }
    var fin = [best, fc, fd].filter(Boolean).sort(function (x, y) { return y.ll - x.ll; })[0];
    return fin;
  }
  function ols(y, X) {
    var b = qr(X, y), e = [], ssr = 0;
    for (var i = 0; i < y.length; i++) { var r = y[i] - dot(X[i], b); e.push(r); ssr += r * r; }
    return { b: b, e: e, ssr: ssr };
  }
  function ll0(n, ssr) { return -n / 2 * (Math.log(2 * Math.PI) + Math.log(ssr / n) + 1); }

  function sar(y, X, W, opts) {
    opts = opts || {};
    var n = y.length;
    var Wy = apply(W, y);
    function obj(rho) {
      var yy = new Array(n);
      for (var i = 0; i < n; i++) yy[i] = y[i] - rho * Wy[i];
      var f = ols(yy, X);
      var ld = logdet(W, rho);
      if (!isFinite(ld)) return null;
      return { rho: rho, ll: ll0(n, f.ssr) + ld, ssr: f.ssr, b: f.b, e: f.e };
    }
    var best = profileSearch(obj, -0.9, 0.9);
    var rho = best.rho, b = best.b, e = best.e, ssr = best.ssr;
    var k = X[0].length, s2 = ssr / n;
    // A X = X - rho WX
    var AX = X.map(function (r) { return r.slice(); });
    for (var j = 0; j < k; j++) {
      var col = X.map(function (r) { return r[j]; });
      var wc = apply(W, col);
      for (var i = 0; i < n; i++) AX[i][j] = col[i] - rho * wc[i];
    }
    var XtXi = inv(xtx(X));
    var AXtAX = xtx(AX);
    var Vb = zerosM(k, k);
    for (var r1 = 0; r1 < k; r1++) {
      for (var c1 = 0; c1 < k; c1++) {
        var v = 0;
        for (var a = 0; a < k; a++) for (var c2 = 0; c2 < k; c2++) v += XtXi[r1][a] * AXtAX[a][c2] * XtXi[c2][c1];
        Vb[r1][c1] = v * s2;
      }
    }
    var h = 1e-3;
    var l1 = obj(rho + h), l0v = obj(rho), lm = obj(rho - h);
    var d2 = (l1.ll - 2 * l0v.ll + lm.ll) / (h * h);
    var seRho = d2 < 0 ? Math.sqrt(-1 / d2) : NaN;
    var names = opts.names || [];
    var coefs = buildCoefs(b, Vb, names, n, k, 'z');
    var rhoZ = seRho ? rho / seRho : NaN;
    var rhoP = seRho ? 2 * (1 - normCdf(Math.abs(rhoZ))) : NaN;
    var mY = B.mean(y), sst = 0;
    for (i = 0; i < n; i++) sst += Math.pow(y[i] - mY, 2);
    return {
      type: 'sar', coefs: coefs, n: n, k: k, df: n - k, r2: sst > 0 ? 1 - ssr / sst : NaN,
      r2adj: NaN, sigma: Math.sqrt(s2), resid: e, fitted: y.map(function (v2, i3) { return v2 - e[i3]; }),
      design: X, designNames: names, loglik: best.ll, aic: -2 * best.ll + 2 * (k + 1),
      spatial: { param: 'ρ', value: rho, se: seRho, z: rhoZ, p: rhoP, star: stars(rhoP) },
      rho: rho, seType: opts.se || 'ols'
    };
  }

  function sem(y, X, W, opts) {
    opts = opts || {};
    var n = y.length;
    var Wy = apply(W, y);
    var WX = [];
    for (var j = 0; j < X[0].length; j++) WX.push(apply(W, X.map(function (r) { return r[j]; })));
    function obj(lambda) {
      var yy = new Array(n), XX = [];
      for (var i = 0; i < n; i++) {
        yy[i] = y[i] - lambda * Wy[i];
        var row = new Array(X[i].length);
        for (var j2 = 0; j2 < X[i].length; j2++) row[j2] = X[i][j2] - lambda * WX[j2][i];
        XX.push(row);
      }
      var f = ols(yy, XX);
      var ld = logdet(W, lambda);
      if (!isFinite(ld)) return null;
      return { rho: lambda, ll: ll0(n, f.ssr) + ld, ssr: f.ssr, b: f.b, e: f.e, XX: XX };
    }
    var best = profileSearch(obj, -0.9, 0.9);
    var lambda = best.rho, b = best.b, e = best.e, ssr = best.ssr, XX = best.XX;
    var k = X[0].length, s2 = ssr / n;
    var Vb = zerosM(k, k), XtXi = inv(xtx(XX));
    for (var r = 0; r < k; r++) for (var c = 0; c < k; c++) Vb[r][c] = XtXi[r][c] * s2;
    var h = 1e-3;
    var l1 = obj(lambda + h), l0v = obj(lambda), l2 = obj(lambda - h);
    var d2 = (l1.ll - 2 * l0v.ll + l2.ll) / (h * h);
    var seL = d2 < 0 ? Math.sqrt(-1 / d2) : NaN;
    var names = opts.names || [];
    var zL = seL ? lambda / seL : NaN, pL = seL ? 2 * (1 - normCdf(Math.abs(zL))) : NaN;
    var mY = B.mean(y), sst = 0;
    for (var i2 = 0; i2 < n; i2++) sst += Math.pow(y[i2] - mY, 2);
    return {
      type: 'sem', coefs: buildCoefs(b, Vb, names, n, k, 'z'), n: n, k: k, df: n - k,
      r2: sst > 0 ? 1 - ssr / sst : NaN, r2adj: NaN, sigma: Math.sqrt(s2),
      resid: e, fitted: XX.map(function (row) { return dot(row, b); }),
      design: XX, designNames: names, loglik: best.ll, aic: -2 * best.ll + 2 * (k + 1),
      spatial: { param: 'λ', value: lambda, se: seL, z: zL, p: pL, star: stars(pL) },
      lambda: lambda, seType: opts.se || 'ols'
    };
  }

  function sdm(y, X, W, opts) {
    opts = opts || {};
    var n = y.length;
    var kx = X[0].length;
    var WX = [];
    for (var j = 0; j < kx; j++) WX.push(apply(W, X.map(function (r) { return r[j]; })));
    var Xd = [];
    for (var i = 0; i < n; i++) {
      var row = X[i].slice();
      for (var j2 = 0; j2 < kx; j2++) row.push(WX[j2][i]);
      Xd.push(row);
    }
    var names = (opts.names || []).concat((opts.names || []).map(function (nm) { return 'W×' + nm; }));
    var res = sar(y, Xd, W, { names: names, se: opts.se });
    res.type = 'sdm';
    res.spatial.note = 'SDM';
    return res;
  }

  function slx(y, X, W, opts) {
    opts = opts || {};
    var n = y.length, kx = X[0].length;
    var Xd = [];
    for (var j = 0; j < kx; j++) {
      var wc = apply(W, X.map(function (r) { return r[j]; }));
      for (var i = 0; i < n; i++) {
        if (!Xd[i]) Xd[i] = X[i].slice();
        Xd[i].push(wc[i]);
      }
    }
    var names = (opts.names || []).concat((opts.names || []).map(function (nm) { return 'W×' + nm; }));
    var f = ols(y, Xd);
    var k = Xd[0].length, s2 = f.ssr / (n - k);
    var V = zerosM(k, k), XtXi = inv(xtx(Xd));
    if (!XtXi) throw new Error('SLX 设计矩阵奇异');
    for (var r = 0; r < k; r++) for (var c = 0; c < k; c++) V[r][c] = XtXi[r][c] * s2;
    var mY = B.mean(y), sst = 0;
    for (var i2 = 0; i2 < n; i2++) sst += Math.pow(y[i2] - mY, 2);
    return {
      type: 'slx', coefs: buildCoefs(f.b, V, names, n - k, k, 't'), n: n, k: k, df: n - k,
      r2: sst > 0 ? 1 - f.ssr / sst : NaN,
      r2adj: 1 - (1 - (1 - f.ssr / sst)) * (n - 1) / (n - k), sigma: Math.sqrt(s2),
      resid: f.e, fitted: Xd.map(function (row) { return dot(row, f.b); }),
      design: Xd, designNames: names, loglik: ll0(n, f.ssr), seType: 'ols',
      spatial: { param: '—', value: NaN, se: NaN, z: NaN, p: NaN, star: '' }
    };
  }
  function buildCoefs(b, V, names, df, k, dist) {
    var out = [];
    for (var j = 0; j < b.length; j++) {
      var se = Math.sqrt(Math.max(V[j][j], 0));
      var stat = se > 0 ? b[j] / se : 0;
      var p = dist === 'z' ? 2 * (1 - normCdf(Math.abs(stat))) : tP(stat, df);
      var crit = dist === 'z' ? 1.959963985 : B.tQuantile(0.05, df);
      out.push({ name: names[j], b: b[j], se: se, t: stat, p: p, star: stars(p), lo: b[j] - crit * se, hi: b[j] + crit * se });
    }
    return out;
  }

  /* ---------- 效应分解 ---------- */
  function effects(res, W, opt) {
    opt = opt || {};
    var Ne = W.Ne, rho = res.type === 'sdm' || res.type === 'sar' ? res.rho : res.lambda;
    if (!isFinite(rho)) return null;
    if (Ne > 600) return null;
    var M = W._denseE;
    // S = (I - rho W)^-1 的列和与迹：用线性求解逐列
    var A = zerosM(Ne, Ne);
    for (var i = 0; i < Ne; i++) for (var j = 0; j < Ne; j++) A[i][j] = (i === j ? 1 : 0) - rho * M[i][j];
    var Ai = inv(A);
    if (!Ai) return null;
    var trS = 0, sumS = 0;
    for (i = 0; i < Ne; i++) {
      trS += Ai[i][i];
      for (j = 0; j < Ne; j++) sumS += Ai[i][j];
    }
    var direct = trS / Ne, total = sumS / Ne, indirect = total - direct;
    var out = [];
    var names = (opt.names || res.designNames || []);
    var kx = Math.floor(res.coefs.length / (res.type === 'sdm' ? 2 : 1));
    for (var c = 0; c < (res.type === 'sdm' ? kx : res.coefs.length); c++) {
      var b = res.coefs[c].b;
      if (names[c] === '常数项' || names[c] === '_cons') continue;
      var th = res.type === 'sdm' ? res.coefs[c + kx].b : 0;
      // SDM: S(I b + W theta)
      var d, ind;
      if (res.type === 'sdm') {
        var sumSW = 0;
        for (i = 0; i < Ne; i++) for (j = 0; j < Ne; j++) sumSW += Ai[i][j] * M[j][i];
        d = (trS * b + sumSW * th) / Ne;
        var sumSW1 = 0;
        for (i = 0; i < Ne; i++) for (j = 0; j < Ne; j++) {
          var rowSum = 0;
          for (var q = 0; q < Ne; q++) rowSum += M[j][q];
          sumSW1 += Ai[i][j] * rowSum * th;
        }
        var tot = (sumS * b + sumSW1) / Ne;
        ind = tot - d;
        out.push({ name: names[c], direct: d, indirect: ind, total: tot });
      } else {
        d = direct * b; ind = indirect * b;
        out.push({ name: names[c], direct: d, indirect: ind, total: total * b });
      }
    }
    return out;
  }

  function lrTest(llU, llR, df) {
    var stat = 2 * (llU - llR);
    return { stat: stat, df: df, p: chi2P(stat, df) };
  }

  global.MLSpatial = {
    build: build, apply: apply, moran: moran, localMoran: localMoran,
    lmTests: lmTests, sar: sar, sem: sem, sdm: sdm, slx: slx,
    effects: effects, lrTest: lrTest, logdet: logdet
  };
})(typeof window !== 'undefined' ? window : globalThis);
