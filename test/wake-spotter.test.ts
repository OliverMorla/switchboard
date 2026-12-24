import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { keywordList, MODEL_FILES, readPieces, spell } from '../src/main/wake-spotter'

const MODELS = path.join(__dirname, '..', 'resources', 'wake')
const pieces = readPieces(fs.readFileSync(path.join(MODELS, MODEL_FILES.bpe)))

describe('spelling wake words in the model’s pieces', () => {
  it('reads every piece of the model', () => {
    expect(pieces.size).toBe(500)
    expect(pieces.has('▁HE')).toBe(true)
  })
  // The model's own keywords.txt, made with SentencePiece by its authors: ours must split the same way.
  it.each([
    ['hello world', '▁HE LL O ▁WORLD'],
    ['hi google', '▁HI ▁GO O G LE'],
    ['hey siri', '▁HE Y ▁S I RI'],
    ['alexa', '▁A LE X A'],
    ['love and peace', '▁LOVE ▁AND ▁P E A CE'],
    ['play music', '▁PLAY ▁MU S IC'],
    ['go home', '▁GO ▁HOME'],
    ['happy new year', '▁HA PP Y ▁NEW ▁YEAR'],
    ['merry christmas', '▁ME R RY ▁ CH R IST MA S'],
    ['light up', '▁ L IGHT ▁UP'],
    ['lovely child', '▁LOVE LY ▁CHI L D'],
    ['for ever', '▁FOR ▁E VER']
  ])('%s', (w, want) => expect(spell(w, pieces)?.join(' ')).toBe(want))

  it('spells the default words and odd ones', () => {
    expect(spell('switchboard', pieces)).not.toBeNull()
    expect(spell('claude', pieces)).not.toBeNull()
    expect(spell("o'brien", pieces)).not.toBeNull()
    expect(spell('', pieces)).toBeNull()
  })

  it('writes the keyword list with a threshold that follows strictness', () => {
    const lax = keywordList(['switchboard', 'hey jarvis'], pieces, 0.1).text.split('\n')
    const strict = keywordList(['switchboard'], pieces, 0.9).text
    expect(lax).toHaveLength(2)
    expect(lax[1]).toMatch(/^▁HE Y ▁JA R VI S :\d\.\d #0\.085 @hey_jarvis$/)
    expect(strict).toMatch(/#0\.365 @switchboard$/)
  })
})
