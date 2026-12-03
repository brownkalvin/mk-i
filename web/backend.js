export const phone = !!window.Native;
const pending = new Map();
let seq = 0;
window.nativeResult = (id, error, value) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (error) p.reject(Error(error));
  else p.resolve(value);
};
export function native(method, args = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    Native.call(id, method, JSON.stringify(args));
  });
}
export async function local(method, args = {}) {
  if (phone) return native(method, args);
  const r = await fetch("/api/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-mki": "1" },
    body: JSON.stringify(args),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error);
  return data;
}
export async function saveBlob(id, blob) {
  const state = await local("offset", { id });
  if (state.complete) return;
  for (let offset = state.offset; offset < blob.size; offset += 262144) {
    const chunk = blob.slice(offset, offset + 262144);
    const data = await new Promise((resolve, reject) => {
      const f = new FileReader();
      f.onerror = () => reject(f.error);
      f.onload = () => resolve(f.result.split(",")[1]);
      f.readAsDataURL(chunk);
    });
    await local("write", { id, offset, data, size: blob.size });
  }
}
export const objectUrl = (id) => "/object/" + encodeURIComponent(id);
