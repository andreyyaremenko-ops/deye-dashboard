/**
 * Розмовний аватар, етап 1: замість відео — «обличчя» з анімацією стану, QR для гостя і текст відповіді.
 * QR-квиток беремо в API і перепитуємо, коли він от-от зміниться; стан і відповіді приходять по WS (AVATAR_EVENT).
 * Голос відповіді програє app.tsx (той самий Web Audio, що й голосові з бота), тут лише картинка.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import qrcode from "qrcode-generator";
import type { AvatarScreenMsg, AvatarState, AvatarTicketInfo } from "@deye/shared/avatar";
import { AVATAR_EVENT } from "./live.ts";

/** Скільки показувати відповідь після того, як вона мала б прозвучати. */
const BUBBLE_EXTRA_MS = 12_000;
/** Тривалість мови за довжиною тексту: ~14 символів за секунду — для анімації «говорить». */
const speakMs = (text: string) => Math.max(2500, Math.round(text.length * 70));

const STATUS: Record<AvatarState, string> = {
  idle: "", guest: "Гість на звʼязку", listening: "Слухаю…", thinking: "Думаю…", speaking: "",
};

export function AvatarWidget({ cls, token, props }: { cls: string; token: string; props: Record<string, unknown> }) {
  const name = String(props.name ?? "").trim();
  const caption = String(props.caption ?? "").trim() || "Відскануйте й поговоріть зі мною";
  const [info, setInfo] = useState<AvatarTicketInfo | null>(null);
  const [state, setState] = useState<AvatarState>("idle");
  const [bubble, setBubble] = useState<{ q: string; a: string; id: number } | null>(null);
  const refetch = useRef<() => void>(() => {});

  // квиток для QR: перепитуємо, коли сервер каже; при помилці — за 30 с
  useEffect(() => {
    if (!token) return;
    let alive = true, timer: number | undefined;
    const load = () => {
      clearTimeout(timer);
      fetch(`/api/public/screens/${encodeURIComponent(token)}/avatar`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((j: AvatarTicketInfo) => { if (!alive) return; setInfo(j); timer = window.setTimeout(load, Math.max(5, j.refreshS) * 1000); })
        .catch(() => { if (alive) { setInfo(null); timer = window.setTimeout(load, 30_000); } });
    };
    refetch.current = load;
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [token]);

  useEffect(() => {
    let speakTimer: number | undefined;
    const on = (e: Event) => {
      const m = (e as CustomEvent<AvatarScreenMsg>).detail;
      if (m.type === "avatar_state") {
        clearTimeout(speakTimer);
        setState(m.state);
        // розмова закінчилась або почалась — QR має зникнути чи зʼявитись одразу, а не за хвилину
        if (m.state === "idle" || m.state === "guest") refetch.current();
        if (m.state === "idle") setBubble(null);
        return;
      }
      const id = Date.now();
      setBubble({ q: m.transcript, a: m.text, id });
      setState("speaking");
      clearTimeout(speakTimer);
      speakTimer = window.setTimeout(() => setState((s) => (s === "speaking" ? "guest" : s)), speakMs(m.text));
    };
    addEventListener(AVATAR_EVENT, on);
    return () => { removeEventListener(AVATAR_EVENT, on); clearTimeout(speakTimer); };
  }, []);

  // відповідь тримається, поки звучить, і ще трохи
  useEffect(() => {
    if (!bubble) return;
    const t = window.setTimeout(() => setBubble((b) => (b?.id === bubble.id ? null : b)), speakMs(bubble.a) + BUBBLE_EXTRA_MS);
    return () => clearTimeout(t);
  }, [bubble]);

  const url = info?.online && !info.busy && state === "idle" ? info.url : null;
  const svg = useMemo(() => {
    if (!url) return "";
    try { const q = qrcode(0, "M"); q.addData(url); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); }
    catch { return ""; }
  }, [url]);

  const offline = !!info && !info.online;
  const status = offline ? "Зараз відпочиваю" : info?.busy && state === "idle" ? "Розмовляю з гостем" : STATUS[state];

  return <div class={`${cls} w-avatar av-${offline ? "off" : state}${props.card === false ? " menu-plain" : ""}`}>
    <div class="av-face"><div class="av-ring" /><div class="av-core">{name ? name.slice(0, 1).toUpperCase() : "AI"}</div></div>
    {name && <div class="av-name">{name}</div>}
    {status && <div class="av-status">{status}</div>}
    {bubble
      ? <div class="av-bubble" key={bubble.id}>
          {bubble.q && <div class="av-q">— {bubble.q}</div>}
          <div class="av-a">{bubble.a}</div>
        </div>
      : url && svg
        ? <div class="av-qr"><div class="qr-box" dangerouslySetInnerHTML={{ __html: svg }} /><div class="qr-cap">{caption}</div></div>
        : null}
  </div>;
}
