/** Активна сцена екрана: таймер показу, розклад за годинами, пріоритет сцени при відключенні світла. Логіка вибору — у @deye/shared/scenes. */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Scene, ScreenConfig } from "@deye/shared";
import { eligibleScenes, nextScene, stepScene } from "@deye/shared/scenes";
import { SCENE_STEP_EVENT, sceneKeyDir } from "./native.ts";

/** Сцени конфігу; у відповіді старого API їх може не бути — тоді одна сцена з полів верхнього рівня. */
export function scenesOf(cfg: ScreenConfig | undefined | null): Scene[] {
  if (!cfg) return [];
  if (cfg.scenes?.length) return cfg.scenes;
  return [{ id: "main", name: "", durationS: 30, backgroundId: cfg.backgroundId, theme: cfg.theme, widgets: cfg.widgets, schedule: null, onOutage: false, enabled: true }];
}

/**
 * Раз на секунду: якщо поточна сцена вже не дозволена (розклад, відключення світла) — перемикаємо одразу;
 * інакше після durationS — на наступну. Одна дозволена сцена -> просто стоїть.
 * Пульт (стрілки ←/→, CH+/CH−) гортає дозволені сцени по колу; після цього сцена знову стоїть свій durationS.
 */
export function useActiveScene(cfg: ScreenConfig | undefined | null, outage: boolean, hold = false): Scene | null {
  const scenes = scenesOf(cfg);
  const [id, setId] = useState<string | null>(null);
  const ref = useRef({ scenes, outage, hold, mode: cfg?.rotation ?? "sequence", id, since: Date.now() });
  ref.current.scenes = scenes; ref.current.outage = outage; ref.current.hold = hold; ref.current.mode = cfg?.rotation ?? "sequence";

  useEffect(() => {
    const tick = () => {
      const r = ref.current;
      if (r.hold && r.id) { r.since = Date.now(); return; }       // розмова з асистентом: ротація стоїть, потім сцена знову має свій час
      const el = eligibleScenes(r.scenes, new Date(), r.outage);
      if (!el.length) return;
      const cur = el.find((s) => s.id === r.id);
      const due = cur && el.length > 1 && Date.now() - r.since >= cur.durationS * 1000;
      if (cur && !due) return;
      // поточна зникла з дозволених: при відключенні показуємо першу з пріоритетних, інакше — наступну по колу
      const nxt = cur ? nextScene(el, r.id, r.mode) : el[0]!;
      if (nxt && nxt.id !== r.id) { r.id = nxt.id; r.since = Date.now(); setId(nxt.id); }
      else if (nxt) r.since = Date.now();
    };
    const step = (dir: 1 | -1) => {
      const r = ref.current;
      if (r.hold) return false;
      const el = eligibleScenes(r.scenes, new Date(), r.outage);
      if (el.length < 2) return false;
      const nxt = stepScene(el, r.id, dir);
      if (nxt) { r.id = nxt.id; r.since = Date.now(); setId(nxt.id); }
      return true;
    };
    const onKey = (e: KeyboardEvent) => {
      const dir = sceneKeyDir(e);
      if (!dir || (e.target as HTMLElement | null)?.tagName === "INPUT") return;
      if (step(dir)) e.preventDefault();
    };
    const onStep = (e: Event) => { step((e as CustomEvent<number>).detail === -1 ? -1 : 1); };
    tick();
    const t = window.setInterval(tick, 1000);
    addEventListener("keydown", onKey);
    addEventListener(SCENE_STEP_EVENT, onStep);
    return () => { clearInterval(t); removeEventListener("keydown", onKey); removeEventListener(SCENE_STEP_EVENT, onStep); };
  }, []);

  return scenes.find((s) => s.id === id) ?? scenes[0] ?? null;
}
