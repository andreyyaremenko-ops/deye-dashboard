import { describe, expect, it } from "vitest";
import { screenConfigSchema } from "../src/index.ts";
import { talkLayout } from "../src/assistant.ts";

const w = (id: string, type: string, props = {}, size = { w: 20, h: 20 }) => ({ id, type, x: 0, y: 0, ...size, props });
const cfg = screenConfigSchema.parse({ backgroundId: null, radioUrl: null, widgets: [], scenes: [
  { id: "s1", widgets: [w("a", "assistant", { assistantId: "A" }), w("p", "pv")] },
  { id: "s2", widgets: [w("b", "battery"), w("cam", "camera", { cameras: ["x", "y"], names: ["X", "Y"] }), w("l", "live", { pathId: "z", sound: true })] },
] });
const [s1, s2] = cfg.scenes as [any, any];
const lay = (scene: any, show: string[], id = "A") => talkLayout(scene, cfg.scenes, { assistantId: id, show });

describe("сцена розмови", () => {
  it("сам на екрані, і з чужої сцени теж; id той самий — віджет не перемонтовується", () => {
    for (const s of [s1, s2]) expect(lay(s, []).map((x) => x.w.id)).toEqual(["a"]);
  });
  it("невідомий асистент нічого не міняє; takeover=false — сцена лишається", () => {
    expect(lay(s1, [], "B").map((x) => x.w.id)).toEqual(["a", "p"]);
    const keep = structuredClone(s1); keep.widgets[0].props.takeover = false;
    expect(talkLayout(keep, [keep], { assistantId: "A", show: [] })).toHaveLength(2);
  });
  it("показане збільшується в межах своєї половини й не накриває асистента", () => {
    for (const show of [["b"], ["b", "cam"], ["b", "cam#1", "l", "p"]]) {
      const [a, ...rest] = lay(s1, show);
      expect(rest).toHaveLength(show.length);
      for (const r of rest) { expect(r.x).toBeGreaterThanOrEqual(0); expect(r.x + r.width * r.scale).toBeLessThanOrEqual(a!.x); expect(r.y + r.height * r.scale).toBeLessThanOrEqual(100); }
    }
    expect(lay(s1, ["b"])[1]!.scale).toBe(3);
  });
  it("одна камера з віджета; трансляція без звуку; зниклий id пропускається", () => {
    expect(lay(s1, ["cam#1"])[1]!.w.props).toMatchObject({ cameras: ["y"], names: ["Y"] });
    expect(lay(s1, ["l"])[1]!.w.props.sound).toBe(false);
    expect(lay(s1, ["gone"])).toHaveLength(1);
  });
});
