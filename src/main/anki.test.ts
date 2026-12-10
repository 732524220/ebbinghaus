// .apkg 解析的集成测试：用 sql.js 现造一个最小 Anki 库，再压缩成 zip 交给解析器

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { zipSync } from "fflate";
import initSqlJs from "sql.js";
import { parseAnkiApkg } from "./anki.ts";

const require = createRequire(import.meta.url);

async function makeCollection(options: { decksTable: boolean }): Promise<Uint8Array> {
  const SQL = await initSqlJs({
    wasmBinary: new Uint8Array(
      readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")),
    ).buffer,
  });
  const db = new SQL.Database();
  try {
    db.run("CREATE TABLE col (id integer primary key, decks text)");
    db.run(
      "CREATE TABLE notes (id integer primary key, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld integer, csum integer, flags integer, data text)",
    );
    db.run("CREATE TABLE cards (id integer primary key, nid integer, did integer, ord integer)");
    const decks = {
      "1": { id: 1, name: "Deck A" },
      "2": { id: 2, name: "Deck B" },
    };
    if (options.decksTable) {
      db.run("CREATE TABLE decks (id integer primary key, name text)");
      db.run("INSERT INTO decks (id, name) VALUES (1, 'Deck A'), (2, 'Deck B')");
      db.run("INSERT INTO col (id, decks) VALUES (1, '{}')");
    } else {
      db.run("INSERT INTO col (id, decks) VALUES (1, ?)", [JSON.stringify(decks)]);
    }

    db.run(
      "INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, 1, 0, 0, ?, ?, 0, 0, 0, '')",
      [1, "g1", "tag1 tag2", "What is X?\x1fAnswer <b>bold</b>"],
    );
    db.run(
      "INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, 2, 0, 0, ?, ?, 0, 0, 0, '')",
      [2, "g2", "", "Cell is {{c1::unit::hint}}"],
    );
    db.run(
      "INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, 1, 0, 0, ?, ?, 0, 0, 0, '')",
      [3, "g3", "图片", "Q2\x1f<img src=\"a.jpg\"><br>line2"],
    );
    db.run("INSERT INTO cards (id, nid, did, ord) VALUES (1, 1, 1, 0)");
    db.run("INSERT INTO cards (id, nid, did, ord) VALUES (2, 2, 2, 0)");
    db.run("INSERT INTO cards (id, nid, did, ord) VALUES (3, 3, 1, 0)");
    return db.export();
  } finally {
    db.close();
  }
}

function pack(name: string, data: Uint8Array): Uint8Array {
  return zipSync({ [name]: data });
}

test("解析旧版 collection.anki21 的文字、标签与牌组", async () => {
  const result = await parseAnkiApkg(pack("collection.anki21", await makeCollection({ decksTable: false })));
  assert.equal(result.total, 3);
  assert.equal(result.rows.length, 3);

  const [basic, cloze, image] = result.rows;
  assert.equal(basic.category, "Deck A");
  assert.equal(basic.question, "What is X?");
  assert.equal(basic.answer, "Answer bold");
  assert.deepEqual(basic.tags, ["tag1", "tag2"]);

  assert.equal(cloze.type, "cloze");
  assert.equal(cloze.category, "Deck B");
  assert.equal(cloze.question, "Cell is {{c1::unit}}");
  assert.equal(cloze.answer, "");

  assert.equal(image.answer, "[图片]\nline2");
});

test("兼容 collection.anki2 与新版 decks 表", async () => {
  const result = await parseAnkiApkg(pack("collection.anki2", await makeCollection({ decksTable: true })));
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[0].category, "Deck A");
  assert.equal(result.rows[1].category, "Deck B");
});

test("解析 zstd 压缩的 collection.anki21b", async () => {
  if (typeof zstdCompressSync !== "function") {
    return;
  }
  const collection = await makeCollection({ decksTable: false });
  const result = await parseAnkiApkg(pack("collection.anki21b", zstdCompressSync(collection)));
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[0].question, "What is X?");
});

test("不是牌组文件时给出可读错误", async () => {
  await assert.rejects(() => parseAnkiApkg(zipSync({ "readme.txt": new Uint8Array([1, 2, 3]) })));
  await assert.rejects(() => parseAnkiApkg(new Uint8Array([1, 2, 3])));
});
