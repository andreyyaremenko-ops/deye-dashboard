/** Панель властивостей вибраного віджета: спільні поля (пристрій, позиція) + специфічні для типу. */
import type { ReactNode } from "react";
import { MENU_FONTS, MENU_FONT_SIZE, MENU_LOOKS, NEON_SIGN_FLICKER, NEON_SURFACES, menuStyle, neonSignStyle } from "@deye/shared/menu";
import { VIZ_MODES, VIZ_SENS, VIZ_THEMES } from "@deye/shared/spectrum";
import { OUTAGE_GROUPS, OUTAGE_REGIONS } from "@deye/shared/outages";
import { ASSISTANT_PALETTES, isShowable } from "@deye/shared/assistant";
import type { AssistantRow, Device, LiveStream, MenuSummary, NvrCamera } from "../api.ts";
import { Field } from "../components/ui.tsx";
import { kindOf, type Widget } from "./widgetTypes.ts";

type Theme = "dark" | "light";
type Props = Record<string, unknown>;
interface Ctx { p: Props; set: (patch: Props) => void; theme: Theme; menus: MenuSummary[]; cameras: NvrCamera[]; streams: LiveStream[]; assistants: AssistantRow[] }

export function WidgetSettings({ widget, devices, menus = [], cameras = [], streams = [], assistants = [], theme, onChange }: { widget: Widget; devices: Device[]; menus?: MenuSummary[]; cameras?: NvrCamera[]; streams?: LiveStream[]; assistants?: AssistantRow[]; theme: Theme; onChange: (w: Widget) => void }) {
  const p = widget.props ?? {};
  const ctx: Ctx = { p, set: (patch) => onChange({ ...widget, props: { ...p, ...patch } }), theme, menus, cameras, streams, assistants };
  const pos = (k: "x" | "y" | "w" | "h") => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...widget, [k]: +e.currentTarget.value });
  return <>
    {(kindOf(widget.type)?.needsDevice || (kindOf(widget.type)?.optionalDevice && devices.length > 0)) && <Field label="Пристрій">
      <select value={widget.deviceId ?? ""} onChange={(e) => onChange({ ...widget, deviceId: e.currentTarget.value || undefined })}>
        {kindOf(widget.type)?.optionalDevice && <option value="">без пристрою</option>}
        {devices.map((d) => <option key={d.id} value={d.id}>{d.name ?? d.id}</option>)}
      </select></Field>}
    {SETTINGS[widget.type]?.(ctx)}
    {assistants.length > 0 && isShowable(widget.type) && <Field label="Назва для асистента (необовʼязково)">
      <input value={String(p.agentName ?? "")} maxLength={80} placeholder={widget.type === "web" ? "Карта тривог" : "як гість це назве"} title="Голосовий асистент показує цей віджет на прохання гостя. З вимкнених сцен — лише віджети з такою назвою." onChange={(e) => ctx.set({ agentName: e.currentTarget.value })} /></Field>}
    <div className="row quad">
      <Field label="X %"><input type="number" value={widget.x} onChange={pos("x")} /></Field>
      <Field label="Y %"><input type="number" value={widget.y} onChange={pos("y")} /></Field>
      <Field label="Ш %"><input type="number" value={widget.w} onChange={pos("w")} /></Field>
      <Field label="В %"><input type="number" value={widget.h} onChange={pos("h")} /></Field>
    </div>
  </>;
}

// ---------------- елементи форми, привʼязані до props

function Select({ ctx, k, label, options, fallback }: { ctx: Ctx; k: string; label: string; options: [string, string][]; fallback: string }) {
  return <Field label={label}><select value={String(ctx.p[k] ?? fallback)} onChange={(e) => ctx.set({ [k]: e.currentTarget.value })}>
    {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
  </select></Field>;
}
/** Булеве поле як select із двома підписами; true — перший варіант. */
function Toggle({ ctx, k, label, on, off, fallback = true }: { ctx: Ctx; k: string; label: string; on: string; off: string; fallback?: boolean }) {
  const v = ctx.p[k] === undefined ? fallback : ctx.p[k] !== false;
  return <Field label={label}><select value={v ? "1" : "0"} onChange={(e) => ctx.set({ [k]: e.currentTarget.value === "1" })}>
    <option value="1">{on}</option><option value="0">{off}</option>
  </select></Field>;
}
function Text({ ctx, k, label, placeholder }: { ctx: Ctx; k: string; label: string; placeholder?: string }) {
  return <Field label={label}><input value={String(ctx.p[k] ?? "")} onChange={(e) => ctx.set({ [k]: e.currentTarget.value })} placeholder={placeholder} /></Field>;
}
const Card = (ctx: Ctx) => <Toggle ctx={ctx} k="card" label="Картка" on="з фоном" off="без фону" />;
/** Оформлення меню: зміна підставляє шрифт оформлення і скидає власні кольори — далі їх можна міняти як завжди. */
const Look = (ctx: Ctx) => <Field label="Оформлення">
  <select value={menuStyle(ctx.p, ctx.theme).look} onChange={(e) => {
    const l = MENU_LOOKS.find((x) => x.id === e.currentTarget.value) ?? MENU_LOOKS[0];
    ctx.set({ look: l.id, font: l.font, color: "", accent: "", frame: "none" });
  }}>
    {MENU_LOOKS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
  </select>
</Field>;
/** Рамка з каталогу оформлення: неонові трубки чи крейда від руки; у звичайного поля немає. */
const Frame = (ctx: Ctx) => {
  const st = menuStyle(ctx.p, ctx.theme);
  const list = MENU_LOOKS.find((l) => l.id === st.look)?.frames ?? [];
  if (!list.length) return null;
  return <Field label={st.look === "chalk" ? "Крейдяна рамка" : "Неонова рамка"}><select value={st.frame} onChange={(e) => ctx.set({ frame: e.currentTarget.value })}>
    {list.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
  </select></Field>;
};
/** Фон неону чи дошки; у звичайного оформлення поля немає. */
const Surface = (ctx: Ctx) => {
  const st = menuStyle(ctx.p, ctx.theme);
  const list = MENU_LOOKS.find((l) => l.id === st.look)?.surfaces ?? [];
  if (!list.length || ctx.p.card === false) return null;
  return <Field label={st.look === "chalk" ? "Дошка" : "Стіна"}><select value={st.surface ?? ""} onChange={(e) => ctx.set({ surface: e.currentTarget.value })}>
    {list.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
  </select></Field>;
};
const Hint = ({ children }: { children: ReactNode }) => <p className="muted small">{children}</p>;

/** Вибір кольору з можливістю повернутись до кольору теми (null). */
function ColorField({ label, value, fallback, onChange }: { label: string; value: string | null; fallback: string; onChange: (v: string | null) => void }) {
  return <Field label={label}>
    <span className="colorfield">
      <input type="color" value={value ?? fallback} onChange={(e) => onChange(e.currentTarget.value)} />
      <span className="muted small">{value ?? "як у теми"}</span>
      {value && <button type="button" className="btn btn-ghost btn-xs" onClick={() => onChange(null)} title="Скинути до кольору теми">×</button>}
    </span>
  </Field>;
}

// ---------------- специфічні панелі

const HEX = /^#[0-9a-f]{6}$/i;
/** Непрозорість картки меню у %; без власного значення — стандарт теми. */
const bgAlpha = (p: Props, theme: Theme) => { const v = Number(p.bgAlpha); return p.bgAlpha !== undefined && p.bgAlpha !== "" && Number.isFinite(v) ? v : theme === "light" ? 70 : 55; };

/** Вибір прямої трансляції організації (віджети live і avatar): pathId + назва трансляції в nameKey. */
function StreamField({ ctx, label = "Трансляція", empty = "— виберіть —", nameKey = "name" }: { ctx: Ctx; label?: string; empty?: string; nameKey?: string }) {
  const cur = String(ctx.p.pathId ?? "");
  const known = ctx.streams.some((s) => s.pathId === cur);
  return <Field label={label}>
    {ctx.streams.length === 0
      ? <p className="muted small">Ще немає трансляцій — створіть у розділі «Трансляції».</p>
      : <select value={cur} onChange={(e) => { const s = ctx.streams.find((x) => x.pathId === e.currentTarget.value); ctx.set({ pathId: s?.pathId ?? "", [nameKey]: s?.name ?? "" }); }}>
        <option value="">{empty}</option>
        {ctx.streams.map((s) => <option key={s.id} value={s.pathId}>{s.name}{s.online ? " · в ефірі" : ""}</option>)}
        {cur && !known && <option value={cur}>видалена трансляція</option>}
      </select>}
  </Field>;
}

const SETTINGS: Partial<Record<Widget["type"], (ctx: Ctx) => ReactNode>> = {
  qr: (ctx) => <>
    <Select ctx={ctx} k="mode" label="Тип" fallback="url" options={[["url", "посилання"], ["wifi", "Wi-Fi для гостей"]]} />
    {ctx.p.mode === "wifi" ? <>
      <Text ctx={ctx} k="ssid" label="Назва мережі (SSID)" />
      <Text ctx={ctx} k="password" label="Пароль" />
      <div className="row small">
        <Select ctx={ctx} k="auth" label="Захист" fallback="WPA" options={[["WPA", "WPA/WPA2"], ["WEP", "WEP"], ["nopass", "без пароля"]]} />
        <Toggle ctx={ctx} k="showPassword" label="Пароль на екрані" on="показувати" off="лише QR" />
      </div>
    </> : <Text ctx={ctx} k="url" label="Посилання" />}
    <Text ctx={ctx} k="caption" label="Підпис" />
    {Card(ctx)}
  </>,
  assistant: (ctx) => {
    const cur = String(ctx.p.assistantId ?? "");
    return <>
      <Field label="Асистент">{ctx.assistants.length === 0 && !cur
        ? <p className="muted small">Ще немає асистентів — створіть у розділі «Асистент».</p>
        : <select value={cur} onChange={(e) => { const a = ctx.assistants.find((x) => x.id === e.currentTarget.value); ctx.set({ assistantId: a?.id ?? "", name: a?.name ?? "" }); }}>
          <option value="">— виберіть —</option>
          {ctx.assistants.map((a) => <option key={a.id} value={a.id}>{a.name}{a.enabled ? "" : " · вимкнений"}</option>)}
          {cur && !ctx.assistants.some((a) => a.id === cur) && <option value={cur}>{String(ctx.p.name ?? "") || "інший асистент"}</option>}
        </select>}</Field>
      <Text ctx={ctx} k="caption" label="Підпис під QR" placeholder="Скануйте й говоріть" />
      <div className="row small">
        <Select ctx={ctx} k="palette" label="Кольори анімації" fallback="aurora" options={ASSISTANT_PALETTES.map((x) => [x.id, x.label] as [string, string])} />
        <Toggle ctx={ctx} k="takeover" label="Під час розмови" on="окрема сцена" off="сцена не міняється" />
        <Toggle ctx={ctx} k="subtitles" label="Текст відповіді" on="показувати" off="ні" />
        {Card(ctx)}
      </div>
      <Hint>Гість сканує QR телефоном, дозволяє мікрофон і розмовляє; на екрані рухається анімація. Промпт, ключі, тули й звідки звучить голос — у розділі «Асистент». Слова гостя на екрані не показуються. Під час розмови сцени не гортаються. На прохання гостя асистент виводить поруч віджети цього екрана (тул «Показувати на екрані»): щоб мати їх під рукою, але не в ротації, складіть їх у вимкнену сцену й дайте «Назву для асистента».</Hint>
    </>;
  },
  avatar: (ctx) => <>
    <div className="row small"><Text ctx={ctx} k="name" label="Імʼя аватара" placeholder="Соня" />{Card(ctx)}</div>
    <Text ctx={ctx} k="caption" label="Підпис під QR" placeholder="Відскануйте й поговоріть зі мною" />
    <StreamField ctx={ctx} label="Відео аватара (необовʼязково)" empty="— без відео: анімоване коло —" nameKey="streamName" />
    <Hint>Відео — пряма трансляція з ноута закладу (OBS захоплює вікно UE5 зі звуком, див. README агента). Поки вона в ефірі, віджет показує її, а голос іде зі стріму; без ефіру — анімоване коло й голос окремим файлом.</Hint>
    <Hint>Гість сканує QR телефоном і говорить, затиснувши кнопку; аватар відповідає голосом через телевізор і текстом на екрані. Він знає меню з віджетів цього екрана, стан світла й батареї та тривогу. Працює, поки на ноуті закладу запущено агента аватара; без нього віджет показує «Зараз відпочиваю». Голос на ТБ звучить із гучністю сповіщень і потребує, щоб звук було дозволено кнопкою пульта.</Hint>
  </>,
  web: (ctx) => <>
    <Text ctx={ctx} k="url" label="Адреса сторінки" placeholder="https://… або /ext/<назва>/" />
    <p className="muted small">Сторінка має віддаватись по https і дозволяти показ у фреймі. Сторінки лише з http — через проксі сервера (/ext/…).</p>
    <Field label="Перезавантажувати, хв (0 — ні)"><input type="number" min={0} max={1440} value={Number(ctx.p.refreshMin ?? 0)} onChange={(e) => ctx.set({ refreshMin: Math.max(0, +e.currentTarget.value) })} /></Field>
  </>,
  alert: (ctx) => <Toggle ctx={ctx} k="overlay" label="Під час тривоги" on="банер на весь екран" off="лише картка" />,
  outage_schedule: (ctx) => <>
    <div className="row small">
      <Select ctx={ctx} k="region" label="Регіон" fallback="kyiv-region" options={OUTAGE_REGIONS.map((r) => [r.id, r.label] as [string, string])} />
      <Select ctx={ctx} k="group" label="Черга" fallback="1.1" options={OUTAGE_GROUPS.map((g) => [g, `черга ${g}`] as [string, string])} />
    </div>
    <div className="row small"><Text ctx={ctx} k="title" label="Заголовок" placeholder="Графік відключень" />{Card(ctx)}</div>
    <Hint>Графіки погодинних відключень ДТЕК: що зараз, коли наступне відключення чи увімкнення, смуги на сьогодні й завтра. Свою чергу можна знайти за адресою на сайті ДТЕК свого регіону. Джерело — відкрите дзеркало сайтів ДТЕК (outage-data-ua), оновлюється кожні 5 хвилин. Інші області додамо згодом.</Hint>
  </>,
  outage: (ctx) => <>
    <Toggle ctx={ctx} k="hideWhenOk" label="Коли світло є" on="ховати банер" off="показувати «Світло є»" />
    <Text ctx={ctx} k="note" label="Примітка під час відключення (необовʼязково)" placeholder="Кава і Wi-Fi працюють як зазвичай" />
  </>,
  flow: (ctx) => <>
    <Select ctx={ctx} k="skin" label="Вигляд" fallback="orbit" options={[["orbit", "схема: вузли навколо інвертора"], ["cards", "картки: джерела вгорі, споживачі внизу"], ["gauge", "кільце: звідки береться споживання"], ["sankey", "потоки: стрічки джерело → споживач"], ["strip", "рядок зі стрілками"], ["bars", "смуги"]]} />
    <div className="row small"><Text ctx={ctx} k="title" label="Заголовок" placeholder="Потік енергії" />{Card(ctx)}</div>
    <Text ctx={ctx} k="genLabel" label="Підпис GEN-порту" placeholder="Мікроінвертор" />
    <Hint>Орієнтовний розмір: схема 30×42 %, картки 34×44 %, кільце 26×46 %, потоки 38×30 %, рядок 50×14 %, смуги 26×24 %. Автономія в підсумку зʼявиться, якщо в пристрої вказано ємність батареї. Окреме джерело на GEN-порту (мікроінвертор, генератор) додається саме, якщо інвертор його бачить.</Hint>
  </>,
  spectrum: (ctx) => <>
    <div className="row small"><Text ctx={ctx} k="title" label="Заголовок" placeholder="Зараз грає" />{Card(ctx)}</div>
    <div className="row small">
      <Select ctx={ctx} k="mode" label="Режим" fallback="bars" options={VIZ_MODES.map((m) => [m.id, m.label] as [string, string])} />
      <Select ctx={ctx} k="theme" label="Кольори" fallback="ember" options={VIZ_THEMES.map((t) => [t.id, t.name] as [string, string])} />
    </div>
    <div className="row small">
      <Field label={`Чутливість ${Number(ctx.p.sensitivity ?? VIZ_SENS.default).toFixed(1)}`}>
        <input type="range" min={VIZ_SENS.min} max={VIZ_SENS.max} step={0.1} value={Number(ctx.p.sensitivity ?? VIZ_SENS.default)} onChange={(e) => ctx.set({ sensitivity: +e.currentTarget.value })} />
      </Field>
      <Toggle ctx={ctx} k="showName" label="Назва станції" on="показувати" off="приховати" />
    </div>
    <Hint>Показує звук радіо цього екрана — увімкніть радіо в налаштуваннях екрана. Станції без CORS ми програємо через свій сервер, щоб дістати спектр; якщо звуку немає, віджет плавно анімує сам і пише «без спектра». Орієнтовний розмір 34×26 %.</Hint>
  </>,
  live: (ctx) => <>
      <StreamField ctx={ctx} />
      <div className="row small">
        <Toggle ctx={ctx} k="sound" label="Звук" on="зі звуком (радіо на паузі)" off="без звуку" />
        <Select ctx={ctx} k="fit" label="Кадр" fallback="contain" options={[["contain", "вмістити цілком"], ["cover", "заповнити картку"]]} />
      </div>
      <div className="row small">
        <Select ctx={ctx} k="whenOff" label="Коли ефіру немає" fallback="card" options={[["card", "показувати «не в ефірі»"], ["hide", "ховати віджет"]]} />
        {Card(ctx)}
      </div>
      <Hint>Ведучий відкриває «Трансляції» на телефоні чи ноутбуці й натискає «Почати» — телевізор підхопить ефір за кілька секунд сам. Поки ефір зі звуком, радіо екрана на паузі. Для повного екрана — окрема сцена 100×100. На телевізорах, що тягнуть лише один медіаелемент, відеофон стане кадром.</Hint>
    </>,
  camera: (ctx) => {
    const chosen = Array.isArray(ctx.p.cameras) ? (ctx.p.cameras as unknown[]).map(String) : [];
    const names = Array.isArray(ctx.p.names) ? (ctx.p.names as unknown[]).map(String) : [];
    const toggle = (id: string) => ctx.set({ cameras: chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id] });
    return <>
      <div className="row small"><Text ctx={ctx} k="title" label="Заголовок" placeholder="Камери" />{Card(ctx)}</div>
      <Field label={`Камери${chosen.length ? ` (${chosen.length})` : ""}`}>
        {ctx.cameras.length === 0
          ? <p className="muted small">NVR не налаштований або не віддав камер — див. «Камери (NVR)» на сторінці організації.</p>
          : <div className="camlist">{ctx.cameras.map((c) => {
            const n = chosen.indexOf(c.id);
            return <label key={c.id} className={c.online ? "" : "off"}>
              <input type="checkbox" checked={n >= 0} onChange={() => toggle(c.id)} />
              <span>{c.id}</span>
              {n >= 0 && <b>{n + 1}</b>}
              {!c.online && <i>офлайн</i>}
            </label>;
          })}</div>}
      </Field>
      <div className="row small">
        {chosen.length > 1 && <Field label="Зміна камери, с"><input type="number" min={5} max={600} value={Number(ctx.p.rotateS ?? 20)} onChange={(e) => ctx.set({ rotateS: Math.max(0, +e.currentTarget.value) })} /></Field>}
        <Select ctx={ctx} k="fit" label="Кадр" fallback="cover" options={[["cover", "заповнити картку"], ["contain", "вмістити цілком"]]} />
        <Select ctx={ctx} k="quality" label="Потік" fallback="sub" options={[["sub", "додатковий (легкий)"], ["main", "основний (важкий)"]]} />
      </div>
      {ctx.p.quality === "main" && <Hint>Основний потік — це повний кадр камери: у типового 4-мегапіксельного реєстратора 2688×1520 і ~5 Мбіт/с на камеру замість ~0.1 Мбіт/с. Трафік іде через наш сервер, а старі телевізори такий кадр можуть не витягнути. Для віджета на частину екрана додаткового зазвичай досить.</Hint>}
      {chosen.length > 0 && <Field label="Підписи камер (по одному на рядок, у порядку вибору)">
        <textarea rows={Math.min(4, chosen.length)} value={names.join("\n")} onChange={(e) => ctx.set({ names: e.currentTarget.value.split(/\r?\n/) })} placeholder={chosen.join("\n")} />
      </Field>}
      <Hint>Потік іде через наш сервер, ключ NVR на телевізор не потрапляє. Орієнтовний розмір 44×34 %. На телевізорах, що тягнуть лише один медіаелемент, відеофон автоматично стане кадром.</Hint>
    </>;
  },
  mppt: (ctx) => {
    const names = Array.isArray(ctx.p.names) ? (ctx.p.names as unknown[]).map(String) : [];
    return <>
      <div className="row small"><Text ctx={ctx} k="title" label="Заголовок" placeholder="Стрінги" />{Card(ctx)}</div>
      <Toggle ctx={ctx} k="showVA" label="Вольти й ампери" on="показувати" off="лише кіловати" />
      <Field label="Назви входів (по одній на рядок, у порядку MPPT 1…4)">
        <textarea rows={4} value={names.join("\n")} onChange={(e) => ctx.set({ names: e.currentTarget.value.split(/\r?\n/) })} placeholder={"Дах південь\nДах захід"} />
      </Field>
      <Hint>Генерація кожного входу панелей окремо. Входи, яких немає або не підключені, ховаються. Орієнтовний розмір 34×30 %.</Hint>
    </>;
  },
  weather: () => <Hint>Прогноз генерації на завтра зʼявиться, якщо в пристрої вказано потужність панелей (kWp).</Hint>,
  chart: (ctx) => <Field label="Період"><select value={String(ctx.p.hours ?? 24)} onChange={(e) => ctx.set({ hours: Number(e.currentTarget.value) })}>
    <option value="24">24 години</option><option value="72">3 доби</option><option value="168">тиждень</option></select></Field>,
  menu: (ctx) => {
    const st = menuStyle(ctx.p, ctx.theme);
    const themeFg = ctx.theme === "light" ? "#10203a" : "#ffffff";
    const chosen = ctx.menus.find((m) => m.id === ctx.p.menuId);
    return <>
      <Field label="Меню закладу">
        <select value={String(ctx.p.menuId ?? "")} onChange={(e) => ctx.set({ menuId: e.currentTarget.value })}>
          <option value="">— оберіть меню —</option>
          {ctx.menus.map((m) => <option key={m.id} value={m.id}>{m.name}{m.status === "published" ? "" : " (чернетка)"}</option>)}
        </select>
      </Field>
      {chosen && chosen.status !== "published" && <Hint>Це меню ще не підтверджене — на телевізорі воно зʼявиться після публікації в розділі «Меню».</Hint>}
      {!ctx.menus.length && <Hint>Меню ще немає. Створіть його в розділі «Меню»: сфотографуйте паперове — позиції розпізнаються автоматично.</Hint>}
      <Text ctx={ctx} k="title" label="Заголовок" placeholder={chosen?.name ?? "Меню"} />
      {Look(ctx)}
      {st.look !== "standard" && <Hint>{st.look === "neon" ? "Назви світяться «Кольором тексту», заголовок і ціни — другим кольором; рамки фото чергують блакитний, рожевий і жовтий. Неонова рамка бере ті самі два кольори." : "Текст зернистий, як крейда; фото — як приклеєні до дошки картки. Крейдяна рамка малюється кольором тексту, завитки — кольором заголовка."}</Hint>}
      <div className="row small">
        <Toggle ctx={ctx} k="photos" label="Фото страв" on="показувати" off="лише текст" />
        <Select ctx={ctx} k="outOfStock" label="Коли позиція закінчилась" fallback="hide" options={[["hide", "ховати"], ["strike", "перекреслювати"]]} />
      </div>
      <div className="row small">
        <Select ctx={ctx} k="columns" label="Колонок" fallback="0" options={[["0", "автоматично"], ["2", "2"], ["3", "3"], ["4", "4"]]} />
        <Field label={`Розділ на екрані ${Number(ctx.p.sectionS ?? 15)} с`}>
          <input type="range" min={5} max={60} step={5} value={Number(ctx.p.sectionS ?? 15)} onChange={(e) => ctx.set({ sectionS: +e.currentTarget.value })} />
        </Field>
      </div>
      <div className="row small">
        <Field label="Шрифт"><select value={st.fontId} onChange={(e) => ctx.set({ font: e.currentTarget.value })} style={{ fontFamily: st.fontFamily }}>
          {MENU_FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.family }}>{f.label}</option>)}
        </select></Field>
        <Field label={`Розмір ${st.fontSize.toFixed(1)}`}><input type="range" min={MENU_FONT_SIZE.min} max={MENU_FONT_SIZE.max} step={MENU_FONT_SIZE.step} value={st.fontSize} onChange={(e) => ctx.set({ fontSize: +e.currentTarget.value })} /></Field>
      </div>
      <div className="row small">
        <ColorField label="Колір тексту" value={st.color} fallback={themeFg} onChange={(v) => ctx.set({ color: v ?? "" })} />
        <ColorField label="Заголовок і ціни" value={st.accent} fallback={st.color ?? themeFg} onChange={(v) => ctx.set({ accent: v ?? "" })} />
      </div>
      <div className="row small">{Card(ctx)}{Surface(ctx)}</div>
      {st.look !== "standard" && <div className="row small">{Frame(ctx)}</div>}
      <Hint>Ціни й наявність беруться з розділу «Меню» і оновлюються на телевізорі одразу. Орієнтовний розмір 46×62 %.</Hint>
    </>;
  },
  neon_sign: (ctx) => {
    const st = neonSignStyle(ctx.p);
    return <>
      <Field label="Напис (до 4 рядків)">
        <textarea rows={2} value={String(ctx.p.text ?? "")} onChange={(e) => ctx.set({ text: e.currentTarget.value })} placeholder="Назва закладу" style={{ fontFamily: st.fontFamily }} />
      </Field>
      <Text ctx={ctx} k="sub" label="Підпис дрібно" placeholder="кава · десерти · сніданки" />
      <div className="row small">
        <Field label="Шрифт"><select value={st.fontId} onChange={(e) => ctx.set({ font: e.currentTarget.value })} style={{ fontFamily: st.fontFamily }}>
          {MENU_FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.family }}>{f.label}</option>)}
        </select></Field>
        <Select ctx={ctx} k="flicker" label="Світло" fallback="soft" options={NEON_SIGN_FLICKER.map((f) => [f.id, f.label])} />
      </div>
      <div className="row small">
        <ColorField label="Колір напису" value={st.color} fallback="#ff4fc8" onChange={(v) => ctx.set({ color: v ?? "" })} />
        <ColorField label="Колір підпису" value={st.subColor} fallback="#7df9ff" onChange={(v) => ctx.set({ subColor: v ?? "" })} />
      </div>
      <div className="row small">
        <Toggle ctx={ctx} k="frame" label="Рамка-трубка" on="є" off="немає" fallback={false} />
        <Toggle ctx={ctx} k="card" label="Стіна" on="є" off="без стіни, поверх фону" />
      </div>
      {ctx.p.card !== false && <Field label="Стіна"><select value={st.surface ?? "brick"} onChange={(e) => ctx.set({ surface: e.currentTarget.value })}>
        {NEON_SURFACES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
      </select></Field>}
      <Hint>Напис сам підлаштовується під розмір віджета. Щоб показувати вивіску на весь екран, створіть для неї окрему сцену і розтягніть віджет на 100×100 %.</Hint>
    </>;
  },
  text: (ctx) => {
    const st = menuStyle(ctx.p, ctx.theme);
    const themeFg = ctx.theme === "light" ? "#10203a" : "#ffffff";
    const card = ctx.p.card !== false;
    return <>
      <Text ctx={ctx} k="title" label="Заголовок" placeholder="Меню" />
      {Look(ctx)}
      <Field label="Рядки (назва — ціна; рядок з # це підзаголовок)">
        <textarea rows={10} value={String(ctx.p.text ?? "")} onChange={(e) => ctx.set({ text: e.currentTarget.value })} style={{ fontFamily: st.fontFamily }} />
      </Field>
      <div className="row small">
        <Field label="Шрифт"><select value={st.fontId} onChange={(e) => ctx.set({ font: e.currentTarget.value })} style={{ fontFamily: st.fontFamily }}>
          {MENU_FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.family }}>{f.label}</option>)}
        </select></Field>
        <Field label={`Розмір ${st.fontSize.toFixed(1)}`}><input type="range" min={MENU_FONT_SIZE.min} max={MENU_FONT_SIZE.max} step={MENU_FONT_SIZE.step} value={st.fontSize} onChange={(e) => ctx.set({ fontSize: +e.currentTarget.value, size: undefined })} /></Field>
      </div>
      <div className="row small">
        <ColorField label="Колір тексту" value={st.color} fallback={themeFg} onChange={(v) => ctx.set({ color: v ?? "" })} />
        <ColorField label="Заголовок і ціни" value={st.accent} fallback={st.color ?? themeFg} onChange={(v) => ctx.set({ accent: v ?? "" })} />
      </div>
      <div className="row small">
        <Select ctx={ctx} k="align" label="Вирівнювання" fallback="left" options={[["left", "ліворуч"], ["center", "по центру"]]} />
        {Card(ctx)}
      </div>
      {st.look !== "standard" && <div className="row small">{Surface(ctx)}{Frame(ctx)}</div>}
      {card && st.look === "standard" && <div className="row small">
        <ColorField label="Колір картки" value={typeof ctx.p.bg === "string" && HEX.test(ctx.p.bg) ? ctx.p.bg : null} fallback={ctx.theme === "light" ? "#ffffff" : "#0a101c"} onChange={(v) => ctx.set({ bg: v ?? "" })} />
        <Field label={`Прозорість картки ${Math.round(bgAlpha(ctx.p, ctx.theme))}%`}><input type="range" min={0} max={100} step={5} value={bgAlpha(ctx.p, ctx.theme)} onChange={(e) => ctx.set({ bgAlpha: +e.currentTarget.value })} /></Field>
      </div>}
    </>;
  },
};
