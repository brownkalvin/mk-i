const shapes = {
  library:
    '<rect x="3" y="4" width="4" height="16" rx="1"/><path d="M11 4v16m4-15 4 14"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  devices:
    '<rect x="2" y="4" width="15" height="12" rx="2"/><path d="M5 20h8"/><rect x="15" y="9" width="7" height="12" rx="1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/><path d="M6 12a6 6 0 0 1 6-6"/>',
  prev: '<path fill="currentColor" d="m18 5-10 7 10 7z"/><path d="M5 5v14"/>',
  next: '<path fill="currentColor" d="m6 5 10 7-10 7z"/><path d="M19 5v14"/>',
  play: '<path fill="currentColor" d="m7 4 12 8-12 8z"/>',
  pause: '<path fill="currentColor" d="M6 5h4v14H6zm8 0h4v14h-4z"/>',
  expand: '<path d="M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  music:
    '<path d="M9 17V6l11-2v11M9 9l11-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="17" cy="16" rx="3" ry="2"/>',
  list: '<path d="M3 6h14M3 11h10M3 16h6m8 0V9l4-1"/><ellipse cx="15" cy="17" rx="2" ry="1.5"/>',
  folder: '<path d="M3 6h7l2 2h9v12H3z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
};
export const icon = (n) =>
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">' +
  (shapes[n] || shapes.music) +
  "</svg>";
document
  .querySelectorAll("[data-icon]")
  .forEach((i) => (i.innerHTML = icon(i.dataset.icon)));
