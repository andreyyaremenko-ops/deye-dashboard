import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ASSISTANT_EVENT, ASSISTANT_SYNC, AVATAR_EVENT, startLive, TEST_ALERT_EVENT, TG_MESSAGE_EVENT, type LiveStore } from "./live.ts";
import type { AvatarScreenMsg } from "@deye/shared/avatar";
import { avatarVoiceInStream } from "./avatar.tsx";
import { Widget } from "./widgets.tsx";
import { Background, GradientBackground, isSingleMediaTv, rememberSingleMedia } from "./background.tsx";
import { Plaque } from "./plaque.tsx";
import { Pair, clearToken, savedToken, saveToken } from "./pair.tsx";
import { AlertOverlay } from "./feeds.tsx";
import { TvMenu } from "./tvmenu.tsx";
import { gridDown } from "@deye/shared/energy";
import { scenesOf, useActiveScene } from "./scenes.ts";
import { attachSpectrum, resumeSpectrum } from "./audio.ts";
import { nativeTv } from "./native.ts";
import { ALERT_TESTS, detectAirAlert, detectAlerts, newAirMemory, newAlertMemory, type AlertEvent, type AlertKind, type AlertMemory } from "@deye/shared/alerts";
import { chimesReady, playChime, unlockChimes } from "./chime.ts";
import { playUrl, playVoice, preloadVoices, voiceClips } from "./voice.ts";

/** Кілька подій за один замір (напр. мережа зникла на двох інверторах) — звучить найважливіша. */
const ALERT_PRIORITY: AlertKind[] = ["air_alert", "air_clear", "grid_down", "soc_low", "grid_up", "pv_high"];
const TOAST_MS = 20_000;
import { VIDEO_CONFLICT } from "./camera.tsx";
import { fitCell, talkLayout, type AssistantScreenMsg, type TalkSlot } from "@deye/shared/assistant";
import { LIVE_AUDIO, LIVE_DUCK } from "./live.tsx";

function tokenFromUrl(): string | null {
  const m = /^\/s\/([A-Za-z0-9_-]{20,})/.exec(location.pathname);
  return m?.[1] ?? new URLSearchParams(location.search).get("token");
}

export function App() {
  const token = useMemo(tokenFromUrl, []);
  const isPairPage = /^\/tv\/?$/.test(location.pathname) || (location.pathname.startsWith("/s") && !token);
  // /tv із збереженим токеном -> одразу на екран; /s/<token> -> запамʼятати
  useEffect(() => {
    // ?_= — нова адреса щоразу: HTML екрана, закешований ТБ до деплою, інакше лишився б зі старими скриптами
    if (isPairPage) { const t = savedToken(); if (t) location.replace(`/s/${t}?_=${Date.now()}`); }
    else if (token) saveToken(token);
  }, []);
  const [live, setLive] = useState<LiveStore | null>(null);
  const [needTap, setNeedTap] = useState(false);
  // ТБ, що не грає відео і радіо разом: визначено за UA або за фактом (радіо стало на паузу, щойно пішло відео)
  const [singleMedia, setSingleMedia] = useState(isSingleMediaTv);
  const audio = useRef<HTMLAudioElement>(null);
  // Android-застосунок: радіо грає він сам, без CORS, проксі і без суперечки з відео за медіаелемент
  const native = useMemo(nativeTv, []);

  useEffect(() => { if (token) return startLive(token, setLive); }, [token]);
  // камера не декодується, поки грає відеофон: декодерів на ТБ не вистачає на двох -> фон стає кадром.
  // Не запамʼятовуємо, як із радіо: камеру могли просто перемкнути на важкий потік.
  useEffect(() => {
    const on = () => {
      const v = document.querySelector<HTMLVideoElement>("video.bgv.on");
      if (v && !v.paused && !v.ended) { setSingleMedia(true); console.warn("camera cannot decode next to video: switching to poster background"); }
    };
    addEventListener(VIDEO_CONFLICT, on);
    return () => removeEventListener(VIDEO_CONFLICT, on);
  }, []);

  // пряма трансляція зі звуком в ефірі -> радіо замовкає, після ефіру вмикається знову
  const [liveAudio, setLiveAudio] = useState(0);
  useEffect(() => {
    const on = (e: Event) => setLiveAudio((n) => Math.max(0, n + ((e as CustomEvent<boolean>).detail ? 1 : -1)));
    addEventListener(LIVE_AUDIO, on);
    return () => removeEventListener(LIVE_AUDIO, on);
  }, []);

  // сцени: відключення світла на будь-якому пристрої екрана закріплює сцену з позначкою «при відключенні»
  const outage = !!live?.screen && live.screen.deviceIds.some((id) => { const st = live.states.get(id); return !!st && !st.stale && gridDown(st.metrics); });
  // розмова з голосовим асистентом: ротація стоїть, а на екрані — сцена розмови (talkLayout)
  const [talk, setTalk] = useState<{ assistantId: string; show: string[] } | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const m = (e as CustomEvent<AssistantScreenMsg>).detail;
      setTalk((t) => (m.live ? { assistantId: m.assistantId, show: m.show ?? [] } : t?.assistantId === m.assistantId ? null : t));
    };
    addEventListener(ASSISTANT_EVENT, on); addEventListener(ASSISTANT_SYNC, on);
    return () => { removeEventListener(ASSISTANT_EVENT, on); removeEventListener(ASSISTANT_SYNC, on); };
  }, []);
  const scene = useActiveScene(live?.screen?.config, outage, !!talk);

  const radioUrl = live?.screen?.config.radioUrl ?? null;
  const radioVolume = live?.screen?.config.radioVolume ?? 0.6;
  // віджет спектра десь на екрані -> звук має пройти через аналізатор, а для цього бути «своїм»
  const wantsViz = !!live?.screen && scenesOf(live.screen.config).some((sc) => sc.widgets.some((w) => w.type === "spectrum"));
  const [source, setSource] = useState<{ url: string; proxied: boolean; analyser: boolean } | null>(null);
  useEffect(() => {
    if (!token || !radioUrl) { setSource(null); return; }
    if (native) { setSource({ url: new URL(radioUrl, location.href).href, proxied: false, analyser: false }); return; }
    let alive = true;
    // сервер вирішує: пряма адреса (станція дала CORS) чи наш проксі; якщо не відповів — граємо як раніше
    const plain = { url: radioUrl, proxied: false, analyser: false };
    void fetch(`/api/public/screens/${token}/radio`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { url: string | null; proxied: boolean; analyser: boolean }) => { if (alive) setSource(j.url ? { url: j.url, proxied: j.proxied, analyser: j.analyser } : null); })
      .catch(() => { if (alive) setSource(plain); });
    return () => { alive = false; };
  }, [token, radioUrl, wantsViz]);

  const srcUrl = liveAudio ? null : source?.url ?? null;
  const wantCors = !!source?.analyser && !source.proxied;
  useEffect(() => {
    if (!native || !srcUrl) return;
    native.radioPlay(srcUrl, radioVolume);
    return () => native.radioStop();
  }, [srcUrl]);
  useEffect(() => {
    if (native) return;
    const el = audio.current;
    if (!el || !srcUrl) { setNeedTap(false); return; }
    el.volume = radioVolume;
    let retry = 2000, timer: number | undefined, blocked = false;
    let wanted = false, stopping = false, corsDropped = false;
    const start = () => {
      // crossOrigin лише коли станція справді дала CORS: інакше елемент не завантажиться взагалі
      const want = wantCors && !corsDropped ? "anonymous" : null;
      if ((el.crossOrigin ?? null) !== want) { el.crossOrigin = want; if (el.getAttribute("src")) { el.removeAttribute("src"); el.load(); } }
      if (el.src !== srcUrl) { el.src = srcUrl; el.load(); }
      wanted = true;
      el.play().then(() => { blocked = false; setNeedTap(false); retry = 2000; if (source?.analyser) attachSpectrum(el); }).catch(() => { blocked = true; setNeedTap(true); });
    };
    // паузу поставили не ми: якщо в цей момент грає відеофон — ТБ не тягне обидва; переходимо на кадр і повертаємо радіо
    const onPause = () => {
      if (!wanted || stopping || blocked) return;
      const v = document.querySelector<HTMLVideoElement>("video.bgv.on");
      if (v && !v.paused && !v.ended) { rememberSingleMedia(); setSingleMedia(true); console.warn("radio paused by video: switching to poster background"); }
      clearTimeout(timer); timer = window.setTimeout(start, 800);
    };
    el.addEventListener("pause", onPause);
    // Автозапуск зі звуком заборонено: будь-яка кнопка пульта / дотик вмикає (як в акваріумі)
    const kick = () => { resumeSpectrum(); if (blocked) start(); };
    for (const ev of ["pointerdown", "touchstart", "keydown"]) addEventListener(ev, kick, true);
    // обрив стріму: перезапуск із наростаючою паузою
    const onFail = () => {
      if (blocked) return;
      // станція передумала щодо CORS — радіо важливіше за спектр, вмикаємось без нього
      if (wantCors && !corsDropped && el.error) { corsDropped = true; clearTimeout(timer); start(); return; }
      clearTimeout(timer); timer = window.setTimeout(() => { retry = Math.min(retry * 2, 60_000); start(); }, retry);
    };
    el.addEventListener("error", onFail); el.addEventListener("stalled", onFail); el.addEventListener("ended", onFail);
    start();
    return () => {
      stopping = true; clearTimeout(timer);
      for (const ev of ["pointerdown", "touchstart", "keydown"]) removeEventListener(ev, kick, true);
      el.removeEventListener("pause", onPause); el.removeEventListener("error", onFail); el.removeEventListener("stalled", onFail); el.removeEventListener("ended", onFail);
      el.pause(); el.removeAttribute("src"); el.load();
    };
  }, [srcUrl, wantCors]);
  useEffect(() => { if (native) native.radioVolume(radioVolume); else if (audio.current) audio.current.volume = radioVolume; }, [radioVolume]);

  // Звукові сповіщення. Памʼять подій ведеться завжди, навіть з вимкненим звуком: інакше після
  // ввімкнення в кабінеті екран одразу «згадав» би давно минулу подію.
  const alertSounds = !!live?.screen?.config.alertSounds;
  const alertVolume = live?.screen?.config.alertVolume ?? 0.8;
  const alertMem = useRef(new Map<string, { mem: AlertMemory; at: string }>());
  const airMem = useRef(newAirMemory());
  // ms — скільки тримати (голосове з бота — поки звучить), інакше TOAST_MS
  const [toast, setToast] = useState<{ kind: AlertKind | "tg"; text: string; ms?: number } | null>(null);
  const [soundLocked, setSoundLocked] = useState(false);
  // Найважливіша подія: напис і голос (Kateryna); якщо голос не завантажився — синтезований сигнал
  const announce = (events: AlertEvent[]) => {
    if (!events.length || !alertSounds) return;
    const top = ALERT_PRIORITY.find((k) => events.some((e) => e.kind === k))!;
    const same = events.filter((e) => e.kind === top);
    setToast({ kind: top, text: [...new Set(same.map((e) => e.text))].join(" · ") });
    void playVoice(voiceClips(same[0]!), alertVolume).then((ms) => { duckFor(ms || playChime(top, alertVolume)); });
  };
  /** На ms притишити радіо й пряму трансляцію, щоб сповіщення чи голосове було чути. */
  const duckFor = (ms: number) => {
    if (!ms) return;
    dispatchEvent(new CustomEvent(LIVE_DUCK, { detail: ms }));
    if (!srcUrl) return;
    const duck = radioVolume * 0.25;
    if (native) native.radioVolume(duck); else if (audio.current) audio.current.volume = duck;
    window.setTimeout(() => { if (native) native.radioVolume(radioVolume); else if (audio.current) audio.current.volume = radioVolume; }, ms);
  };
  // Голосові з телеграм-бота закладу: по черзі, сигнал + голос + банер, поки звучить. Звук — як у сповіщень
  // (гучність alertVolume), але незалежно від перемикача «Сповіщення»: це навмисне повідомлення людини.
  const latest = useRef({ alertVolume, duckFor });
  latest.current = { alertVolume, duckFor };
  const tgQueue = useRef<Promise<void>>(Promise.resolve());
  // текстовий банер з бота: великий напис унизу; новий замінює попередній
  const [banner, setBanner] = useState<{ text: string; from: string; id: number; ms: number } | null>(null);
  useEffect(() => {
    if (!banner) return;
    const t = window.setTimeout(() => setBanner((b) => (b?.id === banner.id ? null : b)), banner.ms);
    return () => clearTimeout(t);
  }, [banner]);
  useEffect(() => {
    const on = (e: Event) => {
      const m = (e as CustomEvent<{ kind?: string; url?: string; from?: string; text?: string; seconds?: number }>).detail;
      if (m?.kind === "text" && m.text) {
        const ms = Math.max(5, Math.min(120, Number(m.seconds) || 20)) * 1000;
        setBanner({ text: m.text, from: m.from || "Telegram", id: Date.now(), ms });
        if (chimesReady()) latest.current.duckFor(playChime("message", latest.current.alertVolume));
        return;
      }
      if (m?.kind !== "voice" || !m.url) return;
      const url = m.url, from = m.from || "Telegram";
      tgQueue.current = tgQueue.current.then(async () => {
        const { alertVolume: vol, duckFor: duck } = latest.current;
        if (!chimesReady()) { setToast({ kind: "tg", text: `🎙 Голосове від ${from} — натисніть будь-яку кнопку пульта, щоб телевізор міг грати звук`, ms: 15_000 }); return; }
        const chime = playChime("message", vol);
        const ms = await playUrl(url, vol, chime);
        if (!ms) { setToast({ kind: "tg", text: `🎙 ${from}: голосове не вдалося програти`, ms: 8000 }); return; }
        setToast({ kind: "tg", text: `🎙 ${from}`, ms: ms + 1500 });
        duck(ms);
        await new Promise((ok) => window.setTimeout(ok, ms + 600));
      }).catch(() => {});
    };
    addEventListener(TG_MESSAGE_EVENT, on);
    return () => removeEventListener(TG_MESSAGE_EVENT, on);
  }, []);
  // Голос розмовного аватара: по черзі, з притишенням радіо. Гучність — як у сповіщень. Якщо звук ще не дозволено
  // пультом, відповідь лишається текстом у віджеті, а внизу — підказка.
  const avatarQueue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    const on = (e: Event) => {
      const m = (e as CustomEvent<AvatarScreenMsg>).detail;
      // голос уже в стрімі аватара: файл поверх нього звучав би вдруге і раніше за губи
      if (m.type !== "avatar_reply" || !m.url || avatarVoiceInStream()) return;
      const url = m.url;
      avatarQueue.current = avatarQueue.current.then(async () => {
        const { alertVolume: vol, duckFor: duck } = latest.current;
        if (!chimesReady()) { setToast({ kind: "tg", text: "🔇 Аватар відповідає текстом — натисніть будь-яку кнопку пульта, щоб увімкнути його голос", ms: 10_000 }); return; }
        const ms = await playUrl(url, vol);
        if (!ms) return;
        duck(ms);
        await new Promise((ok) => window.setTimeout(ok, ms + 300));
      }).catch(() => {});
    };
    addEventListener(AVATAR_EVENT, on);
    return () => removeEventListener(AVATAR_EVENT, on);
  }, []);
  // звук (Web Audio) дозволяється першою кнопкою пульта — завжди, не лише з увімкненими сповіщеннями: голосові з бота
  useEffect(() => {
    const kick = () => unlockChimes();
    for (const ev of ["pointerdown", "touchstart", "keydown"]) addEventListener(ev, kick, true);
    return () => { for (const ev of ["pointerdown", "touchstart", "keydown"]) removeEventListener(ev, kick, true); };
  }, []);
  useEffect(() => {
    if (!live?.screen) return;
    const devs = new Map((live.screen.devices ?? []).map((d) => [d.id, d]));
    const events: AlertEvent[] = [];
    for (const id of live.screen.deviceIds) {
      const st = live.states.get(id);
      if (!st || st.stale) continue;
      let rec = alertMem.current.get(id);
      if (!rec) { rec = { mem: newAlertMemory(), at: "" }; alertMem.current.set(id, rec); }
      if (rec.at === st.updatedAt) continue;          // hello і новий конфіг повторюють той самий замір
      rec.at = st.updatedAt;
      const d = devs.get(id);
      events.push(...detectAlerts(rec.mem, st.metrics, { alertSoc: d?.alertSoc ?? null, alertPvPct: d?.alertPvPct ?? null, pvKwp: d?.pvKwp ?? null }, Date.now()));
    }
    announce(events);
  }, [live]);
  // «Перевірити» в кабінеті: подія як справжня; якщо звук вимкнено чи браузер його ще не дозволив — пишемо про це
  useEffect(() => {
    const onTest = (e: Event) => {
      const t = ALERT_TESTS.find((x) => x.kind === (e as CustomEvent).detail);
      if (!t) return;
      if (!alertSounds) setToast({ kind: t.kind, text: `${t.event.text} — звукові сповіщення вимкнені в налаштуваннях екрана` });
      else if (!chimesReady()) setToast({ kind: t.kind, text: `${t.event.text} — звук ще не дозволено: натисніть будь-яку кнопку пульта` });
      else announce([t.event]);
    };
    addEventListener(TEST_ALERT_EVENT, onTest);
    return () => removeEventListener(TEST_ALERT_EVENT, onTest);
  });
  // повітряна тривога в області екрана (стрічка є, коли в екрана задано локацію)
  useEffect(() => { announce(detectAirAlert(airMem.current, live?.feeds.alert ?? null)); }, [live?.feeds.alert]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.ms ?? TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);
  // асистент говорить тим самим звуком: без дозволу його голос лишається в телефоні гостя
  const needSound = alertSounds || !!live?.screen && scenesOf(live.screen.config).some((sc) => sc.widgets.some((w) => w.type === "assistant"));
  // звук сповіщень дозволений лише після кнопки пульта (у застосунку Android — одразу)
  useEffect(() => {
    if (!needSound) { setSoundLocked(false); return; }
    unlockChimes();
    if (alertSounds) preloadVoices();
    const check = () => setSoundLocked(!chimesReady());
    const t = window.setTimeout(check, 1000);
    const kick = () => { unlockChimes(); window.setTimeout(check, 300); };
    for (const ev of ["pointerdown", "touchstart", "keydown"]) addEventListener(ev, kick, true);
    return () => { clearTimeout(t); for (const ev of ["pointerdown", "touchstart", "keydown"]) removeEventListener(ev, kick, true); };
  }, [alertSounds, needSound]);

  if (isPairPage || !token) return <Pair />;
  if (live?.error && /не знайдено|перевипущене/.test(live.error)) { clearToken(); }
  if (!live?.screen) return <Msg>{live?.error ?? "Завантаження…"}</Msg>;

  const { screen } = live;
  if (!scene) return <Msg>Екран порожній</Msg>;
  const bg = scene.backgroundId ? (screen.backgrounds?.[scene.backgroundId] ?? (scene.backgroundId === screen.config.backgroundId ? screen.background : null)) : null;
  const files = bg?.files;
  const isImage = bg?.kind === "image";
  const best = files ? (files["1080"] ?? files["720"]) : null;
  const video = isImage ? null : best;
  const lite = new URLSearchParams(location.search).has("lite");   // діагностика: без відео і розмиття
  const media = (f: string) => (f.startsWith("http") ? f : `/media/${f}`);
  const preview = bg?.preview ? media(bg.preview) : null;
  const image = isImage && best && !lite ? media(best) : null;   // фото-фон: нерухомий кадр, радіо не заважає
  const mode = screen.config.tvVideo ?? "auto";
  // камера чи пряма трансляція в сцені — теж медіаелемент, і вона важливіша за рухомий фон
  const slots: TalkSlot[] = talk ? talkLayout(scene, scenesOf(screen.config), talk)
    : scene.widgets.map((w) => ({ w, x: w.x, y: w.y, width: w.w, height: w.h, scale: 1 }));
  const hasCamera = slots.some(({ w }) => (w.type === "camera" && Array.isArray(w.props?.cameras) && w.props.cameras.length > 0) || (w.type === "live" && !!w.props?.pathId));
  // радіо/камера + відео на ТБ з одним медіаелементом -> кадр замість відео; вручну можна примусити будь-який режим
  const posterOnly = ((!!radioUrl && !native) || hasCamera) && (mode === "poster" || (mode === "auto" && singleMedia));
  const src = !lite && !posterOnly && video ? media(video) : null;
  // повноекранний банер тривоги, якщо в будь-якій сцені є віджет тривоги з увімкненим оверлеєм
  const overlay = scenesOf(screen.config).some((sc) => sc.widgets.some((w) => w.type === "alert" && w.props?.overlay !== false));

  return <div class={`screen theme-${scene.theme}${lite ? " lite" : ""}`}>
    {/* однаковий фон у сусідніх сцен не перезапускається: Background тримається за src */}
    <Background src={src} image={image} poster={!lite ? preview : null} />
    <div class="scene" key={scene.id}>
      {slots.map(({ w, ...s }) => (
        <Slot key={w.id} s={s}>
          <Widget type={w.type} volume={alertVolume} state={w.deviceId ? live.states.get(w.deviceId) : undefined} props={w.type === "text" || w.type === "menu" ? { ...w.props, theme: scene.theme } : w.props} token={token} deviceId={w.deviceId}
            device={screen.devices?.find((d) => d.id === w.deviceId)} socHistory={w.deviceId ? live.socHistory.get(w.deviceId) : undefined}
            feeds={live.feeds} menus={screen.menus} hasLocation={!!screen.location} outageSince={w.deviceId ? live.outageSince.get(w.deviceId) : undefined} radioUrl={radioUrl} />
        </Slot>
      ))}
    </div>
    {overlay && <AlertOverlay feed={live.feeds.alert} />}
    {toast && <div class={`event-toast ev-${toast.kind}`}>{toast.text}</div>}
    {banner && <div class="tg-banner" key={banner.id}><div class="tg-from">✍️ {banner.from}</div><div class="tg-text">{banner.text}</div></div>}
    {srcUrl && !native && <audio ref={audio} preload="none" />}
    {soundLocked && !needTap && <div class="unmute" onClick={() => { unlockChimes(); setSoundLocked(!chimesReady()); }}>🔔 Натисніть будь-яку кнопку, щоб увімкнути {alertSounds ? "звукові сповіщення" : "голос асистента"}</div>}
    {needTap && <div class="unmute" onClick={() => audio.current?.play().then(() => setNeedTap(false)).catch(() => {})}>🔇 Натисніть будь-яку кнопку, щоб увімкнути радіо</div>}
    {screen.branding && <div class="brand">SunHunter TV · tv.sun-hunter.men</div>}
    {screen.branding && <Plaque />}
    <div class={`conn conn-${live.status}`} title={live.status} />
    <TvMenu />
  </div>;
}

// і на заглушці меню OK лишається: зависле «Завантаження…» чи порожній екран теж можна відв'язати
/** Місце віджета на сцені. Показане асистентом (cell) збільшується до свого місця: картка буває вищою за задану, тому міряємо. */
function Slot({ s, children }: { s: Omit<TalkSlot, "w">; children: preact.ComponentChildren }) {
  const el = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  const cell = s.cell;
  useEffect(() => {
    if (!cell) return;
    const m = () => {
      const e = el.current, p = e?.offsetParent as HTMLElement | null, c = e?.firstElementChild as HTMLElement | null;
      if (c && p?.offsetHeight) setH(Math.max(c.offsetHeight, c.scrollHeight) / p.offsetHeight * 100);
    };
    m();
    const t = window.setInterval(m, 1000);       // вміст дозавантажується (меню, погода, графік)
    return () => clearInterval(t);
  }, [!!cell]);
  const f = cell ? fitCell(cell, s.width, Math.max(s.height, h)) : s;
  return <div ref={el} class="slot" style={{ left: `${f.x}%`, top: `${f.y}%`, width: `${s.width}%`, height: `${s.height}%`, transform: cell ? `scale(${f.scale})` : "", transformOrigin: "0 0" }}>{children}</div>;
}

const Msg = ({ children }: { children: preact.ComponentChildren }) => <div class="screen theme-dark"><GradientBackground /><div class="msg">{children}</div><TvMenu /></div>;
