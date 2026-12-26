import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/renderer/styles/tokens.css', 'utf8')

describe('layout rules that keep the long labels on one line (review P3, checked visually in docs/ACCEPTANCE.md)', () => {
  it('the play button never wraps', () => {
    expect(/\.ui-button-play\s*\{[^}]*white-space:\s*nowrap/.test(css)).toBe(true)
  })
  it('text avoids lone last words such as the underscore of the nickname hint', () => {
    expect(/body\s*\{[^}]*text-wrap:\s*pretty/.test(css)).toBe(true)
  })
})

it('clickable things show the hand, and the rule has no specificity, so `not-allowed` of a disabled control wins', () => {
  const rule = /\n:where\(a\[href\], button,[^{]*\{\s*cursor: pointer;\s*\}/.exec(css)?.[0] ?? ''
  for (const part of ['summary', 'select', "[type='checkbox']", "[type='range']", ':disabled', "[aria-disabled='true']"]) expect(rule).toContain(part)
})
