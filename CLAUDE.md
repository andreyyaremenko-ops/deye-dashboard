# deye-dashboard

SaaS: пристрій на ESP читає інвертор Deye через Solarman-стік і шле сирі регістри
в MQTT; сервер парсить, зберігає в Timescale і рендерить екран для смарт-ТБ
(відеофон + віджети). Повна специфікація: `docs/SPEC.md`. План етапу 1 і
схема БД: `docs/STAGE1.md`. Відкритий протокол (стік напряму, MQTT-контракт, OTA,
карти): `docs/PROTOCOL.md`.

## Прийняті рішення по стеку (2026-09-12)

Сервер 2 vCPU / 2 GB RAM, тому (так планувалось; зараз прод — 12 ядер / 8 GB, 2026-11-14, але рішення лишаються в силі):
- Auth: **Better Auth** у процесі API (не Keycloak).
- MQTT: **Mosquitto + mosquitto-go-auth** (HTTP auth/ACL до API); EMQX пізніше.
- Кабінет: **Vite + React SPA**; екран ТБ: **Vite + Preact**, окремий бандл.
- Проксі/TLS: **Caddy**. Медіа: диск сервера через Caddy file_server.
- API: Fastify 5, Drizzle ORM, postgres-js, zod 4. Node 24+, TS без збірки
  (`--experimental-strip-types`, тому в TS тільки erasable-синтаксис, імпорти з `.ts`).
- Прошивка: PlatformIO, env `d1_mini` (ESP8266, перевірено) і `esp32dev`.
- Основний шлях даних: стік у режимі TCP-Client → `apps/api/src/solarman/` (порт 10000);
  плата — запасний шлях.
- Anenji (2026-10-06): це перемаркований SRNE, тому інвертор говорить Modbus RTU за відкритою
  специфікацією SRNE V1.7, а логер — прозорий мост RS485↔TCP, не Solarman-стік. Приймач —
  `apps/api/src/anenji/` на порту 8899 (`ANENJI_PORT`), майстром у лінії стає сервер. Обгортка
  вгадується на першому читанні (голий RTU чи Solarman V5), ідентичність пристрою — серійник
  інвертора з 0x0035 (claim-код = останні 10 символів без дефіса), карту `anenji-srne` ставить
  сам драйвер, бо регістра типу пристрою в SRNE немає. Деталі й примхи прошивок — `docs/PROTOCOL.md` §2.
  Обгортка вгадується в порядку mtcp → rtu → v5: шлюз Modbus TCP рве зʼєднання на голому RTU,
  а прозорий мост на зайвий MBAP лише пересилає його в лінію, де інвертор відкидає кадр по CRC.
- Готові метрики по UDP (2026-10-09): `apps/api/src/udpjson/` на порту 8899/udp — ESP32 біля
  інвертора сам його читає і шле JSON (`{"device":"<mac>","load_w":…,"bat_a":…}`) раз на 10 с.
  Карти регістрів тут немає: розбір і мапінг назв у `udpjson/payload.ts`, збереження — спільний
  `handleMetrics` в `mqtt/ingest.ts`. Знак струму батареї в тій прошивці протилежний нашому
  (там мінус = розряд), тому перевертається. Лічильники кВт·г пристрій шле вже в наших назвах
  (`pv_day_kwh`…, шаблон у `payload.ts`), вони йдуть як є. Ідентичність: MAC (код = останні 8), або серійник
  (код = сам серійник, цифровий доповнюється до 12 як `stickDeviceId`); id, що вже належить стіку, UDP не пише.
  Партнерам — токен у пакеті (`UDPJSON_TOKENS`, поле `token`): без привʼязки до IP, пристрій стає `fw=json+token`
  і далі без токена не приймається; хибний токен відкидає пакет. UDP не автентифікується: пакет ≤1 КБ, ліміт частоти і привʼязка до
  IP (перший пакет закріплює адресу, чужа не приймається, доки пристрій не замовкне на 10 хв).
  Формат і поля — `docs/PROTOCOL.md` §3.
- Felicity (2026-12-19): модуль IOTH2407 — MQTT 3.1.1 поверх TLS, сертифікат не перевіряє. Переводиться на нас з локальної
  мережі: `traceCMD::set srv <IP> 18883` на TCP 53970 і знеструмити модуль. Приймач `apps/api/src/felicity/` (порт 18883,
  8883 зайнятий Mosquitto; самопідписаний RSA при старті — тому `openssl` в образі API) ретранслює сесію в хмару Felicity
  (FSolar працює) і раз на 10 с шле в `read/<SN>` запит `operation:6` — модуль відповідає `iot` за 2–3 с (сам — лише раз на 5 хв).
  Без хмари сервер сам відповідає як брокер. Пристрій `hw=felicity`, код — останні 10 цифр серійника модуля. Протокол —
  `docs/PROTOCOL.md` §8. ACin[3] = [обхід, зарядне] — мережа = сума (звірено при заряді без навантаження); PV і Energy ще не звірені.
  Клієнтам — одноразова команда PowerShell із кабінету (`felicity/enroll.ts`, таблиця `enroll_tokens`): сама знаходить модуль,
  привʼязує його токеном і робить `set srv` на `FELICITY_PUBLIC_HOST` (у compose — `LIVE_PUBLIC_IP`); консоль модуля сервер не бачить.
- Розумні розетки (2026-12-19): Tuya / Smart Life лише через хмару (сервер не бачить локальну мережу закладу). Проєкт «Smart Home»
  на platform.tuya.com з привʼязаним акаунтом; Access ID/Secret і дата-центр — на організацію (`tuya_accounts`, як ключ NVR,
  «Налаштування → Розумні розетки»). Клієнт без SDK `apps/api/src/tuya/client.ts` (підпис HMAC-SHA256 без nonce, як tinytuya;
  список — `/v1.0/iot-01/associated-users/devices`, команда — `iot-03/devices/<id>/commands`). Сценарії `power_scenarios`
  (2026-12-19, замінили правила 0024): усі умови разом — мережа є/немає (та сама `gridDown`, що на ТБ), заряд/сонце/споживання
  більше-менше (гістерезис 5 % / 10 % не менше 100 Вт), час за Києвом з днями тижня (через північ — день початку), тривога
  області чи громади (`feeds.alertFor`) — довше за delayS -> увімкнути чи вимкнути кілька розеток; минули -> зворотна дія (revert).
  Схема умов — `@deye/shared` power.ts, рішення — чиста `power/engine.ts`, такт раз на 10 с у процесі API (`runPowerScenarios`),
  стан idle/active у БД. Умова без даних (телеметрія > 2 хв, тривога невідома) нічого не перемикає; одна точно хибна — деактивує.
  Умова `plug` — потужність самої розетки: масштаб (`cur_power` 0.1 чи 0.01 Вт) лише зі `specification` пристрою, без неї виміру немає;
  опитування — один список на акаунт раз на 2 хв (квота Tuya), частіше лише поки сценарій підтверджує зміну; та сама розетка в
  умові й у дії разом зі зворотною дією заборонена (`selfLoop`). `add_ele` — приріст, а не лічильник, не використовується.
  Інвертор потрібен лише енергетичним умовам. Невдала команда — повтор раз на хвилину. Лише адмін організації.
- Голосовий асистент на LiveKit (2026-12-19): рецепція/консультації. Віджет `assistant` (`apps/tv/src/assistant.tsx`) показує QR ->
  `/t/<квиток>` (`apps/web/src/pages/VoiceTalk.tsx`, без логіну) -> кімната LiveKit (сервер 1.14 у compose; сигналінг
  `wss://<домен>/livekit` через Caddy, медіа 7882/udp і 7881/tcp, IP — `LIVE_PUBLIC_IP`) -> агент `apps/assistant` (LiveKit Agents,
  realtime-модель OpenAI або xAI «голос у голос»). Старий віджет `avatar` (UE5, ноут) — окремий, його не чіпали.
  Кабінет «Асистент»: ключі (`ai_keys`, на організацію, перевіряються при збереженні, назад не віддаються), промпт, тули, голос, ліміти
  (`assistants.config`, схема `@deye/shared/assistant`). Агент бере промпт і ключ у `/internal/assistant/sessions/<sid>` (docker-мережа +
  Bearer = `LIVEKIT_API_SECRET`), у кімнату вони не потрапляють. Тули виконує API: вбудовані (меню, світло, тривога, Telegram персоналу) і свої HTTP
  (`assistant/tools.ts`: лише https на публічну адресу, перевірка IP у `lookup` зʼєднання, без редиректів). Кімнату з агентом створює сервер
  (`openRoom`), а не токен гостя: ТБ заходить раніше. Квитки й розмови — у памʼяті API (`assistant/hub.ts`), у БД лише тривалість. Голос грає ТБ,
  якщо звук на ньому дозволено (атрибут `sound=1`), інакше телефон; поки говорить ТБ, мікрофон мовчить, перебити — кнопкою. Слова гостя
  на ТБ не показуються (екран публічний). Сцена розмови: поки вона йде, ротація
  стоїть (`useActiveScene(…, hold)`), а слоти дає `talkLayout` (shared): асистент на весь екран (`takeover: false` — сцена не міняється), з
  показом — праворуч. Тул `show_on_screen` виводить віджети сцен цього екрана (`assistantShowables`; з вимкнених сцен — лише з `props.agentName`,
  камери `<віджет>#<номер>`), по WS ідуть тільки id. Віджет асистента тримає свій id, щоб не перемонтуватись і не рвати кімнату. Вартість: агент шле накопичені токени на
  `/internal/…/<sid>/usage` (і хвилину після кінця), ціни — `ASSISTANT_PRICING` у shared (оновлювати руками), сума в `assistant_sessions.cost_micros`. `singlePeerConnection: false` обовʼязково: в одному
  зʼєднанні Firefox і сервер 1.14 не домовляються (NEGOTIATE_FAILED по колу). Клієнт LiveKit на ТБ — окремий UMD-файл, а не import (інакше поліфіли в legacy-збірку).
- Зовнішні стрічки (`apps/api/src/feeds/`): погода — Open-Meteo без ключа; тривоги —
  офіційний api.ukrainealarm.com (`ALERTS_API_KEY`): підписка на вебхук
  `/api/webhooks/ukrainealarm/<sha256(ключ)>`, повна синхронізація раз на 30 хв; API
  віддає 401 на щільні серії запитів з одним ключем (навіть curl з сервера), тому запити
  рознесені в часі. З 2026 тривоги оголошують по районах з рівнем (Yellow дрони / Red
  ракети): події вебхука приходять з regionId району чи громади, область активна, поки
  активний хоч один її район. Мапа regionId→область: `GET /api/v3/regions`, кеш у Redis
  `feed:regions` на 7 днів, плюс довчання з вкладених тривог у `/api/v3/alerts`. Без
  ключа — дзеркало ubilling.net.ua (`ALERTS_URL`, `off` вимикає). Тривога по громаді (2026-12-03): `location.regionId`/`regionName`
  (громада чи район, вибір у кабінеті з `GET /api/alert-regions?oblast=`, дерево — вбудований дамп `ukrainealarm-regions.json`);
  `regionState` бере з тривог області лише оголошені на громаду, її район чи всю область. ubilling знає лише області. Кеш у Redis `feed:*`,
  WS-повідомлення `feed`. Місячна статистика — `device_counters` (база лічильників на
  початок місяця); працює й для організацій без історії. Тарифи (2026-09-18): Free = увесь
  функціонал на 1 екран + 1 логер з брендингом, Pro = на 5/5 без брендингу, Max 50/50;
  ліміти в `plans.limits` (seed), перевірки в createScreen/claimDevice/historyWindow.
- AI-меню (2026-09-21): меню закладу — дані в БД (`menus/menu_sections/menu_items/dish_images`),
  а не текст у віджеті. Фото паперового меню -> `POST /menus/import` -> черга `ai_jobs`
  (той самий патерн, що `transcode_jobs`) -> vision-модель -> чернетка з `confidence`,
  власник перевіряє і публікує. Фото страв генеруються в стилі закладу (`menu_styles`,
  промпт завжди з «no text, no letters»), 3–4 варіанти на страву, можна завантажити своє.
  Провайдери в `apps/worker/src/ai/` (інтерфейси `VisionProvider`/`ImageProvider`): розпізнавання —
  xAI (`XAI_API_KEY`); фото страв — xAI або OpenAI GPT Image (`OPENAI_API_KEY`), провайдер/модель/якість
  обирає заклад у стилі (`menu_styles.image_*`, каталог `IMAGE_PROVIDERS` у shared) і фіксуються в
  payload задачі. OpenAI вміє справжнє прозоре тло -> webp з альфою. Без ключа задачі чекають у черзі. Вартість кожного виклику — в `ai_usage`
  (xAI: `cost_in_usd_ticks`, 1 USD = 1e10; OpenAI: токени × `OPENAI_IMAGE_PRICING`), ліміти тарифу `menus`/`ai_dishes`/`ai_generations_month`.
  Ціни — цілі копійки; розбір і промпти в `packages/shared/src/menu-data.ts` і `menu-ai.ts`.
  На ТБ — віджет `menu` (`apps/tv/src/menu.tsx`), ціни оновлюються наявним WS-конфігом.
- Камери (2026-09-27): NVR закладу (`nvr_servers`: адреса + ключ, один на організацію, вводиться в
  кабінеті на сторінці «Організація»). Ключ лишається на сервері; екран бере готові HLS-посилання
  одним запитом `/api/public/screens/<token>/cameras`, а сам потік тягне через наш проксі
  `/api/public/screens/<token>/nvr/s/...` — домен реєстратора зазвичай відкритий лише для IP сервера.
  Плейлисти NVR посилаються відносними адресами, тому проксі зберігає шлях один в один і нічого не
  переписує, крім `Location` редиректу. Віджет `camera` (`apps/tv/src/camera.tsx`) крутить до 8 камер
  з таймером і вміє додатковий потік (за замовчуванням) або основний (`props.quality`, у NVR це
  `?quality=main`: повний кадр камери, ~5 Мбіт/с проти ~0.1); hls.js («легка» збірка) вантажиться лише там, де ТБ не грає HLS сам. Камера, яку ніхто не дивився, віддає плейлист із `EXT-X-GAP`:
  hls.js на них зависає, тому `Player` сам стартує з першого справжнього фрагмента. Камера — медіаелемент,
  тому на ТБ з одним медіа (Tizen) відеофон автоматично стає кадром, як при радіо.
- Візуалізація звуку (2026-09-28): віджет `spectrum` (`apps/tv/src/viz.tsx` + движок `spectrum.ts`,
  каталог режимів і тем у `packages/shared/src/spectrum.ts`). AnalyserNode на чужому домені без CORS
  чує тишу, тому сервер вирішує, звідки ТБ братиме звук: `GET /api/public/screens/<token>/radio` →
  пряма адреса (станція дала Access-Control-Allow-Origin, у каталозі це mediaonline і cliamp) або наш
  проксі `/radio/stream`. Без віджета спектра нічого не міняється — радіо грає напряму, трафік через
  нас не йде. Перевірка CORS кешується в Redis `feed:radio:cors:*` на 6 год. Якщо спектра немає,
  віджет малює синтетичну хвилю й пише «без спектра»; якщо станція передумала щодо CORS, ТБ сам
  скидає `crossOrigin` і грає без спектра — радіо важливіше.
- Android TV (2026-10-12): `apps/android` (Kotlin, AGP 9, без Android Studio) — WebView з `/tv` плюс радіо
  на Media3 ExoPlayer поза WebView, бо ТБ-браузери з одним медіаелементом не грають відеофон і радіо разом.
  Міст `window.SunHunterTv` (`Bridge.kt` ↔ `apps/tv/src/native.ts`): з ним сторінка не створює `<audio>`,
  не ходить по `/radio` (CORS і проксі нативному плеєру не потрібні) і не вимикає відеофон через радіо.
  Фокус звуку плеєр не бере навмисно. Збирання і встановлення — `apps/android/README.md`.
  Роздача: `tv.sun-hunter.men/android` (Caddy, без кешу) -> файл `/media/app/sunhunter-tv.apk` у томі media; сторінка
  `/tv` показує посилання всім, крім самого застосунку. Release підписаний ключем поза репо — без нього оновлення не стануть.
- Звукові сповіщення (2026-11-12): зникла/відновилась мережа, критичний заряд, потужна генерація. Події визначає
  сам ТБ (`packages/shared/src/alerts.ts`, чиста функція з памʼяттю: перший замір лише запамʼятовується, мережа —
  після 2 замірів поспіль, пороги з гістерезисом, генерація не частіше раз на годину). Пороги — у пристрою
  (`devices.alert_soc`, `alert_pv_pct` = % від `pv_kwp`; null вимикає), звук — у конфігу екрана (`alertSounds`,
  за замовчуванням вимкнено, `alertVolume`). Сигнал синтезує Web Audio (`apps/tv/src/chime.ts`), не медіаелемент:
  на Tizen інакше він зупинив би радіо/відео. Радіо на час сигналу притишується, на екрані банер на 20 с.
  Кнопка «Перевірити» (налаштування екрана): `POST /api/orgs/:org/screens/:id/test-alert {kind}` -> `store.sendToScreen`
  (Redis-канал `screen_msg`) -> WS `{type:"test_alert",kind}` -> ТБ програє `ALERT_TESTS` як справжню подію з банером «Тест»;
  якщо звук вимкнено чи браузер ще не дозволив його — лише банер із причиною. Відповідь — скільки ТБ зараз підключено.
- Голосові сповіщення (2026-11-13): фрази голосом Kateryna (ElevenLabs, eleven_multilingual_v2) — `apps/tv/public/sounds/*.mp3`,
  назви — транслітерація тексту (КМУ 2010). Програються через той самий AudioContext (`apps/tv/src/voice.ts`: fetch +
  decodeAudioData з колбеками для старих ТБ), не через `<audio>`; файл, що не завантажився, замінює сигнал chime.ts.
  Повітряна тривога області екрана — `detectAirAlert` у `shared/alerts.ts` за стрічкою `feeds.alert`: перший стан лише
  запамʼятовується, оголошення «Увага! Повітряна тривога!» + рівень («Ракетна небезпека!» red / «Дронова загроза!» yellow),
  підвищення рівня посеред тривоги оголошується знову, відбій — «Відбій тривоги». Мережа — «Світло зникло…» / «Світло дали…»,
  генерація понад поріг пристрою — своя фраза; критичний заряд — лише сигнал. Альтернативний голос Yaroslava лежить
  поза збіркою в `apps/tv/voices-alt/`.
- Графік відключень (2026-11-12): віджет `outage_schedule` (props `region`, `group` = черга 1.1…6.2). Джерело —
  github.com/Baskerville42/outage-data-ua (MIT, дзеркало сайтів ДТЕК, ~5 хв): сайти ДТЕК закриті від ботів, для Київської
  обл. іншого машиночитного джерела немає. Регіони поки 4 (Київ, Київська, Дніпро, Одеса); інші обленерго — окремі
  адаптери (див. hukpo/ua-outages). Сервер нормалізує в 48 півгодин на чергу (`feeds/outages.ts`, `FeedHub.getOutages`,
  кеш Redis `feed:outages:<region>`, до джерела не частіше 5 хв, при збої — останній кеш), віддає `/api/public/outages/<region>`;
  стан і «наступна зміна» рахує ТБ (`shared/outages.ts`, `apps/tv/src/schedule.tsx`), час — за Києвом.
- Оформлення меню (2026-11-12): `props.look` у віджетів `menu` і `text` — `standard`, `neon` (світні трубки на цеглі,
  заголовок Pacifico з мерехтінням) або `chalk` (дошка в рамці, крейда Amatic SC, фото як приклеєні картки). Каталог і
  шрифт/кольори за замовчуванням — `MENU_LOOKS` у `shared/menu.ts`; фон, сяйво (text-shadow від currentColor) і зернистість
  (маска з SVG-шуму) — класи `look-*` у `apps/tv/src/style.css`. Фон картки (`bg`/`bgAlpha`) діє лише для `standard`;
  у неону й дошки замість нього `props.surface` (стіни `NEON_SURFACES`, дошки `CHALK_SURFACES`, класи `surf-*`). Неонові
  рамки меню — `props.frame` = none|single|double (`NEON_FRAMES`, класи `nfr-*`, кольори з CSS-змінних `--na`/`--nb`);
  у дошки той самий `props.frame` = line|double|dashed|ornate (`CHALK_FRAMES`, inline SVG у `apps/tv/src/chalk.tsx`).
  Віджет `neon_sign` (`apps/tv/src/neon.tsx`): назва закладу неоном, шрифт підганяється під розмір віджета (для окремої
  сцени 100×100). Широке сяйво — шар-градієнт `::before`, а не великий text-shadow: на великому шрифті той малюється плитками.
  Текстури з низькочастотним SVG-шумом — одна картинка `cover`, не плитка (шви видно).
- WS екрана (2026-11-13, інцидент): ТБ при перепідключенні мусить відʼєднати обробники старого сокета (`live.ts`), інакше
  його onclose закриває новий — цикл кожні 2 с; пауза між спробами скидається лише після `hello`. Сервер (`ws.ts`) ловить
  close одразу, до першого await, і прибирає підписки/глядача після кожного await; `last_viewed_at` — не частіше
  раз на 5 хв на екран і без очікування (інакше на повільному диску перепідключення стоять у черзі на рядок screens і
  забивають пул БД — кабінет висне).
- Аварійне перезавантаження сервера (2026-12-10, інцидент): Docker сам піднімає контейнери за `restart`, ігноруючи
  `depends_on`, тож API стартує раніше за базу. Тому фонові задачі стрічок — лише через `FeedHub.bg()` (збій у журнал),
  а `index.ts` ловить `unhandledRejection`: раніше відмова з таймера валила процес, а невдалий перезапуск лишав
  осиротілі `docker-proxy` на 10000/8899 («port is already allocated» — лікується лише `systemctl restart docker`).
- Ретенція телеметрії (2026-12-13, інцидент): `runRetention` видаляє лише погодинно й по одному пристрою, без `returning`.
  Один DELETE на всю hypertable (93 чанки) зʼїдав понад 6 ГБ на 80 тис. рядків і вішав сервер через ~20 хв після кожного
  старту API (перший запуск — через 5 хв). Масові UPDATE/DELETE по `telemetry` — завжди з обома межами часу. Неприв'язані
  пристрої зберігають 2 доби. Postgres у compose має `mem_limit` 5g: запит, що роздувся, валить базу, а не сервер.
- Старі ТБ і Tizen (2026-11-13): бандл ТБ збирається вдвічі — модульний для сучасних і `nomodule` ES5 для старих
  (`@vitejs/plugin-legacy`; Tizen 2.4 2016 — WebKit 538, без модулів/Promise/fetch/Map). Плагін вважає нижньою межею
  ES2015, тому `es5LegacyChunks` у `apps/tv/vite.config.ts` доганяє legacy-чанки Babel до ES5 (без typeof-symbol — ламає
  поліфіл Symbol). Заглушки в `apps/tv/index.html` (лише nomodule): BigInt і defineProperty(fn,"name") — обидва з zod при
  завантаженні. Застосунок для Samsung — `apps/tizen` (`.wgt`, фрейм з `/tv`), збирання/режим розробника — його README.
  Радіо в ньому грає AVPlay (на Tizen 2.4 `<video>`+AVPlay разом можна, `<video>`+`<audio>` — ні): фрейм зветься
  `sunhunter-tizen`, за цим `native.ts` дає той самий міст, що й Android, команди — postMessage у батьківське вікно.
  Гучності в AVPlay немає: притишення на час сповіщення = пауза радіо.
  Діагностика старого ТБ без консолі: сторінка шле `new Image().src = "http://<домен>/api/public/diag-…?m=…"`, читати в
  `docker compose logs caddy api`.
- LG webOS (2026-12-03): `apps/webos` — та сама обгортка, що Tizen (`/tv` у фреймі `sunhunter-webos`, «Назад» = 461 з
  `disableBackHistoryAPI`, вихід `window.close()`), але без нативного радіо: грає `<audio>` сторінки. `inApp()` у
  `apps/tv/src/native.ts` ховає рекламу Android-застосунку в будь-якому нашому застосунку. Збирання — `ares-*`, README.
  Пульт гортає сцени (2026-12-03): стрілки ←/→ і CH+/CH− (`sceneKeyDir`, `stepScene` у shared/scenes.ts) — лише дозволені
  сцени, після перемикання сцена стоїть свій durationS. У фреймі Tizen/LG фокус у сторінці: «Назад» вона шле обгортці
  `{cmd:"back"}`, а обгортка, якщо кнопку зловила сама, шле сторінці `{cmd:"scene",dir}` (`installAppKeys`).
  Вихід (2026-12-04): кнопка OK на екрані ТБ відкриває меню (`apps/tv/src/tvmenu.tsx`) «Відв'язати цей телевізор» — токен
  стирається, перехід на `/tv` до коду. Поки меню відкрите, воно перехоплює стрілки/OK/«Назад» у capture-фазі.
- Вебсторінка (2026-11-14): віджет `web` (`apps/tv/src/web.tsx`, props `url`, `refreshMin`) — чужа сторінка у фреймі,
  зазвичай окрема сцена 100×100; приймаються лише `http(s)://` і шляхи цього домену. Екран — https, тож сторінку лише з
  http браузер не покаже: її віддає Caddy під `/ext/<назва>/` (`handle_path` + `reverse_proxy`, header_up Host). Адреси —
  на сервері в `deploy/caddy-extra/ext/*.caddy` (поза git, імпорт в обох блоках Caddyfile; порожньо — нічого не
  проксіюється), після зміни — `docker compose restart caddy` (Caddyfile змонтований файлом). Відносні запити сторінки
  (`state.json`) працюють через той самий префікс. `.w` має лише min-height, тому `.w-web` задає `height:100%`, інакше
  фрейм 150px.
- Кеш екрана (2026-11-14): HTML `/tv` і `/s/*` — `Cache-Control: no-cache`, `/s/assets/*` — immutable (сніпет `tv_cache`
  у Caddyfile). Без цього ТБ годинами тримав стару сторінку після деплою (новий віджет — «?web»). Перехід `/tv` ->
  `/s/<токен>` додає `?_=<час>`, щоб обійти вже закешоване.
- Прямі трансляції (2026-11-14): камера телефона/ноутбука на ТБ. Ведучий — «Трансляції» в кабінеті
  (`apps/web/src/pages/Live.tsx`, WHIP-клієнт `live/whip.ts`: без trickle, лише H.264, ~2.5 Мбіт/с, перепідключення,
  replaceTrack для зміни камери). Сервер — MediaMTX 1.21 (`deploy/mediamtx/`, образ `-ffmpeg`): WebRTC на ICE-порт
  8189 UDP/TCP (публічний IP — `LIVE_PUBLIC_IP`). Глядачі: де є WebRTC — WHEP оригіналу `<pathId>` (< 1 с, без
  перекодування); інакше HLS mpegts `<pathId>/tv` (~4 с): `runOnOnline` ffmpeg (`tv.sh`) перекодовує відео з ключовим
  кадром щосекунди (браузер ведучого шле раз на ~2 с, а сегмент HLS не коротший за GOP; ~пів ядра на ефір 720p) і
  звук Opus -> AAC (Opus ТБ не грають). Caddy: `/live/whip/*`, `/live/hls/*` (дописує
  префікс до `Location`: і cookieCheck HLS, і сесія WHIP). Права — хук API `/internal/mediamtx/auth`
  (`live/service.ts`): публікація лише WebRTC з ключем трансляції, читання — WebRTC оригіналу або HLS `<id>/tv`, ffmpeg —
  localhost + `LIVE_INTERNAL_PASS`, API MediaMTX — той самий пароль. Статус ефіру API бере з API MediaMTX
  (`live/status.ts`, кеш 3 с) — `/api/public/live/<pathId>`; ТБ опитує його раз на 5 с, а не плейлист (кожен
  запит плейлиста — нова HLS-сесія і виклик хука). Віджет `live` (`apps/tv/src/live.tsx`, props `pathId`, `name`,
  `sound`, `fit`, `whenOff`): спершу WHEP (`RtcPlayer`; Chromium 56 без addTransceiver — offerToReceive*), без кадру
  за 10 с або без RTCPeerConnection — HLS через Player камер до перезавантаження (`?live=hls` — примусово); обрив
  після показу — нова спроба WHEP. Без ефіру — заглушка або нічого; ефір зі звуком глушить радіо
  (подія `LIVE_AUDIO` -> `srcUrl` у app.tsx = null), на ТБ з одним медіа фон стає кадром, як із камерою.
  Заміряно локально (ведучий і ТБ в одному Chromium): WebRTC < 0.1 с, HLS 4.1 с. Хто з наших ТБ має WebRTC — ще не
  перевірено (QN80F/Android — очікувано так, Tizen 2.4/4.0 — очікувано HLS).
- Телеграм-бот закладів (2026-11-15): `apps/api/src/telegram/` (клієнт Bot API без бібліотеки, `bot.ts`, `service.ts`,
  `audio.ts`), вебхук `/api/telegram/webhook` із секретом у `X-Telegram-Bot-Api-Secret-Token` (виводиться з
  `TELEGRAM_BOT_TOKEN`, вебхук реєструється при старті API). Прив'язка — одноразовий 6-значний код із кабінету
  («Налаштування → Телеграм-бот», адмін), `/start <код>` або просто цифри; таблиці `telegram_links/telegram_codes`.
  Прив'язаний акаунт: голосове/аудіо (≤3 хв) -> ffmpeg у MP3 (у образі API; Opus старі Tizen не декодують) ->
  `/media/voice` (доба) -> WS `tg_message {kind:"voice"}`; текст (≤300) -> `{kind:"text", seconds}` — банер унизу
  екрана; фото/відео (≤20 МБ — ліміт getFile) -> `storeUpload` у фони закладу, бот стежить за статусом і пропонує
  поставити на всі сцени екрана (`setScreenBackground`). Вибори — інлайн-кнопки (`m:<id>:<вибір>`, ≤64 байти), питання
  в пам'яті API 30 хв, натискає лише автор. ТБ: черга голосових (сигнал «дін-дон» + Web Audio, не медіаелемент),
  банер «🎙 ім'я»; радіо й трансляція притишуються (`duckFor`/`LIVE_DUCK`); звук розблоковує будь-яка кнопка пульта.
- Сповіщення моніторингу (2026-12-18): система моніторингу мережі шле аудіо чи текст на екран — `POST /api/hooks/notify/<ключ>`
  (або `Authorization: Bearer` на `/api/hooks/notify`; `apps/api/src/routes/notify.ts`). Тіло: сире аудіо (audio/* чи
  octet-stream, `?from=`), multipart (`audio`, `text`, `from`) або JSON `{text|audio(base64), from}`; ≤10 МБ, ffmpeg обрізає до
  3 хв, 30/хв на ключ. Далі як голосові з бота: `ffmpegToMp3` -> `saveVoice` (`ntf-*.mp3`) -> WS `tg_message` — сторінку ТБ не
  міняли. Ключ — на екран (`screens.notify_token_hash`, лише sha256), видає/перевипускає/вимикає адмін у «Екран → Сповіщення
  моніторингу», показується один раз. Ключ у шляху маскується в журналі запитів (`redactNotifyUrl` у серіалізаторі логера).
- Сцени: `screens.config.scenes[]` (до 10) — кілька виглядів на один телевізор з таймером,
  розкладом за годинами і пріоритетом при відключенні; схема й нормалізація в
  `packages/shared/src/index.ts`, вибір сцени в `shared/scenes.ts`, ротація на ТБ у
  `apps/tv/src/scenes.ts`. Верхній рівень конфігу дзеркалить першу сцену (старі бандли ТБ).
  `scene.enabled = false` (2026-11-15) — сцена лишається в конфігу, але ротація її пропускає (і при відключенні теж);
  якщо вимкнені всі — показується перша, екран не порожній.
- Каталог віджетів редактора (`apps/web/src/editor/widgetTypes.ts`): кожен `WidgetKind` має `group` з `WIDGET_GROUPS`
  (energy · info · venue · media) — «Додати віджет» показує їх групами (2026-11-15). Новий тип віджета: `type` у
  `widgetSchema` (shared), рендер у `apps/tv/src/widgets.tsx` (+ `NO_DEVICE`, якщо без інвертора), запис у каталозі
  з групою, `MOCK` у `Canvas.tsx`, налаштування в `SETTINGS` (`WidgetSettings.tsx`).

## Структура

```
apps/api        Fastify: REST, WS, auth, MQTT-інжест, ACL для брокера
apps/web        кабінет (етап 4)
apps/tv         екран для ТБ (етап 4)
apps/worker     ffmpeg (етап 5)
apps/assistant  агент голосового асистента (LiveKit Agents)
packages/shared zod-схеми payload/конфігів, спільні типи
packages/register-maps  карти регістрів Deye + парсер; тести на spike/dumps
firmware/       прошивка ESP
spike/          python-скрипти і реальні дампи (фікстури, не видаляти)
deploy/         prod compose, Caddyfile, mosquitto
docs/           SPEC.md, STAGE1.md
```

## Команди

```
pnpm install
pnpm test               # vitest у всіх пакетах (register-maps на дампах, api на PGlite)
pnpm typecheck
pnpm db:generate        # drizzle-kit generate після зміни src/db/schema.ts
pnpm db:migrate && pnpm db:seed
docker compose -f docker-compose.dev.yml up -d   # postgres+timescale, redis, mosquitto
pnpm --filter @deye/api dev:mock                 # API без Docker: PGlite + демо-організація (demo@example.com), далі pnpm --filter @deye/web dev
cd firmware && pio test -e native && pio run -e d1_mini -t upload
cd apps/tv && npx vite build --config vite.config.ts --base=/ --outDir /tmp/tvprev preview   # превʼю віджетів на мок-даних (?skin=orbit|gauge|sankey|strip|bars&scene=day|evening|outage&theme=, ?type=text)
```

## Правила

- Пристрій шле сирі регістри; вся інтерпретація в `packages/register-maps` і
  таблиці `inverter_models`. Нові карти підтверджувати реальним дампом у
  `spike/dumps` і тестом на баланс (мережа + інвертор = навантаження).
- Тести обовʼязкові для: парсер V5 (firmware/test), карти регістрів, claim
  пристроїв, права доступу, ACL брокера.
- Секрети тільки через env; `.env.example` тримати актуальним.
- Не вигадувати бібліотеки: перевіряти `npm view <pkg> version`.
- Спілкування з користувачем українською.
- Розмовний аватар, етап 1 (2026-12-04): гість сканує QR віджета `avatar` на ТБ -> `/a/<квиток>` (сторінка кабінету без логіну,
  `apps/web/src/pages/Talk.tsx`), затискає кнопку й говорить; запис MediaRecorder (webm/opus, у Safari mp4) іде сирим тілом на
  `POST /api/public/avatar/sessions/:sid/speak`, і запит чекає відповіді агента. Агент — `apps/avatar-agent` на ноуті закладу
  (Node без залежностей): сам дзвонить на `WS /ws/avatar/agent?token=` (NAT, портів не відкривати), бере аудіо й шле відповідь HTTP
  з тим самим токеном, бо `maxPayload` WS 1 КБ. STT/LLM/TTS — OpenAI-сумісні API (OpenAI, xAI, Ollama, speaches) або ElevenLabs,
  усе в .env агента. Відповідь: mp3 -> `/media/voice/avatar-*.mp3` (`saveVoice`, живе добу) -> WS `avatar_reply` -> ТБ показує
  текст у віджеті і грає голос як голосові з бота (Web Audio, гучність сповіщень, притишення радіо). Стан аватара — у памʼяті API
  (`avatar/hub.ts`, процес один): QR-квиток міняється щохвилини, живе 3 хв і одноразовий; одна сесія на екран, гасне після 2 хв
  тиші або 10 хв загалом. Аватар знає те, що показує екран: меню віджетів, стан станції, тривогу (`avatar/context.ts`).
  Токени агентів поки в `AVATAR_AGENT_TOKENS` ("orgId=токен"), без кабінету.
  Етап 2, стрім (2026-12-04): обличчя аватара — звичайна пряма трансляція організації (`props.pathId` віджета avatar, вибір
  `StreamField` як у live). Ноут публікує її з OBS по WHIP (вікно UE5 + звук монітора PipeWire null-sink `avatar`), ТБ грає
  через `LiveWidget` (WHEP або HLS), який повідомляє `onView` {online, mode}. Поки стрім в ефірі, голос — у стрімі: app.tsx
  mp3 не грає (`avatarVoiceInStream`), текст зʼявляється із затримкою стріму (WHEP 0.7 с, HLS 3.5 с). Агент із `PLAY_CMD`
  грає відповідь у null-sink (черга, без shell) і все одно шле mp3 на сервер — запасний шлях, якщо стрім упав.
