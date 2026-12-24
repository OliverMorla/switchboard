import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { chromeLoadPath, extAction, extensionFolder, wslDistro, wslUnc } from '../src/main/hub/ext-folder'

const WSL = { platform: 'linux' as const, release: '6.6.114.1-microsoft-standard-WSL2', env: { WSL_DISTRO_NAME: 'Ubuntu-24.04' } }
const LINUX = { platform: 'linux' as const, release: '6.8.0-49-generic', env: {} }
const WIN = { platform: 'win32' as const, release: '10.0.26100', env: {} }
const MAC = { platform: 'darwin' as const, release: '24.1.0', env: {} }

describe('the Chrome extension folder', () => {
  it('is browser-extension in the resources folder', () => {
    expect(extensionFolder('/opt/sb/resources')).toBe(path.join('/opt/sb/resources', 'browser-extension'))
  })

  it('is given to Chrome as it is on Windows', () => {
    const f = 'C:\\Users\\sam\\AppData\\Local\\Programs\\Switchboard\\resources\\app.asar.unpacked\\resources\\browser-extension'
    expect(chromeLoadPath(f, WIN)).toBe(f)
  })

  it('is given to Chrome as it is on the Mac', () => {
    const f = '/Applications/Switchboard.app/Contents/Resources/app.asar.unpacked/resources/browser-extension'
    expect(chromeLoadPath(f, MAC)).toBe(f)
  })

  it('is given as it is on plain Linux, where Chrome runs beside the hub', () => {
    expect(chromeLoadPath('/home/sam/sb/resources/browser-extension', LINUX)).toBe('/home/sam/sb/resources/browser-extension')
    expect(wslDistro(LINUX)).toBeUndefined()
  })

  it('becomes a \\\\wsl.localhost path when the hub runs in WSL', () => {
    expect(chromeLoadPath('/home/sam/projects/switchboard/resources/browser-extension', WSL)).toBe('\\\\wsl.localhost\\Ubuntu-24.04\\home\\sam\\projects\\switchboard\\resources\\browser-extension')
    expect(chromeLoadPath('/home/sam/sb/resources/browser-extension/', WSL)).toBe('\\\\wsl.localhost\\Ubuntu-24.04\\home\\sam\\sb\\resources\\browser-extension')
  })

  it('becomes the drive path when the WSL hub runs from a Windows drive', () => {
    expect(chromeLoadPath('/mnt/c/Users/sam/sb/resources/browser-extension', WSL)).toBe('C:\\Users\\sam\\sb\\resources\\browser-extension')
  })

  it('stays as it is in WSL without a usable distribution name', () => {
    expect(chromeLoadPath('/home/sam/x', { ...WSL, env: {} })).toBe('/home/sam/x')
    expect(chromeLoadPath('/home/sam/x', { ...WSL, env: { WSL_DISTRO_NAME: 'bad\\name' } })).toBe('/home/sam/x')
  })

  it('normalizes the WSL path before turning it into a Windows one', () => {
    expect(wslUnc('/home/sam/../sam//sb', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\sam\\sb')
  })
})

describe('what the window may ask main to do with it', () => {
  it('allows only the three actions', () => {
    expect(extAction('reveal')).toBe('reveal')
    expect(extAction('copy-folder')).toBe('copy-folder')
    expect(extAction('copy-address')).toBe('copy-address')
  })

  it('refuses anything else, paths and addresses included', () => {
    for (const bad of ['open', '/etc/passwd', 'C:\\Windows', 'chrome://settings', 'https://example.com', '', 'REVEAL', null, undefined, 1, {}, ['reveal']]) expect(extAction(bad)).toBeUndefined()
  })
})
