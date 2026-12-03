/**
 * Міст Android-застосунку (apps/android, Bridge.kt): там радіо грає нативний плеєр поза WebView,
 * тож відеофон і звук не ділять один медіаелемент. У звичайному браузері моста немає.
 */
export interface NativeTv {
  version(): string;
  radioPlay(url: string, volume: number): void;
  radioVolume(volume: number): void;
  radioStop(): void;
}

/** Ім'я фрейму, у якому сторінку відкриває застосунок Samsung (apps/tizen/src/main.js); window.name переживає
 *  перехід /tv -> /s/<token>. */
export const TIZEN_FRAME = "sunhunter-tizen";

/** Застосунок Samsung: сторінка у фреймі, радіо грає AVPlay у батьківському вікні (команди через postMessage).
 *  На Tizen 2.4 <video> і <audio> разом не грають, а <video> і AVPlay — так. */
function tizenBridge(): NativeTv | null {
  if (window.name !== TIZEN_FRAME || window.parent === window) return null;
  const post = (msg: object) => window.parent.postMessage({ sunhunter: 1, ...msg }, "*");   // батько — file://, origin "null"
  return {
    version: () => "tizen",
    radioPlay: (url, volume) => post({ cmd: "radioPlay", url, volume }),
    radioVolume: (volume) => post({ cmd: "radioVolume", volume }),
    radioStop: () => post({ cmd: "radioStop" }),
  };
}

export function nativeTv(): NativeTv | null {
  return (window as unknown as { SunHunterTv?: NativeTv }).SunHunterTv ?? tizenBridge();
}

/** Сторінка в будь-якому нашому застосунку: Android (міст), Samsung чи LG (фрейм `sunhunter-*`, apps/webos — без мосту). */
export function inApp(): boolean {
  return !!nativeTv() || (/^sunhunter-/.test(window.name) && window.parent !== window);
}

/** Кнопки пульта, якими гортають сцени: стрілки і CH+/CH− (webOS шле їх як PageUp/PageDown, Tizen — 427/428). */
export function sceneKeyDir(e: KeyboardEvent): 1 | -1 | 0 {
  const k = e.key, c = e.keyCode;
  if (k === "ArrowRight" || k === "ChannelUp" || k === "PageUp" || c === 39 || c === 33 || c === 427) return 1;
  if (k === "ArrowLeft" || k === "ChannelDown" || k === "PageDown" || c === 37 || c === 34 || c === 428) return -1;
  return 0;
}

/** Подія «гортнути сцену» (dir у detail): з пульта у фреймі або з батьківського вікна застосунку. */
export const SCENE_STEP_EVENT = "sh:scene-step";

/**
 * У фреймі застосунку (Tizen, LG) фокус у сторінці, тож кнопки пульта приходять сюди, а не обгортці: «Назад»
 * передаємо батькові (він вирішує, чи виходити), а кнопки, натиснуті, поки фокус був у батька, приходять звідти
 * повідомленням `{cmd:"scene", dir}`.
 */
export function installAppKeys(): void {
  if (!/^sunhunter-/.test(window.name) || window.parent === window) return;
  addEventListener("keydown", (e) => {
    if (e.keyCode === 461 || e.keyCode === 10009) { e.preventDefault(); window.parent.postMessage({ sunhunter: 1, cmd: "back" }, "*"); }
  });
  addEventListener("message", (e) => {
    const m = e.data as { sunhunter?: number; cmd?: string; dir?: number } | null;
    if (e.source !== window.parent || !m || m.sunhunter !== 1 || m.cmd !== "scene") return;
    dispatchEvent(new CustomEvent(SCENE_STEP_EVENT, { detail: m.dir === -1 ? -1 : 1 }));
  });
}
