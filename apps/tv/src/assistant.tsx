/**
 * Голосовий асистент: QR для гостя, абстрактна анімація і голос агента через LiveKit.
 * Стан беремо в API (/assistant/<id>) і перепитуємо, коли змінюється квиток QR або прийшла подія WS.
 * Під час розмови ТБ заходить у кімнату слухачем. Клієнт LiveKit — окремий файл UMD, а не import: інакше він
 * потягнув би поліфіли в legacy-збірку для старих ТБ. Без WebRTC лишаються QR й анімація, а голос грає телефон.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import qrcode from "qrcode-generator";
import type { Room } from "livekit-client";
import lkUrl from "../node_modules/livekit-client/dist/livekit-client.umd.js?url";
import { ASSISTANT_GUEST, ASSISTANT_LEVEL_TOPIC, ASSISTANT_PALETTES, ASSISTANT_TV_SOUND, type AssistantScreenInfo, type AssistantScreenMsg } from "@deye/shared/assistant";
import { chimesReady, context } from "./chime.ts";
import { ASSISTANT_EVENT, ASSISTANT_SYNC } from "./live.ts";
import { LIVE_AUDIO } from "./live.tsx";

type Lk = typeof import("livekit-client");
type Mood = "off" | "idle" | "connecting" | "listening" | "thinking" | "speaking";

let lib: Promise<Lk> | null = null;
function loadLk(): Promise<Lk> {
  return lib ??= new Promise<Lk>((ok, fail) => {
    const s = document.createElement("script");
    s.src = lkUrl;
    s.onload = () => { const g = (window as unknown as { LivekitClient?: Lk }).LivekitClient; g?.Room ? ok(g) : fail(new Error("no LivekitClient")); };
    s.onerror = () => { lib = null; fail(new Error("livekit-client не завантажився")); };
    document.head.appendChild(s);
  });
}

/** Спільний для малювання стан: міняється часто, тому повз рендер. */
interface Pulse { mood: Mood; agent: () => number; guest: number; guestAt: number }

export function AssistantWidget({ cls, token, props, volume = 0.8 }: { cls: string; token: string; props: Record<string, unknown>; volume?: number }) {
  const id = String(props.assistantId ?? "");
  const caption = String(props.caption ?? "").trim() || "Скануйте й говоріть";
  const palette = ASSISTANT_PALETTES.find((p) => p.id === props.palette) ?? ASSISTANT_PALETTES[0]!;
  const [info, setInfo] = useState<AssistantScreenInfo | null>(null);
  const [mood, setMood] = useState<Mood>("idle");
  const [text, setText] = useState("");
  const pulse = useRef<Pulse>({ mood: "idle", agent: () => 0, guest: 0, guestAt: 0 });
  const vol = useRef(volume);
  vol.current = volume;

  useEffect(() => {
    if (!token || !id) return;
    let alive = true, timer: number | undefined, seq = 0;
    const load = () => {
      clearTimeout(timer);
      const n = ++seq;
      const next = (s: number) => { timer = window.setTimeout(load, s * 1000); };
      fetch(`/api/public/screens/${encodeURIComponent(token)}/assistant/${encodeURIComponent(id)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((j: AssistantScreenInfo) => { if (alive && n === seq) { setInfo(j); sync(j); next(Math.max(5, j.refreshS)); } })
        .catch(() => { if (alive && n === seq) { setInfo(null); next(30); } });
    };
    const sync = (j: AssistantScreenInfo) => dispatchEvent(new CustomEvent<AssistantScreenMsg>(ASSISTANT_SYNC, { detail: { type: "assistant", assistantId: id, live: j.state === "live", show: j.room?.show ?? [] } }));
    const on = (e: Event) => { if ((e as CustomEvent<AssistantScreenMsg>).detail.assistantId === id) load(); };
    addEventListener(ASSISTANT_EVENT, on);
    load();
    return () => { alive = false; clearTimeout(timer); removeEventListener(ASSISTANT_EVENT, on); };
  }, [token, id]);

  const room = info?.state === "live" ? info.room : null;
  const join = useRef(room);
  join.current = room;

  // розмова: кімната живе, доки не змінився sid (токен у кожній відповіді новий, це не привід перепідключатись)
  useEffect(() => {
    const r = join.current;
    if (!r) return;
    let gone = false, lk: Room | null = null, stopSound: (() => void) | null = null, poll: number | undefined;
    setMood("connecting"); setText("");
    // радіо й трансляція заважали б і гостю, і мікрофону
    dispatchEvent(new CustomEvent(LIVE_AUDIO, { detail: true }));
    if (typeof RTCPeerConnection !== "undefined" && typeof Promise !== "undefined") void loadLk().then(async (L) => {
      if (gone) return;
      // два зʼєднання, а не одне: у режимі одного Firefox і сервер LiveKit не домовляються (секції відео без mid)
      lk = new L.Room({ adaptiveStream: false, dynacast: false, singlePeerConnection: false });
      const isAgent = (p: { identity: string; isAgent: boolean }) => p.isAgent;
      lk.on(L.RoomEvent.ParticipantAttributesChanged, (_c, p) => {
        const s = p.attributes["lk.agent.state"];
        if (isAgent(p) && s) setMood(s === "speaking" || s === "thinking" || s === "listening" ? s : s === "idle" ? "listening" : "connecting");
      });
      lk.on(L.RoomEvent.TrackSubscribed, (track, _pub, p) => {
        if (track.kind === L.Track.Kind.Audio && isAgent(p)) { stopSound?.(); stopSound = playTrack(track.mediaStreamTrack, r.sound === "tv" ? () => vol.current : () => 0, pulse.current); }
      });
      lk.on(L.RoomEvent.DataReceived, (d, p, _k, topic) => {
        if (topic === ASSISTANT_LEVEL_TOPIC && p?.identity === ASSISTANT_GUEST && d.length) { pulse.current.guest = d[0]! / 255; pulse.current.guestAt = Date.now(); }
      });
      // слова агента; гостя не показуємо — екран публічний, а він може диктувати телефон
      lk.registerTextStreamHandler("lk.transcription", (reader, from) => {
        const p = lk?.remoteParticipants.get(from.identity);
        if (!p?.isAgent) return;
        void (async () => { let s = ""; for await (const part of reader) { if (gone) return; s += part; setText(s); } })().catch(() => {});
      });
      await lk.connect(r.url, r.token, { autoSubscribe: false });
      if (gone) { void lk.disconnect(); return; }
      const want = () => lk?.remoteParticipants.forEach((p) => { if (isAgent(p)) p.trackPublications.forEach((t) => { if (!t.isSubscribed) t.setSubscribed(true); }); });
      lk.on(L.RoomEvent.TrackPublished, want); want();
      // голос грає ТБ, лише якщо звук на ньому справді дозволено; інакше телефон лишає його собі
      let told = "";
      const tell = () => {
        const s = r.sound === "tv" && chimesReady() ? "1" : "0";
        if (s !== told && lk) { told = s; void lk.localParticipant.setAttributes({ [ASSISTANT_TV_SOUND]: s }).catch(() => { told = ""; }); }
      };
      tell(); poll = window.setInterval(tell, 1000);
    }).catch(() => {});   // не вийшло — лишається анімація, голос грає телефон
    return () => {
      gone = true; clearInterval(poll); stopSound?.();
      void lk?.disconnect();
      setMood("idle"); setText("");
      dispatchEvent(new CustomEvent(LIVE_AUDIO, { detail: false }));
    };
  }, [room?.sid]);

  const shown: Mood = room ? mood : info?.state === "ready" ? "idle" : "off";
  pulse.current.mood = shown;

  const url = info?.state === "ready" ? info.url : null;
  const svg = useMemo(() => {
    if (!url) return "";
    try { const q = qrcode(0, "M"); q.addData(url); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); }
    catch { return ""; }
  }, [url]);

  // широкий віджет — QR збоку; container queries на ТБ немає, тому міряємо самі
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const m = () => { const e = box.current; if (e) setWide(e.offsetWidth > e.offsetHeight * 1.25); };
    m(); const t = window.setTimeout(m, 500);
    addEventListener("resize", m);
    return () => { clearTimeout(t); removeEventListener("resize", m); };
  }, [props.stage]);       // сцена розмови міняє розмір віджета без перемонтування

  const status = !id ? "Виберіть асистента в налаштуваннях" : shown === "off" ? (info ? "Асистент зараз недоступний" : "") : shown === "connecting" ? "Зʼєдную…" : shown === "listening" ? "Слухаю…" : shown === "thinking" ? "Думаю…" : "";
  const tail = text.length > 240 ? `…${text.slice(text.indexOf(" ", text.length - 230) + 1)}` : text;

  return <div ref={box} class={`${cls} w-assistant${wide ? " as-wide" : ""}${props.stage ? " as-stage" : ""} as-${shown}${props.card === false ? " menu-plain" : ""}`}>
    <Orb pulse={pulse.current} colors={palette.colors} />
    <div class="as-side">
      {info?.name && <div class="as-name">{info.name}</div>}
      {svg && <div class="as-qr"><div class="qr-box" dangerouslySetInnerHTML={{ __html: svg }} /><div class="qr-cap">{caption}</div></div>}
      {room && tail && props.subtitles !== false ? <div class="as-text">{tail}</div> : status ? <div class="as-status">{status}</div> : null}
    </div>
  </div>;
}

/** Голос через спільний Web Audio (не медіаелемент: на ТБ з одним плеєром він зупинив би фон) + рівень для анімації. */
function playTrack(track: MediaStreamTrack, volume: () => number, pulse: Pulse): () => void {
  const c = context();
  if (!c) return () => {};
  const stream = new MediaStream([track]);
  // Chrome не віддає звук віддаленого WebRTC у Web Audio, поки потік не привʼязаний до (беззвучного) елемента
  const el = document.createElement("audio");
  el.muted = true; el.srcObject = stream; void el.play()?.catch(() => {});
  const src = c.createMediaStreamSource(stream), an = c.createAnalyser(), gain = c.createGain();
  an.fftSize = 512; gain.gain.value = volume();
  src.connect(an); an.connect(gain); gain.connect(c.destination);
  const buf = new Uint8Array(an.fftSize);
  pulse.agent = () => {
    gain.gain.value = volume();
    an.getByteTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i]! - 128) / 128; s += v * v; }
    return Math.min(1, Math.sqrt(s / buf.length) * 4);
  };
  return () => { pulse.agent = () => 0; src.disconnect(); an.disconnect(); gain.disconnect(); el.srcObject = null; };
}

/** Абстракція: три напівпрозорі «медузи», що дихають у спокої і хвилюються від голосу. Полотно мале — ТБ слабкі. */
function Orb({ pulse, colors }: { pulse: Pulse; colors: readonly [string, string, string] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = ref.current?.getContext("2d");
    if (!g) return;
    const S = 320, R = 78, N = 48;
    let raf = 0, last = 0, t = 0, lvl = 0, spin = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const m = pulse.mood, busy = m !== "idle" && m !== "off";
      if (now - last < (busy ? 32 : 60)) return;      // у спокої ~16 к/с: екран показує це цілодобово
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      const guest = Date.now() - pulse.guestAt < 400 ? pulse.guest : 0;
      // без WebRTC рівня немає — ворушимось самі
      const raw = m === "speaking" ? Math.max(pulse.agent(), 0.12) : m === "listening" ? guest * 0.8 : 0;
      lvl += (raw - lvl) * (raw > lvl ? 0.5 : 0.15);
      t += dt * (m === "thinking" ? 2.2 : busy ? 1 + lvl * 2 : 0.55);
      spin += dt * (m === "thinking" ? 1.6 : 0.15);
      g.clearRect(0, 0, S, S);
      g.globalCompositeOperation = "source-over";
      const halo = g.createRadialGradient(S / 2, S / 2, R * 0.4, S / 2, S / 2, S / 2);
      halo.addColorStop(0, colors[1]); halo.addColorStop(1, "rgba(0,0,0,0)");
      g.globalAlpha = m === "off" ? 0.08 : 0.2 + lvl * 0.35;
      g.fillStyle = halo; g.fillRect(0, 0, S, S);
      g.globalCompositeOperation = "lighter";
      for (let k = 0; k < 3; k++) {
        const amp = 0.07 + lvl * (0.2 + k * 0.07), r = R * (1 + 0.04 * Math.sin(t * 0.9 + k) + lvl * 0.22), dir = k % 2 ? -1 : 1;
        g.beginPath();
        for (let i = 0; i <= N; i++) {
          const a = (i / N) * Math.PI * 2, b = a + spin * dir + k * 2.1;
          const q = r * (1 + amp * (Math.sin(b * 3 + t * 1.7 + k) * 0.6 + Math.sin(b * 5 - t * 2.3 * dir) * 0.3 + Math.sin(b * 2 + t * 1.1) * 0.5));
          const x = S / 2 + Math.cos(a) * q, y = S / 2 + Math.sin(a) * q;
          i ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.closePath();
        // прозора середина: скляна куля, а не біла пляма від трьох складених шарів
        const fill = g.createRadialGradient(S / 2, S / 2, r * 0.15, S / 2, S / 2, r * 1.15);
        fill.addColorStop(0, "rgba(0,0,0,0)"); fill.addColorStop(1, colors[k]!);
        g.globalAlpha = m === "off" ? 0.12 : 0.6; g.fillStyle = fill; g.fill();
        g.globalAlpha = m === "off" ? 0.2 : 0.75; g.lineWidth = 1.6; g.strokeStyle = colors[k]!; g.stroke();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [colors, pulse]);
  return <div class="as-orb"><canvas ref={ref} width={320} height={320} /></div>;
}
