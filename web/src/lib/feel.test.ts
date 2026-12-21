// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { firstEmptyRequired, pickedOf, rubber } from './feel'

const el = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d }

describe('why a button is off', () => {
  const form = (v: string) => el(`<label><span>Class name<span>*</span></span><input value="${v}"></label><label><span>Note</span><input></label>`)
  it('names the first starred field left empty', () => { expect(firstEmptyRequired(form(''))?.label).toBe('Class name') })
  it('says nothing when the starred ones are filled', () => { expect(firstEmptyRequired(form('5A'))).toBeNull() })
})

describe('tab glide', () => {
  it('knows the chosen tab of a one-of-many row', () => {
    expect(pickedOf(el('<button aria-selected="true">A</button><button aria-selected="false">B</button>'))?.textContent).toBe('A')
  })
  it('leaves a row of independent toggles alone', () => {
    expect(pickedOf(el('<button aria-pressed="true">A</button><button aria-pressed="true">B</button>'))).toBeNull()
  })
})

describe('rubber band', () => {
  it('gives less the further it is pulled and never passes its limit', () => {
    expect(rubber(40)).toBeGreaterThan(rubber(20))
    expect(rubber(40) - rubber(20)).toBeLessThan(rubber(20))
    expect(rubber(100000)).toBeLessThan(28)
    expect(rubber(-20)).toBe(-rubber(20))
  })
})
