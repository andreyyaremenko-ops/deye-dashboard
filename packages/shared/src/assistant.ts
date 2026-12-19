/**
 * Голосовий асистент (LiveKit): гість сканує QR віджета `assistant`, телефон стає мікрофоном, модель «голос у голос»
 * відповідає через ТБ або телефон. Тут — схема налаштувань з кабінету, каталог моделей і форми повідомлень.
 * Окремий від віджета `avatar` (UE5 + ноут закладу): той лишається як був.
 */
import { z } from "zod";
import type { Scene, ScreenConfig } from "./index.ts";

export const ASSISTANT_AGENT = "sunhunter";
export const ASSISTANT_QR_ROTATE_S = 60;
export const ASSISTANT_TICKET_TTL_S = 180;
export const ASSISTANT_GUEST = "guest";
/** Тема даних від телефона: «перебити» — агент замовкає. */
export const ASSISTANT_INTERRUPT_TOPIC = "interrupt";
/** Атрибут учасника-телевізора: "1" — ТБ справді може програвати голос, тоді телефон мовчить. */
export const ASSISTANT_TV_SOUND = "sound";
/** Тема даних від телефона: один байт — гучність гостя 0..255, для анімації. */
export const ASSISTANT_LEVEL_TOPIC = "lvl";

export type AiProvider = "openai" | "xai";
export const ASSISTANT_PROVIDERS: Record<AiProvider, { label: string; keyHint: string; models: [string, string][]; voices: [string, string][] }> = {
  openai: {
    label: "OpenAI Realtime", keyHint: "platform.openai.com → API keys",
    models: [["gpt-realtime-2.1", "gpt-realtime-2.1 — найкраща"], ["gpt-realtime-2.1-mini", "gpt-realtime-2.1-mini — дешевша"]],
    voices: [["marin", "Marin"], ["cedar", "Cedar"], ["alloy", "Alloy"], ["ash", "Ash"], ["ballad", "Ballad"], ["coral", "Coral"], ["echo", "Echo"], ["sage", "Sage"], ["shimmer", "Shimmer"], ["verse", "Verse"]],
  },
  xai: {
    label: "xAI Grok Voice", keyHint: "console.x.ai → API keys",
    models: [["grok-voice-latest", "grok-voice-latest — найновіша"], ["grok-voice-think-fast-1.0", "grok-voice-think-fast-1.0"]],
    voices: [["ara", "Ara"], ["eve", "Eve"], ["leo", "Leo"], ["rex", "Rex"], ["sal", "Sal"]],
  },
};
export const aiProviders = Object.keys(ASSISTANT_PROVIDERS) as AiProvider[];

/** Накопичені токени розмови, як їх віддає LiveKit Agents: cached входять у загальну кількість свого виду. */
export const assistantUsageSchema = z.object(Object.fromEntries(
  (["inputTextTokens", "inputCachedTextTokens", "inputAudioTokens", "inputCachedAudioTokens", "outputTextTokens", "outputAudioTokens"] as const)
    .map((k) => [k, z.number().int().min(0).max(1e9).default(0)]),
) as Record<"inputTextTokens" | "inputCachedTextTokens" | "inputAudioTokens" | "inputCachedAudioTokens" | "outputTextTokens" | "outputAudioTokens", z.ZodDefault<z.ZodNumber>>);
export type AssistantUsage = z.infer<typeof assistantUsageSchema>;

/**
 * Ціни з офіційних сторінок, 2026-12-19. tokens — $ за 1M токенів (developers.openai.com/api/docs/pricing), perMin — $ за
 * хвилину: у OpenAI це розпізнавання слів гостя (gpt-4o-mini-transcribe), у xAI — вся розмова (docs.x.ai, рядок
 * grok-voice-3.0; для інших назв Grok Voice окремої ціни там немає, беремо ту саму).
 */
export const ASSISTANT_PRICING: Record<string, { perMin: number; tokens?: { textIn: number; textCached: number; textOut: number; audioIn: number; audioCached: number; audioOut: number } }> = {
  "gpt-realtime-2.1": { perMin: 0.003, tokens: { textIn: 4, textCached: 0.4, textOut: 24, audioIn: 32, audioCached: 0.4, audioOut: 64 } },
  "gpt-realtime-2.1-mini": { perMin: 0.003, tokens: { textIn: 0.6, textCached: 0.06, textOut: 2.4, audioIn: 10, audioCached: 0.3, audioOut: 20 } },
  "grok-voice-latest": { perMin: 0.08 },
  "grok-voice-think-fast-1.0": { perMin: 0.08 },
};
/** Вартість розмови в мільйонних долара; null — ціна моделі невідома або токенів ще не передано. */
export function assistantCostMicros(model: string, usage: AssistantUsage | null, seconds: number): number | null {
  const p = ASSISTANT_PRICING[model];
  if (!p || p.tokens && !usage) return null;
  let c = p.perMin * 1e6 * seconds / 60;
  if (p.tokens && usage) c += Math.max(0, usage.inputTextTokens - usage.inputCachedTextTokens) * p.tokens.textIn + usage.inputCachedTextTokens * p.tokens.textCached
    + Math.max(0, usage.inputAudioTokens - usage.inputCachedAudioTokens) * p.tokens.audioIn + usage.inputCachedAudioTokens * p.tokens.audioCached
    + usage.outputTextTokens * p.tokens.textOut + usage.outputAudioTokens * p.tokens.audioOut;
  return Math.round(c);
}

/** Вбудовані тули: вмикаються прапорцями в кабінеті, виконує API. */
export const ASSISTANT_BUILTINS = {
  get_menu: { label: "Меню і ціни", hint: "усі меню, що є на цьому екрані", description: "Меню закладу з цінами й наявністю. Викликай перед будь-якою відповіддю про страви, напої, ціни чи послуги з меню." },
  get_station: { label: "Світло і батарея", hint: "стан інверторів, що показує екран", description: "Чи є зараз світло з мережі, заряд батареї і на скільки її вистачить." },
  get_alert: { label: "Повітряна тривога", hint: "за локацією екрана", description: "Чи оголошено зараз повітряну тривогу в цій місцевості." },
  show_on_screen: { label: "Показувати на екрані", hint: "віджети цього екрана: батареї, камери, графіки, вебсторінки", description: "Показати гостю щось на великому екрані поруч із собою. Викликай, коли гість просить показати або коли картинка допоможе відповіді. Новий показ замінює попередній, порожній список прибирає все. Що саме зараз на картинці й у цифрах, ти не бачиш — не вигадуй цього." },
  notify_staff: { label: "Покликати людину", hint: "повідомлення в Telegram усім привʼязаним у «Телеграм-бот»", description: "Надіслати повідомлення персоналу: гість просить людину, хоче записатись чи лишити контакт. Спершу зʼясуй суть і, якщо треба передзвонити, імʼя й телефон та повтори їх гостю." },
} as const;
export type AssistantBuiltin = keyof typeof ASSISTANT_BUILTINS;

const toolName = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, "латиниця, цифри й _ (2–40 символів)");
export const assistantHttpToolSchema = z.object({
  name: toolName.refine((n) => !(n in ASSISTANT_BUILTINS) && n !== "end_call", "ця назва зайнята"),
  description: z.string().trim().min(5).max(500),
  method: z.enum(["GET", "POST"]),
  url: z.string().max(500).regex(/^https:\/\/[^\s]+$/, "адреса має починатися з https://"),
  params: z.array(z.object({
    name: toolName, type: z.enum(["string", "number", "boolean"]), description: z.string().trim().max(200).default(""), required: z.boolean().default(true),
  })).max(10).default([]),
  /** Заголовок Authorization. Сервер назад його не віддає; null у запиті на збереження — лишити як було, "" — прибрати. */
  auth: z.string().max(500).nullable().default(null),
});
export type AssistantHttpTool = z.infer<typeof assistantHttpToolSchema>;

export const assistantInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  provider: z.enum(["openai", "xai"]),
  model: z.string().regex(/^[a-z0-9.-]{3,60}$/),
  voice: z.string().regex(/^[A-Za-z0-9_-]{2,60}$/),
  prompt: z.string().max(12_000).default(""),
  greeting: z.string().max(300).default(""),
  builtins: z.array(z.enum(Object.keys(ASSISTANT_BUILTINS) as [AssistantBuiltin, ...AssistantBuiltin[]])).max(10).default([]),
  tools: z.array(assistantHttpToolSchema).max(12).default([])
    .refine((ts) => new Set(ts.map((t) => t.name)).size === ts.length, "назви тулів мають бути різними"),
  /** tv — голос із телевізора (мікрофон мовчить, поки він говорить), phone — з телефона гостя. */
  sound: z.enum(["tv", "phone"]).default("tv"),
  maxMinutes: z.number().int().min(1).max(30).default(5),
  /** Запобіжник витрат: QR публічний. */
  dailyMinutes: z.number().int().min(1).max(1440).default(60),
  enabled: z.boolean().default(true),
});
export type AssistantInput = z.infer<typeof assistantInputSchema>;

/** Заготовки промпта для кабінету. */
export const ASSISTANT_TEMPLATES: { id: string; label: string; greeting: string; builtins: AssistantBuiltin[]; prompt: string }[] = [
  { id: "reception", label: "Рецепція", greeting: "Вітаю! Чим можу допомогти?", builtins: ["notify_staff", "get_alert", "show_on_screen"],
    prompt: "Ти адміністратор рецепції.\n\nЩо треба знати:\n- Адреса: …\n- Години роботи: …\n- Wi-Fi: …\n- Де що розташовано: …\n\nЯкщо гість прийшов на зустріч, запитай імʼя і до кого, та поклич людину. Якщо не знаєш відповіді — не вигадуй, а запропонуй покликати працівника." },
  { id: "consult", label: "Консультант", greeting: "Вітаю! Розкажіть, що вас цікавить?", builtins: ["get_menu", "notify_staff", "show_on_screen"],
    prompt: "Ти консультант. Спершу зʼясуй потребу одним-двома питаннями, тоді порадь не більше двох варіантів і поясни різницю простими словами.\n\nПослуги й ціни:\n- …\n\nЯкщо гість готовий записатись — візьми імʼя й телефон, повтори їх і передай персоналу." },
  { id: "cafe", label: "Кафе", greeting: "Привіт! Підказати щось із меню?", builtins: ["get_menu", "get_station", "notify_staff", "show_on_screen"],
    prompt: "Ти бариста-помічник. Допомагай обрати з меню, зважай на побажання (без лактози, міцніше, солодше). Замовлень не приймаєш — їх робить касир." },
];

/** Палітри анімації віджета: три кольори шарів. */
export const ASSISTANT_PALETTES: { id: string; label: string; colors: [string, string, string] }[] = [
  { id: "aurora", label: "Полярне сяйво", colors: ["#39e0c0", "#3d8bff", "#a45cff"] },
  { id: "ember", label: "Жар", colors: ["#ffb347", "#ff5e62", "#c850ff"] },
  { id: "ocean", label: "Океан", colors: ["#6fe7ff", "#2f9bff", "#2453d6"] },
  { id: "mono", label: "Біле світло", colors: ["#ffffff", "#c9d6ea", "#8fa5c4"] },
];

/** ТБ: GET /api/public/screens/<token>/assistant/<id> */
export interface AssistantScreenInfo {
  state: "off" | "ready" | "live";
  name: string;
  /** посилання для QR, лише в стані ready */
  url: string | null;
  refreshS: number;
  /** кімната поточної розмови, лише в стані live */
  room: { sid: string; url: string; token: string; sound: "tv" | "phone"; show: string[] } | null;
}
/** WS екрана: розмова почалась, закінчилась або асистент щось показує (show — id з assistantShowables). */
export interface AssistantScreenMsg { type: "assistant"; assistantId: string; live: boolean; show: string[] }

// ---------- що асистент може вивести на екран: віджети з його сцен

type W = Scene["widgets"][number];
const SHOWABLE: Partial<Record<W["type"], string>> = {
  pv: "Сонячна генерація", battery: "Батарея", grid: "Мережа", load: "Споживання", flow: "Потік енергії", mppt: "Стрінги сонячних панелей",
  energy_today: "Підсумок дня по енергії", runtime: "Автономія від батареї", chart: "Графік доби по енергії", outage_schedule: "Графік відключень світла",
  eco: "Еко-статистика", weather: "Погода", alert: "Повітряна тривога", qr: "QR-код", camera: "Камера", live: "Пряма трансляція", web: "Вебсторінка", menu: "Меню", text: "Текст",
};
export const isShowable = (type: string) => type in SHOWABLE;
/** Скільки віджетів асистент показує водночас. */
export const ASSISTANT_SHOW_MAX = 4;
const str = (v: unknown) => String(v ?? "").trim();

/**
 * Каталог для моделі: id і зрозуміла назва. Віджети ввімкнених сцен — і так публічні — усі; з вимкнених — лише ті, яким
 * власник дав «назву для асистента»: вимкнена сцена може бути вимкнена саме тому, що її не хочуть показувати.
 * Камери віджета — кожна окремо (`<віджет>#<номер>`). Однакові назви — один запис.
 */
export function assistantShowables(cfg: Pick<ScreenConfig, "scenes">, deviceName: (id: string) => string | null = () => null): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  const add = (id: string, label: string) => { if (!out.some((o) => o.id === id || o.label === label)) out.push({ id, label: label.slice(0, 120) }); };
  for (const on of [true, false]) for (const sc of cfg.scenes) if ((sc.enabled !== false) === on) for (const w of sc.widgets) {
    const base = SHOWABLE[w.type], p = w.props ?? {}, own = str(p.agentName);
    if (!base || !on && !own) continue;
    if (w.type === "camera") {
      const names = Array.isArray(p.names) ? p.names : [], ids = Array.isArray(p.cameras) ? p.cameras : [];
      if (!ids.length) continue;
      if (ids.length > 1 || own) add(w.id, own || `Усі камери по черзі: ${ids.map((c, i) => str(names[i]) || str(c)).join(", ")}`);
      ids.forEach((c, i) => add(`${w.id}#${i}`, `Камера «${str(names[i]) || str(c)}»`));
      continue;
    }
    const detail = w.type === "web" ? str(p.url) : w.type === "qr" ? str(p.caption) : w.type === "live" ? str(p.name) : w.type === "menu" || w.type === "text" ? str(p.title)
      : w.deviceId ? str(deviceName(w.deviceId)) : "";
    if (w.type === "web" && !detail) continue;
    add(w.id, own || (detail ? `${base}: ${detail}` : base));
  }
  return out.slice(0, 60);
}

export interface TalkSlot { w: W; x: number; y: number; width: number; height: number; scale: number;
  /** місце, у яке віджет треба вписати; ТБ уточнює масштаб за справжнім розміром картки (вона буває вищою за задану) */
  cell?: { x: number; y: number; w: number; h: number } }
/** Ці віджети самі заповнюють будь-який розмір; решту збільшуємо цілком, бо їхній текст від розміру не залежить. */
const FLUID = new Set(["camera", "web", "live", "assistant"]);

/** Розкладка сцени розмови. Без показу — асистент на весь екран, із показом — праворуч, а віджети ліворуч. */
export function talkLayout(scene: Scene, scenes: readonly Scene[], talk: { assistantId: string; show: readonly string[] }): TalkSlot[] {
  const plain = () => scene.widgets.map((w) => ({ w, x: w.x, y: w.y, width: w.w, height: w.h, scale: 1 }));
  const mine = (s: Scene) => s.widgets.find((w) => w.type === "assistant" && w.props?.assistantId === talk.assistantId);
  // спершу віджет із поточної сцени: з тим самим id він не перемонтовується і розмова не рветься
  const a = mine(scene) ?? scenes.map(mine).find(Boolean);
  if (!a) return plain();
  const shown = talk.show.map((id) => widgetToShow(scenes, id)).filter((w): w is W => !!w).slice(0, ASSISTANT_SHOW_MAX);
  if (!shown.length && a.props?.takeover === false && mine(scene)) return plain();
  const stage = { ...a, props: { ...a.props, card: false, stage: true } };
  if (!shown.length) return [{ w: stage, x: 8, y: 6, width: 84, height: 88, scale: 1 }];
  const n = shown.length, cols = n > 2 ? 2 : 1, rows = n > 1 ? 2 : 1, A = { x: 3, y: 6, w: 64, h: 88 }, gap = 2;
  const cw = (A.w - gap * (cols - 1)) / cols, ch = (A.h - gap * (rows - 1)) / rows;
  return [{ w: { ...stage, props: { ...stage.props, stage: false } }, x: 69, y: 6, width: 28, height: 88, scale: 1 }, ...shown.map((w, i) => {
    const x = A.x + (i % cols) * (cw + gap), y = A.y + Math.floor(i / cols) * (ch + gap);
    if (FLUID.has(w.type)) return { w, x, y, width: cw, height: ch, scale: 1 };
    const cell = { x, y, w: cw, h: ch };
    return { w, width: w.w, height: w.h, cell, ...fitCell(cell, w.w, w.h) };
  })];
}
export function fitCell(c: { x: number; y: number; w: number; h: number }, w: number, h: number) {
  const scale = Math.min(c.w / w, c.h / h, 3);
  return { x: c.x + (c.w - w * scale) / 2, y: c.y + (c.h - h * scale) / 2, scale };
}
function widgetToShow(scenes: readonly Scene[], id: string): W | null {
  const [wid, cam] = id.split("#");
  const w = scenes.flatMap((s) => s.widgets).find((x) => x.id === wid && isShowable(x.type));
  if (!w) return null;
  const key = { ...w, id: `show:${id}` };
  if (w.type === "live") return { ...key, props: { ...w.props, sound: false } };       // звук заважав би розмові
  if (w.type !== "camera" || cam === undefined) return key;
  const pick = (v: unknown) => (Array.isArray(v) ? [v[Number(cam)]].filter((x) => x !== undefined) : []);
  return { ...key, props: { ...w.props, cameras: pick(w.props?.cameras), names: pick(w.props?.names) } };
}

/** Телефон: GET /api/public/assistant/tickets/<ticket> */
export interface AssistantTicketInfo { name: string; screenName: string; sound: "tv" | "phone"; maxMinutes: number }
/** Телефон: POST /api/public/assistant/join */
export interface AssistantJoin { sid: string; url: string; token: string }

/** Агент: GET /internal/assistant/sessions/<sid> */
export interface AssistantAgentConfig {
  provider: AiProvider; model: string; voice: string; apiKey: string;
  instructions: string; greeting: string; maxS: number;
  tools: { name: string; description: string; parameters: Record<string, unknown> }[];
}
