// electron-builder config: electron-builder.yml, plus code signing only when its secrets are set.
// Without any secrets the build is unsigned, exactly as with the YAML alone. See docs/signing.md.
//
// - Windows, Azure Trusted Signing (Artifact Signing): AZURE_TENANT_ID, AZURE_CLIENT_ID,
//   AZURE_CLIENT_SECRET, AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE and
//   AZURE_SIGNING_PUBLISHER. All or none: a partial set stops the build instead of shipping unsigned.
// - Windows, a .pfx certificate: WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD (or CSC_LINK / CSC_KEY_PASSWORD).
//   Read by electron-builder itself. Azure wins when both are set.
// - macOS: CSC_LINK / CSC_KEY_PASSWORD (Developer ID Application .p12), then notarization with
//   APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID or APPLE_API_KEY / APPLE_API_KEY_ID /
//   APPLE_API_ISSUER. Read by electron-builder itself.
const fs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')

const config = YAML.parse(fs.readFileSync(path.join(__dirname, 'electron-builder.yml'), 'utf8'))

const AZURE_AUTH = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET']
const AZURE_SIGNING = ['AZURE_SIGNING_ENDPOINT', 'AZURE_SIGNING_ACCOUNT', 'AZURE_SIGNING_PROFILE', 'AZURE_SIGNING_PUBLISHER']
const SIGNING_ENV = [
  ...AZURE_AUTH,
  ...AZURE_SIGNING,
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
]

// A secret that isn't configured reaches CI as an empty string. electron-builder treats an empty
// CSC_LINK as "the current folder", so empty means absent.
for (const name of SIGNING_ENV) {
  if (process.env[name] != null && process.env[name].trim() === '') delete process.env[name]
}
const has = (name) => process.env[name] != null

if (AZURE_SIGNING.some(has)) {
  const missing = [...AZURE_AUTH, ...AZURE_SIGNING].filter((name) => !has(name))
  if (missing.length > 0) throw new Error(`Azure Trusted Signing is half set up. Missing: ${missing.join(', ')}`)
  config.win = {
    ...config.win,
    azureSignOptions: {
      // Must match the certificate's CN exactly: installed apps check updates against it.
      publisherName: process.env.AZURE_SIGNING_PUBLISHER,
      endpoint: process.env.AZURE_SIGNING_ENDPOINT,
      codeSigningAccountName: process.env.AZURE_SIGNING_ACCOUNT,
      certificateProfileName: process.env.AZURE_SIGNING_PROFILE,
    },
  }
}

const win = config.win.azureSignOptions ? 'Azure Trusted Signing' : has('WIN_CSC_LINK') || has('CSC_LINK') ? 'certificate' : 'unsigned'
const mac = has('CSC_LINK') || has('CSC_NAME') ? 'Developer ID' : 'unsigned (ad-hoc)'
const notarize = has('APPLE_ID') ? 'Apple ID' : has('APPLE_API_KEY') ? 'API key' : 'off'
console.log(`  • signing  windows=${win}  mac=${mac}  notarize=${mac === 'Developer ID' ? notarize : 'off'}`)

module.exports = config
