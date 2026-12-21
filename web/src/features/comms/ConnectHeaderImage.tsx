import { useRef, useState } from 'react'
import { CloudUpload, X } from 'lucide-react'
import { Button } from '@/components/ui'
import type { UploadedFile } from '@/components/FilePicker'
import { shrinkImage } from '@/lib/shrink-image'
import { thumbImage } from '@/lib/thumb-image'

/* The picture a WhatsApp template is sent with, laid out as in the original
   Connect app (owner, 2026-12-21). Choosing a picture uploads it at once and
   gives back the link WhatsApp fetches; the template cannot go without it. */
const MAX_BYTES = 5 * 1024 * 1024

export default function HeaderImage({ value, onChange }: { value: string; onChange: (url: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [name, setName] = useState('')

  const upload = async (original: File) => {
    setError('')
    if (!/^image\/(jpeg|png)$/.test(original.type)) { setError('Choose a JPG or PNG picture.'); return }
    setBusy(true)
    try {
      const file = await shrinkImage(original)
      if (file.size > MAX_BYTES) { setError('The picture is over 5 MB. Choose a smaller one.'); return }
      const body = new FormData()
      body.append('file', file)
      const small = await thumbImage(file)
      if (small) body.append('thumb', small, 'thumb.jpg')
      const res = await fetch('/api/v1/comms/yajur-connect/send/image', { method: 'POST', body, credentials: 'same-origin', signal: AbortSignal.timeout(180_000) })
      const j = await res.json().catch(() => null) as (UploadedFile & { message?: string }) | null
      if (!res.ok || !j?.url) { setError(j?.message || 'The upload was refused.'); return }
      setName(original.name)
      onChange(j.url)
    } catch {
      setError('The upload did not finish. Check the internet connection and try again.')
    } finally { setBusy(false) }
  }

  return (
    <div>
      <div className="mb-1.5 text-[12px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">Header image <span className="text-destructive" title="Required">*</span></div>
      <input ref={input} type="file" accept="image/jpeg,image/png" className="hidden" aria-label="Header image"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed bg-muted/30 p-3">
        {value ? <img src={value} alt="" decoding="async" className="size-14 shrink-0 rounded-md border object-cover" />
          : <CloudUpload className="size-6 shrink-0 text-muted-foreground" aria-hidden />}
        <div className="min-w-0 flex-[1_1_9rem]">
          <div className="truncate text-[14px] font-semibold">{value ? name || 'Header image added' : 'Upload header image'}</div>
          <div className="text-[13px] text-muted-foreground">{value ? 'Sent at the top of the message' : 'Adds the required header image · JPG/PNG up to 5 MB'}</div>
        </div>
        {value && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChange('')}><X className="me-1 inline size-3.5 align-[-0.15em]" aria-hidden />Remove</Button>}
        <Button size="sm" variant="secondary" pending={busy} onClick={() => input.current?.click()}>{value ? 'Change' : 'Browse'}</Button>
      </div>
      {error && <p role="alert" className="mt-1.5 text-[13px] text-destructive">{error}</p>}
    </div>
  )
}
