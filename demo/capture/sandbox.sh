#!/bin/bash
# Runs a capture script inside a sealed-off Linux: its own home, hostname, process list and network.
# Nothing from this computer can appear in a picture, and the demo hub can't reach a real one.
#   sandbox.sh <script.mjs> [args…]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$here/../.." && pwd)"
: "${DEMO_WORK:?set DEMO_WORK to a folder outside the repo}"
node_dir="$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")"
playwright="${PLAYWRIGHT_DIR:-$node_dir/lib/node_modules/playwright}"
W="$DEMO_WORK"; mkdir -p "$W"/{home,out,etc}
printf 'dev:x:1000:1000:Dev:/home/dev:/bin/bash\n' > "$W/etc/passwd"; printf 'dev:x:1000:\n' > "$W/etc/group"; printf '127.0.0.1 localhost studio\n' > "$W/etc/hosts"
node -e 'const p=require(process.argv[1]);require("fs").writeFileSync(process.argv[2],JSON.stringify({name:p.name,productName:p.productName,version:p.version,main:"./out/main/index.js"}))' "$repo/package.json" "$W/app/package.json"
px="${DEMO_PX:-1920}"; size="${px}x$((px * 9 / 16))"
exec bwrap --unshare-all --die-with-parent --hostname studio --uid 1000 --gid 1000 --clearenv \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/sbin /sbin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --dir /etc --ro-bind "$W/etc/passwd" /etc/passwd --ro-bind "$W/etc/group" /etc/group --ro-bind "$W/etc/hosts" /etc/hosts \
  --ro-bind-try /etc/fonts /etc/fonts --ro-bind-try /etc/alternatives /etc/alternatives --ro-bind-try /etc/ssl /etc/ssl --ro-bind-try /etc/ld.so.cache /etc/ld.so.cache --ro-bind-try /etc/X11 /etc/X11 --ro-bind-try /etc/bash.bashrc /etc/bash.bashrc --ro-bind-try /etc/localtime /etc/localtime \
  --proc /proc --dev /dev --tmpfs /dev/shm --tmpfs /tmp --tmpfs /run --dir /run/user/1000 \
  --bind "$W/home" /home/dev \
  --ro-bind "$node_dir" /opt/node --ro-bind-try "$playwright" /opt/playwright --ro-bind-try /opt/google /opt/google \
  --dir /opt/switchboard --ro-bind "$W/app/package.json" /opt/switchboard/package.json --ro-bind "$W/app/out" /opt/switchboard/out \
  --ro-bind "$repo/resources" /opt/switchboard/resources --ro-bind "$repo/node_modules" /opt/switchboard/node_modules \
  --ro-bind "$here" /opt/capture --bind "$W/out" /out \
  --setenv HOME /home/dev --setenv USER dev --setenv LOGNAME dev --setenv SHELL /bin/bash --setenv LANG C.UTF-8 --setenv XDG_RUNTIME_DIR /run/user/1000 \
  --setenv PATH /home/dev/.local/bin:/opt/node/bin:/usr/bin:/bin --setenv DEMO_THEME "${DEMO_THEME:-dark}" --setenv DEMO_PX "$px" --setenv DEMO_FPS "${DEMO_FPS:-30}" \
  --chdir /opt/capture \
  xvfb-run -a -s "-screen 0 ${size}x24 -nolisten tcp" node "$@"
