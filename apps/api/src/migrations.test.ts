import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb } from "./db";

let cleanup: (() => void) | undefined;

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe("migrations", () => {
  it("creates a fresh database and reopens it", () => {
    const directory = mkdtempSync(join(tmpdir(), "payflow-migrations-"));
    cleanup = () => rmSync(directory, { recursive: true, force: true });
    const dbPath = join(directory, "payflow.db");

    const first = createDb(dbPath);
    first.close();

    const second = createDb(dbPath);
    try {
      const row = second.sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='payments'",
        )
        .get() as { name: string } | undefined;
      expect(row?.name).toBe("payments");
    } finally {
      second.close();
    }
  });
});
