import { beforeAll, describe, expect, it } from 'vitest'
import type { ChatItem, ScreenMenu } from '../src/shared/protocol'
import { PULL_AT, PULL_MAX, pulled } from '../src/renderer/src/lib/pull'
import { Endpointer, mergeResults, needsTap, sayChunks, speakable, speakMenu, spokenChoice, spokenCommand } from '../src/renderer/src/lib/speakable'

describe('what voice mode may approve', () => {
  const menu = (question: string, context?: string, ...labels: string[]): ScreenMenu => ({ question, ...(context && { context }), options: (labels.length ? labels : ['Yes', 'No']).map((label) => ({ label })), at: 0, numbered: true })
  it('takes a yes to something harmless that was read out', () => {
    expect(needsTap(menu('Do you want to proceed?', 'Bash command\nnpm test'), 1)).toBe(false)
    expect(needsTap(menu('Which colour?', undefined, 'Black', 'White'), 1)).toBe(false)
  })
  it('wants a tap for anything hard to undo, for good, unnamed, or too long to have been read out', () => {
    for (const c of ['git push origin main', 'rm -rf build', 'sudo reboot', 'git reset --hard']) expect(needsTap(menu('Do you want to proceed?', c), 1), c).toBe(true)
    expect(needsTap(menu('Do you want to proceed?', 'npm test', 'Yes, and don’t ask again for npm test', 'No'), 1)).toBe(true)
    expect(needsTap(menu('Do you want to proceed?', 'npm test', 'Yes, and switch to auto mode', 'No'), 1)).toBe(true)
    expect(needsTap(menu('Do you want to proceed?'), 1)).toBe(true)
    expect(needsTap(menu('Do you want to proceed?', `echo ${'x '.repeat(200)}`), 1)).toBe(true)
  })
  it('always takes a no', () => expect(needsTap(menu('Do you want to proceed?', 'rm -rf /'), 2)).toBe(false))
})

describe('what’s read aloud', () => {
  it('says the words and leaves out what only works on screen', () => {
    const t = speakable('## What changed\n\nThe **header** keeps its height, see [the docs](https://x.y/z).\n\n- `src/components/Header.tsx`\n- Run `npm test`\n\n```ts\nconst a = 1\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nOpen https://example.com/a?b=1 now')
    expect(t).toBe('What changed. The header keeps its height, see the docs. Header.tsx. Run npm test. There’s some code on the screen. There’s a table on the screen. Open a link now.')
  })
  it('copes with a code block that never ends, and names files in a path', () => {
    expect(speakable('Look:\n```\nfoo')).toBe('Look: There’s some code on the screen.')
    expect(speakable('It’s in /home/me/app/src/a.ts today')).toBe('It’s in a.ts today.')
    expect(speakable('5 * 3 * 2 and snake_case_name')).toBe('5 * 3 * 2 and snake_case_name.')
  })
  it('cuts long speech where it pauses', () => {
    const c = sayChunks(`${'word '.repeat(100)}end. Short one. Another.`)
    expect(c.every((x) => x.length <= 180)).toBe(true)
    expect(c.join(' ').replace(/\s+/g, ' ')).toContain('Short one. Another.')
    expect(sayChunks('')).toEqual([])
  })
})

describe('answering by voice', () => {
  const m: ScreenMenu = { question: 'Do you want to proceed?', context: 'Bash command\n\n  git push origin main', options: [{ label: 'Yes' }, { label: 'Yes, and don’t ask again' }, { label: 'No, and tell Claude what to do differently (esc)' }], at: 0, numbered: true }
  it('reads the question with its choices', () => {
    expect(speakMenu(m)).toBe('It asks: Bash command: git push origin main. Do you want to proceed? 1: Yes. 2: Yes, and don’t ask again. 3: No, and tell Claude what to do differently. Say the number.')
  })
  it('takes a number or an option word for word, and nothing looser', () => {
    for (const [said, n] of [['one', 1], ['Number two.', 2], ['option 3', 3], ['The first one', 1], ['yes', 1], ['Yes, and don’t ask again', 2], ['two please', 2]] as const) expect([said, spokenChoice(said, m)]).toEqual([said, n])
    for (const said of ['one thing first', 'yes but wait', 'four', 'okay', 'no', 'for the first time', '']) expect([said, spokenChoice(said, m)]).toEqual([said, null])
  })
  it('knows what’s said to Switchboard', () => {
    expect(spokenCommand('Hang up.')).toBe('end')
    expect(spokenCommand('Say that again')).toBe('repeat')
    expect(spokenCommand('stop')).toBe('stop')
    expect(spokenCommand('stop using the old API')).toBeNull()
  })
})

describe('hearing', () => {
  it('puts a browser’s results together, whichever way it hands them over', () => {
    expect(mergeResults(['fix', 'fix the', 'fix the header'])).toBe('fix the header')
    expect(mergeResults(['fix the header', ' and run tests'])).toBe('fix the header and run tests')
    expect(mergeResults([])).toBe('')
  })
  const run = (e: Endpointer, rms: (t: number) => number, ms: number): string[] => {
    const out: string[] = []
    for (let t = 0; t < ms; t += 50) {
      const x = e.push(rms(t), 50)
      if (x) out.push(`${x}@${t}`)
      if (x === 'end' || x === 'nothing') break
    }
    return out
  }
  it('waits out a pause in a sentence and ends after a long one', () => {
    const talk = (t: number): number => ((t > 1000 && t < 2500) || (t > 3400 && t < 5000) ? 0.12 : 0.004)
    const r = run(new Endpointer({ endMs: 1500 }), talk, 20000)
    expect(r[0]).toMatch(/^start@1[12]/)
    expect(r[1]).toMatch(/^end@6[45]/)
  })
  it('hears a voice over a loud car, and nothing in an empty one', () => {
    const car = (t: number): number => 0.03 + 0.004 * Math.sin(t)
    expect(run(new Endpointer({ giveUpMs: 8000 }), car, 20000)).toEqual([expect.stringMatching(/^nothing/)])
    const r = run(new Endpointer({ endMs: 1500 }), (t) => (t > 6000 && t < 8000 ? 0.2 : car(t)), 20000)
    expect(r).toEqual([expect.stringMatching(/^start@6[12]/), expect.stringMatching(/^end@9[45]/)])
    // Talking before the first reading: the gaps between words still give it away.
    const now = run(new Endpointer({ endMs: 1500 }), (t) => (t < 3000 && t % 500 < 400 ? 0.15 : 0.005), 20000)
    expect(now).toEqual([expect.stringMatching(/^start@/), expect.stringMatching(/^end@4[34]/)])
  })
})

describe('the conversation on the phone', () => {
  let feed: typeof import('../src/renderer/src/lib/feed')
  beforeAll(async () => {
    // Just enough browser for the store to load.
    const store = new Map<string, string>()
    const g = globalThis as Record<string, unknown>
    const listen = { addEventListener: () => undefined, removeEventListener: () => undefined }
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
    g.sessionStorage = g.localStorage
    g.matchMedia = () => ({ matches: false, ...listen })
    g.document = { hasFocus: () => false, hidden: false, documentElement: { dataset: {} }, ...listen }
    g.location = { protocol: 'http:', hash: '', search: '', pathname: '/' }
    g.window = Object.assign(globalThis, listen)
    feed = await import('../src/renderer/src/lib/feed')
  })
  const item = (id: number, k: ChatItem['k'], text: string, more: Partial<ChatItem> = {}): ChatItem => ({ id, k, text, ...more })

  it('takes changes by id, also in a list that starts in the middle', () => {
    const a = [item(5, 'you', 'x'), item(6, 'tool', 'run', { state: 'running' })]
    expect(feed.mergeItems(a, [item(6, 'tool', 'run', { state: 'done' }), item(7, 'agent', 'ok')]).map((x) => [x.id, x.state])).toEqual([[5, undefined], [6, 'done'], [7, undefined]])
    expect(feed.mergeItems([], [item(0, 'you', 'x')])).toHaveLength(1)
  })
  it('keeps a message you sent until its own record comes, even when you say the same thing twice', () => {
    const p = (nth: number): import('../src/renderer/src/lib/feed').Pending => ({ key: nth, text: 'go on', at: 0, nth, files: [] })
    expect(feed.stillPending([p(2)], [item(0, 'you', 'go on')])).toHaveLength(1)
    expect(feed.stillPending([p(2)], [item(0, 'you', 'go on'), item(1, 'you', 'go  on')])).toHaveLength(0)
  })
  it('comes down with the finger when pulled to refresh, less and less', () => {
    expect(pulled(-40)).toBe(0)
    expect(pulled(8)).toBe(0) // still a tap
    expect(pulled(60)).toBeLessThan(PULL_AT)
    expect(pulled(160)).toBeGreaterThan(PULL_AT)
    expect(pulled(5000)).toBeLessThanOrEqual(PULL_MAX)
  })
  it('forgets the conversations of lines that were removed', () => {
    const all = { a: feed.NO_CHAT, b: { ...feed.NO_CHAT, items: [item(0, 'you', 'x')] } }
    expect(feed.keepChats(all, () => true)).toBe(all) // the same object, so nothing draws again
    expect(Object.keys(feed.keepChats(all, (id) => id === 'a'))).toEqual(['a'])
  })
  it('folds what the agent did between two replies, and sums it up', () => {
    const rows = feed.rowsOf([
      item(0, 'you', 'go'),
      item(1, 'tool', 'a.ts', { tool: 'edit', detail: '/a.ts' }),
      item(2, 'tool', 'a.ts', { tool: 'edit', detail: '/a.ts' }),
      item(3, 'tool', 'npm test', { tool: 'run' }),
      item(4, 'agent', 'done'),
      item(5, 'tool', 'Which?', { tool: 'ask' })
    ])
    expect(rows.map((r) => r.kind)).toEqual(['said', 'did', 'said', 'said'])
    expect(feed.summarize((rows[1] as { items: ChatItem[] }).items)).toBe('Edited 1 file, ran 1 command')
    expect(feed.summarize([item(0, 'tool', 'Header.tsx', { tool: 'read' })])).toBe('Read Header.tsx')
  })
})
