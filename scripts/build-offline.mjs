// Cache only the files needed to reopen the journal. Account requests stay network-only.
import { readdir, writeFile } from 'node:fs/promises'
const output = process.env.GREENRED_QA === '1' ? 'dist-test' : 'dist'
const assets = (await readdir(`${output}/assets`)).map(name => '/assets/' + name)
const files = ['/index.html', '/greenred-mark.svg', ...assets,
  ...(await readdir(`${output}/fonts`)).map(name => '/fonts/' + name)]
await writeFile(`${output}/sw.js`, `
const files = ${JSON.stringify(files)}
const cacheName = 'greenred-shell-' + ${JSON.stringify(assets.join(','))}
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)))
})
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names.filter(name =>
    name.startsWith('greenred-shell-') && name !== cacheName).map(name => caches.delete(name)))).then(() => self.clients.claim()))
})
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.open(cacheName).then(cache => cache.match('/index.html'))))
  } else if (files.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(url.pathname, { ignoreVary: true })).then(hit => hit || fetch(event.request)))
  }
})
`)
