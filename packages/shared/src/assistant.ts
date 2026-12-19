/**
 * Голосовий асистент (LiveKit): гість сканує QR віджета `assistant`, телефон стає мікрофоном, модель «голос у голос»
 * відповідає через ТБ або телефон. Тут — схема налаштувань з кабінету, каталог моделей і форми повідомлень.
 * Окремий від віджета `avatar` (UE5 + ноут закладу): той лишається як був.
 */
import { z } from "zod";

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

/** Вбудовані тули: вмикаються прапорцями в кабінеті, виконує API. */
export const ASSISTANT_BUILTINS = {
  get_menu: { label: "Меню і ціни", hint: "усі меню, що є на цьому екрані", description: "Меню закладу з цінами й наявністю. Викликай перед будь-якою відповіддю про страви, напої, ціни чи послуги з меню." },
  get_station: { label: "Світло і батарея", hint: "стан інверторів, що показує екран", description: "Чи є зараз світло з мережі, заряд батареї і на скільки її вистачить." },
  get_alert: { label: "Повітряна тривога", hint: "за локацією екрана", description: "Чи оголошено зараз повітряну тривогу в цій місцевості." },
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
  { id: "reception", label: "Рецепція", greeting: "Вітаю! Чим можу допомогти?", builtins: ["notify_staff", "get_alert"],
    prompt: "Ти адміністратор рецепції.\n\nЩо треба знати:\n- Адреса: …\n- Години роботи: …\n- Wi-Fi: …\n- Де що розташовано: …\n\nЯкщо гість прийшов на зустріч, запитай імʼя і до кого, та поклич людину. Якщо не знаєш відповіді — не вигадуй, а запропонуй покликати працівника." },
  { id: "consult", label: "Консультант", greeting: "Вітаю! Розкажіть, що вас цікавить?", builtins: ["get_menu", "notify_staff"],
    prompt: "Ти консультант. Спершу зʼясуй потребу одним-двома питаннями, тоді порадь не більше двох варіантів і поясни різницю простими словами.\n\nПослуги й ціни:\n- …\n\nЯкщо гість готовий записатись — візьми імʼя й телефон, повтори їх і передай персоналу." },
  { id: "cafe", label: "Кафе", greeting: "Привіт! Підказати щось із меню?", builtins: ["get_menu", "get_station", "notify_staff"],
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
  room: { sid: string; url: string; token: string; sound: "tv" | "phone" } | null;
}
/** WS екрана: розмова почалась чи закінчилась — перепитати стан. */
export interface AssistantScreenMsg { type: "assistant"; assistantId: string }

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
