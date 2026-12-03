export function parseSpotifyPlaylistId(input) {
  const s = String(input || "").trim();
  const urlMatch = s.match(
    /open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/([A-Za-z0-9]{22})/i,
  );
  if (urlMatch) return urlMatch[1];
  const uriMatch = s.match(/^spotify:playlist:([A-Za-z0-9]{22})$/i);
  if (uriMatch) return uriMatch[1];
  if (/^[A-Za-z0-9]{22}$/.test(s)) return s;
  return "";
}

export function parseCsv(text) {
  const input = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [],
    field = "",
    inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

export function normalize(str, stripExtras = false) {
  let s = String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (stripExtras) {
    s = s
      .replace(
        /\s*[\(\[](?:feat\.?|ft\.?|with|remaster(?:ed)?|radio edit|deluxe|bonus|explicit|clean|version|live|mono|stereo)[^\)\]]*[\)\]]/gi,
        " ",
      )
      .replace(
        /\s*-\s*(?:remaster(?:ed)?(?:\s*\d{4})?|single version|radio edit|album version|live).*$/i,
        " ",
      )
      .replace(/\b(?:feat\.?|ft\.?)\s+.*$/i, " ");
  }
  return s
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function parseTracklist(text, filename = "") {
  const raw = String(text || "")
    .replace(/^\uFEFF/, "")
    .trim();
  const fallbackName =
    String(filename || "")
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim() || "Spotify Playlist";
  if (!raw) throw Error("Tracklist is empty");

  // 1. JSON (from scripts/spotify_transition.py or Spotify Web API export)
  if (raw.startsWith("{") || raw.startsWith("[")) {
    const data = JSON.parse(raw);
    const name = (!Array.isArray(data) && data?.name) || fallbackName;
    const rawItems = Array.isArray(data)
      ? data
      : data?.tracks?.items || data?.tracks || data?.items || [];
    const tracks = rawItems
      .map((entry) => {
        const t = entry?.track || entry;
        if (!t || typeof t !== "object") return null;
        const title = String(t.title || t.name || "").trim();
        const artist = Array.isArray(t.artists)
          ? t.artists
              .map((a) => (typeof a === "string" ? a : a?.name || ""))
              .filter(Boolean)
              .join(", ")
          : String(t.artist || "").trim();
        const album =
          typeof t.album === "object"
            ? String(t.album?.name || "").trim()
            : String(t.album || "").trim();
        return title ? { title, artist, album } : null;
      })
      .filter(Boolean);
    if (!tracks.length) throw Error("No tracks found in JSON file");
    return { name, tracks };
  }

  // 2. CSV (Exportify or generic CSV with Title/Track & Artist columns)
  const rows = parseCsv(raw);
  if (rows.length >= 2) {
    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const titleIdx = headers.findIndex((h) =>
      ["track name", "title", "track", "song", "name"].includes(h),
    );
    const artistIdx = headers.findIndex((h) =>
      ["artist name(s)", "artist", "artists", "artist name"].includes(h),
    );
    const albumIdx = headers.findIndex((h) =>
      ["album name", "album"].includes(h),
    );
    if (titleIdx >= 0) {
      const tracks = rows
        .slice(1)
        .map((r) => ({
          title: (r[titleIdx] || "").trim(),
          artist:
            artistIdx >= 0
              ? (r[artistIdx] || "").replace(/;/g, ", ").trim()
              : "",
          album: albumIdx >= 0 ? (r[albumIdx] || "").trim() : "",
        }))
        .filter((t) => t.title);
      if (tracks.length) return { name: fallbackName, tracks };
    }
  }

  // 3. Plain text lines ("Artist - Title" or "Title")
  const tracks = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\d+[\.\)]\s*/, "").trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s+[-–—]\s+/);
      if (parts.length >= 2) {
        return {
          artist: parts[0].trim(),
          title: parts.slice(1).join(" - ").trim(),
          album: "",
        };
      }
      return { title: line, artist: "", album: "" };
    });
  if (!tracks.length) throw Error("No tracks could be read from tracklist");
  return { name: fallbackName, tracks };
}

function artistMatches(spArtist, localArtist) {
  const a = normalize(spArtist, true),
    b = normalize(localArtist, true);
  if (!a || !b || b === "unknown artist") return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const spParts = spArtist
    .split(/[,;&]|\bfeat\.?\b|\bft\.?\b/i)
    .map((x) => normalize(x, true))
    .filter(Boolean);
  const locParts = localArtist
    .split(/[,;&]|\bfeat\.?\b|\bft\.?\b/i)
    .map((x) => normalize(x, true))
    .filter(Boolean);
  return spParts.some((x) =>
    locParts.some((y) => x === y || x.includes(y) || y.includes(x)),
  );
}

export function matchPlaylist(spotifyTracks, localTracks) {
  const locals = [...localTracks];
  const matched = [],
    missing = [];
  for (const sp of spotifyTracks) {
    const exactTitle = normalize(sp.title, false),
      cleanTitle = normalize(sp.title, true);
    let hit =
      locals.find(
        (t) =>
          normalize(t.title, false) === exactTitle &&
          artistMatches(sp.artist, t.artist),
      ) ||
      locals.find(
        (t) =>
          normalize(t.title, true) === cleanTitle &&
          artistMatches(sp.artist, t.artist),
      );
    if (!hit) {
      const titleOnly = locals.filter(
        (t) =>
          normalize(t.title, false) === exactTitle ||
          (cleanTitle && normalize(t.title, true) === cleanTitle),
      );
      if (titleOnly.length === 1) hit = titleOnly[0];
    }
    if (hit) matched.push({ spotify: sp, track: hit });
    else missing.push(sp);
  }
  return { matched, missing };
}

export function formatMissingCsv(missing) {
  const q = (v) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
  return [
    "Track Name,Artist Name(s),Album Name",
    ...missing.map((t) => [q(t.title), q(t.artist), q(t.album)].join(",")),
  ].join("\r\n");
}
