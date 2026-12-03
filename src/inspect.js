import { parseBlob } from "music-metadata";
import { sha256 } from "@noble/hashes/sha2.js";
const hex = (bytes) =>
  Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
async function hash(blob) {
  const h = sha256.create(),
    reader = blob.stream().getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    h.update(value);
  }
  return hex(h.digest());
}
async function picture(blob) {
  if (!blob) return {};
  const img = await createImageBitmap(blob),
    ratio = Math.min(1, 600 / Math.max(img.width, img.height));
  const c = new OffscreenCanvas(
    Math.max(1, Math.round(img.width * ratio)),
    Math.max(1, Math.round(img.height * ratio)),
  );
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#1c1c1e";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  const art = await c.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  const side = Math.min(c.width, c.height);
  const thumbCanvas = new OffscreenCanvas(96, 96);
  const tctx = thumbCanvas.getContext("2d");
  tctx.fillStyle = "#1c1c1e";
  tctx.fillRect(0, 0, 96, 96);
  tctx.drawImage(
    c,
    (c.width - side) / 2,
    (c.height - side) / 2,
    side,
    side,
    0,
    0,
    96,
    96,
  );
  const thumb = await thumbCanvas.convertToBlob({
    type: "image/jpeg",
    quality: 0.8,
  });
  return {
    art,
    thumb,
    cover: await hash(art),
    coverSize: art.size,
    thumbnail: await hash(thumb),
    thumbnailSize: thumb.size,
  };
}
self.onmessage = async ({
  data: { id, file, art, lyrics, name, onlyCover },
}) => {
  try {
    if (onlyCover) {
      postMessage({ id, result: await picture(art) });
      return;
    }
    const { common, format } = await parseBlob(file, { duration: true });
    if (!format.codec || !format.duration)
      throw Error("Audio could not be read");
    const embedded = common.picture?.[0],
      l = common.lyrics?.[0];
    const words =
      l?.text ||
      l?.syncText
        ?.map((x) => {
          const cs = Math.max(0, Math.round((x.timestamp || 0) / 10));
          return (
            "[" +
            String(Math.floor(cs / 6000)).padStart(2, "0") +
            ":" +
            ((cs % 6000) / 100).toFixed(2).padStart(5, "0") +
            "]" +
            x.text
          );
        })
        .join("\n") ||
      "";
    let artwork = {};
    try {
      artwork = await picture(
        art ||
          (embedded && new Blob([embedded.data], { type: embedded.format })),
      );
    } catch {}
    postMessage({
      id,
      result: {
        id: await hash(file),
        title: common.title || name.replace(/\.[^.]+$/, ""),
        artist: common.getArtist() || "Unknown artist",
        album: common.album || "Unknown album",
        duration: format.duration,
        size: file.size,
        number: common.trackNumber || 0,
        lyrics: lyrics ? await lyrics.text() : words,
        ...artwork,
      },
    });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
};
