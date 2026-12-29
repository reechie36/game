# Shuffall

Shuffall is a word puzzle game where falling letters are dragged into rows and turned into valid words. Clear rows before the stack reaches the danger line to keep playing.

**Play it: https://reechie36.github.io/game/** (works on phones, can be installed, plays offline)

## Features

- Three modes: Endless, Time Attack, and a Daily Challenge with the same letters for everyone
- Rarer words score more, in eight rarities
- Word Book that collects every word you make, with hints, sets and meanings
- Online leaderboards, with scores worked out and checked on the server
- Web version in vanilla JavaScript and Canvas, with no runtime dependencies
- Older desktop version in Python and Pygame

## Play it locally

### Web version

From the project root:

```bash
npm run dev
```

Then open:

```text
http://localhost:8080
```

You can also serve it with:

```bash
python3 -m http.server 8080
```

Run the tests (the smoke test needs Node 22+ and Chrome or Chromium):

```bash
npm test        # game rules, checked against the Python edition
npm run smoke   # plays the real page in headless Chrome

npm install             # once, for the next one only
npm run test:scores     # runs the Supabase scripts in a throwaway Postgres

node web/tools/simulate.mjs   # estimates how long Endless games last
```

Build the deployable site, with offline support, into `dist/` and try it:

```bash
npm run build
npm run preview
```

Pushing to `main` builds and deploys it to GitHub Pages.

### Desktop version

```bash
python -m venv .venv
source .venv/bin/activate   # or .venv\Scripts\activate on Windows
pip install pygame-ce pandas supabase python-dotenv
python main.py
```

## How to play

- Drag falling letters into empty spots in the grid
- Build a connected run of letters
- Press Space to confirm the word
- Valid words clear and score points
- Invalid words lock the run in red
- The stack rises over time, so keep clearing rows before the danger line hits

## Controls

- Left click + drag: move letters
- Space: confirm word
- P: pause / resume
- R: restart
- Esc: quit

## Project structure

- `web/`: browser version
- `python/`: Python game code
- `main.py`: desktop entry point
- `assets/`: fonts, sounds, and data files
- `supabase/`: database scripts, in the order they were run
- `DEPLOYMENT.md`: deployment guide
- `PORTING_PROCESS.md`: notes on the project evolution
- `READINESS.md`: an early readiness assessment, kept as history

## Deployment and leaderboard

Pushing to `main` deploys to GitHub Pages. See [DEPLOYMENT.md](DEPLOYMENT.md) for that and for the leaderboard database.

Optional Supabase leaderboard support can be enabled with environment variables for the project URL and anonymous key.

## Notes

This project is a small playable prototype and is designed to be easy to run locally. For more implementation detail, check the docs in [DEPLOYMENT.md](DEPLOYMENT.md) and [PORTING_PROCESS.md](PORTING_PROCESS.md).

