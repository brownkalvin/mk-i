export function merge(...logs) {
  const unique = new Map(logs.flat().map((op) => [op.id, op]));
  return [...unique.values()].sort(
    (a, b) => a.clock - b.clock || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
export function library(log) {
  const tracks = new Map(),
    lists = new Map();
  for (const { kind, key, value } of merge(log)) {
    if (kind === "track")
      tracks.set(key, { ...value, ...tracks.get(key), id: key });
    if (kind === "edit" && tracks.has(key))
      Object.assign(tracks.get(key), value);
    if (kind === "delete") {
      tracks.delete(key);
      for (const p of lists.values()) p.ids = p.ids.filter((x) => x !== key);
    }
    if (kind === "list") {
      const p = lists.get(key) || { id: key, ids: [] };
      lists.set(key, { ...p, name: value });
    }
    const p = lists.get(key);
    if (!p) continue;
    if (kind === "add" && tracks.has(value) && !p.ids.includes(value))
      p.ids.push(value);
    if (kind === "remove") p.ids = p.ids.filter((x) => x !== value);
    if (kind === "order")
      p.ids = [
        ...new Set(value.filter((x) => p.ids.includes(x))),
        ...p.ids.filter((x) => !value.includes(x)),
      ];
  }
  return { tracks, lists };
}
export function objects(tracks) {
  const map = new Map();
  for (const t of tracks.values()) {
    map.set(t.id, t.size);
    if (t.cover && t.coverSize) map.set(t.cover, t.coverSize);
    if (t.thumbnail && t.thumbnailSize) map.set(t.thumbnail, t.thumbnailSize);
  }
  return map;
}
