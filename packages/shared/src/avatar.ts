/**
 * Розмовний аватар (етап 1, без відео): гість сканує QR на ТБ, говорить у телефон, агент на ноуті закладу
 * (STT -> LLM -> TTS) відповідає, ТБ показує текст і програє голос. Тут — спільні для API, ТБ, кабінету й агента
 * константи та форми повідомлень.
 */

/** QR на ТБ оновлюється так часто; квиток живе довше, щоб гість, що саме сканує, встиг. */
export const AVATAR_QR_ROTATE_S = 60;
export const AVATAR_TICKET_TTL_S = 180;
/** Сесія гостя закінчується після тиші або в будь-якому разі після максимуму — щоб не тримати аватара. */
export const AVATAR_SESSION_IDLE_S = 120;
export const AVATAR_SESSION_MAX_S = 600;
/** Одна репліка гостя: не довше і не важче. */
export const AVATAR_MAX_UTTERANCE_S = 20;
export const AVATAR_MAX_AUDIO_BYTES = 2 * 1024 * 1024;
/** Скільки гість чекає відповіді агента, перш ніж побачить помилку. */
export const AVATAR_REPLY_TIMEOUT_S = 45;

/** Що зараз робить аватар — для анімації на ТБ. */
export type AvatarState = "idle" | "guest" | "listening" | "thinking" | "speaking";

/** ТБ: GET /api/public/screens/<token>/avatar */
export interface AvatarTicketInfo {
  online: boolean;
  /** розмова вже йде — QR не показуємо */
  busy: boolean;
  url: string | null;
  /** через скільки секунд перепитати */
  refreshS: number;
}

/** Повідомлення телевізорам екрана (WS). */
export type AvatarScreenMsg =
  | { type: "avatar_state"; state: AvatarState }
  | { type: "avatar_reply"; transcript: string; text: string; url: string | null };

/** Контекст закладу, який API кладе в кожну репліку: агенту не треба ходити по дані окремо. */
export interface AvatarVenue {
  screenName: string;
  place: string | null;
  menu: { section: string; items: { name: string; price: string | null; volume: string | null; description: string | null; inStock: boolean }[] }[];
  energy: { gridDown: boolean; batterySoc: number | null; runtime: string | null; pvW: number | null }[];
  alert: string | null;
}

/** API -> агент (WS /ws/avatar/agent). Агент нічого не шле в сокет: усе — HTTP із тим самим токеном. */
export type AvatarAgentMsg =
  | { type: "hello"; orgId: string }
  | { type: "utterance"; id: string; sessionId: string; screenId: string; mime: string; venue: AvatarVenue }
  | { type: "session_end"; sessionId: string };

/** Агент -> API: POST /api/avatar/agent/utterances/<id>/event */
export type AvatarAgentEvent =
  | { kind: "transcript"; text: string }
  | { kind: "reply"; text: string; /** mp3 у base64; null — лише текст */ audio: string | null }
  | { kind: "error"; message: string };

/** Ціна з копійок у рядок для промпта: 6500 -> "65 грн", 6550 -> "65.50 грн". */
export function priceText(kop: number | null | undefined): string | null {
  if (kop === null || kop === undefined) return null;
  const uah = kop / 100;
  return `${Number.isInteger(uah) ? uah : uah.toFixed(2)} грн`;
}
