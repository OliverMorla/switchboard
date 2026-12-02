import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '0.2.0' }, net: {} }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: { on: vi.fn() } } }))

import { commandsFor, vkOf } from '../src/main/input'
import { cmp } from '../src/main/updates'
import { parseRequest } from '../src/main/hub/inbox'
import { imageType } from '../src/main/hub/store'
import { deviceName } from '../src/renderer/src/lib/device'

describe('remote input', () => {
  it('maps keys to virtual-key codes', () => {
    expect(vkOf('Enter')).toBe(0x0d)
    expect(vkOf('a')).toBe(0x41)
    expect(vkOf('F5')).toBe(0x74)
    expect(vkOf('Nope')).toBeNull()
  })

  it('turns trackpad and keyboard events into SendInput lines', () => {
    expect(commandsFor({ k: 'move', dx: 3.6, dy: -99999 })).toEqual(['mouse 4 -4000 1 0'])
    expect(commandsFor({ k: 'click', b: 'right' })).toEqual(['mouse 0 0 8 0', 'mouse 0 0 16 0'])
    // An absolute spot needs the shared monitor's bounds; ScreenShare places it, never as a relative nudge.
    expect(commandsFor({ k: 'to', x: 0.5, y: 0.5 })).toEqual([])
    expect(commandsFor({ k: 'click', b: 'left', double: true })).toHaveLength(4)
    expect(commandsFor({ k: 'scroll', dy: 2 })).toEqual(['mouse 0 0 2048 -80'])
    expect(commandsFor({ k: 'text', s: 'hé' })).toEqual([`text ${Buffer.from('hé').toString('base64')}`])
    expect(commandsFor({ k: 'key', key: 'h', mods: ['win'] })).toEqual(['key 91 0 1', 'key 72 0 0', 'key 72 1 0', 'key 91 1 1'])
    expect(commandsFor({ k: 'key', key: 'ArrowUp' })).toEqual(['key 38 0 1', 'key 38 1 1'])
    expect(commandsFor({ k: 'key', key: '???' })).toEqual([])
  })
})

describe('updates', () => {
  it('compares versions numerically', () => {
    expect(cmp('0.10.0', '0.9.9')).toBe(1)
    expect(cmp('1.0.0', '1.0')).toBe(0)
    expect(cmp('0.1.0', '0.2.0')).toBe(-1)
  })
})

describe('inbox and images', () => {
  it('accepts only well-formed requests', () => {
    expect(parseRequest('{"session":"a","key":"k","cmd":"status","args":["x",1,{}]}')).toEqual({ session: 'a', key: 'k', cmd: 'status', args: ['x'], file: undefined })
    expect(parseRequest('{"session":1}')).toBeNull()
    expect(parseRequest('nope')).toBeNull()
  })

  it('knows images by their bytes, not their names', () => {
    expect(imageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]))?.ext).toBe('png')
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]))?.ext).toBe('jpg')
    expect(imageType(Buffer.from('<svg onload=alert(1)>....'))).toBeNull()
  })
})

describe('devices', () => {
  it('names devices plainly', () => {
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iPhone')
    expect(deviceName('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile')).toBe('Android phone')
    expect(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows PC')
  })
})
