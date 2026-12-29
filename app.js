(function () {
'use strict';
var R = Regras, cent = R.cent, real = R.real, P = window.CONFIG.PREFIXO || 'lojasvitoria.';

/* ================= aparelho: sessão, cópia dos dados e fila de envio ================= */
function ler(k, padrao) { try { var v = localStorage.getItem(P + k); return v === null ? padrao : JSON.parse(v); } catch (e) { return padrao; } }
function guardar(k, v) { localStorage.setItem(P + k, JSON.stringify(v)); }
function apagar(k) { localStorage.removeItem(P + k); }

var sessao = ler('sessao', null);   // { token, email }
var base = ler('base', null);       // último estado recebido do servidor
var bd = null;                      // base + lançamentos que ainda estão na fila
var situacao = 'ok', enviando = false, venda = null, setor = 'TODOS', nota = { nota: '', fornecedor: '' }, redesenhar = null;

var dividas = null;                 // parcelas separadas por cliente, refeitas quando algo muda

function fila() { return ler('fila', []); }
function recalcular() {
  dividas = null;
  if (!base) { bd = null; return; }
  bd = R.Memoria(base);
  fila().forEach(function (op) {
    try { R.aplicar(bd, op.acao, op.dados, contexto(op)); } catch (e) { /* o servidor manda para Conferir */ }
  });
}
function contexto(op) { return { op: op.id, usuario: op.email, perfil: base.usuario.perfil, hoje: op.dia }; }
function novoId() {
  var b = new Uint8Array(12); crypto.getRandomValues(b);
  return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
}
function hoje() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

/* ================= conversa com o servidor ================= */
function postar(corpo) {
  var c = new AbortController(), t = setTimeout(function () { c.abort(); }, 60000);
  return fetch(window.CONFIG.SERVIDOR, { method: 'POST', body: JSON.stringify(corpo), signal: c.signal, redirect: 'follow', credentials: 'omit' })
    .then(function (r) { return r.json(); })
    .catch(function () { var e = new Error('Sem conexão com o servidor.'); e.codigo = 'REDE'; throw e; })
    .then(function (r) {
      if (!r.ok) { var e = new Error(r.erro); e.codigo = r.codigo; throw e; }
      return r;
    }).finally(function () { clearTimeout(t); });
}
function guardarHora() { try { guardar('enviado', new Date().toISOString()); } catch (e) { /* sem espaço: só não mostra a hora */ } }
function receberEstado(estado) {
  base = estado; guardarHora();
  try { guardar('base', base); } catch (e) { aviso('Este aparelho está sem espaço. O app só vai abrir com internet.'); }
  recalcular();
}
// Acesso negado: tira os dados da loja do aparelho. A fila fica, para não perder lançamentos.
function semAcesso(e) {
  sessao = null; apagar('sessao');
  if (e.codigo === 'ACESSO') { base = null; bd = null; apagar('base'); }
  fechar(); telaEntrar(e.message);
}
function trataAcesso(e) { if (e.codigo === 'SESSAO' || e.codigo === 'ACESSO') { semAcesso(e); return true; } return false; }

function sincronizar() {
  if (enviando || !sessao) return Promise.resolve();
  enviando = true; pintar();
  var antes = base ? base.Conferir.length : 0;
  function lote() {
    var ops = fila().slice(0, 20), token = sessao.token;
    return postar({ acao: 'sincronizar', token: token, ops: ops.map(function (o) { return { id: o.id, acao: o.acao, dados: o.dados, dia: o.dia }; }) }).then(function (r) {
      if (!sessao || sessao.token !== token) return;
      var feitos = {};
      r.resultados.forEach(function (x) { feitos[x.id] = true; });
      guardar('fila', fila().filter(function (o) { return !feitos[o.id]; }));
      receberEstado(r.estado);
      if (ops.length && fila().length) return lote();
    });
  }
  return lote().then(function () {
    situacao = 'ok';
    if (base && base.Conferir.length > antes) aviso('Um lançamento precisa ser conferido. Veja na tela inicial.');
  }, function (e) {
    if (trataAcesso(e)) return;
    situacao = e.codigo === 'REDE' ? 'rede' : 'erro';
    if (e.codigo === 'OCUPADO') setTimeout(sincronizar, 10000);
  })
    .then(function () { enviando = false; pintar(); atualizarTela(); });
}

/** Grava no aparelho na hora e manda para o servidor quando der. */
function fazer(acao, dados, depois) {
  var op = { id: novoId(), acao: acao, dados: dados, dia: hoje(), email: sessao.email };
  try {
    R.aplicar(bd, acao, dados, contexto(op)); dividas = null;
    guardar('fila', fila().concat(op));
  } catch (e) {
    recalcular();
    return avisoErro(e.regra ? e.message : 'Este aparelho está sem espaço. O lançamento NÃO foi salvo.');
  }
  concluir(depois);
  if (enviando) espera = true; else sincronizar();
}
var espera = false;
setInterval(function () { if (espera && !enviando) { espera = false; sincronizar(); } }, 1000);

/** Ações que precisam de internet (usuários, histórico, conferir). */
function direto(acao, corpo, depois, quieto) {
  if (!quieto) ocupado('Aguarde…');
  corpo.acao = acao; corpo.token = sessao.token;
  postar(corpo).then(function (r) {
    if (!quieto) ocupado();
    if (!sessao) return;
    if (r.estado) receberEstado(r.estado); concluir(function () { depois(r); }); pintar();
  }).catch(function (e) {
    if (quieto) quieto(e); else ocupado();
    if (!trataAcesso(e)) avisoErro(e.codigo === 'REDE' ? 'Precisa de internet para fazer isso.' : e.message);
  });
}

/* ================= ajudantes de tela ================= */
document.body.insertAdjacentHTML('afterbegin',
  '<header><div class="topo"><button id="btVoltar" data-f="voltar" hidden><span aria-hidden="true">‹</span> Voltar</button><img src="' + (window.CONFIG.PASTA || '') + 'logo.svg" alt="Lojas Vitória"><div class="acoes" id="acoes" hidden><button id="btInicio" data-f="ir" data-a="[&quot;inicio&quot;]">Início</button><button data-f="ir" data-a="[&quot;menu&quot;]">Menu</button></div></div><div id="situacao" role="status"></div></header>' +
  '<main id="tela"></main><div id="aviso" role="status" hidden></div><div id="espera" hidden></div><dialog id="caixa"></dialog><dialog id="opcoes" aria-label="O que fazer com este produto"></dialog>' +
  '<button id="btMais" class="p" data-f="ir" data-a="[&quot;produtoNovo&quot;,&quot;&quot;]" aria-label="Produto novo" title="Produto novo" hidden>+</button>');
function $(id) { return document.getElementById(id); }
function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
/** ac('ir','cliente',id): liga o botão a uma função de F, sem código dentro do HTML. */
function ac(f) { return ' data-f="' + f + '" data-a="' + esc(JSON.stringify(Array.prototype.slice.call(arguments, 1))) + '"'; }
var F = {};
document.addEventListener('click', function (e) {
  var b = e.target.closest('[data-f]');
  if ($('opcoes').open && (b || e.target === $('opcoes'))) $('opcoes').close();
  if (b) F[b.dataset.f].apply(b, JSON.parse(b.dataset.a || '[]'));
});
/* Campo de dinheiro: a pessoa digita só os números e os dois últimos são os centavos (144290 vira R$ 1.442,90). */
document.addEventListener('input', function (e) {
  var c = e.target;
  if (!c.matches('[data-real]')) return;
  var tipo = e.inputType || '', colado = tipo === 'insertFromPaste' ? valor(c.value) : NaN;
  var depois = c.value.slice(c.selectionEnd).replace(/\D/g, '').length;
  var n = colado >= 0 ? cent(colado) : Number(c.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 10));
  // Apagou tudo: fica vazio, e não R$ 0,00
  c.value = !/\d/.test(c.value) || (!n && tipo.indexOf('delete') === 0) ? '' : real(n / 100);
  var i = c.value.length;
  if (!(colado >= 0)) for (; depois > 0 && i > 3; i--) if (/\d/.test(c.value.charAt(i - 1))) depois--;
  c.setSelectionRange(i, i);
}, true);
// Ao entrar no campo seleciona o valor: é só digitar o novo por cima
document.addEventListener('focusin', function (e) {
  var c = e.target;
  if (c.matches('[data-real]')) setTimeout(function () { if (document.activeElement === c) c.select(); }, 0);
});
function data(s) { return s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4); }
function limpo(s) { return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
// Aceita 1.250,50 | 1250,50 | 1250.50 | 1.250
function valor(txt) {
  var s = String(txt).replace(/[R$\s]/g, '');
  if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '');
  return /^\d+(\.\d{1,2})?$/.test(s) ? Number(s) : NaN;
}
function quantos(txt) { var s = String(txt).trim(); return /^\d{1,6}$/.test(s) ? Number(s) : NaN; }
function busca(lista, txt, f) {
  var t = limpo(txt).split(/\s+/).filter(Boolean);
  return lista.filter(function (o) { var a = limpo(f(o)); return t.every(function (x) { return a.indexOf(x) >= 0; }); });
}
function maisMeses(iso, n) {
  var a = +iso.slice(0, 4), m = +iso.slice(5, 7) - 1 + n, d = +iso.slice(8, 10);
  a += Math.floor(m / 12); m = m % 12;
  d = Math.min(d, new Date(a, m + 1, 0).getDate());
  return a + '-' + ('0' + (m + 1)).slice(-2) + '-' + ('0' + d).slice(-2);
}
function dividir(total, n, primeira) {
  var c = cent(total), b = Math.floor(c / n), sobra = c - b * n, r = [];
  for (var i = 0; i < n; i++) r.push({ vencimento: maisMeses(primeira, i), valor: (b + (i < sobra ? 1 : 0)) / 100 });
  return r;
}
/** '2026-12-26T12:00:00Z' vira 'hoje às 09:00' ou '25/12/2026 às 22:04' */
function quando(iso) {
  var d = new Date(iso), h = hoje(), dia = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  return (dia === h ? 'hoje' : data(dia)) + ' às ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
}
function vazio(t) { return '<div class="vazio">' + t + '</div>'; }
function nomeOrdem(a, b) { return (a.nome || a.descricao).localeCompare(b.nome || b.descricao); }

function ocupado(t) { $('espera').textContent = t || ''; $('espera').hidden = !t; }
var relogio;
function aviso(t) { $('aviso').textContent = t; $('aviso').hidden = false; clearTimeout(relogio); relogio = setTimeout(function () { $('aviso').hidden = true; }, 5000); }
function caixa(html) { var c = $('caixa'); c.innerHTML = html; if (!c.open) c.showModal(); }
function fechar() { if ($('caixa').open) $('caixa').close(); }
F.fechar = fechar;
/** Só mexe na tela se o conteúdo mudou: evita piscar e perder o toque. */
function por(el, html) { if (el._h !== html) { el._h = html; el.innerHTML = html; } }
function avisoErro(t) { caixa('<h1>Atenção</h1><p>' + esc(t) + '</p><div class="linha"><button class="p"' + ac('fechar') + '>Entendi</button></div>'); }
var aoConfirmar;
F.sim = function () { fechar(); aoConfirmar(); };
function confirmar(titulo, texto, botao, f) {
  aoConfirmar = f;
  caixa('<h1>' + esc(titulo) + '</h1><p>' + esc(texto) + '</p><div class="linha"><button class="p"' + ac('sim') + '>' + esc(botao) + '</button><button' + ac('fechar') + '>Voltar</button></div>');
}
function pintar() {
  var n = fila().length, s = $('situacao'), falta = n + (n === 1 ? ' lançamento para enviar' : ' lançamentos para enviar');
  s.className = '';
  if (!sessao) s.textContent = '';
  else if (enviando && n) s.textContent = 'Enviando…';
  else if (situacao === 'rede') { s.textContent = 'Sem internet. ' + (n ? falta + '. Está salvo neste aparelho.' : 'Pode continuar usando.'); s.className = n ? 'alerta' : ''; }
  else if (situacao === 'erro') { s.textContent = 'O servidor não respondeu. ' + (n ? falta + '.' : ''); s.className = 'alerta'; }
  else s.textContent = n ? falta : 'Tudo salvo no Google, ' + quando(ler('enviado', new Date().toISOString()));
}

/* ================= telas ================= */
var T = {};
/* Caminho das telas. Cada tela aberta é um passo no histórico do navegador, então o Voltar do celular
   e o botão Voltar fazem a mesma coisa. Passo null: formulário já salvo, o Voltar pula ele. */
var caminho = [], pos = 0, abertura = String(Date.now()) + Math.random(), salvou = false;
var FORMULARIOS = ['escolher', 'vender', 'divida', 'fichaCliente', 'produtoNovo', 'usuario'];
function marca(n) { return { abertura: abertura, n: n }; }
function mesma(p, nome, x) { return !!p && p.nome === nome && JSON.stringify(p.x) === JSON.stringify(x); }
/** Roda o que vem depois de salvar: as telas de preencher saem do caminho. */
function concluir(f) { salvou = true; try { f(); } finally { salvou = false; } }

function ir(nome, x) {
  if (nome === 'inicio' && !caminho.length) { caminho = [{ nome: nome }]; pos = 0; history.replaceState(marca(0), ''); return desenhar(); }
  var atual = caminho[pos], i;
  if (mesma(atual, nome, x)) { var y = window.scrollY; desenhar(); window.scrollTo(0, y); return; }
  lembrar();
  for (i = pos - 1; i >= 0; i--) if (mesma(caminho[i], nome, x)) {
    var passos = pos - i;
    if (salvou) { caminho.length = i + 1; caminho[i].campos = null; }
    pos = i; desenhar(true); history.go(-passos);
    return;
  }
  if (salvou && FORMULARIOS.indexOf(atual.nome) >= 0) {
    // Esta tela ocupa o lugar do formulário e os anteriores dele são pulados
    for (i = pos - 1; i > 0 && (!caminho[i] || FORMULARIOS.indexOf(caminho[i].nome) >= 0); i--) caminho[i] = null;
    caminho.length = pos + 1; caminho[pos] = { nome: nome, x: x };
  } else {
    caminho.length = ++pos; caminho.push({ nome: nome, x: x });
    history.pushState(marca(pos), '');
  }
  desenhar();
}
F.ir = ir;
F.voltar = function () { if (pos > 0) history.back(); };
/** Guarda o que estava escrito e a altura da página, para achar tudo igual ao voltar. */
function lembrar() {
  var p = caminho[pos], c = {};
  if (!p) return;
  document.querySelectorAll('#tela input[id]:not([data-k]):not([type=file]), #tela select[id]').forEach(function (e) { c[e.id] = e.value; });
  p.campos = c; p.y = window.scrollY;
}
function desenhar(voltando) {
  var p = caminho[pos], t = $('tela');
  redesenhar = null;
  $('acoes').hidden = false; $('btInicio').hidden = p.nome === 'inicio'; $('btVoltar').hidden = pos === 0;
  document.body.classList.toggle('dentro', pos > 0);
  $('btMais').hidden = p.nome !== 'estoque'; if ($('opcoes').open) $('opcoes').close();
  t._h = t.innerHTML = T[p.nome](p.x);
  if (T[p.nome + '_']) T[p.nome + '_'](p.x);
  if (voltando && p.campos) Object.keys(p.campos).forEach(function (id) {
    var e = $(id);
    if (!e || e.value === p.campos[id]) return;
    e.value = p.campos[id];
    if (e.oninput) e.oninput();
    if (e.onchange) e.onchange();
  });
  window.scrollTo(0, voltando && p.y || 0);
  if (t.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) t.animate([{ opacity: 0.4, transform: 'translateX(' + (voltando ? '-' : '') + '14px)' }, { opacity: 1, transform: 'none' }], { duration: 130, easing: 'ease-out' });
}
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.addEventListener('popstate', function (e) {
  if (!sessao || !bd || !caminho.length) return;
  var s = e.state, n = s && s.abertura === abertura ? s.n : -1;
  if (n === pos) return;
  // Aviso ou espera na tela: o Voltar fecha o aviso e fica na mesma tela
  if ($('caixa').open || $('opcoes').open || !$('espera').hidden) { fechar(); if ($('opcoes').open) $('opcoes').close(); if (n >= 0) history.go(pos - n); else history.pushState(marca(pos), ''); return; }
  if (n < 0) { lembrar(); caminho = [{ nome: 'inicio' }]; pos = 0; history.replaceState(marca(0), ''); return desenhar(true); }
  if (!caminho[n]) return history.back();
  lembrar(); var volta = n < pos; pos = n; desenhar(volta);
});

/* Atualização vinda do servidor: espera o dedo sair da tela, para não perder o toque. */
var dedo = false, pendente = false;
function atualizarTela() {
  if (dedo) { pendente = true; return; }
  pendente = false;
  if (redesenhar && sessao && bd && !$('caixa').open) redesenhar();
}
function soltou() { dedo = false; if (pendente) setTimeout(atualizarTela, 80); }
document.addEventListener('pointerdown', function () { dedo = true; }, true);
['pointerup', 'pointercancel'].forEach(function (n) { document.addEventListener(n, soltou, true); });

/* ---- entrar ---- */
function telaEntrar(msg) {
  redesenhar = null; caminho = []; pos = 0; $('acoes').hidden = $('btVoltar').hidden = $('btMais').hidden = true; if ($('opcoes').open) $('opcoes').close(); document.body.classList.remove('dentro'); pintar();
  if (!window.CONFIG.SERVIDOR || !window.CONFIG.CLIENT_ID) { $('tela').innerHTML = '<div class="entrar"><h1>Falta configurar</h1><p>Preencha o arquivo config.js. O passo a passo está no LEIA-ME.</p></div>'; return; }
  $('tela').innerHTML = '<div class="entrar"><h1>Entrar</h1><p>' + esc(msg || 'Use a sua conta Google.') + '</p><div class="g" id="google"></div><p class="sub" id="dica"></p></div>';
  function botao() {
    google.accounts.id.initialize({ client_id: window.CONFIG.CLIENT_ID, callback: function (r) { entrar(r.credential); } });
    google.accounts.id.renderButton($('google'), { theme: 'filled_black', size: 'large', text: 'signin_with', locale: 'pt-BR', width: 280 });
  }
  if (window.google && google.accounts) return botao();
  var s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.onload = botao;
  s.onerror = function () { $('dica').textContent = 'Para entrar, precisa de internet. Conecte e abra o app de novo.'; };
  document.head.appendChild(s);
}
function entrar(credencial) {
  ocupado('Entrando…');
  postar({ acao: 'entrar', credencial: credencial }).then(function (r) {
    ocupado();
    var email = r.estado.usuario.email, outros = fila().filter(function (o) { return o.email !== email; });
    function continuar() {
      sessao = { token: r.token, email: email }; guardar('sessao', sessao);
      situacao = 'ok'; receberEstado(r.estado); ir('inicio'); sincronizar();
    }
    if (!outros.length) return continuar();
    // Não mistura lançamentos de uma pessoa com o acesso de outra
    postar({ acao: 'sair', token: r.token }).catch(function () {});
    telaEntrar('Este aparelho tem ' + outros.length + ' lançamento(s) de ' + outros[0].email + ' para enviar. Entre com essa conta primeiro.');
  }).catch(function (e) { ocupado(); telaEntrar(e.message); });
}
F.sair = function () {
  if (fila().length) return avisoErro('Ainda há lançamentos para enviar. Conecte na internet antes de sair.');
  confirmar('Sair do aplicativo?', 'Os dados da loja saem deste aparelho.', 'Sim, sair', function () {
    postar({ acao: 'sair', token: sessao.token }).catch(function () {});
    sessao = base = bd = venda = registros = null; ['sessao', 'base'].forEach(apagar); telaEntrar();
  });
};

/* ---- início ---- */
function resumo(c) {
  if (!dividas) { dividas = {}; bd.lista('Parcelas').forEach(function (p) { (dividas[p.clienteId] = dividas[p.clienteId] || []).push(p); }); }
  var l = R.abertas({ lista: function () { return dividas[c.id] || []; } }, c.id), h = hoje();
  function soma(x) { return x.reduce(function (s, p) { return s + cent(R.resta(p)); }, 0) / 100; }
  return { c: c, deve: soma(l), atrasado: soma(l.filter(function (p) { return p.vencimento < h; })), prox: l[0] };
}
function linhaCliente(x) {
  var s = x.atrasado > 0 ? '<span class="atraso">Atrasado desde ' + data(x.prox.vencimento) + '</span>' : x.prox ? 'Próxima parcela: ' + data(x.prox.vencimento) : 'Não deve nada';
  return '<button class="item"' + ac('ir', 'cliente', x.c.id) + '><div><b>' + esc(x.c.nome) + '</b><div class="sub">' + s + '</div></div><div class="dir"><b>' + real(x.deve) + '</b></div></button>';
}
T.inicio = function () {
  var r = bd.lista('Clientes').map(resumo), n = base.Conferir.length;
  var at = r.filter(function (x) { return x.atrasado > 0; }).sort(function (a, b) { return a.prox.vencimento < b.prox.vencimento ? -1 : 1; });
  var tudo = r.reduce(function (s, x) { return s + cent(x.deve); }, 0) / 100;
  return (novaVersao ? faixaVersao() : '') +
    (n ? '<div class="faixa"><b>' + n + (n === 1 ? ' lançamento precisa ser conferido' : ' lançamentos precisam ser conferidos') + '</b><button' + ac('ir', 'conferir') + '>Conferir</button></div>' : '') +
    (backupAtrasado() || (base.backup && base.backup.falhou) ? '<div class="faixa"><b>O backup no Google Drive não está em dia</b><button' + ac('ir', 'salvo') + '>Ver</button></div>' : '') +
    '<div class="menu"><button class="p"' + ac('novaVenda') + '>Vender<small>À vista ou a prazo</small></button>' +
    '<button class="p"' + ac('ir', 'clientes', 'receber') + '>Receber<small>Cliente veio pagar</small></button>' +
    '<button' + ac('ir', 'estoque') + '>Estoque<small>Ver, corrigir, dar entrada</small></button>' +
    '<button' + ac('ir', 'clientes') + '>Clientes<small>Quem deve e quanto</small></button></div><button class="ajuda"' + ac('ir', 'ajuda') + '>Ajuda em vídeo</button>' +
    '<h2>Total que os clientes devem</h2><div class="grande">' + real(tudo) + '</div>' +
    '<h2>Pagamentos atrasados</h2><div class="lista">' + (at.map(linhaCliente).join('') || vazio('Nenhum cliente atrasado.')) + '</div>';
};
T.inicio_ = function () { redesenhar = function () { por($('tela'), T.inicio()); }; };

/* ---- menu ---- */
T.menu = function () {
  var u = base.usuario, adm = u.perfil === 'ADMIN';
  function b(t, f) { return '<button class="item"' + f + '><b>' + t + '</b></button>'; }
  return '<h1>Menu</h1><p>' + esc(u.nome) + '<br><span class="sub">' + esc(u.email) + '</span></p>' + (novaVersao ? faixaVersao() : '') + '<div class="lista">' +
    b('Ajuda em vídeo', ac('ir', 'ajuda')) + b('Vendas de hoje', ac('ir', 'vendasHoje')) + b('Conferir lançamentos (' + base.Conferir.length + ')', ac('ir', 'conferir')) + b('Está tudo salvo? (backup)', ac('ir', 'salvo')) +
    (adm ? b('Usuários', ac('ir', 'usuarios')) + b('Histórico', ac('historico')) + b('Importar produtos', ac('ir', 'importar')) : '') +
    b('Sair', ac('sair')) + '</div><p class="sub">Versão ' + esc(self.VERSAO) + '</p><button' + ac('procurarVersao') + '>Procurar atualização</button>';
};
/* ---- ajuda em vídeo: arquivos ajuda-1.mp4 a ajuda-9.mp4, gravados com dados inventados ---- */
var VIDEOS = ['Conhecendo o aplicativo', 'Vender à vista', 'Vender a prazo', 'Receber pagamento', 'Chegou mercadoria', 'Cadastrar produto novo', 'Mudar preço ou quantidade', 'Folha para anotar', 'Errei, e agora?'];
T.ajuda = function () {
  return '<h1>Ajuda em vídeo</h1><p>Toque no que você quer aprender. Cada vídeo tem cerca de 1 minuto.</p><div class="lista">' +
    VIDEOS.map(function (v, i) { return '<button class="item"' + ac('ir', 'video', i + 1) + '><b>' + (i + 1) + '. ' + v + '</b></button>'; }).join('') + '</div>';
};
T.video = function (n) {
  return '<h1>' + VIDEOS[n - 1] + '</h1><video id="vd" controls autoplay playsinline src="' + (window.CONFIG.PASTA || '') + 'ajuda-' + n + '.mp4?v=' + esc(self.VERSAO) + '"></video><p id="vf" class="atraso" hidden>Não consegui abrir o vídeo. Confira se o aparelho está com internet.</p>' +
    '<div class="linha">' + (n < VIDEOS.length ? '<button class="p"' + ac('ir', 'video', n + 1) + '>Próximo vídeo</button>' : '') + '<button' + ac('ir', 'ajuda') + '>Ver todos</button></div>';
};
T.video_ = function () { $('vd').onerror = function () { $('vd').hidden = true; $('vf').hidden = false; }; };
/* ---- sincronização e backup ---- */
// O backup é diário: dois dias sem nenhum já é problema
var copiando = false; // leva uns 30 segundos: a pessoa continua usando o app
function backupAtrasado() { var b = base.backup; return !!b && (!b.quando || Date.now() - new Date(b.quando).getTime() > 2 * 864e5); }
T.salvo = function () {
  var n = fila().length, e = ler('enviado', ''), b = base.backup || {}, certo = !n && situacao === 'ok';
  return '<h1>Está tudo salvo?</h1><div class="quadro margem"><b>Deste aparelho para o Google</b><div class="grande ' + (certo ? 'pago' : 'atraso') + '">' + (certo ? 'Sincronizado' : n ? 'Falta enviar ' + n : 'Sem conexão') + '</div>' +
    '<p>' + (e ? 'Última conexão: ' + quando(e) + '.' : '') + (n ? ' O que falta está salvo neste aparelho. Não limpe o navegador nem desinstale o app.' : '') + '</p><button' + ac('enviar') + '>Sincronizar agora</button></div>' +
    '<div class="quadro"><b>Backup no Google Drive</b><div class="grande ' + (backupAtrasado() || b.falhou || !b.quando ? 'atraso' : 'pago') + '">' + (b.falhou ? 'O último falhou' : !b.quando ? 'Nenhum ainda' : backupAtrasado() ? 'Atrasado' : 'Em dia') + '</div>' +
    '<p>' + (b.quando ? 'Último backup: ' + quando(b.quando) + '. ' : '') + 'O Google faz um por dia, às 22h, mesmo com o app fechado.</p><div class="linha"><button' + ac('backup') + '' + (copiando ? ' disabled' : '') + '>' + (copiando ? 'Fazendo backup…' : 'Fazer backup agora') + '</button>' +
    (/^[\w-]+$/.test(b.pasta || '') ? '<a class="botao" target="_blank" rel="noopener" href="https://drive.google.com/drive/folders/' + b.pasta + '">Abrir a pasta no Drive</a>' : '') + '</div></div>';
};
T.salvo_ = function () { redesenhar = function () { por($('tela'), T.salvo()); }; };
F.backup = function () {
  if (fila().length) return avisoErro('Ainda há lançamentos para enviar. Sincronize primeiro, para o backup sair completo.');
  copiando = true; atualizarTela();
  direto('fazerBackup', {}, function () { copiando = false; situacao = 'ok'; atualizarTela(); aviso('Backup salvo no Google Drive.'); }, function () { copiando = false; atualizarTela(); });
};
F.enviar = function () { sincronizar().then(function () { aviso(situacao === 'ok' ? 'Dados atualizados.' : 'Não consegui conectar. Tente mais tarde.'); }); };

/* ---- clientes ---- */
T.clientes = function (modo) {
  return '<h1>' + (modo === 'receber' ? 'Quem veio pagar?' : modo ? 'Clientes desativados' : 'Clientes') + '</h1><input id="q" placeholder="Escreva o nome do cliente" aria-label="Procurar cliente">' +
    '<div class="linha margem">' + (modo ? '' : '<button' + ac('ir', 'fichaCliente') + '>Novo cliente</button><button' + ac('ir', 'divida') + '>Lançar dívida antiga</button>') + '</div><div class="lista" id="l"></div>' +
    (modo ? '' : '<div class="linha"><button class="leve esq"' + ac('ir', 'clientes', 'desativados') + '>Ver clientes desativados</button></div>');
};
T.clientes_ = function (modo) {
  function des() {
    var l = bd.lista('Clientes').filter(function (c) { return (c.ativo === 'SIM') === (modo !== 'desativados'); });
    l = busca(l, $('q').value, function (c) { return c.nome + ' ' + c.telefone; }).sort(nomeOrdem).map(resumo);
    if (modo === 'receber') l = l.filter(function (x) { return x.deve > 0; });
    por($('l'), l.map(linhaCliente).join('') || vazio(modo === 'receber' ? 'Nenhum cliente com dívida.' : 'Nenhum cliente aqui.'));
  }
  $('q').oninput = redesenhar = des; des();
};
T.cliente = function (id) {
  var c = bd.achar('Clientes', id);
  if (!c) return '<h1>Cliente não encontrado</h1>';
  var x = resumo(c), ab = R.abertas(bd, id), h = hoje(), tel = [c.telefone, c.obs].filter(Boolean).join(' · ');
  var pg = bd.lista('Pagamentos').filter(function (p) { return p.clienteId === id; }).reverse();
  var vs = bd.lista('Vendas').filter(function (v) { return v.clienteId === id; }).reverse();
  return '<h1>' + esc(c.nome) + '</h1>' + (tel ? '<p class="sub">' + esc(tel) + '</p>' : '') + (c.ativo === 'SIM' ? '' : '<p class="atraso">Desativado</p>') +
    '<div class="quadro"><div>Deve ao todo</div><div class="grande">' + real(x.deve) + '</div>' + (x.atrasado > 0 ? '<div class="atraso">Atrasado: ' + real(x.atrasado) + '</div>' : '') +
    (ab.length ? '<label for="vp">Quanto o cliente pagou?</label><input id="vp" inputmode="numeric" data-real value="' + real(R.resta(ab[0])) + '"><div class="linha"><button class="p"' + ac('receber', id) + '>Receber pagamento</button></div>' : '') + '</div>' +
    '<h2>Parcelas em aberto</h2><div class="lista">' + (ab.map(function (p) {
      var v = bd.achar('Vendas', p.vendaId), at = p.vencimento < h;
      return '<div class="item"><div><b' + (at ? ' class="atraso"' : '') + '>Vence ' + data(p.vencimento) + (at ? ' (atrasada)' : '') + '</b><div class="sub">Parcela ' + esc(p.numero) + ' · ' + esc(v ? v.descricao : '') + (p.pago > 0 ? '<br>Já pagou ' + real(p.pago) + ' desta parcela' : '') + '</div></div><div class="dir"><b>' + real(R.resta(p)) + '</b></div></div>';
    }).join('') || vazio('Nenhuma parcela em aberto.')) + '</div>' +
    '<h2>Pagamentos feitos</h2><div class="lista">' + (pg.map(function (p) {
      return '<div class="item"><div>' + data(p.data) + '<div class="sub">' + (p.usuario ? 'Lançado' + quem(p.usuario) + '<br>' : '') + (p.estornado ? 'Desfeito' : '<button class="leve esq"' + ac('desfazer', p.id, id) + '>Desfazer</button>') + '</div></div><div class="dir ' + (p.estornado ? 'sub' : 'pago') + '">' + (p.estornado ? '<s>' + real(p.valor) + '</s>' : real(p.valor)) + '</div></div>';
    }).join('') || vazio('Nenhum pagamento ainda.')) + '</div>' +
    '<h2>Compras</h2><div class="lista">' + (vs.map(function (v) { return linhaVenda(v, id); }).join('') || vazio('Nenhuma compra ainda.')) + '</div>' +
    '<div class="linha"><button' + ac('ir', 'fichaCliente', id) + '>Corrigir cadastro</button><button' + ac('ir', 'divida', id) + '>Lançar dívida antiga</button><button' + ac('ativarCliente', id, c.ativo !== 'SIM') + '>' + (c.ativo === 'SIM' ? 'Desativar' : 'Reativar') + '</button></div>';
};
function linhaVenda(v, id) {
  return '<div class="item"><div><b>' + esc(v.descricao) + '</b><div class="sub">' + data(v.data) + (id && v.entrada > 0 ? ' · entrada ' + real(v.entrada) : '') + (v.usuario ? '<br>Lançado' + quem(v.usuario) : '') + '<br>' + (v.cancelada ? 'Cancelada' : '<button class="leve esq"' + ac('cancelar', v.id, id || '') + '>Cancelar</button>') + '</div></div><div class="dir">' + (v.cancelada ? '<s>' + real(v.total) + '</s>' : real(v.total)) + '</div></div>';
}
F.receber = function (id) {
  var v = valor($('vp').value), c = bd.achar('Clientes', id), deve = resumo(c).deve;
  if (!(v > 0)) return avisoErro('Escreva quanto o cliente pagou. Exemplo: 150,00');
  if (cent(v) > cent(deve)) return avisoErro('O cliente deve ' + real(deve) + '. O valor não pode ser maior.');
  confirmar('Confirmar pagamento', c.nome + '\nPagou ' + real(v) + '\nVai ficar devendo ' + real((cent(deve) - cent(v)) / 100), 'Sim, recebi', function () {
    fazer('receber', { id: novoId(), clienteId: id, valor: v }, function () { ir('cliente', id); aviso('Pagamento de ' + real(v) + ' salvo.'); });
  });
};
F.desfazer = function (pid, id) {
  confirmar('Desfazer pagamento?', 'O valor de ' + real(bd.achar('Pagamentos', pid).valor) + ' volta para a dívida do cliente.', 'Sim, desfazer', function () {
    fazer('desfazerPagamento', { id: pid }, function () { ir('cliente', id); aviso('Pagamento desfeito.'); });
  });
};
F.cancelar = function (vid, id) {
  var v = bd.achar('Vendas', vid);
  confirmar('Cancelar?', v.descricao + (v.itens !== '[]' ? '\nOs produtos voltam para o estoque.' : '') + (id ? '\nA dívida desta compra some.' : ''), 'Sim, cancelar', function () {
    fazer('cancelarVenda', { id: vid }, function () { if (id) ir('cliente', id); else ir('vendasHoje'); aviso('Cancelada.'); });
  });
};
F.ativarCliente = function (id, ativo) { fazer('ativarCliente', { id: id, ativo: ativo }, function () { ir('cliente', id); aviso(ativo ? 'Cliente reativado.' : 'Cliente desativado.'); }); };

T.fichaCliente = function (id) {
  var c = id ? bd.achar('Clientes', id) : { nome: '', telefone: '', obs: '' };
  return '<h1>' + (id ? 'Corrigir cliente' : 'Novo cliente') + '</h1><label for="cn">Nome</label><input id="cn" value="' + esc(c.nome) + '"><label for="ct">Telefone</label><input id="ct" inputmode="tel" value="' + esc(c.telefone) + '"><label for="co">Endereço ou observação</label><input id="co" value="' + esc(c.obs) + '">' +
    '<div class="linha"><button class="p"' + ac('salvarCliente', id || '', c.versao || 0) + '>Salvar</button><button' + (id ? ac('ir', 'cliente', id) : ac('ir', 'clientes')) + '>Voltar</button></div>';
};
function mesmoNome(nome, id) { var n = limpo(R.texto(nome)); return bd.lista('Clientes').some(function (c) { return c.id !== id && limpo(c.nome) === n; }); }
F.salvarCliente = function (id, versao) {
  var d = { id: id || novoId(), nome: $('cn').value, telefone: $('ct').value, obs: $('co').value, versao: versao };
  function salvar() { fazer(id ? 'editarCliente' : 'novoCliente', d, function () { ir('cliente', d.id); aviso('Cliente salvo.'); }); }
  if (mesmoNome(d.nome, id)) return confirmar('Nome repetido', 'Já existe um cliente com esse nome. É outra pessoa mesmo?', 'Sim, é outra', salvar);
  salvar();
};

/* ---- cliente e parcelas, usados em Vender e em Dívida antiga ---- */
function camposCliente(id) {
  return '<label for="cs">Cliente</label><select id="cs"><option value="">Escolha…</option><option value="novo">+ Cliente novo</option>' +
    bd.lista('Clientes').filter(function (c) { return c.ativo === 'SIM'; }).sort(nomeOrdem).map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === id ? ' selected' : '') + '>' + esc(c.nome) + '</option>'; }).join('') +
    '</select><div id="cnovo" hidden class="dupla"><div><label for="cn">Nome do cliente novo</label><input id="cn"></div><div><label for="ct">Telefone</label><input id="ct" inputmode="tel"></div></div>';
}
function camposParcelas() {
  return '<div class="dupla"><div><label for="np">Quantas parcelas?</label><input id="np" inputmode="numeric" value="1"></div><div><label for="pv">Primeira vence em</label><input id="pv" type="date" value="' + maisMeses(hoje(), 1) + '"></div></div>';
}
function lerCliente(d) {
  var s = $('cs').value;
  if (!s) return 'Escolha o cliente.';
  if (s !== 'novo') { d.clienteId = s; return ''; }
  if (!R.texto($('cn').value)) return 'Escreva o nome do cliente.';
  if (mesmoNome($('cn').value)) return 'Já existe um cliente com esse nome. Escolha ele na lista. Se for outra pessoa, escreva o sobrenome.';
  d.cliente = { id: novoId(), nome: $('cn').value, telefone: $('ct').value };
  return '';
}
function lerParcelas(total) {
  var n = quantos($('np').value);
  if (!(n >= 1 && n <= 60) || !$('pv').value || !(cent(total) >= n)) return null;
  return dividir(total, n, $('pv').value);
}
function textoParcelas(l) {
  return (l || []).map(function (p, i) { return '<div class="item"><div>' + (i + 1) + 'ª parcela, vence ' + data(p.vencimento) + '</div><div class="dir"><b>' + real(p.valor) + '</b></div></div>'; }).join('');
}
function ligarCliente() { $('cs').onchange = function () { $('cnovo').hidden = $('cs').value !== 'novo'; }; }

T.divida = function (id) {
  return '<h1>Lançar dívida antiga</h1><p>Use para quem já devia antes do aplicativo. Não mexe no estoque.</p>' + camposCliente(id) +
    '<label for="dd">O que comprou?</label><input id="dd"><label for="dt">Quanto ainda falta pagar?</label><input id="dt" inputmode="numeric" data-real placeholder="R$ 0,00">' + camposParcelas() +
    '<h2>Parcelas</h2><div class="lista" id="prev"></div><div class="linha"><button class="p"' + ac('salvarDivida') + '>Salvar dívida</button></div>';
};
T.divida_ = function () {
  ligarCliente();
  function des() { $('prev').innerHTML = textoParcelas(lerParcelas(valor($('dt').value))) || vazio('Preencha o valor para ver as parcelas.'); }
  ['dt', 'np', 'pv'].forEach(function (i) { $(i).oninput = des; }); des();
};
F.salvarDivida = function () {
  var d = { id: novoId(), descricao: $('dd').value, total: valor($('dt').value) }, e = lerCliente(d);
  if (e) return avisoErro(e);
  if (!(d.total > 0)) return avisoErro('Escreva quanto falta pagar. Exemplo: 450,00');
  d.parcelas = lerParcelas(d.total);
  if (!d.parcelas) return avisoErro('Confira a quantidade de parcelas e a data.');
  fazer('dividaAntiga', d, function () { ir('cliente', d.clienteId || d.cliente.id); aviso('Dívida salva.'); });
};

/* ---- vender ---- */
/** Login de quem lançou. Nas listas vai só a parte antes do @, para caber no celular. */
function quem(u, inteiro) { return u ? ' por ' + esc(inteiro ? u : u.split('@')[0]) : ''; }
function ultima(p) { return p.alterado ? 'Alterado em ' + data(p.alterado) + quem(p.alteradoPor) : p.criado ? 'Criado em ' + data(p.criado) + quem(p.criadoPor) : ''; }
function datas(p) { return p.criado ? 'Criado em ' + data(p.criado) + quem(p.criadoPor, true) + (p.alterado ? '<br>Alterado em ' + data(p.alterado) + quem(p.alteradoPor, true) : '') : ''; }
function linhaProduto(p, f, direita) {
  return '<button class="item"' + f + '><div><b>' + esc(p.descricao) + '</b><div class="sub">' + (p.codigo ? 'Cód. ' + esc(p.codigo) + ' · ' : '') + (direita === 'preco' ? 'Tem ' + p.qtd : real(p.preco) + (ultima(p) ? '<br>' + ultima(p) : '')) + '</div></div>' +
    (direita === 'preco' ? '<div class="dir"><b>' + real(p.preco) + '</b></div>' : '<div class="dir qtd' + (p.qtd ? '' : ' atraso') + '">' + (p.qtd || 'Acabou') + '</div>') + '</button>';
}
function porTexto(p) { return p.codigo + ' ' + p.descricao; }
F.novaVenda = function (outra) {
  if (!outra && venda && venda.itens.length) return caixa('<h1>Tem uma venda começada</h1><p>' + esc(venda.itens.map(function (i) { return i.qtd + 'x ' + bd.achar('Produtos', i.id).descricao; }).join('\n')) + '</p><div class="linha"><button class="p"' + ac('continuarVenda') + '>Continuar esta venda</button><button' + ac('novaVenda', true) + '>Começar outra</button></div>');
  fechar(); venda = { itens: [], aPrazo: false }; ir('escolher');
};
F.continuarVenda = function () { fechar(); ir('vender'); };
T.escolher = function () { return '<h1>O que foi vendido?</h1><input id="q" placeholder="Escreva o nome ou o código" aria-label="Procurar produto"><div class="linha margem">' + (venda.itens.length ? '<button' + ac('ir', 'vender') + '>Voltar para a venda</button>' : '') + '</div><div class="lista" id="l"></div>'; };
T.escolher_ = function () {
  function des() {
    var l = bd.lista('Produtos').filter(function (p) { return p.setor !== 'USO DA LOJA' && p.ativo === 'SIM' && p.qtd > 0 && !venda.itens.some(function (i) { return i.id === p.id; }); });
    por($('l'), busca(l, $('q').value, porTexto).sort(nomeOrdem).map(function (p) { return linhaProduto(p, ac('porItem', p.id), 'preco'); }).join('') || vazio('Nenhum produto encontrado.'));
  }
  $('q').oninput = redesenhar = des; des();
};
F.porItem = function (id) { venda.itens.push({ id: id, qtd: '1', preco: real(bd.achar('Produtos', id).preco) }); ir('vender'); };
F.tirar = function (i) { venda.itens.splice(i, 1); ir(venda.itens.length ? 'vender' : 'escolher'); };
function totalVenda() { return venda.itens.reduce(function (s, i) { return s + cent(valor(i.preco)) * quantos(i.qtd); }, 0) / 100; }
T.vender = function () {
  return '<h1>Venda</h1>' + venda.itens.map(function (i, n) {
    var p = bd.achar('Produtos', i.id);
    return '<div class="quadro margem"><b>' + esc(p.descricao) + '</b><div class="dupla"><div><label for="q' + n + '">Quantidade (tem ' + p.qtd + ')</label><input id="q' + n + '" data-i="' + n + '" data-k="qtd" inputmode="numeric" value="' + esc(i.qtd) + '"></div><div><label for="p' + n + '">Preço de cada um</label><input id="p' + n + '" data-i="' + n + '" data-k="preco" inputmode="numeric" data-real value="' + esc(i.preco) + '"></div></div><button class="leve esq"' + ac('tirar', n) + '>Tirar este produto</button></div>';
  }).join('') + '<button' + ac('ir', 'escolher') + '>Colocar mais um produto</button><h2>Total</h2><div class="grande" id="tot"></div>' +
    '<h2>Como vai pagar?</h2><div class="abas"><button id="av"' + ac('prazo', false) + '>À vista</button><button id="ap"' + ac('prazo', true) + '>A prazo</button></div><div id="fp">' + camposCliente() +
    '<label for="en">Deu entrada? Quanto?</label><input id="en" inputmode="numeric" data-real value="R$ 0,00">' + camposParcelas() + '<h2>Parcelas</h2><div class="lista" id="prev"></div></div>' +
    '<div class="linha"><button class="p"' + ac('fecharVenda') + '>Salvar venda</button></div>';
};
T.vender_ = function () {
  ligarCliente();
  ['en', 'np', 'pv'].forEach(function (i) { $(i).oninput = contaVenda; });
  document.querySelectorAll('[data-k]').forEach(function (c) { c.oninput = function () { venda.itens[c.dataset.i][c.dataset.k] = c.value; contaVenda(); }; });
  F.prazo(venda.aPrazo);
};
F.prazo = function (s) { venda.aPrazo = s; $('fp').hidden = !s; $('av').setAttribute('aria-pressed', !s); $('ap').setAttribute('aria-pressed', s); contaVenda(); };
function contaVenda() {
  var t = totalVenda(); $('tot').textContent = isNaN(t) ? '—' : real(t);
  $('prev').innerHTML = textoParcelas(lerParcelas((cent(t) - cent(valor($('en').value || '0'))) / 100)) || vazio('Confira os valores para ver as parcelas.');
}
F.fecharVenda = function () {
  var d = { id: novoId(), aPrazo: venda.aPrazo, itens: [] }, t = totalVenda(), txt = 'Total: ' + real(t);
  for (var k = 0; k < venda.itens.length; k++) {
    var i = venda.itens[k], p = bd.achar('Produtos', i.id), q = quantos(i.qtd), pr = valor(i.preco);
    if (!(q >= 1)) return avisoErro('Confira a quantidade de ' + p.descricao + '.');
    if (q > p.qtd) return avisoErro('Só tem ' + p.qtd + ' de ' + p.descricao + ' no estoque.');
    if (!(pr >= 0)) return avisoErro('Confira o preço de ' + p.descricao + '.');
    d.itens.push({ id: i.id, qtd: q, preco: pr });
  }
  if (d.aPrazo) {
    var e = lerCliente(d); if (e) return avisoErro(e);
    d.entrada = valor($('en').value || '0');
    if (!(d.entrada >= 0) || cent(d.entrada) >= cent(t)) return avisoErro('A entrada precisa ser menor que o total.');
    d.parcelas = lerParcelas((cent(t) - cent(d.entrada)) / 100);
    if (!d.parcelas) return avisoErro('Confira a quantidade de parcelas e a data.');
    txt += '\nCliente: ' + (d.cliente ? d.cliente.nome : bd.achar('Clientes', d.clienteId).nome) + '\nEntrada: ' + real(d.entrada) + '\n' + d.parcelas.length + (d.parcelas.length > 1 ? ' parcelas de ' : ' parcela de ') + real(d.parcelas[0].valor);
  } else txt += '\nPago à vista';
  confirmar('Confirmar venda', txt, 'Sim, vendi', function () {
    fazer('vender', d, function () { venda = null; if (d.aPrazo) ir('cliente', d.clienteId || d.cliente.id); else ir('inicio'); aviso('Venda de ' + real(t) + ' salva.'); });
  });
};
T.vendasHoje = function () {
  var h = hoje(), l = bd.lista('Vendas').filter(function (v) { return v.data === h && v.itens !== '[]'; }).reverse();
  var t = l.reduce(function (s, v) { return s + (v.cancelada ? 0 : cent(v.total)); }, 0) / 100;
  return '<h1>Vendas de hoje</h1><div class="grande margem">' + real(t) + '</div><div class="lista">' + (l.map(function (v) { return linhaVenda(v, v.clienteId); }).join('') || vazio('Nenhuma venda hoje.')) + '</div>';
};

/* ---- estoque ---- */
T.estoque = function () {
  return '<h1>Estoque</h1><div class="linha margem topo0"><button class="p"' + ac('ir', 'chegou') + '>Chegou mercadoria</button><button' + ac('folha') + '>Folha para anotar (PDF)</button></div><input id="q" placeholder="Escreva o nome ou o código" aria-label="Procurar produto"><div class="abas">' + ['TODOS'].concat(R.SETORES, 'DESATIVADOS').map(function (s) { return '<button data-s="' + s + '">' + s.charAt(0) + s.slice(1).toLowerCase() + '</button>'; }).join('') + '</div><p id="r"></p><div class="lista" id="l"></div>';
};
T.estoque_ = function () {
  aberto = null;
  function des() {
    tirarEdicao();
    var l = bd.lista('Produtos').filter(function (p) { return setor === 'DESATIVADOS' ? p.ativo !== 'SIM' : p.ativo === 'SIM' && (setor === 'TODOS' || p.setor === setor); });
    l = busca(l, $('q').value, porTexto).sort(nomeOrdem);
    document.querySelectorAll('[data-s]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.s === setor); });
    var q = l.reduce(function (s, p) { return s + p.qtd; }, 0), t = l.reduce(function (s, p) { return s + cent(p.preco) * p.qtd; }, 0) / 100;
    $('r').innerHTML = '<b>' + q + (q === 1 ? ' peça' : ' peças') + '</b>, no valor de <b>' + real(t) + '</b>';
    por($('l'), l.map(function (p) { return linhaProduto(p, ac('editarAqui', p.id) + ' id="i-' + esc(p.id) + '" aria-expanded="false"'); }).join('') || vazio('Nenhum produto encontrado.'));
  }
  document.querySelectorAll('[data-s]').forEach(function (b) { b.onclick = function () { semPerder(function () { setor = b.dataset.s; des(); }); }; });
  $('q').oninput = desenharEstoque = des;
  redesenhar = function () { if (!aberto) des(); }; // não apaga o que está sendo escrito
  des();
};
/* Corrigir na própria lista: o produto tocado abre logo abaixo dele. */
var aberto = null, desenharEstoque; // { id, qtd, versao, antes } de quando abriu
function tirarEdicao() {
  if (!aberto) return;
  var e = $('edita'), b = $('i-' + aberto.id);
  if (e) e.remove();
  if (b) b.setAttribute('aria-expanded', 'false');
  aberto = null; $('btMais').hidden = false;
}
function escrito() { return ['pc', 'pd', 'ps', 'pp', 'pq'].map(function (i) { return $(i).value.trim(); }).join('|'); }
function semPerder(f) {
  if (!aberto || escrito() === aberto.antes) return f();
  confirmar('Sair sem salvar?', aberto.novo ? 'O produto novo ainda não foi salvo.' : 'Você mudou ' + bd.achar('Produtos', aberto.id).descricao + ' e ainda não salvou.', 'Sair sem salvar', f);
}
F.editarAqui = function (id) { abrirAqui(id, false); };
/** Produto novo com os dados do outro. O código fica vazio, porque cada produto tem o seu. */
F.duplicar = function (id) { abrirAqui(id, true); };
function abrirAqui(id, novo) {
  semPerder(function () {
    var mesmo = aberto && aberto.id === id && aberto.novo === novo;
    tirarEdicao(); desenharEstoque();
    if (mesmo) return;
    var p = bd.achar('Produtos', id), b = $('i-' + id);
    if (!p || !b) return;
    b.setAttribute('aria-expanded', 'true');
    b.insertAdjacentHTML('afterend', '<div class="edita" id="edita">' + (novo ? '<h2>Produto novo</h2><p>Copiado de ' + esc(p.descricao) + (p.codigo ? ', cód. ' + esc(p.codigo) : '') + '. Mude o que for diferente.</p>' : '<p class="sub">' + datas(p) + '</p>') + '<label for="pq">Quantas tem</label><div class="conta"><button' + ac('mais', -1) + ' aria-label="Tirar uma">−</button><input id="pq" inputmode="numeric" value="' + (novo ? 1 : p.qtd) + '"><button' + ac('mais', 1) + ' aria-label="Pôr mais uma">+</button></div>' +
      (novo ? camposProduto({ codigo: '', descricao: p.descricao, setor: p.setor }, true) + campoPreco(p) : campoPreco(p) + camposProduto(p, true)) + '<div class="linha"><button class="p"' + ac('salvarAqui') + '>' + (novo ? 'Salvar produto novo' : 'Salvar') + '</button>' +
      (novo ? '<button' + ac('duplicar', id) + '>Fechar</button>' : '<button' + ac('editarAqui', id) + '>Fechar</button><button' + ac('duplicar', id) + '>Duplicar</button><button class="leve"' + ac('ir', 'produto', id) + '>Entrada com nota ou desativar</button>') + '</div></div>');
    aberto = { id: id, novo: novo, qtd: p.qtd, versao: p.versao }; aberto.antes = escrito(); $('btMais').hidden = true;
    // Se não couber, sobe até o nome do produto encostar no cabeçalho
    if ($('edita').getBoundingClientRect().bottom > window.innerHeight) window.scrollBy(0, b.getBoundingClientRect().top - document.querySelector('header').offsetHeight - 4);
  });
}
/** Leva a lista até o produto e pisca nele. */
function mostrar(id) {
  var p = bd.achar('Produtos', id);
  if (setor !== 'TODOS' && setor !== p.setor) setor = 'TODOS';
  if (!busca([p], $('q').value, porTexto).length) $('q').value = '';
  desenharEstoque();
  var b = $('i-' + id);
  if (b) { b.scrollIntoView({ block: 'center' }); b.classList.add('novo'); }
}
/** Item que ficou com zero: a pessoa escolhe se ele continua na lista. f recebe true para desativar. */
var aoZerar;
function perguntarZero(p, f) {
  aoZerar = f;
  caixa('<h1>Ficou com zero</h1><p>' + esc(p.descricao) + '</p><p>O que fazer com ele?</p><div class="linha"><button class="p"' + ac('zerou', false) + '>Deixar no estoque com zero</button><button' + ac('zerou', true) + '>Desativar o item</button><button class="leve"' + ac('fechar') + '>Voltar</button></div>');
}
F.zerou = function (desativar) { fechar(); aoZerar(desativar); };
function contarProduto(id, visto, q, desativar, fim) {
  fazer('contarEstoque', { id: id, contado: q, visto: visto }, function () { if (desativar) fazer('ativarProduto', { id: id, ativo: false }, fim); else fim(); });
}
F.acabou = function (id) {
  semPerder(function () {
    var p = bd.achar('Produtos', id);
    perguntarZero(p, function (des) { contarProduto(id, p.qtd, 0, des, function () { desenharEstoque(); aviso(des ? 'Item desativado, com zero.' : 'Ficou no estoque com zero.'); }); });
  });
};
F.venderEste = function (id) {
  semPerder(function () {
    if (!venda) venda = { itens: [], aPrazo: false };
    if (venda.itens.some(function (i) { return i.id === id; })) ir('vender'); else F.porItem(id);
  });
};
F.verProduto = function (id) { semPerder(function () { ir('produto', id); }); };
/* Botão direito do mouse, ou segurar o dedo no Android. No iPhone, as mesmas opções estão ao tocar no produto. */
document.addEventListener('contextmenu', function (e) {
  if ($('opcoes').open) { e.preventDefault(); if (e.target === $('opcoes')) $('opcoes').close(); return; }
  var b = e.target.closest('#l [id^="i-"]');
  if (!b || $('caixa').open) return;
  e.preventDefault();
  var id = b.id.slice(2), p = bd.achar('Produtos', id), m = $('opcoes'), r = b.getBoundingClientRect(), ativo = p.ativo === 'SIM';
  function op(t, f) { return '<button' + f + '>' + t + '</button>'; }
  m.innerHTML = '<p>' + esc(p.descricao) + '</p>' + op('Corrigir', ac('editarAqui', id)) + op('Duplicar', ac('duplicar', id)) + op('Chegou mais deste', ac('verProduto', id)) +
    (ativo && p.qtd > 0 && p.setor !== 'USO DA LOJA' ? op('Vender este', ac('venderEste', id)) : '') + (ativo && p.qtd > 0 ? op('Acabou (colocar zero)', ac('acabou', id)) : '') +
    op(ativo ? 'Desativar' : 'Reativar', ac('ativarProduto', id, !ativo));
  m.showModal();
  var x = e.clientX || r.left + 20, y = e.clientY || r.bottom;
  m.style.left = Math.max(8, Math.min(x, document.documentElement.clientWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, window.innerHeight - m.offsetHeight - 8)) + 'px';
});
/* Folha para anotar à mão: só itens ativos, com uma linha por peça. Usa o setor escolhido na tela. */
F.folha = function () {
  var l = bd.lista('Produtos').filter(function (p) { return p.ativo === 'SIM' && p.qtd > 0; }).sort(nomeOrdem), todos = setor === 'TODOS' || setor === 'DESATIVADOS';
  var g = (todos ? R.SETORES : [setor]).map(function (s) { return { nome: s, itens: l.filter(function (p) { return p.setor === s; }).map(function (p) { return { codigo: p.codigo, descricao: p.descricao, preco: real(p.preco), qtd: p.qtd }; }) }; }).filter(function (x) { return x.itens.length; });
  if (!g.length) return avisoErro('Não há itens ativos com peças neste setor.');
  var nome = 'Estoque ' + (todos ? '' : setor + ' ') + data(hoje()).replace(/\//g, '-') + '.pdf';
  var a = new File([Folha.pdf({ titulo: 'Controle de estoque', data: data(hoje()), grupos: g })], nome, { type: 'application/pdf' });
  function baixar() {
    var u = URL.createObjectURL(a), k = document.createElement('a');
    k.href = u; k.download = nome; document.body.appendChild(k); k.click(); k.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
    aviso('PDF baixado: ' + nome);
  }
  // No celular abre as opções do aparelho: imprimir, salvar ou mandar no WhatsApp
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare && navigator.canShare({ files: [a] }))
    navigator.share({ files: [a], title: nome }).catch(function (e) { if (e.name !== 'AbortError') baixar(); });
  else baixar();
};
F.mais = function (n) { var q = quantos($('pq').value); $('pq').value = Math.max(0, (q >= 0 ? q : 0) + n); };
F.salvarAqui = function () {
  var a = aberto, d = { id: a.id, versao: a.versao }, e = lerProduto(d), q = quantos($('pq').value), p = bd.achar('Produtos', a.id);
  if (e) return avisoErro(e);
  if (!(q >= 0)) return avisoErro('Escreva quantas peças tem.');
  if (a.novo) {
    d = { id: novoId(), qtd: q, nota: '', fornecedor: '', setor: d.setor, descricao: d.descricao, codigo: d.codigo, preco: d.preco };
    var criar = function () { fazer('novoProduto', d, function () { tirarEdicao(); mostrar(d.id); aviso('Produto novo cadastrado.'); }); };
    if (R.texto(d.descricao).toUpperCase() === p.descricao && !R.texto(d.codigo)) return confirmar('Nome igual ao original', 'Você não mudou o nome nem escreveu o código. Salvar assim mesmo?', 'Sim, salvar', criar);
    return criar();
  }
  var mudou = R.texto(d.codigo) !== p.codigo || R.texto(d.descricao).toUpperCase() !== p.descricao || d.setor !== p.setor || cent(d.preco) !== cent(p.preco);
  function fim() {
    tirarEdicao(); desenharEstoque();
    aviso(!mudou && q === a.qtd ? 'Nada mudou.' : 'Salvo.' + (q !== a.qtd ? ' Quantidade de ' + a.qtd + ' para ' + q + '.' : ''));
  }
  function salvar(desativar) {
    function contar() { if (q === a.qtd) fim(); else contarProduto(a.id, a.qtd, q, desativar, fim); }
    if (mudou) fazer('editarProduto', d, contar); else contar();
  }
  if (q === 0 && a.qtd > 0 && p.ativo === 'SIM') perguntarZero(p, salvar); else salvar(false);
};
function camposNota() {
  return '<div class="dupla"><div><label for="nn">Número da nota (se tiver)</label><input id="nn" inputmode="numeric" value="' + esc(nota.nota) + '"></div><div><label for="nf">Fornecedor (se quiser)</label><input id="nf" value="' + esc(nota.fornecedor) + '"></div></div>';
}
function lerNota(d) { nota = { nota: $('nn').value, fornecedor: $('nf').value }; d.nota = nota.nota; d.fornecedor = nota.fornecedor; return d; }

T.chegou = function () {
  return '<h1>Chegou mercadoria</h1>' + camposNota() + '<label for="cc">Código do produto, igual ao da nota</label><input id="cc" autocomplete="off"><div class="linha"><button class="p"' + ac('procurarCodigo') + '>Procurar</button><button' + ac('semCodigo') + '>A nota não tem código</button></div><div id="achou"></div>';
};
T.chegou_ = function () { $('cc').onkeydown = function (e) { if (e.key === 'Enter') F.procurarCodigo(); }; };
F.procurarCodigo = function () {
  var c = R.texto($('cc').value), k = limpo(c).replace(/\s/g, '');
  if (!c) return avisoErro('Escreva o código que está na nota.');
  lerNota({});
  var l = bd.lista('Produtos').filter(function (p) { return limpo(p.codigo).replace(/\s/g, '') === k; });
  if (!l.length) { ir('produtoNovo', c); aviso('Código novo. Complete o cadastro.'); return; }
  $('achou').innerHTML = '<h2>Já existe. É este?</h2>' + l.map(function (p, n) {
    return '<div class="quadro margem"><b>' + esc(p.descricao) + '</b><div class="sub">' + real(p.preco) + ' · tem ' + p.qtd + (p.ativo === 'SIM' ? '' : ' · desativado') + '</div><label for="e' + n + '">Quantas chegaram?</label><input id="e' + n + '" inputmode="numeric"><div class="linha"><button class="p"' + ac('entrada', p.id, 'e' + n, 'chegou') + '>Somar ao estoque</button></div></div>';
  }).join('') + '<button' + ac('ir', 'produtoNovo', c) + '>Não, é outro produto</button>';
};
F.semCodigo = function () { lerNota({}); ir('produtoNovo', ''); };
F.entrada = function (id, campoQtd, volta) {
  var q = quantos($(campoQtd).value);
  if (!(q >= 1)) return avisoErro('Escreva quantas peças chegaram. Exemplo: 3');
  fazer('entrada', lerNota({ id: id, qtd: q }), function () { if (volta) ir(volta); else ir('produto', id); aviso('Entrada salva. Agora tem ' + bd.achar('Produtos', id).qtd + '.'); });
};

function campoPreco(p) { return '<label for="pp">Preço</label><input id="pp" inputmode="numeric" data-real placeholder="R$ 0,00" value="' + (p.id ? real(p.preco) : '') + '">'; }
function camposProduto(p, semPreco) {
  return '<label for="pc">Código da nota (se tiver)</label><input id="pc" value="' + esc(p.codigo) + '"><label for="pd">Nome do produto</label><input id="pd" value="' + esc(p.descricao) + '">' +
    '<label for="ps">Setor</label><select id="ps"><option value="">Escolha…</option>' + R.SETORES.map(function (s) { return '<option' + (s === p.setor ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select>' + (semPreco ? '' : campoPreco(p));
}
function lerProduto(d) {
  d.setor = $('ps').value; d.descricao = $('pd').value; d.codigo = $('pc').value; d.preco = valor($('pp').value);
  if (!R.texto(d.descricao)) return 'Escreva o nome do produto.';
  if (!d.setor) return 'Escolha o setor.';
  if (!(d.preco >= 0)) return 'Escreva o preço. Exemplo: 350,00';
  return '';
}
T.produtoNovo = function (codigo) {
  return '<h1>Produto novo</h1>' + camposProduto({ codigo: codigo, descricao: '', setor: '' }) + '<label for="pq">Quantas chegaram?</label><input id="pq" inputmode="numeric">' + camposNota() +
    '<div class="linha"><button class="p"' + ac('salvarNovo') + '>Salvar</button><button' + ac('voltar') + '>Voltar</button></div>';
};
F.salvarNovo = function () {
  var d = lerNota({ id: novoId(), qtd: quantos($('pq').value) }), e = lerProduto(d);
  if (e) return avisoErro(e);
  if (!(d.qtd >= 0)) return avisoErro('Escreva quantas peças chegaram.');
  fazer('novoProduto', d, function () {
    if (caminho.some(function (p, i) { return p && i < pos && p.nome === 'chegou'; })) ir('chegou'); else { ir('estoque'); mostrar(d.id); }
    aviso('Produto cadastrado.');
  });
};
T.produto = function (id) {
  var p = bd.achar('Produtos', id);
  if (!p) return '<h1>Produto não encontrado</h1>';
  var m = bd.lista('Movimentos').filter(function (x) { return x.produtoId === id && x.tipo === 'ENTRADA'; }).slice(-5).reverse();
  return '<h1>' + esc(p.descricao) + '</h1><p class="sub">' + datas(p) + '</p><div class="quadro"><div>Tem no estoque</div><div class="grande">' + p.qtd + '</div>' + camposNota() + '<label for="ch">Chegou mercadoria? Quantas?</label><input id="ch" inputmode="numeric"><div class="linha"><button class="p"' + ac('entrada', id, 'ch', '') + '>Somar ao estoque</button></div></div>' +
    (m.length ? '<h2>Últimas entradas</h2><div class="lista">' + m.map(function (x) { return '<div class="item"><div>' + data(x.data) + '<div class="sub">' + esc([x.nota && 'Nota ' + x.nota, x.fornecedor].filter(Boolean).join(' · ') || 'Sem nota') + (x.usuario ? '<br>Lançado' + quem(x.usuario) : '') + '</div></div><div class="dir qtd">+' + x.qtd + '</div></div>'; }).join('') + '</div>' : '') +
    '<h2>Contou e está diferente?</h2><label for="pq">Quantas tem de verdade?</label><input id="pq" inputmode="numeric"><div class="linha"><button' + ac('contar', id, p.qtd) + '>Corrigir quantidade</button></div>' +
    '<h2>Corrigir o cadastro</h2>' + camposProduto(p) + '<div class="linha"><button' + ac('editarProduto', id, p.versao) + '>Salvar cadastro</button><button' + ac('ativarProduto', id, p.ativo !== 'SIM') + '>' + (p.ativo === 'SIM' ? 'Desativar produto' : 'Reativar produto') + '</button></div>';
};
F.contar = function (id, visto) {
  var q = quantos($('pq').value);
  if (!(q >= 0)) return avisoErro('Escreva quantas peças tem de verdade.');
  if (q === visto) return aviso('A quantidade já é essa.');
  if (q === 0 && bd.achar('Produtos', id).ativo === 'SIM') return perguntarZero(bd.achar('Produtos', id), function (des) { contarProduto(id, visto, 0, des, function () { ir('produto', id); aviso(des ? 'Item desativado, com zero.' : 'Ficou no estoque com zero.'); }); });
  confirmar('Corrigir quantidade?', bd.achar('Produtos', id).descricao + '\nDe ' + visto + ' para ' + q, 'Sim, corrigir', function () {
    fazer('contarEstoque', { id: id, contado: q, visto: visto }, function () { ir('produto', id); aviso('Quantidade corrigida.'); });
  });
};
F.editarProduto = function (id, versao) {
  var d = { id: id, versao: versao }, e = lerProduto(d);
  if (e) return avisoErro(e);
  fazer('editarProduto', d, function () { ir('produto', id); aviso('Cadastro salvo.'); });
};
F.ativarProduto = function (id, ativo) {
  function vai() { fazer('ativarProduto', { id: id, ativo: ativo }, function () { if (caminho[pos].nome === 'estoque') desenharEstoque(); else ir('produto', id); aviso(ativo ? 'Produto reativado.' : 'Produto desativado.'); }); }
  function pergunta() { if (ativo) vai(); else confirmar('Desativar produto?', bd.achar('Produtos', id).descricao + '\nEle some das vendas, mas o histórico continua guardado.', 'Sim, desativar', vai); }
  if (caminho[pos].nome === 'estoque') semPerder(pergunta); else pergunta();
};

/* ---- conferir ---- */
var NOMES = { vender: 'Venda', receber: 'Pagamento recebido', dividaAntiga: 'Dívida antiga', entrada: 'Entrada de mercadoria', novoProduto: 'Produto novo', editarProduto: 'Mudança no cadastro do produto', contarEstoque: 'Contagem de estoque', ativarProduto: 'Ativar ou desativar produto', novoCliente: 'Cliente novo', editarCliente: 'Mudança no cadastro do cliente', ativarCliente: 'Ativar ou desativar cliente', desfazerPagamento: 'Desfazer pagamento', cancelarVenda: 'Cancelar venda' };
function nomeDe(tab, id) { var o = id && bd.achar(tab, id); return o ? o.nome || o.descricao : ''; }
function detalhe(c) {
  var d; try { d = JSON.parse(c.dados); } catch (e) { return ''; }
  var cli = nomeDe('Clientes', d.clienteId) || d.cliente && d.cliente.nome || '', l = [];
  if (d.itens) d.itens.forEach(function (i) { l.push(i.qtd + 'x ' + nomeDe('Produtos', i.id) + ', ' + real(i.preco)); });
  if (cli) l.push('Cliente: ' + cli);
  if (d.valor) l.push('Valor: ' + real(d.valor));
  if (d.total) l.push('Total: ' + real(d.total));
  if (!l.length) l.push(nomeDe('Produtos', d.id) || nomeDe('Clientes', d.id) || d.nome || d.descricao || '');
  if (d.contado !== undefined) l.push('De ' + d.visto + ' para ' + d.contado);
  else if (d.qtd !== undefined) l.push('Quantidade: ' + d.qtd);
  return l.join('\n');
}
function cadastro(o) {
  return esc(o.setor !== undefined ? [o.codigo && 'Cód. ' + o.codigo, o.descricao, o.setor, real(o.preco)].filter(Boolean).join(' · ') : [o.nome, o.telefone, o.obs].filter(Boolean).join(' · '));
}
T.conferir = function () {
  return '<h1>Conferir</h1><p>Estes lançamentos não entraram porque os dados mudaram antes.</p>' + (base.Conferir.map(function (c) {
    var h = '<div class="quadro margem"><b>' + esc(NOMES[c.acao] || c.acao) + '</b><div class="sub">' + data(c.data) + ' · ' + esc(c.usuario) + '</div>', tab = c.acao === 'editarProduto' ? 'Produtos' : 'Clientes', d, atual;
    if (c.conflito) { d = JSON.parse(c.dados); atual = bd.achar(tab, d.id); }
    if (atual) return h + '<p>Duas pessoas mudaram este cadastro. Qual fica?</p><p><b>Como está agora:</b><br>' + cadastro(atual) + '</p><p><b>A outra mudança:</b><br>' + cadastro(d) + '</p><div class="linha"><button' + ac('resolver', c.id, 'DESCARTAR') + '>Deixar como está</button><button' + ac('resolver', c.id, 'TENTAR') + '>Usar a outra</button></div></div>';
    return h + '<p>' + esc(detalhe(c)).replace(/\n/g, '<br>') + '</p><p class="atraso">' + esc(c.motivo) + '</p><div class="linha"><button class="p"' + ac('resolver', c.id, 'TENTAR') + '>Tentar de novo</button><button' + ac('descartar', c.id) + '>Descartar</button></div></div>';
  }).join('') || '<div class="lista">' + vazio('Nada para conferir.') + '</div>');
};
T.conferir_ = function () { redesenhar = function () { por($('tela'), T.conferir()); }; };
F.resolver = function (id, modo) { direto('resolver', { id: id, modo: modo }, function () { ir('conferir'); aviso(modo === 'TENTAR' ? 'Lançamento salvo.' : 'Pronto.'); }); };
F.descartar = function (id) { confirmar('Descartar este lançamento?', 'Ele não vai entrar no estoque nem nas dívidas. Continua anotado na planilha.', 'Sim, descartar', function () { F.resolver(id, 'DESCARTAR'); }); };

/* ---- administrador ---- */
T.usuarios = function () {
  return '<h1>Usuários</h1><div class="lista">' + (base.Usuarios || []).map(function (u) { return '<button class="item"' + ac('ir', 'usuario', u.id) + '><div><b>' + esc(u.nome) + '</b><div class="sub">' + esc(u.id) + '</div></div><div class="dir">' + (u.perfil === 'ADMIN' ? 'Administrador' : 'Dono') + (u.ativo === 'SIM' ? '' : '<div class="atraso">Desativado</div>') + '</div></button>'; }).join('') + '</div><div class="linha"><button class="p"' + ac('ir', 'usuario') + '>Novo usuário</button></div>';
};
T.usuario = function (id) {
  var u = (base.Usuarios || []).filter(function (x) { return x.id === id; })[0] || { id: '', nome: '', perfil: 'DONO', ativo: 'SIM' };
  function op(v, t, s) { return '<option value="' + v + '"' + (v === s ? ' selected' : '') + '>' + t + '</option>'; }
  return '<h1>' + (id ? esc(u.nome) : 'Novo usuário') + '</h1><label for="ue">E-mail da conta Google</label><input id="ue" type="email" autocapitalize="none" value="' + esc(u.id) + '"' + (id ? ' readonly' : '') + '><label for="un">Nome</label><input id="un" value="' + esc(u.nome) + '">' +
    '<label for="up">Perfil</label><select id="up">' + op('DONO', 'Dono', u.perfil) + op('ADMIN', 'Administrador', u.perfil) + '</select><label for="ua">Pode entrar?</label><select id="ua">' + op('SIM', 'Sim', u.ativo) + op('NÃO', 'Não', u.ativo) + '</select>' +
    '<div class="linha"><button class="p"' + ac('salvarUsuario') + '>Salvar</button>' + (id ? '<button' + ac('encerrar', id) + '>Encerrar em todos os aparelhos</button>' : '') + '<button' + ac('ir', 'usuarios') + '>Voltar</button></div>';
};
F.salvarUsuario = function () { direto('salvarUsuario', { dados: { email: $('ue').value, nome: $('un').value, perfil: $('up').value, ativo: $('ua').value === 'SIM' } }, function () { ir('usuarios'); aviso('Usuário salvo.'); }); };
F.encerrar = function (email) { confirmar('Encerrar em todos os aparelhos?', email + ' vai precisar entrar de novo.', 'Sim, encerrar', function () { direto('encerrarAcessos', { email: email }, function () { aviso('Acessos encerrados.'); }); }); };
var registros = null;
F.historico = function () { ir('historico'); };
T.historico_ = function () {
  redesenhar = function () { por($('tela'), T.historico()); };
  var minha = redesenhar;
  direto('historico', {}, function (r) { registros = r.itens; if (redesenhar === minha) atualizarTela(); }, function () {});
};
T.historico = function () {
  var l = registros;
  if (!l) return '<h1>Histórico</h1><div class="lista">' + vazio('Carregando…') + '</div>';
  return '<h1>Histórico</h1><p class="sub">Últimos 200 registros. O resto está na planilha.</p><div class="lista">' + l.map(function (h) { return '<div class="item"><div>' + esc(h.resumo || h.acao) + '<div class="sub">' + esc(new Date(h.quando).toLocaleString('pt-BR')) + ' · ' + esc(h.usuario) + '</div></div></div>'; }).join('') + '</div>';
};
T.importar = function () { return '<h1>Importar produtos</h1><p>Escolha o arquivo estoque-inicial.json. Produto que já existe não entra de novo.</p><input type="file" id="arq" accept=".json" aria-label="Arquivo"><div class="linha"><button class="p"' + ac('importar') + '>Importar</button></div>'; };
F.importar = function () {
  var a = $('arq').files[0];
  if (!a) return avisoErro('Escolha o arquivo.');
  a.text().then(function (t) {
    var d; try { d = JSON.parse(t); } catch (e) { return avisoErro('Este arquivo não é o certo.'); }
    direto('importar', { produtos: d.produtos }, function (r) { ir('estoque'); aviso(r.novos + ' produtos importados. ' + r.repetidos + ' já existiam.'); });
  });
};

/* ================= versão nova ================= */
var novaVersao = null, registro = null;
function faixaVersao() { return '<div class="faixa"><b>Tem uma versão nova do app</b><button class="p"' + ac('atualizar') + '>Atualizar agora</button></div>'; }
function temNova(w) { novaVersao = w; if (redesenhar && sessao && bd) atualizarTela(); aviso('Tem uma versão nova do app. Toque em Menu.'); }
F.atualizar = function () { ocupado('Atualizando…'); novaVersao.postMessage('atualizar'); };
F.procurarVersao = function () {
  if (!registro) return aviso('Este é o app mais novo.');
  registro.update().then(function () { setTimeout(function () { if (novaVersao) ir('menu'); else aviso('Você já está na versão mais nova.'); }, 1500); }, function () { aviso('Precisa de internet para procurar.'); });
};
if ('serviceWorker' in navigator && !window.CONFIG.PREFIXO) {
  var tinha = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', function () { if (tinha) location.reload(); tinha = true; });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (g) {
    registro = g;
    if (g.waiting) temNova(g.waiting);
    g.addEventListener('updatefound', function () {
      var w = g.installing;
      w.addEventListener('statechange', function () { if (w.state === 'installed' && navigator.serviceWorker.controller) temNova(w); });
    });
  }).catch(function () {});
}

/* ================= começar ================= */
function voltou() { if (document.visibilityState === 'visible') { sincronizar(); if (registro) registro.update().catch(function () {}); } }
document.addEventListener('visibilitychange', voltou);
window.addEventListener('online', sincronizar);
window.addEventListener('offline', function () { situacao = 'rede'; pintar(); });
// Outra aba do mesmo aparelho mudou os dados
window.addEventListener('storage', function (e) {
  if (!e.key || e.key.indexOf(P) !== 0) return;
  if (e.key === P + 'sessao') return location.reload();
  base = ler('base', base); recalcular(); pintar(); atualizarTela();
});
setInterval(function () { if (document.visibilityState === 'visible') sincronizar(); }, 120000);

if (sessao && base) { recalcular(); ir('inicio'); sincronizar(); }
else telaEntrar();
pintar();
})();
