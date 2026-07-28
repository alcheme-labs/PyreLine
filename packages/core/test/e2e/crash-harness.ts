import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FakeTurn } from "../agent/fake-model.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKER = join(__dirname, "crash-worker.ts");
const TSX_LOADER = import.meta.resolve("tsx");

export type FakeScript = FakeTurn[];

export type FinalState = {
  exit_code: number | null;
  db_path: string;
  kill_at: string;
};

/**
 * Fork a scripted run (FakeModel + file SQLite). Child exits at KILL_AT crashPoint.
 * Parent receives FinalState pointing at the same DB for recover/resume assertions.
 */
export function runWithCrash(scenario: {
  script: FakeScript;
  kill_at: string;
  db_path: string;
  workspace: string;
  /** Scenario id selecting worker behavior */
  scenario_id: string;
  env?: Record<string, string>;
}): Promise<FinalState> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", TSX_LOADER, WORKER],
      {
        env: {
          ...process.env,
          ...scenario.env,
          KILL_AT: scenario.kill_at,
          DB_PATH: scenario.db_path,
          WORKSPACE: scenario.workspace,
          CRASH_SCENARIO: scenario.scenario_id,
          FAKE_SCRIPT: JSON.stringify(scenario.script),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stderr = "";
    child.stderr?.on("data", (b: Buffer) => {
      stderr += b.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 137 && code !== null && code !== 0) {
        reject(
          new Error(
            `crash worker exited ${code} (expected 137 or 0): ${stderr}`,
          ),
        );
        return;
      }
      resolve({
        exit_code: code,
        db_path: scenario.db_path,
        kill_at: scenario.kill_at,
      });
    });
  });
}
