import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import subset from '@/assets/fonts/material-symbols-outlined-mail.json'

/* Mail draws its icons from a cut-down font. A name used in Mail but missing
   from the subset shows as its text; run scripts/subset-mail-icons.sh. */
describe('mail icon subset', () => {
  it('has every icon name Mail uses', () => {
    const all = new Set((readFileSync(join(__dirname, '../../../node_modules/material-symbols/index.d.ts'), 'utf8').match(/"[a-z0-9_]+"/g) ?? []).map((s) => s.slice(1, -1)))
    const used = new Set<string>()
    for (const f of readdirSync(__dirname)) {
      if (!/\.tsx?$/.test(f) || f.endsWith('.test.ts')) continue
      const s = readFileSync(join(__dirname, f), 'utf8')
      // Only Mail's own screens draw from this font (they use its gm- classes); a word
      // like 'balance' in the SMS screen is not an icon (2026-12-12).
      if (!/gm-/.test(s)) continue
      for (const m of s.matchAll(/'([a-z0-9_]+)'|"([a-z0-9_]+)"/g)) { const w = m[1] || m[2]; if (w && all.has(w) && w.length > 2) used.add(w) }
    }
    const have = new Set(subset as string[])
    expect([...used].filter((n) => !have.has(n))).toEqual([])
  })
})
