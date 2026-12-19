/**
 * Камери закладу. Потік іде не напряму з NVR, а через наш сервер
 * (/api/public/screens/<token>/nvr/…): домен реєстратора зазвичай відкритий лише для нашого IP.
 *
 * Samsung/LG грають HLS нативно — там hls.js не вантажиться взагалі. Для решти беремо «легку»
 * збірку окремим чанком: альтернативні аудіодоріжки, субтитри й DRM камерам не потрібні.
 * Android (браузер і наш застосунок) на canPlayType HLS каже «maybe», але нативний шлях там
 * то падає, то тихо висить — тож одразу hls.js.
 * Звуку немає (камери й так без нього) — інакше ТБ заборонив би автозапуск.
 * Підписане посилання живе добу, а сесія всередині плейлиста — хвилини, тому на помилку
 * перезапитуємо посилання з наростаючою паузою.
 */
import { useEffect, useRef, useState } from "preact/hooks";

export interface ScreenCamera { id: string; quality: "sub" | "main"; hlsUrl: string | null; expiresAt: string | null; error?: string }

interface Props { cls: string; token: string; props: Record<string, unknown> }

const RELOAD_MS = 30 * 60_000;   // посилання живе добу, оновлюємо з великим запасом
const STALL_MS = 20_000;         // скільки чекати першого кадру, коли дані вже в буфері

export function CameraWidget({ cls, token, props }: Props) {
  const list = (Array.isArray(props.cameras) ? props.cameras : []).map(String).filter(Boolean);
  const names = (Array.isArray(props.names) ? props.names : []).map(String);
  const rotateS = Math.max(0, Number(props.rotateS ?? 20) || 0);
  const plain = props.card === false;
  const title = String(props.title ?? "Камери");
  const fit = props.fit === "contain" ? "contain" : "cover";
  // сервер віддає пари «камера + якість»: той самий потік у sub і main — різні посилання
  const quality = props.quality === "main" ? "main" : "sub";

  const [feed, setFeed] = useState<ScreenCamera[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [i, setI] = useState(0);

  // посилання на всі камери екрана одним запитом; оновлюємо періодично, бо підпис протухає
  useEffect(() => {
    if (!list.length || !token) return;
    let alive = true;
    const load = () => fetch(`/api/public/screens/${token}/cameras`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { cameras: ScreenCamera[] }) => { if (alive) { setFeed(j.cameras ?? []); setErr(null); } })
      .catch(() => { if (alive) setErr("немає звʼязку з камерами"); });
    void load();
    const t = setInterval(load, RELOAD_MS);
    return () => { alive = false; clearInterval(t); };
  }, [token, list.join(","), quality]);

  // ротація камер
  useEffect(() => {
    if (list.length < 2 || !rotateS) return;
    const t = setInterval(() => setI((n) => (n + 1) % list.length), rotateS * 1000);
    return () => clearInterval(t);
  }, [list.length, rotateS]);

  const id = list[Math.min(i, list.length - 1)] ?? null;
  const cam = feed?.find((c) => c.id === id && (c.quality ?? "sub") === quality) ?? null;
  const name = (names[Math.min(i, list.length - 1)] ?? "").trim() || id || "";
  const note = !list.length ? "камери не вибрані" : err ?? cam?.error ?? (feed && !cam ? "камера недоступна" : null);

  return <div class={`${cls} w-camera${plain ? " camera-plain" : ""}`}>
    {!plain && <div class="title"><span>{title}</span>{list.length > 1 && <span class="cam-name">{name}</span>}</div>}
    <div class="cam-box">
      {cam?.hlsUrl
        ? <Player key={`${cam.id}:${quality}`} src={cam.hlsUrl} fit={fit} />
        : <div class="cam-msg">{note ?? "підключення…"}</div>}
      {plain && list.length > 1 && <div class="cam-tag">{name}</div>}
      {cam?.hlsUrl && list.length > 1 && <div class="cam-dots">{list.map((c, n) => <i key={c} class={n === i ? "on" : ""} />)}</div>}
    </div>
  </div>;
}

/**
 * Камера не декодується, хоча дані йдуть: на ТБ з малою кількістю апаратних декодерів їх зайняв
 * відеофон. app.tsx на цю подію переводить фон на кадр (до перезавантаження сторінки).
 */
export const VIDEO_CONFLICT = "sh:video-conflict";

const android = /Android/i.test(navigator.userAgent);
const GESTURES = ["pointerdown", "touchstart", "keydown"];

/**
 * Запустити відео; зі звуком (пряма трансляція) — а якщо браузер не дозволяє автозапуск зі звуком,
 * грати беззвучно до першої кнопки пульта чи дотику (як радіо). Повертає відписку від кнопок.
 */
export function autoplay(v: HTMLVideoElement, sound: boolean): () => void {
  let off = () => {};
  v.muted = !sound;
  v.play().catch((e: unknown) => {
    if (!sound || (e as { name?: string })?.name !== "NotAllowedError") return;
    v.muted = true;
    v.play().catch(() => {});
    const unmute = () => { v.muted = false; off(); };
    for (const ev of GESTURES) addEventListener(ev, unmute, true);
    off = () => { for (const ev of GESTURES) removeEventListener(ev, unmute, true); };
  });
  return () => off();
}
const mse = (codecs: string) => { try { return window.MediaSource?.isTypeSupported(`video/mp4; codecs="${codecs}"`) ?? false; } catch { return false; } };

/**
 * Один потік: нативний HLS, якщо ТБ уміє, інакше hls.js окремим чанком.
 * sound — пряма трансляція: зі звуком, а якщо браузер не дозволяє автозапуск зі звуком,
 * грає без нього до першої кнопки пульта (як радіо).
 */
export function Player({ src, fit, sound = false }: { src: string; fit: string; sound?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    setFailed(null);
    let alive = true;
    let destroy: (() => void) | undefined;
    let retry: number | undefined;
    let wait = 3000;
    let resetting = false;
    let native = false, nativeFailed = false;
    let recovers = 0;
    let unmuteOff: (() => void) | undefined;
    const play = () => { unmuteOff?.(); unmuteOff = autoplay(v, sound); };
    const onPlaying = () => { recovers = 0; };
    const again = () => {
      if (!alive || resetting) return;
      clearTimeout(retry);
      // canPlayType інколи каже «maybe», а ТБ потім не тягне HLS (MEDIA_ERR_SRC_NOT_SUPPORTED):
      // не крутимо той самий нативний шлях по колу, а одразу пробуємо hls.js
      if (native && v.error?.code === 4) { nativeFailed = true; retry = window.setTimeout(start, 0); return; }
      retry = window.setTimeout(() => { wait = Math.min(wait * 2, 60_000); start(); }, wait);
    };

    // елемент після MSE лишається з відкликаним blob у src і з v.error — без скидання
    // наступний потік падає з MEDIA_ERR_SRC_NOT_SUPPORTED
    const reset = () => { resetting = true; v.removeAttribute("src"); v.load(); resetting = false; };

    const start = () => {
      if (!alive) return;
      destroy?.(); destroy = undefined;
      // Tizen/webOS/Safari: HLS у самому <video>, без зайвих 116 kB бібліотеки
      if (!android && !nativeFailed && v.canPlayType("application/vnd.apple.mpegurl")) {
        native = true;
        v.src = src;
        play();
        destroy = () => reset();
        return;
      }
      native = false;
      void import("hls.js/light").then(({ default: Hls }) => {
        if (!alive) return;
        if (!Hls.isSupported()) { setFailed("цей телевізор не програє потік"); return; }
        const hls = new Hls({ liveDurationInfinity: true, lowLatencyMode: false });
        // кадри дійшли до буфера, а відео так і не показало жодного: декодер не взявся
        let buffered = 0;
        recovers = 0;
        hls.on(Hls.Events.FRAG_BUFFERED, () => { buffered++; });
        const watchdog = window.setTimeout(() => {
          if (!alive || v.readyState >= 2 || buffered === 1) return;
          if (buffered > 1) dispatchEvent(new Event(VIDEO_CONFLICT));
          again();       // жодного фрагмента — теж завис, підключаємось заново
        }, STALL_MS);
        hls.on(Hls.Events.ERROR, (_e, data) => {
          // камера щойно прокинулась: NVR (MediaMTX) доповнює плейлист порожніми фрагментами (EXT-X-GAP), hls.js стає
          // на них і більше нічого не вантажить — переводимо його на перший справжній
          if (data.details === Hls.ErrorDetails.FRAG_GAP && !buffered) {
            const real = hls.levels[data.frag?.level ?? 0]?.details?.fragments.find((f) => !f.gap);
            if (real) setTimeout(() => { if (alive && !buffered) hls.startLoad(real.start); }, 0);
            return;
          }
          if (!data.fatal) return;
          // кодек не підтримується зовсім (найчастіше H.265): ретраї не допоможуть, кажемо прямо
          if (data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR || data.details === Hls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR) {
            destroy?.(); destroy = undefined;
            setFailed(mse("hvc1.1.6.L93.B0") ? "телевізор не підтримує кодек цієї камери" : "телевізор не програє H.265: перемкніть камеру на H.264");
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
          // MEDIA_ERROR по колу = декодер не тягне (зайнятий фоном чи потік завеликий): не крутимо вічно
          else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && ++recovers <= 2) hls.recoverMediaError();
          else { if (data.type === Hls.ErrorTypes.MEDIA_ERROR) dispatchEvent(new Event(VIDEO_CONFLICT)); again(); }
        });
        hls.loadSource(src);
        hls.attachMedia(v);
        play();
        destroy = () => { clearTimeout(watchdog); hls.destroy(); reset(); };
      }).catch(() => { if (alive) setFailed("цей телевізор не програє потік"); });
    };

    v.addEventListener("error", again);
    v.addEventListener("playing", onPlaying);
    start();
    return () => { alive = false; clearTimeout(retry); unmuteOff?.(); v.removeEventListener("error", again); v.removeEventListener("playing", onPlaying); destroy?.(); };
  }, [src, sound]);

  if (failed) return <div class="cam-msg">{failed}</div>;
  return <video ref={ref} class={`cam-video fit-${fit}`} muted={!sound} playsInline autoPlay preload="none" />;
}
