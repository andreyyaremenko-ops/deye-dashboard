# SunHunter TV для LG webOS

Обгортка над екраном ТБ для телевізорів LG (webOS 3.x+): `/tv` на весь екран у фреймі, пара за кодом і токен — як у
браузері. «Назад» виходить лише з другого натискання, після обриву мережі й повернення з фону сторінка
перезавантажується. Фрейм зветься `sunhunter-webos`, тож сторінка знає, що вона в застосунку, і не рекламує
Android-застосунок. Нативного мосту для радіо (як AVPlay у Tizen чи ExoPlayer в Android) тут поки немає: радіо грає
`<audio>` сторінки. Чи грає конкретний LG відеофон і радіо разом, треба перевірити на місці.

Старі webOS (3.x — Chromium 38, без модулів) тягнуть legacy-збірку `apps/tv`, як і старі Tizen.

## Збирання і встановлення

CLI — `@webos-tools/cli` (npm, команди `ares-*`):

```
npm i -g @webos-tools/cli
ares-package apps/webos/src -o /tmp               # -> /tmp/men.sunhunter.tv_1.0.0_all.ipk
ares-setup-device -a lgtv -i "host=<ip-тб>" -i "port=9922" -i "username=prisoner"
ares-novacom -d lgtv --getkey                     # passphrase — з застосунку Developer Mode на ТБ
ares-install -d lgtv /tmp/men.sunhunter.tv_1.0.0_all.ipk
ares-launch -d lgtv men.sunhunter.tv
```

## Режим розробника на ТБ

LG Content Store → застосунок **Developer Mode** → вхід акаунтом LG Developer (developer.lge.com, безкоштовно) →
Dev Mode Status **On** (ТБ перезавантажиться) → Key Server **On**. У застосунку видно IP і passphrase. Перевірка:
відкритий порт 9922 на ТБ.

Сесія режиму розробника живе 50 годин; кнопка Extend у застосунку Developer Mode продовжує її. Коли сесія спливає,
встановлені в режимі розробника застосунки видаляються — для постійної роботи в закладі потрібна публікація в LG
Content Store (LG Seller Lounge).
