# Switchboard's demo video and pictures

Everything in `docs/media` is made here, from real captures of the app. One command redoes it all:

```bash
npm install
DEMO_WORK=/somewhere/outside/the/repo npm run media
```

- `make.sh capture` builds the app as it is now, then records the clips and takes the pictures. `make.sh render` turns them into the video, the README loop and the framed phone pictures.
- **Sealed off.** Captures run in a sandbox (`capture/sandbox.sh`) with its own home folder, computer name and network. It can't reach a running Switchboard, and nothing of yours can show up in a picture.
- **The agents are stand-ins.** `capture/agent.mjs` draws each agent's screen and follows `capture/scenes.mjs`. No model is called and nothing signs in. The memory figures in the pictures are the app's own readings of these stand-ins. Claude Code's and Codex's are sized like the real ones; OpenCode's and Gemini's are a guess.
- **The cuts follow the recording.** Clips carry named moments and the pointer's path, and `src/scenes.ts` times every shot from those.
- `npm run studio` opens the video in Remotion Studio, after one `make.sh capture` and `make.sh assemble`.

Needs Linux or WSL with `bwrap`, `xvfb-run`, `ffmpeg`, Google Chrome, Playwright installed globally for Node (or `PLAYWRIGHT_DIR`), and the app's own `npm install`.

Fonts: Inter and JetBrains Mono, both under the SIL Open Font License (in `public/fonts`). The video has no sound. Remotion is free for individuals and companies of up to three people; larger ones need a [licence](https://www.remotion.dev/docs/license).
