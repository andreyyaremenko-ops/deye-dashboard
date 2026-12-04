/**
 * Локальне відтворення відповіді для стрім-режиму: голос має потрапити в стрім разом із картинкою аватара.
 * Агент грає mp3 у віртуальний аудіовихід (PipeWire null-sink «avatar»); OBS бере звук з його монітора,
 * а на етапі з UE5 той самий монітор — вхід для ліпсинку MetaHuman. На колонки ноута звук не йде.
 *
 * PLAY_CMD — команда з {file} на місці файлу, напр. `pw-play --target avatar {file}`. Без shell: розбиття
 * за пробілами, лапки не підтримуються — шляхи до програм без пробілів.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Play = (mp3: Buffer) => Promise<void>;

export function parsePlayCmd(cmd: string): string[] {
  const argv = cmd.trim().split(/\s+/).filter(Boolean);
  if (!argv.length) throw new Error("PLAY_CMD порожня");
  if (!argv.includes("{file}")) throw new Error("PLAY_CMD має містити {file}");
  return argv;
}

/** Програвач із чергою: відповіді не накладаються, навіть якщо прийшли швидше, ніж звучать. */
export function createPlayer(cmd: string, run: (argv: string[]) => Promise<void> = spawnWait): Play {
  const argv = parsePlayCmd(cmd);
  let queue = Promise.resolve();
  return (mp3) => {
    const job = queue.then(async () => {
      const dir = await mkdtemp(join(tmpdir(), "avatar-"));
      const file = join(dir, "reply.mp3");
      try {
        await writeFile(file, mp3);
        await run(argv.map((a) => (a === "{file}" ? file : a)));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
    queue = job.catch(() => {});
    return job;
  };
}

function spawnWait(argv: string[]): Promise<void> {
  return new Promise((ok, fail) => {
    const p = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    p.on("error", (e) => { clearTimeout(timer); fail(e); });
    p.on("close", (code) => { clearTimeout(timer); if (code === 0) ok(); else fail(new Error(`${argv[0]} ${code}: ${err.slice(0, 200)}`)); });
  });
}
