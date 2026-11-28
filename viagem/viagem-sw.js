/* Descrição geral: disponibiliza a página e os módulos da viagem para consulta offline.
 * Data de criação: 28/11/2026. Versão: 2.0.0. Copyright: Clayton Silva. */
'use strict';
const CACHE='viagem-fase2-2.0.0';
const FILES=['Planejamento_Geral_Viagem.html'];
const PATHS=new Set(FILES.map(f=>new URL(f,self.registration.scope).pathname));
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES.map(f=>new Request(new URL(f,self.registration.scope),{cache:'reload'}))))));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('viagem-fase2-')&&key!==CACHE)await caches.delete(key);await self.clients.claim()})()));
// Apenas os arquivos desta aplicação são interceptados; outras páginas do site não são alteradas.
self.addEventListener('fetch',event=>{const url=new URL(event.request.url);if(event.request.method!=='GET'||url.origin!==self.location.origin||!PATHS.has(url.pathname))return;event.respondWith((async()=>{const cache=await caches.open(CACHE);try{const response=await fetch(event.request);if(response.ok){await cache.put(event.request,response.clone());return response}}catch(_){}const cached=await cache.match(event.request,{ignoreSearch:true});return cached||new Response('Abra esta página com internet uma vez para preparar o uso offline.',{status:503,headers:{'Content-Type':'text/plain;charset=utf-8'}})})())});
