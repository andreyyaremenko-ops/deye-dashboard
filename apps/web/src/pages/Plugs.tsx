import { useEffect, useState } from "react";
import { api, type Device, type Org, type PowerRule, type TuyaDevice, type TuyaSettings } from "../api.ts";
import { Btn, Card, ErrorBox, Field, fmtDate, useAction } from "../components/ui.tsx";

/**
 * Розумні розетки (Tuya / Smart Life): ключі хмарного проєкту, список розеток з ручним перемиканням
 * і правила «зникла мережа / низький заряд -> вимкнути». Правила виконує сервер раз на 10 с.
 */
export function PlugsCard({ org }: { org: Org }) {
  const isAdmin = org.role !== "staff";
  const [cur, setCur] = useState<TuyaSettings | null | undefined>(undefined);
  const [regions, setRegions] = useState<{ id: string; label: string }[]>([]);
  const [region, setRegion] = useState("eu");
  const [accessId, setAccessId] = useState("");
  const [secret, setSecret] = useState("");
  const [plugs, setPlugs] = useState<TuyaDevice[] | null>(null);
  const [rules, setRules] = useState<PowerRule[]>([]);
  const [devs, setDevs] = useState<Device[]>([]);
  const [result, setResult] = useState<string | null>(null);

  const loadAll = async () => {
    const s = await api.get<TuyaSettings | null>(`/api/orgs/${org.id}/tuya`);
    setCur(s);
    if (s) { setRegion(s.region); setAccessId(s.accessId); }
    if (!s) { setPlugs(null); setRules([]); return; }
    const [p, r, d] = await Promise.all([
      api.get<{ devices: TuyaDevice[] }>(`/api/orgs/${org.id}/tuya/devices`).then((x) => x.devices).catch(() => null),
      api.get<PowerRule[]>(`/api/orgs/${org.id}/power-rules`),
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
  const toggle = useAction(async (a: { plug: TuyaDevice; code: string; value: boolean }) => {
    await api.post(`/api/orgs/${org.id}/tuya/devices/${a.plug.id}/switch`, { code: a.code, value: a.value });
    setPlugs((ps) => ps?.map((p) => p.id !== a.plug.id ? p : { ...p, switches: p.switches.map((s) => s.code === a.code ? { ...s, value: a.value } : s) }) ?? ps);
  });
  const patchRule = useAction(async (a: { id: string; patch: Partial<PowerRule> }) => {
    await api.patch(`/api/orgs/${org.id}/power-rules/${a.id}`, a.patch); await loadAll();
  });
  const delRule = useAction(async (r: PowerRule) => {
    if (!confirm(`Видалити правило для «${r.tuyaName || r.tuyaDeviceId}»?`)) return;
    await api.del(`/api/orgs/${org.id}/power-rules/${r.id}`); await loadAll();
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
      <h4>Розетки</h4>
      {switchable.length === 0 ? <div className="empty">У привʼязаному акаунті немає розеток.</div>
        : <table className="tbl"><thead><tr><th>Розетка</th><th>Стан</th><th /></tr></thead><tbody>
          {switchable.map((p) => p.switches.map((s) => <tr key={p.id + s.code}>
            <td data-l="Розетка">{p.name}{p.switches.length > 1 ? ` · ${s.code}` : ""}{!p.online && <span className="muted small"> (не в мережі)</span>}</td>
            <td data-l="Стан">{s.value ? "увімкнена" : "вимкнена"}</td>
            <td className="actions"><Btn kind="ghost" onClick={() => toggle.run({ plug: p, code: s.code, value: !s.value })} disabled={toggle.busy || !p.online}>{s.value ? "Вимкнути" : "Увімкнути"}</Btn></td>
          </tr>))}
        </tbody></table>}

      <h4>Правила</h4>
      {rules.length === 0 ? <div className="empty">Правил ще немає.</div>
        : <table className="tbl small"><thead><tr><th>Розетка</th><th>Коли</th><th>Інвертор</th><th>Стан</th><th /></tr></thead><tbody>
          {rules.map((r) => <tr key={r.id}>
            <td data-l="Розетка">{r.tuyaName || r.tuyaDeviceId}</td>
            <td data-l="Коли">{r.trigger === "grid_down" ? "зникла мережа" : `заряд < ${r.socBelow} %`} · {r.delayS} с{r.restore ? " · повертати" : ""}</td>
            <td data-l="Інвертор">{devName(r.deviceId)}</td>
            <td data-l="Стан">{!r.enabled ? "вимкнено" : r.state === "shed" ? "розетку вимкнули ми" : "чергує"}
              {r.lastError && <div className="error small">{r.lastError}</div>}
              {r.lastActionAt && <div className="muted small">дія {fmtDate(r.lastActionAt)}</div>}</td>
            <td className="actions">
              <Btn kind="ghost" onClick={() => patchRule.run({ id: r.id, patch: { enabled: !r.enabled } })}>{r.enabled ? "Пауза" : "Увімкнути"}</Btn>
              <Btn kind="ghost" onClick={() => delRule.run(r)}>Видалити</Btn>
            </td>
          </tr>)}
        </tbody></table>}
      {switchable.length > 0 && devs.length > 0 && <NewRule org={org} plugs={switchable} devs={devs} onDone={loadAll} />}
    </>}
  </Card>;
}

function NewRule({ org, plugs, devs, onDone }: { org: Org; plugs: TuyaDevice[]; devs: Device[]; onDone: () => Promise<void> }) {
  const opts = plugs.flatMap((p) => p.switches.map((s) => ({ key: `${p.id}|${s.code}`, label: p.switches.length > 1 ? `${p.name} · ${s.code}` : p.name, p, s })));
  const [plug, setPlug] = useState(opts[0]!.key);
  const [deviceId, setDeviceId] = useState(devs[0]!.id);
  const [trigger, setTrigger] = useState<"grid_down" | "soc_below">("grid_down");
  const [soc, setSoc] = useState(30);
  const [delay, setDelay] = useState(30);
  const [restore, setRestore] = useState(true);
  const add = useAction(async () => {
    const o = opts.find((x) => x.key === plug)!;
    await api.post(`/api/orgs/${org.id}/power-rules`, {
      deviceId, tuyaDeviceId: o.p.id, tuyaName: o.label, code: o.s.code, trigger,
      socBelow: trigger === "soc_below" ? soc : null, delayS: delay, restore,
    });
    await onDone();
  });
  return <>
    <div className="row" style={{ marginTop: ".8rem" }}>
      <Field label="Вимкнути розетку"><select value={plug} onChange={(e) => setPlug(e.currentTarget.value)}>{opts.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></Field>
      <Field label="Коли"><select value={trigger} onChange={(e) => setTrigger(e.currentTarget.value as "grid_down" | "soc_below")}>
        <option value="grid_down">зникла мережа</option><option value="soc_below">заряд нижче порогу</option></select></Field>
      {trigger === "soc_below" && <Field label="Поріг, %"><input type="number" min={5} max={95} value={soc} onChange={(e) => setSoc(Number(e.currentTarget.value))} /></Field>}
      <Field label="В інвертора"><select value={deviceId} onChange={(e) => setDeviceId(e.currentTarget.value)}>{devs.map((d) => <option key={d.id} value={d.id}>{d.name ?? d.id}</option>)}</select></Field>
      <Field label="Затримка, с"><input type="number" min={0} max={3600} value={delay} onChange={(e) => setDelay(Number(e.currentTarget.value))} /></Field>
      <label className="small"><input type="checkbox" checked={restore} onChange={(e) => setRestore(e.currentTarget.checked)} /> увімкнути, коли минеться</label>
      <Btn kind="primary" onClick={() => add.run(undefined)} disabled={add.busy}>Додати правило</Btn>
    </div>
    <ErrorBox err={add.err} />
  </>;
}
