import * as fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { merge, library } from "../shared/library.mjs";
export const validHash = (id) => /^[0-9a-f]{64}$/.test(id);
export class Store {
  constructor(dir) {
    this.dir = dir;
    this.tail = Promise.resolve();
  }
  async init() {
    await fs.mkdir(path.join(this.dir, "objects"), { recursive: true });
  }
  file(id) {
    if (!validHash(id)) throw Error("Invalid content ID");
    return path.join(this.dir, "objects", id);
  }
  async events() {
    if (this.cache) return this.cache;
    try {
      return (this.cache = JSON.parse(
        await fs.readFile(path.join(this.dir, "events.json"), "utf8"),
      ));
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  }
  serial(fn) {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => {});
    return result;
  }
  async size(file) {
    try {
      return (await fs.stat(file)).size;
    } catch (e) {
      if (e.code === "ENOENT") return -1;
      throw e;
    }
  }
  async call(method, a = {}) {
    if (method === "events") return this.events();
    if (method === "merge")
      return this.serial(async () => {
        if (
          !Array.isArray(a.ops) ||
          a.ops.some(
            (op) =>
              !op ||
              typeof op !== "object" ||
              typeof op.id !== "string" ||
              !Number.isSafeInteger(op.clock),
          )
        )
          throw Error("Invalid library update");
        const old = await this.events(),
          next = merge(old, a.ops);
        if (next.length !== old.length) {
          const dest = path.join(this.dir, "events.json");
          await fs.writeFile(dest + ".new", JSON.stringify(next));
          await fs.rename(dest + ".new", dest);
          this.cache = next;
          const previous = new Set(old.map((op) => op.id));
          const removed = a.ops.filter(
            (op) => op.kind === "delete" && !previous.has(op.id),
          );
          if (removed.length) {
            const live = library(next).tracks;
            for (const { key } of removed)
              if (validHash(key) && !live.has(key)) {
                await fs.rm(this.file(key), { force: true });
                await fs.rm(this.file(key) + ".part", { force: true });
              }
          }
        }
        return next;
      });
    if (method === "inventory")
      return (await fs.readdir(path.join(this.dir, "objects"))).filter(
        validHash,
      );
    const file = this.file(a.id);
    if (method === "offset")
      return {
        complete: (await this.size(file)) >= 0,
        offset: Math.max(0, await this.size(file + ".part")),
      };
    if (method === "read") {
      if (!Number.isSafeInteger(a.offset) || a.offset < 0)
        throw Error("Invalid read offset");
      const h = await fs.open(file);
      try {
        const buf = Buffer.alloc(262144);
        const { bytesRead } = await h.read(buf, 0, buf.length, a.offset);
        return buf.subarray(0, bytesRead).toString("base64");
      } finally {
        await h.close();
      }
    }
    if (method === "write")
      return this.serial(async () => {
        if ((await this.size(file)) >= 0) return true;
        if (typeof a.data !== "string") throw Error("Invalid transfer payload");
        const part = file + ".part",
          offset = Math.max(0, await this.size(part)),
          bytes = Buffer.from(a.data, "base64");
        if (Number.isSafeInteger(a.size) && offset > a.size) {
          await fs.rm(part, { force: true });
          throw Error("Transfer offset changed");
        }
        if (
          a.offset !== offset ||
          !Number.isSafeInteger(a.size) ||
          a.size < 0 ||
          bytes.length > 262144 ||
          offset + bytes.length > a.size
        )
          throw Error("Transfer offset changed");
        await fs.appendFile(part, bytes);
        if (offset + bytes.length === a.size) {
          const hash = createHash("sha256");
          for await (const b of createReadStream(part)) hash.update(b);
          if (hash.digest("hex") !== a.id) {
            await fs.unlink(part);
            throw Error("File verification failed");
          }
          await fs.rename(part, file);
        }
        return true;
      });
    throw Error("Unknown method");
  }
}
