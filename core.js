/* core logic: GS1 parsing, expiry parsing, xlsx export (shared by page and tests) */
var Core = (function () {
  var FIX = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
  var VAR = { '10': 20, '21': 20, '22': 20, '30': 8, '37': 8, '240': 30, '241': 30 };

  function checkDigit(s) {
    var t = 0;
    for (var i = 0; i < s.length; i++) {
      var d = +s[s.length - 1 - i];
      t += d * (i % 2 === 0 ? 3 : 1);
    }
    return String((10 - (t % 10)) % 10);
  }
  function validGtin(g) {
    return /^\d{8,14}$/.test(g) && checkDigit(g.slice(0, -1)) === g.slice(-1);
  }
  function toGtin14(code) {
    code = String(code || '').replace(/\D/g, '');
    if (code.length === 13 || code.length === 12 || code.length === 8) code = code.padStart(14, '0');
    return code.length === 14 ? code : '';
  }
  /* key ignores the packaging indicator digit so PTP (0), box (1) and case (2) share one entry */
  function key(code) {
    var g = toGtin14(code);
    return g ? g.slice(1, 13) : '';
  }
  function yymmdd(s) {
    if (!/^\d{6}$/.test(s)) return '';
    var y = 2000 + +s.slice(0, 2), m = +s.slice(2, 4);
    if (m < 1 || m > 12) return '';
    return y + '-' + String(m).padStart(2, '0');
  }

  function parseGS1(raw) {
    var out = { gtin: '', expiry: '', lot: '', qty: '' };
    if (!raw) return out;
    var s = String(raw).trim().replace(/^\][A-Za-z]\d/, '').replace(/<GS>|␝/g, '\x1d');
    var put = function (ai, v) {
      v = v.replace(/\x1d/g, '');
      if (ai === '01' || ai === '02') out.gtin = out.gtin || v;
      else if (ai === '17') out.expiry = yymmdd(v);
      else if (ai === '10') out.lot = v;
      else if (ai === '30' || ai === '37') out.qty = String(+v);
    };
    if (s.indexOf('(') >= 0) {
      var re = /\((\d{2,4})\)([^()]*)/g, m;
      while ((m = re.exec(s))) put(m[1], m[2].trim());
    } else if (/^\d{8,14}$/.test(s)) {
      out.gtin = toGtin14(s);
    } else {
      var i = 0, guard = 0;
      while (i < s.length && guard++ < 20) {
        if (s[i] === '\x1d') { i++; continue; }
        var ai = s.substr(i, 2), ai3 = s.substr(i, 3);
        if (FIX[ai]) { put(ai, s.substr(i + 2, FIX[ai])); i += 2 + FIX[ai]; }
        else if (VAR[ai3]) { var e3 = s.indexOf('\x1d', i + 3); if (e3 < 0) e3 = s.length; put(ai3, s.slice(i + 3, e3)); i = e3; }
        else if (VAR[ai]) { var e = s.indexOf('\x1d', i + 2); if (e < 0) e = s.length; put(ai, s.slice(i + 2, e)); i = e; }
        else break;
      }
    }
    if (out.gtin) out.gtin = toGtin14(out.gtin);
    return out;
  }

  /* accepts 2709, 202709, 27/9, 2027/09, 2027-9, 2027年9月, R9... -> YYYY-MM */
  function parseExpiry(v) {
    v = String(v || '').trim().replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); });
    var m;
    if ((m = v.match(/^(\d{4})\D+(\d{1,2})/))) return fmt(+m[1], +m[2]);
    if ((m = v.match(/^(\d{2})\D+(\d{1,2})/))) return fmt(2000 + +m[1], +m[2]);
    var d = v.replace(/\D/g, '');
    if (d.length === 4) return fmt(2000 + +d.slice(0, 2), +d.slice(2));
    if (d.length === 6 && d.slice(0, 2) === '20') return fmt(+d.slice(0, 4), +d.slice(4));
    if (d.length === 6) return fmt(2000 + +d.slice(0, 2), +d.slice(2, 4));
    if (d.length === 8) return fmt(+d.slice(0, 4), +d.slice(4, 6));
    return '';
    function fmt(y, mo) { return mo >= 1 && mo <= 12 && y > 2000 && y < 2100 ? y + '-' + String(mo).padStart(2, '0') : ''; }
  }
  function monthsLeft(exp, baseY, baseM) {
    if (!exp) return null;
    var p = exp.split('-');
    return (+p[0] - baseY) * 12 + (+p[1] - baseM);
  }
  function dispExp(exp) { return exp ? exp.replace('-', '/') : ''; }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFE\uFFFF]/g, '');
  }
  function cell(ref, style, v) {
    if (v === '' || v === null || v === undefined) return '<c r="' + ref + '" s="' + style + '"/>';
    if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '" s="' + style + '"><v>' + v + '</v></c>';
    return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
  }

  function num(v) { if (v === '' || v == null) return ''; if (typeof v === 'number') return isFinite(v) ? v : ''; var t = String(v).replace(/,/g, '').trim(); return /^-?\d+(\.\d+)?$/.test(t) ? +t : String(v).trim(); }

  /* group rows by expiry month, 25 rows per sheet (the form's own size), one template sheet per page */
  function paginate(rows) {
    var groups = {}, order = [];
    rows.forEach(function (r) {
      var k = r.expiry || '';
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(r);
    });
    order.sort(function (a, b) { return (a || '9999') < (b || '9999') ? -1 : 1; });
    var pages = [];
    order.forEach(function (k) {
      var g = groups[k], n = Math.ceil(g.length / 25);
      for (var i = 0; i < n; i++) {
        var y = k ? +k.slice(0, 4) : 0, m = k ? +k.slice(5, 7) : 0;
        var nm = (k ? y + '年' + m + '月' : '期限未入力') + (n > 1 ? '(' + (i + 1) + ')' : '');
        pages.push({ name: nm, year: y, month: m, rows: g.slice(i * 25, i * 25 + 25) });
      }
    });
    return pages;
  }

  /* pages: [{name, year, month, rows:[{done,map,name,qty,amount,expiry,note}] (max 25)}] */
  async function buildXlsx(JSZip, b64, pages) {
    var zip = await JSZip.loadAsync(b64, { base64: true });
    var tplXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
    var tplRels = await zip.file('xl/worksheets/_rels/sheet1.xml.rels').async('string');
    var ss = await zip.file('xl/sharedStrings.xml').async('string');
    var firstSi = (ss.match(/<si>[\s\S]*?<\/si>/) || [''])[0];
    var baseTitle = firstSi.replace(/<rPh[\s\S]*?<\/rPh>/g, '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');
    if (!pages.length) pages = [{ name: 'Sheet1', rows: [] }];
    var sheetsXml = '', defs = '', wbRels = '', ct = '';
    for (var p = 0; p < pages.length; p++) {
      var pg = pages[p], idx = p + 1;
      var title = pg.year ? baseTitle.replace(/(\u3000*)年(\u3000*)月期限\s*$/, function (all, a, b) { return a.slice(0, Math.max(1, a.length - 2)) + pg.year + '年' + b.slice(0, Math.max(1, b.length - 1)) + pg.month + '月期限'; }) : baseTitle;
      var body = '';
      for (var i = 0; i < 25; i++) {
        var r = pg.rows[i] || {}, rn = 5 + i;
        body += '<row r="' + rn + '" spans="1:8" ht="45" customHeight="1">' +
          cell('A' + rn, 2, r.done ? '✔' : '') +
          cell('B' + rn, 6, i + 1) +
          cell('C' + rn, 2, r.map || '') +
          cell('D' + rn, 2, r.name || '') +
          cell('E' + rn, 2, num(r.qty)) +
          cell('F' + rn, 2, num(r.amount)) +
          cell('G' + rn, 2, dispExp(r.expiry || '')) +
          cell('H' + rn, 2, r.note || '') + '</row>';
      }
      var xml = tplXml.replace(/<row r="1"[\s\S]*?<\/row>/, function (row) {
        return row.replace(/<c r="A1"[^>]*>[\s\S]*?<\/c>/, cell('A1', 1, title));
      });
      xml = xml.replace(/<row r="5"[\s\S]*<\/sheetData>/, body + '</sheetData>');
      xml = xml.replace(/<selection [^>]*\/>/, '<selection activeCell="A1" sqref="A1"/>');
      if (p > 0) xml = xml.replace(' tabSelected="1"', '');
      zip.file('xl/worksheets/sheet' + idx + '.xml', xml);
      zip.file('xl/worksheets/_rels/sheet' + idx + '.xml.rels', tplRels);
      var nm = String(pg.name).replace(/[\\\/\?\*\[\]:']/g, '').slice(0, 31) || ('Sheet' + idx);
      sheetsXml += '<sheet name="' + esc(nm) + '" sheetId="' + idx + '" r:id="rIdS' + idx + '"/>';
      defs += '<definedName name="_xlnm.Print_Area" localSheetId="' + p + '">\'' + esc(nm) + '\'!$A$1:$H$29</definedName>';
      wbRels += '<Relationship Id="rIdS' + idx + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + idx + '.xml"/>';
      if (idx > 1) ct += '<Override PartName="/xl/worksheets/sheet' + idx + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    }
    var wb = await zip.file('xl/workbook.xml').async('string');
    wb = wb.replace(/<sheets>[\s\S]*?<\/sheets>/, '<sheets>' + sheetsXml + '</sheets>')
      .replace(/<definedNames>[\s\S]*?<\/definedNames>/, '<definedNames>' + defs + '</definedNames>');
    zip.file('xl/workbook.xml', wb);
    var rels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
    rels = rels.replace(/<Relationship Id="rId1" [^>]*worksheet[^>]*\/>/, '').replace('</Relationships>', wbRels + '</Relationships>');
    zip.file('xl/_rels/workbook.xml.rels', rels);
    var cts = await zip.file('[Content_Types].xml').async('string');
    zip.file('[Content_Types].xml', cts.replace('</Types>', ct + '</Types>'));
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  /* OCR confuses S/5, O/0, I/1, Z/2 in the lot. A confusable letter that sits right before
     an all-digit tail is read as the digit (LPS772 -> LP5772); B and G are left alone (common prefixes). */
  function fixLot(lot) {
    var a = String(lot || '').toUpperCase().split(''), map = { S: '5', O: '0', I: '1', Z: '2' }, fixed = false;
    var end = a.length;
    while (end > 0 && /\d/.test(a[end - 1])) end--;
    if (a.length - end >= 2) {
      for (var i = end - 1; i >= 0 && map[a[i]]; i--) { a[i] = map[a[i]]; fixed = true; }
    }
    for (var j = end; j < a.length; j++) if (map[a[j]]) { a[j] = map[a[j]]; fixed = true; }
    for (var k = 1; k < a.length - 1; k++) if (map[a[k]] && /\d/.test(a[k - 1]) && /\d/.test(a[k + 1])) { a[k] = map[a[k]]; fixed = true; }
    return { lot: a.join(''), fixed: fixed };
  }

  /* parse OCR text printed beside the barcode: "(01)1498...(17)271031(10)AB12" or "使用期限 2027.10" */
  function ocrParse(text, nowY) {
    nowY = nowY || new Date().getFullYear();
    var out = { expiry: '', lot: '', gtin: '', src: '' };
    var raw = String(text || '');
    var t = raw.replace(/[ \t]/g, '').replace(/[{\[]/g, '(').replace(/[}\]|]/g, ')');
    var dig = function (s) { return s.replace(/[Oo]/g, '0').replace(/[Il]/g, '1').replace(/S/g, '5').replace(/B/g, '8'); };
    var okY = function (y) { return y >= nowY && y <= nowY + 7; };
    var m = t.match(/\(?0?1\)?([0-9OoIlSB]{14})/);
    if (m) { var g = dig(m[1]); if (validGtin(g)) out.gtin = g; }
    var re = /\(17\)([0-9OoIlSB]{6})/g, r;
    while ((r = re.exec(t))) {
      var e = yymmdd(dig(r[1]));
      if (e && okY(+e.slice(0, 4))) { out.expiry = e; out.src = 'ai17'; break; }
    }
    if (!out.expiry && out.gtin) {
      var after = t.slice(t.indexOf(m[1]) + 14);
      var r2 = after.match(/^\)?\(?17\)?([0-9OoIlSB]{6})/);
      if (r2) { var e2 = yymmdd(dig(r2[1])); if (e2 && okY(+e2.slice(0, 4))) { out.expiry = e2; out.src = 'ai17'; } }
    }
    if (!out.expiry) {
      var re3 = /(20\d{2})[.\-\/年,](0?[1-9]|1[0-2])(?!\d)/g, r3, bestD = '';
      while ((r3 = re3.exec(t))) { if (okY(+r3[1])) { var d = r3[1] + '-' + String(+r3[2]).padStart(2, '0'); if (d > bestD) bestD = d; } }
      if (bestD) { out.expiry = bestD; out.src = 'date'; }
    }
    /* spaces inside a lot are OCR noise (LP 5772); keep line breaks as boundaries */
    var tl = raw.replace(/[ \t]/g, '').replace(/[{\[]/g, '(').replace(/[}\]|]/g, ')');
    var l = tl.match(/\(?[1Il][0Oo]\)([0-9A-Za-z\-]{2,20})/) ||
            tl.match(/\(17\)[0-9OoIlSB]{6}.{0,2}?[1Il][0Oo]\)?([0-9A-Za-z\-]{2,20})/) ||
            tl.match(/\(17\)[0-9OoIlSB]{6}\(?[Q@]\)?([0-9A-Za-z\-]{3,20})/);  /* (10) read as a single Q */
    if (l) { var fx = fixLot(l[1].replace(/\(.*/, '')); out.lot = fx.lot; out.lotFixed = fx.fixed; }
    return out;
  }

  return { fixLot: fixLot, ocrParse: ocrParse, checkDigit: checkDigit, validGtin: validGtin, toGtin14: toGtin14, key: key, parseGS1: parseGS1,
    parseExpiry: parseExpiry, monthsLeft: monthsLeft, dispExp: dispExp, paginate: paginate, buildXlsx: buildXlsx };
})();
if (typeof module !== 'undefined') module.exports = Core;
