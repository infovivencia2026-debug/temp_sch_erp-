import { describe, expect, it } from 'vitest'
import { cleanHtml } from '../../src/services/mail_send'

/* The designed signature reaches the reader; anything unsafe still goes. */
describe('cleanHtml keeps the school signature', () => {
  const sig = `<p>Hi</p><table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;color:#123"><tr><td width="112" valign="top" style="border:0;padding:0 20px 0 0"><img src="https://yjps.xulo.in/logo" width="104" height="104" alt="Yajur" style="border:0;display:block"></td><td style="border-left:3px solid #c00"><div style="font-family:Verdana;font-size:14px">M Srinivas</div><a href="https://yajur.org" style="color:#c00">site</a></td></tr></table>`
  const out = cleanHtml(sig)
  it('keeps table, picture and styles', () => {
    expect(out).toContain('<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;color:#123">')
    expect(out).toContain('<img src="https://yjps.xulo.in/logo" width="104" height="104" alt="Yajur" style="border:0;display:block">')
    expect(out).toContain('<td width="112" valign="top"')
    expect(out).toContain('<a href="https://yajur.org" style="color:#c00">')
    expect(out).toContain('<div style="font-family:Verdana;font-size:14px">M Srinivas</div>')
  })
  it('drops what is unsafe', () => {
    const bad = cleanHtml(`<img src="javascript:x"><img src="http://x/a.png"><div style="background:url(http://evil)">x</div><td onclick="x()" style="color:red">y</td><script>bad()</script><a href="javascript:alert(1)">z</a>`)
    expect(bad).not.toMatch(/javascript|http:\/\/x|url\(|onclick|script|bad\(\)/)
    expect(bad).toContain('<td style="color:red">')
  })
})
