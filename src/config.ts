import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface ModelRef {
  provider: string;
  modelId: string;
}

export interface Settings extends ModelRef {
  autoAfterTurns: number;
}

export const defaults: Readonly<Settings> = {
  provider: "openai-codex",
  modelId: "gpt-6-luna",
  autoAfterTurns: 3,
};

export function modelLabel(model: ModelRef): string {
  return model.provider + "/" + model.modelId;
}

export function isModelRef(value: unknown): value is ModelRef {
  const isId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 256
    && id === id.trim() && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(id);
  return !!value && typeof value === "object" && "provider" in value && "modelId" in value
    && isId(value.provider) && isId(value.modelId);
}

export function isTurnThreshold(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export interface SettingsStore {
  load(): Promise<Settings>;
  save(settings: Settings): Promise<void>;
}

export function fileSettings(path: string): SettingsStore {
  return {
    async load() {
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...defaults };
        throw error;
      }
      const value: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid settings object");
      const merged = { ...defaults, ...value };
      if (!isModelRef(merged) || !isTurnThreshold(merged.autoAfterTurns)) throw new Error("Invalid settings values");
      return { provider: merged.provider, modelId: merged.modelId, autoAfterTurns: merged.autoAfterTurns };
    },
    async save(settings) {
      const temporary = path + "." + randomUUID() + ".tmp";
      await mkdir(dirname(path), { recursive: true });
      try {
        await writeFile(temporary, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600, flag: "wx" });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    },
  };
}
