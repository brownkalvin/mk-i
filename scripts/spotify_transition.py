#!/usr/bin/env python3
"""
Spotify Playlist Transition Utility for mk-i.

Exports a Spotify playlist tracklist via the official Spotify Web API (or reads
an Exportify CSV / JSON / text tracklist), matches tracks against your own local
audio files, optionally converts owned non-MP3 files with ffmpeg, and packages
a ready-to-import playlist folder or ZIP archive for mk-i.

Zero external Python packages required (standard library only).
"""

from __future__ import annotations

import argparse
import base64
import csv
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".flac", ".wav"}
LYRIC_EXTS = (".lrc", ".txt")
COVER_NAMES = ("cover.jpg", "cover.jpeg", "cover.png")


def parse_playlist_id(raw: str) -> str:
    s = raw.strip()
    m = re.search(
        r"open\.spotify\.com/(?:intl-[a-z-]+/)?playlist/([A-Za-z0-9]{22})", s, re.I
    )
    if m:
        return m.group(1)
    m = re.match(r"^spotify:playlist:([A-Za-z0-9]{22})$", s, re.I)
    if m:
        return m.group(1)
    if re.match(r"^[A-Za-z0-9]{22}$", s):
        return s
    raise ValueError(f"Could not extract a Spotify playlist ID from: {raw!r}")


def normalize(text: str, strip_extras: bool = False) -> str:
    s = unicodedata.normalize("NFKD", text or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    if strip_extras:
        s = re.sub(
            r"\s*[\(\[](?:feat\.?|ft\.?|with|remaster(?:ed)?|radio edit|deluxe|bonus|explicit|clean|version|live|mono|stereo)[^\)\]]*[\)\]]",
            " ",
            s,
            flags=re.I,
        )
        s = re.sub(
            r"\s*-\s*(?:remaster(?:ed)?(?:\s*\d{4})?|single version|radio edit|album version|live).*$",
            " ",
            s,
            flags=re.I,
        )
        s = re.sub(r"\b(?:feat\.?|ft\.?)\s+.*$", " ", s, flags=re.I)
    s = s.replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', " ", name).strip().rstrip(".")
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:120] or "Untitled"


def fetch_spotify_playlist(
    playlist_url: str, client_id: str, client_secret: str
) -> dict:
    playlist_id = parse_playlist_id(playlist_url)
    if not client_id or not client_secret:
        raise ValueError(
            "Spotify Web API credentials required. Set SPOTIFY_CLIENT_ID and "
            "SPOTIFY_CLIENT_SECRET (from https://developer.spotify.com/dashboard) "
            "or pass --input with an Exportify CSV."
        )

    auth = base64.b64encode(f"{client_id}:{client_secret}".encode("utf-8")).decode(
        "ascii"
    )
    token_req = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=urllib.parse.urlencode({"grant_type": "client_credentials"}).encode(
            "utf-8"
        ),
        headers={
            "Authorization": f"Basic {auth}",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(token_req, timeout=20) as resp:
            token = json.loads(resp.read().decode("utf-8"))["access_token"]
    except urllib.error.HTTPError as e:
        raise RuntimeError(
            f"Spotify authentication failed (HTTP {e.code}). Check your Client ID and Secret."
        ) from e

    def api_get(url: str) -> dict:
        req = urllib.request.Request(
            url, headers={"Authorization": f"Bearer {token}"}, method="GET"
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))

    meta = api_get(
        f"https://api.spotify.com/v1/playlists/{playlist_id}?fields=name,tracks(items(track(name,artists(name),album(name))),next)"
    )
    name = meta.get("name") or "Spotify Playlist"
    tracks: list[dict] = []
    page = meta.get("tracks") or {}

    while True:
        for item in page.get("items") or []:
            t = item.get("track") if isinstance(item, dict) else None
            if not t or not t.get("name"):
                continue
            artists = ", ".join(
                a.get("name", "") for a in (t.get("artists") or []) if a.get("name")
            )
            album = (t.get("album") or {}).get("name", "")
            tracks.append({"title": t["name"], "artist": artists, "album": album})
        next_url = page.get("next")
        if not next_url:
            break
        page = api_get(next_url)

    return {"name": name, "tracks": tracks}


def load_tracklist_file(path: Path) -> dict:
    raw = path.read_text(encoding="utf-8-sig").strip()
    fallback_name = path.stem.replace("_", " ").replace("-", " ").strip() or "Playlist"
    if not raw:
        raise ValueError(f"Tracklist file is empty: {path}")

    if raw.startswith("{") or raw.startswith("["):
        data = json.loads(raw)
        name = data.get("name") if isinstance(data, dict) else None
        raw_items = (
            data
            if isinstance(data, list)
            else data.get("tracks", {}).get("items")
            if isinstance(data.get("tracks"), dict)
            else data.get("tracks") or data.get("items") or []
        )
        tracks = []
        for entry in raw_items:
            t = entry.get("track", entry) if isinstance(entry, dict) else None
            if not isinstance(t, dict):
                continue
            title = str(t.get("title") or t.get("name") or "").strip()
            artists = t.get("artists")
            if isinstance(artists, list):
                artist = ", ".join(
                    a if isinstance(a, str) else str(a.get("name", ""))
                    for a in artists
                    if a
                )
            else:
                artist = str(t.get("artist") or "").strip()
            album_val = t.get("album")
            album = (
                str(album_val.get("name", "")).strip()
                if isinstance(album_val, dict)
                else str(album_val or "").strip()
            )
            if title:
                tracks.append({"title": title, "artist": artist, "album": album})
        if not tracks:
            raise ValueError("No tracks found in JSON file")
        return {"name": name or fallback_name, "tracks": tracks}

    rows = list(csv.reader(raw.splitlines()))
    if len(rows) >= 2:
        headers = [h.strip().lower() for h in rows[0]]
        title_idx = next(
            (
                i
                for i, h in enumerate(headers)
                if h in {"track name", "title", "track", "song", "name"}
            ),
            -1,
        )
        artist_idx = next(
            (
                i
                for i, h in enumerate(headers)
                if h in {"artist name(s)", "artist", "artists", "artist name"}
            ),
            -1,
        )
        album_idx = next(
            (i for i, h in enumerate(headers) if h in {"album name", "album"}), -1
        )
        if title_idx >= 0:
            tracks = []
            for r in rows[1:]:
                if title_idx >= len(r):
                    continue
                title = r[title_idx].strip()
                if not title:
                    continue
                artist = (
                    r[artist_idx].replace(";", ", ").strip()
                    if 0 <= artist_idx < len(r)
                    else ""
                )
                album = r[album_idx].strip() if 0 <= album_idx < len(r) else ""
                tracks.append({"title": title, "artist": artist, "album": album})
            if tracks:
                return {"name": fallback_name, "tracks": tracks}

    tracks = []
    for line in raw.splitlines():
        line = re.sub(r"^\s*\d+[\.\)]\s*", "", line).strip()
        if not line:
            continue
        parts = re.split(r"\s+[-–—]\s+", line, maxsplit=1)
        if len(parts) == 2:
            tracks.append({"artist": parts[0].strip(), "title": parts[1].strip(), "album": ""})
        else:
            tracks.append({"artist": "", "title": line, "album": ""})
    if not tracks:
        raise ValueError("No tracks found in input file")
    return {"name": fallback_name, "tracks": tracks}


def scan_local_library(library_dir: Path) -> list[dict]:
    files = []
    for p in library_dir.rglob("*"):
        if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
            stem = p.stem
            # Strip leading track numbers like "01 - " or "01. "
            clean_stem = re.sub(r"^\s*\d+\s*[-._)]\s*", "", stem)
            files.append(
                {
                    "path": p,
                    "norm": normalize(clean_stem, False),
                    "clean": normalize(clean_stem, True),
                    "parent": normalize(p.parent.name, True),
                }
            )
    return files


def match_local_file(track: dict, local_files: list[dict]) -> Path | None:
    title = normalize(track["title"], False)
    clean_title = normalize(track["title"], True)
    artists = [
        normalize(a, True)
        for a in re.split(r"[,;&]|\bfeat\.?\b|\bft\.?\b", track.get("artist", ""), flags=re.I)
        if normalize(a, True)
    ]

    # Pass 1: filename contains both title and primary artist
    if artists:
        for f in local_files:
            hay = f"{f['clean']} {f['parent']}"
            if clean_title and clean_title in f["clean"] and any(a in hay for a in artists):
                return f["path"]

    # Pass 2: exact normalized stem match
    exact = [f for f in local_files if f["norm"] == title or (clean_title and f["clean"] == clean_title)]
    if len(exact) == 1:
        return exact[0]["path"]

    # Pass 3: unique substring title match
    if len(clean_title) >= 4:
        contains = [f for f in local_files if clean_title in f["clean"]]
        if len(contains) == 1:
            return contains[0]["path"]
    return None


def write_missing_csv(path: Path, missing: list[dict]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["Track Name", "Artist Name(s)", "Album Name"])
        for t in missing:
            writer.writerow([t.get("title", ""), t.get("artist", ""), t.get("album", "")])


def copy_or_convert(src: Path, dest_base: Path, convert_mp3: bool, track: dict, track_num: int) -> Path:
    if convert_mp3 and src.suffix.lower() != ".mp3":
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("--convert-mp3 requires ffmpeg on your PATH")
        dest = dest_base.with_suffix(".mp3")
        cmd = [
            ffmpeg,
            "-y",
            "-loglevel",
            "error",
            "-i",
            str(src),
            "-codec:a",
            "libmp3lame",
            "-q:a",
            "2",
            "-metadata",
            f"title={track.get('title', '')}",
            "-metadata",
            f"artist={track.get('artist', '')}",
            "-metadata",
            f"album={track.get('album', '')}",
            "-metadata",
            f"track={track_num}",
            str(dest),
        ]
        subprocess.run(cmd, check=True)
        return dest
    dest = dest_base.with_suffix(src.suffix.lower())
    shutil.copy2(src, dest)
    return dest


def export_bundle(
    playlist: dict,
    out_dir: Path,
    library_dir: Path | None,
    convert_mp3: bool,
    make_zip: bool,
) -> dict:
    folder_name = sanitize_filename(playlist["name"])
    target_dir = out_dir / folder_name
    target_dir.mkdir(parents=True, exist_ok=True)

    # Always write playlist.json for direct import into mk-i
    (target_dir / "playlist.json").write_text(
        json.dumps(playlist, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    matched_count = 0
    missing: list[dict] = []
    copied_cover = False

    if library_dir is not None:
        local_files = scan_local_library(library_dir)
        width = max(2, len(str(len(playlist["tracks"]))))
        for idx, track in enumerate(playlist["tracks"], start=1):
            hit = match_local_file(track, local_files)
            if not hit:
                missing.append(track)
                continue
            matched_count += 1
            label = (
                f"{idx:0{width}d} - {track['artist']} - {track['title']}"
                if track.get("artist")
                else f"{idx:0{width}d} - {track['title']}"
            )
            dest_base = target_dir / sanitize_filename(label)
            dest_audio = copy_or_convert(hit, dest_base, convert_mp3, track, idx)

            # Copy matching lyrics sidecar if present
            for ext in LYRIC_EXTS:
                side = hit.with_suffix(ext)
                if side.is_file():
                    shutil.copy2(side, dest_audio.with_suffix(ext))
                    break

            # Copy folder cover once if present
            if not copied_cover:
                for cname in COVER_NAMES:
                    cover = hit.parent / cname
                    if cover.is_file():
                        shutil.copy2(cover, target_dir / cover.name.lower())
                        copied_cover = True
                        break
    else:
        missing = list(playlist["tracks"])

    if missing:
        write_missing_csv(target_dir / "missing_tracks.csv", missing)

    zip_path: Path | None = None
    if make_zip:
        zip_path = out_dir / f"{folder_name}.zip"
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for item in sorted(target_dir.rglob("*")):
                if item.is_file():
                    zf.write(item, arcname=f"{folder_name}/{item.relative_to(target_dir)}")

    return {
        "name": playlist["name"],
        "total": len(playlist["tracks"]),
        "matched": matched_count,
        "missing": len(missing),
        "folder": str(target_dir),
        "zip": str(zip_path) if zip_path else None,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Transition a Spotify playlist into mk-i using official Spotify metadata and your own local audio files."
    )
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--url", help="Spotify playlist URL or URI (uses official Spotify Web API)")
    src.add_argument("--input", type=Path, help="Local Exportify CSV, JSON, or plain-text tracklist")
    parser.add_argument(
        "--client-id",
        default=os.environ.get("SPOTIFY_CLIENT_ID", ""),
        help="Spotify Web API Client ID (or set SPOTIFY_CLIENT_ID)",
    )
    parser.add_argument(
        "--client-secret",
        default=os.environ.get("SPOTIFY_CLIENT_SECRET", ""),
        help="Spotify Web API Client Secret (or set SPOTIFY_CLIENT_SECRET)",
    )
    parser.add_argument(
        "--library",
        type=Path,
        help="Folder of local audio files you own to match and organize into the playlist",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("playlist-export"),
        help="Output directory (default: ./playlist-export)",
    )
    parser.add_argument(
        "--convert-mp3",
        action="store_true",
        help="Convert matched local non-MP3 files (e.g. FLAC/WAV) to MP3 via ffmpeg",
    )
    parser.add_argument(
        "--zip",
        action="store_true",
        help="Also bundle the exported playlist folder into a .zip archive",
    )
    args = parser.parse_args(argv)

    if args.url:
        playlist = fetch_spotify_playlist(args.url, args.client_id, args.client_secret)
    else:
        playlist = load_tracklist_file(args.input)

    summary = export_bundle(
        playlist=playlist,
        out_dir=args.out,
        library_dir=args.library,
        convert_mp3=args.convert_mp3,
        make_zip=args.zip,
    )
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1)
