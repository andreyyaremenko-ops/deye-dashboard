/**
 * Телефон гостя: відкривається з QR віджета «Голосовий асистент» (/t/<квиток>), без логіну. Спершу мікрофон, тоді
 * розмова — щоб відмова в доступі не спалила одноразовий квиток. Голос агента звучить із ТБ, якщо той сказав, що
 * може (атрибут sound=1); тоді мікрофон мовчить, поки агент говорить, інакше він чув би сам себе.
 */
import { useEffect, useRef, useState } from "react";
import { createAudioAnalyser, createLocalAudioTrack, Room, RoomEvent, Track, type LocalAudioTrack, type RemoteParticipant } from "livekit-client";
import { ASSISTANT_INTERRUPT_TOPIC, ASSISTANT_LEVEL_TOPIC, ASSISTANT_TV_SOUND, type AssistantJoin, type AssistantTicketInfo } from "@deye/shared/assistant";

type Phase = "loading" | "ready" | "joining" | "talk" | "ended" | "error";
interface Line { id: string; who: "me" | "ai"; text: string }
/** Запас на затримку звуку ТБ після того, як агент договорив. */
const TV_TAIL_MS = 500;
const NO_AGENT_MS = 15_000;

async function req<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { message?: string }).message ?? `Помилка ${r.status}`);
  return j as T;
}
const micError = (e: unknown) => {
  const n = (e as { name?: string }).name;
  if (!window.isSecureContext || !navigator.mediaDevices) return "Цей браузер не дає доступу до мікрофона. Відкрийте посилання в Chrome чи Safari.";
  if (n === "NotAllowedError") return "Без мікрофона розмови не вийде. Дозвольте доступ у налаштуваннях сайту й спробуйте ще раз.";
  if (n === "NotFoundError") return "Мікрофон не знайдено.";
  return e instanceof Error ? e.message : String(e);
};

export default function VoiceTalk({ ticket }: { ticket: string }) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [info, setInfo] = useState<AssistantTicketInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agent, setAgent] = useState("");
  const [tvSound, setTvSound] = useState(false);
  const [muted, setMuted] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const room = useRef<Room | null>(null);
  const mic = useRef<LocalAudioTrack | null>(null);
  const sid = useRef<string | null>(null);
  const cleanup = useRef<(() => void)[]>([]);
  const open = useRef(true);           // чи зараз мікрофон має чути
  const heard = useRef(false);         // чи агент сказав хоч щось: без цього кінець розмови — збій, а не прощання
  const log = useRef<HTMLDivElement>(null);
  const orb = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const stick = useRef(true);          // гість не відгорнув текст угору — тримаємо останні слова на виду

  useEffect(() => {
    document.title = "Голосовий асистент";
    req<AssistantTicketInfo>(`/api/public/assistant/tickets/${encodeURIComponent(ticket)}`)
      .then((j) => { setInfo(j); setPhase("ready"); }).catch((e: Error) => { setError(e.message); setPhase("error"); });
    const leave = () => { if (sid.current) void fetch(`/api/public/assistant/sessions/${sid.current}/leave`, { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {}); };
    addEventListener("pagehide", leave);
    return () => { removeEventListener("pagehide", leave); leave(); stop(); };
  }, [ticket]);
  useEffect(() => { stick.current = true; }, [phase]);       // кінець розмови чи помилку видно одразу
  useEffect(() => { const e = log.current; if (e && stick.current) e.scrollTop = e.scrollHeight; }, [lines, phase]);

  const stop = () => {
    cleanup.current.splice(0).forEach((f) => f());
    mic.current?.stop(); mic.current = null; sid.current = null;
    void room.current?.disconnect(); room.current = null;
  };
  const finish = (msg: string | null) => { stop(); setError(msg); setPhase("ended"); };

  const start = async () => {
    setPhase("joining"); setError(null);
    try { mic.current = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }); }
    catch (e) { setError(micError(e)); setPhase("ready"); return; }
    try {
      const j = await req<AssistantJoin>("/api/public/assistant/join", { ticket });
      sid.current = j.sid;
      // Firefox не домовляється з LiveKit в одному зʼєднанні (див. apps/tv/src/assistant.tsx)
      const r = new Room({ singlePeerConnection: false }); room.current = r;
      const sync = () => {
        const all = [...r.remoteParticipants.values()];
        setAgent(all.find((p) => p.isAgent)?.attributes["lk.agent.state"] ?? "");
        setTvSound(all.some((p) => p.attributes[ASSISTANT_TV_SOUND] === "1"));
      };
      r.on(RoomEvent.ParticipantConnected, sync).on(RoomEvent.ParticipantDisconnected, sync).on(RoomEvent.ParticipantAttributesChanged, sync);
      r.on(RoomEvent.TrackSubscribed, (t, _pub, p: RemoteParticipant) => {
        if (t.kind !== Track.Kind.Audio || !p.isAgent) return;
        const el = t.attach(); el.dataset.agent = "1"; document.body.appendChild(el);
        cleanup.current.push(() => { t.detach(); el.remove(); });
        sync();
      });
      r.on(RoomEvent.Disconnected, () => { if (room.current === r) finish(heard.current ? null : "Асистент зараз не може відповісти. Спробуйте трохи згодом."); });
      r.registerTextStreamHandler("lk.transcription", (reader, from) => {
        const who = r.remoteParticipants.get(from.identity)?.isAgent ? "ai" : "me";
        if (who === "ai") heard.current = true;
        const id = `${who}:${reader.info.attributes?.["lk.segment_id"] ?? reader.info.id}`;
        void (async () => {
          let text = "";
          for await (const part of reader) {
            text += part;
            const t = text;
            setLines((ls) => (ls.some((l) => l.id === id) ? ls.map((l) => (l.id === id ? { ...l, text: t } : l)) : [...ls, { id, who, text: t }]));
          }
        })().catch(() => {});
      });
      await r.connect(j.url, j.token);
      await r.localParticipant.publishTrack(mic.current!, { source: Track.Source.Microphone });
      void r.startAudio().catch(() => {});
      setPhase("talk"); sync();

      const an = createAudioAnalyser(mic.current!);
      const lvl = setInterval(() => {
        const v = open.current ? Math.min(1, an.calculateVolume() * 2) : 0;
        orb.current?.style.setProperty("--lvl", v.toFixed(2));      // повз рендер: 10 разів на секунду
        if (v > 0.03) void r.localParticipant.publishData(new Uint8Array([Math.round(v * 255)]), { reliable: false, topic: ASSISTANT_LEVEL_TOPIC }).catch(() => {});
      }, 100);
      const lost = setTimeout(() => { if (![...r.remoteParticipants.values()].some((p) => p.isAgent)) { leaveNow(); finish("Асистент не відповідає. Спробуйте ще раз за хвилину."); } }, NO_AGENT_MS);
      cleanup.current.push(() => { clearInterval(lvl); clearTimeout(lost); void an.cleanup(); });
      // екран телефона не має гаснути посеред розмови
      const lock = await navigator.wakeLock?.request("screen").catch(() => null);
      if (lock) cleanup.current.push(() => void lock.release().catch(() => {}));
    } catch (e) { leaveNow(); stop(); setError(e instanceof Error ? e.message : String(e)); setPhase("error"); }
  };
  const leaveNow = () => { if (sid.current) void req(`/api/public/assistant/sessions/${sid.current}/leave`, {}).catch(() => {}); };

  // голос із ТБ: телефон мовчить і не слухає, поки агент говорить
  const speaking = agent === "speaking";
  useEffect(() => {
    document.querySelectorAll<HTMLAudioElement>("audio[data-agent]").forEach((el) => { el.muted = tvSound; });
    const set = (on: boolean) => { open.current = on; const t = mic.current?.mediaStreamTrack; if (t) t.enabled = on; };
    if (muted || (tvSound && speaking)) { set(false); return; }
    const t = setTimeout(() => set(true), tvSound ? TV_TAIL_MS : 0);
    return () => clearTimeout(t);
  }, [tvSound, speaking, muted, phase, lines.length === 0]);

  const interrupt = () => void room.current?.localParticipant.publishData(new Uint8Array([1]), { reliable: true, topic: ASSISTANT_INTERRUPT_TOPIC }).catch(() => {});
  const label = !agent || agent === "initializing" ? "Зʼєдную…" : speaking ? "Говорить" : agent === "thinking" ? "Думає…" : muted ? "Мікрофон вимкнено" : "Слухаю — говоріть";

  const before = phase === "ready" || phase === "joining";
  const mood = phase !== "talk" ? "idle" : speaking ? "speaking" : agent === "thinking" ? "thinking" : muted ? "muted" : "listening";

  return <div className={`vt vt-${phase === "talk" ? "live" : "still"}`}>
    <header className="vt-head"><b>{info?.name ?? "Голосовий асистент"}</b>{info?.screenName && <span>{info.screenName}</span>}</header>
    <main className="vt-log" ref={log} onScroll={(e) => { const x = e.currentTarget; 
        // прокрутка вгору — лише рукою гостя: новий текст scrollTop не зменшує
        if (x.scrollTop < lastTop.current - 2) stick.current = false;
        if (x.scrollHeight - x.scrollTop - x.clientHeight < 60) stick.current = true;
        lastTop.current = x.scrollTop; }}>
      {lines.map((l, i) => <p key={l.id} className={`vt-line ${l.who}${i === lines.length - 1 ? " last" : ""}`}>{l.text}</p>)}
      {phase === "ended" && !error && <p className="vt-note">Розмову завершено.<br />Щоб почати нову, відскануйте QR-код на екрані ще раз.</p>}
      {error && <p className="vt-error">{error}</p>}
    </main>
    <footer className="vt-dock">
      {phase !== "ended" && phase !== "error" && <div ref={orb} className={`vt-orb ${mood}`} aria-hidden><i /><i /><i /></div>}
      {before && <>
        <p className="vt-note">Дозвольте мікрофон і говоріть, як у звичайній розмові. Відповідь прозвучить із {info?.sound === "tv" ? "телевізора" : "телефона"}.</p>
        <button className="vt-start" disabled={phase === "joining"} onClick={() => void start()}>{phase === "joining" ? "Зʼєдную…" : "Почати розмову"}</button>
        <p className="vt-fine">До {info?.maxMinutes} хв. Голос обробляє сервіс штучного інтелекту, запису ми не зберігаємо.</p>
      </>}
      {phase === "loading" && <p className="vt-note">Завантаження…</p>}
      {phase === "talk" && <>
        <div className="vt-state" role="status">{label}</div>
        <div className="vt-row">
          <button className={`vt-round${muted ? " on" : ""}`} aria-pressed={muted} onClick={() => setMuted(!muted)}>
            <span><Ico d={muted ? "M9 9v2a3 3 0 0 0 5 2.2M15 10V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3M4 4l16 16" : "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3"} /></span>{muted ? "Увімкнути" : "Мікрофон"}</button>
          <button className="vt-round" disabled={!speaking} onClick={interrupt}><span><Ico d="M8 5v14M16 5v14" /></span>Перебити</button>
          <button className="vt-round end" onClick={() => { leaveNow(); finish(null); }}><span><Ico d="M6 6l12 12M18 6L6 18" /></span>Завершити</button>
        </div>
      </>}
    </footer>
  </div>;
}

const Ico = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
