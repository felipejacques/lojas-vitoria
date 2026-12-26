/* Regras da loja. O MESMO arquivo roda no aparelho (regras.js) e no servidor (Regras.gs).
   Ao mudar aqui, copie para servidor/Regras.gs. O teste automático avisa se ficarem diferentes. */
var Regras = (function () {
  var SETORES = ['ELETROS', 'MÓVEIS', 'USO DA LOJA'];
  var PERFIS = ['ADMIN', 'DONO'];

  function falha(texto, conflito) { var e = new Error(texto); e.regra = true; e.conflito = !!conflito; return e; }
  function cent(v) { return Math.round(Number(v) * 100); }
  // Tira "=" e "+" do começo para o Google Sheets nunca ler o texto como fórmula
  function texto(v) { return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().replace(/^[=+\s]+/, '').slice(0, 300); }
  function dinheiro(v, oque) {
    if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1e8) throw falha(oque + ' inválido.');
    return Math.round(v * 100) / 100;
  }
  function inteiro(v, minimo, oque) {
    if (typeof v !== 'number' || v !== Math.floor(v) || v < minimo || v > 1e6) throw falha(oque + ' inválida.');
    return v;
  }
  function com(o, mudancas) {
    var r = {}, k;
    for (k in o) r[k] = o[k];
    for (k in mudancas) r[k] = mudancas[k];
    return r;
  }
  function achar(bd, tab, id, oque) {
    var o = bd.achar(tab, id);
    if (!o) throw falha(oque + ' não encontrado.');
    return o;
  }
  function idNovo(bd, tab, id) {
    if (!/^[A-Za-z0-9_-]{6,60}$/.test(String(id))) throw falha('Identificação inválida.');
    if (bd.achar(tab, id)) throw falha('Este lançamento já existe.');
    return String(id);
  }
  function real(v) {
    var p = Number(v).toFixed(2).split('.');
    return 'R$ ' + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1];
  }
  function resta(p) { return p.cancelada ? 0 : (cent(p.valor) - cent(p.pago)) / 100; }
  function abertas(bd, clienteId) {
    return bd.lista('Parcelas').filter(function (p) { return p.clienteId === clienteId && resta(p) > 0; })
      .sort(function (a, b) { return a.vencimento < b.vencimento ? -1 : a.vencimento > b.vencimento ? 1 : a.id < b.id ? -1 : 1; });
  }
  function mover(bd, ctx, n, tipo, p, qtd, valor, d) {
    bd.inserir('Movimentos', {
      id: ctx.op + '-m' + n, data: ctx.hoje, tipo: tipo, produtoId: p.id, descricao: p.descricao, qtd: qtd,
      valor: valor, nota: texto(d && d.nota), fornecedor: texto(d && d.fornecedor).toUpperCase(), usuario: ctx.usuario
    });
  }
  function conferirVersao(atual, versao, ctx) {
    if (!ctx.forcar && atual.versao !== versao) throw falha('Outra pessoa mudou este cadastro antes.', true);
  }

  function dadosCliente(c) {
    var nome = texto(c && c.nome).toUpperCase();
    if (!nome) throw falha('Escreva o nome do cliente.');
    return { nome: nome, telefone: texto(c.telefone), obs: texto(c.obs) };
  }
  // Devolve o id e, se for cliente novo, a função que grava (só depois de conferir todo o resto)
  function clienteDe(bd, d) {
    if (d.clienteId) { var c = achar(bd, 'Clientes', d.clienteId, 'Cliente'); return { id: c.id, nome: c.nome, gravar: function () {} }; }
    var n = dadosCliente(d.cliente), id = idNovo(bd, 'Clientes', d.cliente.id);
    return { id: id, nome: n.nome, gravar: function () { bd.inserir('Clientes', com(n, { id: id, ativo: 'SIM', versao: 1 })); } };
  }
  function conferirParcelas(parcelas, total) {
    if (!Array.isArray(parcelas) || !parcelas.length || parcelas.length > 60) throw falha('Informe as parcelas.');
    var soma = 0;
    parcelas.forEach(function (p) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.vencimento)) throw falha('Data de vencimento inválida.');
      var v = dinheiro(p.valor, 'Valor da parcela');
      if (!(v > 0)) throw falha('Valor da parcela inválido.');
      soma += cent(v);
    });
    if (soma !== cent(total)) throw falha('A soma das parcelas não bate com o total.');
  }
  function criarParcelas(bd, vendaId, clienteId, parcelas) {
    parcelas.forEach(function (p, i) {
      bd.inserir('Parcelas', {
        id: vendaId + '-' + ('0' + (i + 1)).slice(-2), vendaId: vendaId, clienteId: clienteId, numero: (i + 1) + ' de ' + parcelas.length,
        vencimento: p.vencimento, valor: dinheiro(p.valor, 'Valor'), pago: 0, cancelada: ''
      });
    });
  }
  function dadosProduto(d) {
    var r = { setor: d.setor, codigo: texto(d.codigo), descricao: texto(d.descricao).toUpperCase(), preco: dinheiro(d.preco, 'Preço') };
    if (SETORES.indexOf(r.setor) < 0) throw falha('Escolha o setor.');
    if (!r.descricao) throw falha('Escreva o nome do produto.');
    return r;
  }

  /* Cada ação confere tudo ANTES de gravar e devolve o texto do histórico. */
  var acoes = {
    novoProduto: function (bd, d, ctx) {
      var p = com(dadosProduto(d), { id: idNovo(bd, 'Produtos', d.id), qtd: inteiro(d.qtd, 0, 'Quantidade'), ativo: 'SIM', versao: 1, criado: ctx.hoje, alterado: '', criadoPor: ctx.usuario, alteradoPor: '' });
      bd.inserir('Produtos', p);
      if (p.qtd) mover(bd, ctx, 1, 'ENTRADA', p, p.qtd, p.preco, d);
      return 'Produto novo: ' + p.descricao + ', quantidade ' + p.qtd;
    },
    editarProduto: function (bd, d, ctx) {
      var a = achar(bd, 'Produtos', d.id, 'Produto'), n = dadosProduto(d);
      conferirVersao(a, d.versao, ctx);
      bd.mudar('Produtos', com(a, com(n, { versao: a.versao + 1, alterado: ctx.hoje, alteradoPor: ctx.usuario })));
      return 'Cadastro corrigido: ' + a.descricao + ' ' + real(a.preco) + ' → ' + n.descricao + ' ' + real(n.preco);
    },
    // Usa a diferença entre o contado e o que a tela mostrava: não apaga vendas feitas em outro aparelho
    contarEstoque: function (bd, d, ctx) {
      var a = achar(bd, 'Produtos', d.id, 'Produto');
      var dif = inteiro(d.contado, 0, 'Quantidade') - inteiro(d.visto, 0, 'Quantidade');
      if (a.qtd + dif < 0) throw falha('A contagem não bate com o estoque atual de ' + a.descricao + '. Conte de novo.');
      bd.mudar('Produtos', com(a, { qtd: a.qtd + dif, alterado: ctx.hoje, alteradoPor: ctx.usuario }));
      mover(bd, ctx, 1, 'CONTAGEM', a, dif, a.preco);
      return 'Contagem de ' + a.descricao + ': ' + d.visto + ' → ' + d.contado;
    },
    entrada: function (bd, d, ctx) {
      var a = achar(bd, 'Produtos', d.id, 'Produto'), q = inteiro(d.qtd, 1, 'Quantidade');
      bd.mudar('Produtos', com(a, { qtd: a.qtd + q, ativo: 'SIM', alterado: ctx.hoje, alteradoPor: ctx.usuario }));
      mover(bd, ctx, 1, 'ENTRADA', a, q, a.preco, d);
      return 'Chegou ' + q + 'x ' + a.descricao + (texto(d.nota) ? ', nota ' + texto(d.nota) : '');
    },
    ativarProduto: function (bd, d, ctx) {
      var a = achar(bd, 'Produtos', d.id, 'Produto');
      bd.mudar('Produtos', com(a, { ativo: d.ativo ? 'SIM' : 'NÃO', alterado: ctx.hoje, alteradoPor: ctx.usuario }));
      return 'Produto ' + (d.ativo ? 'reativado: ' : 'desativado: ') + a.descricao;
    },
    novoCliente: function (bd, d) {
      var c = clienteDe(bd, { cliente: d });
      c.gravar();
      return 'Cliente novo: ' + c.nome;
    },
    editarCliente: function (bd, d, ctx) {
      var a = achar(bd, 'Clientes', d.id, 'Cliente'), n = dadosCliente(d);
      conferirVersao(a, d.versao, ctx);
      bd.mudar('Clientes', com(a, com(n, { versao: a.versao + 1 })));
      return 'Cliente corrigido: ' + a.nome + ' → ' + n.nome;
    },
    ativarCliente: function (bd, d) {
      var a = achar(bd, 'Clientes', d.id, 'Cliente');
      if (!d.ativo && abertas(bd, a.id).length) throw falha(a.nome + ' ainda deve. Não dá para desativar.');
      bd.mudar('Clientes', com(a, { ativo: d.ativo ? 'SIM' : 'NÃO' }));
      return 'Cliente ' + (d.ativo ? 'reativado: ' : 'desativado: ') + a.nome;
    },
    vender: function (bd, d, ctx) {
      var id = idNovo(bd, 'Vendas', d.id), total = 0, saldo = {}, linhas;
      if (!Array.isArray(d.itens) || !d.itens.length) throw falha('Escolha um produto.');
      linhas = d.itens.map(function (i) {
        var p = achar(bd, 'Produtos', i.id, 'Produto'), q = inteiro(i.qtd, 1, 'Quantidade'), v = dinheiro(i.preco, 'Preço');
        if (saldo[p.id] === undefined) saldo[p.id] = p.qtd;
        if (saldo[p.id] < q) throw falha('Só tem ' + saldo[p.id] + ' de ' + p.descricao + ' no estoque.');
        saldo[p.id] -= q;
        total += cent(v) * q;
        return { p: p, qtd: q, preco: v };
      });
      total /= 100;
      var entrada = total, cli = null;
      if (d.aPrazo) {
        entrada = dinheiro(d.entrada, 'Entrada');
        if (cent(entrada) >= cent(total)) throw falha('A entrada precisa ser menor que o total.');
        conferirParcelas(d.parcelas, (cent(total) - cent(entrada)) / 100);
        cli = clienteDe(bd, d);
        cli.gravar();
      }
      var descricao = linhas.map(function (l) { return l.qtd + 'x ' + l.p.descricao; }).join(' + ');
      bd.inserir('Vendas', {
        id: id, data: ctx.hoje, clienteId: cli ? cli.id : '', descricao: descricao, total: total, entrada: entrada,
        itens: JSON.stringify(linhas.map(function (l) { return { id: l.p.id, qtd: l.qtd, preco: l.preco }; })), cancelada: '', usuario: ctx.usuario
      });
      if (cli) criarParcelas(bd, id, cli.id, d.parcelas);
      linhas.forEach(function (l, n) {
        var a = bd.achar('Produtos', l.p.id);
        bd.mudar('Produtos', com(a, { qtd: a.qtd - l.qtd, alterado: ctx.hoje, alteradoPor: ctx.usuario }));
        mover(bd, ctx, n + 1, 'VENDA', a, -l.qtd, l.preco);
      });
      return 'Venda ' + real(total) + (cli ? ' a prazo para ' + cli.nome : ' à vista') + ': ' + descricao;
    },
    dividaAntiga: function (bd, d, ctx) {
      var id = idNovo(bd, 'Vendas', d.id), total = dinheiro(d.total, 'Valor');
      conferirParcelas(d.parcelas, total);
      var cli = clienteDe(bd, d);
      cli.gravar();
      bd.inserir('Vendas', {
        id: id, data: ctx.hoje, clienteId: cli.id, descricao: texto(d.descricao).toUpperCase() || 'DÍVIDA ANTIGA', total: total,
        entrada: 0, itens: '[]', cancelada: '', usuario: ctx.usuario
      });
      criarParcelas(bd, id, cli.id, d.parcelas);
      return 'Dívida antiga de ' + cli.nome + ': ' + real(total);
    },
    receber: function (bd, d, ctx) {
      var id = idNovo(bd, 'Pagamentos', d.id), c = achar(bd, 'Clientes', d.clienteId, 'Cliente');
      var valor = dinheiro(d.valor, 'Valor'), falta = cent(valor), ab = abertas(bd, c.id), baixas = [];
      var divida = ab.reduce(function (s, p) { return s + cent(resta(p)); }, 0);
      if (!(falta > 0)) throw falha('Escreva quanto o cliente pagou.');
      if (falta > divida) throw falha(c.nome + ' deve ' + real(divida / 100) + '. O pagamento de ' + real(valor) + ' é maior que a dívida.');
      ab.forEach(function (p) {
        var b = Math.min(falta, cent(resta(p)));
        if (!b) return;
        falta -= b;
        baixas.push({ parcela: p.id, valor: b / 100 });
        bd.mudar('Parcelas', com(p, { pago: (cent(p.pago) + b) / 100 }));
      });
      bd.inserir('Pagamentos', { id: id, data: ctx.hoje, clienteId: c.id, valor: valor, baixas: JSON.stringify(baixas), estornado: '', usuario: ctx.usuario });
      return 'Pagamento de ' + c.nome + ': ' + real(valor);
    },
    desfazerPagamento: function (bd, d) {
      var g = achar(bd, 'Pagamentos', d.id, 'Pagamento'), c = achar(bd, 'Clientes', g.clienteId, 'Cliente');
      if (g.estornado) throw falha('Esse pagamento já foi desfeito.');
      JSON.parse(g.baixas).forEach(function (b) {
        var p = bd.achar('Parcelas', b.parcela);
        bd.mudar('Parcelas', com(p, { pago: (cent(p.pago) - cent(b.valor)) / 100 }));
      });
      bd.mudar('Pagamentos', com(g, { estornado: 'SIM' }));
      return 'Pagamento desfeito de ' + c.nome + ': ' + real(g.valor);
    },
    cancelarVenda: function (bd, d, ctx) {
      var v = achar(bd, 'Vendas', d.id, 'Venda');
      if (v.cancelada) throw falha('Essa venda já foi cancelada.');
      var ps = bd.lista('Parcelas').filter(function (p) { return p.vendaId === v.id; });
      if (ps.some(function (p) { return p.pago > 0; })) throw falha('Essa venda já tem pagamento. Desfaça o pagamento primeiro.');
      ps.forEach(function (p) { bd.mudar('Parcelas', com(p, { cancelada: 'SIM' })); });
      JSON.parse(v.itens).forEach(function (i, n) {
        var a = bd.achar('Produtos', i.id);
        bd.mudar('Produtos', com(a, { qtd: a.qtd + i.qtd, alterado: ctx.hoje, alteradoPor: ctx.usuario }));
        mover(bd, ctx, n + 1, 'VENDA CANCELADA', a, i.qtd, i.preco);
      });
      bd.mudar('Vendas', com(v, { cancelada: 'SIM' }));
      return 'Venda cancelada ' + real(v.total) + ': ' + v.descricao;
    }
  };

  function aplicar(bd, acao, d, ctx) {
    if (!Object.prototype.hasOwnProperty.call(acoes, acao)) throw falha('Ação desconhecida.');
    if (PERFIS.indexOf(ctx.perfil) < 0) throw falha('Seu perfil não permite esta ação.');
    if (!d || typeof d !== 'object') throw falha('Dados inválidos.');
    return acoes[acao](bd, d, ctx);
  }

  /** Banco em memória usado no aparelho. */
  function Memoria(dados) {
    var t = {};
    ['Produtos', 'Clientes', 'Vendas', 'Parcelas', 'Pagamentos', 'Movimentos'].forEach(function (n) { t[n] = (dados[n] || []).slice(); });
    function pos(n, id) { for (var i = 0; i < t[n].length; i++) if (t[n][i].id === id) return i; return -1; }
    return {
      lista: function (n) { return t[n]; },
      achar: function (n, id) { return t[n][pos(n, id)] || null; },
      inserir: function (n, o) { t[n].push(o); },
      mudar: function (n, o) { t[n][pos(n, o.id)] = o; }
    };
  }

  return { SETORES: SETORES, PERFIS: PERFIS, aplicar: aplicar, Memoria: Memoria, abertas: abertas, resta: resta, cent: cent, real: real, texto: texto, falha: falha, dadosProduto: dadosProduto, inteiro: inteiro };
})();
