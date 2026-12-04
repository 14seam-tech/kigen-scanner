/* 棚卸明細PDFの文字（pdf.js の text items）を行に組み立てて品目に分解する */
var TanaCore = (function () {
  var N = function (s) { return String(s || '').normalize('NFKC').trim(); };
  var YJ = /^\d{7}[A-Z]\d{3}[0-9A-Z]$/;
  /* pages: [[{str,x,y,w}]] -> {items:[{shelf,code,kind,attr,name,unit,theo,memo}], meta:{date}} */
  function parsePages(pages) {
    var out = [], meta = {};
    pages.forEach(function (items) {
      var head = {};
      items.forEach(function (it) { var s = it.str.trim(); if (/^(棚番|棚薬品メモ|コード|薬品属性|薬品名|在庫管理単位|単位|理論数|実際数)$/.test(s) && head[s] == null) head[s] = it; });
      items.forEach(function (it) { var m = it.str.match(/^\s*(\d{4}\/\d{2}\/\d{2})\s*$/); if (m && it.x > 560 && it.x < 700 && it.y > 540) meta.date = m[1]; });
      if (!head['コード'] || !head['理論数']) return;
      var hy = head['コード'].y;
      var cx = {
        memo: head['棚薬品メモ'] ? head['棚薬品メモ'].x : 90, code: head['コード'].x, attr: head['薬品属性'] ? head['薬品属性'].x : head['コード'].x + 80,
        name: head['薬品名'].x, mu: head['在庫管理単位'] ? head['在庫管理単位'].x : head['単位'].x - 60, unit: head['単位'].x, theo: head['理論数'].x,
        act: head['実際数'] ? head['実際数'].x : head['理論数'].x + 37
      };
      /* 行は y が ±3pt 以内なら同じ行とみなす（列ごとに y が微妙にずれる） */
      var rows = [];
      items.filter(function (it) { return it.str.trim() && it.y < hy - 2; }).sort(function (a, b) { return b.y - a.y; }).forEach(function (it) {
        var row = null;
        for (var i = rows.length - 1; i >= 0 && i >= rows.length - 3; i--) if (Math.abs(rows[i].y - it.y) <= 3) { row = rows[i]; break; }
        if (!row) { row = { y: it.y, items: [] }; rows.push(row); }
        row.items.push(it);
      });
      rows.forEach(function (row) {
        var r = row.items.sort(function (a, b) { return a.x - b.x; });
        var f = { shelf: '', memo: '', code: '', attr: '', name: '', unit: '', theo: '' };
        r.forEach(function (it) {
          var s = it.str, end = it.x + it.w;
          if (it.x < cx.memo - 4) f.shelf += s;
          else if (it.x < cx.code - 4) f.memo += s + ' ';
          else if (it.x < cx.attr - 4) f.code += s;
          else if (it.x < cx.name - 4) f.attr += s;
          else if (it.x < cx.mu - 4) f.name += s + ' ';
          else if (!/^-?[\d.,]+$/.test(s.trim()) && it.x < cx.theo) f.unit += s;  /* 単位（カプセル等は左にはみ出す） */
          else if (end <= cx.act + 2) f.theo += s;
        });
        var code = f.code.replace(/\s/g, '');
        if (!code || !f.shelf.trim()) return;
        var kind = YJ.test(code) ? 'yj' : (/^\d{13}$/.test(code) ? 'jan' : 'other');
        var theo = parseFloat(f.theo.replace(/[,\s]/g, ''));
        out.push({ shelf: f.shelf.trim(), code: code, kind: kind, attr: N(f.attr), name: N(f.name).replace(/\s+/g, ' '),
          unit: N(f.unit), theo: isFinite(theo) ? theo : 0, memo: N(f.memo) });
      });
    });
    return { items: out, meta: meta };
  }
  return { parsePages: parsePages };
})();
if (typeof module !== 'undefined') module.exports = TanaCore;
