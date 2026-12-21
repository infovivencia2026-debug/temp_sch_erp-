import type { MailSigCard } from '@shared/api/feature_inbox'

/* The school's designed mail signature: logo and social icons on the left, the
   sender's lines on the right, the school's banner below. Made from the same
   signature text people edit, so the text stays the one source. Written as a
   table with inline styles and hosted pictures: that is what mail apps keep. */

export interface SigParts { greeting: string; name: string; role: string; phone: string; email: string; extra: string[] }

const GREETING = /^(thanks|thank you|regards|with regards|warm|best|kind|sincerely|yours|respectfully)\b/i
const PHONE = /^(phone|mobile|mob|ph|tel|call)\b|^\+?[\d][\d\s-]{8,}$/i
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/
const SITE = /^((website|web)\s*:.*|(https?:\/\/|www\.)\S+|[\w-]+(\.[\w-]+)+)$/i

export function sigParts(text: string, school: string): SigParts {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const out: SigParts = { greeting: '', name: '', role: '', phone: '', email: '', extra: [] }
  const same = (a: string) => a.toLowerCase() === school.toLowerCase()
  if (lines[0] && GREETING.test(lines[0])) out.greeting = lines.shift()!
  let named = 0
  for (const line of lines) {
    const mail = EMAIL.exec(line)
    if (mail) { if (!out.email) out.email = mail[0]; continue }
    if (PHONE.test(line)) { if (!out.phone) out.phone = line.replace(/^[a-z.\s]+:?\s*/i, ''); else out.extra.push(line); continue }
    if ((named && SITE.test(line)) || same(line)) continue
    if (named === 0) { out.name = line; named = 1; continue }
    if (named === 1) {
      const tail = `, ${school}`.toLowerCase()
      const role = line.toLowerCase().endsWith(tail) ? line.slice(0, -tail.length) : ''
      /* A line after the name is the role; an address (it has a comma of its own) is not. */
      if (role || !line.includes(',')) { out.role = role || line; named = 2; continue }
    }
    out.extra.push(line)
  }
  return out
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 9885551733 -> +91 98855 51733; anything else as typed. */
export function showPhone(p: string): string {
  const d = p.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '')
  return d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : p
}

const NAVY = '#1f2f66', GOLD = '#e3b341', ROLE = '#94690f'

/** origin: the site's address. base: the school's public address (/in/<slug>), where its logo and banner are. */
export function cardHtml(text: string, card: MailSigCard, school: string, origin: string, base: string): string {
  const p = sigParts(text, school)
  const icon = (name: string, size: number, alt: string) => `<img src="${origin}/app/mail/${name}.png" width="${size}" height="${size}" alt="${alt}" style="border:0;display:inline-block;vertical-align:middle">`
  const to = (href: string, inner: string) => `<a href="${esc(href)}" target="_blank" style="text-decoration:none">${inner}</a>`
  const social = ([['facebook', 'Facebook'], ['instagram', 'Instagram'], ['youtube', 'YouTube']] as const)
    .filter(([k]) => card[k]).map(([k, alt]) => to(card[k]!, icon(k, 26, alt))).join('&nbsp;')
  const logo = `<img src="${base}/logo" width="104" height="104" alt="${esc(school)}" style="border:0;display:block;margin:0 auto">`
  const line = (s: string, style: string) => (s ? `<div style="${style};padding-bottom:5px">${s}</div>` : '')
  const contact = (name: string, href: string, label: string) =>
    `<tr><td style="border:0;padding:4px 10px 4px 0">${icon(name, 16, '')}</td><td style="border:0;padding:4px 0;font-size:14px"><a href="${esc(href)}" style="color:${NAVY};text-decoration:underline">${esc(label)}</a></td></tr>`
  const phone = p.phone ? showPhone(p.phone) : ''
  const rows = (phone ? contact('phone', `tel:${phone.replace(/[^\d+]/g, '')}`, phone) : '') + (p.email ? contact('email', `mailto:${p.email}`, p.email) : '')
  const banner = card.banner
    ? `<tr><td colspan="2" style="border:0;padding:18px 0 0">${to(card.website || base, `<img src="${base}/mail-banner?v=${encodeURIComponent(card.banner)}" width="600" alt="${esc(card.banner_alt || school)}" style="border:0;display:block;width:100%;max-width:600px;height:auto">`)}</td></tr>` : ''
  return (p.greeting ? `<div style="font-family:Verdana,Arial,sans-serif;font-size:14px;color:${NAVY};padding-bottom:12px">${esc(p.greeting)}</div>` : '')
    + `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-family:Verdana,Arial,sans-serif;color:${NAVY};width:100%;max-width:600px"><tr>`
    + `<td width="112" valign="top" align="center" style="border:0;width:112px;padding:0 20px 0 0">${card.website ? to(card.website, logo) : logo}`
    + (social ? `<div style="white-space:nowrap;padding-top:14px">${social}</div>` : '') + '</td>'
    + `<td valign="middle" style="border:0;border-left:3px solid ${GOLD};padding:0 0 0 20px">`
    + line(esc(p.name), `font-size:18px;line-height:1.3;font-weight:bold;color:${NAVY}`)
    + line(esc(p.role), `font-size:14px;line-height:1.4;font-weight:bold;color:${ROLE}`)
    + line(esc(school), `font-size:14px;line-height:1.4;font-weight:bold;color:${NAVY}`)
    + p.extra.map((x) => line(esc(x), `font-size:13px;line-height:1.4;color:${NAVY}`)).join('')
    + (rows ? `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;color:${NAVY}">${rows}</table>` : '')
    + `</td></tr>${banner}</table>`
}
