// Обгортка над екраном ТБ для LG webOS (3.x+): сторінка /tv у фреймі на весь екран.
// Пара за кодом і токен — як у браузері: /tv -> /s/<token>, токен у localStorage домену tv.sun-hunter.men.
// Радіо грає сама сторінка (<audio>), нативного плеєра тут немає: чи тягне конкретний ТБ відеофон і радіо разом —
// перевіряти на місці.
var TV_URL = 'https://tv.sun-hunter.men/tv';
var TV_ORIGINS = ['https://tv.sun-hunter.men', 'http://tv.sun-hunter.men'];
var frame = document.getElementById('tv');
var hint = document.getElementById('hint');

// Ім'я фрейму задане в index.html атрибутом: на webOS присвоєне тут frame.name до сторінки не доходить.
// За цим ім'ям сторінка знає, що вона в застосунку (кнопки пульта, без посилання на Android-застосунок)

function load() { frame.src = TV_URL + '?_=' + Date.now(); frame.focus(); }   // свіжий параметр — щоб src справді змінився

// Мережа зникла й повернулась — перезавантажуємо сторінку, як Android-обгортка.
var wasOffline = false;
window.addEventListener('offline', function () { wasOffline = true; });
window.addEventListener('online', function () { if (wasOffline) { wasOffline = false; setTimeout(load, 3000); } });

// «Назад» (461; приходить, бо disableBackHistoryAPI в appinfo.json) виходить лише з другого натискання за 3 с.
// Поки фокус у сторінці (зазвичай так), кнопку ловить вона і шле сюди {cmd:"back"} (apps/tv/src/native.ts).
var backAt = 0, hintTimer = 0;
function back() {
  var now = Date.now();
  if (now - backAt < 3000) { window.close(); return; }
  backAt = now;
  hint.style.display = 'block';
  clearTimeout(hintTimer);
  hintTimer = setTimeout(function () { hint.style.display = 'none'; }, 3000);
}

// Стрілки ←/→ і CH+/CH− (webOS: PageUp/PageDown) гортають сцени; якщо фокус тут, а не в сторінці — передаємо їй.
var SCENE_KEYS = { 39: 1, 33: 1, 37: -1, 34: -1 };
document.addEventListener('keydown', function (e) {
  if (e.keyCode === 461) { e.preventDefault(); back(); return; }
  var dir = SCENE_KEYS[e.keyCode];
  if (dir && frame.contentWindow) { e.preventDefault(); frame.contentWindow.postMessage({ sunhunter: 1, cmd: 'scene', dir: dir }, '*'); }
});

window.addEventListener('message', function (e) {
  if (e.source !== frame.contentWindow || TV_ORIGINS.indexOf(e.origin) < 0) return;
  if (e.data && e.data.sunhunter === 1 && e.data.cmd === 'back') back();
});

// Повернення з фону (Home) чи повторний запуск з лаунчера — свіжа сторінка.
var hiddenAt = 0;
document.addEventListener('visibilitychange', function () {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt) { hiddenAt = 0; load(); }
});
document.addEventListener('webOSRelaunch', load);

load();
