// 每日自动备份的命名规则与保留策略（纯函数，方便单测）

/** 某一天的备份文件名 */
export function backupName(dateKey: string): string {
  return `data-${dateKey}.json`;
}

/** 从备份文件名解析日期；不是本程序生成的返回 null */
export function backupDateKey(name: string): string | null {
  const match = /^data-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
  return match ? match[1] : null;
}

/** 标注目录的备份名（目录，不是文件） */
export function annotationsBackupName(dateKey: string): string {
  return `annotations-${dateKey}`;
}

/** 从标注备份目录名解析日期；不是本程序生成的返回 null */
export function annotationsBackupDateKey(name: string): string | null {
  const match = /^annotations-(\d{4}-\d{2}-\d{2})$/.exec(name);
  return match ? match[1] : null;
}

/** 按日期从新到旧保留最近 keep 份，返回需要删除的旧备份文件名 */
export function backupsToPrune(names: string[], keep: number): string[] {
  return pruneDated(names, keep, backupDateKey);
}

/** 标注目录备份的清理，规则与 data.json 备份一致 */
export function annotationsBackupsToPrune(names: string[], keep: number): string[] {
  return pruneDated(names, keep, annotationsBackupDateKey);
}

function pruneDated(
  names: string[],
  keep: number,
  dateOf: (name: string) => string | null,
): string[] {
  const dated = names
    .map((name) => ({ name, date: dateOf(name) }))
    .filter((entry): entry is { name: string; date: string } => entry.date !== null)
    .sort((a, b) => b.date.localeCompare(a.date));
  return dated.slice(Math.max(0, keep)).map((entry) => entry.name);
}
