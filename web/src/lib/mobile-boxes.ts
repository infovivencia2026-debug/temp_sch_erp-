/* EVERY MOBILE NUMBER BOX TAKES TEN DIGITS (owner, 2026-12-22).

   Mobile boxes are spread over dozens of screens and most are a plain text
   Input inside a Field, so this is done once for the whole app rather than at
   each call site. A box counts as a mobile box when its label, aria-label,
   placeholder or name says mobile, phone or WhatsApp. It gets maxlength 10 and
   the number keypad. A paste such as "+91 98765 43210" keeps the ten digits
   rather than being cut off after "+91 98765". A box that already sets its own
   maxlength is left alone. */

const SAYS_MOBILE = /\b(mobile|phone|whatsapp|contact no|contact number)\b/i
/* A search box that also takes a phone ("Name, parent or phone") is not a mobile box. */
const NOT_MOBILE = /\b(phones|landline|search|find|filter|e-?mail|name|or)\b|,/i

function nameOf(el: HTMLInputElement): string {
  const label = el.labels?.[0]?.textContent ?? ''
  return [label, el.getAttribute('aria-label'), el.placeholder, el.name].filter(Boolean).join(' ')
}

function isMobileBox(el: EventTarget | null): el is HTMLInputElement {
  if (!(el instanceof HTMLInputElement)) return false
  if (el.type !== 'text' && el.type !== 'tel') return false
  if (el.dataset.mobileBox === '1') return true
  if (el.dataset.mobileBox === '0') return false
  const n = nameOf(el)
  const yes = el.type === 'tel' || (SAYS_MOBILE.test(n) && !NOT_MOBILE.test(n))
  const own = el.hasAttribute('maxlength') && el.dataset.mobileBox !== '1'
  el.dataset.mobileBox = yes && !own ? '1' : '0'
  if (el.dataset.mobileBox === '1') {
    el.maxLength = 10
    el.inputMode = 'numeric'
    el.autocomplete = el.autocomplete || 'tel-national'
  }
  return el.dataset.mobileBox === '1'
}

/* Ten digits from whatever was pasted: drops spaces, dashes, a +91 or 0 in front. */
export function tenDigits(raw: string): string {
  let d = raw.replace(/\D/g, '')
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2)
  if (d.length > 10 && d.startsWith('0')) d = d.slice(1)
  return d.slice(0, 10)
}

/* React keeps its own copy of the value: set it through the native setter and
   fire input so the screen's onChange sees it. */
function put(el: HTMLInputElement, v: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  set?.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

export function installMobileBoxes() {
  document.addEventListener('focusin', (e) => { isMobileBox(e.target) }, true)
  document.addEventListener('paste', (e) => {
    const el = e.target
    if (!isMobileBox(el)) return
    const text = e.clipboardData?.getData('text') ?? ''
    if (!/\D/.test(text) && text.length <= 10) return
    e.preventDefault()
    put(el, tenDigits(text))
  }, true)
  /* Letters typed on a desk keyboard or filled in by the browser. */
  document.addEventListener('input', (e) => {
    const el = e.target
    if (!isMobileBox(el)) return
    const v = el.value
    if (/^\d{0,10}$/.test(v)) return
    put(el, tenDigits(v))
  }, true)
}
