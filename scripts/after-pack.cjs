// electron-builder afterPack hook (macOS).
// 1. node-pty's prebuilt spawn-helper ships without its execute bit, and npm doesn't always
//    run the install script that fixes it. Without it, no terminal can start on a Mac.
// 2. Without a Developer ID, the packed app would carry Electron's now-broken signature, which
//    macOS reports as "damaged". An ad-hoc signature makes it open with the usual
//    "unidentified developer" prompt instead. A real identity (CSC_LINK) re-signs over this.
//    An ad-hoc signature is new with every build, so macOS forgets Screen Recording and
//    Accessibility after each update. Building on your own Mac, SB_MAC_SIGN_IDENTITY (and
//    SB_MAC_SIGN_KEYCHAIN) sign with a self-made certificate instead, which macOS remembers
//    across builds: scripts/mac-signing-cert.sh makes one (docs/signing.md).
// 3. The remote screen's mouse and keyboard on a Mac come from a small Swift helper
//    (resources/mac/sb-input.swift, src/main/mac-input.ts): compiled here for the build's
//    architecture into Contents/Resources/sb-input, and signed like the app, before it.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { Arch } = require('electron-builder')

/** Compile the input helper into the app for this build's architecture (Xcode's swiftc). */
function buildInputHelper(context, app) {
  const src = path.join(context.packager.projectDir, 'resources/mac/sb-input.swift')
  const out = path.join(app, 'Contents/Resources/sb-input')
  const cpu = context.arch === Arch.x64 ? 'x86_64' : 'arm64'
  execFileSync('xcrun', ['swiftc', '-O', '-target', `${cpu}-apple-macos12.0`, '-o', out, src], { stdio: 'inherit' })
  return out
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const prebuilds = path.join(app, 'Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds')
  if (fs.existsSync(prebuilds)) {
    for (const dir of fs.readdirSync(prebuilds)) {
      const helper = path.join(prebuilds, dir, 'spawn-helper')
      if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
    }
  }
  if (process.platform !== 'darwin') return
  const input = buildInputHelper(context, app)
  const identity = process.env.SB_MAC_SIGN_IDENTITY?.trim()
  const keychain = process.env.SB_MAC_SIGN_KEYCHAIN?.trim()
  const sign = identity ? [identity, ...(keychain ? ['--keychain', keychain] : [])] : ['-']
  // The helper first: --deep doesn't reach programs kept in Resources, only seals them.
  execFileSync('codesign', ['--force', '--sign', ...sign, input], { stdio: 'inherit' })
  execFileSync('codesign', ['--force', '--deep', '--sign', ...sign, app], { stdio: 'inherit' })
  if (identity) console.log(`  • signed  with ${identity} (local certificate)`)
}
