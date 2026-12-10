// 项目：艾宾浩斯 —— 1.0 改名后的数据目录迁移
// 应用名改为「学！」后 userData 变成 %APPDATA%\学！，首次启动要把旧目录整体搬过来。

import { access, cp, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把旧 userData 迁到新 userData，返回是否发生了迁移。
 * 只在旧目录有 data.json、新目录没有 data.json 时执行；同盘直接改名，失败再退回复制。
 */
export async function migrateUserData(oldDir: string, newDir: string): Promise<boolean> {
  if (oldDir === newDir) {
    return false;
  }
  if (!(await exists(join(oldDir, "data.json")))) {
    return false;
  }
  if (await exists(join(newDir, "data.json"))) {
    return false;
  }

  try {
    await rename(oldDir, newDir);
    return true;
  } catch {
    // 新目录可能已被 Chromium 提前创建，改为合并复制
  }

  try {
    await mkdir(newDir, { recursive: true });
    await cp(oldDir, newDir, { recursive: true, force: false, errorOnExist: false });
    // 复制完成后把旧目录挪开，避免新版旧版各写一份数据
    await rename(oldDir, `${oldDir}.migrated`).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
