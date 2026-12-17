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
    var header = ['province', 'city', 'year', 'lnGTFP', 'DEI', 'lnpgdp', 'ind', 'rd', 'fdi', 'gov', 'urban', 'edu', 'region'];
    var rows = [header];
    var years = [2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020];
    pairs.forEach(function (p, pi) {
      var prov = p[0];
      var region = pi < 10 ? '东部' : pi < 18 ? '中部' : '西部';
      var provFE = randn() * 0.8;
      p.slice(1).forEach(function (city) {
        var cityFE = randn() * 0.6;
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
            Math.round(edu * 100) / 100, region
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
    var defName = { ln: 'ln_' + name, ln1p: 'ln1p_' + name, z: 'z_' + name, center: 'c_' + name, square: 'sq_' + name }[type];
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
  function specString(m) {
    if (m.res.type === 'iv') return 'IV-2SLS';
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
      var res, regressors;
      if (est === 'iv') {
        var endog = ivEndog.get(), inst = ivInst.get();
        if (!endog.length) return toast('请选择内生解释变量', true);
        if (!inst.length) return toast('请选择工具变量', true);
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
      }

      var nm = $('#modelName').value.trim() || ('模型 ' + (S.models.length + 1));
      var model = {
        id: 'm' + (++S.seq), name: nm, res: res, est: est, y: y, xs: xs, cs: cs,
        endog: est === 'iv' ? ivEndog.get() : [], inst: est === 'iv' ? ivInst.get() : [],
        feMode: feMode, feEntity: feEntity, feTime: feTime, se: se, cluster: cluster,
        saved: false, created: new Date()
      };
      S.current = model;
      renderResult(model);
      renderDiagModelSelect();
      renderDiag(model);
      toast('估计完成：N=' + res.n + '，' + (res.type === 'iv' ? '2SLS' : (feMode === 'none' ? 'OLS' : '固定效应')));
    } catch (e) {
      toast(e.message || '估计失败', true);
    }
  }
  function starsText(c) {
    return c.star ? '<span class="star">' + c.star + '</span>' : '';
  }
  function renderResult(m) {
    var r = m.res;
    var seLabel = m.se === 'ols' ? '普通标准误' : m.se === 'hc1' ? '异方差稳健标准误（HC1）' :
      m.se === 'hc3' ? '异方差稳健标准误（HC3）' : '聚类稳健标准误（' + m.cluster + '）';
    var feLabel = r.type === 'iv' ? '无' : (m.feMode === 'none' ? '无' :
      (m.feMode === 'entity' ? '个体固定效应（' + m.feEntity + '）' : '个体＋时间固定效应（' + m.feEntity + '，' + m.feTime + '）'));
    var html = '<div class="card-b">' +
      '<div class="result-head"><div class="result-title"><h3>' + esc(m.name) + '</h3>' +
      '<span class="mono">' + (r.type === 'iv' ? 'IV-2SLS' : (m.feMode === 'none' ? 'OLS' : '固定效应')) + '</span></div>' +
      '<div style="display:flex;gap:8px"><button class="btn sm" id="btnSaveModel">保存模型</button>' +
      '<button class="btn sm" id="btnCopyReg">复制结果</button></div></div>' +
      '<div class="model-meta"><span class="tag solid">因变量 ' + esc(m.y) + '</span>' +
      '<span class="tag">' + seLabel + '</span>' +
      '<span class="tag">' + feLabel + '</span>' +
      '<span class="tag">N = ' + r.n + '</span>' +
      (r.type === 'iv' ? (function () {
        var f = Math.min.apply(null, r.firstF);
        return '<span class="tag ' + (f < 10 ? 'warn' : 'ok') + '">第一阶段 F = ' + fmt(f, 2) +
          (f < 10 ? '（弱工具变量）' : '') + '</span>';
      })() : '') +
      '<span class="tag">样本 ' + (r.design && r.design.length ? r.design.length : r.n) + '</span></div>' +
      '</div>' +
      '<div class="card-b flush" style="border-top:1px solid var(--rule-2)">' +
      '<table class="tbl"><thead><tr><th>变量</th><th class="num">系数</th><th class="num">标准误</th>' +
      '<th class="num">t 值</th><th class="num">p 值</th><th class="num">95% 置信区间</th></tr></thead><tbody>';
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
      '<div><div class="lab">' + (m.feMode === 'none' ? 'R²' : '组内 R²') + '</div><div class="val">' + fmt(r.r2, 4) + '</div></div>' +
      '<div><div class="lab">调整 R²</div><div class="val">' + fmt(r.r2adj, 4) + '</div></div>' +
      '<div><div class="lab">残差标准差</div><div class="val">' + fmt(r.sigma, 4) + '</div></div>' +
      '<div><div class="lab">' + (m.se === 'cluster' ? '聚类数' : '参数个数') + '</div><div class="val">' +
      (m.se === 'cluster' ? clusterCount(m) : r.k) + '</div></div></div>' +
      '<div class="card-b" style="border-top:1px solid var(--rule-2)"><div class="chart-box" style="padding:0">' +
      coefChart(r) + '</div></div>' +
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
    if (m.est === 'iv') {
      var en = m.endog.join(' ');
      var iv = m.inst.join(' ');
      lines.push('ivregress 2sls ' + y + ' ' + cs.join(' ') + ' (' + en + ' = ' + iv + ')' + (vce ? ', ' + vce : ''));
      lines.push('estat firststage');
    } else if (m.feMode === 'none') {
      lines.push('reg ' + y + ' ' + xs.concat(cs).join(' ') + (vce ? ', ' + vce : ''));
    } else {
      var absorb = m.feMode === 'entity' ? m.feEntity : (m.feEntity + ' ' + m.feTime);
      lines.push('reghdfe ' + y + ' ' + xs.concat(cs).join(' ') + ', absorb(' + absorb + ')' + (vce ? ' ' + vce : ''));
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

  /* ================= 诊断 ================= */
  function renderDiag(m) {
    var grid = $('#testGrid'), vifWrap = $('#vifWrap');
    if (!m) {
      grid.innerHTML = '';
      vifWrap.innerHTML = '<div class="empty" style="border:none;background:transparent"><p>运行回归后显示。</p></div>';
      $('#residPlot').innerHTML = '';
      $('#histPlot').innerHTML = '';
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
    if (id === 'p-diag') renderDiag(currentDiagModel());
    if (id === 'p-export') renderExportPreview();
  }
  function currentDiagModel() {
    var v = $('#diagModel').value;
    if (v === 'current') return S.current;
    return modelById(v) || S.current;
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
      var isIV = this.value === 'iv';
      $('#ivBlock').style.display = isIV ? 'block' : 'none';
      if (isIV) setFe('none');
      else setFe(S.fe);
      $$('#feSeg button').forEach(function (b) { b.disabled = isIV; });
    });
    $('#btnRun').addEventListener('click', runRegression);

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
