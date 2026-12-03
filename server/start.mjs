import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import * as fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { randomBytes, X509Certificate } from "node:crypto";
import { fileURLToPath } from "node:url";
import selfsigned from "selfsigned";
import QRCode from "qrcode";
import { Bonjour } from "bonjour-service";
import { Store } from "./store.mjs";
import { parseSpotifyPlaylistId } from "../shared/spotify.mjs";
const root = fileURLToPath(new URL("../web/", import.meta.url));
const dir =
  process.env.MKI_DATA ||
  path.join(process.env.LOCALAPPDATA || os.homedir(), "mk-i");
const store = new Store(dir);
await store.init();
const port = Number(process.env.PORT || 43170),
  syncPort = Number(process.env.MKI_SYNC_PORT || 43171);
const identity = path.join(dir, "identity.json");
let keys;
try {
  keys = JSON.parse(await fs.readFile(identity, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
  const pem = await selfsigned.generate(
    [{ name: "commonName", value: "mk-i" }],
    {
      algorithm: "sha256",
      notAfterDate: new Date(Date.now() + 10 * 365 * 86400000),
    },
  );
  keys = {
    key: pem.private,
    cert: pem.cert,
    token: randomBytes(32).toString("hex"),
  };
  await fs.writeFile(identity, JSON.stringify(keys), {
    mode: 0o600,
    flag: "wx",
  });
}
const pin = new X509Certificate(keys.cert).fingerprint256
  .replaceAll(":", "")
  .toLowerCase();
let lastSeen = 0,
  activity = "";
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
async function fetchSpotifyPlaylist(url, clientId, clientSecret) {
  const id = parseSpotifyPlaylistId(url);
  if (!id) throw Error("Enter a valid Spotify playlist link or URI.");
  const cid = String(clientId || process.env.SPOTIFY_CLIENT_ID || "").trim(),
    csec = String(
      clientSecret || process.env.SPOTIFY_CLIENT_SECRET || "",
    ).trim();
  if (!cid || !csec)
    throw Error(
      "Add Spotify API Client ID & Secret (or import an Exportify CSV / JSON tracklist offline).",
    );
  const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization:
        "Basic " + Buffer.from(cid + ":" + csec).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!tokenRes.ok)
    throw Error(
      "Spotify authentication failed. Check your Client ID & Secret.",
    );
  const { access_token: token } = await tokenRes.json();
  let next = `https://api.spotify.com/v1/playlists/${id}?fields=name,tracks(items(track(name,artists(name),album(name))),next)`,
    name = "Spotify Playlist",
    first = true;
  const tracks = [];
  while (next) {
    const r = await fetch(next, {
      headers: { Authorization: "Bearer " + token },
    });
    if (!r.ok)
      throw Error(
        r.status === 404
          ? "Spotify playlist not found or is private."
          : "Could not read Spotify playlist (" + r.status + ").",
      );
    const data = await r.json();
    const page = first ? data.tracks || {} : data;
    if (first && data.name) name = data.name;
    first = false;
    for (const item of page.items || []) {
      const t = item?.track;
      if (!t?.name) continue;
      tracks.push({
        title: t.name,
        artist: (t.artists || [])
          .map((x) => x?.name)
          .filter(Boolean)
          .join(", "),
        album: t.album?.name || "",
      });
    }
    next = page.next || "";
  }
  if (!tracks.length) throw Error("No tracks found in this Spotify playlist.");
  return { name, tracks };
}
async function serve(req, res, remote) {
  try {
    if (remote && req.headers.authorization !== "Bearer " + keys.token) {
      res.writeHead(403).end();
      return;
    }
    if (
      !remote &&
      req.headers.host !== "127.0.0.1:" + port &&
      req.headers.host !== "localhost:" + port
    ) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, "http://localhost"),
      route = url.pathname;
    if (route.startsWith("/api/") && req.method === "POST") {
      if (
        !remote &&
        (req.headers["x-mki"] !== "1" ||
          (req.headers.origin &&
            req.headers.origin !== "http://" + req.headers.host))
      )
        throw Error("Invalid origin");
      const body = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 32 * 1024 * 1024) throw Error("Request too large");
        body.push(chunk);
      }
      const raw = JSON.parse(Buffer.concat(body).toString("utf8") || "{}"),
        a = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {},
        method = route.slice(5);
      let result;
      if (remote) {
        lastSeen = Date.now();
        if (method === "status") activity = String(a.text || "");
      }
      if (method === "pair" && !remote) {
        const ips = Object.values(os.networkInterfaces())
          .flat()
          .filter((x) => x.family === "IPv4" && !x.internal)
          .map((x) => x.address);
        if (!ips.length) throw Error("Connect the laptop to Wi-Fi to pair.");
        result = {
          qr: await QRCode.toDataURL(
            JSON.stringify({
              app: "mk-i",
              pin,
              token: keys.token,
              hosts: ips,
              port: syncPort,
            }),
            { width: 320, margin: 3 },
          ),
          host: ips.join(" / "),
        };
      } else if (method === "spotify" && !remote) {
        result = await fetchSpotifyPlaylist(a.url, a.clientId, a.clientSecret);
      } else if (method === "status")
        result =
          Date.now() - lastSeen < 20000
            ? activity || "Connected"
            : "Waiting for phone";
      else result = await store.call(method, a);
      if (method === "events" && a.known === result.length) result = null;
      if (
        remote &&
        method === "merge" &&
        a.known === result.length &&
        !a.ops.length
      )
        result = null;
      res
        .writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify(result ?? null));
      return;
    }
    if (remote || req.method !== "GET") {
      res.writeHead(404).end();
      return;
    }
    if (route.startsWith("/object/")) {
      const file = store.file(route.slice(8)),
        size = await store.size(file);
      if (size < 0) {
        res.writeHead(404).end();
        return;
      }
      const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      if (size === 0) {
        if (range) {
          res.writeHead(416, { "Content-Range": "bytes */0" }).end();
          return;
        }
        res
          .writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Accept-Ranges": "bytes",
            "Content-Length": 0,
            "Cache-Control": "public, max-age=31536000, immutable",
          })
          .end();
        return;
      }
      const start = range ? Number(range[1]) : 0,
        end =
          range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || start >= size) {
        res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
        return;
      }
      res.writeHead(range ? 206 : 200, {
        "Content-Type": "application/octet-stream",
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Cache-Control": "public, max-age=31536000, immutable",
        ...(range && { "Content-Range": `bytes ${start}-${end}/${size}` }),
      });
      const stream = createReadStream(file, { start, end });
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
      return;
    }
    const file = path.resolve(
      root,
      "." + (route === "/" ? "/index.html" : decodeURIComponent(route)),
    );
    const rel = path.relative(root, file);
    if (rel.startsWith("..") || path.isAbsolute(rel))
      throw Error("Invalid path");
    const data = await fs.readFile(file);
    res
      .writeHead(200, {
        "Content-Type": types[path.extname(file)] || "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
      })
      .end(data);
  } catch (e) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res
      .writeHead(e.code === "ENOENT" ? 404 : 400, {
        "Content-Type": "application/json",
      })
      .end(JSON.stringify({ error: e.message }));
  }
}
const localServer = http
  .createServer((q, r) => serve(q, r, false))
  .listen(port, "127.0.0.1", () =>
    console.log("mk-i is running at http://127.0.0.1:" + port),
  );
const syncServer = https
  .createServer({ ...keys, minVersion: "TLSv1.2" }, (q, r) => serve(q, r, true))
  .listen(syncPort);
let discovery;
try {
  discovery = new Bonjour();
  const service = discovery.publish({
    name: "mk-i-" + pin.slice(0, 12),
    type: "mki",
    port: syncPort,
    txt: { pin },
  });
  service.on?.("error", () => {});
} catch {}
const shutdown = () => {
  try {
    discovery?.unpublishAll(() => discovery?.destroy());
  } catch {}
  localServer.close();
  syncServer.close();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
