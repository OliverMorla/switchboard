import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { MonitorApp, parseHidTemps, parseMonitor, sane } from '../src/main/hub/temps'
import { macSpecs, windowsSpecs } from '../src/main/hub/specs'
import { parseWinSample } from '../src/main/hub/resources'

describe('temperatures', () => {
  it('reads the Windows helper’s, and drops sensors that aren’t there', () => {
    const s = parseWinSample('{"cpu":7,"gpus":[{"name":"RTX","pct":1,"used":1,"total":16771973120,"temp":30.7}],"disks":[{"name":"C:","total":10,"free":5,"temp":33},{"name":"D:","total":10,"free":5,"temp":0}]}')!
    expect(s.gpus[0]!.temp).toBe(31)
    expect(s.disks.map((d) => d.temp)).toEqual([33, undefined])
    expect([sane(undefined), sane(-273), sane(0), sane(999)]).toEqual([{}, {}, {}, {}])
  })
  it('takes the hottest spot of an Apple chip', () => {
    // From a real M5 Max: some sensors answer nonsense, and tcal is a calibration value.
    expect(parseHidTemps('PMU tdie13=26.0\nPMU tdie7=41.6\nPMU tdev8=-9201.1\nPMU tcal=51.8\nNAND CH0 temp=24.0\n')).toEqual({ chip: 42, disk: 24 })
    expect(parseHidTemps('pACC MTR Temp Sensor0=50.1\nGPU MTR Temp Sensor1=44.2\n')).toEqual({ chip: 50, gpu: 44 })
    expect(parseHidTemps('')).toEqual({})
  })
  const tree = (...list: object[]): string => JSON.stringify({ Text: 'Sensor', Children: [{ Text: 'PC', Children: [{ Text: 'Ryzen', Children: [{ Text: 'Temperatures', Children: list }] }] }] })
  it('finds the processor in Libre Hardware Monitor', () => {
    expect(parseMonitor(tree({ Text: 'CCD1 (Tdie)', SensorId: '/gpu-nvidia/0/temperature/3', Value: '80.0 °C' }, { Text: 'Core (Tctl/Tdie)', SensorId: '/amdcpu/0/temperature/2', Value: '61,4 °C' }))).toBe(61)
    expect(parseMonitor(tree({ Text: 'Core #1 Distance to TjMax', SensorId: '/intelcpu/0/temperature/9', Value: '90 °C' }, { Text: 'Core #1', SensorId: '/intelcpu/0/temperature/0', Value: '50.0 °C' }))).toBe(50)
    expect(parseMonitor('<html>')).toBeUndefined()
  })
  it('asks it, and waits a minute when it isn’t there', async () => {
    let asked = 0
    const srv = http.createServer((_q, r) => (asked++, r.end(tree({ Text: 'CPU Package', SensorId: '/intelcpu/0/temperature/8', Value: '55.0 °C' }))))
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const port = (srv.address() as { port: number }).port
    const app = new MonitorApp(port)
    expect(await app.cpuTemp()).toBe(55)
    srv.close()
    srv.closeAllConnections()
    expect(await app.cpuTemp()).toBeUndefined()
    expect(await app.cpuTemp()).toBeUndefined()
    expect(asked).toBe(1)
  })
})

describe('system specs', () => {
  it('reads a Windows PC, and points out what holds games back', () => {
    const s = windowsSpecs({
      system: { Manufacturer: 'To Be Filled By O.E.M.', Model: 'System Product Name' },
      os: { name: 'Microsoft Windows 11 Pro', build: '26300', version: '26H2' },
      cpu: [{ Name: 'AMD Ryzen 7 9800X3D 8-Core Processor           ', NumberOfCores: 8, NumberOfLogicalProcessors: 16, MaxClockSpeed: 4701 }],
      ram: [{ Capacity: 34359738368, Speed: 6000, ConfiguredClockSpeed: 4800, SMBIOSMemoryType: 34 }],
      gpu: [{ Name: 'Parsec Virtual Display Adapter', DriverVersion: '0.45', PNPDeviceID: 'ROOT\\DISPLAY' }, { Name: 'NVIDIA GeForce RTX 5070 Ti', DriverVersion: '32.0.16.2147', PNPDeviceID: 'PCI\\VEN_10DE' }],
      vram: [{ name: 'NVIDIA GeForce RTX 5070 Ti', bytes: 17094934528 }],
      screens: [{ name: 'Generic PnP Monitor', code: 'MSI3CA8', width: 2560, height: 1440, hz: 60, max: 180, primary: true }],
      models: [{ code: 'MSI3CA8', name: 'MAG 274QRF' }],
      integrity: true
    })
    const row = (g: string, l: string): string | undefined => s.groups.find((x) => x.title === g)?.rows.find((r) => r.label === l)?.value
    expect(row('Computer', 'Model')).toBeUndefined()
    expect(row('Computer', 'System')).toBe('Windows 11 Pro 26H2 (build 26300)')
    expect(row('Memory', 'Speed')).toBe('DDR5, 4800 MT/s')
    expect(s.groups.find((g) => g.title === 'Graphics')!.rows).toEqual([{ label: 'NVIDIA GeForce RTX 5070 Ti', value: '16 GB, driver 621.47' }])
    expect(row('Screens', 'MAG 274QRF')).toBe('2560 × 1440, 60 Hz (up to 180)')
    expect(s.tips.map((t) => t.title)).toEqual(['MAG 274QRF runs at 60 Hz but can do 180 Hz', 'Memory runs at 4800 MT/s, below its 6000 MT/s', 'There’s only one memory stick', 'Memory integrity is on'])
  })
  it('reads a Mac without its serial numbers', () => {
    const profiler = JSON.stringify({ SPHardwareDataType: [{ machine_name: 'Mac Studio', chip_type: 'Apple M5 Max', number_processors: 'proc 18:6:12:0', physical_memory: '64 GB', serial_number: 'SECRET1' }], SPDisplaysDataType: [{ sppci_model: 'Apple M5 Max', sppci_cores: '40', spdisplays_mtlgpufamilysupport: 'spdisplays_metal4', spdisplays_ndrvs: [{ _name: 'XF320QK P0', _spdisplays_resolution: '2560 x 1440 @ 144.00Hz', '_spdisplays_display-serial-number': 'SECRET2' }] }] })
    const s = macSpecs({ profiler, version: '27.0.1\n', perf: '6\n', efficient: '12\n', power: ' lowpowermode         1\n' })
    expect(JSON.stringify(s)).not.toContain('SECRET')
    expect(s.groups.find((g) => g.title === 'Screens')!.rows[0]!.value).toBe('2560 × 1440, 144 Hz')
    expect(s.groups.find((g) => g.title === 'Processor')!.rows[1]!.value).toBe('18 cores (6 of the fastest kind, 12 others)')
    expect(s.tips[0]!.title).toBe('Low Power Mode is on')
    expect(macSpecs({ profiler: '', version: '', perf: '', efficient: '', power: '' }).tips).toEqual([])
  })
})
