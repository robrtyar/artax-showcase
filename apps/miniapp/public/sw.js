// Служебный файл установленного приложения ARTAX.
//
// Ничего не кэширует намеренно: деньги и баланс всегда должны быть
// свежими, а новая версия приложения — доходить сразу после выкладки.
// Браузеру он нужен только затем, чтобы считать сайт приложением.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {
  // Запросы идут в сеть как обычно.
});
