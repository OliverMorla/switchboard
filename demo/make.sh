#!/bin/bash
# Everything from scratch: npm run media
#   make.sh capture   build the app, record the clips and take the pictures (dark and light)
#   make.sh render    the video, the README loop and the framed pictures, into docs/media
# Raw footage stays in DEMO_WORK (default: a folder in /tmp), never in the repo.
set -euo pipefail
cd "$(dirname "$0")"; export DEMO_WORK="${DEMO_WORK:-${TMPDIR:-/tmp}/switchboard-demo}"; mkdir -p "$DEMO_WORK"
media=../docs/media; step="${1:-all}"; shift || true
if [[ $step == all || $step == capture ]]; then
  capture/build.sh
  DEMO_PX=3840 DEMO_THEME=dark capture/sandbox.sh clips.mjs
  for theme in dark light; do DEMO_THEME=$theme capture/sandbox.sh stills.mjs; done
fi
if [[ $step != capture ]]; then
  mkdir -p public/captures "$media"; cp "$DEMO_WORK"/out/{lines,mention,start,browser,editor,quota,desk,phone}.mp4 public/captures/; cp "$DEMO_WORK"/out/phone-*-{dark,light}.png public/captures/
  node -e 'const fs=require("fs"),d=process.argv[1],o={};for(const f of fs.readdirSync(d))if(f.endsWith(".json"))o[f.slice(0,-5)]=JSON.parse(fs.readFileSync(d+"/"+f));fs.writeFileSync("public/captures/tracks.json",JSON.stringify(o))' "$DEMO_WORK/out"
fi
if [[ $step == all || $step == render ]]; then
  for theme in dark light; do for n in lines mention groups start browser editor limit guide history; do cp "$DEMO_WORK/out/$n-$theme.png" "$media/"; done; npx remotion still Phones "$media/phone-$theme.png" --props="{\"theme\":\"$theme\"}" --log=error; done
  npx remotion render Demo "$media/switchboard-demo.mp4" --codec=h264 --crf=21 --x264-preset=slow --pixel-format=yuv420p --color-space=bt709 --muted --log=error
  npx remotion render Loop "$DEMO_WORK/loop.mp4" --codec=h264 --crf=8 --color-space=bt709 --muted --log=error
  ffmpeg -loglevel error -y -i "$DEMO_WORK/loop.mp4" -vf "fps=20,scale=1200:-2:flags=lanczos" -c:v libwebp_anim -quality 72 -compression_level 6 -preset drawing -loop 0 "$media/switchboard-loop.webp"
fi
