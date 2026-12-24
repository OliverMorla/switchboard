import { describe, expect, it } from 'vitest'
import type { BrowserInfo } from '../src/shared/protocol'
import { chromeState, needsReload, newer } from '../src/shared/chrome-ext'

const info = (o: Partial<BrowserInfo> = {}): BrowserInfo => ({ connected: false, browsers: [], alwaysAsk: [], alwaysAskEdited: false, ...o })
const browser = (o: Partial<BrowserInfo['browsers'][number]> = {}): BrowserInfo['browsers'][number] => ({ id: 'b1', name: 'work', at: 1, connected: true, sites: 'ask', canAllowAll: true, ...o })

describe('versions', () => {
  it('compares them number by number', () => {
    expect(newer('0.6.1', '0.6.0')).toBe(true)
    expect(newer('0.6.0', '0.5.12')).toBe(true)
    expect(newer('0.5.12', '0.6.0')).toBe(false)
    expect(newer('0.6', '0.6.0')).toBe(false)
    expect(newer('1.0', '0.99.99')).toBe(true)
  })
})

describe('where the Chrome extension stands', () => {
  it('is elsewhere when the hub sends nothing (another computer, or not the managing profile)', () => {
    expect(chromeState(undefined)).toMatchObject({ stage: 'elsewhere', due: false })
  })

  it('is missing with nothing paired, loaded or waiting', () => {
    expect(chromeState(info())).toMatchObject({ stage: 'missing', label: 'Not installed', due: true, done: false })
    expect(chromeState(info({ unpaired: [{ name: 'work', dir: 'Default', has: false }] })).stage).toBe('missing')
  })

  it('is loaded once an extension waits for a code, or a profile has it', () => {
    expect(chromeState(info({ waiting: 1 }))).toMatchObject({ stage: 'loaded', due: true })
    expect(chromeState(info({ unpaired: [{ name: 'work', dir: 'Default', has: true }] })).stage).toBe('loaded')
  })

  it('is paired, and no longer due, once a profile is', () => {
    expect(chromeState(info({ browsers: [browser({ ext: '0.6.1' })], latest: '0.6.1' }))).toMatchObject({ stage: 'paired', label: 'Paired', due: false, done: true })
    expect(chromeState(info({ browsers: [browser(), browser({ id: 'b2' })] })).label).toBe('2 profiles paired')
  })

  it('is due a reload when a connected one can’t update itself', () => {
    const old = browser({ ext: '0.6.0' })
    expect(needsReload(old, '0.6.1')).toBe(true)
    expect(chromeState(info({ browsers: [old], latest: '0.6.1' }))).toMatchObject({ stage: 'reload', due: true })
  })

  it('isn’t due a reload when the extension updates itself, is current, or isn’t connected', () => {
    expect(needsReload(browser({ ext: '0.6.1' }), '0.6.2')).toBe(false)
    expect(needsReload(browser({ ext: '0.6.1' }), '0.6.1')).toBe(false)
    expect(needsReload(browser({ ext: '0.5.0', connected: false }), '0.6.1')).toBe(false)
    expect(needsReload(browser({ ext: undefined }), '0.6.1')).toBe(false)
    expect(needsReload(browser({ ext: '0.6.0' }), undefined)).toBe(false)
  })
})
