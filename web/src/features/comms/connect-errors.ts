/* Meta's WhatsApp error codes in plain words, as the original Connect app
   shows them (owner, 2026-12-12). Anything unknown keeps its own text. */
const PLAIN: [RegExp, string][] = [
  [/\b131047\b/, 'More than 24 hours since the parent last wrote'],
  [/\b(132000|132018)\b/, 'Template mismatch'],
  [/\b132001\b/, 'Template not found'],
  [/\b131026\b/, "Number can't receive WhatsApp"],
]
export function plainReason(raw: string | null | undefined): string {
  const t = (raw ?? '').trim()
  if (!t) return ''
  for (const [re, words] of PLAIN) if (re.test(t)) return words
  return t
}
