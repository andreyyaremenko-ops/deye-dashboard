/** Голосові асистенти: ключі AI, промпт, тули, голос. Показує їх віджет «Голосовий асистент» на екрані. */
import { useEffect, useState } from "react";
import { ASSISTANT_BUILTINS, ASSISTANT_PROVIDERS, ASSISTANT_TEMPLATES, assistantInputSchema, type AiProvider, type AssistantBuiltin, type AssistantHttpTool } from "@deye/shared/assistant";
import { api, type AiKey, type AssistantRow, type AssistantTalk, type Org } from "../api.ts";
import { ago, Btn, Card, ErrorBox, Field, fmtDate, useAction } from "../components/ui.tsx";

const blank = (provider: AiProvider): Draft => ({
  name: "Асистент", provider, model: ASSISTANT_PROVIDERS[provider].models[0]![0], voice: ASSISTANT_PROVIDERS[provider].voices[0]![0],
  prompt: "", greeting: "", builtins: [], tools: [], sound: "tv", maxMinutes: 5, dailyMinutes: 60, enabled: true,
});
const REASON: Record<string, string> = { guest: "гість завершив", done: "попрощались", silence: "гість мовчав", limit: "вийшов час", error: "збій" };
/** Центи важливі: коротка розмова коштує копійки, і «$0.00» ввело б в оману. */
const usd = (micros: number) => { const v = micros / 1e6; return `$${v.toFixed(v !== 0 && v < 0.1 ? 3 : 2)}`; };
type Tool = AssistantHttpTool & { hasAuth?: boolean };
type Draft = Omit<AssistantRow, "id"> & { id?: string };

export function Assistants({ org }: { org: Org }) {
  const isAdmin = org.role !== "staff";
  const [keys, setKeys] = useState<AiKey[]>([]);
  const [items, setItems] = useState<AssistantRow[] | null>(null);
  const [recent, setRecent] = useState<AssistantTalk[]>([]);
  const [configured, setConfigured] = useState(true);
  const [edit, setEdit] = useState<Draft | null>(null);
  const load = async () => {
    const [k, a] = await Promise.all([api.get<AiKey[]>(`/api/orgs/${org.id}/ai-keys`), api.get<{ configured: boolean; items: AssistantRow[]; recent: AssistantTalk[] }>(`/api/orgs/${org.id}/assistants`)]);
    setKeys(k); setItems(a.items); setRecent(a.recent); setConfigured(a.configured);
  };
  const first = useAction(load);
  useEffect(() => { setEdit(null); if (isAdmin) void first.run(undefined); }, [org.id, isAdmin]);
  const del = useAction(async (a: AssistantRow) => {
    if (confirm(`Видалити асистента «${a.name}»? Віджети з ним на екранах перестануть працювати.`)) { await api.del(`/api/orgs/${org.id}/assistants/${a.id}`); await load(); }
  });
  if (!isAdmin) return <Card title="Голосовий асистент"><div className="empty">Налаштовує адміністратор закладу.</div></Card>;
  const hasKey = (p: AiProvider) => keys.some((k) => k.provider === p && k.hint);

  return <>
    <Card title="Ключі AI">
      <p className="muted small">Розмову веде модель, що чує й говорить сама. Потрібен ключ одного з сервісів — платите йому напряму за хвилини розмов. Ключ зберігається на сервері й більше не показується.</p>
      {keys.map((k) => <KeyRow key={k.provider} org={org} k={k} onSaved={setKeys} />)}
    </Card>
    {edit ? <Editor key={edit.id ?? "new"} org={org} initial={edit} hasKey={hasKey} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await load(); }} />
      : <Card title="Голосові асистенти" actions={<Btn kind="primary" onClick={() => setEdit(blank(keys.find((k) => k.hint)?.provider ?? "openai"))}>+ Асистент</Btn>}>
        <p className="muted small">Рецепція, консультації, підказки в залі: гість сканує QR на екрані й говорить через телефон. Після створення додайте на екран віджет «Голосовий асистент».</p>
        {!configured && <div className="error">Сервер розмов (LiveKit) не налаштовано — асистенти не працюватимуть.</div>}
        <ErrorBox err={first.err ?? del.err} />
        {items === null ? <p className="muted">Завантаження…</p> : items.length === 0 ? <div className="empty">Ще немає асистентів.</div>
          : <table className="tbl"><thead><tr><th>Назва</th><th>Модель</th><th>Сьогодні</th><th>Вартість</th><th /></tr></thead><tbody>
            {items.map((a) => <tr key={a.id}>
              <td data-l="Назва"><b>{a.name}</b>{!a.enabled && <span className="muted small"> · вимкнений</span>}
                {a.enabled && !hasKey(a.provider) && <div className="error small">немає ключа {ASSISTANT_PROVIDERS[a.provider].label}</div>}
                {a.lastError && <div className="error small">Остання розмова: {a.lastError}</div>}</td>
              <td data-l="Модель" className="small">{a.model}<div className="muted small">голос {a.voice}</div></td>
              <td data-l="Сьогодні" className="small">{Math.ceil((a.usedTodayS ?? 0) / 60)} з {a.dailyMinutes} хв{a.lastAt && <div className="muted small">остання {ago(a.lastAt)}</div>}</td>
              <td data-l="Вартість" className="small">{a.cost && <><b>{usd(a.cost.monthMicros)}</b> за місяць
                <div className="muted small">сьогодні {usd(a.cost.todayMicros)} · розмов {a.cost.monthTalks}{a.cost.monthPricedS >= 30 && ` · ≈ ${usd(a.cost.monthMicros / a.cost.monthPricedS * 60)} за хв`}</div></>}</td>
              <td className="actions"><Btn kind="ghost" onClick={() => setEdit(a)}>Змінити</Btn><Btn kind="ghost" onClick={() => del.run(a)}>Видалити</Btn></td>
            </tr>)}
          </tbody></table>}
        {recent.length > 0 && <>
          <h4>Останні розмови</h4>
          <table className="tbl small"><thead><tr><th>Коли</th><th>Асистент</th><th>Тривалість</th><th>Завершення</th><th>Вартість</th></tr></thead><tbody>
            {recent.map((t) => <tr key={t.id}>
              <td data-l="Коли">{fmtDate(t.startedAt)}</td>
              <td data-l="Асистент">{items?.find((a) => a.id === t.assistantId)?.name}<span className="muted"> · {t.model ?? "—"}</span></td>
              <td data-l="Тривалість">{Math.floor(t.seconds / 60)}:{String(t.seconds % 60).padStart(2, "0")}</td>
              <td data-l="Завершення">{t.reason ? REASON[t.reason] ?? t.reason : "триває"}</td>
              <td data-l="Вартість">{t.costMicros === null ? <span className="muted">невідома</span> : usd(t.costMicros)}</td>
            </tr>)}
          </tbody></table>
          <p className="muted small">Вартість — розрахунок за токенами розмови й цінами сервісу на 19.12.2026 (xAI — за хвилинами). Точний рахунок — у кабінеті OpenAI чи xAI. Розмови, що були до появи обліку, без вартості.</p>
        </>}
      </Card>}
  </>;
}

function KeyRow({ org, k, onSaved }: { org: Org; k: AiKey; onSaved: (k: AiKey[]) => void }) {
  const [v, setV] = useState("");
  const p = ASSISTANT_PROVIDERS[k.provider];
  const save = useAction(async () => { onSaved(await api.put<AiKey[]>(`/api/orgs/${org.id}/ai-keys/${k.provider}`, { key: v.trim() })); setV(""); });
  const del = useAction(async () => { if (confirm(`Прибрати ключ ${p.label}?`)) onSaved(await api.del<AiKey[]>(`/api/orgs/${org.id}/ai-keys/${k.provider}`)); });
  return <>
    <div className="row">
      <Field label={`${p.label}${k.hint ? ` · збережено ${k.hint}` : ""}`}><input type="password" autoComplete="off" value={v} placeholder={k.hint ? "новий ключ" : p.keyHint} onChange={(e) => setV(e.currentTarget.value)} /></Field>
      <Btn kind="primary" disabled={save.busy || !v.trim()} onClick={() => save.run(undefined)}>{save.busy ? "Перевіряємо…" : "Перевірити і зберегти"}</Btn>
      {k.hint && <Btn onClick={() => del.run(undefined)}>Прибрати</Btn>}
    </div>
    <ErrorBox err={save.err ?? del.err} />
  </>;
}

function Editor({ org, initial, hasKey, onClose, onSaved }: { org: Org; initial: Draft; hasKey: (p: AiProvider) => boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const [d, setD] = useState<Draft>(initial);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const prov = ASSISTANT_PROVIDERS[d.provider];
  const setTool = (i: number, p: Partial<Tool>) => set({ tools: d.tools.map((t, n) => (n === i ? { ...t, ...p } : t)) });
  const save = useAction(async () => {
    const { id, ...body } = d;
    const r = assistantInputSchema.safeParse(body);
    if (!r.success) {
      const i = r.error.issues[0]!;
      throw new Error(i.path[0] === "tools" && typeof i.path[1] === "number" ? `Тул «${d.tools[i.path[1]]?.name || i.path[1] + 1}»: ${String(i.path.at(-1))} — ${i.message}` : `${i.path.join(".")}: ${i.message}`);
    }
    if (id) await api.put(`/api/orgs/${org.id}/assistants/${id}`, r.data); else await api.post(`/api/orgs/${org.id}/assistants`, r.data);
    await onSaved();
  });
  const template = (id: string) => {
    const t = ASSISTANT_TEMPLATES.find((x) => x.id === id);
    if (t && (!d.prompt.trim() || confirm("Замінити промпт заготовкою?"))) set({ prompt: t.prompt, greeting: t.greeting, builtins: t.builtins });
  };

  return <Card title={d.id ? `Асистент «${initial.name}»` : "Новий асистент"}>
    <div className="row">
      <Field label="Назва (її бачить гість)"><input value={d.name} maxLength={60} onChange={(e) => set({ name: e.currentTarget.value })} /></Field>
      <Field label="Сервіс"><select value={d.provider} onChange={(e) => { const p = e.currentTarget.value as AiProvider; set({ provider: p, model: ASSISTANT_PROVIDERS[p].models[0]![0], voice: ASSISTANT_PROVIDERS[p].voices[0]![0] }); }}>
        {Object.entries(ASSISTANT_PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}</select></Field>
      <Field label="Модель"><select value={d.model} onChange={(e) => set({ model: e.currentTarget.value })}>{prov.models.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Голос"><select value={d.voice} onChange={(e) => set({ voice: e.currentTarget.value })}>{prov.voices.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
    </div>
    {!hasKey(d.provider) && <p className="error small">Спершу додайте ключ {prov.label} вище.</p>}

    <h4>Промпт</h4>
    <div className="row" style={{ alignItems: "center" }}><span className="muted small">Заготовки:</span>{ASSISTANT_TEMPLATES.map((t) => <Btn key={t.id} kind="ghost" onClick={() => template(t.id)}>{t.label}</Btn>)}</div>
    <Field label="Хто він, що знає і як діє. Загальні правила (коротко, українською, не вигадувати) сервер додає сам">
      <textarea rows={12} value={d.prompt} maxLength={12000} onChange={(e) => set({ prompt: e.currentTarget.value })} /></Field>
    <Field label="Перше речення (необовʼязково)"><input value={d.greeting} maxLength={300} placeholder="Вітаю! Чим можу допомогти?" onChange={(e) => set({ greeting: e.currentTarget.value })} /></Field>

    <h4>Тули</h4>
    <div className="as-builtins">{(Object.entries(ASSISTANT_BUILTINS) as [AssistantBuiltin, { label: string; hint: string }][]).map(([id, b]) => <label key={id}>
      <input type="checkbox" checked={d.builtins.includes(id)} onChange={(e) => set({ builtins: e.currentTarget.checked ? [...d.builtins, id] : d.builtins.filter((x) => x !== id) })} />
      <span><b>{b.label}</b><span className="muted small"> — {b.hint}</span></span></label>)}</div>
    <p className="muted small">Свої тули — запити до вашої CRM, розкладу чи сайту. Модель сама вирішує за описом, коли викликати. GET передає параметри в адресі, POST — у JSON. Адреса лише https і публічна; відповідь — короткий текст або JSON, до 8 с.</p>
    {d.tools.map((t, i) => <div key={i} className="as-tool">
      <div className="row">
        <Field label="Назва"><input value={t.name} placeholder="check_slots" onChange={(e) => setTool(i, { name: e.currentTarget.value })} /></Field>
        <Field label="Метод"><select value={t.method} onChange={(e) => setTool(i, { method: e.currentTarget.value as "GET" })}><option>GET</option><option>POST</option></select></Field>
        <div className="grow"><Field label="Адреса"><input value={t.url} placeholder="https://…" onChange={(e) => setTool(i, { url: e.currentTarget.value })} /></Field></div>
        <Field label={t.hasAuth && t.auth === null ? "Authorization · збережено" : "Authorization"}><input type="password" autoComplete="off" value={t.auth ?? ""} placeholder={t.hasAuth ? "без змін" : "Bearer …"} onChange={(e) => setTool(i, { auth: e.currentTarget.value || (t.hasAuth ? null : "") })} /></Field>
      </div>
      <Field label="Коли викликати й що повертає"><input value={t.description} placeholder="Вільні години для запису на дату" onChange={(e) => setTool(i, { description: e.currentTarget.value })} /></Field>
      {t.params.map((p, k) => {
        const setP = (x: Partial<typeof p>) => setTool(i, { params: t.params.map((y, n) => (n === k ? { ...y, ...x } : y)) });
        return <div key={k} className="row small">
          <Field label="Параметр"><input value={p.name} placeholder="date" onChange={(e) => setP({ name: e.currentTarget.value })} /></Field>
          <Field label="Тип"><select value={p.type} onChange={(e) => setP({ type: e.currentTarget.value as "string" })}><option value="string">текст</option><option value="number">число</option><option value="boolean">так/ні</option></select></Field>
          <Field label="Опис"><input value={p.description} placeholder="дата РРРР-ММ-ДД" onChange={(e) => setP({ description: e.currentTarget.value })} /></Field>
          <Field label="Обовʼязковий"><select value={p.required ? "1" : "0"} onChange={(e) => setP({ required: e.currentTarget.value === "1" })}><option value="1">так</option><option value="0">ні</option></select></Field>
          <Btn kind="ghost" onClick={() => setTool(i, { params: t.params.filter((_, n) => n !== k) })}>×</Btn>
        </div>;
      })}
      <div className="row"><Btn kind="ghost" onClick={() => setTool(i, { params: [...t.params, { name: "", type: "string", description: "", required: true }] })}>+ параметр</Btn>
        {t.hasAuth && <Btn kind="ghost" onClick={() => setTool(i, { auth: "", hasAuth: false })}>Прибрати Authorization</Btn>}
        <Btn kind="ghost" onClick={() => set({ tools: d.tools.filter((_, n) => n !== i) })}>Видалити тул</Btn></div>
    </div>)}
    <Btn onClick={() => set({ tools: [...d.tools, { name: "", description: "", method: "GET", url: "https://", params: [], auth: "" }] })}>+ Свій тул</Btn>

    <h4>Розмова</h4>
    <div className="row">
      <Field label="Звідки звучить голос"><select value={d.sound} onChange={(e) => set({ sound: e.currentTarget.value as "tv" })}><option value="tv">телевізор (якщо не може — телефон)</option><option value="phone">телефон гостя</option></select></Field>
      <Field label="Одна розмова до, хв"><input type="number" min={1} max={30} value={d.maxMinutes} onChange={(e) => set({ maxMinutes: +e.currentTarget.value })} /></Field>
      <Field label="Разом на день до, хв"><input type="number" min={1} max={1440} value={d.dailyMinutes} onChange={(e) => set({ dailyMinutes: +e.currentTarget.value })} /></Field>
      <Field label="Стан"><select value={d.enabled ? "1" : "0"} onChange={(e) => set({ enabled: e.currentTarget.value === "1" })}><option value="1">увімкнений</option><option value="0">вимкнений</option></select></Field>
    </div>
    <p className="muted small">Денний ліміт береже від витрат: QR бачить кожен, хто поруч з екраном. Телевізор говорить лише після натискання будь-якої кнопки пульта — так вимагають браузери.</p>
    <ErrorBox err={save.err} />
    <div className="row"><Btn kind="primary" disabled={save.busy} onClick={() => save.run(undefined)}>{save.busy ? "Зберігаємо…" : "Зберегти"}</Btn><Btn onClick={onClose}>Скасувати</Btn></div>
  </Card>;
}
