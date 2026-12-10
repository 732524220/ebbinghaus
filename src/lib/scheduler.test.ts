// 项目：艾宾浩斯 —— 调度算法测试
// 覆盖三级评价的关键分支、边界值（ease 下限、间隔上限）和到期队列排序。

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyReview,
  createItem,
  addDaysToKey,
  dueItems,
  countDue,
  upcomingSummary,
  MAX_INTERVAL_DAYS,
  MIN_EASE,
} from "./scheduler.ts";

// 固定一个本地时间，保证测试结果不受运行时刻影响
const NOW = new Date(2026, 11, 7, 21, 30);

test("新条目明天到期，间隔 1 天", () => {
  const item = createItem({
    question: "TCP 三次握手的目的",
    answer: "确认双方的收发能力",
    now: NOW,
    id: "t1",
  });
  assert.equal(item.dueDate, "2026-12-08");
  assert.equal(item.intervalDays, 1);
  assert.equal(item.ease, 2.5);
  assert.equal(item.reps, 0);
  assert.equal(item.lapses, 0);
  assert.equal(item.history.length, 0);
});

test("内容和答案都为空时报错", () => {
  assert.throws(() => createItem({ question: "   ", answer: "", now: NOW }), /不能为空/);
});

test("记得：第一次成功复习跳到 6 天", () => {
  const item = createItem({ question: "q", now: NOW });
  const reviewed = applyReview(item, "remembered", NOW);
  assert.equal(reviewed.intervalDays, 6);
  assert.equal(reviewed.reps, 1);
  assert.equal(reviewed.ease, 2.5);
  assert.equal(reviewed.dueDate, addDaysToKey("2026-12-07", 6));
  assert.equal(reviewed.history.length, 1);
  assert.equal(reviewed.history[0].grade, "remembered");
});

test("记得：第二次按 ease 增长", () => {
  let item = createItem({ question: "q", now: NOW });
  item = applyReview(item, "remembered", NOW);
  item = applyReview(item, "remembered", NOW);
  // 6 × 2.5 = 15
  assert.equal(item.intervalDays, 15);
  assert.equal(item.reps, 2);
});

test("模糊：间隔小幅延长，难度系数下降", () => {
  let item = createItem({ question: "q", now: NOW });
  item = applyReview(item, "remembered", NOW);
  const fuzzy = applyReview(item, "fuzzy", NOW);
  // 6 × 1.2 = 7.2，四舍五入为 7
  assert.equal(fuzzy.intervalDays, 7);
  assert.ok(Math.abs(fuzzy.ease - 2.35) < 1e-9);
  assert.equal(fuzzy.reps, 1);
});

test("忘了：间隔重置为 1 天，遗忘次数加一", () => {
  let item = createItem({ question: "q", now: NOW });
  item = applyReview(item, "remembered", NOW);
  const forgotten = applyReview(item, "forgotten", NOW);
  assert.equal(forgotten.intervalDays, 1);
  assert.equal(forgotten.dueDate, "2026-12-08");
  assert.equal(forgotten.lapses, 1);
  assert.equal(forgotten.reps, 0);
  assert.ok(Math.abs(forgotten.ease - 2.3) < 1e-9);
});

test("反复遗忘时难度系数不低于 1.3", () => {
  let item = createItem({ question: "q", now: NOW });
  for (let index = 0; index < 10; index += 1) {
    item = applyReview(item, "forgotten", NOW);
  }
  assert.equal(item.ease, MIN_EASE);
  assert.equal(item.lapses, 10);
});

test("间隔不会超过上限 365 天", () => {
  const base = createItem({ question: "q", now: NOW });
  const longItem = { ...base, intervalDays: 300, reps: 5 };
  const reviewed = applyReview(longItem, "remembered", NOW);
  assert.equal(reviewed.intervalDays, MAX_INTERVAL_DAYS);
});

test("到期队列包含逾期项，并按到期日排序", () => {
  const base = createItem({ question: "a", now: NOW, id: "a" });
  const items = [
    { ...base, id: "later", dueDate: "2026-12-09" },
    { ...base, id: "overdue", dueDate: "2026-12-01" },
    { ...base, id: "today", dueDate: "2026-12-07" },
  ];
  const due = dueItems(items, NOW);
  assert.deepEqual(
    due.map((item) => item.id),
    ["overdue", "today"],
  );
  assert.equal(countDue(items, NOW), 2);
});

test("补录昨天：到期日从学习日期起算", () => {
  const item = createItem({ question: "昨天学的内容", learnedOn: "2026-12-06", now: NOW });
  assert.equal(item.dueDate, "2026-12-07");
  // 学习时间固定落在当天 20:00，避免时区换算挪动日期
  assert.equal(item.createdAt, new Date(2026, 11, 6, 20, 0).toISOString());
});

test("补录日期不能晚于今天", () => {
  assert.throws(
    () => createItem({ question: "q", learnedOn: "2026-12-08", now: NOW }),
    /不能晚于今天/,
  );
});

test("补录日期不存在时报错", () => {
  assert.throws(
    () => createItem({ question: "q", learnedOn: "2026-02-30", now: NOW }),
    /不存在/,
  );
});

test("暂停的条目不计入今日到期和未来预测", () => {
  const active = { ...createItem({ question: "active", now: NOW }), dueDate: "2026-12-07" };
  const paused = { ...active, suspended: true };
  assert.equal(dueItems([active, paused], NOW).length, 1);
  assert.equal(countDue([active, paused], NOW), 1);
  // 未来预测也跳过暂停条目
  const future = { ...createItem({ question: "future", now: NOW }), dueDate: "2026-12-09" };
  const futurePaused = { ...future, suspended: true };
  const upcoming = upcomingSummary([future, futurePaused], 7, NOW);
  assert.equal(upcoming[1].count, 1);
});

test("未来 7 天预测：不含今天和逾期，包含第 7 天", () => {
  const item = (id: string, dueDate: string) => ({ ...createItem({ question: id, now: NOW }), id, dueDate });
  const items = [
    item("overdue", "2026-12-06"),
    item("today", "2026-12-07"),
    item("tomorrow", "2026-12-08"),
    item("tomorrow-2", "2026-12-08"),
    item("day7", "2026-12-14"),
    item("day8", "2026-12-15"),
  ];
  const upcoming = upcomingSummary(items, 7, NOW);
  assert.equal(upcoming.length, 7);
  assert.equal(upcoming[0].date, "2026-12-08");
  assert.equal(upcoming[0].count, 2);
  assert.equal(upcoming[0].weekday, 2); // 2026-12-08 是周二
  assert.equal(upcoming[6].date, "2026-12-14");
  assert.equal(upcoming[6].count, 1);
  // 今天和逾期都不重复计入
  assert.equal(
    upcoming.reduce((sum, day) => sum + day.count, 0),
    3,
  );
});
