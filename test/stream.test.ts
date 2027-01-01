import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '0.2.0' }, net: {} }))

import { commandsFor } from '../src/main/input'
import { padCommand } from '../src/main/gamepad'
import {
  cleanSettings,
  colorDefaults,
  modeDefaults,
  cleanSignal,
  isPadState,
  isScreenInput,
  orderCodecs,
  padFromGamepad,
  samePad,
  scancodeOf,
  targetMbps,
  targetSize,
  tuneAnswer,
  XB
} from '../src/shared/stream'

// The shape of a real Chrome answer: Opus, then VP8 (no fmtp), H.264 with fmtp and its RTX.
const ANSWER = [
  'v=0',
  'o=- 1 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 102 103',
  'a=rtpmap:96 VP8/90000',
  'a=rtpmap:102 H264/90000',
  'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
  'a=rtpmap:103 rtx/90000',
  'a=fmtp:103 apt=102',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  'a=sctp-port:5000',
  ''
].join('\r\n')

describe('stream settings', () => {
  it('replaces anything odd with defaults', () => {
    expect(cleanSettings({ mode: 'turbo', res: 999, fps: 75, mbps: 900, codec: 'hevc', audio: 'yes' })).toEqual({
      mode: 'balanced',
      color: '420',
      res: 0,
      fps: 60,
      mbps: 150,
      codec: 'auto',
      audio: false
    })
    expect(cleanSettings({ mode: 'gaming', res: 1440, fps: 120, mbps: 50.4, codec: 'av1', audio: true, fit: { w: 2560, h: 1600 } })).toEqual({
      mode: 'gaming',
      color: '420',
      res: 1440,
      fps: 120,
      mbps: 50,
      codec: 'av1',
      audio: true,
      fit: { w: 2560, h: 1600 }
    })
    expect(cleanSettings({ fit: { w: 10, h: 10 } }).fit).toBeUndefined()
  })

  it('keeps full color as its own setting, and carries over the old Sharp text mode', () => {
    // Saved before color was a setting: Sharp text was a mode.
    expect(cleanSettings({ mode: 'sharp', codec: 'auto', fps: 30 })).toMatchObject({ mode: 'balanced', color: '444', codec: 'vp9', fps: 30 })
    // 4:4:4 goes through WebCodecs as VP9 or AV1 only.
    expect(cleanSettings({ color: '444', codec: 'h264' }).codec).toBe('vp9')
    expect(cleanSettings({ color: '444', codec: 'av1', mode: 'gaming' })).toMatchObject({ mode: 'gaming', color: '444', codec: 'av1' })
    expect(cleanSettings({ color: 'rgb' }).color).toBe('420')
    expect(colorDefaults('444', { codec: 'h264' })).toEqual({ color: '444', codec: 'vp9' })
    expect(colorDefaults('444', { codec: 'av1' })).toEqual({ color: '444', codec: 'av1' })
    expect(colorDefaults('420', { codec: 'vp9' })).toEqual({ color: '420' })
  })

  it('gives Gaming at least 60 fps and sound, without lowering a faster choice', () => {
    expect(modeDefaults('gaming', { fps: 30 })).toEqual({ mode: 'gaming', fps: 60, audio: true })
    expect(modeDefaults('gaming', { fps: 120 })).toEqual({ mode: 'gaming', fps: 120, audio: true })
    expect(modeDefaults('balanced', { fps: 120 })).toEqual({ mode: 'balanced' })
  })

  it('never streams bigger than the monitor', () => {
    const native = { w: 3840, h: 2160 }
    expect(targetSize(native, { res: 0 })).toEqual(native)
    expect(targetSize(native, { res: 1440 })).toEqual({ w: 2560, h: 1440 })
    expect(targetSize({ w: 1920, h: 1080 }, { res: 2160 })).toEqual({ w: 1920, h: 1080 })
    // Fit a 2560×1600 laptop: limited by height, ratio kept, even sizes.
    expect(targetSize(native, { res: -1, fit: { w: 2560, h: 1600 } })).toEqual({ w: 2560, h: 1440 })
    expect(targetSize({ w: 1366, h: 768 }, { res: 720 })).toEqual({ w: 1280, h: 720 })
  })

  it('keeps a 5K or wider screen within what hardware video can encode and decode', () => {
    // A 5K Mac (2560×1440 points at @2x): exactly 4K, ratio kept.
    expect(targetSize({ w: 5120, h: 2880 }, { res: 0 })).toEqual({ w: 3840, h: 2160 })
    // Turned on its side, the same limit turned.
    expect(targetSize({ w: 2880, h: 5120 }, { res: 0 })).toEqual({ w: 2160, h: 3840 })
    // Super-wide 5120×1440: the long side decides.
    expect(targetSize({ w: 5120, h: 1440 }, { res: 0 })).toEqual({ w: 3840, h: 1080 })
    // A 6K display asked for 2160p still stops at 4K, and smaller screens are untouched.
    expect(targetSize({ w: 6016, h: 3384 }, { res: 2160 })).toEqual({ w: 3840, h: 2160 })
    expect(targetSize({ w: 2560, h: 1600 }, { res: 0 })).toEqual({ w: 2560, h: 1600 })
    expect(targetSize({ w: 3840, h: 2160 }, { res: 0 })).toEqual({ w: 3840, h: 2160 })
    // Every result fits H.264 level 5.2 (9,437,184 pixels, 4096 wide at most).
    for (const n of [{ w: 5120, h: 2880 }, { w: 7680, h: 4320 }, { w: 5120, h: 2160 }, { w: 3440, h: 1440 }]) {
      const t = targetSize(n, { res: 0 })
      expect(t.w * t.h).toBeLessThanOrEqual(9_437_184)
      expect(Math.max(t.w, t.h)).toBeLessThanOrEqual(4096)
    }
  })

  it('picks a bitrate from size and frame rate unless you set one', () => {
    expect(targetMbps({ mbps: 0, fps: 60, mode: 'gaming' }, { w: 2560, h: 1440 })).toBe(27)
    expect(targetMbps({ mbps: 0, fps: 30, mode: 'balanced' }, { w: 1280, h: 720 })).toBe(6)
    expect(targetMbps({ mbps: 0, fps: 120, mode: 'gaming' }, { w: 3840, h: 2160 })).toBe(80)
    expect(targetMbps({ mbps: 45, fps: 60, mode: 'gaming' }, { w: 3840, h: 2160 })).toBe(45)
  })
})

describe('SDP tuning', () => {
  const tuned = tuneAnswer(ANSWER, { startKbps: 27000, stereo: true })
  const lines = tuned.split('\r\n')

  it('starts every video codec at the target bitrate', () => {
    expect(lines).toContain('a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f;x-google-start-bitrate=27000;x-google-min-bitrate=1500;x-google-max-bitrate=250000')
    // VP8 had no fmtp: it gets one, inside the video section.
    const vp8 = lines.indexOf('a=fmtp:96 x-google-start-bitrate=27000;x-google-min-bitrate=1500;x-google-max-bitrate=250000')
    expect(vp8).toBeGreaterThan(lines.indexOf('m=video 9 UDP/TLS/RTP/SAVPF 96 102 103'))
    expect(vp8).toBeLessThan(lines.indexOf('m=application 9 UDP/DTLS/SCTP webrtc-datachannel'))
    // RTX is left alone.
    expect(lines).toContain('a=fmtp:103 apt=102')
  })

  it('sends stereo Opus', () => {
    expect(lines).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=256000')
  })

  it('keeps the SDP well formed and is safe to run twice', () => {
    expect(tuned.endsWith('\r\n')).toBe(true)
    expect(tuned).not.toContain('\r\n\r\n')
    const twice = tuneAnswer(tuned, { startKbps: 9000, stereo: true })
    expect(twice.match(/x-google-start-bitrate/g)).toHaveLength(2)
    expect(twice).toContain('x-google-start-bitrate=9000')
    expect(twice.match(/;stereo=1/g)).toHaveLength(1)
  })
})

describe('codec order', () => {
  const send = [
    { mimeType: 'video/VP8' },
    { mimeType: 'video/rtx' },
    { mimeType: 'video/H264', sdpFmtpLine: 'profile-level-id=42e01f' },
    { mimeType: 'video/H264', sdpFmtpLine: 'profile-level-id=4d001f' },
    { mimeType: 'video/AV1' },
    { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=0' }
  ]
  const all = ['video/H264', 'video/AV1', 'video/VP9', 'video/VP8']
  it('puts H.264 first on Auto, Main before Baseline, and support codecs last', () => {
    expect(orderCodecs(send, 'auto', all).map((c) => `${c.mimeType} ${c.sdpFmtpLine ?? ''}`.trim())).toEqual([
      'video/H264 profile-level-id=4d001f',
      'video/H264 profile-level-id=42e01f',
      'video/AV1',
      'video/VP9 profile-id=0',
      'video/VP8',
      'video/rtx'
    ])
  })
  it('puts your choice first, unless the viewer can’t decode it', () => {
    expect(orderCodecs(send, 'av1', all)[0]!.mimeType).toBe('video/AV1')
    expect(orderCodecs(send, 'av1', ['video/H264', 'video/VP8'])[0]!.mimeType).toBe('video/H264')
  })
})

describe('keyboard', () => {
  it('sends physical keys by scancode, with the extended flag where Windows needs it', () => {
    expect(scancodeOf('KeyW')).toEqual({ sc: 0x11, ext: false })
    expect(scancodeOf('Space')).toEqual({ sc: 0x39, ext: false })
    expect(scancodeOf('ArrowUp')).toEqual({ sc: 0x48, ext: true })
    expect(scancodeOf('ControlRight')).toEqual({ sc: 0x1d, ext: true })
    expect(scancodeOf('NumpadEnter')).toEqual({ sc: 0x1c, ext: true })
    expect(scancodeOf('Launch')).toBeNull()
    expect(commandsFor({ k: 'kb', sc: 0x11, down: true })).toEqual(['sc 17 0 0'])
    expect(commandsFor({ k: 'kb', sc: 0x48, ext: true, down: false })).toEqual(['sc 72 1 1'])
    expect(commandsFor({ k: 'kb', sc: 999, down: true })).toEqual([])
  })

  it('sends the middle and side mouse buttons, and smooth scrolling', () => {
    expect(commandsFor({ k: 'button', b: 'middle', down: true })).toEqual(['mouse 0 0 32 0'])
    expect(commandsFor({ k: 'button', b: 'back', down: false })).toEqual(['mouse 0 0 256 1'])
    expect(commandsFor({ k: 'button', b: 'forward', down: true })).toEqual(['mouse 0 0 128 2'])
    expect(commandsFor({ k: 'scroll', dy: 0.25 })).toEqual(['mouse 0 0 2048 -10'])
    expect(commandsFor({ k: 'scroll', dy: 0, dx: 1 })).toEqual(['mouse 0 0 4096 40'])
  })
})

describe('gamepads', () => {
  const pad = (over: Partial<{ buttons: number[]; axes: number[] }> = {}) => ({
    index: 0,
    mapping: 'standard',
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: (over.buttons ?? []).includes(i), value: (over.buttons ?? []).includes(i) ? 1 : 0 })),
    axes: over.axes ?? [0, 0, 0, 0]
  })

  it('maps the browser layout to an Xbox report, Y axes up', () => {
    const s = padFromGamepad(pad({ buttons: [0, 3, 12, 9, 6], axes: [1, 1, -1, -0.5] }), 2)
    expect(s.i).toBe(2)
    expect(s.b).toBe(XB.a | XB.y | XB.up | XB.start)
    expect(s.lt).toBe(255)
    expect(s.rt).toBe(0)
    expect([s.lx, s.ly, s.rx, s.ry]).toEqual([32767, -32767, -32768, 16384])
    expect(isPadState(s)).toBe(true)
    expect(padCommand(s)).toBe(`pad 2 ${s.b} 255 0 32767 -32767 -32768 16384`)
  })

  it('treats equal states as the same and rejects bad ones', () => {
    const a = padFromGamepad(pad(), 0)
    expect(samePad(a, padFromGamepad(pad(), 0))).toBe(true)
    expect(samePad(a, padFromGamepad(pad({ buttons: [1] }), 0))).toBe(false)
    expect(isPadState({ ...a, i: 4 })).toBe(false)
    expect(isPadState({ ...a, lx: 40000 })).toBe(false)
    expect(isPadState({ ...a, b: 1.5 })).toBe(false)
  })
})

describe('validation', () => {
  it('checks every input field, since input can come straight from a peer', () => {
    expect(isScreenInput({ k: 'kb', sc: 30, down: true })).toBe(true)
    expect(isScreenInput({ k: 'kb', sc: 30 })).toBe(false)
    expect(isScreenInput({ k: 'button', b: 'middle', down: false })).toBe(true)
    expect(isScreenInput({ k: 'button', b: 'nose', down: false })).toBe(false)
    expect(isScreenInput({ k: 'to', x: 'a', y: 1 })).toBe(false)
    expect(isScreenInput({ k: 'key', key: 'a', mods: ['hyper'] })).toBe(false)
    expect(isScreenInput({ k: 'exec', cmd: 'calc' })).toBe(false)
  })

  it('bounds signalling messages', () => {
    expect(cleanSignal({ kind: 'offer', sdp: 'v=0' })).toEqual({ kind: 'offer', sdp: 'v=0' })
    expect(cleanSignal({ kind: 'offer', sdp: 'x'.repeat(70_000) })).toBeNull()
    expect(cleanSignal({ kind: 'ice', c: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0, extra: 1 } })).toEqual({
      kind: 'ice',
      c: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 }
    })
    expect(cleanSignal({ kind: 'ice', c: null })).toEqual({ kind: 'ice', c: null })
    expect(cleanSignal({ kind: 'nope' })).toBeNull()
  })
})

describe('on-screen gamepad', async () => {
  const { dpadBits, stickAxes, TOUCH_SLOT } = await import('../src/renderer/src/components/TouchPad')
  const { XB, MAX_PADS } = await import('../src/shared/stream')

  it('uses the last slot, so plugged-in controllers keep theirs', () => {
    expect(TOUCH_SLOT).toBe(MAX_PADS - 1)
  })

  it('reads the D-pad in eight directions, with nothing at the middle', () => {
    expect(dpadBits(0, -40, 100)).toEqual([XB.up])
    expect(dpadBits(40, 0, 100)).toEqual([XB.right])
    expect(dpadBits(0, 40, 100)).toEqual([XB.down])
    expect(dpadBits(-40, 0, 100)).toEqual([XB.left])
    expect(dpadBits(30, -30, 100).sort()).toEqual([XB.up, XB.right].sort())
    expect(dpadBits(-30, 30, 100).sort()).toEqual([XB.down, XB.left].sort())
    expect(dpadBits(5, 5, 100)).toEqual([])
  })

  it('turns a thumb into stick axes: Y up, held to the circle, still in the dead zone', () => {
    expect(stickAxes(0, -1)).toMatchObject({ x: 0, y: 32767 })
    expect(stickAxes(1, 0)).toMatchObject({ x: 32767, y: 0 })
    expect(stickAxes(-1, 0)).toMatchObject({ x: -32768 })
    expect(stickAxes(0, 1)).toMatchObject({ y: -32768 })
    expect(stickAxes(0.05, 0.02)).toEqual({ x: 0, y: 0, nx: 0, ny: 0 })
    // Past the edge: the same as at the edge.
    const far = stickAxes(3, 4)
    expect(Math.hypot(far.nx, far.ny)).toBeCloseTo(1)
    expect(far.x).toBe(Math.round(0.6 * 32767))
  })
})
