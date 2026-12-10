// 从 ECDICT 的 ecdict.csv 裁剪考试词 + 高频常用词，生成 src/lib/word-dict.json
// 许可证：ECDICT 为 MIT，可随应用分发。
// 用法：node scripts/build-dict.mjs [ecdict.csv 路径]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const csvPath = process.argv[2] ?? join(process.env.TEMP ?? "/tmp", "ecdict.csv");
const outPath = join(here, "..", "src", "lib", "word-dict.json");
const fullPath = join(here, "..", "resources", "word-dict-full.txt");

/**
 * 简易 CSV 解析：ECDICT 的释义里既有逗号也有换行，必须按引号状态切分。
 * 支持字段内换行与两个双引号转义。
 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// 词库覆盖：四六级、考研、高考、托福、雅思、GRE
// 用户反馈 substantiate 这类词只有托雅/GRE 标签，只筛四六级+考研会漏
const TARGET_TAGS = new Set(["cet4", "cet6", "ky", "gk", "toefl", "ielts", "gre"]);
// 很多常用词没有任何考试标签（如 skylight、dishonor、megalith），再按词频补一批
// 取 BNC 与 COCA 排名中较小的非零值，阈值 50000 约收 5.8 万词
const COMMON_RANK = 50000;
// 只保留纯英文单词或带空格、连字符、撇号的短语，挡掉缩写与专有名词
const WORD_PATTERN = /^[a-z][a-z' -]{1,23}$/;
const CHINESE_PATTERN = /[\u4e00-\u9fa5]/;

/** 释义最多保留三行（三种词性），保留词性前缀，用分号连成一行 */
function formatTranslation(raw) {
  const lines = raw
    .split(/\\n|\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const senses = [];
  for (const line of lines) {
    // 中文释义里的半角逗号统一成中文逗号，并去掉逗号后的空格
    let text = line.replace(/,/g, "，").replace(/，\s+/g, "，");
    if (text.length > 40) {
      text = `${text.slice(0, 39)}…`;
    }
    senses.push(text);
    if (senses.length >= 3) {
      break;
    }
  }
  return senses.join("；");
}

/** pos 字段形如 n:52.17/v:47.83，取占比最高的词性 */
function primaryPos(raw) {
  const parts = raw
    .split("/")
    .map((part) => part.split(":")[0].trim())
    .filter(Boolean);
  return parts[0] ?? "";
}

/** ECDICT 的 pos 列大多为空，从释义/英文定义开头的词性标记推导 */
function normalizePos(raw) {
  const key = raw.toLowerCase();
  if (key === "n") {
    return "n";
  }
  if (key === "v" || key === "vt" || key === "vi") {
    return "v";
  }
  if (key === "a" || key === "adj") {
    return "adj";
  }
  if (key === "ad" || key === "adv") {
    return "adv";
  }
  if (key === "interj") {
    return "int";
  }
  if (["prep", "conj", "pron", "num", "art", "int", "aux", "abbr"].includes(key)) {
    return key;
  }
  return "";
}

/** 依次从中文释义、英文定义的第一行取词性 */
function detectPos(...texts) {
  for (const text of texts) {
    const firstLine = (text ?? "").split(/\\n|\r?\n/)[0] ?? "";
    const match = /^\s*([a-z]+)\.\s/i.exec(firstLine);
    if (match) {
      const pos = normalizePos(match[1]);
      if (pos) {
        return pos;
      }
    }
  }
  return "";
}

console.log(`读取 ${csvPath}`);
const text = readFileSync(csvPath, "utf8").replace(/^\uFEFF/, "");
const rows = parseCsv(text);
const header = rows[0];
const column = Object.fromEntries(header.map((name, index) => [name, index]));
for (const required of ["word", "phonetic", "translation", "pos", "tag", "bnc", "frq"]) {
  if (!(required in column)) {
    throw new Error(`CSV 缺少字段：${required}`);
  }
}

const byWord = new Map();
// 全量词条只用于查找拼写变体，不参与最终输出
const allEntries = new Map();
const tagCounts = Object.fromEntries([...TARGET_TAGS].map((tag) => [tag, 0]));

for (let index = 1; index < rows.length; index += 1) {
  const row = rows[index];
  if (row.length <= column.tag) {
    continue;
  }
  const word = row[column.word].trim().toLowerCase();
  if (!WORD_PATTERN.test(word)) {
    continue;
  }
  const translation = formatTranslation(row[column.translation] ?? "");
  if (!translation || !CHINESE_PATTERN.test(translation)) {
    continue;
  }
  const entry = {
    word,
    phonetic: row[column.phonetic].trim(),
    translation,
    pos:
      normalizePos(primaryPos(row[column.pos] ?? "")) ||
      detectPos(row[column.translation], row[column.definition]),
    freq: Number(row[column.frq]) || 0,
  };
  // 同一个词出现多次时，优先保留有音标的版本
  const existingAll = allEntries.get(word);
  if (!existingAll || (!existingAll.phonetic && entry.phonetic)) {
    allEntries.set(word, entry);
  }

  const tags = row[column.tag].trim().split(/\s+/);
  const hit = tags.filter((tag) => TARGET_TAGS.has(tag));
  // 没有考试标签时，用词频兜底；两个排名取较小的非零值
  const ranks = [Number(row[column.bnc]) || 0, Number(row[column.frq]) || 0].filter(
    (rank) => rank > 0,
  );
  const rank = ranks.length > 0 ? Math.min(...ranks) : 0;
  const common = rank > 0 && rank <= COMMON_RANK;
  if (hit.length === 0 && !common) {
    continue;
  }
  for (const tag of hit) {
    tagCounts[tag] += 1;
  }
  const existing = byWord.get(word);
  if (!existing || (!existing.phonetic && entry.phonetic)) {
    byWord.set(word, entry);
  }
}

// ---- 英式 / 美式拼写变体 ----

/** 取释义里的汉字集合，用来判断两个词是不是同一个意思 */
function chineseChars(text) {
  return new Set([...text].filter((char) => CHINESE_PATTERN.test(char)));
}

/** 至少共享两个汉字；释义短的词共享一个即可 */
function similarMeaning(left, right) {
  const a = chineseChars(left);
  const b = chineseChars(right);
  let overlap = 0;
  for (const char of a) {
    if (b.has(char)) {
      overlap += 1;
    }
  }
  return overlap >= Math.min(2, a.size, b.size);
}

// 不规则但常见的英美拼写对，前者美式、后者英式
const EXTRA_PAIRS = [
  ["gray", "grey"],
  ["ax", "axe"],
  ["plow", "plough"],
  ["skeptic", "sceptic"],
  ["maneuver", "manoeuvre"],
  ["aluminum", "aluminium"],
  ["pediatric", "paediatric"],
  ["mold", "mould"],
  ["smolder", "smoulder"],
  ["molt", "moult"],
  ["tire", "tyre"],
  ["curb", "kerb"],
  ["draft", "draught"],
  ["story", "storey"],
  ["pajamas", "pyjamas"],
  ["donut", "doughnut"],
  ["cozy", "cosy"],
  ["mom", "mum"],
];

// 双写 l 的变形：traveled / travelled 等；第三项是候选词的拼写风格
const DOUBLE_L = [
  ["eled", "elled", "uk"],
  ["elled", "eled", "us"],
  ["eling", "elling", "uk"],
  ["elling", "eling", "us"],
  ["eler", "eller", "uk"],
  ["eller", "eler", "us"],
  ["elers", "ellers", "uk"],
  ["ellers", "elers", "us"],
];

/** 生成候选拼写变体；style 表示候选词本身是英式还是美式 */
function variantCandidates(word) {
  const out = [];
  const add = (candidate, style) => {
    if (candidate && candidate !== word) {
      out.push({ word: candidate, style });
    }
  };

  if (word.endsWith("or")) add(`${word.slice(0, -2)}our`, "uk");
  if (word.endsWith("our")) add(`${word.slice(0, -3)}or`, "us");
  if (word.endsWith("ize")) add(`${word.slice(0, -3)}ise`, "uk");
  if (word.endsWith("ise")) add(`${word.slice(0, -3)}ize`, "us");
  if (word.endsWith("yze")) add(`${word.slice(0, -3)}yse`, "uk");
  if (word.endsWith("yse")) add(`${word.slice(0, -3)}yze`, "us");
  if (word.endsWith("ense")) add(`${word.slice(0, -4)}ence`, "uk");
  if (word.endsWith("ence")) add(`${word.slice(0, -4)}ense`, "us");
  if (word.endsWith("er")) add(`${word.slice(0, -2)}re`, "uk");
  if (word.endsWith("re")) add(`${word.slice(0, -2)}er`, "us");
  if (word.endsWith("og")) add(`${word}ue`, "uk");
  if (word.endsWith("ogue")) add(word.slice(0, -2), "us");
  if (word === "program") add("programme", "uk");
  if (word === "programme") add("program", "us");

  for (const [from, to, style] of DOUBLE_L) {
    if (word.endsWith(from)) {
      add(`${word.slice(0, -from.length)}${to}`, style);
    }
  }

  for (const [us, uk] of EXTRA_PAIRS) {
    if (word === us) add(uk, "uk");
    if (word === uk) add(us, "us");
  }
  return out;
}

let variantCount = 0;
for (const entry of [...byWord.values()]) {
  if (entry.variant) {
    continue;
  }
  for (const candidate of variantCandidates(entry.word)) {
    const target = allEntries.get(candidate.word);
    if (!target || !similarMeaning(entry.translation, target.translation)) {
      continue;
    }
    // 变体可能因为没标签、词频不够而没进主词库，这里补进来
    if (!byWord.has(target.word)) {
      byWord.set(target.word, target);
    }
    entry.variant = {
      word: target.word,
      label: candidate.style === "uk" ? "英式写法" : "美式写法",
    };
    if (!target.variant) {
      target.variant = {
        word: entry.word,
        label: candidate.style === "uk" ? "美式写法" : "英式写法",
      };
    }
    variantCount += 1;
    break;
  }
}

const words = [...byWord.values()].sort((left, right) => left.word.localeCompare(right.word));
writeFileSync(outPath, `${JSON.stringify(words)}\n`, "utf8");

// 全量词库：所有带中文释义的词，TAB 分隔、按 ASCII 升序，供主进程二分查找
mkdirSync(dirname(fullPath), { recursive: true });
const fullEntries = [...allEntries.values()].sort((left, right) =>
  left.word < right.word ? -1 : left.word > right.word ? 1 : 0,
);
const fullText = `${fullEntries
  .map((entry) => [entry.word, entry.phonetic, entry.translation, entry.pos, entry.freq].join("\t"))
  .join("\n")}\n`;
writeFileSync(fullPath, fullText, "utf8");

const bytes = Buffer.byteLength(JSON.stringify(words));
console.log(`标签命中：${JSON.stringify(tagCounts)}`);
console.log(`核心词库 ${words.length} 词，${(bytes / 1024).toFixed(0)} KB`);
console.log(`全量词库 ${fullEntries.length} 词，${(Buffer.byteLength(fullText) / 1024 / 1024).toFixed(1)} MB`);
console.log(`已写入 ${outPath}`);
console.log(`已写入 ${fullPath}`);
