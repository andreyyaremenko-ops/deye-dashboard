import { useEffect, useState } from "react";
import { describeCondition, needsInverter, selfLoop, type PowerCondition, type PowerScenarioInput, type PowerTarget } from "@deye/shared";
import { api, type Device, type Org, type PowerScenario, type TuyaDevice, type TuyaSettings } from "../api.ts";
import { Btn, Card, ErrorBox, Field, fmtDate, useAction } from "../components/ui.tsx";

/**
 * Розумні розетки (Tuya / Smart Life): ключі хмарного проєкту, список розеток з ручним перемиканням
 * і сценарії: умови (мережа, заряд, сонце, споживання, потужність розетки, час, тривога) -> увімкнути чи вимкнути розетки.
 * Сценарії виконує сервер раз на 10 с.
 */
export function PlugsCard({ org }: { org: Org }) {
  const isAdmin = org.role !== "staff";
  const [cur, setCur] = useState<TuyaSettings | null | undefined>(undefined);
  const [regions, setRegions] = useState<{ id: string; label: string }[]>([]);
  const [region, setRegion] = useState("eu");
  const [accessId, setAccessId] = useState("");
  const [secret, setSecret] = useState("");
  const [plugs, setPlugs] = useState<TuyaDevice[] | null>(null);
  const [rules, setRules] = useState<PowerScenario[]>([]);
  const [editing, setEditing] = useState<PowerScenario | "new" | null>(null);
  const [devs, setDevs] = useState<Device[]>([]);
  const [result, setResult] = useState<string | null>(null);

  const loadAll = async () => {
    const s = await api.get<TuyaSettings | null>(`/api/orgs/${org.id}/tuya`);
    setCur(s);
    if (s) { setRegion(s.region); setAccessId(s.accessId); }
    if (!s) { setPlugs(null); setRules([]); return; }
    const [p, r, d] = await Promise.all([
      api.get<{ devices: TuyaDevice[] }>(`/api/orgs/${org.id}/tuya/devices`).then((x) => x.devices).catch(() => null),
      api.get<PowerScenario[]>(`/api/orgs/${org.id}/power-scenarios`),
      api.get<Device[]>(`/api/orgs/${org.id}/devices`),
    ]);
    setPlugs(p); setRules(r); setDevs(d);
  };
  useEffect(() => {
    if (!isAdmin) return;
    void api.get<{ id: string; label: string }[]>("/api/tuya/regions").then(setRegions);
    void loadAll();
  }, [org.id, isAdmin]);

  const save = useAction(async () => {
    const r = await api.put<{ devices: number; switches: number }>(`/api/orgs/${org.id}/tuya`, { region, accessId, accessSecret: secret });
    setResult(`Підключено: пристроїв ${r.devices}, з них розеток ${r.switches}`);
    setSecret(""); await loadAll();
  });
  const remove = useAction(async () => {
    if (!confirm("Відключити хмару Tuya? Правила перестануть керувати розетками.")) return;
    await api.del(`/api/orgs/${org.id}/tuya`); setResult(null); await loadAll();
  });
  const [pending, setPending] = useState<Set<string>>(new Set());
  const toggle = useAction(async (a: { plug: TuyaDevice; code: string; value: boolean }) => {
    const k = a.plug.id + "|" + a.code;
    setPending((x) => new Set(x).add(k));
    try {
      await api.post(`/api/orgs/${org.id}/tuya/devices/${a.plug.id}/switch`, { code: a.code, value: a.value });
      setPlugs((ps) => ps?.map((p) => p.id !== a.plug.id ? p : { ...p, switches: p.switches.map((s) => s.code === a.code ? { ...s, value: a.value } : s) }) ?? ps);
    } finally { setPending((x) => { const n = new Set(x); n.delete(k); return n; }); }
  });
  // стан розеток міняють і сценарії, і люди з телефона — поки сторінка відкрита, оновлюємо раз на 30 с
  const refreshPlugs = async () => {
    const p = await api.get<{ devices: TuyaDevice[] }>(`/api/orgs/${org.id}/tuya/devices`).then((x) => x.devices).catch(() => null);
    if (p) setPlugs(p);
  };
  useEffect(() => {
    if (!isAdmin || !cur) return;
    const t = setInterval(() => { if (!document.hidden) void refreshPlugs(); }, 30_000);
    return () => clearInterval(t);
  }, [org.id, isAdmin, !!cur]);
  const patchRule = useAction(async (a: { id: string; enabled: boolean }) => {
    await api.patch(`/api/orgs/${org.id}/power-scenarios/${a.id}`, { enabled: a.enabled }); await loadAll();
  });
  const delRule = useAction(async (r: PowerScenario) => {
    if (!confirm(`Видалити сценарій «${r.name}»?`)) return;
    await api.del(`/api/orgs/${org.id}/power-scenarios/${r.id}`); await loadAll();
  });

  if (!isAdmin || cur === undefined) return null;
  const switchable = (plugs ?? []).filter((p) => p.switches.length);
  const devName = (id: string) => devs.find((d) => d.id === id)?.name ?? id;

  return <Card title="Розумні розетки (Tuya)">
    <p className="muted small">
      Розетки Tuya / Smart Life можна вимикати автоматично, коли в інвертора зникає мережа або сідає батарея, —
      щоб бойлер чи кондиціонер не з'їв заряд. Потрібен безкоштовний хмарний проєкт на platform.tuya.com
      (тип «Smart Home») з прив'язаним акаунтом Smart Life: звідти Access ID і Access Secret.
      Розетка має живитись від виходу інвертора; роутер закладу — теж, бо команда йде через інтернет.
    </p>
    {result && <div className="ok">{result}</div>}
    {cur && <p className="muted small">Зараз: <b>{cur.accessId}</b> · секрет {cur.secretHint} · оновлено {fmtDate(cur.updatedAt)}</p>}
    <div className="row">
      <Field label="Дата-центр"><select value={region} onChange={(e) => setRegion(e.currentTarget.value)}>{regions.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></Field>
      <Field label="Access ID"><input value={accessId} onChange={(e) => setAccessId(e.currentTarget.value)} autoComplete="off" /></Field>
      <Field label={cur ? "Новий Access Secret" : "Access Secret"}><input type="password" value={secret} onChange={(e) => setSecret(e.currentTarget.value)} autoComplete="off" /></Field>
      <Btn kind="primary" onClick={() => save.run(undefined)} disabled={save.busy || !accessId || !secret}>{save.busy ? "Перевіряємо…" : "Перевірити і зберегти"}</Btn>
      {cur && <Btn onClick={() => remove.run(undefined)} disabled={remove.busy}>Відключити</Btn>}
    </div>
    <ErrorBox err={save.err ?? remove.err ?? toggle.err ?? patchRule.err ?? delRule.err} />

    {cur && plugs === null && <p className="muted small">Не вдалося отримати список пристроїв з Tuya — перевірте ключі.</p>}
    {cur && plugs && <>
      <div className="row" style={{ alignItems: "center", justifyContent: "space-between" }}>
        <h4>Пристрої <span className="muted small">{(plugs ?? []).filter((p) => p.online).length} з {(plugs ?? []).length} на звʼязку</span></h4>
        <Btn kind="ghost" onClick={() => void refreshPlugs()}>Оновити</Btn>
      </div>
      {(plugs ?? []).length === 0 ? <div className="empty">У привʼязаному акаунті немає пристроїв.</div>
        : <div className="plug-grid">
          {[...switchable, ...(plugs ?? []).filter((p) => !p.switches.length)].map((p) => {
            const by = rules.filter((r) => r.enabled && r.targets.some((t) => t.tuyaDeviceId === p.id));
            const on = p.switches.some((s) => s.value);
            return <div key={p.id} className={`plug-tile${p.online ? "" : " offline"}${p.switches.length && on && p.online ? " on" : ""}`}>
              <div className="plug-head">
                <span className="plug-ico" aria-hidden>{CAT_ICON[p.category] ?? "📟"}</span>
                <div className="grow"><b>{p.name}</b><div className="muted small">{CAT_LABEL[p.category] ?? p.category}</div></div>
                <span className={`net-badge ${p.online ? "ok" : "off"}`}><i />{p.online ? "на звʼязку" : "не в мережі"}</span>
              </div>
              {p.online && p.meter && <MeterRow m={p.meter} off={p.switches.length > 0 && !on} />}
              {p.switches.map((sw) => {
                const busy = pending.has(p.id + "|" + sw.code);
                return <button key={sw.code} type="button" className={`plug-switch${sw.value ? " on" : ""}${busy ? " busy" : ""}`} disabled={busy || !p.online}
                  title={p.online ? (sw.value ? "Вимкнути" : "Увімкнути") : "Пристрій не в мережі — керувати не можна"}
                  onClick={() => toggle.run({ plug: p, code: sw.code, value: !sw.value })}>
                  <span className="lbl">{p.switches.length > 1 ? sw.code.replace("switch_", "канал ").replace("switch", "канал") : sw.value ? "Увімкнено" : "Вимкнено"}</span>
                  <span className="knob-track"><span className="knob" /></span>
                </button>;
              })}
              {!p.switches.length && !p.meter && <div className="muted small">лише стан звʼязку, вимикача немає</div>}
              {by.length > 0 && <div className="plug-by small">{by.map((r) => <span key={r.id} className={`plug-chip${r.state === "active" ? " active" : ""}`} title={r.state === "active" ? "Сценарій зараз діє" : "Сценарій чекає умов"}>{r.state === "active" ? "● " : ""}{r.name}</span>)}</div>}
            </div>;
          })}
        </div>}

      <h4>Сценарії</h4>
      {rules.length === 0 ? <div className="empty">Сценаріїв ще немає.</div>
        : <table className="tbl small"><thead><tr><th>Сценарій</th><th>Якщо</th><th>То</th><th>Стан</th><th /></tr></thead><tbody>
          {rules.map((r) => <tr key={r.id}>
            <td data-l="Сценарій"><b>{r.name}</b>{r.deviceId && <div className="muted small">{devName(r.deviceId)}</div>}</td>
            <td data-l="Якщо">{r.conditions.map(describeCondition).join(" і ")}{r.delayS ? <span className="muted"> · {r.delayS} с</span> : null}</td>
            <td data-l="То">{r.turnOn ? "увімкнути" : "вимкнути"} {r.targets.map((t) => t.name || t.tuyaDeviceId).join(", ")}{r.revert ? <span className="muted"> · потім назад</span> : null}</td>
            <td data-l="Стан">{!r.enabled ? "на паузі" : r.state === "active" ? "діє" : "чекає"}
              {r.lastError && <div className="error small">{r.lastError}</div>}
              {r.lastActionAt && <div className="muted small">дія {fmtDate(r.lastActionAt)}</div>}</td>
            <td className="actions">
              <Btn kind="ghost" onClick={() => setEditing(r)}>Змінити</Btn>
              <Btn kind="ghost" onClick={() => patchRule.run({ id: r.id, enabled: !r.enabled })}>{r.enabled ? "Пауза" : "Увімкнути"}</Btn>
              <Btn kind="ghost" onClick={() => delRule.run(r)}>Видалити</Btn>
            </td>
          </tr>)}
        </tbody></table>}
      {editing ? <ScenarioEditor org={org} plugs={switchable} meters={plugs.filter((p) => p.meter?.powerW !== undefined)} devs={devs} initial={editing === "new" ? null : editing}
          onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await loadAll(); }} />
        : switchable.length > 0 && <div style={{ marginTop: ".8rem" }}><Btn kind="primary" onClick={() => setEditing("new")}>Новий сценарій</Btn></div>}
    </>}
  </Card>;
}

const uk = (v: number, digits: number) => v.toLocaleString("uk-UA", { maximumFractionDigits: digits });

/** Виміри самої розетки. Вимкнена не бере нічого, хоч у хмарі може лежати старий замір. */
function MeterRow({ m, off }: { m: NonNullable<TuyaDevice["meter"]>; off: boolean }) {
  const w = off ? 0 : m.powerW;
  const rest = [m.voltageV !== undefined && `${uk(m.voltageV, 0)} В`, !off && m.currentA !== undefined && `${uk(m.currentA, 1)} А`,
    m.energyKwh !== undefined && `${uk(m.energyKwh, 0)} кВт·год усього`].filter(Boolean);
  return <div className="plug-meter">
    {w !== undefined && <b>{w >= 1000 ? `${uk(w / 1000, 2)} кВт` : `${uk(w, 0)} Вт`}</b>}
    <span className="muted small">{rest.join(" · ")}</span>
  </div>;
}

/** Категорії Tuya: https://developer.tuya.com/en/docs/iot/standarddescription */
const CAT_LABEL: Record<string, string> = {
  cz: "розетка", pc: "подовжувач", kg: "вимикач", tdq: "реле", dlq: "автомат", wk: "термостат", qn: "обігрівач",
  znrb: "теплова помпа", kt: "кондиціонер", rs: "бойлер", dj: "лампа", wsdcg: "датчик температури", mcs: "датчик дверей",
  pir: "датчик руху", ywbj: "датчик диму", sj: "датчик протікання", zndb: "лічильник", qccdz: "зарядна станція", wg2: "шлюз",
};
const CAT_ICON: Record<string, string> = {
  cz: "🔌", pc: "🔌", kg: "💡", tdq: "⚡", dlq: "⚡", wk: "🌡️", qn: "♨️", znrb: "♨️", kt: "❄️", rs: "🚿", dj: "💡",
  wsdcg: "🌡️", mcs: "🚪", pir: "👁️", ywbj: "🔥", sj: "💧", zndb: "📈", qccdz: "🚗", wg2: "📡",
};

const KINDS: { t: PowerCondition["t"]; label: string; make: () => PowerCondition }[] = [
  { t: "grid", label: "Мережа", make: () => ({ t: "grid", down: true }) },
  { t: "soc", label: "Заряд батареї", make: () => ({ t: "soc", op: "lt", v: 30 }) },
  { t: "pv", label: "Сонце (генерація)", make: () => ({ t: "pv", op: "gt", v: 2000 }) },
  { t: "load", label: "Споживання", make: () => ({ t: "load", op: "gt", v: 3000 }) },
  { t: "plug", label: "Потужність розетки", make: () => ({ t: "plug", tuyaDeviceId: "", name: "", op: "gt", v: 500 }) },
  { t: "time", label: "Час", make: () => ({ t: "time", from: "23:00", to: "07:00", days: [] }) },
  { t: "alert", label: "Повітряна тривога", make: () => ({ t: "alert", oblast: "", regionId: null, regionName: null }) },
];
const DAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "нд"];
type District = { id: string; name: string; communities: { id: string; name: string }[] };

function ConditionRow({ c, meters, onChange, onRemove }: { c: PowerCondition; meters: TuyaDevice[]; onChange: (c: PowerCondition) => void; onRemove: () => void }) {
  const [oblasts, setOblasts] = useState<string[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);
  const oblast = c.t === "alert" ? c.oblast : "";
  useEffect(() => { if (c.t === "alert") void api.get<string[]>("/api/oblasts").then(setOblasts).catch(() => {}); }, [c.t]);
  useEffect(() => {
    setDistricts([]);
    if (oblast) void api.get<District[]>(`/api/alert-regions?oblast=${encodeURIComponent(oblast)}`).then(setDistricts).catch(() => {});
  }, [oblast]);
  const op = (v: "lt" | "gt", set: (o: "lt" | "gt") => void) => <select value={v} onChange={(e) => set(e.currentTarget.value as "lt" | "gt")}><option value="lt">менше</option><option value="gt">більше</option></select>;

  return <div className="row cond-row">
    <select value={c.t} onChange={(e) => onChange(KINDS.find((k) => k.t === e.currentTarget.value)!.make())}>{KINDS.map((k) => <option key={k.t} value={k.t}>{k.label}</option>)}</select>
    {c.t === "grid" && <select value={c.down ? "down" : "up"} onChange={(e) => onChange({ ...c, down: e.currentTarget.value === "down" })}><option value="down">немає (зникла)</option><option value="up">є</option></select>}
    {c.t === "soc" && <>{op(c.op, (o) => onChange({ ...c, op: o }))}<input type="number" min={1} max={100} value={c.v} onChange={(e) => onChange({ ...c, v: Number(e.currentTarget.value) })} style={{ width: "5rem" }} /> %</>}
    {(c.t === "pv" || c.t === "load") && <>{op(c.op, (o) => onChange({ ...c, op: o }))}<input type="number" min={0} step={0.1} value={c.v / 1000} onChange={(e) => onChange({ ...c, v: Math.round(Number(e.currentTarget.value) * 1000) })} style={{ width: "5rem" }} /> кВт</>}
    {c.t === "plug" && <><select value={c.tuyaDeviceId} onChange={(e) => { const id = e.currentTarget.value; onChange({ ...c, tuyaDeviceId: id, name: meters.find((m) => m.id === id)?.name ?? "" }); }}>
        <option value="">— розетка —</option>
        {c.tuyaDeviceId && !meters.some((m) => m.id === c.tuyaDeviceId) && <option value={c.tuyaDeviceId}>{c.name || c.tuyaDeviceId} (недоступна)</option>}
        {meters.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
      {op(c.op, (o) => onChange({ ...c, op: o }))}<input type="number" min={1} step={10} value={c.v} onChange={(e) => onChange({ ...c, v: Math.round(Number(e.currentTarget.value)) })} style={{ width: "6rem" }} /> Вт</>}
    {c.t === "time" && <>з <input type="time" value={c.from} onChange={(e) => onChange({ ...c, from: e.currentTarget.value })} /> до <input type="time" value={c.to} onChange={(e) => onChange({ ...c, to: e.currentTarget.value })} />
      <span className="days">{DAYS.map((d, i) => { const n = i + 1, on = c.days.includes(n); return <label key={d} className="small"><input type="checkbox" checked={on} onChange={() => onChange({ ...c, days: on ? c.days.filter((x) => x !== n) : [...c.days, n].sort() })} />{d}</label>; })}</span>
      <span className="muted small">{c.days.length ? "" : "щодня"}</span></>}
    {c.t === "alert" && <>
      <select value={c.oblast} onChange={(e) => onChange({ ...c, oblast: e.currentTarget.value, regionId: null, regionName: null })}><option value="">— область —</option>{oblasts.map((o) => <option key={o} value={o}>{o}</option>)}</select>
      {districts.length > 0 && <select value={c.regionId ?? ""} onChange={(e) => { const id = e.currentTarget.value || null; onChange({ ...c, regionId: id, regionName: id ? e.currentTarget.selectedOptions[0]?.dataset.name ?? null : null }); }}>
        <option value="">уся область</option>
        {districts.map((d) => <optgroup key={d.id} label={d.name}><option value={d.id} data-name={d.name}>{d.name} — увесь</option>
          {d.communities.map((x) => <option key={x.id} value={x.id} data-name={x.name}>{x.name}</option>)}</optgroup>)}
      </select>}</>}
    <Btn kind="ghost" onClick={onRemove}>✕</Btn>
  </div>;
}

function ScenarioEditor({ org, plugs, meters, devs, initial, onClose, onSaved }: { org: Org; plugs: TuyaDevice[]; meters: TuyaDevice[]; devs: Device[]; initial: PowerScenario | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const opts = plugs.flatMap((p) => p.switches.map((s) => ({ key: `${p.id}|${s.code}`, label: p.switches.length > 1 ? `${p.name} · ${s.code}` : p.name, target: { tuyaDeviceId: p.id, code: s.code, name: p.switches.length > 1 ? `${p.name} · ${s.code}` : p.name } as PowerTarget })));
  const [name, setName] = useState(initial?.name ?? "");
  const [conds, setConds] = useState<PowerCondition[]>(initial?.conditions ?? [{ t: "grid", down: true }]);
  const [deviceId, setDeviceId] = useState(initial?.deviceId ?? devs[0]?.id ?? "");
  const [picked, setPicked] = useState<Set<string>>(new Set(initial?.targets.map((t) => `${t.tuyaDeviceId}|${t.code}`) ?? []));
  const [turnOn, setTurnOn] = useState(initial?.turnOn ?? false);
  const [revert, setRevert] = useState(initial?.revert ?? true);
  const [delay, setDelay] = useState(initial?.delayS ?? 30);
  const inv = needsInverter(conds);
  // розетка, якої вже немає в акаунті, лишається в сценарії, доки її не знімуть
  const known = new Set(opts.map((o) => o.key));
  const stale = (initial?.targets ?? []).filter((t) => !known.has(`${t.tuyaDeviceId}|${t.code}`));

  const save = useAction(async () => {
    const targets = [...opts.filter((o) => picked.has(o.key)).map((o) => o.target), ...stale.filter((t) => picked.has(`${t.tuyaDeviceId}|${t.code}`))];
    const body: PowerScenarioInput = { name: name.trim() || "Сценарій", deviceId: inv ? deviceId || null : null, conditions: conds, targets, turnOn, revert, delayS: delay, enabled: initial?.enabled ?? true };
    if (initial) await api.put(`/api/orgs/${org.id}/power-scenarios/${initial.id}`, body);
    else await api.post(`/api/orgs/${org.id}/power-scenarios`, body);
    await onSaved();
  });
  const loop = selfLoop({ conditions: conds, revert, targets: [...picked].map((k) => ({ tuyaDeviceId: k.split("|")[0]!, code: "switch", name: "" })) });
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  return <div className="scenario-editor">
    <h4>{initial ? "Змінити сценарій" : "Новий сценарій"}</h4>
    <Field label="Назва"><input value={name} onChange={(e) => setName(e.currentTarget.value)} placeholder="Напр. «Сонце в бойлер»" maxLength={80} /></Field>
    <p className="small"><b>Якщо</b> одночасно:</p>
    {conds.map((c, i) => <ConditionRow key={i} c={c} meters={meters} onChange={(n) => setConds((cs) => cs.map((x, j) => j === i ? n : x))} onRemove={() => setConds((cs) => cs.filter((_, j) => j !== i))} />)}
    {conds.length < 8 && <div><Btn kind="ghost" onClick={() => setConds((cs) => [...cs, { t: "soc", op: "lt", v: 30 }])}>+ умова</Btn></div>}
    {inv && <Field label="Інвертор (мережа, заряд, сонце, споживання)"><select value={deviceId} onChange={(e) => setDeviceId(e.currentTarget.value)}>{devs.map((d) => <option key={d.id} value={d.id}>{d.name ?? d.id}</option>)}</select></Field>}
    <div className="choice small"><b>То</b>
      <label><input type="radio" checked={!turnOn} onChange={() => setTurnOn(false)} /> вимкнути</label>
      <label><input type="radio" checked={turnOn} onChange={() => setTurnOn(true)} /> увімкнути</label></div>
    <div className="plug-picks">{opts.map((o) => <label key={o.key} className="small"><input type="checkbox" checked={picked.has(o.key)} onChange={() => toggle(o.key)} /> {o.label}</label>)}
      {stale.map((t) => { const k = `${t.tuyaDeviceId}|${t.code}`; return <label key={k} className="small muted"><input type="checkbox" checked={picked.has(k)} onChange={() => toggle(k)} /> {t.name || t.tuyaDeviceId} (недоступна)</label>; })}</div>
    <div className="row">
      <label className="small"><input type="checkbox" checked={revert} onChange={(e) => setRevert(e.currentTarget.checked)} /> коли умови минуть — {turnOn ? "вимкнути" : "увімкнути"} назад</label>
      <Field label="Затримка, с"><input type="number" min={0} max={3600} value={delay} onChange={(e) => setDelay(Number(e.currentTarget.value))} style={{ width: "6rem" }} /></Field>
    </div>
    <p className="muted small">Умови мають триматися весь час затримки, і назад — так само. Пороги заряду, сонця й споживання мають запас (5 % / 10 %), щоб розетка не клацала туди-сюди. Потужність розеток сервер бере з хмари Tuya раз на 2 хв, тож така умова спрацьовує не миттєво. Якщо від інвертора понад 2 хв немає даних, сценарій нічого не перемикає.</p>
    {loop && <p className="error small">Умова дивиться на потужність тієї ж розетки, яку перемикає сценарій. Зніміть «коли умови минуть», інакше розетка клацатиме без кінця.</p>}
    <div className="row">
      <Btn kind="primary" onClick={() => save.run(undefined)} disabled={save.busy || loop || conds.some((c) => c.t === "plug" && (!c.tuyaDeviceId || c.v < 1)) || picked.size === 0 || conds.length === 0 || (inv && !deviceId)}>{save.busy ? "Зберігаємо…" : "Зберегти"}</Btn>
      <Btn onClick={onClose}>Скасувати</Btn>
    </div>
    <ErrorBox err={save.err} />
  </div>;
}
