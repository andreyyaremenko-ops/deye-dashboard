/**
 * Сторінка гостя: відкривається з QR на телевізорі (/a/<квиток>). Без логіну. Гість затискає кнопку й говорить,
 * запис (MediaRecorder: webm/opus у Chrome, mp4/aac у Safari) іде на API, агент закладу відповідає — голосом на ТБ,
 * текстом тут. Одна розмова на екран; сесія гасне після тиші.
 */
import { useEffect, useRef, useState } from "react";
import { AVATAR_MAX_UTTERANCE_S } from "@deye/shared/avatar";

type Phase = "joining" | "ready" | "recording" | "sending" | "error" | "ended";
interface Turn { q: string; a: string }

const MIN_MS = 500;
const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message ?? `Помилка ${r.status}`), { code: j.error as string | undefined });
  return j as T;
}

export function Talk({ ticket }: { ticket: string }) {
  const [phase, setPhase] = useState<Phase>("joining");
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [screenName, setScreenName] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const sid = useRef<string | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<{ r: MediaRecorder; chunks: Blob[]; startedAt: number; timer: number } | null>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  /** кнопку ще тримають: перший дотик чекає дозволу на мікрофон, і його вже могли відпустити */
  const held = useRef(false);

  useEffect(() => {
    document.title = "Розмова з аватаром";
    postJson<{ sessionId: string; screenName: string }>("/api/public/avatar/join", { ticket })
      .then((j) => { sid.current = j.sessionId; setScreenName(j.screenName); setPhase("ready"); })
      .catch((e: Error) => { setError(e.message); setPhase("error"); });
    const leave = () => {
      if (!sid.current) return;
      void fetch(`/api/public/avatar/sessions/${sid.current}/leave`, { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
    };
    addEventListener("pagehide", leave);
    return () => { removeEventListener("pagehide", leave); stream.current?.getTracks().forEach((t) => t.stop()); };
  }, [ticket]);
  useEffect(() => { logEnd.current?.scrollIntoView({ behavior: "smooth" }); }, [turns, phase]);

  const failSession = (e: Error & { code?: string }) => {
    if (e.code === "no_session" || e.code === "expired") { setPhase("ended"); setError(e.message); return; }
    setHint(e.message); setPhase("ready");
  };
  const listening = (on: boolean) => {
    if (sid.current) void postJson(`/api/public/avatar/sessions/${sid.current}/listening`, { on }).catch(() => {});
  };

  const start = async () => {
    if (phase !== "ready" || rec.current) return;
    held.current = true;
    setHint(null);
    try {
      if (!stream.current) stream.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      setHint("Без доступу до мікрофона аватар вас не почує. Дозвольте мікрофон у налаштуваннях браузера для цього сайту.");
      return;
    }
    if (!held.current) { setHint("Мікрофон дозволено. Тепер затисніть кнопку й говоріть"); return; }
    const mimeType = MIME_CANDIDATES.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
    const r = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const timer = window.setTimeout(() => stop(), AVATAR_MAX_UTTERANCE_S * 1000);
    rec.current = { r, chunks, startedAt: Date.now(), timer };
    r.start();
    setPhase("recording");
    listening(true);
  };

  const stop = () => {
    held.current = false;
    const cur = rec.current;
    if (!cur) return;
    rec.current = null;
    clearTimeout(cur.timer);
    const short = Date.now() - cur.startedAt < MIN_MS;
    cur.r.onstop = () => {
      if (short) { setHint("Затисніть кнопку і говоріть, поки тримаєте"); setPhase("ready"); listening(false); return; }
      const type = (cur.r.mimeType || cur.chunks[0]?.type || "audio/webm").split(";")[0]!;
      void send(new Blob(cur.chunks, { type }), type);
    };
    cur.r.stop();
  };

  const send = async (blob: Blob, type: string) => {
    setPhase("sending");
    try {
      const r = await fetch(`/api/public/avatar/sessions/${sid.current}/speak`, { method: "POST", headers: { "content-type": type }, body: blob });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(j.message ?? `Помилка ${r.status}`), { code: j.error });
      setTurns((t) => [...t, { q: j.transcript ?? "", a: j.text ?? "" }]);
      setPhase("ready");
    } catch (e) { failSession(e as Error & { code?: string }); }
  };

  const label = phase === "recording" ? "Говоріть… відпустіть, коли закінчите" : phase === "sending" ? "Аватар думає…" : "Затисніть і говоріть";

  return <div className="talk">
    <header className="talk-head">
      <div className="talk-title">Розмова з аватаром</div>
      {screenName && <div className="talk-sub">{screenName} · відповідь звучить на екрані</div>}
    </header>
    <main className="talk-log">
      {phase === "joining" && <p className="talk-note">Підключаюсь…</p>}
      {phase === "ready" && !turns.length && <p className="talk-note">Запитайте про меню, ціни чи чи буде світло. Тримайте кнопку, поки говорите.</p>}
      {turns.map((t, i) => <div key={i} className="talk-turn">
        {t.q && <div className="talk-q">{t.q}</div>}
        <div className="talk-a">{t.a}</div>
      </div>)}
      {(phase === "error" || phase === "ended") && <div className="talk-error">{error}<br /><span>Відскануйте QR з екрана ще раз.</span></div>}
      <div ref={logEnd} />
    </main>
    {(phase === "ready" || phase === "recording" || phase === "sending") && <footer className="talk-foot">
      {hint && <div className="talk-hint">{hint}</div>}
      <button className={`talk-btn talk-${phase}`} disabled={phase === "sending"}
        onPointerDown={(e) => { e.preventDefault(); void start(); }}
        onPointerUp={stop} onPointerCancel={stop} onPointerLeave={() => { if (rec.current) stop(); }}
        onContextMenu={(e) => e.preventDefault()}>
        <span className="talk-mic">{phase === "sending" ? "…" : "🎙"}</span>
      </button>
      <div className="talk-label">{label}</div>
    </footer>}
  </div>;
}
