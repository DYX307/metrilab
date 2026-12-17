/* MetriLab 政策评估（DID）
 * 两期 / 多期（交错）/ 连续强度处理，事件研究与平行趋势检验，
 * Callaway–Sant'Anna 分组-时期估计与 Sun–Abraham 交互加权，
 * PSM-DID（倾向得分匹配）、三重差分 DDD、安慰剂检验。
 * 依赖 MLStats（回归、分布函数、矩阵求逆）与 MLEcon（Logit 倾向得分）。
 */
(function (global) {
  'use strict';
  var B = global.MLStats;

  /* ---------------- 基础工具 ---------------- */
  function mean(a) {
    var s = 0, n = 0;
    for (var i = 0; i < a.length; i++) if (isFinite(a[i])) { s += a[i]; n++; }
    return n ? s / n : NaN;
  }
  function variance(a) {
    var m = mean(a), s = 0, n = 0;
    for (var i = 0; i < a.length; i++) {
      if (!isFinite(a[i])) continue;
      s += (a[i] - m) * (a[i] - m); n++;
    }
    return n > 1 ? s / (n - 1) : NaN;
  }
  function sd(a) { return Math.sqrt(variance(a)); }
  function quantile(arr, q) {
    var v = arr.filter(isFinite).slice().sort(function (a, b) { return a - b; });
    if (!v.length) return NaN;
    var pos = (v.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return lo === hi ? v[lo] : v[lo] + (v[hi] - v[lo]) * (pos - lo);
  }
  function uniqNums(a) {
    var seen = {}, out = [];
    for (var i = 0; i < a.length; i++) {
      var v = Number(a[i]);
      if (!isFinite(v) || seen[v]) continue;
      seen[v] = 1; out.push(v);
    }
    return out.sort(function (x, y) { return x - y; });
  }
  function findCoef(res, name) {
    for (var i = 0; i < res.coefs.length; i++) if (res.coefs[i].name === name) return res.coefs[i];
    return null;
  }
  function coefIndex(res, name) {
    for (var i = 0; i < res.coefs.length; i++) if (res.coefs[i].name === name) return i;
    return -1;
  }
  function logistic(x) {
    var z = Math.max(-35, Math.min(35, x));
    return 1 / (1 + Math.exp(-z));
  }
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a += 0x6D2B79F5;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(a, rand) {
    var v = a.slice();
    for (var i = v.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var t = v[i]; v[i] = v[j]; v[j] = t;
    }
    return v;
  }
  function normalP(z) {
    return isFinite(z) ? 2 * (1 - B.normCdf(Math.abs(z))) : NaN;
  }

  /* ---------------- 数据整理 ---------------- */
  /* d: {y, time, entity, treat, post, first, intensity, controls[[..]], controlNames,
   *      type:'two'|'staggered'|'continuous', se, cluster, clusterName} */
  function filterRows(d, pred) {
    var out = {
      y: [], time: [], entity: [], treat: [], post: [], first: [], intensity: [],
      controls: (d.controlNames || []).map(function () { return []; }),
      controlNames: d.controlNames || [], type: d.type, se: d.se,
      cluster: d.cluster ? [] : null, clusterName: d.clusterName
    };
    for (var i = 0; i < d.y.length; i++) {
      if (!pred(i)) continue;
      out.y.push(d.y[i]); out.time.push(d.time[i]); out.entity.push(d.entity[i]);
      out.treat.push(d.treat[i]); out.post.push(d.post[i]);
      out.first.push(d.first[i]); out.intensity.push(d.intensity[i]);
      for (var c = 0; c < out.controls.length; c++) out.controls[c].push(d.controls[c][i]);
      if (d.cluster) out.cluster.push(d.cluster[i]);
    }
    return out;
  }

  function didVar(d) {
    var n = d.y.length, out = new Array(n);
    for (var i = 0; i < n; i++) {
      if (d.type === 'staggered') out[i] = (d.first[i] > 0 && d.time[i] >= d.first[i]) ? 1 : 0;
      else if (d.type === 'continuous') out[i] = d.intensity[i] * d.post[i];
      else out[i] = d.treat[i] * d.post[i];
    }
    return out;
  }

  function fit(d, xcols, names) {
    return B.regress({
      y: d.y, xcols: xcols, xnames: names,
      fe: [{ name: '个体', groups: d.entity }, { name: '时间', groups: d.time.map(String) }],
      se: d.se, cluster: d.cluster, clusterName: d.clusterName
    });
  }

  /* 逐个剔除样本最少的虚拟变量，直到可识别 */
  function fitDrop(d, cols, labels, extraCols, extraNames) {
    var keep = [];
    for (var i = 0; i < cols.length; i++) keep.push(i);
    for (var attempt = 0; attempt < 10; attempt++) {
      var use = keep.map(function (k) { return cols[k]; }).concat(extraCols || []);
      var nm = keep.map(function (k) { return labels[k]; }).concat(extraNames || []);
      try {
        return { res: fit(d, use, nm), keep: keep.slice() };
      } catch (e) {
        if (!keep.length) throw e;
        var worst = keep[0], least = Infinity;
        keep.forEach(function (k) {
          var s = 0;
          for (var j = 0; j < cols[k].length; j++) s += cols[k][j];
          if (s < least) { least = s; worst = k; }
        });
        keep = keep.filter(function (k) { return k !== worst; });
      }
    }
    throw new Error('事件时点虚拟变量过多，请缩短事件窗口');
  }

  function waldTest(res, idxs) {
    if (!idxs.length || !res.vcov) return null;
    var k = idxs.length;
    var b = idxs.map(function (j) { return res.coefs[j].b; });
    var Vs = idxs.map(function (j) { return idxs.map(function (m) { return res.vcov[j][m]; }); });
    var Vi = B.inverse(Vs);
    if (!Vi) return null;
    var stat = 0;
    for (var i = 0; i < k; i++) for (var j = 0; j < k; j++) stat += b[i] * Vi[i][j] * b[j];
    return { chi2: stat, df: k, p: B.chi2Pvalue(stat, k) };
  }

  /* ---------------- 基准 TWFE ---------------- */
  function twoway(d) {
    var D = didVar(d);
    var cols = [D].concat(d.controls || []);
    var names = ['DID 处理效应'].concat(d.controlNames || []);
    var res = fit(d, cols, names);
    var coef = findCoef(res, 'DID 处理效应');
    var cells = null;
    if (d.type === 'two') {
      var tp = [], tq = [], cp = [], cq = [];
      for (var i = 0; i < d.y.length; i++) {
        var isT = d.treat[i] > 0.5, isP = d.post[i] > 0.5;
        if (isT && !isP) tp.push(d.y[i]);
        else if (isT && isP) tq.push(d.y[i]);
        else if (!isT && !isP) cp.push(d.y[i]);
        else cq.push(d.y[i]);
      }
      cells = {
        tp: mean(tp), tq: mean(tq), cp: mean(cp), cq: mean(cq),
        ntp: tp.length, ntq: tq.length, ncp: cp.length, ncq: cq.length,
        d1: mean(tq) - mean(tp), d2: mean(cq) - mean(cp)
      };
      cells.did = cells.d1 - cells.d2;
    }
    var ents = {}, nT = 0, nC = 0;
    for (i = 0; i < d.entity.length; i++) {
      if (ents[d.entity[i]]) continue;
      ents[d.entity[i]] = 1;
      if (d.type === 'staggered' ? d.first[i] > 0 : d.treat[i] > 0.5) nT++; else nC++;
    }
    return { res: res, coef: coef, cells: cells, n: d.y.length, nTreated: nT, nControl: nC };
  }

  /* ---------------- 事件研究 ---------------- */
  function policyFirst(d) {
    if (d.type === 'staggered') {
      return d.first.map(function (v) { return v > 0 ? Math.round(v) : 0; });
    }
    if (d.type === 'two') {
      var py = Infinity;
      for (var i = 0; i < d.y.length; i++) {
        if (d.treat[i] > 0.5 && d.post[i] > 0.5) py = Math.min(py, d.time[i]);
      }
      if (!isFinite(py)) throw new Error('两期设定里没有「处理组×政策后」的观测，请检查处理变量与时期变量');
      return d.treat.map(function (tr) { return tr > 0.5 ? py : 0; });
    }
    throw new Error('连续强度处理不适用事件研究，请改用「多期」设定');
  }

  function eventSpecs(pre, post) {
    var preN = Math.max(2, pre), postN = Math.max(1, post);
    var specs = [{ label: '≤' + (-preN), lo: true, k: -preN }];
    for (var k = -preN + 1; k <= -2; k++) specs.push({ label: String(k), k: k });
    for (k = 0; k <= postN - 1; k++) specs.push({ label: String(k), k: k });
    specs.push({ label: '≥' + postN, hi: true, k: postN });
    return specs;
  }

  function eventStudy(d, pre, post) {
    var first = policyFirst(d);
    var rel = first.map(function (f, i) { return f > 0 ? d.time[i] - f : null; });
    var specs = eventSpecs(pre, post);
    var cols = [], labels = [], kept = [];
    specs.forEach(function (sp) {
      var v = new Array(d.y.length);
      var cnt = 0;
      for (var i = 0; i < d.y.length; i++) {
        var r = rel[i], val = 0;
        if (r != null) {
          if (sp.lo) val = r <= sp.k ? 1 : 0;
          else if (sp.hi) val = r >= sp.k ? 1 : 0;
          else val = r === sp.k ? 1 : 0;
        }
        v[i] = val; cnt += val;
      }
      if (cnt > 0) { cols.push(v); labels.push('τ=' + sp.label); kept.push(sp); }
    });
    if (!cols.length) throw new Error('事件窗口内没有可估计的时点，请放大窗口或检查政策年份');
    var out = fitDrop(d, cols, labels, d.controls,
      (d.controlNames || []).map(function (n) { return n; }));
    var res = out.res;
    var points = [];
    out.keep.forEach(function (k, pos) {
      var c = res.coefs[pos];
      points.push({
        k: kept[k].k, label: kept[k].label, bin: !!(kept[k].lo || kept[k].hi),
        b: c.b, se: c.se, p: c.p, lo: c.lo, hi: c.hi
      });
    });
    var preIdx = [];
    points.forEach(function (p, i) { if (p.k < 0) preIdx.push(i); });
    var preTest = waldTest(res, preIdx);
    var ref = 0;
    var hasNever = false;
    for (var i = 0; i < first.length; i++) if (!first[i]) { hasNever = true; break; }
    return {
      res: res, points: points, preTest: preTest, hasNever: hasNever,
      nGroups: uniqNums(first.filter(function (f) { return f > 0; })).length,
      refPeriod: -1
    };
  }

  /* ---------------- 平行趋势检验 ---------------- */
  function parallel(d, pre, post) {
    var first = policyFirst(d), i;
    var es = eventStudy(d, pre, post);
    var prePts = es.points.filter(function (p) { return p.k < 0; });
    if (!prePts.length) throw new Error('事件窗口内没有前置期系数，请把前置窗口设为 2 期以上');

    /* 政策前样本：处理组与对照组是否存在不同的线性时间趋势 */
    var startYear = Infinity, pyTwo = null;
    if (d.type === 'two') {
      var pyMin = Infinity;
      for (i = 0; i < d.y.length; i++) {
        if (d.treat[i] > 0.5 && d.post[i] > 0.5 && d.time[i] < pyMin) pyMin = d.time[i];
      }
      pyTwo = isFinite(pyMin) ? pyMin : null;
    } else {
      for (i = 0; i < d.y.length; i++) if (d.first[i] > 0 && d.first[i] < startYear) startYear = d.first[i];
    }
    var sy = [], st = [], sent = [], sgrp = [], stime = [], sc = [], scl = [];
    for (i = 0; i < d.y.length; i++) {
      var isPre = d.type === 'two' ? (pyTwo != null && d.time[i] < pyTwo)
        : (isFinite(startYear) && d.time[i] < startYear);
      if (!isPre) continue;
      sy.push(d.y[i]); st.push(d.time[i]); sent.push(d.entity[i]);
      sgrp.push(d.type === 'two' ? (d.treat[i] > 0.5 ? 1 : 0) : (d.first[i] > 0 ? 1 : 0));
      stime.push(d.time[i]);
      for (var c = 0; c < d.controls.length; c++) sc[c] = (sc[c] || []).concat([d.controls[c][i]]);
      if (d.cluster) scl.push(d.cluster[i]);
    }
    var slope = null;
    var hasG0 = false, hasG1 = false;
    for (i = 0; i < sgrp.length; i++) { if (sgrp[i]) hasG1 = true; else hasG0 = true; }
    if (sy.length >= 18 && hasG0 && hasG1) {
      var tbar = 0;
      for (i = 0; i < stime.length; i++) tbar += stime[i];
      tbar /= stime.length;
      var sx = sgrp.map(function (g, j) { return g * (stime[j] - tbar); });
      var varying = false;
      for (i = 1; i < sx.length; i++) if (sx[i] !== sx[0]) { varying = true; break; }
      if (varying) {
        try {
          var sres = B.regress({
            y: sy, xcols: [sx].concat(sc), xnames: ['处理组×时间趋势'].concat(d.controlNames || []),
            fe: [{ name: '个体', groups: sent }, { name: '时间', groups: st.map(String) }],
            se: d.se, cluster: d.se === 'cluster' ? scl : null, clusterName: d.clusterName
          });
          var s0 = sres.coefs[0];
          slope = { b: s0.b, se: s0.se, t: s0.t, p: s0.p, lo: s0.lo, hi: s0.hi, n: sres.n };
        } catch (e) { slope = null; }
      }
    }
    var preStart = d.type === 'two' ? pyTwo : (isFinite(startYear) ? startYear : null);

    var saPre = null;
    if (d.type === 'staggered') {
      try { saPre = sanbraham(d, pre, post).preTest; } catch (e) { saPre = null; }
    }

    var joint = es.preTest;
    var checks = [];
    if (d.type === 'staggered' && saPre) checks.push(saPre.p >= 0.1);
    else if (joint) checks.push(joint.p >= 0.1);
    if (slope) checks.push(slope.p >= 0.1);
    var verdict = !checks.length ? '样本不足' : (checks.every(Boolean) ? '通过' : '未通过');

    return {
      points: es.points, prePoints: prePts, joint: joint, slope: slope, saPre: saPre,
      nGroups: es.nGroups, nPre: prePts.length, stagger: d.type === 'staggered',
      refPeriod: -1, preStart: preStart, verdict: verdict
    };
  }

  /* 事件研究折线图（横轴相对时点，纵轴系数与 95% 区间） */
  function eventSvg(points, title) {
    if (!points.length) return '';
    var W = 760, H = 300, padL = 58, padR = 22, padT = 34, padB = 44;
    var ks = points.map(function (p) { return p.k; });
    var minK = Math.min.apply(null, ks), maxK = Math.max.apply(null, ks);
    if (minK === maxK) { minK -= 1; maxK += 1; }
    var lo = 0, hi = 0;
    points.forEach(function (p) {
      if (isFinite(p.lo)) lo = Math.min(lo, p.lo);
      if (isFinite(p.hi)) hi = Math.max(hi, p.hi);
    });
    if (hi - lo < 1e-10) { lo -= 0.01; hi += 0.01; }
    var pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    function X(k) { return padL + (k - minK) / (maxK - minK) * (W - padL - padR); }
    function Y(v) { return H - padB - (v - lo) / (hi - lo) * (H - padT - padB); }
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">';
    out += '<text x="' + padL + '" y="16" style="font-size:11px;fill:#64748B">' +
      (title || '事件研究：相对政策时点的系数与 95% 置信区间') + '</text>';
    // 网格
    for (var g = 0; g <= 4; g++) {
      var vv = lo + (hi - lo) * g / 4;
      out += '<line x1="' + padL + '" y1="' + Y(vv) + '" x2="' + (W - padR) + '" y2="' + Y(vv) +
        '" stroke="#EDF2F7"/>';
      out += '<text x="' + (padL - 8) + '" y="' + (Y(vv) + 3.5) + '" text-anchor="end" style="font-size:10px;fill:#94A3B8">' +
        vv.toFixed(2) + '</text>';
    }
    out += '<line x1="' + padL + '" y1="' + Y(0) + '" x2="' + (W - padR) + '" y2="' + Y(0) + '" stroke="#AFC2D4"/>';
    out += '<line x1="' + padL + '" y1="' + Y(0) + '" x2="' + padL + '" y2="' + (H - padB) + '" stroke="#CBD8E5"/>';
    // 政策后阴影
    if (minK < 0 && maxK > 0) {
      out += '<rect x="' + X(-0.5) + '" y="' + padT + '" width="' + (X(maxK) - X(-0.5)) +
        '" height="' + (H - padT - padB) + '" fill="#F3F8FD"/>';
    }
    points.forEach(function (p) {
      var cx = X(p.k);
      out += '<line x1="' + cx + '" y1="' + Y(p.lo) + '" x2="' + cx + '" y2="' + Y(p.hi) +
        '" stroke="#1B4F8A" stroke-width="1.4"/>';
      out += '<line x1="' + (cx - 3.5) + '" y1="' + Y(p.lo) + '" x2="' + (cx + 3.5) + '" y2="' + Y(p.lo) +
        '" stroke="#1B4F8A" stroke-width="1.4"/>';
      out += '<line x1="' + (cx - 3.5) + '" y1="' + Y(p.hi) + '" x2="' + (cx + 3.5) + '" y2="' + Y(p.hi) +
        '" stroke="#1B4F8A" stroke-width="1.4"/>';
      out += '<circle cx="' + cx + '" cy="' + Y(p.b) + '" r="4" fill="' + (p.k < 0 ? '#93B4D2' : '#1B4F8A') + '"/>';
      out += '<text x="' + cx + '" y="' + (H - padB + 18) + '" text-anchor="middle" style="font-size:10.5px;fill:#64748B">' +
        (p.bin ? p.label : p.k) + '</text>';
    });
    out += '<text x="' + (W / 2) + '" y="' + (H - 8) + '" text-anchor="middle" style="font-size:10.5px;fill:#94A3B8">相对政策实施年份（-1 为基准期）</text>';
    out += '</svg>';
    return out;
  }

  /* ---------------- Callaway–Sant'Anna ---------------- */
  function recordsFrom(d) {
    var map = {}, order = [];
    for (var i = 0; i < d.y.length; i++) {
      var key = d.entity[i];
      var rec = map[key];
      if (!rec) {
        rec = map[key] = { first: 0, y: {} };
        order.push(rec);
      }
      var f = d.first[i] > 0 ? Math.round(d.first[i]) : 0;
      if (f > 0) rec.first = f;
      var t = d.time[i];
      if (rec.y[t] == null) rec.y[t] = d.y[i];
      else rec.y[t] = (rec.y[t] + d.y[i]) / 2;
    }
    return order;
  }

  function csCore(records, groups, periods, controlMode) {
    var att = {};
    for (var gi = 0; gi < groups.length; gi++) {
      var g = groups[gi], base = g - 1;
      if (periods.indexOf(base) < 0) { att[g] = {}; continue; }
      var ts = {}, tn = {}, cs = {}, cn = {};
      for (var r = 0; r < records.length; r++) {
        var rec = records[r];
        var v0 = rec.y[base];
        if (v0 == null) continue;
        var isG = rec.first === g;
        for (var p = 0; p < periods.length; p++) {
          var t = periods[p];
          if (t === base) continue;
          var v = rec.y[t];
          if (v == null) continue;
          if (isG) {
            ts[t] = (ts[t] || 0) + (v - v0); tn[t] = (tn[t] || 0) + 1;
          } else if (rec.first === 0 || (controlMode === 'notyet' && rec.first > t)) {
            cs[t] = (cs[t] || 0) + (v - v0); cn[t] = (cn[t] || 0) + 1;
          }
        }
      }
      att[g] = {};
      for (var key in ts) {
        if (!Object.prototype.hasOwnProperty.call(ts, key)) continue;
        var tt = Number(key);
        if (tn[tt] > 0 && cn[tt] > 0) att[g][tt] = ts[tt] / tn[tt] - cs[tt] / cn[tt];
      }
    }
    return att;
  }

  function aggregateCS(att, records, groups) {
    var size = {};
    for (var r = 0; r < records.length; r++) {
      if (records[r].first > 0) size[records[r].first] = (size[records[r].first] || 0) + 1;
    }
    var evSum = {}, evW = {}, gSum = {}, gCnt = {}, sum = 0, wsum = 0;
    groups.forEach(function (g) {
      var ts = [], t;
      for (t in att[g]) if (Object.prototype.hasOwnProperty.call(att[g], t) && +t !== g - 1) ts.push(+t);
      ts.sort(function (a, b) { return a - b; });
      if (!ts.length) return;
      var w = size[g] || 0;
      ts.forEach(function (tt) {
        var v = att[g][tt];
        if (!isFinite(v)) return;
        var e = tt - g;
        evSum[e] = (evSum[e] || 0) + v * w;
        evW[e] = (evW[e] || 0) + w;
        if (tt >= g) {
          sum += v * w; wsum += w;
          gSum[g] = (gSum[g] || 0) + v;
          gCnt[g] = (gCnt[g] || 0) + 1;
        }
      });
    });
    var event = [];
    for (var e in evSum) if (Object.prototype.hasOwnProperty.call(evSum, e) && evW[e] > 0) {
      event.push({ e: Number(e), att: evSum[e] / evW[e] });
    }
    event.sort(function (a, b) { return a.e - b.e; });
    var group = [];
    for (var g2 in gSum) if (Object.prototype.hasOwnProperty.call(gSum, g2)) {
      group.push({ g: Number(g2), att: gSum[g2] / gCnt[g2], n: size[Number(g2)] || 0, periods: gCnt[Number(g2)] });
    }
    group.sort(function (a, b) { return a.g - b.g; });
    return {
      overall: wsum > 0 ? sum / wsum : NaN,
      event: event, group: group, sizes: size
    };
  }

  function callaway(d, opt) {
    opt = opt || {};
    var records = recordsFrom(d);
    var groups = uniqNums(records.map(function (r) { return r.first; }).filter(function (f) { return f > 0; }));
    if (!groups.length) throw new Error('多期设定需要「首次处理年份」大于 0 的个体');
    var periods = uniqNums(d.time.map(Number));
    var controlMode = opt.control === 'notyet' ? 'notyet' : 'never';
    var att = csCore(records, groups, periods, controlMode);
    var base = aggregateCS(att, records, groups);
    if (!isFinite(base.overall)) {
      throw new Error(controlMode === 'never' ?
        '没有可用的从未处理个体（首次处理年份全部大于 0），请把对照设定改为「尚未处理个体」' :
        '没有可用的对照个体，请检查首次处理年份的填写');
    }
    var nNever = 0, seen = {};
    for (var i = 0; i < d.entity.length; i++) {
      if (seen[d.entity[i]]) continue;
      seen[d.entity[i]] = 1;
      if (!(d.first[i] > 0)) nNever++;
    }
    var Bn = opt.boot == null ? 200 : opt.boot;
    var rand = rng(opt.seed || 20260521);
    var evKeys = base.event.map(function (p) { return p.e; });
    var preKeys = evKeys.filter(function (e) { return e < 0; });
    var draws = { overall: [], event: {}, group: {}, pre: [] };
    evKeys.forEach(function (e) { draws.event[e] = []; });
    base.group.forEach(function (p) { draws.group[p.g] = []; });
    var valid = 0;
    for (var b = 0; b < Bn; b++) {
      var recs = [];
      for (var j = 0; j < records.length; j++) recs.push(records[Math.floor(rand() * records.length)]);
      var agg;
      try { agg = aggregateCS(csCore(recs, groups, periods, controlMode), recs, groups); }
      catch (e) { continue; }
      if (!isFinite(agg.overall)) continue;
      valid++;
      draws.overall.push(agg.overall);
      if (preKeys.length) {
        var pv = mean(agg.event.filter(function (p) { return p.e < 0; }).map(function (p) { return p.att; }));
        if (isFinite(pv)) draws.pre.push(pv);
      }
      agg.event.forEach(function (p) {
        if (!draws.event[p.e]) draws.event[p.e] = [];
        draws.event[p.e].push(p.att);
      });
      agg.group.forEach(function (p) {
        if (!draws.group[p.g]) draws.group[p.g] = [];
        draws.group[p.g].push(p.att);
      });
    }
    if (valid < 20) throw new Error('有效 Bootstrap 仅 ' + valid + ' 次，样本过小');
    function summarize(val, arr) {
      var se = sd(arr);
      return {
        att: val, se: se,
        lo: quantile(arr, 0.025), hi: quantile(arr, 0.975),
        p: se > 0 ? normalP(val / se) : NaN, B: arr.length
      };
    }
    var overall = summarize(base.overall, draws.overall);
    var event = base.event.map(function (p) {
      var s = summarize(p.att, draws.event[p.e] || []);
      s.e = p.e; return s;
    });
    var group = base.group.map(function (p) {
      var s = summarize(p.att, draws.group[p.g] || []);
      s.g = p.g; s.n = p.n; s.periods = p.periods; return s;
    });
    var preMean = null;
    if (preKeys.length && draws.pre.length) {
      var pval = mean(base.event.filter(function (p) { return p.e < 0; }).map(function (p) { return p.att; }));
      preMean = summarize(pval, draws.pre);
      preMean.nPeriods = preKeys.length;
    }
    return {
      overall: overall, event: event, group: group, preMean: preMean,
      B: valid, control: controlMode,
      nGroups: groups.length, nNever: nNever, periods: periods, draws: draws.overall
    };
  }

  /* ---------------- Sun–Abraham 交互加权 ---------------- */
  function sanbraham(d, pre, post) {
    var first = policyFirst(d);
    var groups = uniqNums(first.filter(function (f) { return f > 0; }));
    var hasNever = false;
    for (var i = 0; i < first.length; i++) if (!first[i]) { hasNever = true; break; }
    if (!hasNever) throw new Error('Sun–Abraham 需要从未处理个体作为对照，请检查首次处理年份');
    var specs = eventSpecs(pre, post);
    var cols = [], labels = [], meta = [];
    var size = {};
    var entSeen = {};
    for (i = 0; i < d.entity.length; i++) {
      var e = d.entity[i];
      if (entSeen[e]) continue;
      entSeen[e] = 1;
      if (first[i] > 0) size[first[i]] = (size[first[i]] || 0) + 1;
    }
    groups.forEach(function (g) {
      specs.forEach(function (sp) {
        var v = new Array(d.y.length), cnt = 0;
        for (var j = 0; j < d.y.length; j++) {
          var r = first[j] > 0 ? d.time[j] - first[j] : null;
          var val = 0;
          if (r != null && first[j] === g) {
            if (sp.lo) val = r <= sp.k ? 1 : 0;
            else if (sp.hi) val = r >= sp.k ? 1 : 0;
            else val = r === sp.k ? 1 : 0;
          }
          v[j] = val; cnt += val;
        }
        if (cnt > 0) {
          cols.push(v);
          labels.push('g' + g + '_t' + sp.label);
          meta.push({ g: g, sp: sp, cnt: cnt });
        }
      });
    });
    if (!cols.length) throw new Error('没有可估计的处理组×事件时点单元');
    var out = fitDrop(d, cols, labels, d.controls,
      (d.controlNames || []).map(function (n) { return n; }));
    var res = out.res;
    var totalT = 0;
    groups.forEach(function (g) { totalT += size[g] || 0; });
    var points = [];
    var preIdx = [];
    specs.forEach(function (sp) {
      var num = 0, den = 0, idxs = [], ws = [];
      out.keep.forEach(function (k, pos) {
        var m = meta[k];
        if (m.g === undefined) return;
        if (m.sp.label !== sp.label) return;
        var w = (size[m.g] || 0) / (totalT || 1);
        num += w * res.coefs[pos].b; den += w;
        idxs.push(pos); ws.push(w);
      });
      if (!idxs.length) return;
      var b = den > 0 ? num / den : NaN;
      var se = NaN;
      if (res.vcov) {
        var vv = 0;
        for (var a = 0; a < idxs.length; a++) for (var c = 0; c < idxs.length; c++) {
          vv += (ws[a] / den) * (ws[c] / den) * res.vcov[idxs[a]][idxs[c]];
        }
        se = Math.sqrt(Math.max(vv, 0));
      }
      points.push({ k: sp.k, label: sp.label, bin: !!(sp.lo || sp.hi), b: b, se: se, p: normalP(b / se), lo: b - 1.96 * se, hi: b + 1.96 * se });
      if (sp.k < 0) preIdx = preIdx.concat(idxs);
    });
    points.sort(function (a, b) { return a.k - b.k; });
    var preTest = waldTest(res, preIdx);
    return { res: res, points: points, preTest: preTest, nGroups: groups.length, cohortTable: meta, totalTreated: totalT };
  }

  /* ---------------- PSM-DID ---------------- */
  function baselineByEntity(d) {
    var firstT = {}, rows = [], order = [];
    var i, e;
    for (i = 0; i < d.y.length; i++) {
      e = d.entity[i];
      if (firstT[e] == null || d.time[i] < firstT[e]) firstT[e] = d.time[i];
    }
    var keep = {};
    for (i = 0; i < d.y.length; i++) {
      e = d.entity[i];
      if (d.time[i] === firstT[e]) keep[e] = i;
    }
    for (i = 0; i < d.y.length; i++) {
      if (keep[d.entity[i]] === i && !rows.some(function (r) { return r.ent === d.entity[i]; })) {
        rows.push({
          ent: d.entity[i], idx: i,
          treat: d.type === 'staggered' ? (d.first[i] > 0 ? 1 : 0) : (d.treat[i] > 0.5 ? 1 : 0),
          ctrl: d.controls.map(function (c) { return c[i]; })
        });
        order.push(d.entity[i]);
      }
    }
    return rows;
  }

  function stdBias(a, b) {
    var va = variance(a), vb = variance(b);
    var den = Math.sqrt((va + vb) / 2);
    return den > 0 ? (mean(a) - mean(b)) / den * 100 : 0;
  }

  function psm(d, opt) {
    opt = opt || {};
    if (!global.MLEcon) throw new Error('倾向得分组件未加载');
    if (!d.controls || !d.controls.length) throw new Error('PSM 需要至少一个控制变量用于估计倾向得分');
    var base = baselineByEntity(d);
    var treated = base.filter(function (r) { return r.treat === 1; });
    var control = base.filter(function (r) { return r.treat === 0; });
    if (!treated.length || !control.length) throw new Error('PSM 需要同时存在处理组与对照组个体');
    var yArr = base.map(function (r) { return r.treat; });
    var xcols = d.controls.map(function (c) {
      return base.map(function (r) { return r.ctrl[d.controls.indexOf(c)]; });
    });
    var lg = global.MLEcon.logit({
      y: yArr, xcols: xcols, xnames: d.controlNames, se: 'ols'
    });
    var ps = lg.fitted;
    var psIdx = {};
    base.forEach(function (r, i) { psIdx[r.ent] = ps[i]; });

    var k = opt.k || 1, cal = opt.caliper == null ? 0.05 : opt.caliper;
    var matchedT = [], matchedC = [], unmatched = 0;
    treated.forEach(function (r) {
      var p0 = psIdx[r.ent];
      var cands = [];
      control.forEach(function (c, j) {
        var dd = Math.abs(psIdx[c.ent] - p0);
        if (dd <= cal) cands.push({ j: j, dd: dd });
      });
      if (!cands.length) { unmatched++; return; }
      cands.sort(function (a, b) { return a.dd - b.dd; });
      matchedT.push(r);
      for (var q = 0; q < Math.min(k, cands.length); q++) matchedC.push(control[cands[q].j]);
    });
    if (!matchedT.length) throw new Error('卡尺 ' + cal + ' 内没有匹配到对照组，请放宽卡尺');

    var balance = [];
    d.controls.forEach(function (c, j) {
      var bt = treated.map(function (r) { return r.ctrl[j]; });
      var bc = control.map(function (r) { return r.ctrl[j]; });
      var at = matchedT.map(function (r) { return r.ctrl[j]; });
      var ac = matchedC.map(function (r) { return r.ctrl[j]; });
      balance.push({
        name: d.controlNames[j],
        before: stdBias(bt, bc), after: stdBias(at, ac),
        mt: mean(at), mc: mean(ac)
      });
    });

    var entSet = {};
    matchedT.forEach(function (r) { entSet[r.ent] = 1; });
    matchedC.forEach(function (r) { entSet[r.ent] = 1; });
    var d2 = filterRows(d, function (i) { return !!entSet[d.entity[i]]; });
    var did = twoway(d2);

    return {
      logit: lg, psRange: [Math.min.apply(null, ps), Math.max.apply(null, ps)],
      nTreated: treated.length, nControl: control.length,
      nMatchedT: matchedT.length, nMatchedC: matchedC.length, nUnmatched: unmatched,
      caliper: cal, k: k, balance: balance, did: did, matchedN: d2.y.length,
      psT: treated.map(function (r) { return psIdx[r.ent]; }),
      psC: control.map(function (r) { return psIdx[r.ent]; })
    };
  }

  /* ---------------- 三重差分 ---------------- */
  function ddd(d, sArr) {
    var D = didVar(d);
    var DS = D.map(function (v, i) { return v * sArr[i]; });
    var cols = [D, DS], names = ['DID 处理效应', 'DDD 三重交互'];
    if (d.type === 'two') {
      cols.push(d.post.map(function (v, i) { return v * sArr[i]; }));
      names.push('时期×分组');
    }
    cols = cols.concat(d.controls || []);
    names = names.concat(d.controlNames || []);
    var res = fit(d, cols, names);
    var triple = findCoef(res, 'DDD 三重交互');
    if (!triple) throw new Error('三重交互项估计失败，请检查第三维分组变量是否为 0/1');
    return { res: res, triple: triple, did: findCoef(res, 'DID 处理效应') };
  }

  /* ---------------- 安慰剂 ---------------- */
  function placebo(d, reps) {
    var base = twoway(d);
    var actual = base.coef.b;
    var rand = rng(90731);
    var ents = [], seen = {};
    for (var i = 0; i < d.entity.length; i++) {
      if (!seen[d.entity[i]]) { seen[d.entity[i]] = 1; ents.push(d.entity[i]); }
    }
    var vals = ents.map(function (e) {
      for (var i2 = 0; i2 < d.entity.length; i2++) {
        if (d.entity[i2] === e) {
          return d.type === 'staggered' ? (d.first[i2] > 0 ? Math.round(d.first[i2]) : 0) :
            d.type === 'continuous' ? d.intensity[i2] : (d.treat[i2] > 0.5 ? 1 : 0);
        }
      }
      return 0;
    });
    var draws = [];
    var Bn = reps || 250;
    for (var b = 0; b < Bn; b++) {
      var perm = shuffle(vals, rand);
      var map = {};
      ents.forEach(function (e, j) { map[e] = perm[j]; });
      var d2 = {
        y: d.y, time: d.time, entity: d.entity,
        treat: d.treat.map(function (v, j) { return d.type === 'two' ? map[d.entity[j]] : v; }),
        post: d.post, first: d.first.map(function (v, j) { return d.type === 'staggered' ? map[d.entity[j]] : v; }),
        intensity: d.intensity.map(function (v, j) { return d.type === 'continuous' ? map[d.entity[j]] : v; }),
        controls: d.controls, controlNames: d.controlNames,
        type: d.type, se: d.se, cluster: d.cluster, clusterName: d.clusterName
      };
      try {
        var r = twoway(d2);
        if (r.coef && isFinite(r.coef.b)) draws.push(r.coef.b);
      } catch (e) { /* 跳过奇异样本 */ }
    }
    var extreme = 0;
    for (i = 0; i < draws.length; i++) if (Math.abs(draws[i]) >= Math.abs(actual)) extreme++;
    return {
      actual: actual, draws: draws, B: draws.length,
      p: draws.length ? (1 + extreme) / (draws.length + 1) : NaN
    };
  }

  var API = {
    twoway: twoway, eventStudy: eventStudy, parallel: parallel, eventSvg: eventSvg,
    callaway: callaway, sanbraham: sanbraham, psm: psm, ddd: ddd, placebo: placebo,
    didVar: didVar
  };
  global.MLDID = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
