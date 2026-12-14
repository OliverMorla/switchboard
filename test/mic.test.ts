import { describe, expect, it } from 'vitest'
import { MAC_MIC, micAnswer, micCommand, setSystemMic, WIN_MIC } from '../src/main/mic'
import { readMics } from '../src/renderer/src/lib/mic'

const mic = (deviceId: string, label: string) => ({ kind: 'audioinput' as const, deviceId, label, groupId: '' })

describe('the system’s microphone', () => {
  it('is read from the copy browsers list as "default"', () => {
    const r = readMics([
      mic('default', 'Default - Microphone (HD Webcam) (1234:0001)'),
      mic('communications', 'Communications - Microphone (HD Webcam) (1234:0001)'),
      mic('a', 'Line In (Capture Card) (1234:0002)'),
      mic('b', 'Microphone (HD Webcam) (1234:0001)'),
      { ...mic('c', 'Speakers'), kind: 'audiooutput' }
    ])
    expect(r.system).toBe('Microphone (HD Webcam)')
    expect(r.list).toEqual([
      { id: 'a', name: 'Line In (Capture Card)' },
      { id: 'b', name: 'Microphone (HD Webcam)' }
    ])
  })

  it('reads a translated "default", and stays unknown where the browser doesn’t say', () => {
    expect(readMics([mic('default', 'Standard - AirPods (Bluetooth)'), mic('a', 'AirPods (Bluetooth)')]).system).toBe('AirPods (Bluetooth)')
    expect(readMics([mic('a', '')])).toEqual({ list: [{ id: 'a', name: 'Microphone 1' }], system: undefined })
  })

  it('never puts the name in the command', async () => {
    for (const p of ['win32', 'darwin'] as const) expect(micCommand(p)!.args.join(' ').length).toBeLessThan(30_000)
    expect(WIN_MIC).toContain('$env:SB_MIC')
    expect(MAC_MIC).toContain("objectForKey('SB_MIC')")
    expect(micCommand('linux')).toBeUndefined()
    for (const bad of [undefined, 3, '', 'a\0b', 'x'.repeat(301)]) expect(await setSystemMic(bad, 'win32')).toBeTruthy()
  })

  it('says what went wrong', () => {
    expect(micAnswer('ok\r\n')).toBeUndefined()
    expect(micAnswer('missing')).toContain('plugged in')
    expect(micAnswer('twins')).toContain('Two microphones')
    expect(micAnswer('')).toContain('sound settings')
  })
})
