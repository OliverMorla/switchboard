// electron-builder afterPack hook (macOS).
// 1. node-pty's prebuilt spawn-helper ships without its execute bit, and npm doesn't always
//    run the install script that fixes it. Without it, no terminal can start on a Mac.
// 2. Without a Developer ID, the packed app would carry Electron's now-broken signature, which
//    macOS reports as "damaged". An ad-hoc signature makes it open with the usual
//    "unidentified developer" prompt instead. A real identity (CSC_LINK) re-signs over this.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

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
  if (process.platform === 'darwin') execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
}
