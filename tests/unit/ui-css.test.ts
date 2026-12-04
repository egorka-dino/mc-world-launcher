import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/renderer/styles/tokens.css', 'utf8')

describe('layout rules that keep the long labels on one line (review P3, checked visually in docs/ACCEPTANCE.md)', () => {
  it('the play button never wraps and gets a bigger font only from 900 px', () => {
    expect(/\.ui-button-play\s*\{[^}]*white-space:\s*nowrap/.test(css)).toBe(true)
    expect(/@media \(min-width: 900px\)\s*\{\s*\.ui-button-play\s*\{[^}]*font-size:\s*19px/.test(css)).toBe(true)
  })
  it('text avoids lone last words such as the underscore of the nickname hint', () => {
    expect(/body\s*\{[^}]*text-wrap:\s*pretty/.test(css)).toBe(true)
  })
})
