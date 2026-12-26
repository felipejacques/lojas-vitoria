/* Folha A4 em PDF para anotar à mão, no modelo das planilhas da loja:
   cada peça tem a linha do produto e, embaixo, uma linha em branco. Funciona sem internet. */
var Folha = (function () {
  // Largura das letras da Helvetica, do espaço (32) ao til (126)
  var NORMAL = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'.split(' ');
  var NEGRITO = '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584'.split(' ');
  var L = 595.28, A = 841.89, M = 34, X1 = M + 34, X2 = L - M - 78, PRODUTO = 18, ANOTAR = 24;

  function largura(t, tam, negrito) {
    var tab = negrito ? NEGRITO : NORMAL, s = 0;
    t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').split('').forEach(function (c) { s += Number(tab[c.charCodeAt(0) - 32] || 600); });
    return s * tam / 1000;
  }
  function letras(t) { return String(t).replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '?'); }
  /** Diminui a letra até 8; se ainda não couber, quebra em mais linhas. */
  function encaixar(t, max) {
    for (var tam = 10; tam >= 8; tam -= 0.5) if (largura(t, tam, true) <= max) return { tam: tam, linhas: [t] };
    var linhas = [], atual = '';
    t.split(' ').forEach(function (p) {
      while (largura(p, 8, true) > max) { if (atual) linhas.push(atual); atual = ''; linhas.push(p.slice(0, 50)); p = p.slice(50); }
      var junto = atual ? atual + ' ' + p : p;
      if (largura(junto, 8, true) > max) { linhas.push(atual); atual = p; } else atual = junto;
    });
    linhas.push(atual);
    return { tam: 8, linhas: linhas };
  }

  /** o: { titulo, data, grupos: [{ nome, itens: [{ codigo, descricao, preco, qtd }] }] }. preco já vem escrito. */
  function pdf(o) {
    var paginas = [], c, y;
    function n(v) { return v.toFixed(2); }
    function texto(t, x, yy, tam, negrito, lado) {
      t = letras(t);
      if (lado) x -= largura(t, tam, negrito) / (lado === 'meio' ? 2 : 1);
      c.push('BT /' + (negrito ? 'N' : 'F') + ' ' + tam + ' Tf ' + n(x) + ' ' + n(yy) + ' Td (' + t.replace(/[\\()]/g, '\\$&') + ') Tj ET');
    }
    function linha(x1, y1, x2, y2) { c.push(n(x1) + ' ' + n(y1) + ' m ' + n(x2) + ' ' + n(y2) + ' l S'); }
    function nova(grupo) {
      c = []; paginas.push(c); y = A - M - 12;
      texto(o.titulo, M, y, 14, true); texto(o.data, L - M, y, 10, false, 'direita');
      y -= 12; c.push('0.6 w');
      if (grupo) titulo(grupo + ' (continua)');
    }
    function titulo(t) { y -= 16; texto(t, M, y, 12, true); y -= 6; }
    nova();
    o.grupos.forEach(function (g) {
      var pecas = g.itens.reduce(function (s, p) { return s + p.qtd; }, 0);
      if (y - 22 - PRODUTO - ANOTAR < M + 14) nova();
      titulo(g.nome + ' - ' + pecas + (pecas === 1 ? ' peça' : ' peças'));
      g.itens.forEach(function (p) {
        var e = encaixar(letras((p.codigo ? 'COD ' + p.codigo + '  ' : '') + p.descricao), X2 - X1 - 10), alto = PRODUTO + (e.linhas.length - 1) * 10;
        for (var i = 1; i <= p.qtd; i++) {
          if (y - alto - ANOTAR < M + 14) nova(g.nome);
          c.push('0.93 g ' + n(M) + ' ' + n(y - alto) + ' ' + n(L - 2 * M) + ' ' + n(alto) + ' re f 0 g');
          texto(p.qtd > 1 ? i + '/' + p.qtd : '01', (M + X1) / 2, y - 12.5, 9, false, 'meio');
          e.linhas.forEach(function (t, k) { texto(t, X1 + 5, y - 12.5 - k * 10, e.tam, true); });
          texto(p.preco, L - M - 5, y - 12.5, 9.5, false, 'direita');
          var baixo = y - alto - ANOTAR;
          c.push(n(M) + ' ' + n(baixo) + ' ' + n(L - 2 * M) + ' ' + n(alto + ANOTAR) + ' re S');
          linha(M, y - alto, L - M, y - alto); linha(X1, y, X1, baixo); linha(X2, y, X2, baixo);
          y = baixo;
        }
      });
      y -= 6;
    });
    paginas.forEach(function (p, i) { c = p; texto('Página ' + (i + 1) + ' de ' + paginas.length, L / 2, M - 8, 9, false, 'meio'); });

    var fora = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', onde = [], q = paginas.length;
    function obj(t) { onde.push(fora.length); fora += onde.length + ' 0 obj\n' + t + '\nendobj\n'; }
    function fonte(f) { return '<< /Type /Font /Subtype /Type1 /BaseFont /' + f + ' /Encoding /WinAnsiEncoding >>'; }
    obj('<< /Type /Catalog /Pages 2 0 R >>');
    obj('<< /Type /Pages /Count ' + q + ' /Kids [' + paginas.map(function (p, i) { return (5 + i * 2) + ' 0 R'; }).join(' ') + '] >>');
    obj(fonte('Helvetica')); obj(fonte('Helvetica-Bold'));
    paginas.forEach(function (p, i) {
      var t = p.join('\n');
      obj('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + L + ' ' + A + '] /Resources << /Font << /F 3 0 R /N 4 0 R >> >> /Contents ' + (6 + i * 2) + ' 0 R >>');
      obj('<< /Length ' + t.length + ' >>\nstream\n' + t + '\nendstream');
    });
    var xref = fora.length;
    fora += 'xref\n0 ' + (onde.length + 1) + '\n0000000000 65535 f \n' + onde.map(function (v) { return ('000000000' + v).slice(-10) + ' 00000 n \n'; }).join('') +
      'trailer\n<< /Size ' + (onde.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
    var b = new Uint8Array(fora.length);
    for (var k = 0; k < fora.length; k++) b[k] = fora.charCodeAt(k);
    return b;
  }
  return { pdf: pdf };
})();
