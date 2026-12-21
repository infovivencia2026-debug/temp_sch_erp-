import { useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Camera, CheckCircle2, Image as ImageIcon, Images, Layers, Send, Upload, X } from 'lucide-react'
import { api } from '@/lib/api'
import type { ConnectBroadcastBody, ConnectCampaign, ConnectSendTemplate } from '@shared/api/feature_yajur_connect'
import { Badge, Button, Card, Checkbox, EmptyState, ErrorState, FormNotice, Input, Loading, Select } from '@/components/ui'
import FilePicker from '@/components/FilePicker'
import { shrinkImage } from '@/lib/shrink-image'
import { thumbImage } from '@/lib/thumb-image'
import { CheckBeforeSending, MERGE_FIELDS, SchoolName, TEST_WHO, fieldLabel, fill, missing } from './YajurConnectSend'

/* DAILY WORKBOOKS, laid out like the original Connect app (owner, 2026-12-12):
   template and date at the top, "Add all photos at once" (8-A.jpg goes to
   Grade 8 A by its file name; the rest wait in a tray), a counter row, and per
   class a big photo slot that must be ticked "This photo is <class>'s
   workbook" before Review & Send opens.
   Earlier design note: (owner-approved design, "Connect in our ERP - preview.html" #wb):
   one card per class section. The teacher adds today's workbook photos to the
   section's card and presses Review & Send there; the same Check before
   sending dialog as every other send opens, and only "Send now" queues a
   campaign. WhatsApp takes one header picture per message, so n photos are
   n campaigns to that section's parents, and the dialog says so.
   Photos live in this component's state only; nothing is stored until sent. */

const WORKBOOK = /workbook|homework|diary/i
const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dayLabel = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })

type Photo = { url: string; name: string }
type Section = { id: string; label: string; parents?: number }
const parentCount = (k: number | undefined) => (k == null ? '' : `${k} ${k === 1 ? 'parent' : 'parents'}`)

/** The template's non-merge fields, filled from what this screen knows: the day and the section. Anything else stays empty and blocks sending. */
function workbookValues(t: ConnectSendTemplate, date: string, section: string): Record<string, string> {
  const v: Record<string, string> = {}
  for (const f of t.fields) {
    if (MERGE_FIELDS.includes(f)) continue
    if (/date|day/i.test(f)) v[f] = dayLabel(date)
    else if (/class|section|grade/i.test(f)) v[f] = section
  }
  // A one-message template, such as the school notice: say what the photo is.
  const open = t.fields.filter((f) => !MERGE_FIELDS.includes(f) && !v[f])
  if (open.length === 1) v[open[0]] = `${section} workbook for ${dayLabel(date)}.`
  return v
}

/** "8-A.jpg", "grade8A.png", "Nursery.jpg" to a comparable key; section labels go through the same. */
const key = (v: string) => v.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/\b(grade|class|std)\b|grade|class/g, '').replace(/[^a-z0-9]/g, '')
async function upload(file: File): Promise<Photo> {
  const body = new FormData()
  const picture = await shrinkImage(file)
  body.append('file', picture)
  const small = await thumbImage(picture)
  if (small) body.append('thumb', small, 'thumb.jpg')
  body.append('purpose', 'attachment')
  const res = await fetch('/api/v1/comms/yajur-connect/send/image', { method: 'POST', body, credentials: 'same-origin' })
  if (res.status !== 201) {
    let msg = 'The upload was refused.'
    try { msg = (await res.json()).message || msg } catch { /* keep */ }
    throw new Error(`${file.name}: ${msg}`)
  }
  const f = await res.json() as { url: string; name: string }
  return { url: f.url, name: f.name || file.name }
}

export default function ConnectWorkbooks() {
  const [date, setDate] = useState(today)
  const [code, setCode] = useState('')
  const [photos, setPhotos] = useState<Record<string, Photo[]>>({})
  const [verified, setVerified] = useState<Record<string, boolean>>({})
  const [tray, setTray] = useState<Photo[]>([])
  const [bulkErr, setBulkErr] = useState('')
  const [uploading, setUploading] = useState(0)
  const pick = useRef<HTMLInputElement>(null)
  const templates = useQuery({ queryKey: ['connect', 'send-templates'], queryFn: () => api.call('GET /comms/yajur-connect/send/templates'), staleTime: 60_000 })
  const audiences = useQuery({ queryKey: ['connect', 'audiences'], queryFn: () => api.call('GET /comms/yajur-connect/send/audiences'), staleTime: 300_000 })
  const campaigns = useQuery({ queryKey: ['connect', 'campaigns'], queryFn: () => api.call('GET /comms/yajur-connect/campaigns'), refetchInterval: 30_000 })
  const list = templates.data?.items ?? []
  const withPicture = useMemo(() => list.filter((x) => x.has_image_header), [list])
  // The school's workbook template: named for it, with a picture header first; the dropdown can change it.
  const auto = useMemo(() => {
    const hits = list.filter((x) => WORKBOOK.test(x.code) || WORKBOOK.test(x.name))
    return hits.find((x) => x.has_image_header) ?? hits[0] ?? withPicture.find((x) => /school_notice_image$/.test(x.code)) ?? withPicture[0]
  }, [list, withPicture])
  const t = list.find((x) => x.code === code) ?? auto
  const sections = useMemo<Section[]>(() => (audiences.data?.classes ?? []).flatMap((c) => c.sections.map((s) => ({ id: s.id, label: `${c.name} ${s.name}`, parents: s.parents }))), [audiences.data])
  const todayYmd = today()
  const sentToday = useMemo(() => {
    const out: Record<string, ConnectCampaign[]> = {}
    for (const c of campaigns.data?.items ?? []) {
      if (!c.name.startsWith('Workbook ') || c.audience.scope !== 'sections') continue
      const d = new Date(c.created_at)
      if (`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` !== todayYmd) continue
      for (const id of c.audience.ids) (out[id] ??= []).push(c)
    }
    return out
  }, [campaigns.data, todayYmd])

  const setFor = (id: string, next: Photo[]) => { setPhotos((o) => ({ ...o, [id]: next })); setVerified((o) => ({ ...o, [id]: false })) }
  const addTo = (id: string, ph: Photo) => { setPhotos((o) => ({ ...o, [id]: [...(o[id] ?? []), ph] })); setVerified((o) => ({ ...o, [id]: false })) }
  const bulk = async (files: FileList | null) => {
    if (!files?.length) return
    setBulkErr('')
    const byKey = new Map(sections.map((s) => [key(s.label), s.id]))
    const errs: string[] = []
    setUploading(files.length)
    for (const f of Array.from(files)) {
      try {
        const ph = await upload(f)
        const id = byKey.get(key(f.name))
        if (id) addTo(id, ph)
        else setTray((o) => [...o, ph])
      } catch (e) { errs.push((e as Error).message) }
      setUploading((n) => n - 1)
    }
    if (errs.length) setBulkErr(errs.join(' '))
  }
  const startOver = () => { setPhotos({}); setVerified({}); setTray([]); setBulkErr('') }

  if (templates.isLoading || audiences.isLoading) return <Loading />
  if (templates.error) return <ErrorState error={templates.error} />
  if (audiences.error) return <ErrorState error={audiences.error} />

  const attached = sections.filter((s) => (photos[s.id] ?? []).length > 0).length
  const ticked = sections.filter((s) => verified[s.id] && (photos[s.id] ?? []).length > 0).length
  const sentCount = sections.filter((s) => (sentToday[s.id] ?? []).length > 0).length
  const tpl = t && t.has_image_header ? t : undefined

  return (
    <SchoolName.Provider value={templates.data?.school_name ?? ''}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-muted-foreground">Match each workbook to the right class. Verify the photos before sharing.</p>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <span className="text-[13px] text-muted-foreground">Template</span>
            <div className="min-w-0 flex-1 sm:w-56 sm:flex-none">
              <Select value={t?.code ?? ''} onChange={setCode} placeholder="Choose a template" options={withPicture.map((x) => ({ value: x.code, label: x.name }))} />
            </div>
            <span className="text-[13px] text-muted-foreground">Workbook date</span>
            <div className="w-full sm:w-44"><Input type="date" value={date} onChange={setDate} max={todayYmd} /></div>
          </div>
        </div>

        {!t ? (
          <p className="rounded-lg bg-warning/15 p-3 text-[14px] text-warning">No approved workbook template yet. Add one under Message templates.</p>
        ) : !t.has_image_header ? (
          <p className="rounded-lg bg-warning/15 p-3 text-[14px] text-warning">The template "{t.name}" is not approved with a picture header, so a photo cannot go with it. Add one under Message templates.</p>
        ) : null}

        <Card>
          <div className="flex flex-wrap items-center gap-3 p-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted"><Images className="size-5" aria-hidden /></span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold">Add all photos at once</div>
              <p className="text-[13px] text-muted-foreground">Name files like <b>8-A.jpg</b> or <b>grade8A.png</b> to auto-place them. Anything unmatched waits in the tray below for you to assign by hand.</p>
            </div>
            <input ref={pick} type="file" multiple accept="image/jpeg,image/png" className="hidden" onChange={(e) => { void bulk(e.target.files); e.target.value = '' }} />
            <Button className="max-sm:w-full" disabled={!tpl || uploading > 0} onClick={() => pick.current?.click()}>
              <Upload className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />{uploading > 0 ? `Uploading ${uploading}…` : 'Choose photos'}
            </Button>
          </div>
          {bulkErr && <p className="px-4 pb-3 text-[13px] text-destructive">{bulkErr}</p>}
          {tray.length > 0 && (
            <div className="border-t p-4">
              <div className="mb-2 text-[13px] font-medium">Not matched to a class ({tray.length})</div>
              <ul className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
                {tray.map((ph) => (
                  <li key={ph.url} className="space-y-2 rounded-md border p-2">
                    <img src={ph.url} alt={ph.name} className="aspect-[4/3] w-full rounded object-cover" />
                    <div className="truncate text-[12px] text-muted-foreground">{ph.name}</div>
                    <Select value="" placeholder="Assign to class" onChange={(id) => { addTo(id, ph); setTray((o) => o.filter((x) => x.url !== ph.url)) }}
                      options={sections.map((s) => ({ value: s.id, label: s.label }))} />
                    <Button variant="ghost" size="sm" onClick={() => setTray((o) => o.filter((x) => x.url !== ph.url))}>Remove</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>

        <Card>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 text-[14px]">
            <span className="inline-flex items-center gap-1.5"><Layers className="size-4 text-muted-foreground" aria-hidden /><b>{sections.length}</b> classes</span>
            <span className="inline-flex items-center gap-1.5"><ImageIcon className="size-4 text-muted-foreground" aria-hidden /><b>{attached}</b> attached</span>
            <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="size-4 text-success" aria-hidden /><b>{ticked}</b> verified</span>
            <span className="inline-flex items-center gap-1.5"><Send className="size-4 text-muted-foreground" aria-hidden /><b>{sentCount}</b> sent</span>
            <button type="button" onClick={startOver} className="ms-auto text-[13px] font-medium text-destructive hover:underline">Start over</button>
          </div>
        </Card>

        {sections.length === 0 ? (
          <EmptyState title="No class sections." body="Sections come from Academics. Add them there first." />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {sections.map((s) => (
              <SectionCard key={s.id} section={s} date={date} template={tpl} sent={sentToday[s.id] ?? []}
                photos={photos[s.id] ?? []} setPhotos={(n) => setFor(s.id, n)} addPhoto={(ph) => addTo(s.id, ph)}
                verified={!!verified[s.id]} setVerified={(v) => setVerified((o) => ({ ...o, [s.id]: v }))} />
            ))}
          </div>
        )}
      </div>
    </SchoolName.Provider>
  )
}

function SectionCard({ section, date, template: t, sent, photos, setPhotos, addPhoto, verified, setVerified }: {
  section: Section; date: string; template?: ConnectSendTemplate; sent: ConnectCampaign[]
  photos: Photo[]; setPhotos: (p: Photo[]) => void; addPhoto: (p: Photo) => void; verified: boolean; setVerified: (v: boolean) => void
}) {
  const qc = useQueryClient()
  const [checking, setChecking] = useState(false)
  const [done, setDone] = useState('')
  const busy = useRef(false)
  const values = t ? workbookValues(t, date, section.label) : {}
  const unfilled = t ? t.fields.filter((f) => !MERGE_FIELDS.includes(f) && !(values[f] ?? '').trim()) : []
  const body = (photo: Photo | undefined, n: number): ConnectBroadcastBody => ({
    name: `Workbook ${section.label} ${dayLabel(date)}${photos.length > 1 ? ` (${n} of ${photos.length})` : ''}`,
    template_code: t?.code ?? '',
    values,
    header_image_url: photo?.url ?? null,
    audience: { scope: 'sections', ids: [section.id], relation: 'both' },
  })
  const ready = !!t && photos.length > 0 && verified && !missing(t, values, photos[0]?.url)
  // The audiences list gives each card its parent count at once; once a template is chosen the preview count takes over.
  const preview = useQuery({
    queryKey: ['connect', 'preview', 'workbook', section.id, date, t?.code ?? ''],
    queryFn: () => api.call('POST /comms/yajur-connect/send/preview', { body: body(photos[0], 1) }),
    enabled: !!t && !missing(t, values, photos[0]?.url),
    staleTime: 60_000,
  })
  const p = preview.data
  const canGo = ready && !preview.isFetching && !preview.error && !!p && p.count > 0
  const queue = useMutation({
    mutationFn: async (list: Photo[]) => {
      let total = 0
      for (let i = 0; i < list.length; i++) {
        const c = await api.call('POST /comms/yajur-connect/campaigns', { body: body(list[i], i + 1) })
        total = c.recipient_count
      }
      return { total, messages: list.length }
    },
    onSuccess: (r) => {
      setPhotos([])
      setDone(`Sending ${r.messages === 1 ? 'the workbook' : `${r.messages} photos`} to ${r.total} ${r.total === 1 ? 'parent' : 'parents'}. Follow it under Notice history.`)
      qc.invalidateQueries({ queryKey: ['connect', 'campaigns'] })
    },
  })
  const confirm = () => {
    if (busy.current || queue.isPending || !ready || !p || p.count === 0) return
    busy.current = true
    queue.mutate(photos, { onSettled: () => { busy.current = false; setChecking(false) } })
  }
  const leftOutParts = [
    photos.length > 1 ? `${photos.length} photos = ${photos.length} messages to each parent.` : '',
    p && (p.opted_out > 0 || p.no_phone > 0) ? `Left out: ${p.opted_out} opted out, ${p.no_phone} without a readable number.` : '',
  ].filter(Boolean)
  const first = photos[0]

  return (
    <Card>
      <div className="flex h-full flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-[16px] font-semibold">{section.label}</div>
            <div className="text-[12px] text-muted-foreground">{parentCount(p?.count ?? section.parents)}</div>
          </div>
          {sent.map((c) => <Badge key={c.id} tone="success">{`Sent ${timeLabel(c.created_at)} · ${c.recipient_count}`}</Badge>)}
        </div>
        <div className="relative grid aspect-[4/3] place-items-center overflow-hidden rounded-lg border border-dashed bg-muted/30">
          {first ? (
            <>
              <img src={first.url} alt={first.name} loading="lazy" decoding="async" className="size-full object-contain" />
              <button type="button" aria-label={`Remove ${first.name}`} onClick={() => setPhotos(photos.slice(1))}
                className="absolute right-2 top-2 grid size-8 place-items-center rounded-full bg-background/90 text-foreground shadow-sm hover:bg-background">
                <X className="size-4" aria-hidden />
              </button>
            </>
          ) : (
            <div className="text-center text-[13px] text-muted-foreground"><Camera className="mx-auto mb-1 size-6" aria-hidden />No photo yet</div>
          )}
        </div>
        {photos.length > 1 && (
          <ul className="grid grid-cols-4 gap-2">
            {photos.slice(1).map((ph, i) => (
              <li key={ph.url} className="relative">
                <img src={ph.url} alt={ph.name} loading="lazy" className="aspect-square w-full rounded-md border object-cover" />
                <button type="button" aria-label={`Remove ${ph.name}`} onClick={() => setPhotos(photos.filter((_, j) => j !== i + 1))}
                  className="absolute right-0.5 top-0.5 grid size-7 place-items-center rounded-full bg-background/90 shadow-sm"><X className="size-3.5" aria-hidden /></button>
              </li>
            ))}
          </ul>
        )}
        {t && (
          <FilePicker value={null} onChange={(f) => { if (f) { addPhoto({ url: f.url, name: f.name }); setDone('') } }}
            endpoint="/api/v1/comms/yajur-connect/send/image" accept="image/jpeg,image/png" label={photos.length === 0 ? 'Attach photo' : 'Attach another'} />
        )}
        <Checkbox label={`This photo is ${section.label}'s workbook`} checked={verified && photos.length > 0} disabled={photos.length === 0}
          onChange={setVerified} />
        {t && unfilled.length > 0 && (
          <p className="text-[13px] text-warning">The template needs {unfilled.map(fieldLabel).join(', ')}, which this screen cannot fill. Use Send a notice for it.</p>
        )}
        {preview.error && <ErrorState error={preview.error} />}
        {!preview.error && !preview.isFetching && p && p.count === 0 && <p className="text-[13px] text-muted-foreground">Nobody in this section can receive it.</p>}
        <FormNotice error={queue.error} ok={done || undefined} />
        {photos.length > 0 && (
          <Button className="mt-auto w-full" disabled={!canGo || queue.isPending} onClick={() => { if (canGo && !busy.current) setChecking(true) }}>
            Review &amp; Send
          </Button>
        )}
      </div>
      {checking && t && p && (
        <CheckBeforeSending onClose={() => { if (!busy.current) setChecking(false) }} pending={queue.isPending}
          action={photos.length > 1 ? `Send ${photos.length} messages to ${p.count}` : `Send now to ${p.count}`}
          onSend={confirm}
          text={p.sample || fill(t, values, TEST_WHO)} sampleTo={p.sample_to || undefined} count={p.count} audience={p.audience_label}
          when="Now" template={t.name || t.code} image={photos[0]?.url}
          leftOut={leftOutParts.length > 0 ? leftOutParts.join(' ') : undefined} />
      )}
    </Card>
  )
}
