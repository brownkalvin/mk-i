# mk-i

A local music player for Windows and Android. Audio and library edits stay on the devices.

## Windows

Double-click **mk-i.cmd** to open the player. This workspace includes the dependencies. For a fresh checkout, install Node.js 24 and run `npm ci` once while online. The launcher uses Microsoft Edge in an app window, with the default browser as a fallback. The library lives under `%LOCALAPPDATA%\mk-i`. Keep this folder when updating.

## Android

Install **dist/mk-i-android.apk** on the phone. This personal release build is signed with this laptop’s Android development key. Keep the key to install future updates over this copy.

## Music and sync

- **Import Music** accepts files or a folder. Include matching TXT or LRC files when selecting individual songs. A folder also picks up its cover.jpg and sidecars automatically. Review the order and destination before importing.
- **Transition from Spotify** (inside **Import Music**) recreates a Spotify playlist in **mk-i** by matching against tracks already in your local library and exporting a CSV checklist for any tracks you still need to import. Load an Exportify CSV or `playlist.json` offline (Windows & Android), paste a tracklist, or fetch via the official Spotify Web API on Windows (`SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`). You can also run `python scripts/spotify_transition.py --help` to export Spotify tracklists via the official API, organize owned local audio files in Spotify order (optionally converting to MP3 with `ffmpeg`), and bundle them into a folder or `.zip` archive ready for **mk-i**.
- Open **Pair devices** on Windows. On the phone, open **Devices → Scan laptop QR code**. Both devices must be on the same LAN. If Windows prompts for network access, allow the app on your private network. Sync uses TCP 43171 and advertises its address over mDNS.
- Keep the Windows player running and the Android app open for sync. Transfers resume from local partial files. The receiver checks the SHA-256 digest before publishing each audio or artwork file. Playback uses the verified device-local copy.
- Use a song’s **…** menu to manage playlists, replace artwork, paste lyrics or delete the track. Playback position and appearance belong to each device.

## Development

`npm run build` bundles the import worker and shared library model into the offline assets. `npm start` serves the Windows interface at `http://127.0.0.1:43170`. Press Ctrl+C to stop a foreground server.

`npm test` checks playlist convergence, duplicate imports, removal semantics, interrupted writes and content verification. `node test/desktop.e2e.mjs` runs the Windows browser smoke test with Chrome and an isolated temporary library. Set MKI_BROWSER to msedge to test Edge.

With JDK 17 and Android SDK 35 installed, run `android\gradlew.bat -p android assembleDebug assembleRelease`. The Gradle project packages the same assets as Windows. The release output requires signing before installation.

The physical Nothing Phone acceptance checks cover airplane-mode playback, lock-screen and headphone controls, QR pairing, Wi-Fi loss mid-transfer and frame timing during artwork-heavy scrolling and repeated player expansion.
