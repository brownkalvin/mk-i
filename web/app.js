import { library, merge, objects } from "./library.mjs";
import { parseTracklist, matchPlaylist, formatMissingCsv } from "./spotify.mjs";
import { icon } from "./icons.js";
import { phone, native, local, saveBlob, objectUrl } from "./backend.js";
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)],
  esc = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const fmt = (n) =>
  Math.floor((n || 0) / 60) +
  ":" +
  String(Math.floor((n || 0) % 60)).padStart(2, "0");
const uid = () => crypto.randomUUID(),
  dialog = $("dialog"),
  audio = $("#audio");
let ops = [],
  db = library([]),
  available = new Set(),
  clock = 0,
  tab = "Songs",
  page = "Library",
  detail = "",
  query = "",
  shown = [],
  initialized = false,
  busy = false;
function loadSession() {
  try {
    const s = JSON.parse(localStorage.transport || "{}");
    return {
      queue: Array.isArray(s?.queue) ? s.queue : [],
      id: typeof s?.id === "string" ? s.id : "",
      pos: Number.isFinite(s?.pos) && s.pos >= 0 ? s.pos : 0,
    };
  } catch {
    return { queue: [], id: "", pos: 0 };
  }
}
let session = loadSession(),
  playing = false,
  seeking = false,
  pendingSeek = null,
  following = true,
  lastLine = -2;
let timer;
function toast(s) {
  $("#toast").textContent = s;
  $("#toast").style.display = "block";
  clearTimeout(timer);
  timer = setTimeout(() => ($("#toast").style.display = "none"), 3600);
}
window.addEventListener("unhandledrejection", (e) =>
  toast(e.reason?.message || "Action failed"),
);
function modal(title, html) {
  $("#modal").innerHTML = "<h2>" + esc(title) + "</h2>" + html;
  if (!dialog.open) dialog.showModal();
}
const close = () => dialog.close();
function fold(log, files) {
  const nextOps = merge(ops, log),
    opsChanged = nextOps.length !== ops.length,
    filesChanged =
      files.length !== available.size || files.some((id) => !available.has(id));
  if (initialized && !opsChanged && !filesChanged) return;
  initialized = true;
  ops = nextOps;
  clock = ops.reduce((v, o) => Math.max(v, o.clock), clock);
  db = library(ops);
  available = new Set(files);
  if (session.queue.length) {
    const filtered = session.queue.filter(
      (id) => db.tracks.has(id) && available.has(id),
    );
    if (filtered.length !== session.queue.length) {
      session.queue = filtered;
      save();
    }
  }
  render();
  if (session.id && (!track() || !available.has(session.id))) clearPlayer();
  else displayTrack();
}
async function refresh() {
  const [log, files] = await Promise.all([
    local("events", { known: ops.length }),
    local("inventory"),
  ]);
  fold(log || ops, files);
}
async function commit(changes) {
  const log = await local("merge", {
    ops: changes.map(([kind, key, value]) => ({
      id: uid(),
      clock: ++clock,
      kind,
      key,
      value,
    })),
  });
  fold(log, await local("inventory"));
}
const track = () => db.tracks.get(session.id),
  all = () =>
    [...db.tracks.values()]
      .filter((t) => available.has(t.id))
      .sort((a, b) => a.title.localeCompare(b.title)),
  lists = () =>
    [...db.lists.values()].sort((a, b) => a.name.localeCompare(b.name));
function nav(next, id = "") {
  page = next;
  detail = id;
  query = "";
  render();
  window.scrollTo(0, 0);
}
function btn(h, fn) {
  const b = document.createElement("button");
  b.innerHTML = h;
  b.onclick = fn;
  return b;
}
const thumb = (t) => {
  const id =
    (t?.thumbnail && available.has(t.thumbnail) && t.thumbnail) ||
    (t?.cover && available.has(t.cover) && t.cover);
  return (
    '<span class="thumb">' +
    (id
      ? '<img width="44" height="44" loading="lazy" decoding="async" src="' +
        objectUrl(id) +
        '" alt="">'
      : icon("disc")) +
    "</span>"
  );
};
const coverFor = (tracks) => {
  for (const t of tracks) {
    if (t?.cover && available.has(t.cover)) return t.cover;
    if (t?.thumbnail && available.has(t.thumbnail)) return t.thumbnail;
  }
  return "";
};
const empty = (title, body, ic = "music") =>
  '<div class="empty"><div class="emptyIcon">' +
  icon(ic) +
  "</div><h3>" +
  esc(title) +
  "</h3><p>" +
  esc(body) +
  "</p></div>";
function render() {
  if (page === "Playlist" && !db.lists.has(detail)) {
    page = "Library";
    detail = "";
  }
  const activeSearch = document.activeElement?.classList.contains("searchField")
    ? [
        document.activeElement.selectionStart,
        document.activeElement.selectionEnd,
      ]
    : null;
  const p = db.lists.get(detail),
    heading =
      page === "Playlist"
        ? p?.name
        : page === "Artist" || page === "Album"
          ? detail
          : page;
  $("#title").textContent = heading || "Library";
  $("#crumb").textContent = "Music / " + (heading || "Library");
  $("#hero").hidden = page !== "Library";
  $("#tabs").hidden = page !== "Library";
  $$("[data-nav]").forEach((b) => {
    b.onclick = () => nav(b.dataset.nav);
    b.classList.toggle("active", page === b.dataset.nav);
  });
  $("#sideLists").replaceChildren(
    ...lists().map((p) => {
      const b = btn(icon("list") + esc(p.name), () => nav("Playlist", p.id));
      b.classList.toggle("active", page === "Playlist" && detail === p.id);
      return b;
    }),
  );
  if (!lists().length)
    $("#sideLists").append(btn(icon("plus") + "Create playlist", newList));
  const songs = all(),
    count = (n, w) => n + " " + w + (n === 1 ? "" : "s");
  $("#stats").innerHTML = [
    count(songs.length, "song"),
    count(new Set(songs.map((t) => t.album)).size, "album"),
    count(new Set(songs.map((t) => t.artist)).size, "artist"),
  ].join(" <em>·</em> ");
  $("#tabs").replaceChildren(
    ...["Songs", "Albums", "Artists", "Playlists"].map((x) => {
      const b = btn(x, () => {
        tab = x;
        render();
      });
      b.className = x === tab ? "on" : "";
      return b;
    }),
  );
  const c = $("#content");
  c.replaceChildren();
  if (page === "Search") {
    const input = document.createElement("input");
    input.className = "searchField";
    input.type = "search";
    input.placeholder = "Search songs, artists, albums and playlists";
    input.value = query;
    c.append(input);
    const results = document.createElement("div");
    c.append(results);
    input.oninput = () => {
      query = input.value;
      search(results);
    };
    if (activeSearch) {
      input.focus();
      input.setSelectionRange(activeSearch[0], activeSearch[1]);
    }
    search(results);
    return;
  }
  if (page === "Playlist") {
    const bar = document.createElement("div");
    bar.className = "toolbar";
    const reorderBtn = btn("Reorder", () => reorder(p));
    reorderBtn.disabled = (p?.ids?.length || 0) < 2;
    bar.append(
      reorderBtn,
      btn("Rename", () => newList(p)),
    );
    c.append(bar);
    table(
      c,
      (p?.ids || [])
        .map((id) => db.tracks.get(id))
        .filter((t) => t && available.has(t.id)),
    );
    return;
  }
  if (page === "Artist" || page === "Album") {
    table(
      c,
      songs.filter((t) => t[page.toLowerCase()] === detail),
    );
    return;
  }
  if (tab === "Songs") {
    table(c, songs);
    return;
  }
  if (tab === "Playlists") {
    c.append(btn(icon("plus") + "New playlist", newList));
    cards(
      c,
      lists().map((p) => [
        p.name,
        () => nav("Playlist", p.id),
        coverFor(p.ids.map((id) => db.tracks.get(id))),
      ]),
      "list",
    );
    return;
  }
  const type = tab === "Albums" ? "Album" : "Artist",
    key = type.toLowerCase();
  cards(
    c,
    [...new Set(songs.map((t) => t[key]))].map((name) => [
      name,
      () => nav(type, name),
      coverFor(songs.filter((t) => t[key] === name)),
    ]),
    "disc",
  );
  if (!songs.length)
    c.innerHTML = empty(
      "No " + tab.toLowerCase() + " yet",
      "Import music to start your collection.",
      "disc",
    );
}
function cards(c, rows, ic) {
  const box = document.createElement("div");
  box.className = "cards";
  rows.forEach(([name, fn, artId]) => {
    const b = btn(
      '<span class="cardCover">' +
        (artId
          ? '<img loading="lazy" decoding="async" src="' +
            objectUrl(artId) +
            '" alt="">'
          : icon(ic)) +
        '</span><span class="cardLabel">' +
        esc(name) +
        "</span>",
      fn,
    );
    b.className = "card";
    box.append(b);
  });
  c.append(box);
}
function search(c) {
  c.replaceChildren();
  const q = query.trim().toLowerCase(),
    matches = (s) => s.toLowerCase().includes(q);
  if (!q) {
    c.innerHTML = empty(
      "Search your library",
      "Find a song, artist, album or playlist.",
      "search",
    );
    return;
  }
  const songs = all();
  for (const [type, rows] of [
    [
      "Playlist",
      lists()
        .filter((p) => matches(p.name))
        .map((p) => [
          p.name,
          () => nav("Playlist", p.id),
          coverFor(p.ids.map((id) => db.tracks.get(id))),
        ]),
    ],
    ...["Artist", "Album"].map((type) => [
      type,
      [...new Set(songs.map((t) => t[type.toLowerCase()]))]
        .filter(matches)
        .map((n) => [
          n,
          () => nav(type, n),
          coverFor(songs.filter((t) => t[type.toLowerCase()] === n)),
        ]),
    ]),
  ]) {
    if (rows.length) {
      c.insertAdjacentHTML(
        "beforeend",
        '<h3 class="sectionTitle">' + type + "s</h3>",
      );
      cards(c, rows, type === "Playlist" ? "list" : "disc");
    }
  }
  table(
    c,
    songs.filter(
      (t) => matches(t.title) || matches(t.artist) || matches(t.album),
    ),
  );
}
function table(c, songs) {
  shown = songs.map((t) => t.id);
  c.insertAdjacentHTML(
    "beforeend",
    '<div class="tableHead"><span>#</span><span>TRACK</span><span class="albumCell">ALBUM</span><span>TIME</span><span></span></div>',
  );
  if (!songs.length) {
    c.insertAdjacentHTML(
      "beforeend",
      empty(
        page === "Search"
          ? "No matching songs"
          : page === "Playlist"
            ? "This playlist is empty"
            : "Your library is empty",
        page === "Search"
          ? "Try a different search."
          : page === "Playlist"
            ? "Add songs from the library or import music."
            : "Import songs or a folder to start listening.",
      ),
    );
    return;
  }
  songs.forEach((t, i) => {
    const d = document.createElement("div");
    d.className = "song" + (t.id === session.id ? " playing" : "");
    d.dataset.id = t.id;
    d.tabIndex = 0;
    d.innerHTML =
      "<small>" +
      (i + 1) +
      '</small><div class="songTitle">' +
      thumb(t) +
      "<div><strong>" +
      esc(t.title) +
      "</strong><small>" +
      esc(t.artist) +
      '</small></div></div><small class="albumCell">' +
      esc(t.album) +
      "</small><small>" +
      fmt(t.duration) +
      "</small>";
    d.append(
      btn(icon("more"), (e) => {
        e.stopPropagation();
        menu(t);
      }),
    );
    d.lastChild.ariaLabel = "Actions for " + t.title;
    d.onclick = () => selectTrack(t.id, shown);
    d.onkeydown = (e) => {
      if (e.target === d && e.key === "Enter") d.click();
    };
    c.append(d);
  });
}
function newList(existing) {
  const p = existing?.id ? existing : null;
  modal(
    p ? "Rename playlist" : "New playlist",
    '<label>Playlist name<input id="name" type="text" maxlength="160" value="' +
      esc(p?.name || "") +
      '"></label><div class="modalFoot"><button class="primary" id="ok">Save playlist</button></div>',
  );
  $("#name").focus();
  const submit = async () => {
    const name = $("#name").value.trim();
    if (!name) return;
    const ok = $("#ok");
    ok.disabled = true;
    try {
      const id = p?.id || uid();
      await commit([["list", id, name]]);
      close();
      nav("Playlist", id);
    } catch (err) {
      ok.disabled = false;
      throw err;
    }
  };
  $("#ok").onclick = submit;
  $("#name").onkeydown = (e) => {
    if (e.key === "Enter") submit();
  };
}
function sortRows(container, items, label) {
  container.replaceChildren();
  items.forEach((t, i) => {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = "<span>" + esc(label(t)) + "</span>";
    const controls = document.createElement("div");
    for (const [dir, s] of [
      [-1, "↑"],
      [1, "↓"],
    ]) {
      const b = btn(s, () => {
        [items[i], items[i + dir]] = [items[i + dir], items[i]];
        sortRows(container, items, label);
      });
      b.disabled = !items[i + dir];
      b.ariaLabel = dir < 0 ? "Move up" : "Move down";
      controls.append(b);
    }
    row.append(controls);
    container.append(row);
  });
}
function reorder(p) {
  const ids = [...p.ids];
  modal(
    "Reorder playlist",
    '<div id="order"></div><div class="modalFoot"><button class="primary" id="ok">Save order</button></div>',
  );
  sortRows(
    $("#order"),
    ids,
    (id) => db.tracks.get(id)?.title || "Pending track",
  );
  $("#ok").onclick = async () => {
    const ok = $("#ok");
    ok.disabled = true;
    try {
      await commit([["order", p.id, ids]]);
      close();
    } catch (err) {
      ok.disabled = false;
      throw err;
    }
  };
}
function menu(t) {
  modal(t.title, '<div class="choices" id="choices"></div>');
  const c = $("#choices");
  c.append(
    btn("Edit artwork and lyrics", () => editTrack(t)),
    btn("Add to playlist", () => {
      modal("Add to playlist", '<div class="choices" id="choices"></div>');
      const dest = $("#choices");
      for (const p of lists())
        dest.append(
          btn(esc(p.name), async () => {
            await commit([["add", p.id, t.id]]);
            close();
          }),
        );
      dest.append(
        btn("New playlist", async () => {
          modal(
            "New playlist",
            '<label>Playlist name<input id="name" type="text" maxlength="160"></label><div class="modalFoot"><button id="ok" class="primary">Create and add</button></div>',
          );
          $("#name").focus();
          const submit = async () => {
            const n = $("#name").value.trim();
            if (!n) return;
            const ok = $("#ok");
            ok.disabled = true;
            try {
              const id = uid();
              await commit([
                ["list", id, n],
                ["add", id, t.id],
              ]);
              close();
            } catch (err) {
              ok.disabled = false;
              throw err;
            }
          };
          $("#ok").onclick = submit;
          $("#name").onkeydown = (e) => {
            if (e.key === "Enter") submit();
          };
        }),
      );
    }),
  );
  if (page === "Playlist")
    c.append(
      btn("Remove from playlist", async () => {
        await commit([["remove", detail, t.id]]);
        close();
      }),
    );
  c.append(
    btn("Delete from library", () => {
      modal(
        "Delete from library?",
        "<p>“" +
          esc(t.title) +
          '” will be removed from your library and playlists. The deletion will reach your paired device when it reconnects.</p><div class="modalFoot"><button id="cancel">Cancel</button><button id="ok">Delete track</button></div>',
      );
      $("#cancel").onclick = close;
      $("#ok").onclick = async () => {
        const ok = $("#ok");
        ok.disabled = true;
        try {
          if (session.id === t.id) await clearPlayer();
          await commit([["delete", t.id, null]]);
          close();
        } catch (err) {
          ok.disabled = false;
          throw err;
        }
      };
    }),
  );
}
async function clearPlayer() {
  pendingSeek = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  if (phone) await native("control", { action: "stop" });
  session = { id: "", queue: [], pos: 0 };
  playing = false;
  save();
  displayTrack();
}
const worker = new Worker("./inspect.js", { type: "module" }),
  jobs = new Map();
worker.onmessage = (e) => {
  const p = jobs.get(e.data.id);
  if (!p) return;
  jobs.delete(e.data.id);
  e.data.error ? p.reject(Error(e.data.error)) : p.resolve(e.data.result);
};
worker.onerror = (e) => {
  const err = Error(e.message || "Audio inspector failed");
  for (const p of jobs.values()) p.reject(err);
  jobs.clear();
};
function inspect(args) {
  const id = uid();
  return new Promise((resolve, reject) => {
    jobs.set(id, { resolve, reject });
    worker.postMessage({ id, ...args });
  });
}
async function saveArt(info) {
  if (info.art) {
    await saveBlob(info.cover, info.art);
    await saveBlob(info.thumbnail, info.thumb);
    delete info.art;
    delete info.thumb;
  }
  return info;
}
function editTrack(t) {
  if (!t) return;
  modal(
    "Edit track",
    '<label>Cover image<input id="coverFile" type="file" accept="image/*"></label><label>Lyrics<textarea id="words" placeholder="Paste lyrics or timestamped LRC">' +
      esc(t.lyrics || "") +
      '</textarea></label><div class="modalFoot"><button class="primary" id="ok">Save changes</button></div>',
  );
  $("#ok").onclick = async () => {
    const ok = $("#ok");
    ok.disabled = true;
    try {
      const f = $("#coverFile").files[0],
        value = { lyrics: $("#words").value };
      if (f)
        Object.assign(
          value,
          await saveArt(await inspect({ onlyCover: true, art: f })),
        );
      await commit([["edit", t.id, value]]);
      close();
    } catch (err) {
      ok.disabled = false;
      throw err;
    }
  };
}
function importMusic() {
  modal(
    "Import Music",
    '<p>Choose local audio files, import a folder as a playlist, or transition a Spotify playlist to your local library.</p><div class="choices"><button id="pickFiles">' +
      icon("music") +
      'Choose files</button><button id="pickFolder">' +
      icon("folder") +
      'Choose folder</button><button id="pickSpotify">' +
      icon("list") +
      "Transition from Spotify</button></div>",
  );
  for (const [button, type] of [
    ["pickFiles", "files"],
    ["pickFolder", "folder"],
  ])
    $("#" + button).onclick = async () => {
      if (phone) {
        const entries = await native("pick", { folder: type === "folder" });
        if (entries.length) await preview(entries, type === "folder");
      } else $("#" + type).click();
    };
  $("#pickSpotify").onclick = spotifyTransition;
}
function spotifyTransition() {
  modal(
    "Transition from Spotify",
    "<p>Match a Spotify playlist against your local library and recreate its track order. Load an Exportify CSV or playlist.json offline, paste a tracklist, or fetch via the official Spotify Web API.</p>" +
      '<div class="choices"><button id="spFile">' +
      icon("folder") +
      "Choose CSV / JSON tracklist</button></div>" +
      '<label>Or paste tracklist (CSV, JSON, or Artist - Title lines)<textarea id="spPaste" placeholder="Radiohead - Paranoid Android&#10;Daft Punk - Digital Love"></textarea></label>' +
      (!phone
        ? '<details class="spApi"><summary>Fetch directly with Spotify playlist link (Web API)</summary>' +
          '<label>Spotify playlist link<input id="spUrl" type="text" placeholder="https://open.spotify.com/playlist/..."></label>' +
          '<label>Client ID (optional if SPOTIFY_CLIENT_ID is set)<input id="spCid" type="text" autocomplete="off"></label>' +
          '<label>Client Secret (optional if SPOTIFY_CLIENT_SECRET is set)<input id="spCsec" type="password" autocomplete="off"></label>' +
          "</details>"
        : "") +
      '<div class="modalFoot"><button class="primary" id="spNext">Review playlist</button></div>',
  );
  $("#spFile").onclick = () => $("#tracklist").click();
  $("#spNext").onclick = async () => {
    const ok = $("#spNext");
    const pasted = $("#spPaste").value.trim();
    const url = $("#spUrl")?.value.trim() || "";
    if (!pasted && !url) {
      toast(
        "Choose a file, paste a tracklist, or enter a Spotify playlist link.",
      );
      return;
    }
    ok.disabled = true;
    try {
      const parsed = pasted
        ? parseTracklist(pasted)
        : await local("spotify", {
            url,
            clientId: $("#spCid")?.value.trim() || "",
            clientSecret: $("#spCsec")?.value.trim() || "",
          });
      reviewSpotify(parsed);
    } catch (err) {
      ok.disabled = false;
      throw err;
    }
  };
}
$("#tracklist").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const parsed = parseTracklist(await file.text(), file.name);
  reviewSpotify(parsed);
};
function reviewSpotify(parsed) {
  const { matched, missing } = matchPlaylist(parsed.tracks, all());
  const rowsHtml = parsed.tracks
    .map((sp) => {
      const hit = matched.find((m) => m.spotify === sp);
      return (
        '<div class="row spRow"><div><strong>' +
        esc(sp.title) +
        "</strong><small>" +
        esc(sp.artist || sp.album || "Unknown artist") +
        '</small></div><span class="badge ' +
        (hit ? "ok" : "miss") +
        '">' +
        (hit ? "In library" : "Missing") +
        "</span></div>"
      );
    })
    .join("");
  modal(
    "Review Spotify playlist",
    '<label>Playlist title<input id="spName" type="text" maxlength="160" value="' +
      esc(parsed.name) +
      '"></label><p class="spSummary"><strong>' +
      matched.length +
      "</strong> of " +
      parsed.tracks.length +
      " matched in your local library" +
      (missing.length
        ? " · " + missing.length + " missing (import local files to complete)"
        : " · Ready to play offline") +
      '</p><div class="spList">' +
      rowsHtml +
      '</div><div class="modalFoot">' +
      (missing.length
        ? '<button id="spMissing">Export missing CSV</button>'
        : "") +
      '<button class="primary" id="spCreate">Create playlist</button></div>',
  );
  if ($("#spMissing")) {
    $("#spMissing").onclick = () => {
      const blob = new Blob([formatMissingCsv(missing)], {
        type: "text/csv;charset=utf-8",
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download =
        ($("#spName").value.trim() || "spotify-playlist")
          .replace(/[^a-z0-9-_]+/gi, "-")
          .replace(/^-|-$/g, "") + "-missing.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
  }
  const create = async () => {
    const name = $("#spName").value.trim();
    if (!name) return;
    const ok = $("#spCreate");
    ok.disabled = true;
    try {
      const id = uid();
      const changes = [["list", id, name]];
      for (const { track: t } of matched) changes.push(["add", id, t.id]);
      await commit(changes);
      close();
      nav("Playlist", id);
      toast(
        matched.length
          ? "Created playlist with " +
              matched.length +
              " matched song" +
              (matched.length === 1 ? "" : "s")
          : "Created empty playlist — import local files to add songs",
      );
    } catch (err) {
      ok.disabled = false;
      throw err;
    }
  };
  $("#spCreate").onclick = create;
  $("#spName").onkeydown = (e) => {
    if (e.key === "Enter") create();
  };
}
for (const id of ["files", "folder"])
  $("#" + id).onchange = async (e) => {
    const entries = [...e.target.files].map((file) => ({
      file,
      path: file.webkitRelativePath || file.name,
      name: file.name,
    }));
    e.target.value = "";
    if (entries.length) await preview(entries, id === "folder");
  };
const loadFile = async (e) =>
  e.file || (await fetch("/stage/" + e.stage)).blob();
async function preview(entries, folder) {
  busy = true;
  try {
    const inputs = entries.filter((e) =>
        /\.(mp3|aac|m4a|flac|wav)$/i.test(e.name),
      ),
      norm = (p) => p.replaceAll("\\", "/").toLowerCase(),
      paths = new Map(entries.map((e) => [norm(e.path), e])),
      tracks = [],
      errors = [];
    modal("Reading music", '<p id="reading"></p>');
    for (const [i, e] of inputs.entries()) {
      if (!dialog.open) return;
      $("#reading").textContent =
        i + 1 + " of " + inputs.length + " · " + e.name;
      const path = norm(e.path),
        base = path.replace(/\.[^.]+$/, ""),
        dir = path.slice(0, path.lastIndexOf("/") + 1),
        side = paths.get(base + ".lrc") || paths.get(base + ".txt"),
        cover =
          paths.get(base + ".jpg") ||
          paths.get(base + ".jpeg") ||
          paths.get(base + ".png") ||
          paths.get(dir + "cover.jpg") ||
          paths.get(dir + "cover.jpeg") ||
          paths.get(dir + "cover.png");
      try {
        const file = await loadFile(e),
          info = await inspect({
            name: e.name,
            file,
            lyrics: side && (await loadFile(side)),
            art: cover && (await loadFile(cover)),
          });
        tracks.push({ e, info });
      } catch (err) {
        errors.push(e.name + " (" + err.message + ")");
      }
    }
    if (!dialog.open) return;
    tracks.sort(
      (a, b) =>
        (a.info.number || 1e9) - (b.info.number || 1e9) ||
        a.e.path.localeCompare(b.e.path, undefined, { numeric: true }),
    );
    modal(
      "Review import",
      (errors.length
        ? "<p>Unreadable files: " + errors.map(esc).join(", ") + "</p>"
        : "") +
        (tracks.length
          ? (folder
              ? '<label>Playlist title<input id="targetName" type="text" value="' +
                esc(entries[0].path.replaceAll("\\", "/").split("/")[0]) +
                '"></label>'
              : '<label>Add to<select id="target"><option value="">Library only</option>' +
                lists()
                  .map(
                    (p) =>
                      '<option value="' +
                      esc(p.id) +
                      '" ' +
                      (p.id === detail ? "selected" : "") +
                      ">" +
                      esc(p.name) +
                      "</option>",
                  )
                  .join("") +
                "</select></label>") +
            '<div id="order"></div><div class="modalFoot"><button id="ok" class="primary">Import ' +
            tracks.length +
            " song" +
            (tracks.length === 1 ? "" : "s") +
            "</button></div>"
          : "<p>No readable audio files found.</p>"),
    );
    if (!tracks.length) return;
    sortRows($("#order"), tracks, (t) => t.info.title);
    $("#ok").onclick = async () => {
      const listId = folder ? uid() : $("#target").value,
        name = folder ? $("#targetName").value.trim() : "";
      if (folder && !name) return;
      const ops = folder ? [["list", listId, name]] : [];
      busy = true;
      try {
        modal("Importing music", '<p id="progress"></p>');
        for (const { e, info } of tracks) {
          if ($("#progress")) $("#progress").textContent = info.title;
          await saveBlob(info.id, await loadFile(e));
          await saveArt(info);
          ops.push(["track", info.id, info]);
          if (listId) ops.push(["add", listId, info.id]);
        }
        await commit(ops);
        close();
        if (listId) nav("Playlist", listId);
        toast("Import complete");
      } catch (err) {
        close();
        throw err;
      } finally {
        busy = false;
      }
    };
  } finally {
    busy = false;
  }
}
$("#import").onclick = importMusic;
$("#newList").onclick = newList;
function appearance() {
  modal("Appearance", '<div class="choices" id="choices"></div>');
  for (const mode of ["System", "Light", "Dark"])
    $("#choices").append(
      btn(mode, () => {
        localStorage.theme = mode;
        theme();
        close();
      }),
    );
}
const light = matchMedia("(prefers-color-scheme: light)");
function theme() {
  document.documentElement.classList.toggle(
    "light",
    localStorage.theme === "Light" ||
      ((localStorage.theme || "System") === "System" && light.matches),
  );
}
theme();
light.onchange = theme;
$("#theme").onclick = appearance;
async function pair() {
  if (phone) {
    modal(
      "Pair devices",
      '<p>Open Pair devices on your laptop, then scan its QR code.</p><div class="choices"><button id="scan">Scan laptop QR code</button><button id="appearance">Appearance</button></div>',
    );
    $("#scan").onclick = async () => {
      if (await native("pair")) {
        knownRemote.clear();
        close();
        sync();
      }
    };
    $("#appearance").onclick = appearance;
  } else {
    const p = await local("pair");
    modal(
      "Pair devices",
      '<p>Open mk-i on your phone and scan this code while both devices are on the same Wi-Fi.</p><img alt="Local pairing QR code" src="' +
        p.qr +
        '"><p>' +
        esc(p.host) +
        "</p>",
    );
  }
}
$("#pair").onclick = $("#mobilePair").onclick = $("#status").onclick = pair;
function save() {
  localStorage.transport = JSON.stringify(session);
}
function displayTrack() {
  const t = track();
  $$(".song").forEach((el) =>
    el.classList.toggle("playing", el.dataset.id === session.id),
  );
  $("#playingTitle").textContent = t?.title || "Nothing playing";
  $("#playingArtist").textContent = t?.artist || "Select a song";
  const art = $("#art"),
    cover = t?.cover && available.has(t.cover) ? t.cover : "";
  if (art.dataset.cover !== cover) {
    art.dataset.cover = cover;
    if (cover) {
      const img = new Image();
      img.alt = "";
      img.decoding = "async";
      const show = () => {
        if (art.dataset.cover !== cover) return;
        const previous = [...art.querySelectorAll("img")];
        art.append(img);
        requestAnimationFrame(() => img.classList.add("visible"));
        setTimeout(() => {
          if (art.dataset.cover !== cover) return;
          previous.forEach((old) => old.remove());
          art.querySelector("svg")?.remove();
        }, 180);
      };
      img.onload = () => {
        if (img.decode) img.decode().then(show, show);
        else show();
      };
      img.onerror = () => {
        if (art.dataset.cover === cover) {
          art.dataset.cover = "";
          art.innerHTML = icon("disc");
        }
      };
      img.src = objectUrl(cover);
    } else {
      art.innerHTML = icon("disc");
    }
  }
  if (t && "mediaSession" in navigator && !phone)
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: cover ? [{ src: objectUrl(cover), type: "image/jpeg" }] : [],
    });
  lyrics(t?.lyrics || "");
  position();
}
let lines = [];
function lyrics(words) {
  const el = $("#lyrics");
  if (el._words === words) return;
  el._words = words;
  lastLine = -2;
  following = true;
  $("#follow").hidden = true;
  lines = [];
  const off = Number(words.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0);
  for (const line of words.split(/\r?\n/)) {
    const matches = [...line.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    for (const m of matches)
      lines.push({
        at: Math.max(
          0,
          Number(m[1]) * 60 + Number(m[2].replace(":", ".")) - off / 1000,
        ),
        text: line.replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, "").trim(),
      });
  }
  lines.sort((a, b) => a.at - b.at);
  if (lines.length)
    el.innerHTML = lines.map((l) => "<div>" + esc(l.text) + "</div>").join("");
  else el.textContent = words || "No lyrics added.";
}
function paintSeek(val, max) {
  const seek = $("#seek");
  const pct = max > 0 ? Math.min(100, Math.max(0, (val / max) * 100)) : 0;
  seek.style.setProperty("--p", pct.toFixed(2) + "%");
}
function position() {
  const t = track(),
    p = session.pos || 0,
    dur = t?.duration || 1;
  $("#duration").textContent = fmt(t?.duration);
  if (!seeking) {
    $("#elapsed").textContent = fmt(p);
    $("#seek").max = dur;
    $("#seek").value = p;
    paintSeek(p, dur);
  }
  const play = $("[data-control=play]"),
    playState = playing ? "pause" : "play";
  if (play.dataset.state !== playState) {
    play.dataset.state = playState;
    play.innerHTML = icon(playState);
    play.ariaLabel = playing ? "Pause" : "Play";
  }
  let idx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].at <= p) {
      idx = i;
      break;
    }
  }
  if (idx !== lastLine) {
    $("#lyrics .current")?.classList.remove("current");
    const line = $("#lyrics").children[idx];
    line?.classList.add("current");
    if (line && following && document.body.classList.contains("expanded"))
      line.scrollIntoView({
        block: "nearest",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
    lastLine = idx;
  }
}
for (const evt of ["wheel", "touchmove", "pointerdown"])
  $("#lyrics").addEventListener(
    evt,
    () => {
      following = false;
      $("#follow").hidden = !lines.length;
    },
    { passive: true },
  );
$("#follow").onclick = () => {
  following = true;
  lastLine = -2;
  $("#follow").hidden = true;
  position();
};
function expanded(on) {
  document.body.classList.toggle("expanded", on);
  lastLine = -2;
  position();
}
$("#openPlayer").onclick =
  $("#art").onclick =
  $("#expand").onclick =
    () => expanded(true);
$("#closePlayer").onclick = $("#scrim").onclick = () => expanded(false);
$("#edit").onclick = () => editTrack(track());
window.goBack = () => {
  if (dialog.open) {
    close();
    return true;
  }
  if (document.body.classList.contains("expanded")) {
    expanded(false);
    return true;
  }
  if (page !== "Library") {
    nav("Library");
    return true;
  }
  return false;
};
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !dialog.open) expanded(false);
});
async function selectTrack(id, queue, pos = 0, autoplay = true) {
  if (!db.tracks.has(id) || !available.has(id)) return;
  const cleanQueue = queue.filter((i) => db.tracks.has(i) && available.has(i));
  session = {
    id,
    queue: cleanQueue.includes(id) ? cleanQueue : [id, ...cleanQueue],
    pos,
  };
  save();
  displayTrack();
  if (phone) {
    await native("load", {
      queue: session.queue.map((i) => {
        const t = db.tracks.get(i);
        return {
          id: i,
          title: t.title,
          artist: t.artist,
          album: t.album,
          cover: t.cover && available.has(t.cover) ? t.cover : "",
          duration: t.duration,
        };
      }),
      id,
      pos,
      play: autoplay,
    });
    playing = autoplay;
  } else {
    pendingSeek = pos > 0 ? pos : null;
    audio.src = objectUrl(id);
    if (autoplay)
      await audio.play().catch((e) => {
        if (e.name !== "AbortError") throw e;
      });
  }
  position();
}
async function control(action) {
  if (!track()) {
    const ids = all().map((t) => t.id);
    if (action === "play" && ids.length) await selectTrack(ids[0], ids);
    return;
  }
  if (phone) {
    await native("control", {
      action: action === "play" ? (playing ? "pause" : "resume") : action,
    });
    await phoneState();
    return;
  }
  if (action === "play") {
    if (audio.paused)
      await audio.play().catch((e) => {
        if (e.name !== "AbortError") throw e;
      });
    else audio.pause();
  } else if (action === "prev" && audio.currentTime > 3) {
    audio.currentTime = 0;
    session.pos = 0;
    save();
    position();
  } else {
    const q = session.queue.filter((i) => db.tracks.has(i) && available.has(i)),
      idx = q.indexOf(session.id),
      next = q[Math.max(0, idx + (action === "prev" ? -1 : 1))];
    if (next) await selectTrack(next, q);
    else if (action === "ended") {
      audio.pause();
      audio.currentTime = 0;
      session.pos = 0;
      playing = false;
      save();
      position();
    }
  }
}
$$("[data-control]").forEach(
  (b) => (b.onclick = () => control(b.dataset.control)),
);
audio.onloadedmetadata = () => {
  if (!phone && pendingSeek != null) {
    const target = Math.min(
      pendingSeek,
      Number.isFinite(audio.duration) ? audio.duration : pendingSeek,
    );
    pendingSeek = null;
    audio.currentTime = target;
  }
};
audio.onplay = () => {
  playing = true;
  position();
};
audio.onpause = () => {
  playing = false;
  position();
};
audio.onended = () => control("ended");
audio.onerror = () => {
  if (audio.getAttribute("src")) toast("This audio file could not be played.");
};
audio.ontimeupdate = () => {
  if (!phone && pendingSeek == null) {
    session.pos = audio.currentTime;
    save();
    position();
  }
};
$("#seek").oninput = (e) => {
  seeking = true;
  const val = +e.target.value;
  $("#elapsed").textContent = fmt(val);
  paintSeek(val, +e.target.max || 1);
};
$("#seek").onchange = async (e) => {
  session.pos = +e.target.value;
  seeking = false;
  pendingSeek = null;
  if (phone) await native("control", { action: "seek", pos: session.pos });
  else audio.currentTime = session.pos;
  save();
  position();
};
if (!phone && "mediaSession" in navigator) {
  for (const [key, fn] of Object.entries({
    play: () => {
      if (track() && audio.paused) audio.play().catch(() => {});
    },
    pause: () => audio.pause(),
    nexttrack: () => control("next"),
    previoustrack: () => control("prev"),
    seekto: (e) => {
      if (track() && Number.isFinite(e.seekTime)) {
        pendingSeek = null;
        audio.currentTime = e.seekTime;
        session.pos = e.seekTime;
        save();
        position();
      }
    },
  }))
    try {
      navigator.mediaSession.setActionHandler(key, fn);
    } catch {}
}
async function phoneState() {
  const s = await native("state");
  if (!s.id) return;
  const changed = session.id !== s.id;
  session = { ...session, ...s };
  playing = s.playing;
  save();
  if (changed) displayTrack();
  else position();
}
let syncing = false;
let knownRemote = new Set();
async function sync() {
  if (syncing || busy || document.hidden) return;
  syncing = true;
  const status = (s) => ($("#statusText").textContent = s);
  try {
    if (!phone) {
      await refresh();
      status(await local("status"));
      return;
    }
    if (!(await native("paired"))) {
      status("Unpaired");
      return;
    }
    const remote = (method, args = {}) => native("remote", { method, args }),
      merged = await remote("merge", {
        ops: ops.filter((op) => !knownRemote.has(op.id)),
        known: knownRemote.size,
      });
    if (merged) {
      const here = new Set(ops.map((op) => op.id));
      knownRemote = new Set(merged.map((op) => op.id));
      const next = await local("merge", {
        ops: merged.filter((op) => !here.has(op.id)),
      });
      fold(next, await local("inventory"));
    }
    const other = new Set(await remote("inventory")),
      needed = objects(db.tracks);
    const todo = [...needed].filter(
      ([id]) => available.has(id) !== other.has(id),
    );
    for (let i = 0; i < todo.length; i++) {
      const [id, size] = todo[i],
        songsLeft = todo.slice(i).filter(([k]) => db.tracks.has(k)).length,
        message = songsLeft
          ? "Syncing " + songsLeft + " song" + (songsLeft === 1 ? "" : "s")
          : "Syncing artwork";
      status(message);
      await remote("status", { text: message });
      await native("transfer", { id, size, upload: available.has(id) });
    }
    await refresh();
    status("Up to date");
    await remote("status", { text: "Up to date" });
  } catch (e) {
    status(phone ? "Waiting for laptop" : "Library unavailable");
  } finally {
    syncing = false;
  }
}
await refresh();
if (phone) {
  const s = await native("state");
  if (s.id && db.tracks.has(s.id)) {
    session = { ...session, ...s };
    playing = s.live && s.playing;
    if (s.live) displayTrack();
    else await selectTrack(session.id, session.queue, session.pos, false);
  } else if (track())
    await selectTrack(session.id, session.queue, session.pos, false);
  setInterval(() => {
    if (!document.hidden) phoneState();
  }, 450);
} else if (track())
  await selectTrack(session.id, session.queue, session.pos, false);
sync();
setInterval(sync, 5000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) sync();
});
