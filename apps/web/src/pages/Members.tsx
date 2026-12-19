import { track } from "../analytics.ts";
import { useEffect, useState } from "react";
import { orgRoles, type OrgRole } from "@deye/shared";
import { api, type Billing, type Invite, type Member, type NvrSettings, type Org, type TelegramState } from "../api.ts";
import { Btn, Card, ErrorBox, Field, fmtDate, useAction } from "../components/ui.tsx";
import { PlugsCard } from "./Plugs.tsx";

const ROLE: Record<OrgRole, string> = { owner: "власник", admin: "адмін", staff: "персонал" };

export function Members({ org, meId }: { org: Org; meId: string }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [link, setLink] = useState<string | null>(null);
  const [role, setRole] = useState<OrgRole>("staff");
  const isOwner = org.role === "owner", isAdmin = org.role !== "staff";
  const load = async () => { setMembers(await api.get(`/api/orgs/${org.id}/members`)); if (isAdmin) setInvites(await api.get(`/api/orgs/${org.id}/invites`)); };
  useEffect(() => { void load(); }, [org.id]);

  const invite = useAction(async () => { const r = await api.post<{ url: string }>(`/api/orgs/${org.id}/invites`, { role }); setLink(r.url); await load(); });
  const revoke = useAction(async (id: string) => { await api.del(`/api/orgs/${org.id}/invites/${id}`); await load(); });
  const remove = useAction(async (m: Member) => { if (confirm(`Прибрати ${m.email}?`)) { await api.del(`/api/orgs/${org.id}/members/${m.userId}`); await load(); } });
  const change = useAction(async ({ m, r }: { m: Member; r: OrgRole }) => { await api.patch(`/api/orgs/${org.id}/members/${m.userId}`, { role: r }); await load(); });

  return <>
    <Card title="Учасники">
      <ErrorBox err={remove.err ?? change.err} />
      <table className="tbl"><thead><tr><th>Email</th><th>Імʼя</th><th>Роль</th><th>З</th><th></th></tr></thead><tbody>
        {members.map((m) => <tr key={m.userId}>
          <td data-l="Email">{m.email}{m.userId === meId && <span className="muted"> (ви)</span>}</td><td data-l="Імʼя">{m.name}</td>
          <td data-l="Роль">{isOwner ? <select value={m.role} onChange={(e) => change.run({ m, r: e.currentTarget.value as OrgRole })}>{orgRoles.map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select> : ROLE[m.role]}</td>
          <td data-l="З" className="muted small">{fmtDate(m.since)}</td>
          <td className="actions">{isOwner && <Btn kind="ghost" onClick={() => remove.run(m)}>Прибрати</Btn>}</td>
        </tr>)}
      </tbody></table>
    </Card>
    {isAdmin && <Card title="Запросити">
      <p className="muted small">Одноразове посилання, діє 72 години. Перегляд екрана прав не дає, а запрошення екран не показує.</p>
      <div className="row">
        <select value={role} onChange={(e) => setRole(e.currentTarget.value as OrgRole)}>
          <option value="staff">персонал</option><option value="admin">адмін</option>{isOwner && <option value="owner">власник</option>}
        </select>
        <Btn kind="primary" onClick={() => invite.run(undefined)} disabled={invite.busy}>Створити посилання</Btn>
      </div>
      <ErrorBox err={invite.err ?? revoke.err} />
      {link && <div className="ok"><code className="wrap">{link}</code><Btn kind="ghost" onClick={() => navigator.clipboard?.writeText(link)}>Копіювати</Btn></div>}
      {invites.filter((i) => !i.usedAt).length > 0 && <table className="tbl small"><thead><tr><th>Роль</th><th>Діє до</th><th></th></tr></thead><tbody>
        {invites.filter((i) => !i.usedAt).map((i) => <tr key={i.id}><td data-l="Роль">{ROLE[i.role]}</td><td data-l="Діє до">{fmtDate(i.expiresAt)}</td><td className="actions"><Btn kind="ghost" onClick={() => revoke.run(i.id)}>Відкликати</Btn></td></tr>)}
      </tbody></table>}
    </Card>}
  </>;
}

const STATUS_UA: Record<string, string> = { created: "очікує оплати", processing: "обробляється", hold: "заблоковано", success: "оплачено", failure: "не пройшла", reversed: "повернено", expired: "прострочена" };
const uah = (kop: number) => `${(kop / 100).toLocaleString("uk-UA")} ₴`;

export function Settings({ org, onPlanChange }: { org: Org; onPlanChange?: () => void }) {
  const L = org.plan.limits;
  const [b, setB] = useState<Billing | null>(null);
  const [months, setMonths] = useState(1);
  const [result, setResult] = useState<string | null>(null);
  const load = async () => setB(await api.get<Billing>(`/api/orgs/${org.id}/billing`));
  useEffect(() => { void load(); }, [org.id]);
  // повернення з monobank: ?payment=<id> — опитуємо статус кілька разів
  useEffect(() => {
    const pid = new URLSearchParams(location.search).get("payment");
    if (!pid) return;
    let tries = 0; let stop = false;
    const poll = async () => {
      const p = await api.get<{ status: string }>(`/api/orgs/${org.id}/billing/payments/${pid}`).catch(() => null);
      if (stop) return;
      if (p && (p.status === "success" || p.status === "failure" || p.status === "expired" || p.status === "reversed")) {
        setResult(p.status === "success" ? "Оплата пройшла, тариф Pro активовано." : `Оплата не завершена: ${STATUS_UA[p.status] ?? p.status}.`);
        await load(); onPlanChange?.(); history.replaceState(null, "", location.pathname); return;
      }
      if (++tries < 15) setTimeout(poll, 2000); else setResult("Статус оплати ще уточнюється. Оновіть сторінку за хвилину.");
    };
    setResult("Перевіряємо оплату…"); void poll();
    return () => { stop = true; };
  }, [org.id]);
  const pay = useAction(async () => {
    const r = await api.post<{ pageUrl: string }>(`/api/orgs/${org.id}/billing/checkout`, { planId: "pro", months });
    track("begin_checkout", { currency: "UAH", value: (b?.options.find((o) => o.months === months)?.amount ?? 0) / 100, items: [{ item_id: "pro", item_name: "Pro", quantity: months }] });
    location.assign(r.pageUrl);
  });
  const pro = b?.plans.find((p) => p.id === "pro");
  const opt = b?.options.find((o) => o.months === months);
  const price = opt?.amount ?? 0;
  return <>
    <Card title="Організація">
      <p className="org-line"><b>{org.name}</b><span className={`plan-chip plan-${org.plan.id}`}>{org.plan.name}</span></p>
      <p className="muted small">Тариф {org.plan.name}{b?.planUntil && <span className="muted"> · оплачено до {fmtDate(b.planUntil)}</span>}</p>
      <div className="kpis">
        {[["Телевізорів", L.screens], ["Логерів", L.devices], ["Історія", L.history_days ? `${L.history_days} дн.` : "—"], ["Радіо", L.radio ? "так" : "—"], ["Власні радіостанції", L.custom_radio ?? 5], ["Власні фони", L.custom_backgrounds ? "так" : "—"], ["Брендинг на екрані", L.branding ? "є" : "немає"]].map(([l, v]) =>
          <div key={String(l)} className="kpi"><span className="muted small">{l}</span><b>{v}</b></div>)}
      </div>
    </Card>
    <Card title={org.plan.id === "pro" ? "Продовжити Pro" : "Перейти на Pro"}>
      {result && <div className={result.startsWith("Оплата пройшла") ? "ok" : "error"}>{result}</div>}
      {!b ? <p className="muted">Завантаження…</p> : !b.enabled ? <p className="muted">Онлайн-оплата ще не підключена. Напишіть нам, щоб активувати Pro.</p> : <>
        <p className="small muted">Pro: той самий функціонал на 5 телевізорів і 5 логерів, без брендингу на екрані. {pro?.priceMonth ? `${uah(pro.priceMonth)} на місяць` : ""}. Оплата карткою через monobank, термін додається до поточного.</p>
        <div className="row">
          <Field label="Період"><select value={months} onChange={(e) => setMonths(Number(e.currentTarget.value))}>{b.options.map((o) => <option key={o.months} value={o.months}>{o.months} міс.{o.freeMonths ? ` (${o.freeMonths} у подарунок)` : ""}</option>)}</select></Field>
          <div className="price-tag">{uah(price)}{opt?.freeMonths ? <span className="muted small"> замість {uah((pro?.priceMonth ?? 0) * months)}</span> : null}</div>
          {org.role === "owner" ? <Btn kind="primary" onClick={() => pay.run(undefined)} disabled={pay.busy}>{pay.busy ? "Створюємо рахунок…" : "Оплатити"}</Btn> : <span className="muted small">Оплатити може лише власник організації</span>}
        </div>
        <ErrorBox err={pay.err} />
      </>}
      {b && b.payments.length > 0 && <table className="tbl small" style={{ marginTop: ".8rem" }}><thead><tr><th>Дата</th><th>Тариф</th><th>Сума</th><th>Статус</th><th></th></tr></thead><tbody>
        {b.payments.map((p) => <tr key={p.id}><td data-l="Дата">{fmtDate(p.createdAt)}</td><td data-l="Тариф">{p.planId} · {p.months} міс.</td><td data-l="Сума">{uah(p.amount)}</td><td data-l="Статус">{STATUS_UA[p.status] ?? p.status}</td><td className="actions">{p.status === "created" && p.pageUrl && <a href={p.pageUrl} className="btn btn-ghost">Сплатити</a>}</td></tr>)}
      </tbody></table>}
    </Card>
    <TelegramCard org={org} />
    <NvrCard org={org} />
    <PlugsCard org={org} />
  </>;
}

/**
 * Телеграм-бот закладу: код для прив'язки акаунта (діє 10 хв, одноразовий) і список прив'язаних.
 * Прив'язаний акаунт шле на екрани голосові, текстові банери й фони.
 */
function TelegramCard({ org }: { org: Org }) {
  const [st, setSt] = useState<TelegramState | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string; link: string | null } | null>(null);
  const [left, setLeft] = useState(0);
  const isAdmin = org.role !== "staff";
  const load = async () => {
    const next = await api.get<TelegramState>(`/api/orgs/${org.id}/telegram`);
    // код одноразовий: з'явилась нова прив'язка — його вже використали, ховаємо
    setSt((prev) => { if (prev && next.links.length > prev.links.length) setCode(null); return next; });
  };
  useEffect(() => { if (isAdmin) void load(); }, [org.id, isAdmin]);
  // поки код діє — рахуємо час і підтягуємо список, щоб нова прив'язка з'явилась сама
  useEffect(() => {
    if (!code) return;
    const tick = () => { const s = Math.max(0, Math.round((Date.parse(code.expiresAt) - Date.now()) / 1000)); setLeft(s); if (!s) setCode(null); };
    tick();
    const t = setInterval(tick, 1000), r = setInterval(() => void load().catch(() => {}), 5000);
    return () => { clearInterval(t); clearInterval(r); };
  }, [code]);
  const issue = useAction(async () => { setCode(await api.post(`/api/orgs/${org.id}/telegram/code`)); });
  const unlink = useAction(async (l: TelegramState["links"][number]) => {
    if (confirm(`Відв'язати ${l.tgName}? Надсилати на екрани він більше не зможе.`)) { await api.del(`/api/orgs/${org.id}/telegram/${l.id}`); await load(); }
  });

  if (!isAdmin || !st) return null;
  return <Card title="Телеграм-бот" actions={st.enabled && <Btn kind="primary" onClick={() => issue.run(undefined)} disabled={issue.busy}>Видати код</Btn>}>
    {!st.enabled ? <p className="muted small">Бот на сервері ще не налаштований.</p> : <>
      <p className="muted small">
        Через бот{st.botUsername ? <> <a href={`https://t.me/${st.botUsername}`} target="_blank" rel="noreferrer">@{st.botUsername}</a></> : ""} можна надсилати
        на екрани закладу голосові, текстові оголошення й фото чи відео для фонів. Видайте код і передайте його людині:
        вона відкриває бота й надсилає код (або просто переходить за посиланням). Код одноразовий і діє 10 хвилин.
      </p>
      <ErrorBox err={issue.err ?? unlink.err} />
      {code && <div className="paircode"><b>{code.code.slice(0, 3)} {code.code.slice(3)}</b>
        <span className="muted small">діє ще {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}{code.link && <> · <a href={code.link} target="_blank" rel="noreferrer">посилання для Telegram</a> <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigator.clipboard?.writeText(code.link!)}>копіювати</button></>}</span></div>}
      {st.links.length === 0 ? <div className="empty">Ще ніхто не підключений.</div>
        : <table className="tbl"><thead><tr><th>Хто</th><th>Підключено</th><th /></tr></thead>
          <tbody>{st.links.map((l) => <tr key={l.id}><td>{l.tgName}</td><td className="muted small">{fmtDate(l.createdAt)}</td>
            <td className="actions"><Btn kind="ghost" onClick={() => unlink.run(l)}>Відв'язати</Btn></td></tr>)}</tbody></table>}
    </>}
  </Card>;
}

/**
 * Камери закладу: адреса NVR і ключ доступу. Ключ лишається на сервері — телевізор
 * отримує лише готове посилання на потік через наш проксі, тому працює й тоді,
 * коли реєстратор відкритий не для всіх IP.
 */
function NvrCard({ org }: { org: Org }) {
  const [cur, setCur] = useState<NvrSettings | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const isAdmin = org.role !== "staff";
  const load = async () => { const r = await api.get<NvrSettings | null>(`/api/orgs/${org.id}/nvr`); setCur(r); setBaseUrl(r?.baseUrl ?? ""); };
  useEffect(() => { if (isAdmin) void load(); }, [org.id, isAdmin]);

  const save = useAction(async () => {
    const r = await api.put<{ cameras: number; online: number }>(`/api/orgs/${org.id}/nvr`, { baseUrl, token });
    setResult(`Підключено: камер ${r.cameras}, онлайн ${r.online}`);
    setToken(""); await load();
  });
  const remove = useAction(async () => { if (!confirm("Прибрати NVR? Віджети камер перестануть показувати потік.")) return; await api.del(`/api/orgs/${org.id}/nvr`); setResult(null); setCur(null); setBaseUrl(""); });

  if (!isAdmin) return null;
  return <Card title="Камери (NVR)">
    <p className="muted small">Адреса реєстратора і ключ доступу. Ключ зберігається на сервері й на телевізор не потрапляє — потік іде через наш проксі. Після збереження камери зʼявляться у віджеті «Камери» в редакторі екрана.</p>
    {result && <div className="ok">{result}</div>}
    {cur && <p className="muted small">Зараз: <b>{cur.baseUrl}</b> · ключ {cur.tokenHint} · оновлено {fmtDate(cur.updatedAt)}</p>}
    <div className="row">
      <Field label="Адреса NVR"><input value={baseUrl} onChange={(e) => setBaseUrl(e.currentTarget.value)} placeholder="https://nvr.example.com" /></Field>
      <Field label={cur ? "Новий ключ" : "Ключ доступу"}><input type="password" value={token} onChange={(e) => setToken(e.currentTarget.value)} placeholder="nvr_…" autoComplete="off" /></Field>
      <Btn kind="primary" onClick={() => save.run(undefined)} disabled={save.busy || !baseUrl || !token}>{save.busy ? "Перевіряємо…" : "Перевірити і зберегти"}</Btn>
      {cur && <Btn onClick={() => remove.run(undefined)} disabled={remove.busy}>Прибрати</Btn>}
    </div>
    <ErrorBox err={save.err ?? remove.err} />
  </Card>;
}
