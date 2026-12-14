self.addEventListener('install',function(){self.skipWaiting()});
self.addEventListener('activate',function(e){e.waitUntil(self.clients.claim())});
self.addEventListener('fetch',function(){});
self.addEventListener('push',function(e){var d={};try{d=e.data.json()}catch(x){}
 e.waitUntil(self.registration.showNotification(d.title||'CoinWave price alert',{body:d.body||'',icon:'/assets/app-192.png',tag:d.title||'cw',vibrate:[200,100,200]}))});
self.addEventListener('notificationclick',function(e){e.notification.close();e.waitUntil(self.clients.matchAll({type:'window'}).then(function(list){return list.length?list[0].focus():self.clients.openWindow('/trade')}))});
