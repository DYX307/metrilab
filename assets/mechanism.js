/* MetriLab 机制检验：调节效应（交互项、简单斜率、Bootstrap 区间）与中介效应（逐步法、Sobel、Bootstrap 间接效应） */
(function (global) {
  'use strict';
  var B = global.MLStats;

  function center(v) {
    var m = B.mean(v);
    return v.map(function (x) { return x - m; });
  }
  function subset(vals, keep) {
    var out = new Array(keep.length);
    for (var i = 0; i < keep.length; i++) out[i] = vals[keep[i]];
    return out;
  }
  function fit(y, xcols, names, opt) {
    return B.regress({
      y: y, xcols: xcols, xnames: names, fe: opt.fe || [],
      se: opt.se || 'ols', cluster: opt.cluster || null, clusterName: opt.clusterName || null
    });
  }
  function coef(res, name) {
    for (var i = 0; i < res.coefs.length; i++) if (res.coefs[i].name === name) return res.coefs[i];
    return null;
  }
  function cidx(res, name) {
    for (var i = 0; i < res.coefs.length; i++) if (res.coefs[i].name === name) return i;
    return -1;
  }
  function normalP(z) { return 2 * (1 - B.normCdf(Math.abs(z))); }

  function resample(n, groups, rand) {
    var out = [], i;
    if (!groups) {
      for (i = 0; i < n; i++) out.push(Math.floor(rand() * n));
      return out;
    }
    var bk = {}, keys = [];
    for (i = 0; i < n; i++) {
      var g = groups[i];
      if (!bk[g]) { bk[g] = []; keys.push(g); }
      bk[g].push(i);
    }
    for (var s = 0; s < keys.length; s++) {
      out = out.concat(bk[keys[Math.floor(rand() * keys.length)]]);
    }
    return out;
  }

  /* ============ 调节效应 ============ */
  function moderation(opt) {
    var n = opt.y.length;
    var xr = opt.x, mr = opt.mod;
    var x = opt.center === false ? xr.slice() : center(xr);
    var m = opt.center === false ? mr.slice() : center(mr);
    var xm = x.map(function (v, i) { return v * m[i]; });
    var names = ['核心变量', '调节变量', '交互项'].concat(opt.ctrlNames || []);
    var xcols = [x, m, xm].concat(opt.controls || []);
    var res = fit(opt.y, xcols, names, opt);
    var ix = cidx(res, '交互项'), jx = cidx(res, '核心变量');
    if (ix < 0 || jx < 0) throw new Error('交互项估计失败，请检查变量是否取值单一');
    var inter = res.coefs[ix];
    var sdM = B.sd(mr);
    var V = res.vcov || null;
    var slopes = [];
    [['低调节（M − 1 SD）', -sdM], ['均值处（M）', 0], ['高调节（M + 1 SD）', sdM]].forEach(function (row) {
      var k = row[1];
      var b = res.coefs[jx].b + inter.b * k;
      var se = NaN;
      if (V) {
        var v = V[jx][jx] + k * k * V[ix][ix] + 2 * k * V[jx][ix];
        se = Math.sqrt(Math.max(v, 0));
      }
      var t = se > 0 ? b / se : NaN;
      slopes.push({ label: row[0], k: k, b: b, se: se, t: t, p: isFinite(t) ? B.tPvalue(t, res.df) : NaN });
    });

    // 交互项系数的 Bootstrap 区间
    var boot = null, Bn = opt.boot || 200;
    if (Bn > 0) {
      var rand = (global.MLRobust && global.MLRobust.rng ? global.MLRobust.rng(opt.seed || 20260101) : Math.random);
      var draws = [];
      for (var d = 0; d < Bn; d++) {
        var keep = resample(n, opt.groups, rand);
        var fe = (opt.fe || []).map(function (f) {
          return { name: f.name, groups: subset(f.groups, keep) };
        });
        var r2 = fit(subset(opt.y, keep), xcols.map(function (c) { return subset(c, keep); }), names,
          { fe: fe, se: opt.se, cluster: opt.cluster ? subset(opt.cluster, keep) : null });
        var c2 = coef(r2, '交互项');
        if (c2 && isFinite(c2.b)) draws.push(c2.b);
      }
      if (draws.length >= 20) {
        var srt = draws.slice().sort(function (a, b) { return a - b; });
        var lo = global.MLRobust ? global.MLRobust.quantile(srt, 0.025) : srt[Math.floor(0.025 * srt.length)];
        var hi = global.MLRobust ? global.MLRobust.quantile(srt, 0.975) : srt[Math.floor(0.975 * srt.length)];
        var seB = B.sd(draws);
        boot = {
          B: draws.length, se: seB, lo: lo, hi: hi,
          p: seB > 0 ? normalP(inter.b / seB) : NaN, draws: draws
        };
      }
    }
    return { res: res, inter: inter, slopes: slopes, boot: boot, sdMod: sdM, center: opt.center !== false };
  }

  /* ============ 中介效应 ============ */
  function mediation(opt) {
    var n = opt.y.length;
    var baseNames = ['核心变量'].concat(opt.ctrlNames || []);
    var baseX = [opt.x].concat(opt.controls || []);
    var eqC = fit(opt.y, baseX, baseNames, opt);
    var eqA = fit(opt.med, baseX, baseNames, opt);
    var eqB = fit(opt.y, [opt.x, opt.med].concat(opt.controls || []),
      ['核心变量', '中介变量'].concat(opt.ctrlNames || []), opt);

    var cC = coef(eqC, '核心变量'), aC = coef(eqA, '核心变量');
    var bC = coef(eqB, '中介变量'), cpC = coef(eqB, '核心变量');
    var indirect = aC.b * bC.b;
    var sobelSe = Math.sqrt(bC.b * bC.b * aC.se * aC.se + aC.b * aC.b * bC.se * bC.se +
      aC.se * aC.se * bC.se * bC.se);
    var sobelZ = sobelSe > 0 ? indirect / sobelSe : NaN;

    var boot = null, Bn = opt.boot || 200;
    if (Bn > 0) {
      var rand = (global.MLRobust && global.MLRobust.rng ? global.MLRobust.rng(opt.seed || 20260101) : Math.random);
      var draws = [];
      for (var d = 0; d < Bn; d++) {
        var keep = resample(n, opt.groups, rand);
        var fe = (opt.fe || []).map(function (f) {
          return { name: f.name, groups: subset(f.groups, keep) };
        });
        var o2 = {
          fe: fe, se: opt.se,
          cluster: opt.cluster ? subset(opt.cluster, keep) : null
        };
        var ya = subset(opt.y, keep), ma = subset(opt.med, keep);
        var xa = baseX.map(function (c) { return subset(c, keep); });
        var ra = fit(ma, xa, baseNames, o2);
        var rb = fit(ya, [subset(opt.x, keep), ma].concat((opt.controls || []).map(function (c) { return subset(c, keep); })),
          ['核心变量', '中介变量'].concat(opt.ctrlNames || []), o2);
        var aa = coef(ra, '核心变量'), bb = coef(rb, '中介变量');
        if (aa && bb && isFinite(aa.b) && isFinite(bb.b)) draws.push(aa.b * bb.b);
      }
      if (draws.length >= 20) {
        var srt = draws.slice().sort(function (a, b) { return a - b; });
        var lo = global.MLRobust ? global.MLRobust.quantile(srt, 0.025) : srt[Math.floor(0.025 * srt.length)];
        var hi = global.MLRobust ? global.MLRobust.quantile(srt, 0.975) : srt[Math.floor(0.975 * srt.length)];
        boot = {
          B: draws.length, se: B.sd(draws), lo: lo, hi: hi, draws: draws,
          significant: lo > 0 || hi < 0
        };
      }
    }
    return {
      eqC: eqC, eqA: eqA, eqB: eqB,
      c: cC, a: aC, b: bC, cp: cpC,
      indirect: indirect, sobelZ: sobelZ, sobelP: isFinite(sobelZ) ? normalP(sobelZ) : NaN,
      prop: cC.b !== 0 ? indirect / cC.b : NaN,
      boot: boot
    };
  }

  global.MLEffect = { moderation: moderation, mediation: mediation };
})(window);
