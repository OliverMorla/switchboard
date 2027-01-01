# Code signing

Release builds are unsigned until you add signing secrets to the GitHub repo. Each platform turns on by itself when its secrets are set. With none set, the release workflow builds and publishes unsigned installers, as it does today.

How it works: `electron-builder.config.cjs` loads `electron-builder.yml` and adds signing only for the secrets that are present. Empty secrets count as absent. The release workflow (`.github/workflows/release.yml`) passes each runner only its own platform's secrets. The build log prints one line saying what it will do, for example `signing  windows=Azure Trusted Signing  mac=unsigned (ad-hoc)  notarize=off`.

Costs below are approximate as of late 2026. Check current pricing before you buy.

## Windows

Pick one of the two options. If both are set, Azure wins.

### Option A: Azure Trusted Signing (recommended)

Microsoft now calls it **Azure Artifact Signing**. electron-builder still calls it Trusted Signing.

What it costs and who can use it:

- **Basic plan: about US$9.99 a month.** It includes 5,000 signatures a month, far more than a release needs. Premium is about US$99.99 a month and isn't needed.
- **Individuals:** only in the USA and Canada. The name and address on your Azure billing account (account type Individual) must match your government ID.
- **Organizations:** the USA, Canada, the EU, the UK and a few more countries (Australia, New Zealand, Japan, South Korea, Singapore, Switzerland, Norway and Israel at the time of writing). Microsoft asks for about three years of verifiable business history.
- Identity validation takes a few business days.
- No hardware token. Certificates are short-lived and renewed for you.

Set it up in the Azure portal ([quickstart](https://learn.microsoft.com/azure/artifact-signing/quickstart)):

1. Get an Azure subscription and register the `Microsoft.CodeSigning` resource provider.
2. Create an Artifact Signing account on the **Basic** plan. Note its region: it sets the endpoint, for example `https://eus.codesigning.azure.net` for East US.
3. Complete a **Public Trust** identity validation. This step only works in the portal.
4. Create a **Public Trust** certificate profile.
5. In Microsoft Entra ID, create an app registration and a client secret for it.
6. On the certificate profile (or the account), give that app the **Artifact Signing Certificate Profile Signer** role. Older pages call it "Trusted Signing Certificate Profile Signer".

Add these repository secrets (Settings → Secrets and variables → Actions). All seven are needed. If only some are set, the Windows build stops with a list of the missing names, instead of shipping unsigned.

| Secret | Value |
|---|---|
| `AZURE_TENANT_ID` | Directory (tenant) ID |
| `AZURE_CLIENT_ID` | The app registration's application (client) ID |
| `AZURE_CLIENT_SECRET` | The app registration's client secret |
| `AZURE_SIGNING_ENDPOINT` | The account's region endpoint, e.g. `https://eus.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT` | The Artifact Signing account name |
| `AZURE_SIGNING_PROFILE` | The certificate profile name |
| `AZURE_SIGNING_PUBLISHER` | The certificate's common name (CN): your validated legal name, exactly |

`AZURE_SIGNING_PUBLISHER` matters for updates. Installed apps check that each update is signed by this name. If it doesn't match the certificate's CN, updates fail to install. Keep it the same from one release to the next.

The client secret expires (after 2 years at most). Renew it before then, or the release build fails to sign.

### Option B: a classic code signing certificate

- **OV certificate:** roughly US$200–400 a year from a CA such as Sectigo, DigiCert or SSL.com.
- **EV certificate:** roughly US$400–600 a year. It no longer skips SmartScreen warnings, so it isn't worth the extra here.
- Since June 2023, new OV and EV certificates must keep the private key on hardware: a USB token or the CA's cloud HSM. They can't be exported as a `.pfx` file. A USB token can't be used from GitHub Actions. A CA's cloud signing service needs its own tool, which isn't wired up here.
- So this option suits a certificate you already have as an exportable `.pfx` (for example, one issued before June 2023). For a new certificate, use Option A.

Secrets:

| Secret | Value |
|---|---|
| `WIN_CSC_LINK` | The `.pfx`, base64-encoded (`base64 -w0 cert.pfx`) |
| `WIN_CSC_KEY_PASSWORD` | The `.pfx` password |

With either option, a new publisher still sees SmartScreen warnings at first. They fade as the signed app builds download reputation, usually over weeks.

## macOS

What it costs:

- **Apple Developer Program: US$99 a year.** Individuals or organizations. An organization needs a D-U-N-S number (free).
- Signing and notarization need nothing else.

Set it up:

1. Join the Apple Developer Program.
2. As the Account Holder, create a **Developer ID Application** certificate (Certificates, Identifiers & Profiles, or Xcode → Settings → Accounts → Manage Certificates).
3. In Keychain Access, export the certificate with its private key as a `.p12`, with a password.
4. For notarization, pick one:
   - **Apple ID:** create an app-specific password at [account.apple.com](https://account.apple.com). Find your Team ID under Membership details.
   - **API key (more robust):** in App Store Connect → Users and Access → Integrations → Team Keys, create a key with the Developer role. Download the `.p8` (you can only download it once). Note the Key ID and the Issuer ID.

Secrets:

| Secret | Value |
|---|---|
| `MAC_CSC_LINK` | The `.p12`, base64-encoded (`base64 -i cert.p12 \| tr -d '\n'`) |
| `MAC_CSC_KEY_PASSWORD` | The `.p12` password |
| `APPLE_ID` | Apple ID email (notarization with an Apple ID) |
| `APPLE_APP_SPECIFIC_PASSWORD` | The app-specific password |
| `APPLE_TEAM_ID` | The 10-character Team ID |
| `APPLE_API_KEY` | The whole text of the `.p8` file (notarization with an API key) |
| `APPLE_API_KEY_ID` | The key's Key ID |
| `APPLE_API_ISSUER` | The Issuer ID |

Set either the three `APPLE_ID…` secrets or the three `APPLE_API_…` secrets. A partial set stops the signed build. Without `MAC_CSC_LINK`, the Mac build stays unsigned (ad-hoc signed by `scripts/after-pack.cjs`, as today) and isn't notarized.

**Microphone on signed Macs:** signed builds use the hardened runtime, which blocks the microphone (dictation) unless the app has the `com.apple.security.device.audio-input` entitlement. electron-builder's default entitlements don't include it, so `resources/entitlements.mac.plist` (picked up from the build resources folder, used only when signing) adds it to Electron's usual three. Then test dictation and screen sharing on the signed build.

## Signing a local build

The same environment variables work on your own machine. `npm run dist:win` and `npm run dist:mac` use the same config. On Windows, set `WIN_CSC_LINK` (a path or base64) and `WIN_CSC_KEY_PASSWORD`, or the seven Azure variables. On a Mac, set `CSC_LINK` and `CSC_KEY_PASSWORD` (a Developer ID already in your keychain is also found on its own), plus the notarization variables. For `APPLE_API_KEY`, give the path to the `.p8` file.

### Your own Mac, without a Developer ID

macOS ties Screen Recording and Accessibility to an app's signature. An ad-hoc signature is new with every build, so after each update macOS forgets that Switchboard may see and use the screen, and the remote screen goes black until you allow it again. Building on your own Mac, sign with a self-made certificate instead; macOS then remembers the permissions across builds:

```bash
eval "$(scripts/mac-signing-cert.sh)"   # the first time it makes the certificate; after that it unlocks it
npm run dist:mac                         # scripts/after-pack.cjs signs with it ("signed with … (local certificate)")
```

The script keeps the certificate in its own keychain (`~/Library/Keychains/switchboard-signing.keychain-db`, not your login keychain), with a random password in `~/.config/switchboard/signing-keychain-password` that only you can read. It sets `SB_MAC_SIGN_IDENTITY` and `SB_MAC_SIGN_KEYCHAIN`, which `after-pack.cjs` reads; without them the build is ad-hoc signed, as before. Check with `codesign -dr - /Applications/Switchboard.app`: the requirement names `certificate leaf = H"…"`, the same for every build.

This isn't a Developer ID: other Macs still see an unidentified developer, and nothing is notarized. Allow Switchboard in System Settings → Privacy & Security → Screen & System Audio Recording and → Accessibility once after installing the first build signed this way. Updates from GitHub (ad-hoc signed) won't install over it, since macOS updates only an app signed the same way: update this Mac from your own builds.

## Check that it worked

Windows (PowerShell or a Developer Command Prompt):

```powershell
signtool verify /pa /v "Switchboard-Setup-<version>.exe"
Get-AuthenticodeSignature "Switchboard-Setup-<version>.exe" | Format-List Status, SignerCertificate
```

Expect `Successfully verified` and `Status: Valid`, with your name in the certificate subject. Also check the installed app: `C:\Users\<you>\AppData\Local\Programs\Switchboard\Switchboard.exe`. In Explorer, Properties → Digital Signatures shows the same.

macOS:

```bash
codesign -dv --verbose=4 /Applications/Switchboard.app   # Authority=Developer ID Application: <you> (<TEAMID>)
codesign --verify --deep --strict --verbose=2 /Applications/Switchboard.app
spctl -a -vvv -t install /Applications/Switchboard.app    # accepted, source=Notarized Developer ID
xcrun stapler validate /Applications/Switchboard.app      # The validate action worked!
```

An unsigned build shows `Signature=adhoc` from `codesign -dv` and `rejected` from `spctl`.

Once signing works on both platforms, update the Download section of the README: the first-launch workaround is no longer needed.
