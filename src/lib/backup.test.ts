// 每日备份纯函数的单测

import assert from "node:assert/strict";
import test from "node:test";
import { backupDateKey, backupName, backupsToPrune } from "./backup.ts";
import {
  annotationsBackupDateKey,
  annotationsBackupName,
  annotationsBackupsToPrune,
} from "./backup.ts";

test("备份文件名带日期", () => {
  assert.equal(backupName("2026-12-09"), "data-2026-12-09.json");
});

test("只识别本程序生成的备份", () => {
  assert.equal(backupDateKey("data-2026-12-09.json"), "2026-12-09");
  assert.equal(backupDateKey("data.json"), null);
  assert.equal(backupDateKey("data-2026-12-09.json.tmp"), null);
  assert.equal(backupDateKey("notes.txt"), null);
});

test("保留最近 7 份，删除更早的备份", () => {
  const names = [
    "data-2026-12-01.json",
    "data-2026-12-08.json",
    "data.json",
    "data-2026-12-03.json",
    "data-2026-12-09.json",
    "data-2026-12-02.json",
    "data-2026-12-07.json",
    "data-2026-12-06.json",
    "data-2026-12-05.json",
    "data-2026-12-04.json",
  ];
  // 12-01 ~ 12-09 共 9 份，保留 12-03 及之后的 7 份
  assert.deepEqual(backupsToPrune(names, 7), ["data-2026-12-02.json", "data-2026-12-01.json"]);
});

test("备份不足保留数量时不删除", () => {
  assert.deepEqual(backupsToPrune(["data-2026-12-09.json", "data.json"], 7), []);
});

test("标注目录备份按日期命名与识别", () => {
  assert.equal(annotationsBackupName("2026-12-09"), "annotations-2026-12-09");
  assert.equal(annotationsBackupDateKey("annotations-2026-12-09"), "2026-12-09");
  assert.equal(annotationsBackupDateKey("annotations"), null);
  assert.equal(annotationsBackupDateKey("data-2026-12-09.json"), null);
});

test("标注目录备份只清理超期的，不动 data 备份", () => {
  const names = [
    "annotations-2026-12-01",
    "annotations-2026-12-08",
    "data-2026-12-01.json",
    "annotations-2026-12-09",
  ];
  assert.deepEqual(annotationsBackupsToPrune(names, 7), []);
  assert.deepEqual(annotationsBackupsToPrune(names, 2), ["annotations-2026-12-01"]);
});
