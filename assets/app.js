/* 计量工坊 MetriLab · 交互与业务逻辑 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var S = {
    data: null, raw: null, fileName: '', fileSize: 0,
    panel: { id: '', time: '' },
    history: [], undo: [], conds: [],
    models: [], current: null, seq: 0,
    exportSel: [],
    descVars: []
  };

  /* ================= 工具 ================= */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(v, d) {
    if (v == null || !isFinite(v)) return '—';
    if (Math.abs(v) >= 1e6) return v.toExponential(2);
    var s = v.toFixed(d == null ? 3 : d);
    if (parseFloat(s) === 0) s = (0).toFixed(d == null ? 3 : d);
    return s;
  }
  function trimNum(v) {
    if (!isFinite(v)) return '';
    var s = (Math.round(v * 1e6) / 1e6).toString();
    return s;
  }
  var toastTimer = null;
  function toast(msg, bad) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 2800);
  }
  function download(name, content, mime) {
    var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 300);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { toast('已复制到剪贴板'); },
        function () { fallbackCopy(text); });
    }
    fallbackCopy(text);
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('已复制到剪贴板'); }
    catch (e) { toast('复制失败，请手动选择文本', true); }
    ta.remove();
  }
  function cloneDataset(d) {
    return {
      cols: d.cols.map(function (c) { return { name: c.name, type: c.type, values: c.values.slice() }; }),
      nrow: d.nrow
    };
  }
  function colByName(name) {
    if (!S.data) return null;
    for (var i = 0; i < S.data.cols.length; i++) if (S.data.cols[i].name === name) return S.data.cols[i];
    return null;
  }
  function valAt(name, i) {
    var c = colByName(name);
    if (!c) return NaN;
    return c.values[i];
  }

  /* ================= 数据解析 ================= */
  var MISSING = ['', 'na', 'n/a', 'nan', '.', '-', 'null', 'none', '#n/a', '—', '--'];
  function isMissing(v) {
    if (v == null) return true;
    if (typeof v === 'string') return MISSING.indexOf(v.trim().toLowerCase()) >= 0;
    return false;
  }
  function parseNum(v) {
    if (typeof v === 'number') return v;
    if (v instanceof Date) return NaN;
    var s = String(v).trim().replace(/\s/g, '').replace(/，/g, ',');
    if (!s) return NaN;
    if (/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(s)) return parseFloat(s);
    if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return parseFloat(s.replace(/,/g, ''));
    if (/^[-+]?(\d+(\.\d*)?|\.\d+)%$/.test(s)) return parseFloat(s) / 100;
    return NaN;
  }
  function detectDelimiter(text) {
    var line = text.slice(0, 4000).split(/\r?\n/)[0] || '';
    var cands = [',', '\t', ';', '|'], best = ',', bestN = -1;
    cands.forEach(function (d) {
      var n = line.split(d).length - 1;
      if (n > bestN) { bestN = n; best = d; }
    });
    return best;
  }
  function parseDelimited(text, delim) {
    var rows = [], row = [], field = '', inQ = false, i = 0;
    while (i < text.length) {
      var ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"') { inQ = true; i++; continue; }
      if (ch === delim) { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += ch; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }
  function datasetFromRows(rows, fileName) {
    rows = rows.filter(function (r) { return Array.isArray(r) && r.some(function (c) { return !isMissing(c); }); });
    if (rows.length < 2) throw new Error('文件里没有可识别的数据行');
    var width = 0;
    rows.forEach(function (r) { if (r.length > width) width = r.length; });
    var header = rows[0].slice();
    var body = rows.slice(1);
    var used = {};
    var cols = [];
    for (var j = 0; j < width; j++) {
      var name = header[j] == null ? '' : String(header[j]).trim();
      if (!name) name = 'V' + (j + 1);
      if (used[name]) {
        var base = name, n = 2;
        while (used[base + '_' + n]) n++;
        name = base + '_' + n;
      }
      used[name] = 1;
      var raw = [], nn = 0, num = 0;
      for (var i = 0; i < body.length; i++) {
        var v = body[i][j];
        if (v instanceof Date) v = v.toISOString().slice(0, 10);
        if (isMissing(v)) { raw.push(null); continue; }
        nn++;
        raw.push(v);
        if (isFinite(parseNum(v))) num++;
      }
      var type = (nn > 0 && num / nn >= 0.8) ? 'num' : 'cat';
      var values = raw.map(function (v) {
        if (v == null) return type === 'num' ? NaN : '';
        if (type === 'num') return parseNum(v);
        return String(v).trim();
      });
      cols.push({ name: name, type: type, values: values });
    }
    return { cols: cols, nrow: body.length };
  }

  function clearAnalysis() {
    $('#specSummary').innerHTML = '';
    $('#regResultCard').innerHTML = '<div class="card-b"><div class="empty" style="border:none;background:transparent">' +
      '<h4>等待估计</h4><p>在右侧选择因变量、核心解释变量与控制变量，然后点击「运行回归」。</p></div></div>';
    $('#testGrid').innerHTML = '';
    $('#vifWrap').innerHTML = '<div class="empty" style="border:none;background:transparent"><p>运行回归后显示。</p></div>';
    $('#residPlot').innerHTML = '';
    $('#histPlot').innerHTML = '';
  }

  function readFile(file) {
    S.fileName = file.name;
    S.fileSize = file.size;
    var isExcel = /\.(xlsx|xls)$/i.test(file.name);
    var reader = new FileReader();
    reader.onerror = function () { toast('文件读取失败', true); };
    if (isExcel) {
      reader.onload = function () {
        try {
          if (typeof XLSX === 'undefined') throw new Error('Excel 解析组件未加载，请改用 CSV');
          var wb = XLSX.read(new Uint8Array(reader.result), { type: 'array', cellDates: true });
          var ws = wb.Sheets[wb.SheetNames[0]];
          var rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
          loadDataset(datasetFromRows(rows, file.name), file.name);
        } catch (e) { toast(e.message || 'Excel 解析失败', true); }
      };
      reader.readAsArrayBuffer(file);
    } else {
      reader.onload = function () {
        var buf = reader.result;
        var text = new TextDecoder('utf-8').decode(buf);
        if (text.indexOf('\uFFFD') >= 0) {
          try { text = new TextDecoder('gbk').decode(buf); } catch (e) { /* ignore */ }
        }
        text = text.replace(/^\uFEFF/, '');
        try {
          var delim = detectDelimiter(text);
          loadDataset(datasetFromRows(parseDelimited(text, delim), file.name), file.name);
        } catch (e) { toast(e.message || '文件解析失败', true); }
      };
      reader.readAsArrayBuffer(file);
    }
  }

  function loadDataset(ds, fileName, sample) {
    if (!ds.cols.length || !ds.nrow) { toast('数据为空', true); return; }
    S.data = ds;
    S.raw = cloneDataset(ds);
    S.fileName = fileName || '未命名数据';
    S.history = []; S.undo = [];
    S.conds = [];
    S.models = []; S.current = null; S.exportSel = []; S.seq = 0;
    S.descVars = [];
    pickers.forEach(function (p) { p.sel = []; });
    clearAnalysis();

    var names = ds.cols.map(function (c) { return c.name; });
    // 面板变量自动识别（城市/企业等个体优先于省份）
    var idGuess = '', timeGuess = '';
    var idScore = 0;
    ds.cols.forEach(function (c) {
      var score = 0;
      if (/^(city|城市|firm|企业|id|code|代码|个体|name)$/i.test(c.name)) score = 3;
      else if (/^(province|prov|省份|省|地区|region)$/i.test(c.name)) score = 1;
      if (score > idScore) { idScore = score; idGuess = c.name; }
      if (/^(year|年份|年|time|date|日期|期)$/i.test(c.name) && !timeGuess) timeGuess = c.name;
    });
    if (!idGuess) {
      var best = null;
      ds.cols.forEach(function (c) {
        if (c.type !== 'cat') return;
        var u = uniqueCount(c);
        if (u > 1 && u < ds.nrow * 0.8 && (!best || u > best.u)) best = { name: c.name, u: u };
      });
      if (best) idGuess = best.name;
    }
    if (!timeGuess) {
      ds.cols.forEach(function (c) {
        if (c.type === 'num' && /年|year/i.test(c.name) && !timeGuess) timeGuess = c.name;
      });
    }
    S.panel = { id: idGuess, time: timeGuess };

    // 描述统计默认变量
    var numNames = ds.cols.filter(function (c) { return c.type === 'num'; }).map(function (c) { return c.name; });
    S.descVars = numNames.slice(0, 8);
    descPicker.setSel(S.descVars);
    descPicker.render();

    refreshAll();

    if (sample) {
      var yDef = names.indexOf('lnGTFP') >= 0 ? 'lnGTFP' : (numNames[0] || '');
      var xDef = names.indexOf('DEI') >= 0 ? 'DEI' : (numNames[1] || '');
      var ctrlDef = ['lnpgdp', 'ind', 'rd', 'fdi', 'gov', 'urban'].filter(function (n) {
        return names.indexOf(n) >= 0;
      });
      if (!ctrlDef.length) {
        ctrlDef = numNames.filter(function (n) { return n !== yDef && n !== xDef; }).slice(0, 5);
      }
      $('#regY').value = yDef;
      regX.setSel([xDef]);
      regC.setSel(ctrlDef);
      S.panel = { id: idGuess, time: timeGuess };
      $('#panelIdVar').value = idGuess;
      $('#panelTimeVar').value = timeGuess;
      $('#feEntity').value = idGuess;
      $('#feTime').value = timeGuess;
      $('#clusterVar').value = ds.cols.some(function (c) { return c.name === 'province'; }) ? 'province' : idGuess;
      setFe('twoway');
      setSe('cluster');
      $('#modelName').value = '基准回归';
      renderDesc();
    }

    toast(sample ? '示例数据已载入，可直接运行回归' : '数据已载入：' + ds.nrow + ' 行 × ' + ds.cols.length + ' 列');
    go('p-data');
  }

  function uniqueCount(c) {
    var seen = Object.create(null), n = 0;
    for (var i = 0; i < c.values.length; i++) {
      var v = c.values[i];
      if (c.type === 'num' && !isFinite(v)) continue;
      if (c.type === 'cat' && v === '') continue;
      if (!seen[v]) { seen[v] = 1; n++; }
    }
    return n;
  }

  /* ================= 示例数据 ================= */
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function makeSample() {
    var rnd = mulberry32(20261217);
    function randn() {
      var u = 0, v = 0;
      while (u === 0) u = rnd();
      while (v === 0) v = rnd();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }
    var pairs = [
      ['河北省', '石家庄市', '唐山市'], ['山西省', '太原市', '大同市'], ['内蒙古自治区', '呼和浩特市', '包头市'],
      ['辽宁省', '沈阳市', '大连市'], ['吉林省', '长春市', '吉林市'], ['黑龙江省', '哈尔滨市', '大庆市'],
      ['江苏省', '南京市', '苏州市'], ['浙江省', '杭州市', '宁波市'], ['安徽省', '合肥市', '芜湖市'],
      ['福建省', '福州市', '厦门市'], ['江西省', '南昌市', '赣州市'], ['山东省', '济南市', '青岛市'],
      ['河南省', '郑州市', '洛阳市'], ['湖北省', '武汉市', '宜昌市'], ['湖南省', '长沙市', '株洲市'],
      ['广东省', '广州市', '深圳市'], ['广西壮族自治区', '南宁市', '柳州市'], ['海南省', '海口市', '三亚市'],
      ['四川省', '成都市', '绵阳市'], ['贵州省', '贵阳市', '遵义市'], ['云南省', '昆明市', '曲靖市'],
      ['陕西省', '西安市', '咸阳市'], ['甘肃省', '兰州市', '天水市'], ['青海省', '西宁市', '格尔木市'],
      ['宁夏回族自治区', '银川市', '石嘴山市']
    ];
    var coords = [
      [38.04, 114.51], [37.87, 112.55], [40.84, 111.75], [41.80, 123.43], [43.82, 125.32],
      [45.80, 126.53], [32.06, 118.80], [30.27, 120.15], [31.86, 117.28], [26.07, 119.30],
      [28.68, 115.89], [36.65, 117.12], [34.76, 113.65], [30.59, 114.31], [28.23, 112.94],
      [23.13, 113.26], [22.82, 108.32], [20.04, 110.32], [30.57, 104.07], [26.65, 106.63],
      [25.04, 102.72], [34.34, 108.94], [36.06, 103.83], [36.62, 101.78], [38.47, 106.27]
    ];
    var header = ['province', 'city', 'year', 'lnGTFP', 'DEI', 'lnpgdp', 'ind', 'rd', 'fdi', 'gov', 'urban', 'edu', 'region', 'lat', 'lon'];
    var rows = [header];
    var years = [2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020];
    pairs.forEach(function (p, pi) {
      var prov = p[0];
      var region = pi < 10 ? '东部' : pi < 18 ? '中部' : '西部';
      var provFE = randn() * 0.8;
      p.slice(1).forEach(function (city, ci) {
        var cityFE = randn() * 0.6;
        var base = coords[pi];
        var clat = Math.round((base[0] + (ci ? 0.78 : 0) + (rnd() - 0.5) * 0.3) * 1000) / 1000;
        var clon = Math.round((base[1] + (ci ? 0.72 : 0) + (rnd() - 0.5) * 0.3) * 1000) / 1000;
        years.forEach(function (yr, ti) {
          var dei = 38 + 2.7 * ti + 4.2 * randn() + provFE * 2.2 + cityFE * 1.6;
          var lnpgdp = 9.8 + 0.17 * ti + 0.034 * dei + 0.22 * randn();
          var ind = 44 + 0.32 * dei + 3 * randn();
          var rd = 1.6 + 0.11 * dei + 0.45 * randn();
          var fdi = 2.1 + 0.035 * dei + 0.7 * randn();
          var gov = 18 + 0.045 * dei + 1.8 * randn();
          var urban = 54 + 0.55 * dei + 4.5 * randn();
          var edu = 8.4 + 0.04 * dei + 0.9 * randn();
          var lngtfp = 1.2 + 0.045 * dei + 0.21 * lnpgdp - 0.012 * ind + 0.05 * rd +
            0.02 * fdi - 0.006 * gov + 0.3 * provFE + 0.15 * cityFE + 0.11 * ti + 0.2 * randn();
          if (rnd() < 0.03) rd = '';
          else rd = Math.round(rd * 100) / 100;
          if (rnd() < 0.02) gov = '';
          else gov = Math.round(gov * 100) / 100;
          rows.push([
            prov, city, yr, Math.round(lngtfp * 1000) / 1000, Math.round(dei * 100) / 100,
            Math.round(lnpgdp * 1000) / 1000, Math.round(ind * 100) / 100, rd,
            Math.round(fdi * 100) / 100, gov, Math.round(urban * 100) / 100,
            Math.round(edu * 100) / 100, region, clat, clon
          ]);
        });
      });
    });
    var ds = datasetFromRows(rows, '示例_城市面板_2013_2020.csv');
    S.fileSize = 0;
    loadDataset(ds, '示例_城市面板_2013_2020.csv', true);
  }

  /* ================= 变量选择器 ================= */
  function Picker(el, type) {
    this.el = el;
    this.type = type || 'all';
    this.sel = [];
    this.q = '';
    this.init();
  }
  Picker.prototype.init = function () {
    var self = this;
    this.el.innerHTML =
      '<div class="picker-head"><input type="text" placeholder="搜索变量"><button type="button" data-act="clear">清空</button></div>' +
      '<div class="picker-list"></div><div class="sel-chips"></div>';
    this.listEl = this.el.querySelector('.picker-list');
    this.chipsEl = this.el.querySelector('.sel-chips');
    var input = this.el.querySelector('input');
    input.addEventListener('input', function () {
      self.q = this.value.trim().toLowerCase();
      self.renderList();
    });
    this.el.querySelector('[data-act="clear"]').addEventListener('click', function () {
      self.sel = []; self.render(); if (self.onChange) self.onChange();
    });
    this.listEl.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || t.type !== 'checkbox') return;
      var name = t.value;
      if (t.checked) { if (self.sel.indexOf(name) < 0) self.sel.push(name); }
      else self.sel = self.sel.filter(function (x) { return x !== name; });
      self.renderList(); self.renderChips();
      if (self.onChange) self.onChange();
    });
    this.chipsEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-name]');
      if (!b) return;
      var name = b.getAttribute('data-name');
      self.sel = self.sel.filter(function (x) { return x !== name; });
      self.render();
      if (self.onChange) self.onChange();
    });
  };
  Picker.prototype.available = function () {
    if (!S.data) return [];
    return S.data.cols.filter(function (c) {
      return this.type === 'all' || c.type === 'num';
    }, this);
  };
  Picker.prototype.renderList = function () {
    var self = this;
    var list = this.available();
    if (this.q) list = list.filter(function (c) { return c.name.toLowerCase().indexOf(self.q) >= 0; });
    if (!S.data) { this.listEl.innerHTML = '<div class="picker-empty">请先导入数据</div>'; return; }
    if (!list.length) { this.listEl.innerHTML = '<div class="picker-empty">没有匹配的变量</div>'; return; }
    this.listEl.innerHTML = list.map(function (c) {
      var on = self.sel.indexOf(c.name) >= 0;
      return '<label class="picker-item' + (on ? ' on' : '') + '">' +
        '<input type="checkbox" value="' + esc(c.name) + '"' + (on ? ' checked' : '') + '>' +
        '<span>' + esc(c.name) + '</span>' +
        '<span class="ty">' + (c.type === 'num' ? '数值' : '分类') + '</span></label>';
    }).join('');
  };
  Picker.prototype.renderChips = function () {
    var self = this;
    this.chipsEl.innerHTML = this.sel.map(function (n, i) {
      return '<span class="chip soft">' + (i + 1) + '·' + esc(n) +
        '<button type="button" data-name="' + esc(n) + '" aria-label="移除">×</button></span>';
    }).join('');
  };
  Picker.prototype.render = function () {
    this.prune();
    this.renderList();
    this.renderChips();
  };
  Picker.prototype.prune = function () {
    var names = S.data ? S.data.cols.map(function (c) { return c.name; }) : [];
    var avail = this.available().map(function (c) { return c.name; });
    this.sel = this.sel.filter(function (n) { return names.indexOf(n) >= 0 && avail.indexOf(n) >= 0; });
  };
  Picker.prototype.setSel = function (arr) {
    this.sel = (arr || []).slice();
    this.prune();
    this.render();
  };
  Picker.prototype.get = function () { this.prune(); return this.sel.slice(); };

  var pickers = [];
  var keyPicker, impPicker, winPicker, dropPicker, descPicker, regX, regC, ivEndog, ivInst;

  function makePicker(id, type) {
    var p = new Picker($(id), type);
    pickers.push(p);
    return p;
  }

  /* ================= 渲染：数据页 ================= */
  function updatePill() {
    var pill = $('#dataPill'), txt = $('#dataPillText');
    if (!S.data) {
      pill.className = 'data-pill';
      txt.textContent = '尚未载入数据';
      return;
    }
    pill.className = 'data-pill live';
    txt.innerHTML = '<b>' + esc(S.fileName) + '</b> · ' + S.data.nrow + ' 行 × ' + S.data.cols.length + ' 列';
  }
  function missingRate() {
    if (!S.data || !S.data.nrow) return 0;
    var miss = 0;
    S.data.cols.forEach(function (c) {
      for (var i = 0; i < c.values.length; i++) {
        var v = c.values[i];
        if ((c.type === 'num' && !isFinite(v)) || (c.type === 'cat' && v === '')) miss++;
      }
    });
    return miss / (S.data.nrow * S.data.cols.length);
  }
  function renderDataStats() {
    var wrap = $('#dataStats');
    if (!S.data) { wrap.innerHTML = ''; return; }
    var numN = S.data.cols.filter(function (c) { return c.type === 'num'; }).length;
    var mr = missingRate();
    wrap.innerHTML = [
      ['观测数 N', S.data.nrow, '行'],
      ['变量数', S.data.cols.length, '个'],
      ['数值变量', numN, '个'],
      ['缺失率', (mr * 100).toFixed(2) + '%', mr > 0.1 ? '偏高' : '可接受']
    ].map(function (x) {
      return '<div class="stat-card"><div class="lab">' + x[0] + '</div><div class="val">' +
        x[1] + '</div><div class="sub">' + x[2] + '</div></div>';
    }).join('');
  }
  function renderVarTable() {
    var wrap = $('#varTableWrap');
    if (!S.data) {
      wrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><h4>还没有数据</h4><p>上传文件或载入示例数据后，这里会列出每个变量的类型、缺失比例与取值范围。</p></div>';
      $('#varMeta').textContent = '—';
      return;
    }
    $('#varMeta').textContent = S.data.cols.length + ' 个变量';
    var html = '<table class="tbl"><thead><tr><th>变量</th><th>类型</th><th class="num">N</th><th class="num">缺失率</th><th class="num">唯一值</th><th>均值 / 标准差 或 示例</th></tr></thead><tbody>';
    S.data.cols.forEach(function (c) {
      var miss = 0, fin = [];
      for (var i = 0; i < c.values.length; i++) {
        var v = c.values[i];
        if (c.type === 'num') {
          if (!isFinite(v)) miss++; else fin.push(v);
        } else if (v === '') miss++;
      }
      var n = c.values.length - miss;
      var rate = c.values.length ? (miss / c.values.length * 100) : 0;
      var uniq = uniqueCount(c);
      var desc = '—';
      if (c.type === 'num' && fin.length) {
        desc = fmt(MLStats.mean(fin), 3) + ' / ' + fmt(MLStats.sd(fin), 3);
      } else if (c.type === 'cat') {
        var sample = '';
        for (var j = 0; j < c.values.length && j < 50; j++) if (c.values[j] !== '') { sample = c.values[j]; break; }
        desc = sample ? '示例：' + esc(sample) : '—';
      }
      html += '<tr><td class="name">' + esc(c.name) + '</td>' +
        '<td><span class="tag type">' + (c.type === 'num' ? '数值' : '分类') + '</span></td>' +
        '<td class="num">' + n + '</td>' +
        '<td class="num">' + rate.toFixed(1) + '%</td>' +
        '<td class="num">' + uniq + '</td>' +
        '<td class="muted" style="font-size:12.5px">' + desc + '</td></tr>';
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }
  function renderPreview() {
    var wrap = $('#previewWrap');
    if (!S.data) {
      wrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><p>暂无数据</p></div>';
      $('#previewInfo').textContent = '—';
      return;
    }
    var limit = parseInt($('#previewRows').value, 10) || 20;
    var n = Math.min(limit, S.data.nrow);
    $('#previewInfo').textContent = '显示 ' + n + ' / ' + S.data.nrow + ' 行';
    var html = '<table class="tbl"><thead><tr><th style="position:sticky;left:0;background:var(--wash-2)">#</th>';
    S.data.cols.forEach(function (c) { html += '<th>' + esc(c.name) + '</th>'; });
    html += '</tr></thead><tbody>';
    for (var i = 0; i < n; i++) {
      html += '<tr><td class="num" style="position:sticky;left:0;background:var(--surface)">' + (i + 1) + '</td>';
      for (var j = 0; j < S.data.cols.length; j++) {
        var c = S.data.cols[j], v = c.values[i];
        var txt = c.type === 'num' ? (isFinite(v) ? trimNum(v) : '<span class="muted">·</span>') : esc(v || '');
        html += '<td class="' + (c.type === 'num' ? 'num' : '') + '">' + txt + '</td>';
      }
      html += '</tr>';
    }
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }
  function renderFileInfo() {
    var el = $('#fileInfo');
    if (!S.data) { el.textContent = '尚未载入文件。'; return; }
    var num = S.data.cols.filter(function (c) { return c.type === 'num'; }).length;
    var size = S.fileSize ? (S.fileSize / 1024).toFixed(0) + ' KB' : '示例数据';
    el.innerHTML = '文件名：<b>' + esc(S.fileName) + '</b><br>规模：' + S.data.nrow + ' 行 × ' +
      S.data.cols.length + ' 列<br>数值变量：' + num + ' 个 · 分类变量：' + (S.data.cols.length - num) +
      ' 个<br>缺失率：' + (missingRate() * 100).toFixed(2) + '%<br>来源：' + size;
  }
  function fillSelect(id, list, numericOnly) {
    var sel = $(id);
    var prev = sel.value;
    var names = list || (S.data ? S.data.cols.filter(function (c) { return !numericOnly || c.type === 'num'; })
      .map(function (c) { return c.name; }) : []);
    sel.innerHTML = '<option value="">请选择</option>' + names.map(function (n) {
      return '<option value="' + esc(n) + '">' + esc(n) + '</option>';
    }).join('');
    if (names.indexOf(prev) >= 0) sel.value = prev;
  }
  function renderSelects() {
    fillSelect('#panelIdVar'); fillSelect('#panelTimeVar');
    fillSelect('#impGroupVar'); fillSelect('#tfVar', null, true);
    fillSelect('#ixVar1', null, true); fillSelect('#ixVar2', null, true);
    fillSelect('#regY', null, true);
    fillSelect('#feEntity'); fillSelect('#feTime'); fillSelect('#clusterVar');
    if (S.panel.id) { $('#panelIdVar').value = S.panel.id; $('#feEntity').value = $('#feEntity').value || S.panel.id; }
    if (S.panel.time) { $('#panelTimeVar').value = S.panel.time; $('#feTime').value = $('#feTime').value || S.panel.time; }
  }
  function refreshPickers() {
    pickers.forEach(function (p) { p.render(); });
  }

  /* ================= 渲染：清洗页 ================= */
  function renderCleanStatus() {
    $('#cleanN').textContent = S.data ? S.data.nrow : 0;
    $('#cleanK').textContent = S.data ? S.data.cols.length : 0;
    var list = $('#histList');
    if (!S.history.length) {
      list.innerHTML = '<div class="note">还没有执行任何清洗操作。</div>';
    } else {
      list.innerHTML = S.history.map(function (h, i) {
        return '<div class="hist-item"><div class="no">' + (i + 1) + '</div><div><div class="tx">' +
          esc(h.label) + '</div><div class="tm">' + h.time + '</div></div></div>';
      }).join('');
    }
    $('#btnUndo').disabled = !S.undo.length;
  }
  function renderCleanPreview() {
    var wrap = $('#cleanPreview');
    if (!S.data) {
      wrap.innerHTML = '<div style="padding:18px" class="note">暂无数据。</div>';
      $('#cleanPreviewInfo').textContent = '—';
      return;
    }
    var n = Math.min(8, S.data.nrow);
    $('#cleanPreviewInfo').textContent = S.data.nrow + ' 行 × ' + S.data.cols.length + ' 列（显示前 ' + n + ' 行）';
    var html = '<table class="tbl"><thead><tr>';
    S.data.cols.forEach(function (c) { html += '<th>' + esc(c.name) + '</th>'; });
    html += '</tr></thead><tbody>';
    for (var i = 0; i < n; i++) {
      html += '<tr>';
      S.data.cols.forEach(function (c) {
        var v = c.values[i];
        var txt = c.type === 'num' ? (isFinite(v) ? trimNum(v) : '·') : esc(v || '');
        html += '<td class="' + (c.type === 'num' ? 'num' : '') + '">' + txt + '</td>';
      });
      html += '</tr>';
    }
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }
  function refreshAll() {
    updatePill();
    renderDataStats();
    renderVarTable();
    renderPreview();
    renderSelects();
    renderFileInfo();
    refreshPickers();
    renderCleanStatus();
    renderCleanPreview();
    renderConds();
    renderDesc();
    renderModelList();
    renderExportList();
    renderExportPreview();
    renderDiagModelSelect();
    if (S.current) renderDiag(S.current);
    refreshSpatialSelects();
    refreshMechSelects();
    refreshDIDSelects();
  }

  /* ================= 清洗操作 ================= */
  function snapshot() {
    if (!S.data) return;
    S.undo.push(cloneDataset(S.data));
    if (S.undo.length > 10) {
      S.undo.shift();
      if (S.history.length) S.history.shift();
    }
  }
  function afterClean(label) {
    S.data.nrow = S.data.cols.length ? S.data.cols[0].values.length : 0;
    S.history.push({ label: label, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }) });
    refreshAll();
    toast(label);
  }
  function keepRows(keep) {
    S.data.cols.forEach(function (c) {
      var vals = [];
      for (var i = 0; i < keep.length; i++) vals.push(c.values[keep[i]]);
      c.values = vals;
    });
  }
  function rowKey(i, keys) {
    var parts = [];
    for (var j = 0; j < keys.length; j++) {
      var c = colByName(keys[j]);
      if (!c) continue;
      parts.push(String(c.values[i]));
    }
    return parts.join('\u0001');
  }
  function doDedup() {
    if (!S.data) return toast('请先导入数据', true);
    var keys = keyPicker.get();
    if (!keys.length) keys = S.data.cols.map(function (c) { return c.name; });
    snapshot();
    var seen = Object.create(null), keep = [], removed = 0;
    for (var i = 0; i < S.data.nrow; i++) {
      var k = rowKey(i, keys);
      if (seen[k]) { removed++; continue; }
      seen[k] = 1; keep.push(i);
    }
    if (!removed) { S.undo.pop(); return toast('没有发现重复行'); }
    keepRows(keep);
    afterClean('删除完全重复行：' + removed + ' 行（依据 ' + keys.length + ' 个变量）');
  }
  function doDropNa() {
    if (!S.data) return toast('请先导入数据', true);
    var keys = keyPicker.get();
    if (!keys.length) keys = S.data.cols.map(function (c) { return c.name; });
    snapshot();
    var keep = [];
    for (var i = 0; i < S.data.nrow; i++) {
      var ok = true;
      for (var j = 0; j < keys.length; j++) {
        var c = colByName(keys[j]);
        if (!c) continue;
        var v = c.values[i];
        if ((c.type === 'num' && !isFinite(v)) || (c.type === 'cat' && v === '')) { ok = false; break; }
      }
      if (ok) keep.push(i);
    }
    var removed = S.data.nrow - keep.length;
    if (!removed) { S.undo.pop(); return toast('所选变量没有缺失值'); }
    keepRows(keep);
    afterClean('删除缺失样本：' + removed + ' 行（' + keys.join('、') + '）');
  }
  function doImpute() {
    if (!S.data) return toast('请先导入数据', true);
    var vars = impPicker.get();
    if (!vars.length) return toast('请选择待插补变量', true);
    var method = $('#impMethod').value;
    var gvar = $('#impGroupVar').value;
    if (method === 'group' && !gvar) return toast('分组插补需要选择分组变量', true);
    snapshot();
    var filled = 0;
    vars.forEach(function (name) {
      var c = colByName(name);
      if (!c || c.type !== 'num') return;
      if (method === 'group') {
        var gcol = colByName(gvar);
        var groups = {};
        for (var i = 0; i < S.data.nrow; i++) {
          if (!isFinite(c.values[i])) continue;
          var g = gcol.values[i];
          (groups[g] = groups[g] || []).push(c.values[i]);
        }
        var gmean = {};
        Object.keys(groups).forEach(function (g) { gmean[g] = MLStats.mean(groups[g]); });
        for (i = 0; i < S.data.nrow; i++) {
          if (!isFinite(c.values[i])) {
            var gv = gmean[gcol.values[i]];
            if (isFinite(gv)) { c.values[i] = gv; filled++; }
          }
        }
      } else {
        var fin = c.values.filter(function (v) { return isFinite(v); });
        if (!fin.length) return;
        var rep = method === 'median' ? MLStats.quantile(fin.slice().sort(function (a, b) { return a - b; }), 0.5) : MLStats.mean(fin);
        for (i = 0; i < S.data.nrow; i++) {
          if (!isFinite(c.values[i])) { c.values[i] = rep; filled++; }
        }
      }
    });
    if (!filled) { S.undo.pop(); return toast('没有可插补的缺失值'); }
    afterClean('缺失值插补：' + vars.join('、') + '，共填补 ' + filled + ' 个单元格');
  }
  function doWinsor() {
    if (!S.data) return toast('请先导入数据', true);
    var vars = winPicker.get();
    if (!vars.length) return toast('请选择待缩尾变量', true);
    var pct = parseFloat($('#winPct').value);
    var suffix = $('#winSuffix').value.trim() || '_w';
    snapshot();
    var created = [];
    vars.forEach(function (name) {
      var c = colByName(name);
      if (!c || c.type !== 'num') return;
      var fin = c.values.filter(function (v) { return isFinite(v); }).sort(function (a, b) { return a - b; });
      if (fin.length < 5) return;
      var lo = MLStats.quantile(fin, pct), hi = MLStats.quantile(fin, 1 - pct);
      var newName = name + suffix;
      var n = 2;
      while (colByName(newName)) { newName = name + suffix + n; n++; }
      var vals = c.values.map(function (v) {
        if (!isFinite(v)) return NaN;
        return Math.min(hi, Math.max(lo, v));
      });
      S.data.cols.push({ name: newName, type: 'num', values: vals });
      created.push(newName);
    });
    if (!created.length) { S.undo.pop(); return toast('没有可缩尾的变量', true); }
    afterClean('缩尾处理（' + (pct * 100) + '% / ' + ((1 - pct) * 100) + '%）：生成 ' + created.join('、'));
  }
  function doTransform() {
    if (!S.data) return toast('请先导入数据', true);
    var name = $('#tfVar').value;
    if (!name) return toast('请选择原变量', true);
    var type = $('#tfType').value;
    var c = colByName(name);
    if (!c || c.type !== 'num') return toast('只能对数值变量做变换', true);
    var defName = { ln: 'ln_' + name, ln1p: 'ln1p_' + name, z: 'z_' + name, center: 'c_' + name, square: 'sq_' + name, binary: 'd_' + name }[type];
    var newName = $('#tfName').value.trim() || defName;
    if (colByName(newName)) return toast('变量名已存在：' + newName, true);
    snapshot();
    var fin = c.values.filter(function (v) { return isFinite(v); });
    var m = MLStats.mean(fin), s = MLStats.sd(fin);
    var vals = c.values.map(function (v) {
      if (!isFinite(v)) return NaN;
      if (type === 'ln') return v > 0 ? Math.log(v) : NaN;
      if (type === 'ln1p') return v > -1 ? Math.log(1 + v) : NaN;
      if (type === 'z') return s > 0 ? (v - m) / s : NaN;
      if (type === 'center') return v - m;
      if (type === 'binary') return v > m ? 1 : 0;
      return v * v;
    });
    S.data.cols.push({ name: newName, type: 'num', values: vals });
    $('#tfName').value = '';
    afterClean('变量变换：' + name + ' → ' + newName + '（' + $('#tfType').selectedOptions[0].textContent + '）');
  }
  function doInteract() {
    if (!S.data) return toast('请先导入数据', true);
    var a = $('#ixVar1').value, b = $('#ixVar2').value;
    if (!a || !b) return toast('请选择两个变量', true);
    var ca = colByName(a), cb = colByName(b);
    var newName = a + '_x_' + b;
    if (colByName(newName)) return toast('交互项已存在：' + newName, true);
    snapshot();
    var vals = [];
    for (var i = 0; i < S.data.nrow; i++) {
      vals.push(ca.values[i] * cb.values[i]);
    }
    S.data.cols.push({ name: newName, type: 'num', values: vals });
    afterClean('生成交互项：' + newName);
  }
  function renderConds() {
    var wrap = $('#condWrap');
    if (!S.data) { wrap.innerHTML = '<div class="note">请先导入数据。</div>'; return; }
    var have = S.data.cols.map(function (c) { return c.name; });
    S.conds.forEach(function (c) { if (c.var && have.indexOf(c.var) < 0) c.var = ''; });
    if (!S.conds.length) S.conds.push({ var: '', op: '>', value: '' });
    wrap.innerHTML = S.conds.map(function (c, i) {
      var opts = S.data.cols.map(function (col) {
        return '<option value="' + esc(col.name) + '"' + (col.name === c.var ? ' selected' : '') + '>' + esc(col.name) + '</option>';
      }).join('');
      var ops = [['>', '大于'], ['>=', '大于等于'], ['<', '小于'], ['<=', '小于等于'], ['==', '等于'], ['!=', '不等于']]
        .map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === c.op ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
      return '<div class="cond-row">' +
        '<select class="sel" data-ci="' + i + '" data-role="var"><option value="">选择变量</option>' + opts + '</select>' +
        '<select class="sel" data-ci="' + i + '" data-role="op">' + ops + '</select>' +
        '<input class="inp" data-ci="' + i + '" data-role="value" value="' + esc(c.value) + '" placeholder="比较值">' +
        '<button class="icon-btn" data-ci="' + i + '" data-role="del">×</button></div>';
    }).join('');
  }
  function doFilter() {
    if (!S.data) return toast('请先导入数据', true);
    var conds = S.conds.filter(function (c) { return c.var; });
    if (!conds.length) return toast('请至少填写一个条件', true);
    var keep = [];
    for (var i = 0; i < S.data.nrow; i++) {
      var ok = true;
      for (var j = 0; j < conds.length; j++) {
        var c = conds[j], col = colByName(c.var);
        if (!col) { ok = false; break; }
        var v = col.values[i];
        var target;
        if (col.type === 'num') { target = parseNum(c.value); if (!isFinite(target)) { ok = false; break; } }
        else target = String(c.value).trim();
        var pass = false;
        if (c.op === '>') pass = v > target;
        else if (c.op === '>=') pass = v >= target;
        else if (c.op === '<') pass = v < target;
        else if (c.op === '<=') pass = v <= target;
        else if (c.op === '==') pass = v === target || String(v) === String(target);
        else pass = !(v === target || String(v) === String(target));
        if (!pass) { ok = false; break; }
      }
      if (ok) keep.push(i);
    }
    if (!keep.length) return toast('没有样本满足条件，未做修改', true);
    snapshot();
    keepRows(keep);
    afterClean('样本筛选：保留 ' + keep.length + ' 行（' + conds.map(function (c) {
      return c.var + c.op + c.value;
    }).join(' 且 ') + '）');
  }
  function doDropVars() {
    if (!S.data) return toast('请先导入数据', true);
    var vars = dropPicker.get();
    if (!vars.length) return toast('请选择要删除的变量', true);
    if (vars.length >= S.data.cols.length) return toast('不能删除全部变量', true);
    snapshot();
    S.data.cols = S.data.cols.filter(function (c) { return vars.indexOf(c.name) < 0; });
    S.history.push({ label: '删除变量：' + vars.join('、'), time: new Date().toLocaleTimeString('zh-CN', { hour12: false }) });
    refreshAll();
    toast('已删除 ' + vars.length + ' 个变量');
  }
  function undo() {
    if (!S.undo.length) return;
    S.data = S.undo.pop();
    S.history.pop();
    S.data.nrow = S.data.cols.length ? S.data.cols[0].values.length : 0;
    refreshAll();
    toast('已撤销上一步操作');
  }

  /* ================= 描述统计 ================= */
  function renderDesc() {
    var wrap = $('#descTableWrap');
    if (!S.data) {
      wrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><p>请先导入数据。</p></div>';
      $('#corrWrap').innerHTML = '<div class="empty" style="border:none;background:transparent"><p>请先导入数据。</p></div>';
      $('#descMeta').textContent = '—';
      return;
    }
    var vars = descPicker.get();
    if (!vars.length) {
      wrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><p>请在右侧选择变量。</p></div>';
      $('#corrWrap').innerHTML = '<div class="empty" style="border:none;background:transparent"><p>请在右侧选择变量。</p></div>';
      $('#descMeta').textContent = '0 个变量';
      return;
    }
    var digits = parseInt($('#descDigits').value, 10);
    var opts = $$('#descOpts input:checked').map(function (x) { return x.getAttribute('data-opt'); });
    var cols = [
      { k: 'n', t: 'N' }, { k: 'mean', t: '均值' }, { k: 'sd', t: '标准差' },
      { k: 'min', t: '最小值' }, { k: 'p50', t: '中位数' }, { k: 'max', t: '最大值' },
      { k: 'skew', t: '偏度' }, { k: 'kurt', t: '峰度' }
    ].filter(function (c) { return opts.indexOf(c.k) >= 0; });
    var html = '<table class="tbl"><thead><tr><th>变量</th><th class="num">N</th>' +
      cols.filter(function (c) { return c.k !== 'n'; }).map(function (c) {
        return '<th class="num">' + c.t + '</th>';
      }).join('') + '</tr></thead><tbody>';
    var descRows = [];
    vars.forEach(function (v) {
      var c = colByName(v);
      if (!c || c.type !== 'num') return;
      var d = MLStats.describe(c.values);
      descRows.push({ v: v, d: d });
      html += '<tr><td class="name">' + esc(v) + '</td><td class="num">' + d.n + '</td>' +
        cols.filter(function (x) { return x.k !== 'n'; }).map(function (x) {
          return '<td class="num">' + fmt(d[x.k], x.k === 'n' ? 0 : digits) + '</td>';
        }).join('') + '</tr>';
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
    $('#descMeta').textContent = descRows.length + ' 个变量';

    // 相关矩阵
    var list = descRows.map(function (r) { return r.v; });
    if (list.length < 2) {
      $('#corrWrap').innerHTML = '<div class="note" style="padding:16px 18px">至少选择两个变量才能计算相关系数。</div>';
      return;
    }
    var maxV = 14;
    var shown = list.slice(0, maxV);
    var html2 = '<table class="tbl" style="font-size:12.5px"><thead><tr><th></th>' +
      shown.map(function (v) { return '<th class="num">' + esc(v) + '</th>'; }).join('') + '</tr></thead><tbody>';
    shown.forEach(function (v, i) {
      html2 += '<tr><td class="name">' + esc(v) + '</td>';
      for (var j = 0; j < shown.length; j++) {
        if (j > i) { html2 += '<td class="num muted"></td>'; continue; }
        if (j === i) { html2 += '<td class="num" style="background:var(--wash-2)">1</td>'; continue; }
        var r = MLStats.correlation(colByName(v).values, colByName(shown[j]).values);
        if (!r) { html2 += '<td class="num muted">—</td>'; continue; }
        var alpha = Math.min(0.32, Math.abs(r.r) * 0.34);
        var bg = r.r >= 0 ? 'rgba(27,79,138,' + alpha.toFixed(3) + ')' : 'rgba(166,59,51,' + alpha.toFixed(3) + ')';
        var star = MLStats.stars(r.p);
        html2 += '<td class="num" style="background:' + bg + '">' + fmt(r.r, digits) +
          '<span class="star">' + star + '</span><br><span style="font-size:10px;color:var(--muted)">(' + fmt(r.p, 3) + ')</span></td>';
      }
      html2 += '</tr>';
    });
    html2 += '</tbody></table>';
    if (list.length > maxV) html2 += '<div class="note" style="padding:8px 18px">仅显示前 ' + maxV + ' 个变量。</div>';
    $('#corrWrap').innerHTML = html2;
  }
  function exportDescCsv() {
    if (!S.data) return toast('请先导入数据', true);
    var vars = descPicker.get();
    if (!vars.length) return toast('请先选择变量', true);
    var lines = [['变量', 'N', '均值', '标准差', '最小值', '中位数', '最大值'].join(',')];
    vars.forEach(function (v) {
      var c = colByName(v);
      if (!c || c.type !== 'num') return;
      var d = MLStats.describe(c.values);
      lines.push([v, d.n, d.mean, d.sd, d.min, d.p50, d.max].map(function (x) {
        return typeof x === 'number' ? (isFinite(x) ? x.toFixed(3) : '') : x;
      }).join(','));
    });
    download('描述统计.csv', '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toast('描述统计已导出');
  }

  /* ================= 回归 ================= */
  function setFe(v) {
    S.fe = v;
    $$('#feSeg button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-fe') === v); });
    $('#feEntityField').style.display = v === 'none' ? 'none' : 'block';
    $('#feTimeField').style.display = v === 'twoway' ? 'block' : 'none';
  }
  function setSe(v) {
    S.se = v;
    $$('#seSeg button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-se') === v); });
    $('#clusterField').style.display = v === 'cluster' ? 'block' : 'none';
  }
  function completeIdx(names) {
    var cols = names.map(colByName);
    var idx = [];
    for (var i = 0; i < S.data.nrow; i++) {
      var ok = true;
      for (var j = 0; j < cols.length; j++) {
        var c = cols[j];
        if (!c) { ok = false; break; }
        var v = c.values[i];
        if (c.type === 'num') { if (!isFinite(v)) { ok = false; break; } }
        else if (v === '') { ok = false; break; }
      }
      if (ok) idx.push(i);
    }
    return idx;
  }
  function pick(name, idx) {
    var c = colByName(name);
    return idx.map(function (i) { return c.values[i]; });
  }
  function estTitle(m) {
    var t = m.res.type;
    if (t === 'ols' || t === 'fe') return m.feMode === 'none' ? 'OLS' : (m.feMode === 'entity' ? '个体固定效应' : '双向固定效应');
    if (t === 'iv') return 'IV-2SLS';
    if (t === 're') return '随机效应 RE';
    if (t === 'fd') return '一阶差分 FD';
    if (t === 'abgmm') return '差分 GMM';
    if (t === 'sysgmm') return '系统 GMM';
    if (t === 'logit') return 'Logit';
    if (t === 'probit') return 'Probit';
    if (t === 'poisson') return 'Poisson';
    if (t === 'qreg') return '分位数回归 τ=' + (m.res.tau || 0.5);
    if (t === 'sar' || t === 'sem' || t === 'sdm' || t === 'slx') return t.toUpperCase();
    return t;
  }
  function specString(m) {
    var t = m.res.type;
    if (t === 'iv') return 'IV-2SLS';
    if (t === 're' || t === 'fd' || t === 'abgmm' || t === 'sysgmm') {
      return '面板 · ' + (t === 'abgmm' ? '差分 GMM' : t === 'sysgmm' ? '系统 GMM' : t.toUpperCase());
    }
    if (t === 'sar' || t === 'sem' || t === 'sdm' || t === 'slx') {
      return t.toUpperCase() + ' 空间模型' + (m.feMode === 'entity' ? ' · 个体 FE' : '');
    }
    if (t === 'logit' || t === 'probit' || t === 'poisson' || t === 'qreg') {
      return (t === 'qreg' ? '分位数回归' : t.toUpperCase()) + ' · ' + (m.se === 'ols' ? '普通 SE' : '稳健 SE');
    }
    var parts = [];
    parts.push(m.se === 'ols' ? '普通 SE' : m.se === 'hc1' ? '稳健 SE' : '聚类 SE');
    if (m.feMode === 'entity') parts.push('个体 FE');
    if (m.feMode === 'twoway') parts.push('双向 FE');
    return parts.join(' · ');
  }
  function runRegression() {
    if (!S.data) return toast('请先导入数据', true);
    var est = $('#estMethod').value;
    var y = $('#regY').value;
    if (!y) return toast('请选择因变量', true);
    var xs = regX.get(), cs = regC.get();
    var feMode = S.fe, se = S.se;
    var feEntity = $('#feEntity').value, feTime = $('#feTime').value;
    var cluster = $('#clusterVar').value;
    if (feMode !== 'none' && !feEntity) return toast('请选择个体变量', true);
    if (feMode === 'twoway' && !feTime) return toast('请选择时间变量', true);
    if (se === 'cluster' && !cluster) return toast('请选择聚类变量', true);

    try {
      var res, regressors, sampleIdx = null;
      var ivE = est === 'iv' ? ivEndog.get() : [], ivI = est === 'iv' ? ivInst.get() : [];
      var doIV = est === 'iv' && ivE.length > 0 && ivI.length > 0;
      if (est === 'iv' && !doIV && ivE.length) {
        xs = xs.concat(ivE.filter(function (n) { return xs.indexOf(n) < 0 && cs.indexOf(n) < 0; }));
      }
      if (doIV) {
        var endog = ivE, inst = ivI;
        var overlap = inst.filter(function (n) { return cs.indexOf(n) >= 0 || endog.indexOf(n) >= 0; });
        if (overlap.length) return toast('工具变量不能同时作为控制变量或内生变量：' + overlap.join('、'), true);
        var namesI = [y].concat(cs, endog, inst, se === 'cluster' ? [cluster] : []);
        var idxI = completeIdx(namesI);
        if (idxI.length < 30) return toast('有效样本不足 30（N=' + idxI.length + '）', true);
        var specI = {
          y: pick(y, idxI),
          exog: cs.map(function (v) { return pick(v, idxI); }),
          exogNames: cs,
          endog: endog.map(function (v) { return pick(v, idxI); }),
          endogNames: endog,
          inst: inst.map(function (v) { return pick(v, idxI); }),
          instNames: inst,
          se: se,
          cluster: se === 'cluster' ? pick(cluster, idxI) : null,
          clusterName: se === 'cluster' ? cluster : null
        };
        res = MLStats.ivreg(specI);
        regressors = cs.concat(endog);
        sampleIdx = idxI;
      } else if (est === 're' || est === 'fd' || est === 'abgmm' || est === 'sysgmm') {
        if (!xs.length) return toast('请选择核心解释变量', true);
        if (!feEntity) return toast('请选择个体变量（面板设定）', true);
        if (est !== 're' && !feTime) return toast('请选择时间变量（面板设定）', true);
        regressors = xs.concat(cs);
        var needP = [y].concat(regressors, [feEntity], est === 're' ? [] : [feTime],
          se === 'cluster' ? [cluster] : []);
        var idxP = completeIdx(needP);
        if (idxP.length < 30) return toast('有效样本不足 30（N=' + idxP.length + '）', true);
        var specP = {
          y: pick(y, idxP),
          yname: y,
          xcols: regressors.map(function (v) { return pick(v, idxP); }),
          xnames: regressors,
          fe: [{ name: feEntity, groups: pick(feEntity, idxP).map(String) }],
          time: est === 're' ? null : pick(feTime, idxP).map(Number),
          se: se,
          cluster: se === 'cluster' ? pick(cluster, idxP) : null,
          clusterName: se === 'cluster' ? cluster : null
        };
        res = est === 're' ? MLEcon.re(specP) : est === 'fd' ? MLEcon.fd(specP) :
          est === 'sysgmm' ? MLEcon.sysgmm(specP) : MLEcon.abgmm(specP);
        sampleIdx = idxP;
      } else if (est === 'logit' || est === 'probit' || est === 'poisson' || est === 'qreg') {
        if (!xs.length) return toast('请选择核心解释变量', true);
        regressors = xs.concat(cs);
        var needD = [y].concat(regressors, se === 'cluster' ? [cluster] : []);
        var idxD = completeIdx(needD);
        if (idxD.length < 30) return toast('有效样本不足 30（N=' + idxD.length + '）', true);
        var yv = pick(y, idxD);
        if (est === 'logit' || est === 'probit') {
          for (var bv = 0; bv < yv.length; bv++) {
            if (yv[bv] !== 0 && yv[bv] !== 1) return toast(est.toUpperCase() + ' 要求因变量为 0/1 二值变量', true);
          }
        }
        if (est === 'poisson') {
          for (var pv = 0; pv < yv.length; pv++) {
            if (yv[pv] < 0 || yv[pv] !== Math.floor(yv[pv])) return toast('Poisson 要求因变量为非负整数', true);
          }
        }
        var specD = {
          y: yv,
          xcols: regressors.map(function (v) { return pick(v, idxD); }),
          xnames: regressors,
          se: se,
          cluster: se === 'cluster' ? pick(cluster, idxD) : null,
          clusterName: se === 'cluster' ? cluster : null,
          tau: parseFloat($('#qTau').value) || 0.5
        };
        res = est === 'logit' ? MLEcon.logit(specD) : est === 'probit' ? MLEcon.probit(specD) :
          est === 'poisson' ? MLEcon.poisson(specD) : MLEcon.qreg(specD);
        sampleIdx = idxD;
      } else {
        if (!xs.length) return toast('请选择核心解释变量', true);
        regressors = xs.concat(cs);
        var feVars = [];
        if (feMode !== 'none') feVars.push(feEntity);
        if (feMode === 'twoway') feVars.push(feTime);
        var names = [y].concat(regressors, feVars, se === 'cluster' ? [cluster] : []);
        var idx = completeIdx(names);
        if (idx.length < 20) return toast('有效样本不足 20（N=' + idx.length + '）', true);
        var fe = [];
        if (feMode !== 'none') fe.push({ name: feEntity, groups: pick(feEntity, idx).map(String) });
        if (feMode === 'twoway') fe.push({ name: feTime, groups: pick(feTime, idx).map(String) });
        res = MLStats.regress({
          y: pick(y, idx),
          xcols: regressors.map(function (v) { return pick(v, idx); }),
          xnames: regressors,
          fe: fe,
          se: se,
          cluster: se === 'cluster' ? pick(cluster, idx) : null,
          clusterName: se === 'cluster' ? cluster : null
        });
        sampleIdx = idx;
      }

      var nm = $('#modelName').value.trim() || ('模型 ' + (S.models.length + 1));
      var model = {
        id: 'm' + (++S.seq), name: nm, res: res, est: (est === 'iv' && !doIV) ? 'ols' : est, y: y, xs: xs, cs: cs,
        endog: doIV ? ivE : [], inst: doIV ? ivI : [],
        feMode: (est === 're' || est === 'fd' || est === 'abgmm' || est === 'sysgmm') ? 'none' : feMode,
        feEntity: feEntity, feTime: feTime, se: est === 'qreg' ? 'ols' : se, cluster: cluster,
        idx: sampleIdx, saved: false, created: new Date()
      };
      S.current = model;
      renderResult(model);
      renderDiagModelSelect();
      renderDiag(model);
      if (est === 'iv' && !doIV) toast('未同时指定内生变量与工具变量，已按普通回归估计（N=' + res.n + '）');
      else toast('估计完成：N=' + res.n + '，' + estTitle(model));
    } catch (e) {
      toast(e.message || '估计失败', true);
    }
  }
  function starsText(c) {
    return c.star ? '<span class="star">' + c.star + '</span>' : '';
  }
  function renderResult(m) {
    var r = m.res;
    var t = r.type;
    var isZ = t === 'logit' || t === 'probit' || t === 'poisson' || t === 'qreg' || t === 'abgmm' || t === 'sysgmm';
    var seLabel = (t === 'abgmm' || t === 'sysgmm') ? '一步 GMM · 按个体聚类稳健标准误' :
      m.se === 'ols' ? '普通标准误' : m.se === 'hc1' ? '异方差稳健标准误（HC1）' :
      m.se === 'hc3' ? '异方差稳健标准误（HC3）' : '聚类稳健标准误（' + m.cluster + '）';
    var feLabel = t === 'iv' ? '无' : (t === 'logit' || t === 'probit' || t === 'poisson' || t === 'qreg') ? '混合截面' :
      (t === 're' ? '随机效应（' + m.feEntity + '）' : t === 'fd' ? '一阶差分（' + m.feEntity + '）' :
        t === 'abgmm' ? '差分 GMM（' + m.feEntity + '）' :
        t === 'sysgmm' ? '系统 GMM（' + m.feEntity + '）' :
          (m.feMode === 'none' ? '无' :
            (m.feMode === 'entity' ? '个体固定效应（' + m.feEntity + '）' : '个体＋时间固定效应（' + m.feEntity + '，' + m.feTime + '）')));
    var html = '<div class="card-b">' +
      '<div class="result-head"><div class="result-title"><h3>' + esc(m.name) + '</h3>' +
      '<span class="mono">' + estTitle(m) + '</span></div>' +
      '<div style="display:flex;gap:8px"><button class="btn sm" id="btnSaveModel">保存模型</button>' +
      '<button class="btn sm" id="btnCopyReg">复制结果</button></div></div>' +
      '<div class="model-meta"><span class="tag solid">因变量 ' + esc(m.y) + '</span>' +
      '<span class="tag">' + seLabel + '</span>' +
      '<span class="tag">' + feLabel + '</span>' +
      '<span class="tag">N = ' + r.n + '</span>' +
      (t === 'iv' ? (function () {
        var f = Math.min.apply(null, r.firstF);
        return '<span class="tag ' + (f < 10 ? 'warn' : 'ok') + '">第一阶段 F = ' + fmt(f, 2) +
          (f < 10 ? '（弱工具变量）' : '') + '</span>';
      })() : '') +
      (t === 'iv' && r.sarganDf > 0 ? '<span class="tag ' + (r.sarganP < 0.1 ? 'warn' : 'ok') +
        '">Sargan = ' + fmt(r.sargan, 2) + '（df=' + r.sarganDf + '，p=' + fmt(r.sarganP, 3) + '）</span>' : '') +
      (t === 'abgmm' || t === 'sysgmm' ? (r.hansenDf > 0 ?
        '<span class="tag ' + (r.hansenP < 0.1 ? 'warn' : 'ok') + '">Hansen J = ' +
        fmt(r.hansenJ, 2) + '（df=' + r.hansenDf + '，p=' + fmt(r.hansenP, 3) + '）</span>' :
        '<span class="tag">恰好识别（无过度识别检验）</span>') : '') +
      (t === 'sysgmm' ? '<span class="tag">工具变量 ' + r.instrumentCount + ' 个 · 个体 ' + r.nGroups +
        ' 个 · 差分/水平方程各 ' + (r.n / 2) + ' 行</span>' : '') +
      (t === 're' ? '<span class="tag">σu=' + fmt(r.sigma_u, 3) + ' / σε=' + fmt(r.sigma_e, 3) + '</span>' : '') +
      '<span class="tag">样本 ' + (r.design && r.design.length ? r.design.length : r.n) + '</span></div>' +
      '</div>' +
      '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<table class="tbl"><thead><tr><th>变量</th><th class="num">系数</th><th class="num">标准误</th>' +
      '<th class="num">' + (isZ ? 'z 值' : 't 值') + '</th><th class="num">p 值</th><th class="num">95% 置信区间</th></tr></thead><tbody>';
    r.coefs.forEach(function (c) {
      html += '<tr><td class="name">' + esc(c.name) + '</td>' +
        '<td class="num"><b>' + fmt(c.b, 4) + '</b>' + starsText(c) + '</td>' +
        '<td class="num">' + fmt(c.se, 4) + '</td>' +
        '<td class="num">' + fmt(c.t, 3) + '</td>' +
        '<td class="num">' + fmt(c.p, 4) + '</td>' +
        '<td class="num">[' + fmt(c.lo, 3) + ', ' + fmt(c.hi, 3) + ']</td></tr>';
    });
    html += '</tbody></table></div>' +
      '<div class="stat-strip"><div><div class="lab">观测数</div><div class="val">' + r.n + '</div></div>' +
      '<div><div class="lab">' + ((t === 'logit' || t === 'probit' || t === 'poisson') ? 'Pseudo R²' :
        (m.feMode === 'none' || t === 'fd' || t === 're' || t === 'qreg' || t === 'abgmm' || t === 'sysgmm' ? 'R²' : '组内 R²')) +
      '</div><div class="val">' + fmt(r.r2, 4) + '</div></div>' +
      '<div><div class="lab">' + ((t === 'logit' || t === 'probit' || t === 'poisson') ? '对数似然' : '调整 R²') +
      '</div><div class="val">' + ((t === 'logit' || t === 'probit' || t === 'poisson') ? fmt(r.loglik, 1) : fmt(r.r2adj, 4)) + '</div></div>' +
      '<div><div class="lab">' + ((t === 'logit' || t === 'probit' || t === 'poisson') ? 'AIC' : '残差标准差') +
      '</div><div class="val">' + ((t === 'logit' || t === 'probit' || t === 'poisson') ? fmt(r.aic, 1) : fmt(r.sigma, 4)) + '</div></div>' +
      '<div><div class="lab">' + (m.se === 'cluster' ? '聚类数' : '参数个数') + '</div><div class="val">' +
      (m.se === 'cluster' ? clusterCount(m) : r.k) + '</div></div></div>' +
      '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
      coefChart(r) + '</div></div>' +
      (r.ame && r.ame.length ? '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
        '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">平均边际效应（AME）</b>' +
        '<span class="meta" style="margin-left:8px">dy/dx，对应 Stata 的 margins, dydx(*)</span></div>' +
        '<table class="tbl"><thead><tr><th>变量</th><th class="num">dy/dx</th></tr></thead><tbody>' +
        r.ame.map(function (a) {
          return '<tr><td class="name">' + esc(a.name) + '</td><td class="num">' + fmt(a.dy, 4) + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '') +
      '<div class="card-b" style="border-top:1px solid var(--rule-2);background:var(--wash-2)">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
      '<b style="font-size:12.5px">Stata 等价命令</b><span class="meta" style="font-family:var(--mono);font-size:10.5px;color:var(--muted)">CODE</span></div>' +
      '<pre class="code" id="stataCode">' + esc(stataCode(m)) + '</pre></div>';

    var card = $('#regResultCard');
    card.innerHTML = html;
    $('#btnSaveModel').addEventListener('click', saveModel);
    $('#btnCopyReg').addEventListener('click', function () {
      copyText(stataCode(m) + '\n\n' + plainTable([m]));
    });
    renderSpecSummary(m);
  }
  function clusterCount(m) {
    if (!m.cluster) return '—';
    var c = colByName(m.cluster);
    if (!c) return '—';
    var seen = Object.create(null), n = 0;
    for (var i = 0; i < c.values.length; i++) {
      var v = c.values[i];
      if (v === '') continue;
      if (!seen[v]) { seen[v] = 1; n++; }
    }
    return n;
  }
  function stataCode(m) {
    var y = m.y, xs = m.xs || [], cs = m.cs || [];
    var vce = m.se === 'cluster' ? 'vce(cluster ' + m.cluster + ')' : m.se === 'ols' ? '' : 'vce(robust)';
    var lines = ['* 计量工坊 MetriLab 自动生成'];
    var rhs = xs.concat(cs).join(' ');
    if (m.est === 'iv') {
      var en = m.endog.join(' ');
      var iv = m.inst.join(' ');
      lines.push('ivregress 2sls ' + y + ' ' + cs.join(' ') + ' (' + en + ' = ' + iv + ')' + (vce ? ', ' + vce : ''));
      lines.push('estat firststage');
      lines.push('estat overid');
    } else if (m.est === 're') {
      lines.push('xtset ' + m.feEntity + (m.feTime ? ' ' + m.feTime : ''));
      lines.push('xtreg ' + y + ' ' + rhs + ', re' + (vce ? ' ' + vce : ''));
      lines.push('estat theta');
    } else if (m.est === 'fd') {
      lines.push('xtset ' + m.feEntity + ' ' + m.feTime);
      lines.push('reg D.' + y + ' ' + xs.concat(cs).map(function (v) { return 'D.' + v; }).join(' ') +
        ', noconstant' + (vce ? ' ' + vce : ''));
    } else if (m.est === 'abgmm') {
      lines.push('xtset ' + m.feEntity + ' ' + m.feTime);
      lines.push('xtabond2 ' + y + ' L.' + y + ' ' + rhs + ', gmm(L.' + y + ') iv(' + rhs + ') noleveleq robust');
      lines.push('estat abond');
    } else if (m.est === 'sysgmm') {
      lines.push('xtset ' + m.feEntity + ' ' + m.feTime);
      lines.push('xtabond2 ' + y + ' L.' + y + ' ' + rhs + ', gmm(L.' + y + ') iv(' + rhs + ') robust');
      lines.push('estat abond');
    } else if (m.est === 'logit' || m.est === 'probit') {
      lines.push(m.est + ' ' + y + ' ' + rhs + (vce ? ', ' + vce : ''));
      lines.push('margins, dydx(*)');
      lines.push('estat classification');
    } else if (m.est === 'poisson') {
      lines.push('poisson ' + y + ' ' + rhs + (vce ? ', ' + vce : ''));
      lines.push('estat gof');
    } else if (m.est === 'qreg') {
      lines.push('qreg ' + y + ' ' + rhs + ', quantile(' + (m.res.tau || 0.5) + ')');
      lines.push('estat summarize');
    } else if (m.feMode === 'none') {
      lines.push('reg ' + y + ' ' + rhs + (vce ? ', ' + vce : ''));
    } else {
      var absorb = m.feMode === 'entity' ? m.feEntity : (m.feEntity + ' ' + m.feTime);
      lines.push('reghdfe ' + y + ' ' + rhs + ', absorb(' + absorb + ')' + (vce ? ' ' + vce : ''));
    }
    if (m.se === 'hc3') lines[lines.length - 1] = lines[lines.length - 1].replace('vce(robust)', 'vce(robust)');
    return lines.join('\n');
  }
  function renderSpecSummary(m) {
    var el = $('#specSummary');
    if (!m) { el.innerHTML = ''; return; }
    el.innerHTML = '<div class="card" style="margin-bottom:16px"><div class="card-b pad-sm" style="display:flex;gap:18px;flex-wrap:wrap;align-items:center;font-size:12.5px;color:var(--muted)">' +
      '<span style="font-family:var(--mono);font-size:10.5px;letter-spacing:.1em">CURRENT SPEC</span>' +
      '<span>因变量 <b style="color:var(--ink)">' + esc(m.y) + '</b></span>' +
      (m.xs.length ? '<span>核心解释 <b style="color:var(--ink)">' + esc(m.xs.join('、')) + '</b></span>' : '') +
      (m.cs.length ? '<span>控制变量 <b style="color:var(--ink)">' + m.cs.length + '</b> 个</span>' : '') +
      '<span>' + specString(m) + '</span>' +
      '</div></div>';
  }
  function saveModel() {
    if (!S.current) return;
    var m = S.current;
    if (m.saved) { toast('该模型已保存'); return; }
    m.saved = true;
    S.models.push(m);
    S.exportSel.push(m.id);
    renderModelList();
    renderExportList();
    renderExportPreview();
    renderDiagModelSelect();
    toast('模型已保存：' + m.name);
  }
  function renderModelList() {
    var wrap = $('#modelList');
    $('#modelCount').textContent = S.models.length + ' 个';
    if (!S.models.length) {
      wrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><p>运行回归后点击「保存模型」，即可在这里做多模型对比与导出。</p></div>';
      return;
    }
    wrap.innerHTML = S.models.map(function (m, i) {
      return '<div class="model-row"><span class="idx">M' + (i + 1) + '</span><div><div class="nm">' + esc(m.name) +
        '</div><div class="spec">' + esc(m.y) + ' ~ ' + esc((m.xs.length ? m.xs : m.endog).join(' + ')) +
        (m.cs.length ? ' + ' + m.cs.length + ' 控制' : '') + ' · ' + specString(m) + ' · N=' + m.res.n + '</div></div>' +
        '<div class="acts"><button class="btn sm" data-act="view" data-id="' + m.id + '">查看</button>' +
        '<button class="btn sm danger" data-act="del" data-id="' + m.id + '">删除</button></div></div>';
    }).join('');
  }
  function renderDiagModelSelect() {
    var sel = $('#diagModel');
    var cur = sel.value;
    sel.innerHTML = '<option value="current">当前估计</option>' + S.models.map(function (m, i) {
      return '<option value="' + m.id + '">M' + (i + 1) + ' · ' + esc(m.name) + '</option>';
    }).join('');
    if (cur && (cur === 'current' || S.models.some(function (m) { return m.id === cur; }))) sel.value = cur;
  }
  function modelById(id) {
    for (var i = 0; i < S.models.length; i++) if (S.models[i].id === id) return S.models[i];
    return null;
  }

  /* ================= 机制检验 ================= */
  var meC = null, mechMode = 'mod', meFe = 'none', meSe = 'ols';

  function refreshMechSelects() {
    fillSelect('#meY', null, true);
    fillSelect('#meX', null, true);
    fillSelect('#meMod', null, true);
    fillSelect('#meMed', null, true);
    if (!S.data) return;
    var nums = S.data.cols.filter(function (c) { return c.type === 'num'; }).map(function (c) { return c.name; });
    function prefer(cur, keys, fallback) {
      if (cur) return cur;
      for (var i = 0; i < keys.length; i++) if (nums.indexOf(keys[i]) >= 0) return keys[i];
      return fallback || '';
    }
    $('#meY').value = prefer($('#meY').value, ['lnGTFP'], nums[0] || '');
    $('#meX').value = prefer($('#meX').value, ['DEI'], nums[1] || '');
    $('#meMod').value = prefer($('#meMod').value, ['urban', 'gov', 'rd', 'ind', 'lnpgdp'], '');
    $('#meMed').value = prefer($('#meMed').value, ['rd', 'ind', 'urban', 'gov', 'lnpgdp'], '');
    if (meC) { meC.prune(); meC.render(); }
  }

  function mechSample() {
    if (!S.data) { toast('请先导入数据', true); return null; }
    var y = $('#meY').value, x = $('#meX').value;
    var m = mechMode === 'mod' ? $('#meMod').value : $('#meMed').value;
    var cs = meC ? meC.get().filter(function (v) { return v !== x && v !== m; }) : [];
    if (!y || !x) { toast('请选择因变量与核心解释变量', true); return null; }
    if (!m) { toast(mechMode === 'mod' ? '请选择调节变量' : '请选择中介变量', true); return null; }
    if (m === x) { toast('调节／中介变量不能与核心解释变量相同', true); return null; }
    if (y === m) { toast('中介变量不能与因变量相同', true); return null; }
    var need = [y, x, m].concat(cs);
    var entV = $('#feEntity').value, timeV = $('#feTime').value;
    if (meFe !== 'none') {
      if (!entV) { toast('请先在回归页选择个体变量，或改为无固定效应', true); return null; }
      need.push(entV);
      if (meFe === 'twoway') {
        if (!timeV) { toast('双向固定效应需要时间变量', true); return null; }
        need.push(timeV);
      }
    }
    var idx = completeIdx(need);
    if (idx.length < 20) { toast('有效样本不足（N=' + idx.length + '）', true); return null; }
    return { y: y, x: x, m: m, cs: cs, idx: idx, entV: entV, timeV: timeV };
  }

  function runMech() {
    var s = mechSample();
    if (!s) return;
    if (typeof MLEffect === 'undefined') return toast('机制检验组件未加载', true);
    var yv = pick(s.y, s.idx), xv = pick(s.x, s.idx), mv = pick(s.m, s.idx);
    var ctrl = s.cs.map(function (v) { return pick(v, s.idx); });
    var fe = [], groups = null;
    if (meFe !== 'none') {
      groups = pick(s.entV, s.idx).map(String);
      fe.push({ name: s.entV, groups: groups });
      if (meFe === 'twoway') fe.push({ name: s.timeV, groups: pick(s.timeV, s.idx).map(String) });
    }
    var opt = {
      y: yv, x: xv, controls: ctrl, ctrlNames: s.cs, fe: fe, se: meSe,
      cluster: null, groups: groups, center: true,
      boot: parseInt($('#meBoot').value, 10) || 0
    };
    var wrap = $('#mechResult');
    wrap.innerHTML = '<div class="note" style="padding:16px 18px">正在估计' +
      (opt.boot ? '（含 ' + opt.boot + ' 次 Bootstrap，请稍候）' : '') + '…</div>';
    $('#mechMeta').textContent = '计算中';
    setTimeout(function () {
      try {
        if (mechMode === 'mod') {
          opt.mod = mv;
          renderModeration(MLEffect.moderation(opt), s);
        } else {
          opt.med = mv;
          renderMediation(MLEffect.mediation(opt), s);
        }
      } catch (e) {
        wrap.innerHTML = '<div class="note" style="padding:16px 18px">' + esc(e.message || '机制检验失败') + '</div>';
        $('#mechMeta').textContent = '无法完成';
      }
    }, 60);
  }

  function mechCard(lab, val, sub) {
    return '<div class="stat-card"><div class="lab">' + esc(lab) + '</div><div class="val">' + val +
      '</div><div class="sub">' + esc(sub || '') + '</div></div>';
  }
  /* 量纲差异大时保留有效数字，避免 0.0000 */
  function fmtC(v) {
    if (!isFinite(v)) return '—';
    var a = Math.abs(v);
    if (a === 0) return '0.0000';
    if (a >= 0.001) return v.toFixed(4);
    if (a >= 0.0001) return v.toFixed(5);
    return v.toExponential(2);
  }

  function renderModeration(out, s) {
    var r = out.res, it = out.inter;
    $('#mechTitle').textContent = '调节效应：' + s.x + ' × ' + s.m;
    $('#mechMeta').textContent = 'N = ' + r.n + ' · ' + (out.center ? '交互项已中心化' : '未中心化');
    var html = '<div class="grid-4" style="padding:16px 18px 4px">' +
      mechCard('交互项系数', fmtC(it.b) + starsText(it), '标准误 ' + fmtC(it.se)) +
      mechCard('p 值', it.p < 0.001 ? '<0.001' : fmt(it.p, 3), it.p < 0.1 ? '调节效应显著' : '调节效应不显著') +
      mechCard('Bootstrap 95% 区间',
        out.boot ? '[' + fmtC(out.boot.lo) + ', ' + fmtC(out.boot.hi) + ']' : '未运行',
        out.boot ? 'B = ' + out.boot.B + '，' + (out.boot.lo > 0 || out.boot.hi < 0 ? '不含 0' : '包含 0') : '右侧可设次数') +
      mechCard('样本量', String(r.n), 'R² = ' + fmt(r.r2, 3)) + '</div>';
    html += '<table class="tbl" style="margin-top:6px"><thead><tr><th>变量</th><th class="num">系数</th>' +
      '<th class="num">标准误</th><th class="num">t 值</th><th class="num">p 值</th></tr></thead><tbody>';
    r.coefs.forEach(function (c) {
      html += '<tr><td class="name">' + esc(c.name) + '</td><td class="num"><b>' + fmtC(c.b) +
        '</b>' + starsText(c) + '</td><td class="num">' + fmtC(c.se) + '</td><td class="num">' +
        fmt(c.t, 3) + '</td><td class="num">' + (c.p < 0.001 ? '<0.001' : fmt(c.p, 3)) + '</td></tr>';
    });
    html += '</tbody></table>';
    html += '<div class="card-b" style="border-top:1px solid var(--rule-2)">' +
      '<b style="font-size:12.5px">简单斜率</b><span class="meta" style="margin-left:8px">' + esc(s.x) +
      ' 对 ' + esc(s.y) + ' 的边际效应随 ' + esc(s.m) + ' 取值变化（±1 个标准差）</span>' +
      '<table class="tbl" style="margin-top:8px"><thead><tr><th>调节水平</th><th class="num">边际效应</th>' +
      '<th class="num">标准误</th><th class="num">t 值</th><th class="num">p 值</th></tr></thead><tbody>';
    out.slopes.forEach(function (v) {
      html += '<tr><td class="name">' + esc(v.label) + '</td><td class="num"><b>' + fmtC(v.b) + '</b></td>' +
        '<td class="num">' + fmtC(v.se) + '</td><td class="num">' + fmt(v.t, 3) + '</td><td class="num">' +
        (v.p < 0.001 ? '<0.001' : fmt(v.p, 3)) + '</td></tr>';
    });
    html += '</tbody></table></div>';
    html += '<div class="note" style="padding:12px 18px 16px">判读：交互项显著说明' + esc(s.m) +
      ' 对 ' + esc(s.x) + ' 的影响存在调节作用；若高调节水平下边际效应更大且显著，即为"增强型"调节。' +
      '交互项系数与中心化无关，中心化只改变主效应的含义。</div>';
    $('#mechResult').innerHTML = html;
  }

  function renderMediation(out, s) {
    $('#mechTitle').textContent = '中介效应：' + s.x + ' → ' + s.m + ' → ' + s.y;
    $('#mechMeta').textContent = 'N = ' + out.eqC.n + ' · 逐步法 + Sobel' + (out.boot ? ' + Bootstrap' : '');
    var sig = out.boot ? (out.boot.lo > 0 || out.boot.hi < 0) : (isFinite(out.sobelP) && out.sobelP < 0.1);
    var html = '<div class="grid-4" style="padding:16px 18px 4px">' +
      mechCard('总效应 c', fmt(out.c.b, 4) + starsText(out.c), '标准误 ' + fmt(out.c.se, 4)) +
      mechCard('间接效应 a×b', fmt(out.indirect, 4), 'Bootstrap 区间 ' + (out.boot ? '[' + fmt(out.boot.lo, 3) + ', ' + fmt(out.boot.hi, 3) + ']' : '未运行')) +
      mechCard('Sobel 检验', 'z = ' + fmt(out.sobelZ, 3), 'p = ' + (out.sobelP < 0.001 ? '<0.001' : fmt(out.sobelP, 3))) +
      mechCard('中介占比', isFinite(out.prop) ? (out.prop * 100).toFixed(1) + '%' : '—',
        sig ? '间接效应显著' : '间接效应不显著') + '</div>';
    html += '<table class="tbl" style="margin-top:6px"><thead><tr><th>方程</th><th>系数</th>' +
      '<th class="num">估计值</th><th class="num">标准误</th><th class="num">p 值</th></tr></thead><tbody>';
    function row(eq, label, c) {
      if (!c) return '';
      return '<tr><td class="name">' + esc(eq) + '</td><td>' + esc(label) + '</td><td class="num"><b>' +
        fmt(c.b, 4) + '</b>' + starsText(c) + '</td><td class="num">' + fmt(c.se, 4) +
        '</td><td class="num">' + (c.p < 0.001 ? '<0.001' : fmt(c.p, 3)) + '</td></tr>';
    }
    html += row('方程 1：' + s.y + ' ← ' + s.x, '总效应 c', out.c);
    html += row('方程 2：' + s.m + ' ← ' + s.x, 'a（X→M）', out.a);
    html += row('方程 3：' + s.y + ' ← ' + s.x + ' + ' + s.m, 'b（M→Y）', out.b);
    html += row('方程 3：' + s.y + ' ← ' + s.x + ' + ' + s.m, "c'（直接效应）", out.cp);
    html += '</tbody></table>';
    var verdict;
    if (sig && out.cp && out.cp.p < 0.1) verdict = '部分中介：间接效应显著，且直接效应仍显著';
    else if (sig && out.cp && out.cp.p >= 0.1) verdict = '完全中介：间接效应显著，直接效应不再显著';
    else verdict = '中介效应不成立：间接效应的置信区间包含 0';
    html += '<div class="note" style="padding:12px 18px 16px"><b>判读：</b>' + esc(verdict) +
      (out.boot ? '（Bootstrap=' + out.boot.B + ' 次，' + (out.boot.lo > 0 || out.boot.hi < 0 ? '区间不含 0' : '区间含 0') + '）' : '') +
      '。中介占比 = a×b / c，仅作参考，直接与间接效应方向相反时该比例无实质含义。</div>';
    $('#mechResult').innerHTML = html;
  }

  /* ================= 政策评估 DID ================= */
  var didC = null, didMode = 'base', didType = 'two', didSe = 'hc1';
  var didTitles = {
    base: '基准 DID', event: '事件研究与平行趋势', parallel: '平行趋势检验',
    stagger: '交错处理稳健估计',
    psm: 'PSM-DID', ddd: '三重差分 DDD', placebo: '安慰剂检验'
  };
  var didHints = {
    base: '双向固定效应下估计处理效应；两期设定同时给出处理组／对照组的四格均值表。',
    event: '以政策前一期为基准，估计各相对时点的处理效应，并联合检验前置项是否为零。',
    parallel: '专门检验政策前处理组与对照组是否同趋势：前置期联合检验、线性趋势差异检验，多期还给出 Sun–Abraham 前置检验。',
    stagger: 'Callaway–Sant\'Anna 分组-时期 ATT 与 Sun–Abraham 交互加权，避免交错处理下 TWFE 的负权重。',
    psm: 'Logit 估计倾向得分，最近邻卡尺匹配后估计 DID，并报告匹配前后的标准化偏差。',
    ddd: '需要 0/1 的第三维分组变量，估计「处理组 × 政策后 × 分组」的三重交互。',
    placebo: '随机重排处理分配（保留处理个体数量），重复估计并给出经验 p 值。'
  };

  function refreshDIDSelects() {
    fillSelect('#didY', null, true); fillSelect('#didTreat'); fillSelect('#didPost');
    fillSelect('#didFirst'); fillSelect('#didInt', null, true);
    fillSelect('#didEntity'); fillSelect('#didTime'); fillSelect('#didCluster'); fillSelect('#didS');
    if (!S.data) { renderDIDStats(); return; }
    var nums = S.data.cols.filter(function (c) { return c.type === 'num'; }).map(function (c) { return c.name; });
    function prefer(id, keys, fallback) {
      var cur = $(id).value;
      if (cur) return cur;
      for (var i = 0; i < keys.length; i++) if (nums.indexOf(keys[i]) >= 0) return keys[i];
      return fallback || '';
    }
    $('#didY').value = prefer('#didY', ['lnGTFP', 'y', 'gdp', 'roa'], nums[0] || '');
    $('#didTreat').value = prefer('#didTreat', ['treat', 'treated', 'did_treat', 'policy', '处理组'], '');
    $('#didPost').value = prefer('#didPost', ['post', 'after', 'policy_post', '政策后'], '');
    $('#didFirst').value = prefer('#didFirst', ['first', 'first_year', 'policy_year', 'gvar', 'cohort', '首次处理年份'], '');
    $('#didInt').value = prefer('#didInt', ['intensity', 'dose', '强度'], '');
    if (!$('#didEntity').value)// 个体
      $('#didEntity').value = $('#feEntity').value || S.panel.id || '';
    if (!$('#didTime').value)
      $('#didTime').value = $('#feTime').value || S.panel.time || '';
    if (!$('#didCluster').value) $('#didCluster').value = $('#didEntity').value;
    if (!$('#didS').value) $('#didS').value = prefer('#didS', ['group2', 'south', 'east', '分组'], '');
    if (didC) { didC.prune(); didC.render(); }
    renderDIDStats();
  }

  function renderDIDStats() {
    var wrap = $('#didStats');
    if (!wrap) return;
    function card(lab, val, sub) {
      return '<div class="stat-card"><div class="lab">' + lab + '</div><div class="val">' + val +
        '</div><div class="sub">' + sub + '</div></div>';
    }
    if (!S.data) {
      wrap.innerHTML = card('观测数', '—', '尚未载入数据') + card('个体数', '—', '—') +
        card('时期数', '—', '—') + card('处理个体', '—', '—');
      return;
    }
    var entV = $('#didEntity').value, timeV = $('#didTime').value;
    var n = S.data.nrow, nEnt = '—', nT = '—', span = '—';
    if (entV) {
      var seen = {}, c = 0;
      var col = colByName(entV);
      for (var i = 0; i < col.values.length; i++) {
        var v = col.values[i];
        if (v === '') continue;
        if (!seen[v]) { seen[v] = 1; c++; }
      }
      nEnt = c;
    }
    if (timeV) {
      var ts = {}, colT = colByName(timeV);
      for (i = 0; i < colT.values.length; i++) if (isFinite(colT.values[i])) ts[colT.values[i]] = 1;
      var ks = Object.keys(ts).map(Number).sort(function (a, b) { return a - b; });
      nT = ks.length;
      if (ks.length) span = ks[0] + '–' + ks[ks.length - 1];
    }
    var nTreat = '—';
    if (didType === 'staggered') {
      var fv = $('#didFirst').value, fcol = fv ? colByName(fv) : null;
      if (fcol && entV) {
        var s2 = {}, cnt = 0, ccol = colByName(entV);
        for (i = 0; i < ccol.values.length; i++) {
          var e = ccol.values[i];
          if (e === '' || s2[e]) continue;
          s2[e] = 1;
          if (fcol.values[i] > 0) cnt++;
        }
        nTreat = cnt;
      }
    } else if (didType === 'two') {
      var tv = $('#didTreat').value, tcol = tv ? colByName(tv) : null;
      if (tcol && entV) {
        var s3 = {}, cnt2 = 0, ccol2 = colByName(entV);
        for (i = 0; i < ccol2.values.length; i++) {
          var e2 = ccol2.values[i];
          if (e2 === '' || s3[e2]) continue;
          s3[e2] = 1;
          if (tcol.values[i] > 0.5) cnt2++;
        }
        nTreat = cnt2;
      }
    }
    wrap.innerHTML = card('观测数', n, '行') + card('个体数', nEnt, '个') +
      card('时期数', nT, span) + card('处理个体', nTreat, didType === 'continuous' ? '连续强度' : '个');
  }

  function didSetup() {
    if (!S.data) throw new Error('请先导入数据');
    var y = $('#didY').value, entV = $('#didEntity').value, timeV = $('#didTime').value;
    if (!y) throw new Error('请选择因变量');
    if (!entV || !timeV) throw new Error('DID 需要个体变量与时间变量');
    var cs = didC ? didC.get() : [];
    var need = [y, entV, timeV].concat(cs);
    var treatV = '', postV = '', firstV = '', intV = '';
    if (didType === 'two') {
      treatV = $('#didTreat').value; postV = $('#didPost').value;
      if (!treatV || !postV) throw new Error('两期设定需要处理组变量与政策后时期变量');
      need.push(treatV, postV);
    } else if (didType === 'staggered') {
      firstV = $('#didFirst').value;
      if (!firstV) throw new Error('多期设定需要首次处理年份变量');
      need.push(firstV);
    } else {
      intV = $('#didInt').value; postV = $('#didPost').value;
      if (!intV || !postV) throw new Error('连续设定需要处理强度与政策后时期变量');
      need.push(intV, postV);
    }
    var clusterV = $('#didCluster').value;
    if (didSe === 'cluster') {
      if (!clusterV) throw new Error('请选择聚类变量');
      need.push(clusterV);
    }
    if (didMode === 'ddd') {
      var sNeed = $('#didS').value;
      if (sNeed && need.indexOf(sNeed) < 0) need.push(sNeed);
    }
    var idx = completeIdx(need);
    if (idx.length < 20) throw new Error('有效样本不足 20（N=' + idx.length + '）');
    var time = pick(timeV, idx).map(Number);
    for (var i = 0; i < time.length; i++) {
      if (!isFinite(time[i])) throw new Error('时间变量需要是数值年份');
    }
    var d = {
      y: pick(y, idx), time: time, entity: pick(entV, idx).map(String),
      treat: [], post: [], first: [], intensity: [],
      controls: cs.map(function (v) { return pick(v, idx); }), controlNames: cs,
      type: didType, se: didSe,
      cluster: didSe === 'cluster' ? pick(clusterV, idx) : null,
      clusterName: didSe === 'cluster' ? clusterV : null,
      idx: idx, yName: y, entV: entV, timeV: timeV,
      treatV: treatV, postV: postV, firstV: firstV, intV: intV
    };
    var j;
    if (didType === 'two') {
      var tr = pick(treatV, idx), po = pick(postV, idx);
      for (j = 0; j < tr.length; j++) {
        if (tr[j] !== 0 && tr[j] !== 1) throw new Error('处理组变量需要是 0/1');
        if (po[j] !== 0 && po[j] !== 1) throw new Error('政策后时期变量需要是 0/1');
      }
      d.treat = tr; d.post = po;
      d.first = tr.map(function () { return 0; });
      d.intensity = tr.map(function () { return 0; });
    } else if (didType === 'staggered') {
      var f = pick(firstV, idx).map(Number);
      for (j = 0; j < f.length; j++) if (!isFinite(f[j]) || f[j] < 0) throw new Error('首次处理年份应为非负数值，未处理填 0');
      d.first = f.map(function (v) { return v > 0 ? Math.round(v) : 0; });
      d.treat = d.first.map(function (v) { return v > 0 ? 1 : 0; });
      d.post = d.first.map(function () { return 0; });
      d.intensity = d.first.map(function () { return 0; });
    } else {
      var it = pick(intV, idx), po2 = pick(postV, idx);
      for (j = 0; j < po2.length; j++) if (po2[j] !== 0 && po2[j] !== 1) throw new Error('政策后时期变量需要是 0/1');
      d.intensity = it; d.post = po2;
      d.treat = po2.map(function () { return 0; });
      d.first = po2.map(function () { return 0; });
    }
    return d;
  }

  function runDIDAnalysis() {
    if (!S.data) return toast('请先导入数据', true);
    if (typeof MLDID === 'undefined') return toast('DID 组件未加载', true);
    var d;
    try { d = didSetup(); }
    catch (e) { return toast(e.message, true); }
    var wrap = $('#didResult'), meta = $('#didMeta');
    wrap.innerHTML = '<div class="note" style="padding:16px 18px">正在估计' +
      ((didMode === 'stagger' || didMode === 'placebo') ? '（含重抽样，请稍候）' : '') + '…</div>';
    if (meta) meta.textContent = '计算中';
    setTimeout(function () {
      try {
        var pre = parseInt($('#didPreWin').value, 10) || 3;
        var post = parseInt($('#didPostWin').value, 10) || 4;
        if (didMode === 'base') renderDIDBase(MLDID.twoway(d), d);
        else if (didMode === 'event') {
          if (didType === 'continuous') throw new Error('连续强度处理不适用事件研究，请切换为「多期」');
          renderDIDEvent(MLDID.eventStudy(d, pre, post), d);
        } else if (didMode === 'parallel') {
          if (didType === 'continuous') throw new Error('连续强度处理不适用平行趋势检验，请切换为「两期」或「多期」');
          renderDIDParallel(MLDID.parallel(d, pre, post), d);
        } else if (didMode === 'stagger') {
          if (didType !== 'staggered') throw new Error('交错稳健估计需要把处理结构设为「多期」');
          renderDIDStagger(d, pre, post);
        } else if (didMode === 'psm') {
          if (didType === 'continuous') throw new Error('PSM-DID 需要两期或多期的 0/1 处理');
          var k = parseInt($('#psmK').value, 10) || 1;
          var cal = parseFloat($('#psmCaliper').value) || 0.05;
          renderDIDPSM(MLDID.psm(d, { k: k, caliper: cal }), d);
        } else if (didMode === 'ddd') {
          var sV = $('#didS').value;
          if (!sV) throw new Error('三重差分需要选择第三维分组变量');
          var sArr = pick(sV, d.idx);
          for (var i = 0; i < sArr.length; i++) {
            if (sArr[i] !== 0 && sArr[i] !== 1) throw new Error('第三维分组变量需要是 0/1');
          }
          renderDIDDDD(MLDID.ddd(d, sArr), d, sV);
        } else {
          var reps = parseInt($('#didBoot').value, 10) || 250;
          renderDIDPlacebo(MLDID.placebo(d, reps), d);
        }
      } catch (e) {
        wrap.innerHTML = '<div class="note" style="padding:16px 18px">' + esc(e.message || 'DID 估计失败') + '</div>';
        if (meta) meta.textContent = '无法完成';
      }
    }, 50);
  }

  function didCoefTable(res, highlight) {
    var html = '<table class="tbl"><thead><tr><th>变量</th><th class="num">系数</th><th class="num">标准误</th>' +
      '<th class="num">t 值</th><th class="num">p 值</th><th class="num">95% 置信区间</th></tr></thead><tbody>';
    res.coefs.forEach(function (c) {
      var on = c.name === highlight;
      html += '<tr' + (on ? ' style="background:var(--wash-2)"' : '') + '><td class="name">' +
        (on ? '<b>' : '') + esc(c.name) + (on ? '</b>' : '') + '</td>' +
        '<td class="num"><b>' + fmt(c.b, 4) + '</b>' + starsText(c) + '</td>' +
        '<td class="num">' + fmt(c.se, 4) + '</td>' +
        '<td class="num">' + fmt(c.t, 3) + '</td>' +
        '<td class="num">' + fmt(c.p, 4) + '</td>' +
        '<td class="num">[' + fmt(c.lo, 3) + ', ' + fmt(c.hi, 3) + ']</td></tr>';
    });
    return html + '</tbody></table>';
  }
  function didTag(text, tone) {
    return '<span class="tag' + (tone ? ' ' + tone : '') + '">' + text + '</span>';
  }
  function didCode(lines) {
    return '<div class="card-b" style="border-top:1px solid var(--rule-2);background:var(--wash-2)">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
      '<b style="font-size:12.5px">Stata 等价命令</b><span class="meta" style="font-family:var(--mono);font-size:10.5px;color:var(--muted)">CODE</span></div>' +
      '<pre class="code">' + esc(lines.join('\n')) + '</pre></div>';
  }

  function renderDIDBase(out, d) {
    var c = out.coef;
    var seLab = d.se === 'cluster' ? '聚类标准误（' + d.clusterName + '）' : '异方差稳健标准误';
    var html = '<div class="card-b" style="padding-bottom:8px"><div class="model-meta">' +
      didTag('因变量 ' + esc(d.yName), 'solid') + didTag(seLab) +
      didTag('个体 ' + esc(d.entV)) + didTag('时间 ' + esc(d.timeV)) +
      didTag('N = ' + out.n) + didTag('处理组 ' + out.nTreated) + didTag('对照组 ' + out.nControl) + '</div></div>';
    if (out.cells) {
      html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
        '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">2×2 四格均值</b>' +
        '<span class="meta" style="margin-left:8px">政策前／后 × 处理组／对照组</span></div>' +
        '<table class="tbl"><thead><tr><th>组别</th><th class="num">政策前</th><th class="num">政策后</th><th class="num">差分</th><th class="num">观测数</th></tr></thead><tbody>' +
        '<tr><td class="name">处理组</td><td class="num">' + fmt(out.cells.tp, 3) + '</td><td class="num">' + fmt(out.cells.tq, 3) +
        '</td><td class="num">' + fmt(out.cells.d1, 3) + '</td><td class="num">' + (out.cells.ntp + out.cells.ntq) + '</td></tr>' +
        '<tr><td class="name">对照组</td><td class="num">' + fmt(out.cells.cp, 3) + '</td><td class="num">' + fmt(out.cells.cq, 3) +
        '</td><td class="num">' + fmt(out.cells.d2, 3) + '</td><td class="num">' + (out.cells.ncp + out.cells.ncq) + '</td></tr>' +
        '<tr style="background:var(--wash-2)"><td class="name"><b>DID</b></td><td class="num">—</td><td class="num">—</td>' +
        '<td class="num"><b>' + fmt(out.cells.did, 4) + '</b></td><td class="num">—</td></tr>' +
        '</tbody></table></div>';
    }
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' + didCoefTable(out.res, 'DID 处理效应') + '</div>';
    html += '<div class="stat-strip"><div><div class="lab">观测数</div><div class="val">' + out.n + '</div></div>' +
      '<div><div class="lab">组内 R²</div><div class="val">' + fmt(out.res.r2, 4) + '</div></div>' +
      '<div><div class="lab">调整 R²</div><div class="val">' + fmt(out.res.r2adj, 4) + '</div></div>' +
      '<div><div class="lab">残差标准差</div><div class="val">' + fmt(out.res.sigma, 4) + '</div></div>' +
      '<div><div class="lab">DID 系数</div><div class="val">' + fmt(c.b, 4) + '</div></div></div>';
    var code = ['* 计量工坊 MetriLab 自动生成'];
    if (d.type === 'two') {
      code.push('gen did = ' + d.treatV + '*' + d.postV);
      code.push('xtset ' + d.entV + ' ' + d.timeV);
      code.push('xtreg ' + d.yName + ' did ' + (d.controlNames.join(' ') || '') + ' i.' + d.timeV + ', fe' +
        (d.se === 'cluster' ? ' vce(cluster ' + d.clusterName + ')' : ' vce(robust)'));
    } else {
      code.push('gen post = ' + d.timeV + ' >= ' + d.firstV);
      code.push('xtset ' + d.entV + ' ' + d.timeV);
      code.push('reghdfe ' + d.yName + ' did ' + (d.controlNames.join(' ') || '') +
        ', absorb(' + d.entV + ' ' + d.timeV + ')' + (d.se === 'cluster' ? ' cluster(' + d.clusterName + ')' : ' robust'));
    }
    html += didCode(code);
    $('#didResult').innerHTML = html;
    $('#didMeta').textContent = 'DID = ' + fmt(c.b, 4) + '（p = ' + fmt(c.p, 3) + '）';
  }

  function renderDIDEvent(out, d) {
    var meta = $('#didMeta');
    var preTxt = out.preTest ? (out.preTest.p < 0.1 ? '前置系数联合显著，平行趋势存疑' : '前置系数联合不显著，平行趋势可接受') : '—';
    var html = '<div class="card-b" style="padding-bottom:8px"><div class="model-meta">' +
      didTag('事件窗口 ' + (out.nGroups ? out.nGroups + ' 个处理组' : ''), 'solid') +
      (out.preTest ? didTag('前置联合检验 χ²(' + out.preTest.df + ') = ' + fmt(out.preTest.chi2, 2) +
        '，p = ' + fmt(out.preTest.p, 3), out.preTest.p < 0.1 ? 'warn' : 'ok') : '') +
      didTag('N = ' + out.res.n) + '</div></div>' +
      '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
      MLDID.eventSvg(out.points, '事件研究：相对政策时点的系数与 95% 置信区间') + '</div></div>';
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<table class="tbl"><thead><tr><th>相对时点</th><th class="num">系数</th><th class="num">标准误</th>' +
      '<th class="num">t 值</th><th class="num">p 值</th><th class="num">95% 置信区间</th></tr></thead><tbody>';
    out.points.forEach(function (p) {
      html += '<tr><td class="name">' + esc(p.label) + (p.k === -1 ? '（基准）' : '') + '</td>' +
        '<td class="num"><b>' + fmt(p.b, 4) + '</b></td><td class="num">' + fmt(p.se, 4) + '</td>' +
        '<td class="num">' + fmt(p.b / p.se, 3) + '</td><td class="num">' + fmt(p.p, 4) + '</td>' +
        '<td class="num">[' + fmt(p.lo, 3) + ', ' + fmt(p.hi, 3) + ']</td></tr>';
    });
    html += '</tbody></table></div>';
    html += '<div class="note" style="padding:12px 18px">' + preTxt + '。前置项（相对时点小于 −1）用于检验平行趋势；' +
      '若前置项显著偏离 0，说明处理组与对照组在政策前已存在趋势差异。' +
      (out.nGroups > 1 ? '当前有 ' + out.nGroups + ' 个处理批次，TWFE 事件研究会把已处理组当作对照，前置项本身可能被污染，' +
        '请以「交错稳健」页的 Sun–Abraham 前置联合检验为准。' : '') + '</div>';
    var rhs = ['ib-1.rel'].concat(d.controlNames).join(' ');
    html += didCode([
      '* 计量工坊 MetriLab 自动生成',
      'gen rel = ' + d.timeV + ' - ' + (d.type === 'two' ? '政策年份' : d.firstV),
      'xtset ' + d.entV + ' ' + d.timeV,
      'reghdfe ' + d.yName + ' ' + rhs + ', absorb(' + d.entV + ' ' + d.timeV + ')' +
      (d.se === 'cluster' ? ' cluster(' + d.clusterName + ')' : ' robust'),
      'testparm ' + out.points.filter(function (p) { return p.k < 0; }).map(function (p) { return 'rel' + p.label; }).join(' ')
    ]);
    $('#didResult').innerHTML = html;
    if (meta) meta.textContent = out.preTest ? ('前置联合检验 p = ' + fmt(out.preTest.p, 3)) : '事件研究完成';
  }

  function renderDIDParallel(out, d) {
    var pass = out.verdict === '通过';
    var html = '<div class="card-b"><div class="model-meta">' +
      didTag('平行趋势检验', 'solid') + didTag('前置期 ' + out.nPre + ' 个') + didTag('基准期 τ = −1') +
      (out.joint ? didTag('前置联合 χ²(' + out.joint.df + ') = ' + fmt(out.joint.chi2, 2) +
        '，p = ' + fmt(out.joint.p, 3), out.joint.p < 0.1 ? 'warn' : 'ok') : '') +
      (out.saPre ? didTag('SA 前置 χ²(' + out.saPre.df + ') = ' + fmt(out.saPre.chi2, 2) +
        '，p = ' + fmt(out.saPre.p, 3), out.saPre.p < 0.1 ? 'warn' : 'ok') : '') +
      '</div><div class="grid-4" style="margin-top:12px">' +
      '<div class="stat-card"><div class="lab">前置系数联合检验</div><div class="val">' +
      (out.joint ? fmt(out.joint.p, 3) : '—') + '</div><div class="sub">' +
      (out.joint ? 'χ²(' + out.joint.df + ') = ' + fmt(out.joint.chi2, 2) : '无前置期') +
      '</div></div>' +
      '<div class="stat-card"><div class="lab">线性趋势差异</div><div class="val">' +
      (out.slope ? fmt(out.slope.p, 3) : '—') + '</div><div class="sub">' +
      (out.slope ? '斜率 ' + fmt(out.slope.b, 4) + '，se ' + fmt(out.slope.se, 4) : '前置样本不足') +
      '</div></div>' +
      '<div class="stat-card"><div class="lab">' + (out.stagger ? 'SA 前置联合检验' : '前置期个数') +
      '</div><div class="val">' + (out.stagger ? (out.saPre ? fmt(out.saPre.p, 3) : '—') : out.nPre) +
      '</div><div class="sub">' + (out.stagger ? (out.saPre ? (out.saPre.p < 0.1 ? '前置项联合显著' : '不拒绝原假设') : '无对照个体') : '政策前相对时点') +
      '</div></div>' +
      '<div class="stat-card"><div class="lab">判读</div><div class="val" style="font-size:15px">' +
      out.verdict + '</div><div class="sub">' + (pass ? '平行趋势可接受' : '平行趋势存疑') + '</div></div>' +
      '</div></div>';
    html += '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
      MLDID.eventSvg(out.points, '平行趋势：政策前各相对时点系数与 95% 置信区间') + '</div></div>';
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">政策前各期系数</b>' +
      '<span class="meta" style="margin-left:8px">全部前置期应与 0 无显著差异</span></div>' +
      '<table class="tbl"><thead><tr><th>相对时点</th><th class="num">系数</th><th class="num">标准误</th>' +
      '<th class="num">t 值</th><th class="num">p 值</th><th class="num">95% 置信区间</th><th>判读</th></tr></thead><tbody>';
    out.prePoints.forEach(function (p) {
      var zeroIn = p.lo <= 0 && p.hi >= 0;
      html += '<tr><td class="name">' + esc(p.label) + '</td>' +
        '<td class="num"><b>' + fmt(p.b, 4) + '</b></td><td class="num">' + fmt(p.se, 4) + '</td>' +
        '<td class="num">' + fmt(p.b / p.se, 3) + '</td><td class="num">' + fmt(p.p, 4) + '</td>' +
        '<td class="num">[' + fmt(p.lo, 3) + ', ' + fmt(p.hi, 3) + ']</td>' +
        '<td><span class="tag ' + (zeroIn ? 'ok' : 'warn') + '">' + (zeroIn ? '不显著' : '显著偏离') + '</span></td></tr>';
    });
    html += '</tbody></table></div>';
    if (out.slope) {
      html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
        '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">线性趋势差异检验</b>' +
        '<span class="meta" style="margin-left:8px">政策前样本，处理组 × 时间趋势的斜率</span></div>' +
        '<div class="stat-strip"><div><div class="lab">斜率系数</div><div class="val">' + fmt(out.slope.b, 4) + '</div></div>' +
        '<div><div class="lab">标准误</div><div class="val">' + fmt(out.slope.se, 4) + '</div></div>' +
        '<div><div class="lab">t 值</div><div class="val">' + fmt(out.slope.t, 3) + '</div></div>' +
        '<div><div class="lab">p 值</div><div class="val">' + fmt(out.slope.p, 4) + '</div></div>' +
        '<div><div class="lab">样本量</div><div class="val">' + out.slope.n + '</div></div></div></div>';
    }
    html += '<div class="note" style="padding:12px 18px">平行趋势检验考察政策前处理组与对照组的因变量走势是否一致：' +
      '前置系数联合检验的原假设是全部前置期系数为 0；线性趋势差异检验用政策前样本回归因变量对「处理组 × 时间趋势」，' +
      '原假设是两组斜率相同。' +
      'p 值大于 0.1 表示不拒绝原假设、平行趋势可接受；前置期系数显著偏离 0 时，应谨慎解释 DID 结果，' +
      '可改用 PSM-DID 或控制组别专属时间趋势。' +
      (out.stagger ? '多期交错处理下，TWFE 事件研究会把已处理组当作对照，前置系数可能被污染，此处判读以 Sun–Abraham 前置联合检验为准。' : '') +
      '</div>';
    var relVar = d.type === 'two' ? '政策年份' : d.firstV;
    var preCond = d.type === 'two' ? (d.postV + ' == 0') :
      (out.preStart ? (d.timeV + ' < ' + out.preStart) : '政策前');
    html += didCode([
      '* 计量工坊 MetriLab 自动生成',
      'gen rel = ' + d.timeV + ' - ' + relVar,
      'xtset ' + d.entV + ' ' + d.timeV,
      'reghdfe ' + d.yName + ' ib-1.rel ' + d.controlNames.join(' ') + ', absorb(' + d.entV + ' ' + d.timeV + ')' +
        (d.se === 'cluster' ? ' cluster(' + d.clusterName + ')' : ' robust'),
      'testparm ' + out.prePoints.map(function (p) { return 'rel' + p.label; }).join(' '),
      'gen grp = ' + (d.type === 'two' ? d.treatV : '(' + d.firstV + ' > 0)'),
      'reghdfe ' + d.yName + ' c.grp#c.' + d.timeV + ' ' + d.controlNames.join(' ') + ' if ' + preCond +
        ', absorb(' + d.entV + ' ' + d.timeV + ')' +
        (d.se === 'cluster' ? ' cluster(' + d.clusterName + ')' : ' robust')
    ]);
    $('#didResult').innerHTML = html;
    $('#didMeta').textContent = '平行趋势：' + out.verdict +
      (out.stagger && out.saPre ? '（SA 前置检验 p = ' + fmt(out.saPre.p, 3) + '）'
        : (out.joint ? '（联合检验 p = ' + fmt(out.joint.p, 3) + '）' : ''));
  }

  function renderDIDStagger(d, pre, post) {
    var B = parseInt($('#didBoot').value, 10) || 200;
    var tw = MLDID.twoway(d);
    var cs = MLDID.callaway(d, { boot: B, control: 'never' });
    var sa = MLDID.sanbraham(d, pre, post);
    var html = '<div class="card-b"><div class="model-meta">' +
      didTag('CS 分组-时期 ATT', 'solid') + didTag('Bootstrap ' + cs.B + ' 次') +
      didTag('处理组 ' + cs.nGroups) + didTag(cs.control === 'never' ? '对照：从未处理' : '对照：尚未处理') +
      didTag('N = ' + d.y.length) +
      (cs.preMean ? didTag('前置平均 ATT = ' + fmt(cs.preMean.att, 3) + '（p = ' + fmt(cs.preMean.p, 3) + '）',
        cs.preMean.p < 0.1 ? 'warn' : 'ok') : '') +
      (sa.preTest ? didTag('SA 前置联合 χ²(' + sa.preTest.df + ') = ' + fmt(sa.preTest.chi2, 2) +
        '，p = ' + fmt(sa.preTest.p, 3), sa.preTest.p < 0.1 ? 'warn' : 'ok') : '') + '</div>' +
      '<div class="grid-4" style="margin-top:12px">' +
      '<div class="stat-card"><div class="lab">CS 总体 ATT</div><div class="val">' + fmt(cs.overall.att, 4) +
      '</div><div class="sub">95% [' + fmt(cs.overall.lo, 3) + ', ' + fmt(cs.overall.hi, 3) + ']</div></div>' +
      '<div class="stat-card"><div class="lab">Bootstrap 标准误</div><div class="val">' + fmt(cs.overall.se, 4) +
      '</div><div class="sub">p = ' + fmt(cs.overall.p, 3) + '</div></div>' +
      '<div class="stat-card"><div class="lab">TWFE 估计</div><div class="val">' + fmt(tw.coef.b, 4) +
      '</div><div class="sub">p = ' + fmt(tw.coef.p, 3) + '，可能受负权重影响</div></div>' +
      '<div class="stat-card"><div class="lab">SA 前置检验</div><div class="val">' +
      (sa.preTest ? fmt(sa.preTest.p, 3) : '—') + '</div><div class="sub">' +
      (sa.preTest ? (sa.preTest.p < 0.1 ? '前置项联合显著，趋势存疑' : '平行趋势可接受') : '无前置期') +
      '</div></div>' +
      '</div></div>';
    html += '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
      MLDID.eventSvg(cs.event.map(function (p) { return { k: p.e, label: String(p.e), b: p.att, lo: p.lo, hi: p.hi }; }),
        'Callaway–Sant\'Anna：各相对时点的 ATT 与 95% 置信区间') + '</div></div>';
    var byK = {};
    cs.event.forEach(function (p) { byK[p.e] = { k: p.e, cs: p }; });
    sa.points.forEach(function (p) { (byK[p.k] = byK[p.k] || { k: p.k }).sa = p; });
    var keys = Object.keys(byK).map(Number).sort(function (a, b) { return a - b; });
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">事件时间聚合对比</b>' +
      '<span class="meta" style="margin-left:8px">CS 与 Sun–Abraham 两套估计</span></div>' +
      '<table class="tbl"><thead><tr><th>相对时点</th><th class="num">CS ATT</th><th class="num">CS 95% 区间</th>' +
      '<th class="num">SA 系数</th><th class="num">SA 95% 区间</th></tr></thead><tbody>';
    keys.forEach(function (k) {
      var r = byK[k];
      html += '<tr><td class="name">' + k + '</td>' +
        '<td class="num"><b>' + (r.cs ? fmt(r.cs.att, 4) : '—') + '</b></td>' +
        '<td class="num">' + (r.cs ? '[' + fmt(r.cs.lo, 3) + ', ' + fmt(r.cs.hi, 3) + ']' : '—') + '</td>' +
        '<td class="num">' + (r.sa ? fmt(r.sa.b, 4) : '—') + '</td>' +
        '<td class="num">' + (r.sa ? '[' + fmt(r.sa.lo, 3) + ', ' + fmt(r.sa.hi, 3) + ']' : '—') + '</td></tr>';
    });
    html += '</tbody></table></div>';
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">分组 ATT（按政策年份）</b></div>' +
      '<table class="tbl"><thead><tr><th>处理组（政策年份）</th><th class="num">ATT</th><th class="num">Bootstrap 标准误</th>' +
      '<th class="num">95% 区间</th><th class="num">个体数</th><th class="num">政策后期数</th></tr></thead><tbody>';
    cs.group.forEach(function (g) {
      html += '<tr><td class="name">' + g.g + '</td><td class="num"><b>' + fmt(g.att, 4) + '</b></td>' +
        '<td class="num">' + fmt(g.se, 4) + '</td><td class="num">[' + fmt(g.lo, 3) + ', ' + fmt(g.hi, 3) + ']</td>' +
        '<td class="num">' + g.n + '</td><td class="num">' + g.periods + '</td></tr>';
    });
    html += '</tbody></table></div>' +
      '<div class="note" style="padding:12px 18px">交错处理下，双向固定效应会把「已处理组」当作对照，产生负权重，' +
      'TWFE 系数可能与真实 ATT 方向相反。CS 用「尚未处理／从未处理」作对照逐组逐期估计，SA 按处理组份额加权，' +
      '两者在异质性处理效应下更稳健；若两者都接近 TWFE，可认为偏误较小。前置期 ATT 若明显偏离 0，提示平行趋势可能不成立。</div>';
    html += didCode([
      '* 计量工坊 MetriLab 自动生成',
      'csdid ' + d.yName + ' ' + d.controlNames.join(' ') + ', ivar(' + d.entV + ') time(' + d.timeV + ') gvar(' + d.firstV + ')',
      'estat event',
      'eventstudyinteract ' + d.yName + ' ' + d.controlNames.join(' ') + ', cohort(' + d.firstV + ') control_cohort(never) absorb(' + d.entV + ' ' + d.timeV + ')'
    ]);
    $('#didResult').innerHTML = html;
    $('#didMeta').textContent = 'CS ATT = ' + fmt(cs.overall.att, 4) + '（B=' + cs.B + '）';
  }

  function renderDIDPSM(out, d) {
    var seLab = d.se === 'cluster' ? '聚类标准误（' + d.clusterName + '）' : '稳健标准误';
    var html = '<div class="card-b"><div class="model-meta">' +
      didTag('PSM-DID', 'solid') + didTag('匹配比例 1:' + out.k) + didTag('卡尺 ' + out.caliper) +
      didTag(seLab) + didTag('匹配后观测 ' + out.matchedN) + '</div>' +
      '<div class="grid-4" style="margin-top:12px">' +
      '<div class="stat-card"><div class="lab">处理组个体</div><div class="val">' + out.nTreated + '</div><div class="sub">匹配成功 ' + out.nMatchedT + '</div></div>' +
      '<div class="stat-card"><div class="lab">对照组个体</div><div class="val">' + out.nControl + '</div><div class="sub">被匹配 ' + out.nMatchedC + ' 次</div></div>' +
      '<div class="stat-card"><div class="lab">未匹配处理组</div><div class="val">' + out.nUnmatched + '</div><div class="sub">卡尺外样本</div></div>' +
      '<div class="stat-card"><div class="lab">匹配后 DID</div><div class="val">' + fmt(out.did.coef.b, 4) + '</div><div class="sub">p = ' + fmt(out.did.coef.p, 3) + '</div></div>' +
      '</div></div>';
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">协变量平衡性</b>' +
      '<span class="meta" style="margin-left:8px">标准化偏差 %，绝对值小于 10 视为平衡</span></div>' +
      '<table class="tbl"><thead><tr><th>协变量</th><th class="num">匹配前偏差</th><th class="num">匹配后偏差</th><th>判读</th></tr></thead><tbody>';
    out.balance.forEach(function (b) {
      var ok = Math.abs(b.after) < 10;
      html += '<tr><td class="name">' + esc(b.name) + '</td>' +
        '<td class="num">' + fmt(b.before, 1) + '</td><td class="num">' + fmt(b.after, 1) + '</td>' +
        '<td><span class="tag ' + (ok ? 'ok' : 'warn') + '">' + (ok ? '平衡' : '仍有差异') + '</span></td></tr>';
    });
    html += '</tbody></table></div>';
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<div style="padding:12px 16px 4px"><b style="font-size:12.5px">匹配样本上的 DID</b></div>' +
      didCoefTable(out.did.res, 'DID 处理效应') + '</div>';
    html += '<div class="note" style="padding:12px 18px">倾向得分由政策前基期的 Logit 模型估计（协变量：' +
      esc(d.controlNames.join('、')) + '）。匹配后有 ' + out.nUnmatched + ' 个处理组个体落在卡尺外，未进入估计；' +
      '若平衡性仍有明显偏差，可放宽卡尺或更换匹配比例。</div>';
    html += didCode([
      '* 计量工坊 MetriLab 自动生成',
      'psmatch2 ' + (d.type === 'staggered' ? d.firstV : d.treatV) + ' ' + d.controlNames.join(' ') +
      ', outcome(' + d.yName + ') neighbor(' + out.k + ') caliper(' + out.caliper + ')',
      'xtset ' + d.entV + ' ' + d.timeV,
      'xtreg ' + d.yName + ' did ' + d.controlNames.join(' ') + ' i.' + d.timeV + ', fe' +
      (d.se === 'cluster' ? ' vce(cluster ' + d.clusterName + ')' : ' vce(robust)')
    ]);
    $('#didResult').innerHTML = html;
    $('#didMeta').textContent = '匹配 ' + out.nMatchedT + ' 对 · DID = ' + fmt(out.did.coef.b, 4);
  }

  function renderDIDDDD(out, d, sV) {
    var html = '<div class="card-b"><div class="model-meta">' +
      didTag('三重差分 DDD', 'solid') + didTag('分组变量 ' + esc(sV)) +
      didTag(d.se === 'cluster' ? '聚类标准误（' + d.clusterName + '）' : '稳健标准误') +
      didTag('N = ' + out.res.n) + '</div>' +
      '<div class="grid-4" style="margin-top:12px">' +
      '<div class="stat-card"><div class="lab">DDD 三重交互</div><div class="val">' + fmt(out.triple.b, 4) +
      '</div><div class="sub">p = ' + fmt(out.triple.p, 3) + '</div></div>' +
      '<div class="stat-card"><div class="lab">DID（基准组）</div><div class="val">' + (out.did ? fmt(out.did.b, 4) : '—') +
      '</div><div class="sub">' + (out.did ? 'p = ' + fmt(out.did.p, 3) : '') + '</div></div>' +
      '<div class="stat-card"><div class="lab">观测数</div><div class="val">' + out.res.n + '</div><div class="sub">组内 R² ' + fmt(out.res.r2, 3) + '</div></div>' +
      '<div class="stat-card"><div class="lab">分组</div><div class="val">' + esc(sV) + '</div><div class="sub">0/1 第三维</div></div>' +
      '</div></div>';
    html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      didCoefTable(out.res, 'DDD 三重交互') + '</div>' +
      '<div class="note" style="padding:12px 18px">三重交互项衡量「处理组相对对照组」的政策效应在第三维分组间的差异。' +
      '它允许两组存在不同的时间趋势，但要求同一分组内的处理组与对照组满足平行趋势。</div>';
    html += didCode([
      '* 计量工坊 MetriLab 自动生成',
      'gen did = ' + (d.type === 'staggered' ? '(' + d.timeV + '>=' + d.firstV + ')' : d.treatV + '*' + d.postV),
      'gen ddd = did*' + sV,
      'xtset ' + d.entV + ' ' + d.timeV,
      'xtreg ' + d.yName + ' did ddd ' + d.controlNames.join(' ') + ' i.' + d.timeV + ', fe' +
      (d.se === 'cluster' ? ' vce(cluster ' + d.clusterName + ')' : ' vce(robust)')
    ]);
    $('#didResult').innerHTML = html;
    $('#didMeta').textContent = 'DDD = ' + fmt(out.triple.b, 4) + '（p = ' + fmt(out.triple.p, 3) + '）';
  }

  function renderDIDPlacebo(out, d) {
    var pass = out.p < 0.1;
    var html = '<div class="card-b"><div class="model-meta">' +
      didTag('置换检验', 'solid') + didTag('有效置换 ' + out.B + ' 次') +
      didTag('实际系数 ' + fmt(out.actual, 4)) + '</div>' +
      '<div class="grid-4" style="margin-top:12px">' +
      '<div class="stat-card"><div class="lab">实际 DID 系数</div><div class="val">' + fmt(out.actual, 4) + '</div><div class="sub">真实处理分配</div></div>' +
      '<div class="stat-card"><div class="lab">置换次数</div><div class="val">' + out.B + '</div><div class="sub">随机重排处理</div></div>' +
      '<div class="stat-card"><div class="lab">经验 p 值</div><div class="val">' + fmt(out.p, 3) + '</div><div class="sub">' +
      (pass ? '通过：真实效应少见' : '未通过：效应可由随机产生') + '</div></div>' +
      '<div class="stat-card"><div class="lab">判读</div><div class="val" style="font-size:15px">' +
      (pass ? '安慰剂通过' : '安慰剂未通过') + '</div><div class="sub">阈值 0.10</div></div>' +
      '</div></div>';
    if (out.draws.length && typeof MLRobust !== 'undefined') {
      html += '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
        MLRobust.histSvg(out.draws, out.actual, '随机分配处理后的 DID 系数分布（经验 p = ' + fmt(out.p, 3) + '）') +
        '</div></div>';
    }
    html += '<div class="note" style="padding:12px 18px">把处理分配在个体之间随机重排（保留处理个体数量与政策年份分布），' +
      '每次重新估计 DID。若实际系数落在置换分布的尾部（经验 p 小于 0.1），说明结果不太可能由随机的处理分配产生。</div>';
    $('#didResult').innerHTML = html;
    $('#didMeta').textContent = '经验 p = ' + fmt(out.p, 3) + '（' + out.B + ' 次置换）';
  }

  function setDIDType(t) {
    didType = t;
    $$('#didTypeSeg button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-dt') === t);
    });
    $('#didTreatField').style.display = (t === 'staggered' || t === 'continuous') ? 'none' : 'block';
    $('#didPostField').style.display = t === 'staggered' ? 'none' : 'block';
    $('#didFirstField').style.display = t === 'staggered' ? 'block' : 'none';
    $('#didIntField').style.display = t === 'continuous' ? 'block' : 'none';
    renderDIDStats();
  }
  function setDIDMode(m) {
    didMode = m;
    $$('#didModeSeg button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-did') === m);
    });
    $('#didTitle').textContent = didTitles[m];
    $('#didHint').textContent = didHints[m];
    $('#didWinField').style.display = (m === 'event' || m === 'parallel' || m === 'stagger') ? 'block' : 'none';
    $('#didSField').style.display = m === 'ddd' ? 'block' : 'none';
    $('#didPsmField').style.display = m === 'psm' ? 'block' : 'none';
    $('#didBootField').style.display = (m === 'stagger' || m === 'placebo') ? 'block' : 'none';
    $('#didMeta').textContent = '尚未运行';
    $('#didResult').innerHTML = '<div class="note" style="padding:16px 18px">' + didHints[m] + '</div>';
  }

  /* ================= 诊断 ================= */
  function renderDiag(m) {
    var grid = $('#testGrid'), vifWrap = $('#vifWrap');
    resetRobust();
    resetBoot();
    if (!m) {
      grid.innerHTML = '';
      vifWrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><p>运行回归后显示。</p></div>';
      $('#residPlot').innerHTML = '';
      $('#histPlot').innerHTML = '';
      renderExtTests(null);
      return;
    }
    var r = m.res;
    var design = r.design || [], names = r.designNames || [];
    var keep = [];
    for (var i = 0; i < names.length; i++) if (names[i] !== '常数项') keep.push(i);
    var X = design.map(function (row) { return keep.map(function (j) { return row[j]; }); });
    var vnames = keep.map(function (j) { return names[j]; });
    var vifs = vnames.length ? MLStats.vif(X, vnames) : [];
    var maxVif = 0;
    vifs.forEach(function (v) { if (isFinite(v.vif)) maxVif = Math.max(maxVif, v.vif); });
    var bp = MLStats.bpTest(r.resid, design);
    var jb = MLStats.jbTest(r.resid);

    grid.innerHTML = [
      { lab: '最大 VIF', val: maxVif ? maxVif.toFixed(2) : '—', hint: maxVif > 10 ? '存在严重共线性' : maxVif > 5 ? '轻度共线性' : '共线性可接受', cls: maxVif > 10 ? 'bad' : maxVif > 5 ? 'warn' : 'ok' },
      { lab: 'Breusch-Pagan', val: bp.p < 0.001 ? '<0.001' : bp.p.toFixed(3), hint: bp.p < 0.1 ? '存在异方差，建议稳健标准误' : '未检出明显异方差', cls: bp.p < 0.1 ? 'warn' : 'ok' },
      { lab: 'Jarque-Bera', val: jb.p < 0.001 ? '<0.001' : jb.p.toFixed(3), hint: jb.p < 0.1 ? '残差偏离正态' : '残差近似正态', cls: jb.p < 0.1 ? 'warn' : 'ok' }
    ].map(function (c) {
      return '<div class="card" style="margin:0"><div class="card-b"><div class="lab" style="font-size:11.5px;color:var(--muted)">' +
        c.lab + '</div><div style="font-family:var(--mono);font-size:22px;font-weight:700;color:var(--accent-deep);margin:4px 0 6px">' +
        c.val + '</div><span class="tag ' + c.cls + '">' + c.hint + '</span></div></div>';
    }).join('');

    if (!vifs.length) {
      vifWrap.innerHTML = '<div class="note" style="padding:16px 18px">当前设定没有可诊断的解释变量。</div>';
    } else {
      var html = '<table class="tbl"><thead><tr><th>变量</th><th class="num">VIF</th><th class="num">1/VIF</th><th>判读</th></tr></thead><tbody>';
      vifs.forEach(function (v) {
        var cls = v.vif > 10 ? 'bad' : v.vif > 5 ? 'warn' : 'ok';
        var txt = v.vif > 10 ? '严重' : v.vif > 5 ? '偏高' : '正常';
        html += '<tr><td class="name">' + esc(v.name) + '</td><td class="num">' +
          (isFinite(v.vif) ? v.vif.toFixed(2) : '∞') + '</td><td class="num">' +
          (isFinite(v.vif) ? (1 / v.vif).toFixed(3) : '0') + '</td><td><span class="tag ' + cls + '">' + txt + '</span></td></tr>';
      });
      html += '</tbody></table>';
      vifWrap.innerHTML = html;
    }
    $('#residPlot').innerHTML = scatterSvg(r.fitted, r.resid);
    $('#histPlot').innerHTML = histSvg(r.resid);
    $('#diagSampleInfo') && ($('#diagSampleInfo').textContent = 'N=' + r.n);
    renderExtTests(m);
  }

  /* ================= 扩展检验 ================= */
  function renderExtTests(m) {
    var wrap = $('#extTestWrap');
    if (!wrap) return;
    var meta = $('#extTestMeta');
    if (!m) {
      wrap.innerHTML = '<div class="note" style="padding:16px 18px">运行回归后自动给出 Hausman、RESET、DWH、序列相关、截面相关与面板单位根检验。</div>';
      if (meta) meta.textContent = '面板与内生性';
      return;
    }
    var r = m.res, rows = [];
    var linear = r.type === 'ols' || r.type === 'fe' || r.type === 'iv';
    if (!linear) {
      wrap.innerHTML = '<div class="note" style="padding:16px 18px">当前为' + esc(estTitle(m)) +
        '，RESET、Hausman、面板单位根等线性模型专用检验不适用；离散选择模型请参考对数似然、AIC 与平均边际效应。</div>';
      if (meta) meta.textContent = '不适用';
      return;
    }
    var yv = r.fitted.map(function (f, i) { return f + r.resid[i]; });
    var hasPanel = m.idx && m.idx.length === r.n && m.feEntity;
    function push(name, stat, df, p, note) {
      var ok = stat != null && isFinite(stat);
      rows.push({ name: name, stat: ok ? stat : NaN, df: df || '', p: ok ? p : NaN, note: note || '', ok: ok });
    }
    var fo = MLEcon.fOverall(r);
    if (fo) push('F 整体显著性', fo.stat, fo.df1 + ', ' + fo.df2, fo.p, fo.p < 0.05 ? '模型整体显著' : '整体不显著');
    try {
      if (r.design && r.design.length === r.n) {
        var rs = MLEcon.resetTest(r, yv);
        push('RESET 设定检验', rs.stat, rs.df1 + ', ' + rs.df2, rs.p, rs.p < 0.1 ? '存在遗漏非线性项' : '设定基本合理');
      }
    } catch (e) { /* 忽略 */ }
    if (m.idx && (r.type === 'ols' || r.type === 'fe') && m.feEntity) {
      try {
        var kn = (m.xs || []).concat(m.cs || []);
        var kd = kn.map(function (v) { return pick(v, m.idx); });
        if (kd.length && kn.length === kd.length) {
          var grp = pick(m.feEntity, m.idx).map(String);
          var feRes = MLStats.regress({ y: yv, xcols: kd, xnames: kn, fe: [{ name: m.feEntity, groups: grp }], se: 'ols' });
          var reRes = MLEcon.re({ y: yv, xcols: kd, xnames: kn, fe: [{ name: m.feEntity, groups: grp }], se: 'ols' });
          var h = MLEcon.hausman(feRes, reRes);
          push('Hausman（FE vs RE）', h.stat, h.df, h.p, h.note || (h.p < 0.1 ? '应选择固定效应' : '随机效应亦可接受'));
        }
      } catch (e2) {
        push('Hausman（FE vs RE）', NaN, '', NaN, e2.message || '无法计算');
      }
    }
    if (m.est === 'iv' && m.idx && m.endog.length && m.idx.length === r.n) {
      try {
        var exogC = m.cs.map(function (v) { return pick(v, m.idx); });
        var endogC = m.endog.map(function (v) { return pick(v, m.idx); });
        var instC = m.inst.map(function (v) { return pick(v, m.idx); });
        var d = MLEcon.dwhTest(yv, exogC, m.cs, endogC, m.endog, instC);
        push('DWH 内生性检验', d.stat, d.df1 + ', ' + d.df2, d.p, d.p < 0.1 ? '存在内生性，IV 有必要' : '未检出内生性');
      } catch (e3) { /* 忽略 */ }
    }
    if (hasPanel && m.feTime) {
      var g = pick(m.feEntity, m.idx), tm = pick(m.feTime, m.idx).map(Number);
      try {
        var cd = MLEcon.pesaranCD(r.resid, g, tm);
        if (cd) push('Pesaran CD 截面相关', cd.stat, 'N=' + cd.N + ', T=' + cd.T, cd.p, cd.p < 0.1 ? '存在截面相关' : '截面近似独立');
      } catch (e4) { /* 忽略 */ }
      try {
        var ar = MLEcon.wooldridgeAR(r.resid, g, tm);
        if (ar) push('Wooldridge 序列相关', ar.stat, 't(' + ar.df + ')', ar.p, ar.p < 0.1 ? '存在一阶序列相关' : '无一阶序列相关');
      } catch (e5) { /* 忽略 */ }
      try {
        var fa = MLEcon.fisherADF(yv, g, tm, 1);
        if (fa) push('Fisher-ADF 面板单位根', fa.stat, 'χ²(' + fa.df + ')', fa.p, fa.p < 0.1 ? '拒绝单位根（平稳）' : '不能拒绝单位根');
      } catch (e6) { /* 忽略 */ }
    }
    if (!rows.length) {
      wrap.innerHTML = '<div class="note" style="padding:16px 18px">当前设定无法执行扩展检验，请在数据页指定个体与时间变量。</div>';
      return;
    }
    if (meta) meta.textContent = rows.length + ' 项检验';
    var html = '<table class="tbl"><thead><tr><th>检验</th><th class="num">统计量</th><th class="num">自由度</th><th class="num">p 值</th><th>判读</th></tr></thead><tbody>';
    rows.forEach(function (x) {
      var pv = x.ok ? (x.p < 0.001 ? '<0.001' : fmt(x.p, 3)) : '—';
      html += '<tr><td class="name">' + esc(x.name) + '</td><td class="num">' + (x.ok ? fmt(x.stat, 3) : '—') +
        '</td><td class="num">' + esc(String(x.df)) + '</td><td class="num">' + pv +
        '</td><td><span class="tag ' + (x.ok ? (x.p < 0.1 ? 'warn' : 'ok') : '') + '">' + esc(x.note) + '</span></td></tr>';
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }

  /* ================= 稳健性检验 ================= */
  var ROBUST_TIP = '针对当前模型自动跑：缩尾 1%、剔除影响点、核心变量滞后一期、去控制变量、替换标准误、更换聚类层级、剔除首尾年份，并给出 Bootstrap 标准误与安慰剂检验。支持 OLS 与固定效应模型。';
  function resetRobust() {
    var w = $('#robustWrap'), meta = $('#robustMeta');
    if (!w) return;
    w.innerHTML = '<div class="note" style="padding:16px 18px">' + ROBUST_TIP + '</div>';
    if (meta) meta.textContent = '自动变体对比';
  }
  function seqN(n) { var a = []; for (var i = 0; i < n; i++) a.push(i); return a; }

  function runRobustness() {
    var m = currentDiagModel();
    if (!m || !m.res) return toast('请先运行一个模型', true);
    if (m.res.type !== 'ols' && m.res.type !== 'fe') return toast('稳健性检验目前支持 OLS 与固定效应模型', true);
    if (!m.idx || !m.idx.length) return toast('该模型缺少样本索引，请重新运行回归', true);
    var xs = m.xs || [];
    if (!xs.length) return toast('缺少核心解释变量', true);
    var wrap = $('#robustWrap'), meta = $('#robustMeta');
    wrap.innerHTML = '<div class="note" style="padding:16px 18px">正在计算：变体回归、Bootstrap 与安慰剂检验…</div>';
    if (meta) meta.textContent = '计算中';
    setTimeout(function () {
      try {
        var out = computeRobust(m);
        wrap.innerHTML = out.html;
        if (meta) meta.textContent = out.caption;
      } catch (e) {
        wrap.innerHTML = '<div class="note" style="padding:16px 18px">' + esc(e.message || '稳健性检验失败') + '</div>';
        if (meta) meta.textContent = '无法完成';
      }
    }, 60);
  }

  function computeRobust(m) {
    var r = m.res, xs = m.xs || [], cs = m.cs || [];
    var coreName = xs[0], xNames = xs.concat(cs);
    var y0 = pick(m.y, m.idx);
    var cols0 = xNames.map(function (v) { return pick(v, m.idx); });
    var ent = m.feEntity ? pick(m.feEntity, m.idx) : null;
    var tim = m.feTime ? pick(m.feTime, m.idx).map(Number) : null;
    var clu = (m.se === 'cluster' && m.cluster) ? pick(m.cluster, m.idx) : null;
    var n = y0.length, i;
    var isFE = m.feMode === 'entity' || m.feMode === 'twoway';

    function fit(y, xc, kn, keep, seOpt, cluOpt) {
      keep = keep || seqN(n);
      var fe = [];
      if (isFE && ent) {
        fe.push({ name: m.feEntity, groups: keep.map(function (k) { return String(ent[k]); }) });
        if (m.feMode === 'twoway' && tim) {
          fe.push({ name: m.feTime, groups: keep.map(function (k) { return String(tim[k]); }) });
        }
      }
      var seUse = seOpt || m.se, cl = null;
      if (seUse === 'cluster') {
        var src = cluOpt || clu;
        if (src) cl = keep.map(function (k) { return src[k]; });
        else seUse = 'hc1';
      }
      return MLStats.regress({
        y: keep.map(function (k) { return y[k]; }),
        xcols: xc.map(function (c) { return keep.map(function (k) { return c[k]; }); }),
        xnames: kn, fe: fe, se: seUse, cluster: cl,
        clusterName: m.cluster || m.feEntity || '个体'
      });
    }
    function core(res) {
      if (!res) return null;
      for (var j = 0; j < res.coefs.length; j++) if (res.coefs[j].name === coreName) return res.coefs[j];
      return null;
    }
    var rows = [];
    function addRow(label, res, note) {
      var c = core(res);
      if (!c) return;
      rows.push({ label: label, b: c.b, se: c.se, p: c.p, lo: c.lo, hi: c.hi, n: res.n, note: note || '' });
    }
    var baseC = core(r);
    if (!baseC) throw new Error('基准模型中没有找到核心解释变量 ' + coreName);
    rows.push({
      label: '基准模型（' + estTitle(m) + '）', b: baseC.b, se: baseC.se, p: baseC.p,
      lo: baseC.lo, hi: baseC.hi, n: r.n, note: '', base: true
    });

    // 1 缩尾 1%
    addRow('缩尾 1%', fit(
      MLRobust.winsor(y0, 0.01),
      cols0.map(function (c) { return MLRobust.winsor(c, 0.01); }), xNames),
      '极端值敏感性');

    // 2 剔除影响点
    var zs = y0.map(function (_, k) { return Math.abs(r.resid[k] / (r.sigma || 1)); });
    var keepOut = seqN(n).filter(function (k) { return zs[k] <= 3; });
    var outNote = '|标准化残差|>3';
    if (keepOut.length === n || keepOut.length < n * 0.8) {
      var srtZ = zs.slice().sort(function (a, b) { return a - b; });
      var cutZ = MLRobust.quantile(srtZ, 0.99);
      keepOut = seqN(n).filter(function (k) { return zs[k] <= cutZ; });
      outNote = '剔除 |z| 最大的 1%';
    }
    if (keepOut.length < n && keepOut.length > 30) {
      addRow('剔除影响点（N=' + keepOut.length + '）', fit(y0, cols0, xNames, keepOut), outNote);
    }

    // 3 核心解释变量滞后一期
    if (ent && tim) {
      var lag = MLRobust.lagPanel(cols0[0], ent, tim);
      var keepLag = seqN(n).filter(function (k) { return isFinite(lag[k]); });
      if (keepLag.length > 30) {
        var cx = cols0.map(function (c) { return c.slice(); });
        cx[0] = lag;
        addRow('核心解释变量滞后一期', fit(y0, cx, xNames, keepLag), '缓解反向因果');
      }
    }

    // 4 去控制变量
    if (cs.length) addRow('仅保留核心解释变量', fit(y0, [cols0[0]], [coreName]), '控制变量敏感性');

    // 5 替换标准误
    if (m.se !== 'hc1' && m.se !== 'hc3') {
      addRow('异方差稳健标准误（HC1）', fit(y0, cols0, xNames, null, 'hc1'), '仅标准误变化');
    }
    if (clu && ent && String(m.cluster) !== String(m.feEntity)) {
      addRow('聚类到个体层级（' + m.feEntity + '）', fit(y0, cols0, xNames, null, 'cluster', ent), '更保守的聚类');
    }

    // 6 剔除首尾年份
    if (tim) {
      var uniq = {};
      tim.forEach(function (t) { uniq[t] = 1; });
      var tk = Object.keys(uniq).map(Number).sort(function (a, b) { return a - b; });
      if (tk.length >= 4) {
        var ylo = tk[0], yhi = tk[tk.length - 1];
        var keepT = seqN(n).filter(function (k) { return tim[k] > ylo && tim[k] < yhi; });
        if (keepT.length > 50) {
          addRow('剔除首尾年份（' + ylo + '、' + yhi + '）', fit(y0, cols0, xNames, keepT), '样本期敏感性');
        }
      }
    }

    // 7 Bootstrap 标准误（面板或聚类时按个体重抽样）
    var draws = [], B = 200;
    var rand = MLRobust.rng(20261217);
    var bootSrc = clu || (isFE && ent ? ent.map(String) : null);
    if (bootSrc) {
      var buckets = {}, keys = [];
      for (i = 0; i < n; i++) {
        var g = bootSrc[i];
        if (!buckets[g]) { buckets[g] = []; keys.push(g); }
        buckets[g].push(i);
      }
      for (var b = 0; b < B; b++) {
        var keep = [];
        for (var s = 0; s < keys.length; s++) {
          keep = keep.concat(buckets[keys[Math.floor(rand() * keys.length)]]);
        }
        var bc = core(fit(y0, cols0, xNames, keep));
        if (bc && isFinite(bc.b)) draws.push(bc.b);
      }
    } else {
      for (var b2 = 0; b2 < B; b2++) {
        var keepR = [];
        for (var s2 = 0; s2 < n; s2++) keepR.push(Math.floor(rand() * n));
        var bc2 = core(fit(y0, cols0, xNames, keepR));
        if (bc2 && isFinite(bc2.b)) draws.push(bc2.b);
      }
    }
    if (draws.length >= 50) {
      var bse = MLRobust.sd(draws);
      var srtB = draws.slice().sort(function (a, b) { return a - b; });
      var loB = MLRobust.quantile(srtB, 0.025), hiB = MLRobust.quantile(srtB, 0.975);
      rows.push({
        label: 'Bootstrap 标准误（B=' + draws.length + '）', b: baseC.b, se: bse,
        p: bse > 0 ? 2 * (1 - MLStats.normCdf(Math.abs(baseC.b / bse))) : NaN,
        lo: loB, hi: hiB, n: r.n, note: '95% 区间 [' + fmt(loB, 3) + ', ' + fmt(hiB, 3) + ']'
      });
    }

    // 8 安慰剂检验：打乱核心解释变量
    var R = 250, perm = [], rand2 = MLRobust.rng(8848);
    for (var rr = 0; rr < R; rr++) {
      var cx2 = cols0.map(function (c) { return c.slice(); });
      cx2[0] = MLRobust.shuffle(cols0[0], rand2);
      var pc = core(fit(y0, cx2, xNames));
      if (pc && isFinite(pc.b)) perm.push(pc.b);
    }
    var pEmp = NaN;
    if (perm.length) {
      var cnt = 0;
      for (i = 0; i < perm.length; i++) if (Math.abs(perm[i]) >= Math.abs(baseC.b)) cnt++;
      pEmp = (cnt + 1) / (perm.length + 1);
    }

    var baseSign = baseC.b > 0;
    var html = '<table class="tbl"><thead><tr><th>检验</th><th class="num">' + esc(coreName) +
      ' 系数</th><th class="num">标准误</th><th class="num">p 值</th><th class="num">N</th><th>判读</th></tr></thead><tbody>';
    rows.forEach(function (x) {
      var verdict = '基准', cls = 'ok';
      if (!x.base) {
        if (!isFinite(x.b)) { verdict = '无法估计'; cls = ''; }
        else if ((x.b > 0) !== baseSign) { verdict = '方向反转'; cls = 'bad'; }
        else if (x.p < 0.1) { verdict = '方向一致且显著'; cls = 'ok'; }
        else { verdict = '方向一致但不显著'; cls = 'warn'; }
      }
      var noteTail = (!x.base && x.note) ? x.note : '';
      html += '<tr><td class="name">' + esc(x.label) + '</td>' +
        '<td class="num"><b>' + fmt(x.b, 4) + '</b></td>' +
        '<td class="num">' + fmt(x.se, 4) + '</td>' +
        '<td class="num">' + (isFinite(x.p) ? (x.p < 0.001 ? '<0.001' : fmt(x.p, 3)) : '—') + '</td>' +
        '<td class="num">' + x.n + '</td>' +
        '<td><span class="tag ' + cls + '">' + esc(verdict) + '</span>' +
        (noteTail ? ' <span class="meta">' + esc(noteTail) + '</span>' : '') + '</td></tr>';
    });
    html += '</tbody></table>';
    html += '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
      MLRobust.forestSvg(rows.map(function (x) {
        return { label: esc(x.label), b: x.b, lo: x.lo, hi: x.hi, base: !!x.base };
      }), '核心解释变量系数的稳定性（点估计与 95% 区间）') + '</div></div>';
    if (perm.length) {
      html += '<div class="card-b" style="border-top:1px solid var(--rule-2)">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
        '<b style="font-size:12.5px">安慰剂检验</b><span class="meta">' + perm.length + ' 次随机置换</span></div>' +
        '<div class="note" style="margin-bottom:8px">把核心解释变量在样本内随机打乱后重新估计。若实际系数明显落在置换分布之外（经验 p 值小于 0.1），说明结果不太可能由随机因素造成。</div>' +
        '<div class="chart-box" style="padding:0">' +
        MLRobust.histSvg(perm, baseC.b, '置换系数分布（经验 p = ' + fmt(pEmp, 3) + '）') + '</div></div>';
    }
    var sig = pEmp < 0.1 ? '安慰剂通过' : '安慰剂未通过';
    return { html: html, caption: rows.length + ' 项变体 · ' + sig + '（p=' + fmt(pEmp, 3) + '）' };
  }

  /* ================= Bootstrap 检验 ================= */
  var BOOT_TIP = '对当前模型重抽样重估，给出每个系数的 Bootstrap 标准误、百分位 95% 置信区间与经验 p 值，并画出核心解释变量的系数分布。支持 OLS 与固定效应模型。';
  function resetBoot() {
    var w = $('#bootWrap');
    if (!w) return;
    w.innerHTML = '<div class="note" style="padding:16px 18px">' + BOOT_TIP + '</div>';
    var meta = $('#bootMeta');
    if (meta) meta.textContent = '系数分布与置信区间';
  }

  function runBootstrap() {
    var m = currentDiagModel();
    if (!m || !m.res) return toast('请先运行一个模型', true);
    if (m.res.type !== 'ols' && m.res.type !== 'fe') return toast('Bootstrap 检验支持 OLS 与固定效应模型', true);
    if (!m.idx || !m.idx.length) return toast('该模型缺少样本索引，请重新运行回归', true);
    var B = parseInt($('#bootB').value, 10) || 500;
    var wrap = $('#bootWrap'), meta = $('#bootMeta');
    wrap.innerHTML = '<div class="note" style="padding:16px 18px">正在进行 ' + B + ' 次重抽样估计…</div>';
    if (meta) meta.textContent = '计算中';
    setTimeout(function () {
      try {
        var out = computeBootstrap(m, B, $('#bootUnit').value);
        wrap.innerHTML = out.html;
        if (meta) meta.textContent = out.caption;
      } catch (e) {
        wrap.innerHTML = '<div class="note" style="padding:16px 18px">' + esc(e.message || 'Bootstrap 失败') + '</div>';
        if (meta) meta.textContent = '无法完成';
      }
    }, 60);
  }

  function computeBootstrap(m, B, unit) {
    var r = m.res;
    var xs = m.xs || [], cs = m.cs || [], names = xs.concat(cs);
    var yv = pick(m.y, m.idx);
    var cols = names.map(function (v) { return pick(v, m.idx); });
    var ent = m.feEntity ? pick(m.feEntity, m.idx).map(String) : null;
    var tim = m.feTime ? pick(m.feTime, m.idx).map(Number) : null;
    var clu = (m.se === 'cluster' && m.cluster) ? pick(m.cluster, m.idx) : null;
    var n = yv.length, i;
    var isFE = m.feMode === 'entity' || m.feMode === 'twoway';
    var bootSrc = unit === 'row' ? null : (clu || ent);
    var buckets = null, keys = [];
    if (bootSrc) {
      buckets = {};
      for (i = 0; i < n; i++) {
        var g = bootSrc[i];
        if (!buckets[g]) { buckets[g] = []; keys.push(g); }
        buckets[g].push(i);
      }
    }
    function fit(keep) {
      var fe = [];
      if (isFE && ent) {
        fe.push({ name: m.feEntity, groups: keep.map(function (k) { return ent[k]; }) });
        if (m.feMode === 'twoway' && tim) {
          fe.push({ name: m.feTime, groups: keep.map(function (k) { return String(tim[k]); }) });
        }
      }
      var seUse = m.se, cl = null;
      if (seUse === 'cluster') {
        if (clu) cl = keep.map(function (k) { return clu[k]; });
        else seUse = 'hc1';
      }
      return MLStats.regress({
        y: keep.map(function (k) { return yv[k]; }),
        xcols: cols.map(function (c) { return keep.map(function (k) { return c[k]; }); }),
        xnames: names, fe: fe, se: seUse, cluster: cl,
        clusterName: m.cluster || m.feEntity || '个体'
      });
    }
    var draws = {}, valid = 0;
    var rand = MLRobust.rng(20260601);
    for (var b = 0; b < B; b++) {
      var keep = [];
      if (buckets) {
        for (var s = 0; s < keys.length; s++) {
          keep = keep.concat(buckets[keys[Math.floor(rand() * keys.length)]]);
        }
      } else {
        for (var s2 = 0; s2 < n; s2++) keep.push(Math.floor(rand() * n));
      }
      var res;
      try { res = fit(keep); } catch (e) { continue; }
      valid++;
      for (var c = 0; c < res.coefs.length; c++) {
        var nm = res.coefs[c].name;
        (draws[nm] = draws[nm] || []).push(res.coefs[c].b);
      }
    }
    if (valid < 20) throw new Error('有效重抽样仅 ' + valid + ' 次，样本可能过小或存在大量奇异解');

    var rows = [];
    r.coefs.forEach(function (c) {
      var d = draws[c.name] || [];
      if (d.length < 20) return;
      var srt = d.slice().sort(function (a, b) { return a - b; });
      var below = 0;
      for (i = 0; i < srt.length; i++) if (srt[i] <= 0) below++;
      var pBoot = Math.min(1, 2 * Math.min(below / srt.length, 1 - below / srt.length));
      rows.push({
        name: c.name, b: c.b, se: MLRobust.sd(d),
        lo: MLRobust.quantile(srt, 0.025), hi: MLRobust.quantile(srt, 0.975),
        p: pBoot, bias: MLRobust.mean(d) - c.b
      });
    });
    var coreName = xs.length ? xs[0] : (r.coefs[0] && r.coefs[0].name);
    var core = draws[coreName] || [];

    var html = '<div class="note" style="padding:12px 18px 8px">有效重抽样 ' + valid + ' 次 · ' +
      (buckets ? (clu ? '按聚类变量 ' + esc(m.cluster) + ' 整群重抽样' : '按个体 ' + esc(m.feEntity) + ' 整群重抽样') : '按观测行重抽样') +
      ' · 百分位法（2.5% / 97.5%）</div>';
    html += '<table class="tbl"><thead><tr><th>变量</th><th class="num">系数</th>' +
      '<th class="num">Bootstrap 标准误</th><th class="num">95% 百分位区间</th>' +
      '<th class="num">经验 p</th><th>判读</th></tr></thead><tbody>';
    rows.forEach(function (x) {
      var sig = x.lo > 0 || x.hi < 0;
      html += '<tr><td class="name">' + esc(x.name) + '</td><td class="num"><b>' + fmt(x.b, 4) + '</b></td>' +
        '<td class="num">' + fmt(x.se, 4) + '</td><td class="num">[' + fmt(x.lo, 3) + ', ' + fmt(x.hi, 3) + ']</td>' +
        '<td class="num">' + (x.p < 0.001 ? '<0.001' : fmt(x.p, 3)) + '</td>' +
        '<td><span class="tag ' + (sig ? 'ok' : 'warn') + '">' + (sig ? '区间不含 0' : '区间含 0') + '</span></td></tr>';
    });
    html += '</tbody></table>';
    if (core.length >= 20) {
      var c0 = null;
      for (i = 0; i < r.coefs.length; i++) if (r.coefs[i].name === coreName) c0 = r.coefs[i];
      html += '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
        MLRobust.histSvg(core, c0 ? c0.b : NaN,
          esc(coreName) + ' 的 Bootstrap 系数分布（有效 ' + core.length + ' 次）') + '</div></div>';
    }
    var coreRow = rows.filter(function (x) { return x.name === coreName; })[0];
    return {
      html: html,
      caption: 'B=' + valid + (coreRow ? ' · ' + coreName + ' [' + fmt(coreRow.lo, 3) + ', ' + fmt(coreRow.hi, 3) + ']' : '')
    };
  }

  /* ================= SVG 图 ================= */
  function coefChart(r) {
    var items = r.coefs.filter(function (c) { return c.name !== '常数项'; });
    if (!items.length) return '';
    var W = 760, rowH = 30, padL = 130, padR = 30, padT = 26, padB = 28;
    var H = padT + items.length * rowH + padB;
    var lo = Math.min.apply(null, items.map(function (c) { return c.lo; }));
    var hi = Math.max.apply(null, items.map(function (c) { return c.hi; }));
    if (lo > 0) lo = 0;
    if (hi < 0) hi = 0;
    var pad = (hi - lo) * 0.08 || 1;
    lo -= pad; hi += pad;
    function x(v) { return padL + (v - lo) / (hi - lo) * (W - padL - padR); }
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">';
    for (var t = 0; t <= 4; t++) {
      var vv = lo + (hi - lo) * t / 4, xx = x(vv);
      out += '<line class="axis-line" x1="' + xx + '" y1="' + (padT - 8) + '" x2="' + xx + '" y2="' + (H - padB + 4) + '" stroke="#EDF3F8"/>';
      out += '<text class="axis-text" x="' + xx + '" y="' + (H - 10) + '" text-anchor="middle">' + fmt(vv, 2) + '</text>';
    }
    var zero = x(0);
    out += '<line x1="' + zero + '" y1="' + (padT - 10) + '" x2="' + zero + '" y2="' + (H - padB + 6) + '" stroke="#93A2B4" stroke-dasharray="3 3"/>';
    items.forEach(function (c, i) {
      var yy = padT + rowH * i + rowH / 2;
      out += '<text class="axis-text" x="' + (padL - 10) + '" y="' + (yy + 3.5) + '" text-anchor="end" style="font-size:10.5px;fill:#2C3A48">' +
        esc(c.name.length > 16 ? c.name.slice(0, 15) + '…' : c.name) + '</text>';
      out += '<line x1="' + x(c.lo) + '" y1="' + yy + '" x2="' + x(c.hi) + '" y2="' + yy + '" stroke="#8FB3D2" stroke-width="2"/>';
      out += '<circle cx="' + x(c.b) + '" cy="' + yy + '" r="4" fill="' + (c.p < 0.05 ? '#1B4F8A' : '#8FB3D2') + '"/>';
      out += '<text class="axis-text" x="' + (x(c.hi) + 6) + '" y="' + (yy + 3) + '" style="fill:#64748B">' + fmt(c.b, 3) + '</text>';
    });
    out += '</svg>';
    return out;
  }
  function scatterSvg(fv, rv) {
    var n = fv.length;
    if (!n) return '';
    var step = Math.max(1, Math.ceil(n / 1500));
    var W = 560, H = 260, padL = 46, padR = 14, padT = 14, padB = 30;
    var xs = [], ys = [];
    for (var i = 0; i < n; i += step) { xs.push(fv[i]); ys.push(rv[i]); }
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    if (x0 === x1) { x0 -= 1; x1 += 1; }
    if (y0 === y1) { y0 -= 1; y1 += 1; }
    function X(v) { return padL + (v - x0) / (x1 - x0) * (W - padL - padR); }
    function Y(v) { return padT + (1 - (v - y0) / (y1 - y0)) * (H - padT - padB); }
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '">';
    out += '<line class="axis-line" x1="' + padL + '" y1="' + Y(0) + '" x2="' + (W - padR) + '" y2="' + Y(0) + '" stroke="#C9D6E3"/>';
    out += '<line class="axis-line" x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (H - padB) + '"/>';
    out += '<line class="axis-line" x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '"/>';
    for (i = 0; i < xs.length; i++) {
      out += '<circle cx="' + X(xs[i]).toFixed(1) + '" cy="' + Y(ys[i]).toFixed(1) + '" r="1.9" fill="#3F7FB8" opacity=".55"/>';
    }
    out += '<text class="axis-text" x="' + (W / 2) + '" y="' + (H - 4) + '" text-anchor="middle">拟合值</text>';
    out += '<text class="axis-text" x="6" y="' + (H / 2) + '" transform="rotate(-90 10 ' + (H / 2) + ')" text-anchor="middle">残差</text>';
    out += '<text class="axis-text" x="' + (W - padR) + '" y="' + (Y(0) - 5) + '" text-anchor="end">0</text>';
    out += '</svg>';
    return out;
  }
  function histSvg(resid) {
    var n = resid.length;
    if (!n) return '';
    var mean = MLStats.mean(resid), sd = MLStats.sd(resid);
    var lo = mean - 3.5 * sd, hi = mean + 3.5 * sd;
    var nb = Math.max(10, Math.min(28, Math.round(Math.sqrt(n) * 1.2)));
    var bins = new Array(nb).fill(0);
    for (var i = 0; i < n; i++) {
      var v = resid[i];
      if (v < lo || v > hi) continue;
      var b = Math.floor((v - lo) / (hi - lo) * nb);
      if (b >= nb) b = nb - 1;
      bins[b]++;
    }
    var W = 560, H = 260, padL = 40, padR = 16, padT = 16, padB = 30;
    var maxC = Math.max.apply(null, bins) || 1;
    var bw = (W - padL - padR) / nb;
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '">';
    out += '<line class="axis-line" x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '"/>';
    for (i = 0; i < nb; i++) {
      var h = bins[i] / maxC * (H - padT - padB);
      out += '<rect x="' + (padL + i * bw + 1) + '" y="' + (H - padB - h) + '" width="' + (bw - 2) + '" height="' + h + '" fill="#3F7FB8" opacity=".55"/>';
    }
    // 正态曲线
    if (sd > 0) {
      var pts = [];
      for (i = 0; i <= 80; i++) {
        var xv = lo + (hi - lo) * i / 80;
        var dens = Math.exp(-0.5 * Math.pow((xv - mean) / sd, 2)) / (sd * Math.sqrt(2 * Math.PI));
        var count = dens * n * (hi - lo) / nb;
        var yy = H - padB - count / maxC * (H - padT - padB);
        pts.push((padL + i / 80 * (W - padL - padR)).toFixed(1) + ',' + yy.toFixed(1));
      }
      out += '<polyline points="' + pts.join(' ') + '" fill="none" stroke="#123A66" stroke-width="1.5"/>';
    }
    out += '<text class="axis-text" x="' + padL + '" y="' + (H - 8) + '">' + fmt(lo, 2) + '</text>';
    out += '<text class="axis-text" x="' + (W - padR) + '" y="' + (H - 8) + '" text-anchor="end">' + fmt(hi, 2) + '</text>';
    out += '<text class="axis-text" x="' + (W / 2) + '" y="' + (H - 8) + '" text-anchor="middle">残差</text>';
    out += '</svg>';
    return out;
  }

  /* ================= 导出 ================= */
  function renderExportList() {
    var wrap = $('#exportModelList');
    if (!S.models.length) {
      wrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><p>还没有保存的模型。</p></div>';
      return;
    }
    wrap.innerHTML = S.models.map(function (m, i) {
      var on = S.exportSel.indexOf(m.id) >= 0;
      return '<div class="model-row"><label class="check" style="padding:0;gap:10px">' +
        '<input type="checkbox" data-id="' + m.id + '"' + (on ? ' checked' : '') + '></label>' +
        '<span class="idx">M' + (i + 1) + '</span><div><div class="nm">' + esc(m.name) + '</div>' +
        '<div class="spec">' + esc(m.y) + ' ~ ' + esc((m.xs.length ? m.xs : m.endog).join(' + ')) +
        (m.cs.length ? ' + ' + m.cs.length + ' 控制' : '') + ' · ' + specString(m) + '</div></div></div>';
    }).join('');
  }
  function selectedModels() {
    return S.models.filter(function (m) { return S.exportSel.indexOf(m.id) >= 0; });
  }
  function tableRows(models) {
    var digits = parseInt($('#exportDigits').value, 10);
    var showConst = $('#optConst').checked;
    var showStars = $('#optStars').checked;
    var showT = $('#optT').checked;
    var showFE = $('#optFE').checked;
    var names = [];
    models.forEach(function (m) {
      m.res.coefs.forEach(function (c) {
        if (c.name === '常数项' && !showConst) return;
        if (names.indexOf(c.name) < 0) names.push(c.name);
      });
    });
    var rows = [];
    rows.push({ kind: 'head', label: '被解释变量', cells: models.map(function (m) { return esc(m.y); }) });
    names.forEach(function (nm) {
      rows.push({
        kind: 'coef', label: nm,
        cells: models.map(function (m) {
          var c = null;
          for (var i = 0; i < m.res.coefs.length; i++) if (m.res.coefs[i].name === nm) { c = m.res.coefs[i]; break; }
          if (!c) return '';
          var b = fmt(c.b, digits) + (showStars ? c.star : '');
          var se = fmt(showT ? c.t : c.se, digits);
          return b + '<br><span class="se">(' + se + ')</span>';
        })
      });
    });
    if (models.some(function (m) { return m.res.spatial; })) {
      rows.push({
        kind: 'stat', label: '空间参数',
        cells: models.map(function (m) {
          var s = m.res.spatial;
          if (!s || !isFinite(s.value)) return '';
          return s.param + ' = ' + fmt(s.value, digits) + '<br><span class="se">(' + fmt(s.se, digits) + ')</span>';
        })
      });
    }
    if (showFE) {
      rows.push({
        kind: 'stat', label: '个体固定效应',
        cells: models.map(function (m) { return m.feMode === 'entity' || m.feMode === 'twoway' ? '是' : '否'; })
      });
      rows.push({
        kind: 'stat', label: '时间固定效应',
        cells: models.map(function (m) { return m.feMode === 'twoway' ? '是' : '否'; })
      });
      rows.push({
        kind: 'stat', label: '标准误',
        cells: models.map(function (m) {
          return m.se === 'ols' ? '普通' : m.se === 'hc1' ? '稳健' : m.se === 'hc3' ? 'HC3' : '聚类';
        })
      });
      if (models.some(function (m) { return m.est === 'iv'; })) {
        rows.push({
          kind: 'stat', label: '第一阶段 F',
          cells: models.map(function (m) {
            return m.est === 'iv' ? fmt(Math.min.apply(null, m.res.firstF), 2) : '';
          })
        });
      }
    }
    rows.push({ kind: 'stat', label: '观测数 N', cells: models.map(function (m) { return String(m.res.n); }) });
    rows.push({ kind: 'stat', label: 'R²', cells: models.map(function (m) { return fmt(m.res.r2, digits); }) });
    return rows;
  }
  function tableHtml(models) {
    var rows = tableRows(models);
    var html = '<table class="tl"><thead><tr><th></th>' + models.map(function (m, i) {
      return '<th>(' + (i + 1) + ')<br><span style="font-weight:400;font-size:12px;color:var(--muted)">' + esc(m.name) + '</span></th>';
    }).join('') + '</tr></thead><tbody>';
    rows.forEach(function (r) {
      if (r.kind === 'head') {
        html += '<tr class="stat-row"><th style="padding-top:10px">' + r.label + '</th>' +
          r.cells.map(function (c) { return '<td style="font-family:var(--font);font-size:12.5px">' + c + '</td>'; }).join('') + '</tr>';
        return;
      }
      if (r.kind === 'stat') {
        html += '<tr class="stat-row"><th>' + esc(r.label) + '</th>' +
          r.cells.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>';
        return;
      }
      html += '<tr><th>' + esc(r.label) + '</th>' + r.cells.map(function (c) {
        return '<td>' + c + '</td>';
      }).join('') + '</tr>';
    });
    html += '</tbody></table>';
    return html;
  }
  function renderExportPreview() {
    var models = selectedModels();
    $('#exportMeta').textContent = models.length + ' 个已选';
    var box = $('#exportPreview');
    if (!models.length) {
      box.innerHTML = '<div class="note">选择模型后显示预览。</div>';
      return;
    }
    var note = $('#exportNote').value.trim();
    box.innerHTML = tableHtml(models) +
      '<div class="note" style="padding:12px 4px 0;max-width:760px">' +
      '注：' + esc(note) + '</div>';
  }
  function plainTable(models) {
    var rows = tableRows(models);
    var lines = [];
    lines.push(['变量'].concat(models.map(function (m, i) { return '(' + (i + 1) + ') ' + m.name; })).join('\t'));
    rows.forEach(function (r) {
      if (r.kind === 'head') return;
      lines.push([r.label].concat(r.cells.map(function (c) {
        return String(c).replace(/<br>/g, ' ').replace(/<[^>]+>/g, '');
      })).join('\t'));
    });
    return lines.join('\n');
  }
  function exportWord() {
    var models = selectedModels();
    if (!models.length) return toast('请先选择模型', true);
    var rows = tableRows(models);
    var note = $('#exportNote').value.trim();
    var head = '<tr><td style="border-top:1.5pt solid #000;border-bottom:0.75pt solid #000"></td>' + models.map(function (m, i) {
      return '<td style="text-align:center;font-weight:bold;border-top:1.5pt solid #000;border-bottom:0.75pt solid #000">(' + (i + 1) + ')<br>' + esc(m.name) + '</td>';
    }).join('') + '</tr>';
    var body = rows.map(function (r, ri) {
      var label = esc(r.label);
      var last = ri === rows.length - 1;
      var cellBorder = last ? ';border-bottom:1.5pt solid #000' : '';
      var cells = r.cells.map(function (c) {
        return '<td style="text-align:center' + cellBorder + '">' + c + '</td>';
      }).join('');
      return '<tr><td style="border:none' + cellBorder + '">' + label + '</td>' + cells + '</tr>';
    }).join('');
    var html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">' +
      '<head><meta charset="utf-8"><title>' + esc(models[0].name) + '</title>' +
      '<style>@page{size:A4;margin:2.54cm}body{font-family:"Times New Roman",SimSun;font-size:10.5pt}' +
      'table{border-collapse:collapse;width:100%}td{font-family:"Times New Roman",SimSun;font-size:10.5pt;padding:3pt 6pt}' +
      '.se{font-size:9.5pt;color:#333}' +
      '.stat td,.stat{font-size:9.5pt}.note{font-size:9pt;color:#333;margin-top:6pt}</style></head><body>' +
      '<p style="text-align:center;font-weight:bold;font-size:11pt">表 1　回归结果</p>' +
      '<table>' + head + '<tbody>' + body + '</tbody></table>' +
      '<p class="note">注：' + esc(note) + '</p></body></html>';
    download('回归结果_' + (models[0].name || 'table') + '.doc', html, 'application/msword');
    toast('Word 文件已导出');
  }
  function exportLatex() {
    var models = selectedModels();
    if (!models.length) return toast('请先选择模型', true);
    var rows = tableRows(models);
    var note = $('#exportNote').value.trim();
    var col = 'l' + 'c'.repeat(models.length);
    var lines = [];
    lines.push('% 由计量工坊 MetriLab 生成');
    lines.push('\\begin{table}[htbp]');
    lines.push('  \\centering');
    lines.push('  \\caption{回归结果}');
    lines.push('  \\begin{tabular}{' + col + '}');
    lines.push('    \\toprule');
    lines.push('    & ' + models.map(function (m, i) { return '(' + (i + 1) + ') ' + texEsc(m.name); }).join(' & ') + ' \\\\');
    lines.push('    \\midrule');
    rows.forEach(function (r) {
      if (r.kind === 'head') {
        lines.push('    ' + texEsc(r.label) + ' & ' + r.cells.join(' & ') + ' \\\\');
        return;
      }
      var cells = r.cells.map(function (c) {
        return String(c).replace(/<br>/g, ' ').replace(/<span class="se">/g, '').replace(/<\/span>/g, '')
          .replace(/\$/g, '\\$').replace(/%/g, '\\%').replace(/&/g, '\\&');
      });
      var label = texEsc(r.label);
      if (r.kind === 'stat') {
        lines.push('    ' + label + ' & ' + cells.join(' & ') + ' \\\\');
      } else {
        lines.push('    ' + label + ' & ' + cells.join(' & ') + ' \\\\');
      }
    });
    lines.push('    \\bottomrule');
    lines.push('  \\end{tabular}');
    lines.push('  \\par\\vspace{3pt}{\\footnotesize 注：' + texEsc(note).replace(/\\\$/g, '\\$') + '}');
    lines.push('\\end{table}');
    download('回归结果.tex', lines.join('\n'), 'text/x-tex;charset=utf-8');
    toast('LaTeX 代码已导出');
  }
  function texEsc(s) {
    return String(s).replace(/\\/g, '\\textbackslash{}').replace(/_/g, '\\_')
      .replace(/%/g, '\\%').replace(/&/g, '\\&').replace(/#/g, '\\#');
  }
  function exportCsv() {
    var models = selectedModels();
    if (!models.length) return toast('请先选择模型', true);
    var rows = tableRows(models);
    var lines = [];
    lines.push(['变量'].concat(models.map(function (m, i) { return '(' + (i + 1) + ') ' + m.name; })).join(','));
    rows.forEach(function (r) {
      var cells = r.cells.map(function (c) {
        var t = String(c).replace(/<br>/g, ' ').replace(/<[^>]+>/g, '');
        return '"' + t.replace(/"/g, '""') + '"';
      });
      lines.push('"' + r.label + '",' + cells.join(','));
    });
    download('回归结果.csv', '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toast('表格 CSV 已导出');
  }
  function exportDataCsv() {
    if (!S.data) return toast('请先导入数据', true);
    var lines = [S.data.cols.map(function (c) { return '"' + c.name.replace(/"/g, '""') + '"'; }).join(',')];
    for (var i = 0; i < S.data.nrow; i++) {
      lines.push(S.data.cols.map(function (c) {
        var v = c.values[i];
        if (c.type === 'num') return isFinite(v) ? v : '';
        return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      }).join(','));
    }
    download('清洗后数据.csv', '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toast('数据已导出');
  }

  /* ================= 导航 ================= */
  function go(id) {
    $$('.page').forEach(function (p) { p.classList.toggle('active', p.id === id); });
    $$('.rail-item').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-page') === id); });
    var main = $('#' + id + ' .main');
    if (main) main.scrollTop = 0;
    if (id === 'p-desc') renderDesc();
    if (id === 'p-did') renderDIDStats();
    if (id === 'p-diag') renderDiag(currentDiagModel());
    if (id === 'p-export') renderExportPreview();
  }
  function currentDiagModel() {
    var v = $('#diagModel').value;
    if (v === 'current') return S.current;
    return modelById(v) || S.current;
  }

  /* ================= 空间计量 ================= */
  var spX = null, spC = null, spState = null;

  function refreshSpatialSelects() {
    fillSelect('#spY', null, true);
    fillSelect('#spLat', null, true);
    fillSelect('#spLon', null, true);
    if (!S.data) return;
    var nums = S.data.cols.filter(function (c) { return c.type === 'num'; }).map(function (c) { return c.name; });
    var pickName = function (keys) {
      for (var i = 0; i < keys.length; i++) {
        for (var j = 0; j < nums.length; j++) {
          if (nums[j].toLowerCase().indexOf(keys[i]) >= 0) return nums[j];
        }
      }
      return '';
    };
    var latN = pickName(['latitude', 'lat', 'wd']);
    var lonN = pickName(['longitude', 'lon', 'lng', 'jd']);
    if (!$('#spLat').value && latN) $('#spLat').value = latN;
    if (!$('#spLon').value && lonN) $('#spLon').value = lonN;
    if (!$('#spY').value) {
      var yc = nums.filter(function (n) { return !/^(year|id|code|lat|lon|lng|latitude|longitude)$/i.test(n); });
      if (yc.length) $('#spY').value = yc[0];
    }
  }

  function spatialSample() {
    if (!S.data) { toast('请先导入数据', true); return null; }
    var y = $('#spY').value, xs = spX.get(), cs = spC.get();
    var latV = $('#spLat').value, lonV = $('#spLon').value;
    if (!y) { toast('请选择因变量', true); return null; }
    if (!xs.length) { toast('请选择核心解释变量', true); return null; }
    if (!latV || !lonV) { toast('请选择纬度与经度变量', true); return null; }
    var entV = $('#feEntity').value, timeV = $('#feTime').value;
    var isPanel = !!(entV && timeV);
    var need = [y, latV, lonV].concat(xs, cs);
    if (isPanel) need = need.concat([entV, timeV]);
    var idx = completeIdx(need);
    if (idx.length < 15) { toast('有效样本不足 15（N=' + idx.length + '）', true); return null; }
    var lat = pick(latV, idx), lon = pick(lonV, idx);
    var bad = 0;
    for (var i = 0; i < lat.length; i++) if (Math.abs(lat[i]) > 90 || Math.abs(lon[i]) > 180) bad++;
    if (bad) { toast('经纬度超出合法范围（' + bad + ' 行），请检查变量选择', true); return null; }
    var W = MLSpatial.build({
      lat: lat, lon: lon,
      ent: isPanel ? pick(entV, idx) : null,
      time: isPanel ? pick(timeV, idx) : null,
      type: $('#spWType').value,
      k: parseInt($('#spK').value, 10) || 5,
      threshold: parseFloat($('#spBand').value) || 300,
      rowStd: $('#spRowStd').checked
    });
    try {
      var yv = pick(y, idx);
      var mo = MLSpatial.moran(yv, W, 499);
      W.yMean = MLStats.mean(yv);
      return { y: y, xs: xs, cs: cs, idx: idx, W: W, entV: entV, timeV: timeV, isPanel: isPanel, moran: mo };
    } catch (e) {
      return { y: y, xs: xs, cs: cs, idx: idx, W: W, entV: entV, timeV: timeV, isPanel: isPanel, moran: null };
    }
  }
  function spatialDesign(sm, withConst) {
    var X = [];
    for (var i = 0; i < sm.idx.length; i++) {
      var row = withConst ? [1] : [];
      for (var j = 0; j < sm.xs.length; j++) row.push(colByName(sm.xs[j]).values[sm.idx[i]]);
      for (var c = 0; c < sm.cs.length; c++) row.push(colByName(sm.cs[c]).values[sm.idx[i]]);
      X.push(row);
    }
    return X;
  }
  function groupDemean(vals, groups) {
    var sum = {}, cnt = {};
    for (var i = 0; i < vals.length; i++) {
      var g = groups[i];
      sum[g] = (sum[g] || 0) + vals[i];
      cnt[g] = (cnt[g] || 0) + 1;
    }
    return vals.map(function (v, i) { return v - sum[groups[i]] / cnt[groups[i]]; });
  }
  function demeanMatrix(X, groups) {
    var k = X[0].length, out = X.map(function (r) { return r.slice(); });
    for (var j = 0; j < k; j++) {
      var col = groupDemean(X.map(function (r) { return r[j]; }), groups);
      for (var i = 0; i < X.length; i++) out[i][j] = col[i];
    }
    return out;
  }
  function wTypeLabel(t) {
    return t === 'inverse' ? '反距离' : t === 'inverse2' ? '反距离平方' : t === 'knn' ? 'K 近邻' : '距离阈值';
  }

  function renderWSummary(W) {
    var inf = W.info;
    var cells = [
      { lab: '空间单元', val: inf.Ne, note: W.isPanel ? inf.T + ' 期面板' : '截面' },
      { lab: '平均邻居', val: inf.avgLinks.toFixed(1), note: W.rowStd ? '行标准化' : '未标准化' },
      { lab: '最近距离', val: inf.dmin.toFixed(0), note: 'km' },
      { lab: '最远距离', val: inf.dmax.toFixed(0), note: 'km' }
    ];
    $('#spWStats').innerHTML = cells.map(function (c) {
      return '<div class="card" style="margin:0"><div class="card-b"><div style="font-size:11.5px;color:var(--muted)">' +
        c.lab + '</div><div style="font-family:var(--mono);font-size:24px;font-weight:700;color:var(--accent-deep);margin:4px 0 2px">' +
        c.val + '</div><div style="font-size:11px;color:var(--muted)">' + c.note + '</div></div></div>';
    }).join('');
    $('#spWMeta').textContent = wTypeLabel(W.type) + ' · ' + W.Ne + ' 单元';
    var txt = '矩阵类型：' + wTypeLabel(W.type) + '；' + (W.rowStd ? '已行标准化（每行权重和为 1）' : '未标准化') +
      '；平均每个单元连接 ' + inf.avgLinks.toFixed(2) + ' 个邻居；' +
      (W.isPanel ? '面板按期内邻接展开，共 ' + W.n + ' 条观测。' : '共 ' + W.n + ' 个截面观测。');
    $('#spWInfo').innerHTML = '<div class="note">' + txt + '</div>';
  }

  function moranScatter(v, W) {
    var n = v.length, m = MLStats.mean(v);
    var z = v.map(function (x) { return x - m; });
    var wz = MLSpatial.apply(W, z);
    var vmax = 0, vw = 0;
    for (var i = 0; i < n; i++) { vmax = Math.max(vmax, Math.abs(z[i])); vw = Math.max(vw, Math.abs(wz[i])); }
    vmax = vmax * 1.08 || 1; vw = vw * 1.08 || 1;
    var Wd = 700, H = 320, padL = 56, padR = 22, padT = 22, padB = 40;
    function xp(x) { return padL + (x + vmax) / (2 * vmax) * (Wd - padL - padR); }
    function yp(y) { return H - padB - (y + vw) / (2 * vw) * (H - padT - padB); }
    var out = '<svg viewBox="0 0 ' + Wd + ' ' + H + '" preserveAspectRatio="xMidYMid meet">';
    out += '<rect x="' + padL + '" y="' + padT + '" width="' + (Wd - padL - padR) + '" height="' + (H - padT - padB) + '" fill="#FBFDFF" stroke="#E4EDF5"/>';
    var zeroX = xp(0), zeroY = yp(0);
    out += '<line x1="' + zeroX + '" y1="' + padT + '" x2="' + zeroX + '" y2="' + (H - padB) + '" stroke="#D8E2EC" stroke-dasharray="4 3"/>';
    out += '<line x1="' + padL + '" y1="' + zeroY + '" x2="' + (Wd - padR) + '" y2="' + zeroY + '" stroke="#D8E2EC" stroke-dasharray="4 3"/>';
    for (i = 0; i < n; i++) {
      out += '<circle cx="' + xp(z[i]).toFixed(1) + '" cy="' + yp(wz[i]).toFixed(1) + '" r="3.2" fill="' +
        (z[i] * wz[i] >= 0 ? '#1B4F8A' : '#C97F3D') + '" fill-opacity=".62"/>';
    }
    // 回归线
    var sxz = 0, szz = 0;
    for (i = 0; i < n; i++) { sxz += z[i] * wz[i]; szz += z[i] * z[i]; }
    var slope = szz > 0 ? sxz / szz : 0;
    out += '<line x1="' + xp(-vmax) + '" y1="' + yp(-vmax * slope) + '" x2="' + xp(vmax) + '" y2="' + yp(vmax * slope) + '" stroke="#1B4F8A" stroke-width="1.6" stroke-opacity=".55"/>';
    out += '<text x="' + (padL + 8) + '" y="' + (padT + 16) + '" style="font-size:11px;fill:#7C8CA0">低—高</text>';
    out += '<text x="' + (Wd - padR - 8) + '" y="' + (padT + 16) + '" text-anchor="end" style="font-size:11px;fill:#7C8CA0">高—高</text>';
    out += '<text x="' + (padL + 8) + '" y="' + (H - padB - 6) + '" style="font-size:11px;fill:#7C8CA0">低—低</text>';
    out += '<text x="' + (Wd - padR - 8) + '" y="' + (H - padB - 6) + '" text-anchor="end" style="font-size:11px;fill:#7C8CA0">高—低</text>';
    out += '<text x="' + (Wd / 2) + '" y="' + (H - 8) + '" text-anchor="middle" style="font-size:11px;fill:#64748B">标准化后的变量值</text>';
    out += '<text x="14" y="' + (H / 2) + '" transform="rotate(-90 14 ' + (H / 2) + ')" text-anchor="middle" style="font-size:11px;fill:#64748B">空间滞后值 Wz</text>';
    out += '</svg>';
    return out;
  }

  function renderMoran(sm, mo) {
    if (!mo) {
      $('#moranStats').innerHTML = '<div class="note">当前因变量缺少变异，无法计算 Moran 指数。</div>';
      $('#lisaWrap').innerHTML = '';
      return;
    }
    var yv = pick(sm.y, sm.idx);
    var tagCls = mo.I > 0 ? 'ok' : 'warn';
    $('#moranStats').innerHTML =
      '<div class="stat-strip" style="border:none;padding:0 0 6px">' +
      '<div><div class="lab">Moran\'s I</div><div class="val">' + fmt(mo.I, 4) + '</div></div>' +
      '<div><div class="lab">E[I]</div><div class="val">' + fmt(mo.E, 4) + '</div></div>' +
      '<div><div class="lab">z 值</div><div class="val">' + fmt(mo.z, 3) + '</div></div>' +
      '<div><div class="lab">置换 p 值</div><div class="val">' + fmt(mo.pPerm, 4) + '</div></div>' +
      '<div><div class="lab">空间单元</div><div class="val">' + mo.n + '</div></div></div>' +
      '<div class="chart-box" style="padding:0 0 4px">' + moranScatter(yv, sm.W) + '</div>' +
      '<div class="note">' + (mo.I > 0 ? '存在正向空间自相关：相似地区在空间上集聚。' : '存在负向空间自相关：相邻地区取值相反。') +
      '置换检验基于 ' + mo.perms + ' 次随机重排。</div>';
    // 局部 Moran
    var loc = MLSpatial.localMoran(yv, sm.W, 199);
    var sorted = loc.slice().sort(function (a, b) { return Math.abs(b.Ii) - Math.abs(a.Ii); }).slice(0, 12);
    var quadName = { HH: '高—高', LL: '低—低', HL: '高—低', LH: '低—高' };
    var html = '<div style="padding:10px 18px 12px;display:flex;justify-content:space-between;align-items:center">' +
      '<b style="font-size:12.5px">局部 Moran（LISA）：|Iᵢ| 最大的 12 个单元</b>' +
      '<span class="tag">' + mo.n + ' 单元</span></div>' +
      '<table class="tbl"><thead><tr><th>观测</th><th class="num">Iᵢ</th><th class="num">z 值</th><th class="num">lag</th><th>象限</th><th class="num">p 值</th></tr></thead><tbody>';
    sorted.forEach(function (x) {
      var nm = sm.isPanel ? (pick(sm.entV, sm.idx)[x.i] + ' / ' + pick(sm.timeV, sm.idx)[x.i]) :
        (S.data.cols[0] ? S.data.cols[0].values[sm.idx[x.i]] : x.i);
      html += '<tr><td class="name">' + esc(String(nm)) + '</td><td class="num">' + fmt(x.Ii, 3) +
        '</td><td class="num">' + fmt(x.z, 2) + '</td><td class="num">' + fmt(x.lag, 2) +
        '</td><td>' + (quadName[x.quad] || x.quad) + '</td><td class="num">' + (isFinite(x.p) ? fmt(x.p, 3) : '—') + '</td></tr>';
    });
    html += '</tbody></table>';
    $('#lisaWrap').innerHTML = html;
  }

  function renderLM(lm) {
    var rows = [
      { n: 'LM-lag（空间滞后）', s: lm.lag, note: '滞后项显著' },
      { n: 'LM-error（空间误差）', s: lm.err, note: '误差项显著' },
      { n: '稳健 LM-lag', s: lm.rlag, note: '控制误差后仍显著' },
      { n: '稳健 LM-error', s: lm.rerr, note: '控制滞后后仍显著' }
    ];
    var html = '<table class="tbl"><thead><tr><th>检验</th><th class="num">统计量</th><th class="num">p 值</th><th>结论</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      var p = r.s.p, na = r.s.na || !isFinite(r.s.stat), sig = !na && p < 0.05;
      html += '<tr><td class="name">' + r.n + '</td><td class="num">' + (na ? '—' : fmt(r.s.stat, 3)) +
        '</td><td class="num">' + (na ? '—' : (p < 0.001 ? '<0.001' : fmt(p, 3))) +
        '</td><td><span class="tag ' + (sig ? 'ok' : '') + '">' +
        (na ? 'T ≤ D，不适用' : (sig ? '显著，支持空间设定' : '不显著')) + '</span></td></tr>';
    });
    html += '</tbody></table><div class="note" style="padding:10px 18px">Anselin（1988）LM 检验基于 OLS 残差；稳健形式用于区分 SAR 与 SEM。</div>';
    $('#lmWrap').innerHTML = html;
  }

  function renderSpatialResult() {
    if (!spState) return;
    var st = spState, r = st.res, sm = st.sm;
    var sp = r.spatial || {};
    var tags = '<div class="model-meta"><span class="tag solid">因变量 ' + esc(sm.y) + '</span>' +
      '<span class="tag">' + estTitle({ res: r }) + '</span>' +
      '<span class="tag">' + (st.feOn ? '个体固定效应（' + sm.entV + '）' : '无固定效应') + '</span>' +
      '<span class="tag">N = ' + r.n + '</span>' +
      (isFinite(sp.value) ? '<span class="tag">' + sp.param + ' = ' + fmt(sp.value, 4) +
        '（' + fmt(sp.se, 4) + '）' + (sp.star || '') + '</span>' : '') +
      '<span class="tag">对数似然 ' + fmt(r.loglik, 2) + '</span></div>';
    var html = '<div class="card-b">' + tags + '</div>' +
      '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<table class="tbl"><thead><tr><th>变量</th><th class="num">系数</th><th class="num">标准误</th><th class="num">z 值</th><th class="num">p 值</th></tr></thead><tbody>';
    r.coefs.forEach(function (c) {
      html += '<tr><td class="name">' + esc(c.name) + '</td><td class="num"><b>' + fmt(c.b, 4) + '</b>' +
        starsText(c) + '</td><td class="num">' + fmt(c.se, 4) + '</td><td class="num">' + fmt(c.t, 3) +
        '</td><td class="num">' + fmt(c.p, 4) + '</td></tr>';
    });
    html += '</tbody></table></div>';
    if (r.effects && r.effects.length) {
      html += '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
        '<div style="padding:10px 18px 6px"><b style="font-size:12.5px">直接、间接与总效应</b>' +
        '<span class="tag" style="margin-left:8px">基于 (I−ρW)⁻¹ 的偏微分分解</span></div>' +
        '<table class="tbl"><thead><tr><th>变量</th><th class="num">直接效应</th><th class="num">间接效应</th><th class="num">总效应</th></tr></thead><tbody>';
      r.effects.forEach(function (e) {
        html += '<tr><td class="name">' + esc(e.name) + '</td><td class="num">' + fmt(e.direct, 4) +
          '</td><td class="num">' + fmt(e.indirect, 4) + '</td><td class="num">' + fmt(e.total, 4) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    html += '<div class="card-b" style="border-top:1px solid var(--rule-2);display:flex;gap:10px;align-items:center">' +
      '<button class="btn sm primary" id="btnSaveSp">加入导出列表</button>' +
      '<span class="note" style="margin:0">空间模型可与普通回归模型一起导出三线表。</span></div>';
    $('#spResult').innerHTML = html;
    $('#spModelMeta').textContent = (r.type || '').toUpperCase() + ' · N=' + r.n;
    $('#btnSaveSp').addEventListener('click', saveSpatialModel);
    // 诊断卡
    var dh = '';
    if (st.rm) {
      dh += '<div style="display:flex;justify-content:space-between;padding:4px 0"><span>残差 Moran\'s I</span>' +
        '<b style="font-family:var(--mono)">' + fmt(st.rm.I, 4) + '（p=' + fmt(st.rm.pPerm, 3) + '）</b></div>';
      dh += '<div class="note">' + (st.rm.pPerm < 0.1 ? '残差仍存在空间相关，模型可能遗漏空间结构。' : '残差已无显著空间相关。') + '</div>';
    }
    if (st.lr) {
      dh += '<div style="display:flex;justify-content:space-between;padding:4px 0"><span>LR：SDM vs SAR</span>' +
        '<b style="font-family:var(--mono)">' + fmt(st.lr.sar.stat, 2) + '（p=' + fmt(st.lr.sar.p, 3) + '）</b></div>';
      dh += '<div style="display:flex;justify-content:space-between;padding:4px 0"><span>LR：SDM vs SEM</span>' +
        '<b style="font-family:var(--mono)">' + fmt(st.lr.sem.stat, 2) + '（p=' + fmt(st.lr.sem.p, 3) + '）</b></div>';
      dh += '<div class="note">LR 显著时 SDM 更合适，否则可退化为 SAR 或 SEM。</div>';
    }
    if (!st.lr && (r.type === 'sar' || r.type === 'sem')) {
      dh += '<div class="note">选择 SDM 后会自动给出与 SAR / SEM 的 LR 检验，用于模型选择。</div>';
    }
    if (st.lm) {
      dh += '<div class="note">LM 检验：LM-lag p=' + fmt(st.lm.lag.p, 3) + '，LM-error p=' + fmt(st.lm.err.p, 3) + '。</div>';
    }
    $('#spDiag').innerHTML = dh || '<div class="note">运行后显示。</div>';
  }

  function saveSpatialModel() {
    if (!spState) return;
    var st = spState, sm = st.sm;
    var m = {
      id: 'm' + (++S.seq),
      name: ($('#modelName').value.trim() || '空间模型') + ' · ' + st.model.toUpperCase(),
      res: st.res, est: 'spatial', y: sm.y, xs: sm.xs, cs: sm.cs,
      endog: [], inst: [],
      feMode: st.feOn ? 'entity' : 'none', feEntity: sm.entV, feTime: sm.timeV,
      se: 'ols', cluster: null, idx: sm.idx, saved: true, created: new Date()
    };
    S.models.push(m);
    S.exportSel.push(m.id);
    renderModelList(); renderExportList(); renderExportPreview(); renderDiagModelSelect();
    toast('空间模型已加入导出列表');
  }

  function runSpatialModel() {
    if (!S.data) return toast('请先导入数据', true);
    try {
      var sm = spatialSample();
      if (!sm) return;
      var yv = pick(sm.y, sm.idx);
      var names = ['常数项'].concat(sm.xs, sm.cs);
      var feOn = sm.isPanel && $('#spFeSeg button.on') &&
        $('#spFeSeg button.on').getAttribute('data-spfe') === 'entity';
      var X = spatialDesign(sm, !feOn);
      var yUse = yv, XUse = X, nm = feOn ? sm.xs.concat(sm.cs) : names;
      if (feOn) {
        var groups = pick(sm.entV, sm.idx).map(String);
        yUse = groupDemean(yv, groups);
        XUse = demeanMatrix(X, groups);
      }
      var model = $('#spModel').value;
      var res = model === 'sar' ? MLSpatial.sar(yUse, XUse, sm.W, { names: nm })
        : model === 'sem' ? MLSpatial.sem(yUse, XUse, sm.W, { names: nm })
          : model === 'sdm' ? MLSpatial.sdm(yUse, XUse, sm.W, { names: nm })
            : MLSpatial.slx(yUse, XUse, sm.W, { names: nm });
      if (model === 'sar' || model === 'sdm') {
        try {
          res.effects = MLSpatial.effects(res, sm.W, { names: nm });
        } catch (e1) { res.effects = null; }
      }
      var rm = null;
      try { if (MLStats.sd(res.resid) > 1e-9) rm = MLSpatial.moran(res.resid, sm.W, 199); } catch (e2) { rm = null; }
      var lm = null;
      try { lm = MLSpatial.lmTests(yv, spatialDesign(sm, true), sm.W); } catch (e3) { lm = null; }
      var lr = null;
      if (model === 'sdm') {
        try {
          var rSar = MLSpatial.sar(yUse, XUse, sm.W, { names: nm });
          var rSem = MLSpatial.sem(yUse, XUse, sm.W, { names: nm });
          lr = {
            sar: MLSpatial.lrTest(res.loglik, rSar.loglik, nm.length),
            sem: MLSpatial.lrTest(res.loglik, rSem.loglik, nm.length)
          };
        } catch (e4) { lr = null; }
      }
      spState = { sm: sm, res: res, model: model, rm: rm, lm: lm, lr: lr, feOn: feOn };
      renderWSummary(sm.W);
      renderMoran(sm, sm.moran);
      if (lm) renderLM(lm);
      renderSpatialResult();
      toast('空间回归完成：N=' + res.n + '，' + model.toUpperCase());
    } catch (e) {
      toast(e.message || '空间回归失败', true);
    }
  }

  function buildSpatialW() {
    if (!S.data) return toast('请先导入数据', true);
    try {
      var sm = spatialSample();
      if (!sm) return;
      spState = { sm: sm, res: null, model: null, rm: null, lm: null, lr: null, feOn: false };
      renderWSummary(sm.W);
      renderMoran(sm, sm.moran);
      try {
        renderLM(MLSpatial.lmTests(pick(sm.y, sm.idx), spatialDesign(sm, true), sm.W));
      } catch (e1) { /* 忽略 */ }
      toast('权重矩阵已构建：' + sm.W.Ne + ' 个空间单元');
    } catch (e) {
      toast(e.message || '权重矩阵构建失败', true);
    }
  }

  /* ================= 初始化 ================= */
  function init() {
    keyPicker = makePicker('#keyPicker', 'all');
    impPicker = makePicker('#impPicker', 'num');
    winPicker = makePicker('#winPicker', 'num');
    dropPicker = makePicker('#dropPicker', 'all');
    descPicker = makePicker('#descPicker', 'num');
    regX = makePicker('#regX', 'num');
    regC = makePicker('#regC', 'num');
    ivEndog = makePicker('#ivEndog', 'num');
    ivInst = makePicker('#ivInst', 'num');
    spX = makePicker('#spX', 'num');
    spC = makePicker('#spC', 'num');
    meC = makePicker('#meC', 'num');
    didC = makePicker('#didC', 'num');

    $$('.rail-item').forEach(function (b) {
      b.addEventListener('click', function () { go(b.getAttribute('data-page')); });
    });

    ['#btnPickFile', '#btnImportTop'].forEach(function (sel) {
      $(sel).addEventListener('click', function () { $('#fileInput').click(); });
    });
    $('#dropZone').addEventListener('click', function (e) {
      if (e.target.closest('button')) return;
      $('#fileInput').click();
    });
    $('#btnSample').addEventListener('click', makeSample);
    $('#btnSample2').addEventListener('click', function (e) { e.stopPropagation(); makeSample(); });
    $('#fileInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) readFile(f);
      e.target.value = '';
    });
    var dz = $('#dropZone');
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('over'); });
    });
    dz.addEventListener('drop', function (e) {
      var f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) readFile(f);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    $('#previewRows').addEventListener('change', renderPreview);
    $('#panelIdVar').addEventListener('change', function () {
      S.panel.id = this.value;
      if (this.value) { $('#feEntity').value = this.value; $('#clusterVar').value = this.value; }
    });
    $('#panelTimeVar').addEventListener('change', function () {
      S.panel.time = this.value;
      if (this.value) $('#feTime').value = this.value;
    });
    $('#btnToClean').addEventListener('click', function () { go('p-clean'); });

    // 清洗
    $('#btnDedup').addEventListener('click', doDedup);
    $('#btnDropNa').addEventListener('click', doDropNa);
    $('#btnImpute').addEventListener('click', doImpute);
    $('#impMethod').addEventListener('change', function () {
      $('#impGroupField').style.display = this.value === 'group' ? 'block' : 'none';
    });
    $('#btnWinsor').addEventListener('click', doWinsor);
    $('#btnTransform').addEventListener('click', doTransform);
    $('#tfVar').addEventListener('change', function () {
      $('#tfName').placeholder = '自动生成';
    });
    $('#btnInteract').addEventListener('click', doInteract);
    $('#btnFilter').addEventListener('click', doFilter);
    $('#btnFilterAll').addEventListener('click', function () {
      if (!S.data) return toast('请先导入数据', true);
      var conds = S.conds.filter(function (c) { return c.var; });
      if (!conds.length) return toast('请至少填写一个条件', true);
      var keep = [];
      for (var i = 0; i < S.data.nrow; i++) {
        var ok = true;
        for (var j = 0; j < conds.length; j++) {
          var c = conds[j], col = colByName(c.var);
          var v = col.values[i], target = col.type === 'num' ? parseNum(c.value) : String(c.value).trim();
          if (c.op === '>') ok = v > target;
          else if (c.op === '>=') ok = v >= target;
          else if (c.op === '<') ok = v < target;
          else if (c.op === '<=') ok = v <= target;
          else if (c.op === '==') ok = String(v) === String(target);
          else ok = String(v) !== String(target);
          if (!ok) break;
        }
        if (ok) keep.push(i);
      }
      toast('满足条件的样本：' + keep.length + ' 行');
    });
    $('#btnDropVars').addEventListener('click', doDropVars);
    $('#btnUndo').addEventListener('click', undo);
    $('#btnReset').addEventListener('click', function () {
      if (!S.raw) return;
      S.data = cloneDataset(S.raw);
      S.history = []; S.undo = [];
      refreshAll();
      toast('已还原为导入时的数据');
    });
    $('#condWrap').addEventListener('change', function (e) {
      var i = +e.target.getAttribute('data-ci');
      var role = e.target.getAttribute('data-role');
      if (role === 'var') S.conds[i].var = e.target.value;
      if (role === 'op') S.conds[i].op = e.target.value;
    });
    $('#condWrap').addEventListener('input', function (e) {
      var i = +e.target.getAttribute('data-ci');
      if (e.target.getAttribute('data-role') === 'value') S.conds[i].value = e.target.value;
    });
    $('#condWrap').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-role="del"]');
      if (!b) return;
      S.conds.splice(+b.getAttribute('data-ci'), 1);
      renderConds();
    });
    $('#btnAddCond').addEventListener('click', function () {
      if (!S.data) return toast('请先导入数据', true);
      S.conds.push({ var: '', op: '>', value: '' });
      renderConds();
    });

    // 描述
    $('#btnDescRun').addEventListener('click', renderDesc);
    descPicker.onChange = renderDesc;
    $$('#descOpts input').forEach(function (x) { x.addEventListener('change', renderDesc); });
    $('#descDigits').addEventListener('change', renderDesc);
    $('#btnDescExport').addEventListener('click', exportDescCsv);

    // 回归
    $$('#feSeg button').forEach(function (b) {
      b.addEventListener('click', function () { setFe(b.getAttribute('data-fe')); });
    });
    $$('#seSeg button').forEach(function (b) {
      b.addEventListener('click', function () { setSe(b.getAttribute('data-se')); });
    });
    $('#estMethod').addEventListener('change', function () {
      var v = this.value;
      var isIV = v === 'iv';
      var isPooled = v === 'logit' || v === 'probit' || v === 'poisson' || v === 'qreg';
      var isPanelOnly = v === 're' || v === 'fd' || v === 'abgmm' || v === 'sysgmm';
      $('#ivBlock').style.display = isIV ? 'block' : 'none';
      $('#tauField').style.display = v === 'qreg' ? 'block' : 'none';
      $('#feField').style.display = (isIV || isPooled || isPanelOnly) ? 'none' : 'block';
      if (isIV || isPanelOnly) setFe('none');
      else if (!isPooled) setFe(S.fe);
      $$('#feSeg button').forEach(function (b) { b.disabled = isIV || isPooled || isPanelOnly; });
      // 面板方法不经过固定效应分段按钮，直接允许指定个体与时间变量
      if (isPanelOnly) {
        $('#feEntityField').style.display = 'block';
        $('#feTimeField').style.display = 'block';
      }
      var hints = {
        ols: '固定效应用个体/时间变量做组内变换；聚类标准误按所选变量聚合。',
        re: '随机效应需要指定个体变量（面板设定），按 Swamy-Arora 分解方差分量。',
        fd: '一阶差分需要个体与时间变量，按个体对时间排序后取差分。',
        abgmm: '差分 GMM 需要个体与时间变量；以因变量二阶滞后作工具变量，并报告 Hansen J。',
        sysgmm: '系统 GMM（Blundell-Bond）把差分方程与水平方程联立：差分方程用 y 的二、三阶滞后作工具变量，水平方程用 Δy、Δx 的一阶滞后作工具变量，标准误按个体聚类，并报告 Hansen J 与工具变量个数。适合因变量高度持续、差分 GMM 弱工具的情形。',
        iv: '内生变量与工具变量均为可选：两项都填写时估计 2SLS，留空则按普通回归估计；第一阶段 F 大于 10 才较可靠。',
        logit: 'Logit 要求因变量为 0/1；报告 z 值、Pseudo R² 与平均边际效应。',
        probit: 'Probit 要求因变量为 0/1；系数为潜变量尺度。',
        poisson: 'Poisson 要求因变量为非负整数；可按聚类变量给稳健标准误。',
        qreg: '分位数回归对异常值稳健；标准误为核密度近似，常用于中位数回归。'
      };
      $('#estHint').textContent = hints[v] || hints.ols;
    });
    $('#btnRun').addEventListener('click', runRegression);

    // 空间计量
    $('#spWType').addEventListener('change', function () {
      $('#spKField').style.display = this.value === 'knn' ? 'block' : 'none';
      $('#spBandField').style.display = this.value === 'band' ? 'block' : 'none';
    });
    $('#btnBuildW').addEventListener('click', buildSpatialW);
    $('#btnRunSp').addEventListener('click', runSpatialModel);
    $$('#spFeSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('#spFeSeg button').forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
      });
    });

    // 机制检验
    $$('#mechSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        mechMode = b.getAttribute('data-mech');
        $$('#mechSeg button').forEach(function (x) { x.classList.toggle('on', x === b); });
        var isMod = mechMode === 'mod';
        $('#meModField').style.display = isMod ? 'block' : 'none';
        $('#meMedField').style.display = isMod ? 'none' : 'block';
        $('#mechTitle').textContent = isMod ? '调节效应' : '中介效应';
        $('#mechMeta').textContent = '尚未运行';
        $('#mechResult').innerHTML = '<div class="note" style="padding:16px 18px">在右侧选择变量后点击「运行机制检验」。</div>';
      });
    });
    $$('#meFeSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        meFe = b.getAttribute('data-fe');
        $$('#meFeSeg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      });
    });
    $$('#meSeSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        meSe = b.getAttribute('data-se');
        $$('#meSeSeg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      });
    });
    $('#btnRunMech').addEventListener('click', runMech);

    // 政策评估 DID
    $$('#didModeSeg button').forEach(function (b) {
      b.addEventListener('click', function () { setDIDMode(b.getAttribute('data-did')); });
    });
    $$('#didTypeSeg button').forEach(function (b) {
      b.addEventListener('click', function () { setDIDType(b.getAttribute('data-dt')); });
    });
    $$('#didSeSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        didSe = b.getAttribute('data-se');
        $$('#didSeSeg button').forEach(function (x) { x.classList.toggle('on', x === b); });
        $('#didClusterField').style.display = didSe === 'cluster' ? 'block' : 'none';
      });
    });
    ['#didEntity', '#didTime', '#didTreat', '#didFirst'].forEach(function (s) {
      $(s).addEventListener('change', renderDIDStats);
    });
    $('#btnRunDID').addEventListener('click', runDIDAnalysis);
    $('#btnDIDCopy').addEventListener('click', function () {
      var text = $('#didResult').innerText.trim();
      if (!text) return toast('还没有可复制的结果', true);
      copyText(text);
    });

    // 模型列表
    $('#modelList').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      var id = b.getAttribute('data-id');
      if (b.getAttribute('data-act') === 'del') {
        S.models = S.models.filter(function (m) { return m.id !== id; });
        S.exportSel = S.exportSel.filter(function (x) { return x !== id; });
        if (S.current && S.current.id === id) S.current = null;
        renderModelList(); renderExportList(); renderExportPreview(); renderDiagModelSelect();
        return;
      }
      var m = modelById(id);
      if (m) {
        S.current = m;
        renderResult(m);
        renderDiagModelSelect();
        $('#diagModel').value = id;
        renderDiag(m);
        toast('已载入：' + m.name);
      }
    });

    // 诊断
    $('#diagModel').addEventListener('change', function () {
      renderDiag(currentDiagModel());
    });
    $('#btnRobust').addEventListener('click', runRobustness);
    $('#btnBoot').addEventListener('click', runBootstrap);

    // 导出
    $('#exportModelList').addEventListener('change', function (e) {
      var t = e.target;
      if (t.type !== 'checkbox') return;
      var id = t.getAttribute('data-id');
      if (t.checked) { if (S.exportSel.indexOf(id) < 0) S.exportSel.push(id); }
      else S.exportSel = S.exportSel.filter(function (x) { return x !== id; });
      renderExportPreview();
    });
    ['#optSe', '#optT', '#optConst', '#optStars', '#optFE', '#exportDigits', '#exportNote']
      .forEach(function (s) {
        var el = $(s);
        el.addEventListener(el.tagName === 'TEXTAREA' || el.type === 'text' ? 'input' : 'change', renderExportPreview);
      });
    $('#btnWord').addEventListener('click', exportWord);
    $('#btnLatex').addEventListener('click', exportLatex);
    $('#btnCsv').addEventListener('click', exportCsv);
    $('#btnCopy').addEventListener('click', function () {
      var models = selectedModels();
      if (!models.length) return toast('请先选择模型', true);
      copyText(plainTable(models));
    });
    $('#btnDataCsv').addEventListener('click', exportDataCsv);

    renderConds();
    refreshAll();
    setFe('none');
    setSe('ols');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
