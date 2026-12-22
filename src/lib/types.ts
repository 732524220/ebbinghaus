// 项目：艾宾浩斯 —— 领域类型定义
// 只放数据形状，不放逻辑；界面层、存储层、调度层共用这一份定义。

/** 复习时的三级评价：记得 / 模糊 / 忘了 */
export type Grade = "remembered" | "fuzzy" | "forgotten";

/** 可以撤销的复习操作：评价、明天再来、暂停 */
export type UndoKind = "review" | "postpone" | "suspend";

/** 一次复习记录，用于回溯和以后升级算法 */
export interface ReviewRecord {
  /** 复习发生时间（ISO 字符串） */
  at: string;
  /** 当时的评价 */
  grade: Grade;
  /** 评价后算出的新间隔（天），便于事后核对 */
  intervalDays: number;
}

/** 一个知识点条目，是复习的最小调度单位 */
export interface Item {
  /** 唯一标识 */
  id: string;
  /** 问题或内容；单行录入时它就是全部内容 */
  question: string;
  /** 答案，可为空字符串；为空时复习只显示内容 */
  answer: string;
  /** 所属分类，由录入时的「分类：」行指定，默认「未分类」 */
  category: string;
  /** 创建时间（ISO 字符串） */
  createdAt: string;
  /** 下次到期日期，本地日期键 YYYY-MM-DD */
  dueDate: string;
  /** 当前复习间隔（天） */
  intervalDays: number;
  /** 难度系数，越大说明越容易，间隔增长越快 */
  ease: number;
  /** 连续成功复习次数，用于判断是否该跳到 6 天 */
  reps: number;
  /** 累计遗忘次数 */
  lapses: number;
  /** 复习历史，按时间先后追加 */
  history: ReviewRecord[];

  /** 条目类型：普通知识点 text、单词 word、挖空 cloze */
  kind?: "text" | "word" | "cloze";
  /** 单词音标，只有单词条目才有 */
  phonetic?: string;
  /** 标签，可多选；层级用斜杠表达，如「医学/解剖」 */
  tags?: string[];
  /** 卡片笔记：口诀、易错点、补充说明，不参与出题 */
  note?: string;
  /** 暂停后不再进入到期队列，直到手动恢复 */
  suspended?: boolean;

  // 以下字段只有从讲义生成的条目才有
  /** 来源讲义 id */
  sourceId?: string;
  /** 对应的小标题 id */
  headingId?: string;
  /** 起始页码（从 1 开始） */
  page?: number;
  /** 页图在 userData 下的相对路径，如 media/xxx.jpg */
  pageImage?: string;
}

/** 一份导入过的讲义 */
export interface Source {
  id: string;
  /** 原始文件名 */
  fileName: string;
  /** 拷贝到 userData 下的相对路径，如 sources/xxx.pdf */
  filePath: string;
  /** 总页数；docx 没有固定页数，固定为 0 */
  pageCount: number;
  /** 导入时间（ISO 字符串） */
  importedAt: string;
  /** 文件类型；旧数据没有该字段，按 pdf 处理。md 由扫描版 PDF 经 MinerU 转换而来 */
  kind?: "pdf" | "docx" | "md";
}

/** 讲义里的一个标题（大标题或小标题） */
export interface Heading {
  id: string;
  sourceId: string;
  /** 1 = 大标题（章），2 = 小标题（节） */
  level: 1 | 2;
  /** 规范化后的标题，如「二、函数的基本性质」「3.单调性」 */
  title: string;
  /** 所属大标题；本身是大标题时等于 title */
  chapter: string;
  /** 完整路径「大标题 > 小标题」，用于唯一定位 */
  path: string;
  /** 起始页码（从 1 开始） */
  page: number;
  /** 解析结果中的行下标，重新划分正文时需要 */
  lineIndex: number;
  /** 小标题冒号后同一行的正文；大标题为空 */
  inline: string;
  /** 该标题下的正文（到下一个标题为止） */
  content: string;
}

/** 界面提交给主进程的标题草稿；id 为空表示新建 */
export interface HeadingDraft extends Omit<Heading, "id" | "sourceId"> {
  id?: string;
}

/** 词库中的一个单词，字段都做了裁剪，只保留出题需要的部分 */
export interface WordEntry {
  /** 英文单词，小写 */
  word: string;
  /** 音标，可能为空字符串 */
  phonetic: string;
  /** 中文释义，已压成一行 */
  translation: string;
  /** 主词性：n / v / adj / adv / prep 等，可能为空 */
  pos: string;
  /** COCA 词频排名，数字越小越常用；0 表示未知 */
  freq: number;
  /** 另一种拼写（英式/美式），用于录入时提示切换 */
  variant?: {
    word: string;
    /** 「英式写法」或「美式写法」，描述 variant.word 的拼写风格 */
    label: string;
  };
}

/** 落盘文件的整体结构，version 用于以后做数据迁移 */
export interface StoreData {
  version: 4;
  items: Item[];
  /** 用户显式创建过的分类，包含暂时没有条目的空分类 */
  categories: string[];
  /** 导入过的讲义 */
  sources: Source[];
  /** 讲义识别出的标题 */
  headings: Heading[];
}
