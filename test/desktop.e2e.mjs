import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import https from "node:https";
const dir = await mkdtemp(path.join(tmpdir(), "mki-browser-")),
  port = 45223,
  base = "http://127.0.0.1:" + port;
const proc = spawn(process.execPath, ["server/start.mjs"], {
  env: {
    ...process.env,
    MKI_DATA: dir,
    PORT: String(port),
    MKI_SYNC_PORT: "45224",
  },
  windowsHide: true,
});
let browser;
try {
  await new Promise((resolve, reject) => {
    proc.stdout.once("data", resolve);
    proc.once("exit", (c) => reject(Error("Server exited " + c)));
    proc.stderr.on("data", (s) => process.stderr.write(s));
  });
  browser = await chromium.launch({
    channel: process.env.MKI_BROWSER || "chrome",
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
  });
  const pageErrors = [];
  page.on("console", (m) => console.log("Browser", m.text()));
  page.on("requestfailed", (r) => console.log("Failed", r.url(), r.failure()));
  page.on("pageerror", (err) => {
    pageErrors.push(err);
    console.error("Page error", err);
  });
  await page.goto(base);
  await page.getByText("Your library is empty").waitFor();
  await page.locator("#pair").click();
  await page.locator('img[alt="Local pairing QR code"]').waitFor();
  await page.keyboard.press("Escape");
  const wav = Buffer.alloc(44 + 8000 * 2 * 12);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  await page.locator("#import").click();
  await page.locator("#files").setInputFiles([
    { name: "Test song.wav", mimeType: "audio/wav", buffer: wav },
    {
      name: "Test song.lrc",
      mimeType: "text/plain",
      buffer: Buffer.from("[00:00.00]First line\n[00:01.00]Next line"),
    },
  ]);
  await page
    .getByRole("button", { name: "Import 1 song", exact: true })
    .click();
  await page.locator(".song").waitFor();
  await page.locator(".songTitle").click();
  await page.waitForFunction(() => !document.querySelector("audio").paused);
  await page.locator("#openPlayer").click();
  await page.getByText("First line", { exact: true }).waitFor();
  await page.locator("#closePlayer").click();
  await page.evaluate(() => {
    const a = document.querySelector("audio");
    a.currentTime = 4;
    a.pause();
  });
  await page.waitForFunction(
    () => JSON.parse(localStorage.transport || "{}").pos >= 3.5,
  );
  await page.locator(".song button").click();
  await page.getByRole("button", { name: "Add to playlist" }).click();
  await page
    .getByRole("button", { name: "New playlist", exact: true })
    .last()
    .click();
  await page.locator("#name").fill("Road songs");
  await page.getByRole("button", { name: "Create and add" }).click();
  await page
    .locator("#sideLists button")
    .filter({ hasText: "Road songs" })
    .click();
  assert.equal(await page.locator(".song").count(), 1);
  await page.reload();
  await page
    .locator("#playingTitle")
    .filter({ hasText: "Test song" })
    .waitFor();
  assert.ok(await page.locator("audio").evaluate((a) => a.paused));
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime >= 3.5,
  );
  await page.locator('aside [data-nav="Search"]').click();
  await page.locator(".searchField").fill("Road songs");
  await page
    .getByRole("button", { name: "Road songs", exact: true })
    .last()
    .click();
  await page.locator(".song").waitFor();
  await page.locator("#import").click();
  await page.getByRole("button", { name: "Transition from Spotify" }).click();
  await page.locator("#tracklist").setInputFiles({
    name: "Spotify_Favorites.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Track Name,Artist Name(s),Album Name\nTest song,Unknown artist,Unknown album\nUnowned Song,Other Artist,Other Album\n",
    ),
  });
  await page.getByText("In library").waitFor();
  await page.getByText("Missing", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Create playlist" }).click();
  await page
    .locator("#title")
    .filter({ hasText: "Spotify Favorites" })
    .waitFor();
  assert.equal(await page.locator(".song").count(), 1);
  await page.locator(".song button").click();
  await page.getByRole("button", { name: "Delete from library" }).click();
  await page.getByRole("button", { name: "Delete track" }).click();
  await page
    .locator("#playingTitle")
    .filter({ hasText: "Nothing playing" })
    .waitFor();
  assert.equal(
    await page.locator("audio").evaluate((a) => a.getAttribute("src")),
    null,
  );
  const keys = JSON.parse(await readFile(path.join(dir, "identity.json")));
  const remote = (token) =>
    new Promise((resolve, reject) => {
      const req = https.request(
        "https://127.0.0.1:45224/api/events",
        {
          ca: keys.cert,
          checkServerIdentity: () => undefined,
          method: "POST",
          headers: { Authorization: "Bearer " + token },
        },
        (r) => {
          let s = "";
          r.on("data", (b) => (s += b));
          r.on("end", () => resolve([r.statusCode, s]));
        },
      );
      req.on("error", reject);
      req.end("{}");
    });
  assert.equal((await remote("wrong"))[0], 403);
  const remoteOps = JSON.parse((await remote(keys.token))[1]);
  assert.equal(remoteOps.filter((o) => o.kind === "track").length, 1);
  assert.equal(remoteOps.filter((o) => o.kind === "delete").length, 1);
  assert.equal(pageErrors.length, 0);
  console.log(
    "Desktop UI passed import, playlist, audio playback, lyrics, restore, search and QR pairing. TLS endpoint passed authentication checks.",
  );
} finally {
  await browser?.close();
  proc.kill();
  await new Promise((resolve) => setTimeout(resolve, 300));
  await rm(dir, { recursive: true, force: true });
}
