import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { extractArchive, listArchiveEntries, writeArchive } from "./archive.ts";

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

test("完整备份包含数据与资源目录，并能原样解出", async () => {
  const source = await tempDir("xue-backup-src-");
  const work = await tempDir("xue-backup-work-");
  const zipPath = join(work, "backup.zip");
  try {
    await mkdir(join(source, "media"), { recursive: true });
    await mkdir(join(source, "sources"), { recursive: true });
    await mkdir(join(source, "annotations", "s1"), { recursive: true });
    await mkdir(join(source, "backups"), { recursive: true });
    await writeFile(join(source, "data.json"), '{"version":4}');
    await writeFile(join(source, "media", "h1.jpg"), Buffer.from([1, 2, 3]));
    await writeFile(join(source, "sources", "s1.pdf"), Buffer.from([4, 5]));
    await writeFile(join(source, "annotations", "s1", "1.json"), '{"page":1}');
    await writeFile(join(source, "backups", "data-2026-12-10.json"), "old");
    await writeFile(join(source, "stray.txt"), "no");

    const entries = await listArchiveEntries(source);
    assert.deepEqual(
      entries.map((entry) => entry.name).sort(),
      ["annotations/s1/1.json", "data.json", "media/h1.jpg", "sources/s1.pdf"],
    );

    await writeArchive(zipPath, entries);
    const out = await tempDir("xue-backup-out-");
    try {
      const result = await extractArchive(zipPath, out);
      assert.deepEqual(result.skipped, []);
      assert.equal(await readFile(join(out, "data.json"), "utf8"), '{"version":4}');
      assert.deepEqual(Array.from(await readFile(join(out, "media", "h1.jpg"))), [1, 2, 3]);
      assert.deepEqual(Array.from(await readFile(join(out, "sources", "s1.pdf"))), [4, 5]);
      assert.equal(
        await readFile(join(out, "annotations", "s1", "1.json"), "utf8"),
        '{"page":1}',
      );
      assert.equal(existsSync(join(out, "backups")), false);
      assert.equal(existsSync(join(out, "stray.txt")), false);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  }
});

test("解包拒绝目录穿越条目", async () => {
  const root = await tempDir("xue-backup-slip-");
  const out = join(root, "out");
  const zipPath = join(root, "evil.zip");
  try {
    await writeFile(
      zipPath,
      Buffer.from(
        zipSync({
          "../evil.txt": new Uint8Array([9]),
          "data.json": new Uint8Array([1]),
        }),
      ),
    );
    const result = await extractArchive(zipPath, out);
    assert.deepEqual(result.skipped, ["../evil.txt"]);
    assert.equal(existsSync(join(root, "evil.txt")), false);
    assert.equal(existsSync(join(out, "data.json")), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("缺少资源目录时只打包 data.json", async () => {
  const source = await tempDir("xue-backup-min-");
  try {
    await writeFile(join(source, "data.json"), "{}");
    const entries = await listArchiveEntries(source);
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ["data.json"],
    );
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});
