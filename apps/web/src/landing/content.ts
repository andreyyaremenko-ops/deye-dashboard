/**
 * Тексти лендінгу двома мовами. Єдине джерело і для сторінки, і для SEO-розмітки (title, description, Open Graph,
 * JSON-LD з FAQ, hreflang, sitemap) — її генерує scripts/prerender.tsx під час збірки.
 * Позиціонування: перш за все електронне меню / digital signage; віджети сонячної станції — додаток.
 */
export type Lang = "uk" | "en";
export const LANGS: Lang[] = ["uk", "en"];
export const SITE = "https://tv.sun-hunter.men";
export const pathOf = (lang: Lang) => (lang === "uk" ? "/" : "/en");
export const langOfPath = (path: string): Lang => (path === "/en" || path.startsWith("/en/") ? "en" : "uk");

type Card = [icon: string, title: string, text: string];
export interface LandingContent {
  htmlLang: string; ogLocale: string;
  meta: { title: string; description: string; ogTitle: string; ogDescription: string; appDescription: string };
  nav: { signage: string; how: string; features: string; live: string; voice: string; energy: string; smart: string; partners: string; pricing: string; faq: string; login: string; cabinet: string; tryFree: string; otherLang: string; tvApp: string };
  hero: { eyebrow: string; h1a: string; h1em: string; lead: string; cta: string; how: string; openTv: string; notes: string[]; tvBar: string; live: string; chips: [string, string][]; watchLive: string; videoAlt: string; imgAlt: string };
  signage: { kicker: string; title: string; lead: string; cards: Card[] };
  how: { kicker: string; title: string; steps: [string, string][] };
  features: { kicker: string; title: string; bigTag: string; bigTitle: string; bigText: string; stats: [string, string][]; cards: Card[]; wide: string[] };
  energy: { kicker: string; title: string; lead: string; cards: Card[] };
  /** наживо з телефона: пряма трансляція з камери і телеграм-бот закладу */
  live: { kicker: string; title: string; lead: string; cards: Card[]; points: string[] };
  smart: { kicker: string; title: string; lead: string; cards: Card[]; examplesTitle: string; examples: string[]; note: string };
  /** партнери, з якими зроблено інтеграцію (дані їхніх станцій — на наших екранах) */

  partners: { kicker: string; title: string; lead: string; items: { name: string; url: string; logo: string; tag: string; text: string; points: string[]; cta: string }[] };
  /** голосовий асистент (AI): demo — підписи намальованої сцени «екран + телефон» */
  voice: { kicker: string; title: string; lead: string; cards: Card[]; examplesTitle: string; examples: string[]; points: string[]; note: string;
    demo: { label: string; tvBar: string; live: string; battery: string; charge: string; name: string; answer: string; greeting: string; question: string; speaking: string; mic: string; pause: string; end: string } };
  /** застосунок для Android TV (apps/android) і вхід на екран з телевізора без набору адреси */
  tvApp: { kicker: string; title: string; lead: string; cards: Card[]; download: string; downloadNote: string; openTv: string; tvNote: string };
  pricing: { kicker: string; title: string; lead: string; forever: string; perMonth: string; proNote: string; badge: string; onRequest: string;
    free: string[]; pro: string[]; max: string[]; start: string; goPro: string; discuss: string; payNote: string };
  faq: { kicker: string; title: string; items: [string, string][] };
  diy: { title: string; text: string; repo: string };
  foot: { contact: string; made: string };
}

const uk: LandingContent = {
  htmlLang: "uk", ogLocale: "uk_UA",
  meta: {
    title: "Електронне меню на телевізор для кафе і магазинів — SunHunter TV",
    description: "Меню-борд і digital signage на будь-якому Smart TV: меню з цінами, сцени за розкладом, відеофони, QR-коди, радіо. Голосовий AI-асистент для гостей, віджети сонячної станції Deye чи Felicity і сценарії розумних розеток. Безкоштовний тариф назавжди, відкритий код.",
    ogTitle: "SunHunter TV — електронне меню і digital signage на телевізорі закладу",
    ogDescription: "Зберіть екран у редакторі, відкрийте посилання на телевізорі. Меню, сцени за розкладом, відеофони, QR, радіо, а для закладів на сонці — батарея і час автономії наживо.",
    appDescription: "Сервіс електронних меню та digital signage для кафе, магазинів і офісів на Smart TV: меню з цінами, сцени за розкладом, відеофони, QR-коди, онлайн-радіо, пряма трансляція з телефона, голосові й оголошення через Telegram, голосовий AI-асистент для рецепції й консультацій, віджети сонячної станції (Deye, Felicity, Anenji) і сценарії розумних розеток Tuya / Smart Life.",
  },
  nav: { signage: "Меню-борд", how: "Як це працює", features: "Можливості", live: "Наживо", voice: "Асистент", energy: "Енергія", smart: "Автоматика", partners: "Партнери", pricing: "Тарифи", faq: "Питання", login: "Увійти", cabinet: "Кабінет", tryFree: "Спробувати", otherLang: "EN", tvApp: "Android TV" },
  hero: {
    eyebrow: "Електронне меню · digital signage · будь-який Smart TV",
    h1a: "Електронне меню на", h1em: "телевізорі вашого закладу",
    lead: "Перетворіть телевізор у залі на меню-борд: меню з цінами, сцени за розкладом, відео на фоні, QR-коди, Wi-Fi для гостей і радіо. Збираєте екран у вебредакторі, телевізор відкриває одне посилання і далі оновлюється сам. А якщо заклад працює від інвертора Deye, на тому ж екрані буде сонячна станція наживо і час автономії під час відключень.",
    cta: "Створити екран безкоштовно", how: "Як це працює", openTv: "📺 Відкрити екран на телевізорі",
    notes: ["Безкоштовний тариф назавжди", "Без додаткового обладнання", "Відкритий код"],
    tvBar: "SunHunter TV · Зал", live: "LIVE · оновлення 10 с",
    chips: [["🧾", "Меню оновлено щойно"], ["⏱", "Сніданки до 12:00"], ["🔋", "64 % · вистачить ≈ 6 год"]],
    watchLive: "▶ Подивитись наживо",
    videoAlt: "Екран SunHunter TV на телевізорі в кафе: електронне меню з цінами, відеофон, показники сонячної станції, годинник",
    imgAlt: "Електронне меню SunHunter TV на телевізорі в кафе: меню закладу з цінами на тлі відео каміна, заряд батареї, годинник",
  },
  signage: {
    kicker: "Меню-борд і реклама", title: "Меню, яке оновлюється за хвилину",
    lead: "Змінили ціну чи додали страву в кабінеті — за секунду це вже на телевізорі. Без флешок, дизайнера і друку.",
    cards: [
      ["🧾", "Меню з цінами", "Розділи, позиції й ціни зі звичайного тексту. Оформлення неоновою вивіскою чи крейдою на дошці, 11 шрифтів з кирилицею, розмір і кольори під стиль закладу."],
      ["⏱", "Сцени за розкладом", "До десяти виглядів на один телевізор: сніданки до полудня, бізнес-ланч, вечірнє меню. Змінюються за таймером або за годинами."],
      ["🎞", "Фони, QR і радіо", "Понад 30 відеофонів або власні відео й фото. QR на Instagram чи гостьовий Wi-Fi, 29 радіостанцій одним кліком."],
    ],
  },
  how: {
    kicker: "Швидкий старт", title: "Як це працює",
    steps: [
      ["Збираєте екран у кабінеті", "Перетягуєте віджети на полотні, вписуєте меню, обираєте фон. Зміни зʼявляються на телевізорі одразу."],
      ["Телевізор відкриває tv.sun-hunter.men/tv", "Вводите шестизначний код із кабінету. Далі телевізор памʼятає екран сам, навіть після вимкнення."],
      ["За бажанням підключаєте інвертор", "Три поля на сторінці Wi-Fi-стіка Solarman, і на екрані зʼявляються сонце, батарея та час автономії. Застосунок Solarman працює як раніше."],
    ],
  },
  features: {
    kicker: "Можливості та віджети", title: "Що на екрані",
    bigTag: "Головний модуль", bigTitle: "Меню закладу",
    bigText: "Багаторядкове меню з розділами й цінами, великий читабельний шрифт, кольори й картка під інтерʼєр. Оновили в кабінеті — оновилось на всіх телевізорах.",
    stats: [["Еспресо", "45 ₴"], ["Капучино", "65 ₴"], ["Чізкейк", "95 ₴"]],
    cards: [
      ["⏱", "Сцени та розклад", "Кілька виглядів на один телевізор з таймером і годинами показу. Непотрібну сцену вимикаєте одним кліком, не видаляючи."],
      ["🎞", "Відеофони", "Камін, водоспад, акваріум, дощ за вікном: понад 30 кліпів з ліцензією для закладів, або власні відео та фото."],
      ["🔲", "QR-коди", "Wi-Fi для гостей одним сканом, меню, Instagram чи відгуки. Просто вставте посилання або пароль."],
      ["📻", "Онлайн-радіо", "14 українських станцій і 15 музичних потоків за жанром — від lo-fi до synthwave, перемикання без перезавантаження телевізора."],
      ["🚨", "Повітряна тривога", "Стан вашої області на екрані і банер на весь телевізор під час тривоги. Без ключів і налаштувань, лише виберіть область."],
      ["🌤", "Погода і сонце на завтра", "Температура, вітер, захід сонця, а для сонячних станцій ще й прогноз генерації на завтра."],
      ["☀", "Показники станції наживо", "Сонце, батарея, мережа, споживання і потік енергії. Оновлення кожні 10 секунд."],
      ["📈", "Графіки й еко-статистика", "Крива генерації за добу на екрані, історія за рік у кабінеті, кВт·год від сонця і збережений CO₂ за місяць."],
      ["📷", "Камери відеоспостереження", "Камери з реєстратора закладу на екрані, по черзі за таймером. Ключ реєстратора лишається на сервері."],
      ["🌐", "Вебсторінка в сцені", "Будь-яка сторінка на весь екран чи в куточку: дашборд, мапа, сайт. Оновлюється сама за розкладом."],
    ],
    wide: ["Повітряна тривога", "Погода і сонце на завтра", "Камери відеоспостереження"],
  },
  tvApp: {
    kicker: "Застосунок для Android TV", title: "Відео й радіо разом — на будь-якій приставці",
    lead: "У браузері багатьох телевізорів відеофон і радіо не грають одночасно: щось одне ставиться на паузу. Застосунок SunHunter TV для Android TV і ТВ-приставок грає радіо окремо від сторінки, тож відеофон і музика працюють разом.",
    cards: [
      ["🎵", "Відеофон і радіо одночасно", "Радіо грає окремим плеєром і не забирає у відео декодер. Звук вмикається сам, без натискання кнопки пульта."],
      ["⚡", "Вмикається разом із телевізором", "Після ввімкнення ТБ екран відкривається сам, не гасне й не засинає. Обірвався інтернет — сторінка перепідключиться сама."],
      ["🔒", "Той самий екран, що в браузері", "Вводите шестизначний код один раз — далі застосунок памʼятає екран. Усі зміни з кабінету приходять так само миттєво."],
    ],
    download: "Завантажити застосунок", downloadNote: "APK для Android TV і приставок, 0.6 МБ · tv.sun-hunter.men/android",
    openTv: "Відкрити екран у браузері ТБ",
    tvNote: "На телевізорі не треба набирати довгу адресу: відкрийте tv.sun-hunter.men і натисніть «Відкрити екран на телевізорі».",
  },
  energy: {
    kicker: "Для закладів на сонці", title: "Коли вимкнули світло",
    lead: "Якщо заклад живиться від гібридного інвертора Deye, Felicity чи Anenji, екран відповідає на головне питання персоналу сам: скільки ще протримаємось.",
    cards: [
      ["⚡", "Мережі немає — екран покаже одразу", "Віджет мережі стає червоним: «світло вимкнено, працюємо від батареї». Можна закріпити окрему сцену на час відключення."],
      ["🔋", "Скільки годин лишилось", "Залишок батареї і прогноз «≈ 3 год 20 хв при поточному споживанні». Впав нижче 40% — жовтий, наближається до мінімуму — червоний."],
      ["🍳", "Що можна вмикати", "Споживання наживо: увімкнули гриль чи бойлер — цифра і прогноз змінились тут же. Персонал сам вирішує, що відкласти до світла."],
      ["🔌", "Deye, Felicity, Anenji", "Deye — через Wi-Fi-стік Solarman, що вже стоїть в інверторі. Felicity (IVEM та інші з модулем IOTH2407) — однією командою з кабінету: скрипт сам знаходить модуль у мережі закладу, а застосунок FSolar працює далі. Anenji / SRNE — через їхній Wi-Fi-логер."],
    ],
  },
  live: {
    kicker: "Наживо з телефона", title: "Скажіть залу щось просто зараз",
    lead: "Телефон адміністратора стає пультом закладу: пряма трансляція, голосове оголошення чи банер — за кілька секунд на всіх потрібних телевізорах.",
    cards: [
      ["📹", "Пряма трансляція з камери", "Відкриваєте трансляцію в кабінеті на телефоні чи ноутбуці — і камера з мікрофоном уже на телевізорах. На сучасних ТБ затримка менше секунди, без жодних додатків. Сцену з трансляцією вмикаєте лише тоді, коли треба."],
      ["🎙", "Голосові через Telegram", "Записали голосове в боті закладу — на телевізорі сигнал, ваш голос і банер з імʼям. Радіо й трансляція на цей час притишуються. Доступ видаєте кодом з кабінету."],
      ["✍️", "Оголошення й фони з Telegram", "Текст стає великим банером на екрані. Фото чи відео — одразу у фони закладу, і бот запропонує поставити його на потрібний телевізор."],
    ],
    points: [
      "Трансляція йде з браузера телефона чи ноутбука — без застосунків; можна перемикати фронтальну й основну камеру просто під час ефіру",
      "Для студійної картинки підійде OBS: та сама трансляція за протоколом WHIP, ключ видає кабінет",
      "Сучасні ТБ показують ефір із затримкою менше секунди, старі (Tizen, старі приставки) — автоматично через HLS із затримкою ≈ 4 с",
      "Немає ефіру — на екрані заставка або нічого; почався — сцена з трансляцією підхоплює його сама, радіо на цей час замовкає",
      "Система моніторингу мережі може слати на екран текст чи аудіо через вебхук — як голосові з бота",
    ],
  },
  voice: {
    kicker: "Голосовий асистент (AI)", title: "Гість питає — екран відповідає голосом",
    lead: "Гість сканує QR-код на телевізорі, і його телефон стає мікрофоном. Асистент розповідає про меню й послуги, показує потрібне на екрані й кличе людину, коли без неї не обійтись.",
    demo: { label: "Приклад розмови з голосовим асистентом", tvBar: "SunHunter TV · Рецепція", live: "Розмова", battery: "Батарея", charge: "заряд 900 Вт", name: "Рецепція", answer: "Світло є, батарея заряджена на 78 %.", greeting: "Вітаю! Чим можу допомогти?", question: "Покажи, скільки заряду в батареї", speaking: "Говорить", mic: "Мікрофон", pause: "Перебити", end: "Завершити" },
    cards: [
      ["🎤", "Відсканував і говориш", "Без застосунків і реєстрації: QR на екрані, кнопка «Почати розмову» і дозвіл на мікрофон. Асистент говорить українською, а якщо гість звернувся іншою мовою — його мовою. Голос звучить із телевізора або з телефона, і його можна перебити."],
      ["🖥", "Показує на великому екрані", "«Покажи меню», «покажи камеру на дворі», «покажи карту» — асистент виводить віджети поруч із собою. Поки триває розмова, сцени не гортаються, а потім екран повертається до звичайного показу."],
      ["🙋", "Знає заклад і кличе людину", "Відповідає за вашими інструкціями, актуальним меню з цінами, станом світла й батареї та повітряною тривогою. Треба працівник чи запис — надсилає повідомлення персоналу в Telegram."],
    ],
    examplesTitle: "Що можна запитати",
    examples: ["Що порадите без лактози?", "Скільки коштує капучино?", "Я на зустріч, покличте адміністратора", "На скільки вистачить батареї?", "Покажи камеру на парковці", "Чи є зараз тривога?"],
    points: [
      "Готові заготовки для рецепції, консультанта й кафе: впишіть адресу, години роботи й послуги, оберіть голос — і QR-код уже на екрані",
      "Можна підключити власні сервіси через HTTPS: вільні години для запису, наявність товару, статус замовлення",
      "Асистент показує лише віджети цього екрана, а з вимкнених сцен — тільки ті, яким ви самі дали назву для нього",
      "QR-код змінюється щохвилини, а тривалість розмови й хвилини на день ви обмежуєте в кабінеті",
      "Запису розмов ми не зберігаємо, слова гостя видно лише на його телефоні, а не на екрані закладу",
    ],
    note: "Потрібен власний ключ OpenAI або xAI: за розмови ви платите цьому сервісу напряму, без нашої націнки. Голос обробляє обраний сервіс. Приблизну вартість кожної розмови видно в кабінеті.",
  },
  smart: {
    kicker: "Розумні розетки Tuya / Smart Life", title: "Бойлер вимкнеться сам, коли зникне світло",
    lead: "Підключіть хмару Tuya один раз — і розетки, реле та автомати закладу зʼявляться в кабінеті плашками зі станом «увімкнено / вимкнено / не в мережі». Далі сценарії: сервер стежить за інвертором, часом і тривогою та сам перемикає прилади.",
    cards: [
      ["⚡", "Зникла мережа — гасимо зайве", "Бойлер, кондиціонер, тепла підлога вимикаються, щойно інвертор перейшов на батарею, і вмикаються назад, коли світло дали. Батареї вистачає на касу, світло і каву."],
      ["☀", "Надлишок сонця — у справу", "Батарея повна, а сонце дає понад 2.5 кВт? Сценарій сам увімкне бойлер чи зарядку електромобіля і вимкне, коли зайде хмара. Пороги мають запас, тож розетка не клацає туди-сюди."],
      ["🕒", "Розклад і тривога", "Вивіска з 18:00 до 23:00 лише в будні, обігрівач уночі, вимкнути все під час повітряної тривоги в вашій громаді — умови поєднуються як завгодно."],
    ],
    examplesTitle: "Приклади сценаріїв",
    examples: [
      "мережі немає → вимкнути бойлер і кондиціонер, світло дали → увімкнути",
      "заряд < 30 % → вимкнути теплу підлогу",
      "сонце > 2.5 кВт і заряд > 90 % і 10:00–16:00 → увімкнути бойлер",
      "споживання > 8 кВт → вимкнути зарядку авто",
      "тривога в Баришівській громаді → вимкнути вивіску",
      "пн–пт 07:00–09:00 → увімкнути кавоварку",
    ],
    note: "Потрібен безкоштовний хмарний проєкт на platform.tuya.com, привʼязаний до вашого акаунта Smart Life — у кабінеті є покрокова інструкція. Команди йдуть через хмару, тому розетка й роутер мають живитись від виходу інвертора.",
  },  partners: {
    kicker: "Партнери", title: "Працюємо разом",
    lead: "Інтеграції, які дають вашій станції більше: дані надходять напряму, без зайвого обладнання.",
    items: [{
      name: "CORDTEH Solar", url: "https://solar.cordteh.com/", logo: "/landing/partners/cordteh.svg", tag: "Моніторинг сонячних станцій",
      text: "Хмарний моніторинг і автоматизація сонячної станції в телефоні. Ми зробили прямий звʼязок: показники станції з CORDTEH Solar надходять на екрани SunHunter TV, а показ вмикається одним перемикачем у їхньому кабінеті.",
      points: ["Сонце, батарея й споживання наживо на Smart TV — поруч із меню закладу", "Підготовка до відключень за графіком черг і заряд за дешевим тарифом", "Драйвер під ваш інвертор, якщо його ще немає — не лише Deye", "Сповіщення в Telegram про відключення, заряд і аварії"],
      cta: "solar.cordteh.com",
    }],
  },
  pricing: {
    kicker: "Прозорі тарифи", title: "Тарифи",
    lead: "Код відкритий, можна підняти на власному сервері. Платна підписка свідомо коштує не більше за оренду такого сервера.",
    forever: " / назавжди", perMonth: " / міс", badge: "Найпопулярніший", onRequest: "за домовленістю",
    proNote: "Пів року — 3000 ₴ (місяць у подарунок), рік — 6000 ₴ (два місяці у подарунок)",
    free: ["1 телевізор і 1 логер інвертора", "Увесь функціонал: меню, сцени, власні відеофони й фото, радіо", "Історія та графіки за рік", "Невеликий напис SunHunter TV і плашка з QR раз на 10 хвилин"],
    pro: ["До 5 телевізорів і 5 логерів", "Увесь функціонал, як у Free", "Без брендингу на екрані", "Пріоритетна підтримка"],
    max: ["Мережа закладів: до 50 телевізорів і логерів", "Інші бренди інверторів", "Персональні віджети й брендування", "Пріоритетна підтримка"],
    start: "Почати", goPro: "Підключити Pro", discuss: "Обговорити", payNote: "Оплата карткою в кабінеті через monobank",
  },
  faq: {
    kicker: "Часті запитання", title: "Все, що треба знати перед підключенням",
    items: [
      ["Чи потрібен інвертор або сонячна станція?", "Ні. Електронне меню, сцени, відеофони, QR-коди, радіо, погода й тривога працюють на будь-якому телевізорі без жодного обладнання. Віджети сонячної станції — додаткова можливість для закладів з інвертором Deye."],
      ["Як оновлювати меню?", "У кабінеті з телефона чи компʼютера: змінюєте текст, ціну або сцену, натискаєте «Зберегти», і за секунду нове меню вже на телевізорі. Нічого не треба нести на флешці чи перезапускати."],
      ["Які телевізори підходять?", "Будь-який Smart TV з браузером: Samsung, LG, Android TV, або приставка. На телевізорі відкриваєте tv.sun-hunter.men/tv і вводите шестизначний код із кабінету."],
      ["Чи можна показувати різне меню вранці та ввечері?", "Так. На одному телевізорі може бути до десяти сцен. Кожна має свій час показу і необовʼязковий розклад за годинами, наприклад сніданки з 8:00 до 12:00."],
      ["Скільки це коштує?", "Тариф Free безкоштовний назавжди і має весь функціонал: один телевізор і один логер, усі віджети, власні відеофони й фото, радіо, історія за рік. Pro — 600 ₴ на місяць: те саме на 5 телевізорів і 5 логерів, без брендингу на екрані. Оплата карткою через monobank."],
      ["Які інвертори підтримуються?", "Гібридні інвертори Deye (однофазні SG0xLP1, трифазні SG04LP3 і високовольтні SG01HP3) — через Wi-Fi-стік Solarman, що вже є в інверторі. Felicity (IVEM та інші з Wi-Fi-модулем IOTH2407) і Anenji / SRNE. Рідні застосунки Solarman і FSolar продовжують працювати. Інші бренди підключаємо за запитом у тарифі Max."],
      ["Як підключити інвертор Felicity?", "У кабінеті «Пристрої → Логер Felicity» отримайте команду, вставте її в PowerShell на компʼютері в тій самій Wi-Fi мережі і перезапустіть модуль, коли скрипт попросить. Скрипт сам знайде модуль, привʼяже його до закладу і переведе на наш сервер — нічого не треба шукати в налаштуваннях. Повернути як було можна такою самою командою."],
      ["Які розумні розетки підходять?", "Будь-які розетки, реле, автомати й подовжувачі Tuya / Smart Life (більшість недорогих Wi-Fi розеток). Ви підключаєте свій акаунт через безкоштовний проєкт на platform.tuya.com, а сценарії налаштовуєте в кабінеті. Застосунок Smart Life працює як і раніше."],
      ["У мене інвертор не Deye. Що робити?", "Підключіть станцію через нашого партнера CORDTEH Solar (solar.cordteh.com): вони пишуть драйвери під різні інвертори, а показники зі станції напряму надходять на екран SunHunter TV. Для мереж закладів інші бренди підключаємо й самі в тарифі Max."],
      ["Як швидко щось оголосити в залі?", "Через телеграм-бот закладу: адміністратор видає код у кабінеті, і далі голосове, текст чи фото з телефона за кілька секунд на вибраному телевізорі. Для подій наживо є пряма трансляція з камери телефона."],
      ["Скільки коштує голосовий асистент?", "У SunHunter TV він входить у всі тарифи, зокрема безкоштовний. Окремо ви платите OpenAI або xAI за хвилини розмов зі свого ключа. У кабінеті видно приблизну вартість кожної розмови, а ліміт хвилин на день не дасть витратити зайве."],
      ["Що потрібно гостю, щоб поговорити з асистентом?", "Телефон із камерою та інтернетом. Гість сканує QR-код, дозволяє мікрофон і говорить — застосунок і реєстрація не потрібні. Якщо телевізор не може відтворити голос, він звучить із телефона."],
      ["Що бачить персонал під час відключення світла?", "Червоний банер «світла немає з 14:20», залишок батареї у відсотках і прогноз «вистачить ≈ 3 год 20 хв при поточному споживанні». Увімкнули гриль — прогноз перерахувався одразу."],
      ["Чи можна розгорнути сервіс у себе?", "Так. Код відкритий за ліцензією AGPL-3.0 і лежить на GitHub. Для власного сервера достатньо VDS на 2 ядра і 2 ГБ памʼяті."],
    ],
  },
  diy: { title: "Відкритий код", text: "Проєкт відкритий за ліцензією AGPL-3.0: сервер, кабінет, екран для ТБ і прошивка для ESP8266/ESP32 з підписаними оновленнями. Протокол обміну з інвертором задокументований. Репозиторій:", repo: "deye-dashboard на GitHub" },
  foot: { contact: "Контакт", made: "Зроблено в Україні 🇺🇦" },
};

const en: LandingContent = {
  htmlLang: "en", ogLocale: "en_US",
  meta: {
    title: "Digital menu boards for any Smart TV — SunHunter TV signage",
    description: "Digital menu board and signage software for cafés, shops and offices: menus with prices, scheduled scenes, video backgrounds, QR codes, radio. Plus an AI voice assistant for guests, live solar widgets for Deye and Felicity and smart plug scenarios. Free plan forever, open source.",
    ogTitle: "SunHunter TV — digital menu boards and signage on the TV you already have",
    ogDescription: "Build a screen in the web editor, open one link on the TV. Menus, scheduled scenes, video backgrounds, QR codes, radio, and for solar-powered venues, live battery and blackout runtime.",
    appDescription: "Digital menu board and signage service for cafés, shops and offices on any Smart TV: menus with prices, scheduled scenes, video backgrounds, QR codes, online radio, live streaming from a phone, voice messages and announcements via Telegram, an AI voice assistant for reception and consultations, live solar inverter widgets (Deye, Felicity, Anenji) and Tuya / Smart Life smart plug scenarios.",
  },
  nav: { signage: "Menu board", how: "How it works", features: "Features", live: "Live", voice: "Assistant", energy: "Solar", smart: "Automation", partners: "Partners", pricing: "Pricing", faq: "FAQ", login: "Log in", cabinet: "Dashboard", tryFree: "Try it free", otherLang: "UA", tvApp: "Android TV" },
  hero: {
    eyebrow: "Digital menu board · signage · any Smart TV",
    h1a: "A digital menu board on", h1em: "the TV you already have",
    lead: "Turn the TV on your wall into a menu board: a menu with prices, scenes on a schedule, video backgrounds, QR codes, guest Wi-Fi and radio. Build the screen in a web editor, open one link on the TV, and it stays in sync from then on. If your venue runs on a Deye inverter, the same screen also shows your solar station live and how long you can keep working through a blackout.",
    cta: "Create a screen for free", how: "How it works", openTv: "📺 Open the screen on this TV",
    notes: ["Free plan forever", "No extra hardware", "Open source"],
    tvBar: "SunHunter TV · Main hall", live: "LIVE · updates every 10 s",
    chips: [["🧾", "Menu updated just now"], ["⏱", "Breakfast until 12:00"], ["🔋", "64 % · about 6 h left"]],
    watchLive: "▶ Watch the live demo",
    videoAlt: "SunHunter TV screen on a café TV: a digital menu with prices, video background, solar station readings and a clock",
    imgAlt: "SunHunter TV digital menu board on a café TV: menu with prices over a fireplace video, battery level and a clock",
  },
  signage: {
    kicker: "Menu board and signage", title: "A menu you can update in a minute",
    lead: "Change a price or add a dish in the dashboard and it is on the TV a second later. No USB sticks, no designer, no printing.",
    cards: [
      ["🧾", "Menu with prices", "Sections, items and prices from plain text. Neon-sign or chalkboard looks, 11 fonts, adjustable size and colours to match your venue."],
      ["⏱", "Scenes on a schedule", "Up to ten layouts per TV: breakfast until noon, lunch deals, an evening menu. They rotate by timer or by time of day."],
      ["🎞", "Backgrounds, QR and radio", "30+ looping video backgrounds or your own videos and photos. QR codes for Instagram or guest Wi-Fi, online radio in one click."],
    ],
  },
  how: {
    kicker: "Quick start", title: "How it works",
    steps: [
      ["Build the screen in the dashboard", "Drag widgets on the canvas, type in your menu, pick a background. Changes appear on the TV instantly."],
      ["Open tv.sun-hunter.men/tv on the TV", "Enter the six-digit code from the dashboard. The TV remembers the screen from then on, even after a power cut."],
      ["Optionally connect your inverter", "Three fields on the Solarman Wi-Fi stick settings page, and solar, battery and blackout runtime appear on the screen. The Solarman app keeps working."],
    ],
  },
  features: {
    kicker: "Features and widgets", title: "What goes on the screen",
    bigTag: "Core module", bigTitle: "Your menu",
    bigText: "A multi-section menu with prices in a large, readable font, with colours and a card style to suit your interior. Update it in the dashboard and every TV follows.",
    stats: [["Espresso", "45 ₴"], ["Cappuccino", "65 ₴"], ["Cheesecake", "95 ₴"]],
    cards: [
      ["⏱", "Scenes and schedule", "Several layouts on one TV with a timer and hours of display. Switch a scene off in one click without deleting it."],
      ["🎞", "Video backgrounds", "Fireplace, waterfall, aquarium, rain on the window: 30+ clips licensed for venues, or your own videos and photos."],
      ["🔲", "QR codes", "Guest Wi-Fi in one scan, your menu, Instagram or reviews. Just paste a link or a password."],
      ["📻", "Online radio", "14 Ukrainian stations and 15 genre streams from lo-fi to synthwave, switched from the dashboard without touching the TV."],
      ["🚨", "Air-raid alerts", "The status of your region in Ukraine on screen and a full-screen banner during an alert. No keys or setup, just pick the region."],
      ["🌤", "Weather and tomorrow's sun", "Temperature, wind, sunset, and for solar stations a generation forecast for tomorrow."],
      ["☀", "Live solar readings", "Solar, battery, grid, load and an energy-flow diagram. Updated every 10 seconds."],
      ["📈", "Charts and eco stats", "The day's generation curve on screen, a year of history in the dashboard, monthly solar kWh and CO₂ saved."],
      ["📷", "Security cameras", "Cameras from your venue's recorder on screen, rotating on a timer. The recorder key stays on the server."],
      ["🌐", "Web page in a scene", "Any page full-screen or in a corner: a dashboard, a map, a website. It refreshes on its own schedule."],
    ],
    wide: ["Air-raid alerts", "Weather and tomorrow's sun", "Security cameras"],
  },
  tvApp: {
    kicker: "Android TV app", title: "Video and radio together, on any TV box",
    lead: "Many TV browsers can't play a video background and radio at the same time: one of them gets paused. The SunHunter TV app for Android TV and TV boxes plays the radio outside the page, so the video background and the music run together.",
    cards: [
      ["🎵", "Video background and radio at once", "The radio runs in its own player and doesn't take the video decoder. Sound starts on its own, no remote button press needed."],
      ["⚡", "Starts with the TV", "When the TV is switched on, the screen opens by itself and never dims or sleeps. If the internet drops, the page reconnects on its own."],
      ["🔒", "The same screen as in the browser", "Enter the six-digit code once and the app remembers the screen. Changes from the dashboard arrive just as instantly."],
    ],
    download: "Download the app", downloadNote: "APK for Android TV and TV boxes, 0.6 MB · tv.sun-hunter.men/android",
    openTv: "Open the screen in the TV browser",
    tvNote: "No need to type a long address on the TV: open tv.sun-hunter.men and press “Open the screen on this TV”.",
  },
  energy: {
    kicker: "For solar-powered venues", title: "When the power goes out",
    lead: "If your venue runs on a Deye, Felicity or Anenji hybrid inverter, the screen answers the staff's main question by itself: how long can we keep going?",
    cards: [
      ["⚡", "Grid down: the screen shows it at once", "The grid widget turns red: \"power is out, running on battery\". You can pin a dedicated scene for the duration of an outage."],
      ["🔋", "Hours left", "Remaining battery and an estimate such as \"about 3 h 20 min at the current load\". Below 40% it turns yellow, near the minimum it turns red."],
      ["🍳", "What is safe to switch on", "Live consumption: turn on the grill or the boiler and both the number and the estimate change right away. Staff decide what can wait."],
      ["🔌", "Deye, Felicity, Anenji", "Deye through the Solarman Wi-Fi stick already in the inverter. Felicity (IVEM and others with the IOTH2407 module) with one command from the dashboard: a script finds the module on the venue's network, and the FSolar app keeps working. Anenji / SRNE through their Wi-Fi logger."],
    ],
  },
  live: {
    kicker: "Live from your phone", title: "Tell the room something right now",
    lead: "The manager's phone becomes the venue's remote: a live stream, a voice announcement or a banner on the right TVs within seconds.",
    cards: [
      ["📹", "Live stream from a camera", "Open the stream in the dashboard on a phone or a laptop and the camera and microphone are on your TVs. Under a second of delay on modern TVs, no apps needed. Turn the stream scene on only when you need it."],
      ["🎙", "Voice messages via Telegram", "Record a voice message in the venue's bot: the TV plays a chime, your voice and a banner with your name. Radio and the live stream dip while it plays. Access is granted with a code from the dashboard."],
      ["✍️", "Announcements and backgrounds via Telegram", "Text becomes a large banner on screen. A photo or video goes straight into the venue's backgrounds, and the bot offers to put it on the TV you choose."],
    ],
    points: [
      "Stream straight from the browser on a phone or laptop, no apps; switch between front and back cameras mid-stream",
      "For a studio picture use OBS: the same stream over WHIP, with a key from the dashboard",
      "Modern TVs play the stream with under a second of delay; older ones (Tizen, old TV sticks) fall back to HLS automatically, about 4 s",
      "Off air, the screen shows a placeholder or nothing; once you go live, the stream scene picks it up and the radio goes quiet",
      "Your network monitoring system can push text or audio to the screen through a webhook, just like voice messages from the bot",
    ],
  },
  voice: {
    kicker: "AI voice assistant", title: "Guests ask, the screen answers out loud",
    lead: "A guest scans the QR code on the TV and their phone becomes the microphone. The assistant talks about your menu and services, shows things on the screen and calls a person when one is needed.",
    demo: { label: "Example of a conversation with the voice assistant", tvBar: "SunHunter TV · Reception", live: "Talking", battery: "Battery", charge: "charging 900 W", name: "Reception", answer: "The grid is on and the battery is at 78%.", greeting: "Hello! How can I help?", question: "Show me how much battery is left", speaking: "Speaking", mic: "Microphone", pause: "Interrupt", end: "End" },
    cards: [
      ["🎤", "Scan and talk", "No apps or sign-up: the QR code on the screen, a start button and microphone access. The assistant speaks Ukrainian by default and switches to the guest's language. The voice comes from the TV or the phone, and guests can interrupt it."],
      ["🖥", "Shows it on the big screen", "\"Show the menu\", \"show the yard camera\", \"show the map\": the assistant puts widgets up next to itself. Scenes stop rotating during the conversation, then the screen goes back to its usual show."],
      ["🙋", "Knows the venue, calls a person", "It answers from your instructions, the current menu with prices, the grid and battery status and air-raid alerts. If a guest needs staff or a booking, it sends your team a Telegram message."],
    ],
    examplesTitle: "What guests can ask",
    examples: ["What do you have without lactose?", "How much is a cappuccino?", "I'm here for a meeting, please call the manager", "How long will the battery last?", "Show the parking camera", "Is there an air alert right now?"],
    points: [
      "Templates for a reception, a consultant and a café: fill in the address, hours and services, pick a voice, and the QR code is on the screen",
      "Connect your own services over HTTPS: free booking slots, stock, order status",
      "The assistant only shows widgets from that screen, and from switched-off scenes only those you have named for it",
      "The QR code changes every minute, and you set limits on conversation length and minutes per day",
      "We don't keep recordings; a guest's words appear only on their own phone, not on the venue's screen",
    ],
    note: "You need your own OpenAI or xAI key: you pay that service directly for conversations, with no markup from us. Voice is processed by the service you choose. The dashboard shows an approximate cost for each conversation.",
  },
  smart: {
    kicker: "Tuya / Smart Life smart plugs", title: "The boiler switches itself off when the power goes",
    lead: "Connect your Tuya cloud once and the venue's plugs, relays and breakers appear in the dashboard as tiles showing on, off or offline. Then add scenarios: the server watches the inverter, the clock and air alerts and switches appliances for you.",
    cards: [
      ["⚡", "Grid down: shed the load", "The boiler, air conditioner and floor heating switch off as soon as the inverter goes to battery and back on when the grid returns. The battery keeps the till, the lights and the coffee going."],
      ["☀", "Put surplus sun to work", "Battery full and the panels give over 2.5 kW? A scenario turns on the boiler or the EV charger and switches it off when a cloud comes. Thresholds have a margin, so plugs don't flap."],
      ["🕒", "Schedules and air alerts", "A sign from 18:00 to 23:00 on weekdays only, a heater at night, everything off during an air alert in your community: combine conditions any way you like."],
    ],
    examplesTitle: "Example scenarios",
    examples: [
      "grid down → turn off the boiler and AC; grid back → turn them on",
      "battery < 30% → turn off floor heating",
      "sun > 2.5 kW and battery > 90% and 10:00–16:00 → turn on the boiler",
      "load > 8 kW → turn off the EV charger",
      "air alert in your community → turn off the sign",
      "Mon–Fri 07:00–09:00 → turn on the coffee machine",
    ],
    note: "You need a free cloud project on platform.tuya.com linked to your Smart Life account; the dashboard walks you through it. Commands go through the cloud, so the plug and the router must be powered from the inverter output.",
  },
  partners: {
    kicker: "Partners", title: "Working together",
    lead: "Integrations that do more with your solar station: data flows in directly, no extra hardware.",
    items: [{
      name: "CORDTEH Solar", url: "https://solar.cordteh.com/en/", logo: "/landing/partners/cordteh.svg", tag: "Solar station monitoring",
      text: "Cloud monitoring and automation for solar stations, on your phone. We built a direct link: station readings from CORDTEH Solar flow to SunHunter TV screens, and showing them is a single switch in their dashboard.",
      points: ["Live solar, battery and consumption on a Smart TV, next to the venue's menu", "Blackout preparation by the outage schedule and charging on cheap tariffs", "A driver for your inverter if there isn't one yet, not just Deye", "Telegram alerts for outages, battery level and faults"],
      cta: "solar.cordteh.com",
    }],
  },
  pricing: {
    kicker: "Transparent pricing", title: "Pricing",
    lead: "The code is open, so you can run it on your own server. The paid plan is priced on purpose at no more than renting that server.",
    forever: " / forever", perMonth: " / month", badge: "Most popular", onRequest: "on request",
    proNote: "About $15. Six months for 3000 ₴ (one month free), a year for 6000 ₴ (two months free)",
    free: ["1 TV and 1 inverter logger", "Every feature: menu, scenes, own videos and photos, radio", "One year of history and charts", "A small SunHunter TV badge and a QR plaque every 10 minutes"],
    pro: ["Up to 5 TVs and 5 loggers", "Every feature, same as Free", "No branding on screen", "Priority support"],
    max: ["Chains: up to 50 TVs and loggers", "Other inverter brands", "Custom widgets and branding", "Priority support"],
    start: "Get started", goPro: "Get Pro", discuss: "Contact us", payNote: "Card payment in the dashboard via monobank",
  },
  faq: {
    kicker: "FAQ", title: "What to know before you start",
    items: [
      ["Do I need an inverter or a solar station?", "No. The digital menu, scenes, video backgrounds, QR codes, radio, weather and alerts work on any TV with no hardware at all. Solar widgets are an extra for venues with a Deye inverter."],
      ["How do I update the menu?", "In the dashboard, from a phone or a computer: change the text, a price or a scene, press Save, and a second later the new menu is on the TV. Nothing to carry on a USB stick, nothing to restart."],
      ["Which TVs are supported?", "Any Smart TV with a browser: Samsung, LG, Android TV, or a TV stick. Open tv.sun-hunter.men/tv on the TV and enter the six-digit code from the dashboard."],
      ["Can I show a different menu in the morning and in the evening?", "Yes. One TV can have up to ten scenes. Each has its own display time and an optional schedule, for example breakfast from 8:00 to 12:00."],
      ["How much does it cost?", "The Free plan is free forever with every feature: one TV and one logger, all widgets, your own videos and photos, radio, a year of history. Pro is 600 UAH per month (about $15): the same for 5 TVs and 5 loggers, with no branding on screen."],
      ["Which inverters are supported?", "Deye hybrid inverters (single-phase SG0xLP1, three-phase SG04LP3 and high-voltage SG01HP3) through the Solarman Wi-Fi stick the inverter already has. Felicity (IVEM and others with the IOTH2407 Wi-Fi module) and Anenji / SRNE. The vendor apps, Solarman and FSolar, keep working. Other brands on request in the Max plan."],
      ["How do I connect a Felicity inverter?", "In the dashboard, open Devices → Felicity logger, copy the command, paste it into PowerShell on a computer on the same Wi-Fi and restart the module when the script asks. The script finds the module, links it to your venue and points it at our server; there is nothing to look up in settings. The same kind of command puts it back."],
      ["Which smart plugs work?", "Any Tuya / Smart Life plugs, relays, breakers and power strips (most inexpensive Wi-Fi plugs). You connect your own account through a free project on platform.tuya.com and set up scenarios in the dashboard. The Smart Life app keeps working as before."],
      ["My inverter isn't a Deye. What can I do?", "Connect your station through our partner CORDTEH Solar (solar.cordteh.com): they write drivers for different inverters, and the station's readings flow directly to your SunHunter TV screen. For venue chains we also connect other brands ourselves on the Max plan."],
      ["How do I announce something in the room quickly?", "Through the venue's Telegram bot: the manager issues a code in the dashboard, and from then on a voice message, text or photo from a phone is on the chosen TV within seconds. For live events there is a live stream from the phone's camera."],
      ["How much does the voice assistant cost?", "It is included in every SunHunter TV plan, including Free. You pay OpenAI or xAI separately for conversation minutes on your own key. The dashboard shows an approximate cost for each conversation, and a daily minute limit keeps spending in check."],
      ["What does a guest need to talk to the assistant?", "A phone with a camera and internet access. The guest scans the QR code, allows the microphone and talks, with no app or sign-up. If the TV can't play the voice, it comes from the phone."],
      ["What do staff see during a blackout?", "A red banner \"no grid power since 14:20\", the remaining battery in percent and an estimate \"about 3 h 20 min at the current load\". Turn on the grill and the estimate is recalculated at once."],
      ["Can I self-host it?", "Yes. The code is open source under AGPL-3.0 on GitHub. A VDS with 2 cores and 2 GB of RAM is enough."],
    ],
  },
  diy: { title: "Open source", text: "The project is open under AGPL-3.0: server, dashboard, TV screen and firmware for ESP8266/ESP32 with signed updates. The inverter protocol is documented. Repository:", repo: "deye-dashboard on GitHub" },
  foot: { contact: "Contact", made: "Made in Ukraine 🇺🇦" },
};

export const CONTENT: Record<Lang, LandingContent> = { uk, en };
