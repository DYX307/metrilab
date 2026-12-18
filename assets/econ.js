/* MetriLab 扩展计量内核
 * 离散选择（Logit / Probit / Poisson）、分位数回归、随机效应、一阶差分、
 * 动态面板差分 GMM（Arellano-Bond 一步）、以及常用检验
 * （Hausman、RESET、DWH、Pesaran CD、Wooldridge AR、Fisher 面板单位根）。
 */
(function (global) {
  'use strict';
  var B = global.MLStats;
  var xtx = B.xtx, inv = B.inverse, qr = B.qrSolve, normCdf = B.normCdf;
  var tP = B.tPvalue, chi2P = B.chi2Pvalue, stars = B.stars, dot = B.dot;

  function phi(z) { return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI); }
  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function zeros(k) { var a = new Array(k); for (var i = 0; i < k; i++) a[i] = 0; return a; }
  function zerosM(k, m) { var A = []; for (var i = 0; i < k; i++) A.push(zeros(m)); return A; }
  function matVec(X, b) {
    var out = new Array(X.length);
    for (var i = 0; i < X.length; i++) out[i] = dot(X[i], b);
    return out;
  }
  function buildX(spec) {
    var n = spec.y.length, k = spec.xcols.length;
    var X = [];
    for (var i = 0; i < n; i++) {
      var row = [1];
      for (var j = 0; j < k; j++) row.push(spec.xcols[j][i]);
      X.push(row);
    }
    return X;
  }
  function weightedFit(X, y, w) {
    var n = X.length, k = X[0].length, A = zerosM(k, k), rhs = zeros(k);
    for (var i = 0; i < n; i++) {
      var wi = w[i];
      if (!(wi > 0)) continue;
      var row = X[i];
      for (var j = 0; j < k; j++) {
        rhs[j] += wi * row[j] * y[i];
        for (var c = j; c < k; c++) A[j][c] += wi * row[j] * row[c];
      }
    }
    for (var a = 0; a < k; a++) for (var b = 0; b < a; b++) A[a][b] = A[b][a];
    var Ai = inv(A);
    if (!Ai) return null;
    var beta = zeros(k);
    for (var r = 0; r < k; r++) { var s = 0; for (var q = 0; q < k; q++) s += Ai[r][q] * rhs[q]; beta[r] = s; }
    return { beta: beta, bread: Ai };
  }
  function sandwich(bread, score, n, k, scale) {
    var m = bread.length, meat = zerosM(m, m);
    for (var g = 0; g < score.length; g++) {
      var sg = score[g];
      for (var j = 0; j < m; j++) for (var c = j; c < m; c++) meat[j][c] += sg[j] * sg[c];
    }
    for (var j2 = 0; j2 < m; j2++) for (var c2 = 0; c2 < j2; c2++) meat[j2][c2] = meat[c2][j2];
    var V = zerosM(m, m), sc = scale == null ? 1 : scale;
    for (var r = 0; r < m; r++) {
      for (var cc = 0; cc < m; cc++) {
        var val = 0;
        for (var a = 0; a < m; a++) for (var b = 0; b < m; b++) val += bread[r][a] * meat[a][b] * bread[b][cc];
        V[r][cc] = val * sc;
      }
    }
    return V;
  }
  function groupScores(score, groups) {
    var idx = {}, order = [];
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (idx[g] == null) { idx[g] = order.length; order.push(g); }
    }
    var out = [], k = score[0].length;
    for (var q = 0; q < order.length; q++) out.push(zeros(k));
    for (var i2 = 0; i2 < score.length; i2++) {
      var o = idx[groups[i2]];
      for (var j = 0; j < k; j++) out[o][j] += score[i2][j];
    }
    return { sums: out, G: order.length };
  }
  function coefRows(beta, V, names, dist, df) {
    var out = [];
    for (var j = 0; j < beta.length; j++) {
      var se = Math.sqrt(Math.max(V[j][j], 0));
      var stat = se > 0 ? beta[j] / se : 0;
      var p = dist === 'z' ? 2 * (1 - normCdf(Math.abs(stat))) : tP(stat, df);
      var crit = dist === 'z' ? 1.959963985 : B.tQuantile(0.05, df);
      out.push({
        name: names[j], b: beta[j], se: se, t: stat, p: p, star: stars(p),
        lo: beta[j] - crit * se, hi: beta[j] + crit * se
      });
    }
    return out;
  }
  function logLikNullBinary(y) {
    var n = y.length, m = 0;
    for (var i = 0; i < n; i++) m += y[i];
    m = m / n;
    if (m <= 0 || m >= 1) return -Infinity;
    return n * (m * Math.log(m) + (1 - m) * Math.log(1 - m));
  }

  /* ============ 二元选择模型 ============ */
  function binary(spec, link) {
    var y = spec.y, n = y.length, X = buildX(spec);
    var names = ['常数项'].concat(spec.xnames || []);
    var k = X[0].length;
    var beta = qr(X, y), it, i;
    var mu = new Array(n), w = new Array(n), etaArr = new Array(n), ll = 0;
    for (it = 0; it < 200; it++) {
      ll = 0;
      for (i = 0; i < n; i++) {
        var eta = dot(X[i], beta);
        var m = link === 'logit' ? 1 / (1 + Math.exp(-clamp(eta, -35, 35))) : clamp(normCdf(eta), 1e-10, 1 - 1e-10);
        etaArr[i] = eta; mu[i] = m;
        w[i] = link === 'logit' ? Math.max(m * (1 - m), 1e-8) : Math.max(phi(eta) * phi(eta) / (m * (1 - m)), 1e-8);
        ll += y[i] * Math.log(m) + (1 - y[i]) * Math.log(1 - m);
      }
      var z = new Array(n);
      for (i = 0; i < n; i++) {
        var den = link === 'logit' ? Math.max(mu[i] * (1 - mu[i]), 1e-8) : Math.max(phi(etaArr[i]), 1e-8);
        z[i] = etaArr[i] + (y[i] - mu[i]) / den;
      }
      var fit = weightedFit(X, z, w);
      if (!fit) throw new Error('离散选择模型迭代失败：解释变量可能完全共线');
      var diff = 0;
      for (i = 0; i < k; i++) diff = Math.max(diff, Math.abs(fit.beta[i] - beta[i]));
      beta = fit.beta;
      if (diff < 1e-10) break;
    }
    // 终值
    var bread = null, score = [], ll2 = 0;
    for (i = 0; i < n; i++) {
      var e2 = dot(X[i], beta);
      var m2 = link === 'logit' ? 1 / (1 + Math.exp(-clamp(e2, -35, 35))) : clamp(normCdf(e2), 1e-10, 1 - 1e-10);
      mu[i] = m2;
      ll2 += y[i] * Math.log(m2) + (1 - y[i]) * Math.log(1 - m2);
      var mult = link === 'logit' ? (y[i] - m2) : (y[i] - m2) * phi(e2) / Math.max(m2 * (1 - m2), 1e-10);
      var sc = new Array(k);
      for (var j = 0; j < k; j++) sc[j] = X[i][j] * mult;
      score.push(sc);
    }
    var wf = weightedFit(X, matVec(X, beta), w);
    bread = wf ? wf.bread : inv(xtx(X));    if (!bread) throw new Error('信息矩阵奇异');
    var V;
    if (spec.se === 'cluster' && spec.cluster) {
      var gs = groupScores(score, spec.cluster);
      V = sandwich(bread, gs.sums, n, k, (gs.G / (gs.G - 1)) * ((n - 1) / (n - k)));
    } else if (spec.se === 'hc1' || spec.se === 'hc3') {
      V = sandwich(bread, score, n, k, n / (n - k));
    } else {
      V = bread;
    }
    var ll0 = logLikNullBinary(y);
    var coefs = coefRows(beta, V, names, 'z');
    var fitted = [], resid = [];
    for (i = 0; i < n; i++) { fitted.push(mu[i]); resid.push(y[i] - mu[i]); }
    // 平均边际效应
    var ame = [];
    for (var j3 = 1; j3 < k; j3++) {
      var s = 0;
      for (i = 0; i < n; i++) {
        var e3 = dot(X[i], beta);
        s += link === 'logit' ? beta[j3] * mu[i] * (1 - mu[i]) : beta[j3] * phi(e3);
      }
      ame.push({ name: names[j3], dy: s / n });
    }
    return {
      type: link === 'logit' ? 'logit' : 'probit', coefs: coefs, n: n, k: k, df: n - k,
      r2: ll0 > -Infinity ? 1 - ll2 / ll0 : NaN, r2adj: NaN,
      sigma: NaN, resid: resid, fitted: fitted, design: X, designNames: names,
      loglik: ll2, ll0: ll0, aic: -2 * ll2 + 2 * k, bic: -2 * ll2 + Math.log(n) * k,
      ame: ame, seType: spec.se || 'ols', clusterName: spec.clusterName || null
    };
  }

  /* ============ 计数模型 ============ */
  function poisson(spec) {
    var y = spec.y, n = y.length, X = buildX(spec);
    var names = ['常数项'].concat(spec.xnames || []);
    var k = X[0].length, i;
    var beta = zeros(k);
    beta[0] = Math.log(Math.max(B.mean(y), 0.1));
    var mu = new Array(n), eta = new Array(n), ll = 0;
    for (var it = 0; it < 200; it++) {
      ll = 0;
      var w = new Array(n);
      for (i = 0; i < n; i++) {
        eta[i] = clamp(dot(X[i], beta), -30, 30);
        mu[i] = Math.exp(eta[i]);
        w[i] = Math.max(mu[i], 1e-8);
        ll += y[i] * eta[i] - mu[i];
      }
      var z = new Array(n);
      for (i = 0; i < n; i++) z[i] = eta[i] + (y[i] - mu[i]) / mu[i];
      var fit = weightedFit(X, z, w);
      if (!fit) throw new Error('Poisson 迭代失败：解释变量可能完全共线');
      var diff = 0;
      for (i = 0; i < k; i++) diff = Math.max(diff, Math.abs(fit.beta[i] - beta[i]));
      beta = fit.beta;
      if (diff < 1e-10) break;
    }
    ll = 0;
    var score = [];
    for (i = 0; i < n; i++) {
      eta[i] = clamp(dot(X[i], beta), -30, 30);
      mu[i] = Math.exp(eta[i]);
      ll += y[i] * eta[i] - mu[i] - B.lgamma(y[i] + 1);
      var sc = new Array(k);
      for (var j = 0; j < k; j++) sc[j] = X[i][j] * (y[i] - mu[i]);
      score.push(sc);
    }
    var wf2 = weightedFit(X, matVec(X, beta), mu);
    var bread = wf2 ? wf2.bread : inv(xtx(X));
    if (!bread) throw new Error('信息矩阵奇异');
    var V;
    if (spec.se === 'cluster' && spec.cluster) {
      var gs = groupScores(score, spec.cluster);
      V = sandwich(bread, gs.sums, n, k, (gs.G / (gs.G - 1)) * ((n - 1) / (n - k)));
    } else if (spec.se === 'hc1' || spec.se === 'hc3') {
      V = sandwich(bread, score, n, k, n / (n - k));
    } else V = bread;
    var mb = B.mean(y);
    var ll0 = 0;
    for (i = 0; i < n; i++) ll0 += y[i] * Math.log(Math.max(mb, 1e-10)) - mb - B.lgamma(y[i] + 1);
    var fitted = [], resid = [];
    for (i = 0; i < n; i++) { fitted.push(mu[i]); resid.push(y[i] - mu[i]); }
    var mubar = B.mean(mu), ame = [];
    for (var jp = 1; jp < k; jp++) ame.push({ name: names[jp], dy: beta[jp] * mubar });
    return {
      type: 'poisson', coefs: coefRows(beta, V, names, 'z'), n: n, k: k, df: n - k,
      r2: 1 - ll / ll0, r2adj: NaN, sigma: NaN, resid: resid, fitted: fitted,
      ame: ame,
      design: X, designNames: names, loglik: ll, aic: -2 * ll + 2 * k,
      bic: -2 * ll + Math.log(n) * k, seType: spec.se || 'ols', clusterName: spec.clusterName || null
    };
  }

  /* ============ 分位数回归 ============ */
  function qreg(spec) {
    var y = spec.y, n = y.length, X = buildX(spec);
    var names = ['常数项'].concat(spec.xnames || []);
    var k = X[0].length, tau = spec.tau || 0.5, i;
    var beta = qr(X, y);
    for (var it = 0; it < 400; it++) {
      var w = new Array(n), z = new Array(n);
      for (i = 0; i < n; i++) {
        var e = y[i] - dot(X[i], beta);
        var ae = Math.max(Math.abs(e), 1e-6);
        w[i] = e >= 0 ? tau / ae : (1 - tau) / ae;
        z[i] = y[i];
      }
      var fit = weightedFit(X, z, w);
      if (!fit) throw new Error('分位数回归迭代失败：解释变量可能完全共线');
      var diff = 0;
      for (i = 0; i < k; i++) diff = Math.max(diff, Math.abs(fit.beta[i] - beta[i]));
      beta = fit.beta;
      if (diff < 1e-9) break;
    }
    var resid = [], fitted = [], ssr = 0;
    for (i = 0; i < n; i++) {
      var f = dot(X[i], beta);
      fitted.push(f); resid.push(y[i] - f);
      ssr += Math.pow(resid[i], 2);
    }
    // 稀疏度估计（核密度在 0 处）
    var sde = B.sd(resid);
    var h = Math.max(1.06 * sde * Math.pow(n, -0.2), 1e-6);
    var f0 = 0;
    for (i = 0; i < n; i++) f0 += phi(resid[i] / h);
    f0 = f0 / (n * h);
    var XtXi = inv(xtx(X));
    if (!XtXi) throw new Error('解释变量完全共线');
    var V = zerosM(k, k), fac = tau * (1 - tau) / Math.max(f0 * f0, 1e-12);
    for (var r = 0; r < k; r++) for (var c = 0; c < k; c++) V[r][c] = XtXi[r][c] * fac;
    var mY = B.mean(y), sst = 0;
    for (i = 0; i < n; i++) sst += Math.pow(y[i] - mY, 2);
    return {
      type: 'qreg', coefs: coefRows(beta, V, names, 'z'), n: n, k: k, df: n - k,
      r2: sst > 0 ? 1 - ssr / sst : NaN, r2adj: NaN, sigma: Math.sqrt(ssr / (n - k)),
      resid: resid, fitted: fitted, design: X, designNames: names,
      tau: tau, seType: 'ols', clusterName: null
    };
  }

  /* ============ 随机效应（Swamy-Arora） ============ */
  function re(spec) {
    var y = spec.y, n = y.length, X = buildX(spec);
    var names = ['常数项'].concat(spec.xnames || []);
    var k = X[0].length, i, j;
    var groups = spec.fe[0].groups;
    var buckets = {}, order = [];
    for (i = 0; i < n; i++) {
      var g = groups[i];
      if (!buckets[g]) { buckets[g] = []; order.push(g); }
      buckets[g].push(i);
    }
    var N = order.length, kw = k - 1;
    var wsum = zerosM(kw, kw), wrhs = zeros(kw), wyy = 0;
    var bsum = zerosM(k, k), brhs = zeros(k), byy = 0;
    for (var oi = 0; oi < N; oi++) {
      var idx = buckets[order[oi]], T = idx.length;
      var my = 0, mx = zeros(k);
      for (var t = 0; t < T; t++) {
        my += y[idx[t]];
        for (j = 0; j < k; j++) mx[j] += X[idx[t]][j];
      }
      my /= T;
      for (j = 0; j < k; j++) mx[j] /= T;
      // within（不含常数项）
      for (var t2 = 0; t2 < T; t2++) {
        var i2 = idx[t2], dy = y[i2] - my, row = X[i2];
        wyy += dy * dy;
        for (j = 1; j < k; j++) {
          var dxj = row[j] - mx[j];
          wrhs[j - 1] += dxj * dy;
          for (var c = j; c < k; c++) wsum[j - 1][c - 1] += dxj * (row[c] - mx[c]);
        }
      }
      // between
      byy += my * my;
      for (j = 0; j < k; j++) {
        brhs[j] += mx[j] * my;
        for (var c2 = j; c2 < k; c2++) bsum[j][c2] += mx[j] * mx[c2];
      }
    }
    for (var a = 0; a < kw; a++) {
      for (var b = 0; b < a; b++) wsum[a][b] = wsum[b][a];
    }
    for (var a2 = 0; a2 < k; a2++) {
      for (var b2 = 0; b2 < a2; b2++) bsum[a2][b2] = bsum[b2][a2];
    }
    var wInv = inv(wsum), bInv = inv(bsum);
    if (!wInv || !bInv) throw new Error('随机效应方差分解失败：解释变量完全共线');
    var bWithin = zeros(kw);
    for (j = 0; j < kw; j++) { var s = 0; for (var q = 0; q < kw; q++) s += wInv[j][q] * wrhs[q]; bWithin[j] = s; }
    var ssrW = 0;
    for (oi = 0; oi < N; oi++) {
      var idx2 = buckets[order[oi]], Tt = idx2.length;
      var my2 = 0, mx2 = zeros(k);
      for (var t3 = 0; t3 < Tt; t3++) {
        my2 += y[idx2[t3]];
        for (j = 0; j < k; j++) mx2[j] += X[idx2[t3]][j];
      }
      my2 /= Tt;
      for (j = 0; j < k; j++) mx2[j] /= Tt;
      for (var t4 = 0; t4 < Tt; t4++) {
        var i4 = idx2[t4], pred = 0;
        for (var jj = 0; jj < kw; jj++) pred += bWithin[jj] * (X[i4][jj + 1] - mx2[jj + 1]);
        ssrW += Math.pow((y[i4] - my2) - pred, 2);
      }
    }
    var dfW = n - N - k + 1;
    if (dfW <= 0) throw new Error('随机效应需要至少两个时期的平衡面板结构');
    var s2e = ssrW / dfW;
    // between
    var bB = zeros(k);
    for (j = 0; j < k; j++) { var s2 = 0; for (var q2 = 0; q2 < k; q2++) s2 += bInv[j][q2] * brhs[q2]; bB[j] = s2; }
    var ssrB = byy;
    for (j = 0; j < k; j++) ssrB -= 2 * bB[j] * brhs[j];
    for (j = 0; j < k; j++) for (var c3 = 0; c3 < k; c3++) ssrB += bB[j] * bB[c3] * bsum[j][c3];
    var dfB = Math.max(N - k, 1);
    var s2b = Math.max(ssrB / dfB, 0);
    var Tbar = n / N;
    var s2u = Math.max(0, s2b - s2e / Tbar);
    var theta = 1 - Math.sqrt(s2e / Math.max(Tbar * s2u + s2e, 1e-12));
    // 准去均值
    var yt = new Array(n), Xt = [];
    for (i = 0; i < n; i++) Xt.push(new Array(k).fill(0));
    for (oi = 0; oi < N; oi++) {
      var ix = buckets[order[oi]], Ti = ix.length;
      var my3 = 0, mx3 = zeros(k);
      for (var t5 = 0; t5 < Ti; t5++) {
        my3 += y[ix[t5]];
        for (j = 0; j < k; j++) mx3[j] += X[ix[t5]][j];
      }
      my3 /= Ti;
      for (j = 0; j < k; j++) mx3[j] /= Ti;
      for (var t6 = 0; t6 < Ti; t6++) {
        var i6 = ix[t6];
        yt[i6] = y[i6] - theta * my3;
        Xt[i6][0] = 1 - theta;
        for (j = 1; j < k; j++) Xt[i6][j] = X[i6][j] - theta * mx3[j];
      }
    }
    var fit = weightedFit(Xt, yt, new Array(n).fill(1));
    if (!fit) throw new Error('随机效应 GLS 失败');
    var beta = fit.beta, resid = [], fitted = [], ssr = 0, sst = 0, sstG = 0;
    var mAll = B.mean(y);
    for (i = 0; i < n; i++) {
      var pred2 = dot(X[i], beta);
      fitted.push(pred2);
      var e = y[i] - pred2;
      resid.push(e); ssr += e * e; sst += Math.pow(y[i] - mAll, 2);
    }
    var V = fit.bread;
    var df = n - k;
    if (spec.se === 'cluster' && spec.cluster) {
      var score = [];
      for (i = 0; i < n; i++) {
        var sc2 = new Array(k);
        for (j = 0; j < k; j++) sc2[j] = Xt[i][j] * resid[i];
        score.push(sc2);
      }
      var gs2 = groupScores(score, spec.cluster);
      V = sandwich(fit.bread, gs2.sums, n, k, (gs2.G / (gs2.G - 1)) * ((n - 1) / df));
    }
    var r2 = sst > 0 ? 1 - ssr / sst : NaN;
    return {
      type: 're', coefs: coefRows(beta, V, names, 't', df), n: n, k: k, df: df,
      r2: r2, r2adj: 1 - (1 - r2) * (n - 1) / df, sigma: Math.sqrt(s2e),
      resid: resid, fitted: fitted, design: X, designNames: names,
      vcov: V, sigma_u: Math.sqrt(s2u), sigma_e: Math.sqrt(s2e), theta: theta,
      seType: spec.se || 'ols', clusterName: spec.clusterName || null
    };
  }

  /* ============ 一阶差分 ============ */
  function fd(spec) {
    var y = spec.y, n = y.length, X = buildX(spec);
    var names = (spec.xnames || []).slice();
    var k0 = X[0].length, i, j;
    var groups = spec.fe[0].groups, time = spec.time;
    var buckets = {}, order = [];
    for (i = 0; i < n; i++) {
      var g = groups[i];
      if (!buckets[g]) { buckets[g] = []; order.push(g); }
      buckets[g].push(i);
    }
    var dY = [], dX = [];
    for (var oi = 0; oi < order.length; oi++) {
      var idx = buckets[order[oi]].slice().sort(function (a, b) { return time[a] - time[b]; });
      for (var t = 1; t < idx.length; t++) {
        var a1 = idx[t - 1], a2 = idx[t];
        dY.push(y[a2] - y[a1]);
        var row = [];
        for (j = 1; j < k0; j++) row.push(X[a2][j] - X[a1][j]);
        dX.push(row);
      }
    }
    var m = dY.length, k = dX[0].length;
    if (m <= k) throw new Error('差分后观测数不足');
    var beta = qr(dX, dY);
    var resid = [], fitted = [], ssr = 0;
    for (i = 0; i < m; i++) {
      var f = dot(dX[i], beta);
      fitted.push(f); resid.push(dY[i] - f);
      ssr += resid[i] * resid[i];
    }
    var A = xtx(dX), Ainv = inv(A);
    if (!Ainv) throw new Error('差分方程解释变量共线');
    var V, jj, cc;
    if (spec.se === 'cluster' && spec.cluster) {
      // 聚类变量按行对齐：使用每个差分对的第二个观测
      var idxAll = [];
      for (var oi2 = 0; oi2 < order.length; oi2++) {
        var ix2 = buckets[order[oi2]].slice().sort(function (a, b) { return time[a] - time[b]; });
        for (var t2 = 1; t2 < ix2.length; t2++) idxAll.push(ix2[t2]);
      }
      var score = [];
      for (i = 0; i < m; i++) {
        var sc = new Array(k);
        for (j = 0; j < k; j++) sc[j] = dX[i][j] * resid[i];
        score.push(sc);
      }
      var gs = groupScores(score, idxAll.map(function (r) { return spec.cluster[r]; }));
      V = sandwich(Ainv, gs.sums, m, k, (gs.G / (gs.G - 1)) * ((m - 1) / (m - k)));
    } else if (spec.se === 'hc1' || spec.se === 'hc3') {
      var sc2 = [];
      for (i = 0; i < m; i++) {
        var r2 = new Array(k);
        for (j = 0; j < k; j++) r2[j] = dX[i][j] * resid[i];
        sc2.push(r2);
      }
      V = sandwich(Ainv, sc2, m, k, m / (m - k));
    } else {
      V = zerosM(k, k);
      var s2 = ssr / (m - k);
      for (jj = 0; jj < k; jj++) for (cc = 0; cc < k; cc++) V[jj][cc] = Ainv[jj][cc] * s2;
    }
    var sst = 0;
    for (i = 0; i < m; i++) sst += dY[i] * dY[i];
    var r2v = sst > 0 ? 1 - ssr / sst : NaN;
    return {
      type: 'fd', coefs: coefRows(beta, V, names, 't', m - k), n: m, k: k, df: m - k,
      r2: r2v, r2adj: NaN, sigma: Math.sqrt(ssr / (m - k)),
      resid: resid, fitted: fitted, design: dX, designNames: names,
      seType: spec.se || 'ols', clusterName: spec.clusterName || null
    };
  }

  /* ============ 动态面板：差分 GMM（Arellano-Bond 一步） ============ */
  function abgmm(spec) {
    var y = spec.y, n = y.length, X = buildX(spec);
    var names = ['L.' + (spec.yname || 'y')].concat(spec.xnames || []);
    var groups = spec.fe[0].groups, time = spec.time;
    var buckets = {}, order = [];
    for (var i = 0; i < n; i++) {
      var g = groups[i];
      if (!buckets[g]) { buckets[g] = []; order.push(g); }
      buckets[g].push(i);
    }
    var rows = [];
    for (var oi = 0; oi < order.length; oi++) {
      var idx = buckets[order[oi]].slice().sort(function (a, b) { return time[a] - time[b]; });
      for (var t = 2; t < idx.length; t++) {
        var i0 = idx[t], i1 = idx[t - 1], i2 = idx[t - 2];
        var row = { g: order[oi], dy: y[i0] - y[i1], dylag: y[i1] - y[i2], dx: [], inst: [y[i2], t >= 3 ? y[idx[t - 3]] : 0] };
        for (var j = 1; j < X[0].length; j++) {
          row.dx.push(X[i0][j] - X[i1][j]);
          row.inst.push(X[i0][j] - X[i1][j]);
        }
        rows.push(row);
      }
    }
    var m = rows.length, kx = rows.length ? rows[0].dx.length + 1 : 0;
    if (m < 20) throw new Error('差分 GMM 需要更多面板观测（至少 20 个可差分样本）');
    var Y = [], Xm = [], Z = [];
    for (var r = 0; r < m; r++) {
      Y.push(rows[r].dy);
      Xm.push([rows[r].dylag].concat(rows[r].dx));
      Z.push(rows[r].inst);
    }
    var A1 = inv(xtx(Xm));
    if (!A1) throw new Error('差分方程解释变量共线');
    // 2SLS: beta = (X'Z (Z'Z)^-1 Z'X)^-1 X'Z (Z'Z)^-1 Z'y
    var ZZi = inv(xtx(Z));
    if (!ZZi) throw new Error('工具变量矩阵奇异');
    var ZX = zerosM(Z[0].length, kx), Zy = zeros(Z[0].length);
    for (var q = 0; q < m; q++) {
      for (var a = 0; a < Z[0].length; a++) {
        Zy[a] += Z[q][a] * Y[q];
        for (var b = 0; b < kx; b++) ZX[a][b] += Z[q][a] * Xm[q][b];
      }
    }
    var ZXm = [], ZYm = [];
    for (a = 0; a < Z[0].length; a++) {
      var r1 = zeros(kx), s1 = 0;
      for (var c = 0; c < Z[0].length; c++) {
        for (b = 0; b < kx; b++) r1[b] += ZZi[a][c] * ZX[c][b];
        s1 += ZZi[a][c] * Zy[c];
      }
      ZXm.push(r1); ZYm.push(s1);
    }
    var A2 = zerosM(kx, kx), rhs = zeros(kx);
    for (a = 0; a < Z[0].length; a++) {
      for (b = 0; b < kx; b++) {
        rhs[b] += ZX[a][b] * ZYm[a];
        for (var c2 = 0; c2 < kx; c2++) A2[b][c2] += ZX[a][b] * ZXm[a][c2];
      }
    }
    var A2i = inv(A2);
    if (!A2i) throw new Error('差分 GMM 矩阵奇异');
    var beta = zeros(kx);
    for (b = 0; b < kx; b++) { var s2 = 0; for (c2 = 0; c2 < kx; c2++) s2 += A2i[b][c2] * rhs[c2]; beta[b] = s2; }
    var resid = [], fitted = [], ssr = 0;
    for (q = 0; q < m; q++) {
      var f = dot(Xm[q], beta);
      fitted.push(f); resid.push(Y[q] - f);
      ssr += resid[q] * resid[q];
    }
    // 聚类稳健方差（按个体）
    var score = [];
    for (q = 0; q < m; q++) {
      var rowS = zeros(kx);
      for (var zz = 0; zz < Z[0].length; zz++) {
        var zzRow = Z[q][zz];
        if (!zzRow) continue;
        for (var w = 0; w < Z[0].length; w++) {
          for (b = 0; b < kx; b++) rowS[b] += ZX[w][b] * ZZi[w][zz] * zzRow * resid[q];
        }
      }
      score.push(rowS);
    }
    var grp = rows.map(function (x) { return x.g; });
    var gs = groupScores(score, grp);
    var V = sandwich(A2i, gs.sums, m, kx, (gs.G / (gs.G - 1)) * ((m - 1) / (m - kx)));
    // Hansen J
    var gbar = zeros(Z[0].length);
    for (q = 0; q < m; q++) for (var a3 = 0; a3 < Z[0].length; a3++) gbar[a3] += Z[q][a3] * resid[q];
    var J = 0;
    for (a3 = 0; a3 < Z[0].length; a3++) for (var b3 = 0; b3 < Z[0].length; b3++) J += gbar[a3] * ZZi[a3][b3] * gbar[b3];
    J = J / m;
    var dfJ = Z[0].length - kx;
    var sst = 0;
    for (q = 0; q < m; q++) sst += Y[q] * Y[q];
    return {
      type: 'abgmm', coefs: coefRows(beta, V, names, 'z'), n: m, k: kx, df: m - kx,
      r2: sst > 0 ? 1 - ssr / sst : NaN, r2adj: NaN, sigma: Math.sqrt(ssr / Math.max(m - kx, 1)),
      resid: resid, fitted: fitted, design: Xm, designNames: names,
      hansenJ: J, hansenDf: dfJ, hansenP: dfJ > 0 ? chi2P(J, dfJ) : NaN,
      instrumentCount: Z[0].length,
      seType: 'cluster', clusterName: spec.clusterName || '个体'
    };
  }

  /* ============ 动态面板：系统 GMM（Blundell-Bond 一步） ============ */
  /* 差分方程与水平方程联立：
   *   差分方程 Δy_it = ρΔy_i,t-1 + Δx_it β + Δε_it，工具变量为 y_i,t-2、y_i,t-3 与 Δx_it；
   *   水平方程 y_it = ρy_i,t-1 + x_it β + η_i + ε_it，工具变量为 Δy_i,t-1 与 Δx_i,t-1。
   * 两个方程共享同一组系数，工具变量矩阵按方程块对角排列。 */
  function sysgmm(spec) {
    var y = spec.y, n = y.length, X = buildX(spec);
    var names = ['L.' + (spec.yname || 'y')].concat(spec.xnames || []);
    var groups = spec.fe[0].groups, time = spec.time;
    var buckets = {}, order = [];
    for (var i = 0; i < n; i++) {
      var g = groups[i];
      if (!buckets[g]) { buckets[g] = []; order.push(g); }
      buckets[g].push(i);
    }
    var rows = [];
    for (var oi = 0; oi < order.length; oi++) {
      var idx = buckets[order[oi]].slice().sort(function (a, b) { return time[a] - time[b]; });
      for (var t = 2; t < idx.length; t++) {
        var i0 = idx[t], i1 = idx[t - 1], i2 = idx[t - 2];
        var dx = [], xl = [], dprev = [];
        for (var j = 1; j < X[0].length; j++) {
          dx.push(X[i0][j] - X[i1][j]);
          xl.push(X[i0][j]);
          dprev.push(X[i1][j] - X[i2][j]);
        }
        rows.push({
          g: order[oi],
          yd: y[i0] - y[i1], xd: [y[i1] - y[i2]].concat(dx),
          zd: [y[i2], t >= 3 ? y[idx[t - 3]] : 0].concat(dx),
          yl: y[i0], xx: [y[i1]].concat(xl),
          zl: [y[i1] - y[i2]].concat(dprev)
        });
      }
    }
    if (rows.length < 15) throw new Error('系统 GMM 需要更多面板观测（至少 15 个可差分个体-年份）');
    var kx = rows[0].xd.length, pz = rows[0].zd.length + rows[0].zl.length;
    var Y = [], Xm = [], Z = [], grp = [];
    for (var r = 0; r < rows.length; r++) {
      var rw = rows[r], i;
      var zd = rw.zd.concat(zeros(rw.zl.length));
      var zl = zeros(rw.zd.length).concat(rw.zl);
      Y.push(rw.yd); Xm.push(rw.xd); Z.push(zd); grp.push(rw.g);
      Y.push(rw.yl); Xm.push(rw.xx); Z.push(zl); grp.push(rw.g);
    }
    var m = Y.length;
    // 去掉全为零的工具变量列（短面板中高阶滞后可能完全缺失）
    var keep = [];
    for (var c = 0; c < pz; c++) {
      var nz = false;
      for (var q = 0; q < m; q++) if (Math.abs(Z[q][c]) > 1e-12) { nz = true; break; }
      if (nz) keep.push(c);
    }
    if (keep.length <= kx) throw new Error('工具变量数量不足，无法识别系统 GMM');
    if (keep.length < pz) {
      Z = Z.map(function (row) { return keep.map(function (k) { return row[k]; }); });
      pz = keep.length;
    }
    var A1 = inv(xtx(Xm));
    if (!A1) throw new Error('系统方程解释变量共线');
    // 一步 2SLS：beta = (X'Z (Z'Z)^-1 Z'X)^-1 X'Z (Z'Z)^-1 Z'y
    var ZZi = inv(xtx(Z));
    if (!ZZi) throw new Error('工具变量矩阵奇异');
    var ZX = zerosM(pz, kx), Zy = zeros(pz), a, b, c2;
    for (q = 0; q < m; q++) {
      for (a = 0; a < pz; a++) {
        Zy[a] += Z[q][a] * Y[q];
        for (b = 0; b < kx; b++) ZX[a][b] += Z[q][a] * Xm[q][b];
      }
    }
    var ZXm = [], ZYm = [];
    for (a = 0; a < pz; a++) {
      var r1 = zeros(kx), s1 = 0;
      for (var c3 = 0; c3 < pz; c3++) {
        for (b = 0; b < kx; b++) r1[b] += ZZi[a][c3] * ZX[c3][b];
        s1 += ZZi[a][c3] * Zy[c3];
      }
      ZXm.push(r1); ZYm.push(s1);
    }
    var A2 = zerosM(kx, kx), rhs = zeros(kx);
    for (a = 0; a < pz; a++) {
      for (b = 0; b < kx; b++) {
        rhs[b] += ZX[a][b] * ZYm[a];
        for (c2 = 0; c2 < kx; c2++) A2[b][c2] += ZX[a][b] * ZXm[a][c2];
      }
    }
    var A2i = inv(A2);
    if (!A2i) throw new Error('系统 GMM 矩阵奇异');
    var beta = zeros(kx);
    for (b = 0; b < kx; b++) {
      var s2 = 0;
      for (c2 = 0; c2 < kx; c2++) s2 += A2i[b][c2] * rhs[c2];
      beta[b] = s2;
    }
    var resid = [], fitted = [], ssr = 0;
    for (q = 0; q < m; q++) {
      var f = dot(Xm[q], beta);
      fitted.push(f); resid.push(Y[q] - f);
      ssr += resid[q] * resid[q];
    }
    // 按个体聚类的稳健方差
    var score = [];
    for (q = 0; q < m; q++) {
      var rowS = zeros(kx);
      for (var zz = 0; zz < pz; zz++) {
        var zzRow = Z[q][zz];
        if (!zzRow) continue;
        for (var w = 0; w < pz; w++) {
          for (b = 0; b < kx; b++) rowS[b] += ZX[w][b] * ZZi[w][zz] * zzRow * resid[q];
        }
      }
      score.push(rowS);
    }
    var gs = groupScores(score, grp);
    var V = sandwich(A2i, gs.sums, m, kx, (gs.G / (gs.G - 1)) * ((m - 1) / (m - kx)));
    // Hansen J（差分方程与水平方程的全部矩条件）
    var gbar = zeros(pz);
    for (q = 0; q < m; q++) for (var a3 = 0; a3 < pz; a3++) gbar[a3] += Z[q][a3] * resid[q];
    var J = 0;
    for (a3 = 0; a3 < pz; a3++) for (var b3 = 0; b3 < pz; b3++) J += gbar[a3] * ZZi[a3][b3] * gbar[b3];
    J = J / m;
    var dfJ = pz - kx;
    var sst = 0;
    for (q = 0; q < m; q++) sst += Y[q] * Y[q];
    return {
      type: 'sysgmm', coefs: coefRows(beta, V, names, 'z'), n: m, k: kx, df: m - kx,
      r2: sst > 0 ? 1 - ssr / sst : NaN, r2adj: NaN, sigma: Math.sqrt(ssr / Math.max(m - kx, 1)),
      resid: resid, fitted: fitted, design: Xm, designNames: names,
      hansenJ: J, hansenDf: dfJ, hansenP: dfJ > 0 ? chi2P(J, dfJ) : NaN,
      instrumentCount: pz, nGroups: order.length, nEquations: 2,
      seType: 'cluster', clusterName: spec.clusterName || '个体'
    };
  }

  /* ============ 检验 ============ */
  function fPvalue(F, d1, d2) {
    if (!isFinite(F) || F <= 0) return 1;
    return 1 - B.ibeta(d1 * F / (d1 * F + d2), d1 / 2, d2 / 2);
  }
  function fOverall(res) {
    if (!res || !isFinite(res.r2) || res.df <= 0) return null;
    var q = res.k - 1;
    if (q <= 0) return null;
    var F = (res.r2 / q) / ((1 - res.r2) / res.df);
    return { stat: F, df1: q, df2: res.df, p: fPvalue(F, q, res.df) };
  }

  function hausman(fe, reRes) {
    var names = fe.coefs.map(function (c) { return c.name; });
    var d = [], Vd = [];
    var reIdx = {};
    reRes.coefs.forEach(function (c, i) { reIdx[c.name] = i; });
    var idx = [];
    names.forEach(function (nm, i) {
      if (reIdx[nm] != null && nm !== '常数项') idx.push(i);
    });
    if (idx.length < 2) throw new Error('FE 与 RE 的公共系数不足，无法做 Hausman 检验');
    var k = idx.length;
    for (var i = 0; i < k; i++) {
      var a = idx[i], bIdx = reIdx[names[a]];
      d.push(fe.coefs[a].b - reRes.coefs[bIdx].b);
    }
    var Vd = zerosM(k, k);
    for (var r = 0; r < k; r++) {
      for (var c = 0; c < k; c++) {
        var vf = fe.vcov ? fe.vcov[idx[r]][idx[c]] : 0;
        var vr = reRes.vcov ? reRes.vcov[reIdx[names[idx[r]]]][reIdx[names[idx[c]]]] : 0;
        Vd[r][c] = vf - vr;
      }
    }
    var tr = 0;
    for (r = 0; r < k; r++) tr += Math.abs(Vd[r][r]);
    var ridge = 0;
    var Vsafe = Vd.map(function (row) { return row.slice(); });
    for (var attempt = 0; attempt < 6; attempt++) {
      for (r = 0; r < k; r++) Vsafe[r][r] = Vd[r][r] + ridge;
      var Vi = inv(Vsafe);
      if (Vi) {
        var stat = 0;
        for (r = 0; r < k; r++) for (c = 0; c < k; c++) stat += d[r] * Vi[r][c] * d[c];
        if (stat >= 0) return { stat: stat, df: k, p: chi2P(stat, k), note: ridge > 0 ? '协方差差阵非正定，已做岭修正' : '' };
      }
      ridge = ridge === 0 ? Math.max(tr * 1e-6, 1e-10) : ridge * 10;
    }
    return { stat: NaN, df: k, p: NaN, note: 'FE 与 RE 协方差差阵非正定，检验不可靠' };
  }

  function resetTest(res, y) {
    var X = res.design, n = y.length;
    var fitted = res.fitted;
    var Xa = X.map(function (r, i) {
      return r.concat([fitted[i] * fitted[i], fitted[i] * fitted[i] * fitted[i]]);
    });
    var yv = y;
    var bU = qr(Xa, yv), bR = qr(X, yv);
    var ssrU = 0, ssrR = 0;
    for (var i = 0; i < n; i++) {
      var eU = yv[i] - dot(Xa[i], bU);
      var eR = yv[i] - dot(X[i], bR);
      ssrU += eU * eU; ssrR += eR * eR;
    }
    var df2 = n - Xa[0].length;
    var F = ((ssrR - ssrU) / 2) / (ssrU / df2);
    return { stat: F, df1: 2, df2: df2, p: fPvalue(F, 2, df2) };
  }

  function dwhTest(y, exog, exogNames, endog, endogNames, inst) {
    var n = y.length, i, j;
    var Xex = buildX({ y: y, xcols: exog });
    var residFirst = [];
    for (var e = 0; e < endog.length; e++) {
      var Z = exog.map(function (c) { return c; }).concat(inst);
      var Xz = buildX({ y: y, xcols: Z });
      var b = qr(Xz, endog[e]);
      var rv = [];
      for (i = 0; i < n; i++) rv.push(endog[e][i] - dot(Xz[i], b));
      residFirst.push(rv);
    }
    var Xfull = Xex.map(function (r, idx) {
      var row = r.slice();
      for (var e2 = 0; e2 < endog.length; e2++) row.push(endog[e2][idx]);
      for (var e3 = 0; e3 < endog.length; e3++) row.push(residFirst[e3][idx]);
      return row;
    });
    var bU = qr(Xfull, y), ssrU = 0;
    for (i = 0; i < n; i++) { var eu = y[i] - dot(Xfull[i], bU); ssrU += eu * eu; }
    var bR = qr(Xex.map(function (r, idx) {
      var row = r.slice();
      for (var e4 = 0; e4 < endog.length; e4++) row.push(endog[e4][idx]);
      return row;
    }), y);
    var ssrR = 0;
    for (i = 0; i < n; i++) { var er = y[i] - dot(Xex[i].concat(endog.map(function (c) { return c[i]; })), bR); ssrR += er * er; }
    var q = endog.length, df2 = n - Xfull[0].length;
    var F2 = ((ssrR - ssrU) / q) / (ssrU / df2);
    return { stat: F2, df1: q, df2: df2, p: fPvalue(F2, q, df2) };
  }

  function pesaranCD(resid, groups, time) {
    var map = {}, times = {};
    for (var i = 0; i < resid.length; i++) {
      var g = groups[i], t = time[i];
      if (!map[g]) map[g] = {};
      map[g][t] = resid[i];
      times[t] = 1;
    }
    var tl = Object.keys(times).sort();
    var gs = Object.keys(map);
    var use = gs.filter(function (g2) { return tl.every(function (t2) { return map[g2][t2] != null; }); });
    if (use.length < 3) return null;
    var N = use.length, T = tl.length, sum = 0;
    for (var a = 0; a < N; a++) {
      for (var b = a + 1; b < N; b++) {
        var xa = [], xb = [];
        for (var q = 0; q < T; q++) {
          xa.push(map[use[a]][tl[q]]); xb.push(map[use[b]][tl[q]]);
        }
        var r = B.correlation(xa, xb);
        if (r) sum += r.r;
      }
    }
    var CD = Math.sqrt(2 * T / (N * (N - 1))) * sum;
    return { stat: CD, df: 1, p: 2 * (1 - normCdf(Math.abs(CD))), N: N, T: T };
  }

  function wooldridgeAR(resid, groups, time) {
    var buckets = {};
    for (var i = 0; i < resid.length; i++) {
      var g = groups[i];
      if (!buckets[g]) buckets[g] = [];
      buckets[g].push(i);
    }
    var dy = [], lag = [], cl = [];
    Object.keys(buckets).forEach(function (g2) {
      var idx = buckets[g2].slice().sort(function (a, b) { return time[a] - time[b]; });
      for (var t = 1; t < idx.length; t++) {
        dy.push(resid[idx[t]] - resid[idx[t - 1]]);
        lag.push(resid[idx[t - 1]]);
        cl.push(g2);
      }
    });
    var m = dy.length;
    if (m < 10) return null;
    var X = lag.map(function (v) { return [1, v]; });
    var beta = qr(X, dy);
    var e = [], ssr = 0;
    for (i = 0; i < m; i++) { var r = dy[i] - dot(X[i], beta); e.push(r); ssr += r * r; }
    var Ainv = inv(xtx(X));
    if (!Ainv) return null;
    var score = e.map(function (rv, i2) { return [X[i2][0] * rv, X[i2][1] * rv]; });
    var gs = groupScores(score, cl);
    var V = sandwich(Ainv, gs.sums, m, 2, (gs.G / (gs.G - 1)) * ((m - 1) / (m - 2)));
    var tstat = (beta[1] + 0.5) / Math.sqrt(Math.max(V[1][1], 1e-30));
    var p = tP(tstat, gs.G - 1);
    return { stat: tstat, df: gs.G - 1, p: p, rho: beta[1], note: 'H0：无一阶序列相关（系数 = −0.5）' };
  }

  function fisherADF(values, groups, time, lags) {
    var buckets = {};
    for (var i = 0; i < values.length; i++) {
      var g = groups[i];
      if (!buckets[g]) buckets[g] = [];
      buckets[g].push(i);
    }
    var ps = [];
    Object.keys(buckets).forEach(function (g2) {
      var idx = buckets[g2].slice().sort(function (a, b) { return time[a] - time[b]; });
      var yv = idx.map(function (r) { return values[r]; });
      var T = yv.length;
      if (T < 8) return;
      var p = Math.min(lags || 1, Math.floor((T - 3) / 3));
      var rows = [], yy = [];
      for (var t = p + 1; t < T; t++) {
        var row = [1, yv[t - 1]];
        for (var j = 1; j <= p; j++) row.push(yv[t - j] - yv[t - j - 1]);
        rows.push(row);
        yy.push(yv[t] - yv[t - 1]);
      }
      if (rows.length < row.length) return;
      var b = qr(rows, yy), e = [], ssr = 0;
      for (var q = 0; q < rows.length; q++) {
        var r1 = yy[q] - dot(rows[q], b);
        e.push(r1); ssr += r1 * r1;
      }
      var XtXi = inv(xtx(rows));
      if (!XtXi) return;
      var se = Math.sqrt(Math.max(ssr / (rows.length - rows[0].length) * XtXi[1][1], 1e-30));
      var tv = b[1] / se;
      ps.push(tP(tv, rows.length - rows[0].length));
    });
    if (ps.length < 2) return null;
    var stat = 0, zsum = 0;
    ps.forEach(function (p2) {
      var pp = Math.min(Math.max(p2, 1e-6), 1 - 1e-6);
      stat -= 2 * Math.log(pp);
      zsum += invNorm(pp);
    });
    var N = ps.length;
    var Z = zsum / Math.sqrt(N);
    return {
      stat: stat, df: 2 * N, p: chi2P(stat, 2 * N),
      z: Z, pZ: 2 * (1 - normCdf(Math.abs(Z))), units: N,
      note: 'Fisher-ADF 面板单位根；H0：所有个体存在单位根'
    };
  }
  function invNorm(p) {
    // Acklam 近似
    var a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    var b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    var c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    var d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    var pl = 0.02425, q, r;
    if (p < pl) {
      q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > 1 - pl) {
      q = Math.sqrt(-2 * Math.log(1 - p));
      return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    q = p - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  global.MLEcon = {
    logit: function (spec) { return binary(spec, 'logit'); },
    probit: function (spec) { return binary(spec, 'probit'); },
    poisson: poisson,
    qreg: qreg,
    re: re,
    fd: fd,
    abgmm: abgmm,
    sysgmm: sysgmm,
    hausman: hausman,
    resetTest: resetTest,
    dwhTest: dwhTest,
    pesaranCD: pesaranCD,
    wooldridgeAR: wooldridgeAR,
    fisherADF: fisherADF,
    fOverall: fOverall,
    invNorm: invNorm
  };
})(typeof window !== 'undefined' ? window : globalThis);
