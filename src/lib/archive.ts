// 项目：学！ —— 完整备份归档
// 备份范围固定为 data.json 与 media / sources / annotations 三个目录。
// zip 用 store 模式：PDF、JPEG 本身已压缩，再压缩只是白耗 CPU。
import { closeSync, createReadStream, mkdirSync, openSync, writeSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Unzip, UnzipInflate, Zip, ZipPassThrough } from "fflate";

export interface ArchiveEntry {
  /** zip 内的相对路径，统一用 / 分隔 */
  name: string;
  /** 磁盘上的绝对路径 */
  path: string;
}

/** 需要打包的顶层文件与目录；backups 等目录不进备份 */
const PARTS = ["data.json", "media", "sources", "annotations"] as const;

/** 解包时只接受这些路径，防止恶意备份把文件写到目录外 */
function safeEntryName(name: string): string | null {
  if (name.includes("\0")) {
    return null;
  }
  if (name === "data.json") {
    return name;
  }
  if (!PARTS.some((part) => part !== "data.json" && name.startsWith(`${part}/`))) {
    return null;
  }
  const segments = name.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return name;
}

/** 递归收集目录下的文件 */
async function collect(dir: string, prefix: string, out: ArchiveEntry[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const absolute = join(dir, entry.name);
    const name = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await collect(absolute, name, out);
    } else if (entry.isFile()) {
      out.push({ name, path: absolute });
    }
  }
}

/** 列出 userData 里需要备份的文件；目录不存在时跳过 */
export async function listArchiveEntries(userData: string): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = [];
  for (const part of PARTS) {
    const absolute = join(userData, part);
    let info;
    try {
      info = await stat(absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw error;
    }
    if (info.isDirectory()) {
      await collect(absolute, part, entries);
    } else if (info.isFile()) {
      entries.push({ name: part, path: absolute });
    }
  }
  return entries;
}

/** 把文件列表写成 zip；逐块读取，内存占用只有单个分块 */
export async function writeArchive(target: string, entries: ArchiveEntry[]): Promise<void> {
  if (entries.length === 0) {
    throw new Error("没有可备份的数据");
  }
  const fd = openSync(target, "w");
  let failure: Error | null = null;
  let completed = false;
  try {
    const zip = new Zip((error, chunk, final) => {
      if (error) {
        failure = error;
        return;
      }
      if (chunk.length > 0) {
        writeSync(fd, chunk);
      }
      if (final) {
        completed = true;
      }
    });
    for (const entry of entries) {
      if (failure) {
        break;
      }
      const writer = new ZipPassThrough(entry.name);
      zip.add(writer);
      for await (const chunk of createReadStream(entry.path)) {
        writer.push(new Uint8Array(chunk as Buffer), false);
      }
      writer.push(new Uint8Array(0), true);
    }
    zip.end();
  } finally {
    closeSync(fd);
  }
  if (failure) {
    throw failure;
  }
  if (!completed) {
    throw new Error("备份打包未完成");
  }
}

/** 把 zip 解到空目录；返回成功写出的相对路径与被跳过的条目 */
export async function extractArchive(
  zipPath: string,
  root: string,
): Promise<{ files: string[]; skipped: string[] }> {
  await mkdir(root, { recursive: true });
  const files: string[] = [];
  const skipped: string[] = [];
  let failure: Error | null = null;

  const unzip = new Unzip((file) => {
    const rawName = file.name.replace(/\\/g, "/");
    const safe = rawName.endsWith("/") ? null : safeEntryName(rawName);
    if (!safe) {
      if (!rawName.endsWith("/")) {
        skipped.push(rawName);
      }
      file.ondata = () => {};
      file.start();
      return;
    }

    const target = join(root, ...safe.split("/"));
    let handle: number;
    try {
      mkdirSync(dirname(target), { recursive: true });
      handle = openSync(target, "w");
    } catch (error) {
      failure = error as Error;
      file.ondata = () => {};
      file.start();
      return;
    }

    let open = true;
    const close = (): void => {
      if (!open) {
        return;
      }
      open = false;
      try {
        closeSync(handle);
      } catch {
        // 关闭失败不影响已写入的内容
      }
    };

    file.ondata = (error, chunk, final) => {
      if (!open) {
        return;
      }
      if (error) {
        failure = error;
        close();
        return;
      }
      try {
        if (chunk.length > 0) {
          writeSync(handle, chunk);
        }
      } catch (caught) {
        failure = caught as Error;
        close();
        return;
      }
      if (final) {
        close();
      }
    };
    files.push(safe);
    file.start();
  });

  unzip.register(UnzipInflate);
  for await (const chunk of createReadStream(zipPath)) {
    unzip.push(new Uint8Array(chunk as Buffer), false);
  }
  unzip.push(new Uint8Array(0), true);
  if (failure) {
    throw failure;
  }
  return { files, skipped };
}
