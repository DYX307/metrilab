/* MetriLab 计量内核 —— 纯前端实现
 * 支持：OLS、HC0/HC1/HC3 稳健标准误、一维聚类标准误、个体/双向固定效应、2SLS
 * 所有统计量在浏览器本地计算，数据不上传。
 */
(function (global) {
  'use strict';

  /* ---------------- 基础统计 ---------------- */
  function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }
  function mean(a) { return a.length ? sum(a) / a.length : NaN; }
  function dot(a, b) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

  function sortNum(a) {
    var b = a.slice();
    b.sort(function (x, y) { return x - y; });
    return b;
  }
  function quantile(sorted, p) {
    var n = sorted.length;
    if (!n) return NaN;
    if (n === 1) return sorted[0];
    var h = (n - 1) * p, lo = Math.floor(h), hi = Math.ceil(h);
    return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
  }
  function sd(a) {
    var n = a.length;
    if (n < 2) return NaN;
    var m = mean(a), s = 0;
    for (var i = 0; i < n; i++) { var d = a[i] - m; s += d * d; }
    return Math.sqrt(s / (n - 1));
  }
  function skewness(a) {
    var n = a.length; if (n < 3) return NaN;
    var m = mean(a), s2 = 0, s3 = 0;
    for (var i = 0; i < n; i++) { var d = a[i] - m; s2 += d * d; s3 += d * d * d; }
    var v = s2 / n;
    return (s3 / n) / Math.pow(v, 1.5);
  }
  function kurtosis(a) {
    var n = a.length; if (n < 4) return NaN;
    var m = mean(a), s2 = 0, s4 = 0;
    for (var i = 0; i < n; i++) { var d = a[i] - m; s2 += d * d; s4 += d * d * d * d; }
    var v = s2 / n;
    return (s4 / n) / (v * v) - 3;
  }

  /* ---------------- 分布函数 ---------------- */
  // 正态分布 CDF（Hart 近似，误差 < 1e-14）
  function normCdf(z) {
    var x = Math.abs(z) / Math.SQRT2;
    var t = 1 / (1 + 0.5 * x);
    var erf = 1 - t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 +
      t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 +
        t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
  }

  // 正则化不完全贝塔函数 I_x(a,b)
  function betacf(a, b, x) {
    var MAXIT = 300, EPS = 3e-14, FPMIN = 1e-300;
    var qab = a + b, qap = a + 1, qam = a - 1;
    var c = 1, d = 1 - qab * x / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    var h = d;
    for (var m = 1; m <= MAXIT; m++) {
      var m2 = 2 * m;
      var aa = m * (b - m) * x / ((qam + m2) * (a + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d; h *= d * c;
      aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      var del = d * c; h *= del;
      if (Math.abs(del - 1) < EPS) break;
    }
    return h;
  }
  function ibeta(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) return bt * betacf(a, b, x) / a;
    return 1 - bt * betacf(b, a, 1 - x) / b;
  }
  function lgamma(x) {
    var cof = [76.18009172947146, -86.50532032941677, 24.01409824083091,
      -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    var y = x, tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    var ser = 1.000000000190015;
    for (var j = 0; j < 6; j++) ser += cof[j] / ++y;
    return -tmp + Math.log(2.5066282746310005 * ser / x);
  }
  // 双尾 t 检验 p 值
  function tPvalue(t, df) {
    if (!isFinite(t) || df <= 0) return NaN;
    if (!isFinite(df)) return 2 * (1 - normCdf(Math.abs(t)));
    var x = df / (df + t * t);
    return ibeta(x, df / 2, 0.5);
  }
  function tQuantile(p, df) {
    // 二分法求解，p 为双尾显著性水平
    var target = 1 - p / 2;
    var lo = 0, hi = 200;
    for (var i = 0; i < 200; i++) {
      var mid = (lo + hi) / 2;
      var c = 1 - tPvalue(mid, df) / 2;
      if (c < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }
  // 卡方分布上尾概率 Q(a, x)
  function gammaincc(a, x) {
    if (x < 0 || a <= 0) return NaN;
    if (x === 0) return 1;
    var gln = lgamma(a);
    if (x < a + 1) {
      var ap = a, sum = 1 / a, del = sum;
      for (var n = 1; n < 500; n++) {
        ap += 1; del *= x / ap; sum += del;
        if (Math.abs(del) < Math.abs(sum) * 1e-14) break;
      }
      return 1 - sum * Math.exp(-x + a * Math.log(x) - gln);
    }
    var FPMIN = 1e-300, b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d;
    for (var i = 1; i < 500; i++) {
      var an = -i * (i - a);
      b += 2;
      d = an * d + b; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      var del2 = d * c; h *= del2;
      if (Math.abs(del2 - 1) < 1e-14) break;
    }
    return Math.exp(-x + a * Math.log(x) - gln) * h;
  }
  function chi2Pvalue(stat, df) { return gammaincc(df / 2, stat / 2); }

  /* ---------------- 线性代数 ---------------- */
  function xtx(X) {
    var k = X[0].length, A = [];
    for (var i = 0; i < k; i++) A.push(new Array(k).fill(0));
    for (var r = 0; r < X.length; r++) {
      var row = X[r];
      for (var i2 = 0; i2 < k; i2++) {
        var ri = row[i2];
        for (var j = i2; j < k; j++) A[i2][j] += ri * row[j];
      }
    }
    for (var i3 = 0; i3 < k; i3++) for (var j3 = 0; j3 < i3; j3++) A[i3][j3] = A[j3][i3];
    return A;
  }
  function inverse(A) {
    var n = A.length, i, j, k;
    var M = [];
    for (i = 0; i < n; i++) {
      M.push(new Array(2 * n).fill(0));
      for (j = 0; j < n; j++) M[i][j] = A[i][j];
      M[i][n + i] = 1;
    }
    for (i = 0; i < n; i++) {
      var piv = i, best = Math.abs(M[i][i]);
      for (k = i + 1; k < n; k++) {
        if (Math.abs(M[k][i]) > best) { best = Math.abs(M[k][i]); piv = k; }
      }
      if (best < 1e-12) return null; // 奇异
      if (piv !== i) { var t = M[i]; M[i] = M[piv]; M[piv] = t; }
      var d = M[i][i];
      for (j = 0; j < 2 * n; j++) M[i][j] /= d;
      for (k = 0; k < n; k++) {
        if (k === i) continue;
        var f = M[k][i];
        if (f === 0) continue;
        for (j = 0; j < 2 * n; j++) M[k][j] -= f * M[i][j];
      }
    }
    var Inv = [];
    for (i = 0; i < n; i++) Inv.push(M[i].slice(n));
    return Inv;
  }
  // Householder QR 求解最小二乘
  function qrSolve(X, y) {
    var n = X.length, k = X[0].length;
    var R = [], b = y.slice(), i, j;
    for (i = 0; i < n; i++) R.push(X[i].slice());
    for (j = 0; j < k; j++) {
      var norm = 0;
      for (i = j; i < n; i++) norm += R[i][j] * R[i][j];
      norm = Math.sqrt(norm);
      if (norm < 1e-13) continue;
      if (R[j][j] > 0) norm = -norm;
      var alpha = R[j][j] - norm;
      var v = new Array(n - j).fill(0);
      v[0] = alpha;
      for (i = j + 1; i < n; i++) v[i - j] = R[i][j];
      var vv = 0;
      for (i = 0; i < v.length; i++) vv += v[i] * v[i];
      if (vv < 1e-26) continue;
      for (var c = j; c < k; c++) {
        var s = 0;
        for (i = j; i < n; i++) s += v[i - j] * R[i][c];
        s = 2 * s / vv;
        for (i = j; i < n; i++) R[i][c] -= s * v[i - j];
      }
      var sy = 0;
      for (i = j; i < n; i++) sy += v[i - j] * b[i];
      sy = 2 * sy / vv;
      for (i = j; i < n; i++) b[i] -= sy * v[i - j];
      R[j][j] = norm;
    }
    var beta = new Array(k).fill(0);
    for (i = k - 1; i >= 0; i--) {
      var s2 = b[i];
      for (j = i + 1; j < k; j++) s2 -= R[i][j] * beta[j];
      beta[i] = Math.abs(R[i][i]) < 1e-13 ? 0 : s2 / R[i][i];
    }
    return beta;
  }

  /* ---------------- 核心拟合 ---------------- */
  function stars(p) { return p < 0.01 ? '***' : p < 0.05 ? '**' : p < 0.1 ? '*' : ''; }

  function fitCore(y, X, names, opts) {
    opts = opts || {};
    var n = y.length, k = X[0].length;
    var beta = qrSolve(X, y);
    var fitted = new Array(n), resid = new Array(n);
    for (var i = 0; i < n; i++) {
      fitted[i] = dot(X[i], beta);
      resid[i] = y[i] - fitted[i];
    }
    var ssr = 0;
    for (i = 0; i < n; i++) ssr += resid[i] * resid[i];
    var ybar = mean(y), sst = 0;
    for (i = 0; i < n; i++) { var d = y[i] - ybar; sst += d * d; }
    var df = n - k;
    if (df <= 0) throw new Error('观测数不足以估计该模型（N=' + n + '，参数=' + k + '）');
    var sigma2 = ssr / df;

    var A = xtx(X);
    var Ainv = inverse(A);
    if (!Ainv) throw new Error('解释变量存在完全共线性，请删除其中一个变量');

    var seType = opts.se || 'ols';
    var V = null, j, c;

    if (seType === 'ols') {
      V = [];
      for (j = 0; j < k; j++) {
        V.push(new Array(k));
        for (c = 0; c < k; c++) V[j][c] = Ainv[j][c] * sigma2;
      }
    } else if (seType === 'hc1' || seType === 'hc3' || seType === 'hc0') {
      var meat = [];
      for (j = 0; j < k; j++) meat.push(new Array(k).fill(0));
      for (i = 0; i < n; i++) {
        var w = resid[i] * resid[i];
        if (seType === 'hc3') {
          var hii = 0;
          for (j = 0; j < k; j++) {
            var s = 0;
            for (c = 0; c < k; c++) s += X[i][c] * Ainv[c][j];
            hii += X[i][j] * s;
          }
          var denom = 1 - hii;
          w = denom > 1e-8 ? w / (denom * denom) : w / 1e-8;
        }
        for (j = 0; j < k; j++) {
          var xj = X[i][j] * resid[i];
          if (seType === 'hc3') xj = X[i][j] * Math.sqrt(w);
          for (c = j; c < k; c++) {
            var xc = X[i][c] * resid[i];
            if (seType === 'hc3') xc = X[i][c] * Math.sqrt(w);
            meat[j][c] += xj * xc;
          }
        }
      }
      for (j = 0; j < k; j++) for (c = 0; c < j; c++) meat[j][c] = meat[c][j];
      var scale = seType === 'hc1' ? n / df : 1;
      V = [];
      for (j = 0; j < k; j++) {
        V.push(new Array(k).fill(0));
        for (c = 0; c < k; c++) {
          var val = 0;
          for (var a = 0; a < k; a++) for (var b = 0; b < k; b++) val += Ainv[j][a] * meat[a][b] * Ainv[b][c];
          V[j][c] = val * scale;
        }
      }
    } else if (seType === 'cluster') {
      var cl = opts.cluster;
      if (!cl) throw new Error('聚类标准误需要指定聚类变量');
      var groups = {}, order = [];
      for (i = 0; i < n; i++) {
        var g = cl[i];
        if (!groups[g]) { groups[g] = []; order.push(g); }
        groups[g].push(i);
      }
      var G = order.length;
      var score = [], jj, cc;
      for (var gi = 0; gi < G; gi++) {
        var idx = groups[order[gi]];
        var sg = new Array(k).fill(0);
        for (var t = 0; t < idx.length; t++) {
          var ii = idx[t];
          for (j = 0; j < k; j++) sg[j] += X[ii][j] * resid[ii];
        }
        score.push(sg);
      }
      var meatC = [];
      for (j = 0; j < k; j++) meatC.push(new Array(k).fill(0));
      for (gi = 0; gi < G; gi++) {
        for (j = 0; j < k; j++) for (cc = j; cc < k; cc++) meatC[j][cc] += score[gi][j] * score[gi][cc];
      }
      for (j = 0; j < k; j++) for (cc = 0; cc < j; cc++) meatC[j][cc] = meatC[cc][j];
      var corrDf = (G / (G - 1)) * ((n - 1) / df);
      V = [];
      for (j = 0; j < k; j++) {
        V.push(new Array(k).fill(0));
        for (cc = 0; cc < k; cc++) {
          var v2 = 0;
          for (var a2 = 0; a2 < k; a2++) for (var b2 = 0; b2 < k; b2++) v2 += Ainv[j][a2] * meatC[a2][b2] * Ainv[b2][cc];
          V[j][cc] = v2 * corrDf;
        }
      }
    } else {
      throw new Error('未知的标准误类型：' + seType);
    }

    var tc = tQuantile(0.05, df);
    var coefs = [];
    for (j = 0; j < k; j++) {
      var sej = Math.sqrt(Math.max(V[j][j], 0));
      var tj = sej > 0 ? beta[j] / sej : 0;
      var pj = tPvalue(tj, df);
      coefs.push({
        name: names[j], b: beta[j], se: sej, t: tj, p: pj,
        star: stars(pj), lo: beta[j] - tc * sej, hi: beta[j] + tc * sej
      });
    }
    var r2 = sst > 0 ? 1 - ssr / sst : NaN;
    return {
      coefs: coefs, n: n, k: k, df: df, ssr: ssr, sst: sst,
      r2: r2, r2adj: 1 - (1 - r2) * (n - 1) / df,
      sigma: Math.sqrt(sigma2), resid: resid, fitted: fitted,
      ymean: ybar, ysd: sd(y), vcov: V
    };
  }

  /* 描述性统计 */
  function describe(values) {
    var v = values.filter(function (x) { return typeof x === 'number' && isFinite(x); });
    var n = v.length;
    if (!n) return { n: 0, mean: NaN, sd: NaN, min: NaN, p25: NaN, p50: NaN, p75: NaN, max: NaN };
    var s = sortNum(v);
    return {
      n: n, mean: mean(v), sd: sd(v), min: s[0],
      p25: quantile(s, 0.25), p50: quantile(s, 0.5), p75: quantile(s, 0.75),
      max: s[n - 1], skew: skewness(v), kurt: kurtosis(v)
    };
  }

  /* 相关系数（成对完整样本） */
  function correlation(x, y) {
    var xs = [], ys = [];
    for (var i = 0; i < x.length; i++) {
      if (isFinite(x[i]) && isFinite(y[i])) { xs.push(x[i]); ys.push(y[i]); }
    }
    var n = xs.length;
    if (n < 3) return null;
    var mx = mean(xs), my = mean(ys), sxy = 0, sxx = 0, syy = 0;
    for (i = 0; i < n; i++) {
      var dx = xs[i] - mx, dy = ys[i] - my;
      sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    if (sxx <= 0 || syy <= 0) return null;
    var r = sxy / Math.sqrt(sxx * syy);
    r = Math.max(-1, Math.min(1, r));
    var t = r * Math.sqrt((n - 2) / Math.max(1e-12, 1 - r * r));
    return { r: r, n: n, p: tPvalue(t, n - 2) };
  }

  /* 方差膨胀因子 */
  function vif(X, names) {
    var k = X[0].length, out = [];
    for (var j = 0; j < k; j++) {
      var yv = [], Xo = [];
      for (var i = 0; i < X.length; i++) {
        yv.push(X[i][j]);
        var row = [1];
        for (var c = 0; c < k; c++) if (c !== j) row.push(X[i][c]);
        Xo.push(row);
      }
      var bw = qrSolve(Xo, yv), ssr = 0, m = mean(yv), sst = 0;
      for (i = 0; i < yv.length; i++) {
        var f = dot(Xo[i], bw), e = yv[i] - f;
        ssr += e * e; var d = yv[i] - m; sst += d * d;
      }
      var r2 = sst > 0 ? 1 - ssr / sst : 0;
      out.push({ name: names[j], vif: r2 >= 1 ? Infinity : 1 / (1 - r2), r2: r2 });
    }
    return out;
  }

  /* Breusch-Pagan 异方差检验（Koenker 形式） */
  function bpTest(resid, X) {
    var n = resid.length, Xa = [], e2 = [];
    var meanE2 = mean(resid.map(function (e) { return e * e; }));
    for (var i = 0; i < n; i++) {
      var row = [1];
      for (var j = 0; j < X[i].length; j++) row.push(X[i][j]);
      Xa.push(row);
      e2.push(resid[i] * resid[i] / meanE2);
    }
    var b = qrSolve(Xa, e2), ssr = 0, sst = 0, m = mean(e2);
    for (i = 0; i < n; i++) {
      var f = dot(Xa[i], b), d = e2[i] - f;
      ssr += d * d; var d2 = e2[i] - m; sst += d2 * d2;
    }
    var r2 = sst > 0 ? 1 - ssr / sst : 0;
    var lm = n * r2, df = Xa[0].length - 1;
    return { stat: lm, df: df, p: chi2Pvalue(lm, df), r2: r2 };
  }

  /* Jarque-Bera 正态性检验 */
  function jbTest(resid) {
    var n = resid.length;
    var S = skewness(resid), K = kurtosis(resid);
    var stat = n / 6 * (S * S + (K * K) / 4);
    return { stat: stat, df: 2, p: chi2Pvalue(stat, 2), skew: S, kurt: K };
  }

  /* 回归主入口 */
  function regress(spec) {
    // spec: {y: [], xcols: [[],...], xnames: [], fe: [{name, groups: []}], se, cluster, clusterName}
    var n = spec.y.length;
    if (!n) throw new Error('没有可用观测');
    var names = spec.xnames.slice();
    var X = [];
    for (var i = 0; i < n; i++) {
      var row = [1];
      for (var j = 0; j < spec.xcols.length; j++) row.push(spec.xcols[j][i]);
      X.push(row);
    }
    if (!spec.fe || !spec.fe.length) {
      var fullNames = ['常数项'].concat(names);
      var res = fitCore(spec.y, X, fullNames, spec);
      res.type = 'ols';
      res.fe = [];
      res.seType = spec.se || 'ols';
      res.clusterName = spec.clusterName || null;
      res.design = X;
      res.designNames = fullNames;
      return res;
    }

    // 高维固定效应：交替投影去均值
    var yt = spec.y.slice();
    var Xt = X.map(function (r) { return r.slice(); });
    var maxG = 0;
    for (var it = 0; it < 200; it++) {
      var maxDiff = 0;
      for (var f = 0; f < spec.fe.length; f++) {
        var groups = spec.fe[f].groups;
        var buckets = {}, order = [], kk;
        for (i = 0; i < n; i++) {
          var g = groups[i];
          if (!buckets[g]) { buckets[g] = []; order.push(g); }
          buckets[g].push(i);
        }
        for (var oi = 0; oi < order.length; oi++) {
          var idx = buckets[order[oi]];
          if (idx.length < 1) continue;
          var kx = Xt[0].length;
          var my = 0;
          for (kk = 0; kk < idx.length; kk++) my += yt[idx[kk]];
          my /= idx.length;
          for (kk = 0; kk < idx.length; kk++) {
            var prev = yt[idx[kk]];
            yt[idx[kk]] -= my;
            if (Math.abs(yt[idx[kk]] - prev) > maxDiff) maxDiff = Math.abs(yt[idx[kk]] - prev);
          }
          for (var c = 0; c < kx; c++) {
            var ms = 0;
            for (kk = 0; kk < idx.length; kk++) ms += Xt[idx[kk]][c];
            ms /= idx.length;
            for (kk = 0; kk < idx.length; kk++) Xt[idx[kk]][c] -= ms;
          }
        }
        maxG = Math.max(maxG, order.length);
      }
      if (maxDiff < 1e-11) break;
    }

    // 去掉截距列
    var Xw = Xt.map(function (r) { return r.slice(1); });
    var wnames = names.slice();
    var wres = fitCore(yt, Xw, wnames, spec);
    var absorbed = 0, absorbLabels = [];
    for (var q = 0; q < spec.fe.length; q++) {
      var gg = {}, cnt = 0;
      for (i = 0; i < n; i++) {
        var key = spec.fe[q].groups[i];
        if (!gg[key]) { gg[key] = 1; cnt++; }
      }
      absorbed += cnt - 1;
      absorbLabels.push(spec.fe[q].name + '（' + cnt + ' 组）');
    }
    absorbed += 1; // 固定效应模型保留一个公共截距
    wres.df = n - wres.k - absorbed;
    if (wres.df <= 0) throw new Error('固定效应吸收了过多自由度（N=' + n + '）');
    wres.sigma = Math.sqrt(wres.ssr / wres.df);
    // 稳健/聚类标准误的自由度校正：把吸收的固定效应自由度计入
    if (spec.se === 'ols' || spec.se === 'hc1' || spec.se === 'cluster') {
      var ratio = (n - wres.k) / wres.df;
      for (var si = 0; si < wres.coefs.length; si++) {
        wres.coefs[si].se *= Math.sqrt(ratio);
      }
      if (wres.vcov) {
        for (var vi = 0; vi < wres.vcov.length; vi++) {
          for (var vj = 0; vj < wres.vcov.length; vj++) wres.vcov[vi][vj] *= ratio;
        }
      }
    }
    // 用修正后的自由度重算 p 值与置信区间
    var tc = tQuantile(0.05, wres.df);
    for (var ci = 0; ci < wres.coefs.length; ci++) {
      var co = wres.coefs[ci];
      co.t = co.se > 0 ? co.b / co.se : 0;
      co.p = tPvalue(co.t, wres.df);
      co.star = stars(co.p);
      co.lo = co.b - tc * co.se;
      co.hi = co.b + tc * co.se;
    }
    wres.type = 'fe';
    wres.fe = absorbLabels;
    wres.within = true;
    wres.seType = spec.se || 'ols';
    wres.clusterName = spec.clusterName || null;
    wres.design = Xw;
    wres.designNames = wnames;
    wres.r2adj = 1 - (1 - wres.r2) * (n - 1) / wres.df;
    return wres;
  }

  /* 2SLS 工具变量估计 */
  function ivreg(spec) {
    // spec: {y, exog: [[]], exogNames, endog: [[]], endogNames, inst: [[]], instNames, se, cluster}
    var n = spec.y.length;
    var ne = spec.endog.length, nx = (spec.exog || []).length, nz = spec.inst.length;
    if (!ne) throw new Error('请指定内生解释变量');
    if (nz < ne) throw new Error('工具变量个数不能少于内生变量个数');

    function buildRow(vals) {
      var r = [1];
      for (var i = 0; i < vals.length; i++) r.push(vals[i]);
      return r;
    }
    var X = [], Z = [], i, j;
    for (i = 0; i < n; i++) {
      var rx = [1];
      for (j = 0; j < nx; j++) rx.push(spec.exog[j][i]);
      X.push(rx);
      var rz = [1];
      for (j = 0; j < nx; j++) rz.push(spec.exog[j][i]);
      for (j = 0; j < nz; j++) rz.push(spec.inst[j][i]);
      Z.push(rz);
    }
    var endogX = spec.endog.map(function (c) { return c; });
    if (!inverse(xtx(Z))) throw new Error('工具变量与控制变量完全共线（请检查是否重复列入了同一个变量）');
    var Xfull = X.map(function (r, idx) {
      var rr = r.slice();
      for (var e = 0; e < ne; e++) rr.push(endogX[e][idx]);
      return rr;
    });
    // 第一阶段
    var fittedEndog = [], firstF = [];
    for (var e2 = 0; e2 < ne; e2++) {
      var be = qrSolve(Z, spec.endog[e2]);
      var fit = [];
      for (i = 0; i < n; i++) fit.push(dot(Z[i], be));
      fittedEndog.push(fit);
      // 排除性工具变量的联合显著性 F
      var Zres = Z.map(function (r) {
        var rr = [];
        for (var c = 0; c < r.length; c++) if (c < nx + 1) rr.push(r[c]);
        return rr;
      });
      var br = qrSolve(Zres, spec.endog[e2]);
      var ssrU = 0, ssrR = 0;
      var mEnd = mean(spec.endog[e2]);
      for (i = 0; i < n; i++) {
        var eu = spec.endog[e2][i] - dot(Z[i], be);
        var er = spec.endog[e2][i] - dot(Zres[i], br);
        ssrU += eu * eu; ssrR += er * er;
      }
      var q = nz, dfu = n - Z[0].length;
      firstF.push(((ssrR - ssrU) / q) / (ssrU / dfu));
    }
    var Xhat = [];
    for (i = 0; i < n; i++) {
      var rh = [];
      for (j = 0; j < nx + 1; j++) rh.push(Xfull[i][j]);
      for (var e3 = 0; e3 < ne; e3++) rh.push(fittedEndog[e3][i]);
      Xhat.push(rh);
    }
    var beta = qrSolve(Xhat, spec.y);
    var resid = [], fitted = [];
    for (i = 0; i < n; i++) {
      fitted.push(dot(Xfull[i], beta));
      resid.push(spec.y[i] - fitted[i]);
    }
    var ssr = 0;
    for (i = 0; i < n; i++) ssr += resid[i] * resid[i];
    var mY = mean(spec.y), sst = 0;
    for (i = 0; i < n; i++) { var dd = spec.y[i] - mY; sst += dd * dd; }
    var k = Xhat[0].length, df = n - k;
    var A = xtx(Xhat), Ainv = inverse(A);
    if (!Ainv) throw new Error('工具变量设定导致矩阵奇异');
    var sigma2 = ssr / df;
    var V = [], jj, cc;
    if (!spec.se || spec.se === 'ols') {
      for (jj = 0; jj < k; jj++) {
        V.push(new Array(k));
        for (cc = 0; cc < k; cc++) V[jj][cc] = Ainv[jj][cc] * sigma2;
      }
    } else if (spec.se === 'hc1' || spec.se === 'hc0' || spec.se === 'hc3') {
      var meat = [];
      for (jj = 0; jj < k; jj++) meat.push(new Array(k).fill(0));
      for (i = 0; i < n; i++) {
        var w = resid[i] * resid[i];
        if (spec.se === 'hc3') {
          var hii = 0;
          for (jj = 0; jj < k; jj++) {
            var srow = 0;
            for (cc = 0; cc < k; cc++) srow += Xhat[i][cc] * Ainv[cc][jj];
            hii += Xhat[i][jj] * srow;
          }
          var den = 1 - hii;
          w = den > 1e-8 ? w / (den * den) : w / 1e-8;
        }
        for (jj = 0; jj < k; jj++) for (cc = jj; cc < k; cc++) meat[jj][cc] += Xhat[i][jj] * Xhat[i][cc] * w;
      }
      for (jj = 0; jj < k; jj++) for (cc = 0; cc < jj; cc++) meat[jj][cc] = meat[cc][jj];
      var sc = spec.se === 'hc1' ? n / df : 1;
      for (jj = 0; jj < k; jj++) {
        V.push(new Array(k).fill(0));
        for (cc = 0; cc < k; cc++) {
          var val = 0;
          for (var a = 0; a < k; a++) for (var b = 0; b < k; b++) val += Ainv[jj][a] * meat[a][b] * Ainv[b][cc];
          V[jj][cc] = val * sc;
        }
      }
    } else if (spec.se === 'cluster') {
      var groups = {}, order = [];
      for (i = 0; i < n; i++) {
        var g = spec.cluster[i];
        if (!groups[g]) { groups[g] = []; order.push(g); }
        groups[g].push(i);
      }
      var G = order.length, score = [];
      for (var gi = 0; gi < G; gi++) {
        var sg = new Array(k).fill(0);
        var idx = groups[order[gi]];
        for (var t = 0; t < idx.length; t++) {
          for (jj = 0; jj < k; jj++) sg[jj] += Xhat[idx[t]][jj] * resid[idx[t]];
        }
        score.push(sg);
      }
      var meatC = [];
      for (jj = 0; jj < k; jj++) meatC.push(new Array(k).fill(0));
      for (gi = 0; gi < G; gi++) for (jj = 0; jj < k; jj++) for (cc = jj; cc < k; cc++) meatC[jj][cc] += score[gi][jj] * score[gi][cc];
      for (jj = 0; jj < k; jj++) for (cc = 0; cc < jj; cc++) meatC[jj][cc] = meatC[cc][jj];
      var cd = (G / (G - 1)) * ((n - 1) / df);
      for (jj = 0; jj < k; jj++) {
        V.push(new Array(k).fill(0));
        for (cc = 0; cc < k; cc++) {
          var val2 = 0;
          for (var a2 = 0; a2 < k; a2++) for (var b2 = 0; b2 < k; b2++) val2 += Ainv[jj][a2] * meatC[a2][b2] * Ainv[b2][cc];
          V[jj][cc] = val2 * cd;
        }
      }
    } else {
      throw new Error('未知的标准误类型');
    }
    var tc2 = tQuantile(0.05, df);
    var names = ['常数项'].concat(spec.exogNames || [], spec.endogNames);
    var coefs = [];
    for (jj = 0; jj < k; jj++) {
      var se = Math.sqrt(Math.max(V[jj][jj], 0));
      var tv = se > 0 ? beta[jj] / se : 0;
      var pv = tPvalue(tv, df);
      coefs.push({ name: names[jj], b: beta[jj], se: se, t: tv, p: pv, star: stars(pv), lo: beta[jj] - tc2 * se, hi: beta[jj] + tc2 * se });
    }
    var r2 = sst > 0 ? 1 - ssr / sst : NaN;
    // 过度识别检验（Sargan）：工具变量数多于内生变量时可用
    var sargan = NaN, sarganDf = nz - ne, sarganP = NaN;
    if (sarganDf > 0) {
      var bz = qrSolve(Z, resid), ssrZ = 0;
      for (i = 0; i < n; i++) {
        var ez = resid[i] - dot(Z[i], bz);
        ssrZ += ez * ez;
      }
      sargan = ssr > 0 ? n * (1 - ssrZ / ssr) : NaN;
      sarganP = isFinite(sargan) ? chi2Pvalue(sargan, sarganDf) : NaN;
    }
    return {
      type: 'iv', coefs: coefs, n: n, k: k, df: df, r2: r2,
      r2adj: 1 - (1 - r2) * (n - 1) / df, sigma: Math.sqrt(sigma2),
      resid: resid, fitted: fitted, ymean: mY, ysd: sd(spec.y), fe: [],
      seType: spec.se || 'ols', clusterName: spec.clusterName || null,
      firstF: firstF, sargan: sargan, sarganDf: sarganDf, sarganP: sarganP,
      design: Xfull, designNames: names
    };
  }

  var API = {
    mean: mean, sd: sd, quantile: quantile, describe: describe, correlation: correlation,
    normCdf: normCdf, tPvalue: tPvalue, chi2Pvalue: chi2Pvalue, tQuantile: tQuantile,
    regress: regress, ivreg: ivreg, vif: vif, bpTest: bpTest, jbTest: jbTest, stars: stars,
    dot: dot, sortNum: sortNum, lgamma: lgamma, ibeta: ibeta,
    xtx: xtx, inverse: inverse, qrSolve: qrSolve, fitCore: fitCore
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.MLStats = API;
})(typeof window !== 'undefined' ? window : globalThis);
