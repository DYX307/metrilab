/* MetriLab 稳健性检验辅助：缩尾、面板滞后、置换抽样与图形 */
(function (global) {
  'use strict';

  function mean(a) {
    var s = 0, n = 0;
    for (var i = 0; i < a.length; i++) if (isFinite(a[i])) { s += a[i]; n++; }
    return n ? s / n : NaN;
  }
  function sd(a) {
    var m = mean(a), s = 0, n = 0;
    for (var i = 0; i < a.length; i++) {
      if (!isFinite(a[i])) continue;
      s += (a[i] - m) * (a[i] - m); n++;
    }
    return n > 1 ? Math.sqrt(s / (n - 1)) : NaN;
  }
  function quantile(sorted, q) {
    var n = sorted.length;
    if (!n) return NaN;
    var pos = (n - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  /* 缩尾：把低于 p 分位与高于 1-p 分位的观测替换为分位点 */
  function winsor(vals, p) {
    var sorted = vals.filter(isFinite).slice().sort(function (a, b) { return a - b; });
    if (!sorted.length) return vals.slice();
    var lo = quantile(sorted, p), hi = quantile(sorted, 1 - p);
    return vals.map(function (v) { return !isFinite(v) ? v : v < lo ? lo : v > hi ? hi : v; });
  }
  /* 面板滞后一期：按个体分组、按时间排序后取上一期，首期与缺失返回 NaN */
  function lagPanel(vals, ent, time) {
    var buckets = {}, order = [], i;
    for (i = 0; i < vals.length; i++) {
      var g = ent[i];
      if (!buckets[g]) { buckets[g] = []; order.push(g); }
      buckets[g].push(i);
    }
    var out = vals.map(function () { return NaN; });
    order.forEach(function (g) {
      var idx = buckets[g].sort(function (a, b) { return time[a] - time[b]; });
      for (var t = 1; t < idx.length; t++) out[idx[t]] = vals[idx[t - 1]];
    });
    return out;
  }
  /* 可复现随机数（mulberry32） */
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
  function shuffle(vals, rand) {
    var a = vals.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor((rand || Math.random)() * (i + 1));
      var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }
  function fmt2(v, d) {
    if (!isFinite(v)) return '—';
    return v.toFixed(d == null ? 3 : d);
  }

  /* 安慰剂分布：柱状图 + 实际估计值竖线 */
  function histSvg(values, obs, title) {
    var W = 740, H = 250, padL = 40, padR = 18, padT = 26, padB = 34;
    var lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
    lo = Math.min(lo, obs); hi = Math.max(hi, obs);
    if (hi - lo < 1e-12) { hi = lo + 1e-6; }
    var pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
    var bins = 28, counts = new Array(bins), i;
    for (i = 0; i < bins; i++) counts[i] = 0;
    for (i = 0; i < values.length; i++) {
      var k = Math.floor((values[i] - lo) / (hi - lo) * bins);
      if (k < 0) k = 0; if (k >= bins) k = bins - 1;
      counts[k]++;
    }
    var maxC = Math.max.apply(null, counts) || 1;
    function x(v) { return padL + (v - lo) / (hi - lo) * (W - padL - padR); }
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">';
    out += '<text x="' + padL + '" y="15" style="font-size:11px;fill:#64748B">' + (title || '安慰剂检验：随机打乱核心解释变量后的系数分布') + '</text>';
    var bw = (W - padL - padR) / bins;
    for (i = 0; i < bins; i++) {
      var h = counts[i] / maxC * (H - padT - padB);
      out += '<rect x="' + (padL + i * bw + 1) + '" y="' + (H - padB - h) + '" width="' + (bw - 2) +
        '" height="' + h + '" fill="#CFE0EF"/>';
    }
    out += '<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" stroke="#C9D6E3"/>';
    var xo = x(obs);
    out += '<line x1="' + xo + '" y1="' + (padT - 8) + '" x2="' + xo + '" y2="' + (H - padB) + '" stroke="#C0392B" stroke-dasharray="4 3"/>';
    out += '<text x="' + xo + '" y="' + (padT - 12) + '" text-anchor="middle" style="font-size:10.5px;fill:#C0392B">实际系数 ' + fmt2(obs, 3) + '</text>';
    out += '<text x="' + padL + '" y="' + (H - 12) + '" style="font-size:10.5px;fill:#64748B">' + fmt2(lo, 3) + '</text>';
    out += '<text x="' + (W - padR) + '" y="' + (H - 12) + '" text-anchor="end" style="font-size:10.5px;fill:#64748B">' + fmt2(hi, 3) + '</text>';
    out += '<text x="' + padL + '" y="' + (H - 12) + '" style="font-size:10.5px;fill:#94A3B8">  </text>';
    out += '</svg>';
    return out;
  }

  /* 系数稳定性森林图：每个变体一条区间 */
  function forestSvg(rows, title) {
    if (!rows.length) return '';
    var W = 760, padL = 190, padR = 64, padT = 30, rowH = 26, padB = 30;
    var H = padT + rows.length * rowH + padB;
    var lo = Infinity, hi = -Infinity;
    rows.forEach(function (r) {
      if (isFinite(r.lo)) lo = Math.min(lo, r.lo);
      if (isFinite(r.hi)) hi = Math.max(hi, r.hi);
    });
    if (!isFinite(lo) || !isFinite(hi)) return '';
    lo = Math.min(lo, 0); hi = Math.max(hi, 0);
    var pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    function x(v) { return padL + (v - lo) / (hi - lo) * (W - padL - padR); }
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">';
    if (title) out += '<text x="' + padL + '" y="16" style="font-size:11px;fill:#64748B">' + title + '</text>';
    out += '<line x1="' + x(0) + '" y1="' + (padT - 10) + '" x2="' + x(0) + '" y2="' + (H - padB + 6) + '" stroke="#93A2B4" stroke-dasharray="3 3"/>';
    rows.forEach(function (r, i) {
      var yy = padT + rowH * i + rowH / 2;
      out += '<text x="' + (padL - 12) + '" y="' + (yy + 3.5) + '" text-anchor="end" style="font-size:11px;fill:' +
        (r.base ? '#1B4F8A;font-weight:600' : '#2C3A48') + '">' + r.label + '</text>';
      if (isFinite(r.lo) && isFinite(r.hi)) {
        out += '<line x1="' + x(r.lo) + '" y1="' + yy + '" x2="' + x(r.hi) + '" y2="' + yy + '" stroke="#8FB3D2" stroke-width="2"/>';
      }
      out += '<circle cx="' + x(r.b) + '" cy="' + yy + '" r="' + (r.base ? 5 : 4) + '" fill="' + (r.base ? '#1B4F8A' : '#6E9CC4') + '"/>';
      if (isFinite(r.hi)) {
        out += '<text x="' + (x(r.hi) + 8) + '" y="' + (yy + 3.5) + '" style="font-size:10.5px;fill:#64748B">' + fmt2(r.b, 3) + '</text>';
      }
    });
    out += '</svg>';
    return out;
  }

  global.MLRobust = {
    mean: mean, sd: sd, quantile: quantile, winsor: winsor, lagPanel: lagPanel,
    rng: rng, shuffle: shuffle, histSvg: histSvg, forestSvg: forestSvg
  };
})(window);
