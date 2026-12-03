import test from "node:test";
import assert from "node:assert/strict";
import { library, merge, objects } from "../shared/library.mjs";
import { Store } from "../server/store.mjs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
test("offline addition survives concurrent reorder, duplicate import and repeated sync", () => {
  const op = (id, clock, kind, key, value) => ({ id, clock, kind, key, value });
  const base = [
    op("1", 1, "track", "a", {}),
    op("2", 2, "track", "b", {}),
    op("3", 3, "list", "p", "Mix"),
    op("4", 4, "add", "p", "a"),
    op("5", 5, "add", "p", "b"),
  ];
  const win = [...base, op("w", 6, "order", "p", ["b", "a"])],
    phone = [
      ...base,
      op("t", 6, "track", "c", {}),
      op("u", 7, "add", "p", "c"),
      op("v", 8, "track", "a", {}),
    ];
  const log = merge(win, phone);
  assert.deepEqual(log, merge(phone, win, log));
  const db = library(log);
  assert.equal(db.tracks.size, 3);
  assert.deepEqual(db.lists.get("p").ids, ["b", "a", "c"]);
  const remove = op("r", 9, "remove", "p", "a");
  assert.ok(library([...log, remove]).tracks.has("a"));
  assert.ok(
    !library([...log, op("z", 10, "delete", "a", null)]).tracks.has("a"),
  );
});
test("transfer resumes from persisted offset and rejects damaged bytes before publication", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "mki-test-"));
  try {
    const bytes = Buffer.from("verified audio"),
      id = createHash("sha256").update(bytes).digest("hex");
    let store = new Store(tmp);
    await store.init();
    const put = (offset, b) =>
      store.call("write", {
        id,
        offset,
        size: bytes.length,
        data: b.toString("base64"),
      });
    await put(0, bytes.subarray(0, 3));
    store = new Store(tmp);
    assert.deepEqual(await store.call("inventory"), []);
    assert.equal((await store.call("offset", { id })).offset, 3);
    await assert.rejects(put(3, Buffer.alloc(bytes.length - 3)));
    assert.deepEqual(await store.call("inventory"), []);
    await put(0, bytes);
    await put(0, bytes);
    assert.deepEqual(await store.call("inventory"), [id]);
    assert.equal(
      await store.call("read", { id, offset: 0 }),
      bytes.toString("base64"),
    );
    await assert.rejects(store.call("read", { id, offset: -1 }));
    await assert.rejects(store.call("merge", { ops: [null] }));
    const orphanBytes = Buffer.from("orphan partial");
    const orphanId = createHash("sha256").update(orphanBytes).digest("hex");
    await writeFile(
      path.join(tmp, "objects", orphanId + ".part"),
      Buffer.alloc(orphanBytes.length + 10),
    );
    await assert.rejects(
      store.call("write", {
        id: orphanId,
        offset: 0,
        size: orphanBytes.length,
        data: orphanBytes.toString("base64"),
      }),
    );
    assert.equal((await store.call("offset", { id: orphanId })).offset, 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
test("objects collects audio, covers and thumbnails and merge uses deterministic order", () => {
  const ops = merge([
    {
      id: "B",
      clock: 1,
      kind: "track",
      key: "t1",
      value: {
        size: 100,
        cover: "c1",
        coverSize: 20,
        thumbnail: "th1",
        thumbnailSize: 5,
      },
    },
    { id: "a", clock: 1, kind: "track", key: "t2", value: { size: 200 } },
  ]);
  assert.deepEqual(
    ops.map((o) => o.id),
    ["B", "a"],
  );
  const map = objects(library(ops).tracks);
  assert.equal(map.get("t1"), 100);
  assert.equal(map.get("c1"), 20);
  assert.equal(map.get("th1"), 5);
  assert.equal(map.get("t2"), 200);
});
