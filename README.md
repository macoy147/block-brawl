# Block Brawl

A minimalist multiplayer falling-block puzzle game for 1 player (practice) or 2–8 players on a local network (LAN) or over the internet.

## Features

- **Quick Room Codes**: Create a room and share a 4-character code, invite link, or QR code — no accounts required.
- **Voting**: 20-second vote for Map (`Standard 10×20`, `Tall 10×32`, `Wide 16×20`), Difficulty (`Easy`, `Normal`, `Hard`), and Attack Mode (`Everyone`, `Target`). Ties break randomly.
- **Guideline SRS Gameplay**: 7-bag shared sequence, Super Rotation System wall kicks, 0.5s lock delay, hold, landing preview, Quads, T-Spins, T-Spin Minis, Back-to-Back (+1), Combos, and Perfect Clears (+10).
- **Visible Attacks**: 2-second warning bar, max 8 rows rising per lock, independent random gaps per row, sender color & name tag, cancellation-first defense, and attack banners.
- **Soundboard & Emotes**: Keys `1–9` (top row or numpad) play original normalized soundboard clips while alive (5s cooldown, separate volume & mute). After elimination, keys `1–9` display 3-second emotes on your board.
- **Resilient Networking**: Instant local piece control, authoritative server for attacks/votes/cooldowns/eliminations, 30-second reconnection grace period while disconnected boards keep running, and a clear end screen if the host closes the server.

## Project Structure

- `shared/` — Game rules, SRS tables, 7-bag PRNG, attack calculations, `BoardEngine`, and protocol types
- `server/` — Node.js + Colyseus 0.18 multiplayer server and static frontend host
- `client/` — Phaser 4 rendering/input/audio + HTML/CSS lobby, voting, and results UI
- `scripts/` — Zero-dependency original audio generator (`npm run generate:sounds`)

## Controls

| Action | Key |
| --- | --- |
| Move Left / Right | `←` / `→` |
| Soft Drop | `↓` |
| Hard Drop | `Space` |
| Rotate CW | `↑` or `X` |
| Rotate CCW | `Z` or `Ctrl` |
| Hold | `C` or `Shift` |
| Target Opponent (Target Mode) | `Tab` or click their board |
| Soundboard (alive) / Emotes (eliminated) | `1`–`9` (top row or numpad) |

## Quick Start (Development)

```bash
npm install
npm run generate:sounds
npm run dev
```

- Client dev server: `http://localhost:5173`
- Game server: `http://localhost:2567`

## Hosting on a Local Network (LAN)

```bash
npm install
npm run build
npm start
```

The server listens on `0.0.0.0:2567` and prints every detected LAN address, such as `http://192.168.1.5:2567`. The lobby also displays a QR code for friends to scan.

- **Firewall**: On Windows, allow Node.js (or TCP port `2567`) through Windows Defender Firewall on Private networks so friends can connect.
- **Restricted Wi-Fi**: Some school or public networks block peer-to-peer device connections. Use a phone hotspot or home router as a fallback.

## Deploying Online

- **Docker**: `docker build -t block-brawl . && docker run -p 2567:2567 block-brawl`
- **Render**: Connect this repo and deploy using `render.yaml`.
- **VPS / Fly.io**: Run `npm ci && npm run build && npm start` with `PORT` set as needed.

## Verification

```bash
npm test
npm run build
```
