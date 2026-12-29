/* Guarda o app no aparelho para abrir sem internet. Dados da loja NÃO passam por aqui. */
importScripts('versao.js');
var CACHE = 'lojas-vitoria-' + self.VERSAO;
var ARQUIVOS = ['./', 'index.html', 'estilo.css', 'versao.js', 'config.js', 'regras.js', 'folha.js', 'app.js', 'manifest.webmanifest', 'logo.svg', 'icone-180.png', 'icone-192.png', 'icone-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(ARQUIVOS.map(function (a) { return new Request(a, { cache: 'reload' }); }));
  }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (l) {
    return Promise.all(l.filter(function (n) { return n.indexOf('lojas-vitoria-') === 0 && n !== CACHE; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('message', function (e) { if (e.data === 'atualizar') self.skipWaiting(); });
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  if (/\.mp4$/.test(new URL(e.request.url).pathname)) return; // vídeos de ajuda: só com internet, para não encher o aparelho
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(e.request, { ignoreSearch: true }).then(function (r) { return r || fetch(e.request); });
  }));
});
