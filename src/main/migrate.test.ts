// userData 目录迁移测试

import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrateUserData } from "./migrate.ts";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test("旧目录有数据、新目录不存在时整体改名", async () => {
  const root = await mkdtemp(join(tmpdir(), "ebbinghaus-migrate-"));
  try {
    const oldDir = join(root, "艾宾浩斯");
    const newDir = join(root, "学！");
    await mkdir(join(oldDir, "media"), { recursive: true });
    await writeFile(join(oldDir, "data.json"), '{"version":4}', "utf8");
    await writeFile(join(oldDir, "media", "a.jpg"), "jpg", "utf8");

    assert.equal(await migrateUserData(oldDir, newDir), true);
    assert.equal(await readFile(join(newDir, "data.json"), "utf8"), '{"version":4}');
    assert.equal(await readFile(join(newDir, "media", "a.jpg"), "utf8"), "jpg");
    assert.equal(await exists(oldDir), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("新目录已有 data.json 时不覆盖", async () => {
  const root = await mkdtemp(join(tmpdir(), "ebbinghaus-migrate-"));
  try {
    const oldDir = join(root, "艾宾浩斯");
    const newDir = join(root, "学！");
    await mkdir(oldDir, { recursive: true });
    await mkdir(newDir, { recursive: true });
    await writeFile(join(oldDir, "data.json"), "old", "utf8");
    await writeFile(join(newDir, "data.json"), "new", "utf8");

    assert.equal(await migrateUserData(oldDir, newDir), false);
    assert.equal(await readFile(join(newDir, "data.json"), "utf8"), "new");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("旧目录没有 data.json 时不动", async () => {
  const root = await mkdtemp(join(tmpdir(), "ebbinghaus-migrate-"));
  try {
    const oldDir = join(root, "艾宾浩斯");
    const newDir = join(root, "学！");
    await mkdir(oldDir, { recursive: true });
    assert.equal(await migrateUserData(oldDir, newDir), false);
    assert.equal(await exists(newDir), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("新目录已存在时合并复制并挪走旧目录", async () => {
  const root = await mkdtemp(join(tmpdir(), "ebbinghaus-migrate-"));
  try {
    const oldDir = join(root, "艾宾浩斯");
    const newDir = join(root, "学！");
    await mkdir(oldDir, { recursive: true });
    await mkdir(newDir, { recursive: true });
    await writeFile(join(oldDir, "data.json"), "old", "utf8");
    await writeFile(join(newDir, "Cache"), "cache", "utf8");

    assert.equal(await migrateUserData(oldDir, newDir), true);
    assert.equal(await readFile(join(newDir, "data.json"), "utf8"), "old");
    assert.equal(await exists(`${oldDir}.migrated`), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
