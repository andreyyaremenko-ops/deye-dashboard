/**
 * Меню ТБ на кнопку OK пульта: відв'язати телевізор від екрана (вийти) — токен забувається, сторінка йде на /tv,
 * де знову чекає код з кабінету. Працює однаково в браузері й застосунках (Android, Samsung, LG), бо це сама сторінка.
 * Поки меню відкрите, стрілки, OK і «Назад» належать йому (перехоплення на window у фазі capture), сцени не гортаються,
 * а застосунок не виходить. За замовчуванням фокус на «Скасувати», щоб випадкове OK-OK нічого не зламало.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { clearToken } from "./pair.tsx";

const OK = 13;
const BACK = [27, 8, 461, 10009];            // Escape, Backspace, «Назад» LG і Samsung
const NAV = [37, 38, 39, 40];
const IDLE_MS = 20_000;

export function unpair() {
  clearToken();
  location.replace(`/tv?_=${Date.now()}`);
}

export function TvMenu() {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);         // 0 — «Скасувати», 1 — «Відв'язати»
  const st = useRef({ open, sel });
  st.current = { open, sel };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const c = e.keyCode;
      if (!st.current.open) {
        if (c !== OK || (e.target as HTMLElement | null)?.tagName === "INPUT") return;
        setSel(0); setOpen(true);
      } else if (NAV.includes(c)) setSel((s) => 1 - s);
      else if (c === OK) { if (st.current.sel === 1) unpair(); else setOpen(false); }
      else if (BACK.includes(c)) setOpen(false);
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setOpen(false), IDLE_MS);
    return () => clearTimeout(t);
  }, [open, sel]);

  if (!open) return null;
  return <div class="tv-menu" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
    <div class="tv-menu-box">
      <div class="tv-menu-h">Меню телевізора</div>
      <div class="tv-menu-s">Відв'язаний телевізор знову попросить код з кабінету.</div>
      <div class="tv-menu-btns">
        <button class={sel === 0 ? "on" : ""} onClick={() => setOpen(false)}>Скасувати</button>
        <button class={`danger${sel === 1 ? " on" : ""}`} onClick={unpair}>Відв'язати цей телевізор</button>
      </div>
      <div class="tv-menu-k">← → вибір · OK підтвердити · «Назад» закрити</div>
    </div>
  </div>;
}
