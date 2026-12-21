import { Skeleton } from '@/components/Skeleton'
import { useState } from 'react'
import { shrinkImage } from '@/lib/shrink-image'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, Paperclip, Send } from 'lucide-react'
import { api, type List, type Section } from '@/lib/api'
import { ChatThread } from '@/components/Chat'
import { ChatScreen, PersonAvatar } from '@/components/ChatScreen'
import {
  PageHead, PageBody, Card, CardHeader, CellGrid, Stat,
  Table, Td, Badge, Button, Checkbox, Input, Select, Textarea, ErrorState, EmptyState,
  Field,
} from '@/components/ui'
import { cn, formatDate } from '@/lib/utils'
import { useSMSGateway } from '../communication/sms-gateway-lib'
import { ChannelEstimate, ChannelPicker, TestSendTick, sendTo, DEFAULT_CHANNELS, NOTHING_TICKED, useChannelEstimate, type Channel } from '../communication/ChannelPicker'
import { PendingApprovals } from '../communication/SmsGateway'
import WriteWithAI from '@/components/ai/WriteWithAI'
import TranslateNotice from '@/components/ai/TranslateNotice'

interface Circular {
  id: string; title: string; kind: string; audience_role: string
  requires_ack: boolean; published_at: string; acknowledgements: number; sections: number
  /* What the notice actually says, and who signed it.

     A parent could see that the school had said something and not what, or
     who. The time matters as much as the date on a notice about this
     afternoon's early closing. */
  published_at_full?: string
  published_by?: string
  body?: string
  acknowledged_by_me?: boolean
}

/* groupByClass lays the section chips out the way a school is arranged.

   The list arrives flat -- nineteen sections, each knowing its class name --
   and rendering it flat produced a wall of chips that had to be read one by
   one. Grouping preserves the order the server sent, which is the order a
   school lists its classes in, rather than imposing an alphabetical one that
   would put Class 10 before Class 2. */
function groupByClass(items: Section[]): [string, Section[]][] {
  const order: string[] = []
  const byClass = new Map<string, Section[]>()
  for (const s of items) {
    const key = s.class_name
    if (!byClass.has(key)) { byClass.set(key, []); order.push(key) }
    byClass.get(key)!.push(s)
  }
  return order.map((k) => [k, byClass.get(k)!])
}

/* summarisePublish says who this reaches, in a sentence, before it is sent.

   A circular is the one action on this screen that cannot be taken back, and
   the controls that decide its reach are three panels apart. Restating the
   result in one line is cheaper than making somebody re-read all three. */
function summarisePublish(audience: string, sectionCount: number,
                          channels: (string | false)[]): string {
  const who = audience === 'students' ? 'students'
    : audience === 'parents' ? 'parents'
    : audience === 'staff' ? 'staff'
    : audience === 'everyone' ? 'parents and staff'
    : 'parents and students'
  const where = sectionCount === 0
    ? 'across the whole school'
    : `in ${sectionCount} section${sectionCount === 1 ? '' : 's'}`
  const extra = channels.filter(Boolean) as string[]
  const by = extra.length === 0
    ? 'in the portal'
    : `in the portal and by ${extra.join(', ')}`
  return `Goes to ${who} ${where}, ${by}.`
}

/** Circulars with targeting and read receipts. SMS goes out one queued task
    per recipient so a single DLT rejection cannot lose the batch. */
export default function Circulars() {
  const qc = useQueryClient()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [sectionIds, setSectionIds] = useState<Set<string>>(new Set())
  /* Who it is addressed to. audience_role has been a column on announcements
     since the beginning and this form never set it, so every circular went out
     as 'all' and the fan-out ran over guardians regardless — a notice for
     students was delivered to their parents. */
  const [audience, setAudience] = useState('all')
  // How it goes out: In app ticked by default, Yajur Connect and SMS when ticked (owner, 2026-11-20).
  const [channels, setChannels] = useState<Channel[]>(DEFAULT_CHANNELS)
  const [test, setTest] = useState(false)
  const [requiresAck, setRequiresAck] = useState(true)
  /* The attachment, uploaded before the circular is published.
   *
   * Half of what a school circulates is a document — the holiday list, the fee
   * notice, the exam timetable. Uploading on choose rather than on publish so
   * the wait happens while the body is still being typed, and so a failed
   * upload is discovered before the notice goes out rather than instead of it. */
  const [file, setFile] = useState<{ id: string; name: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [fileError, setFileError] = useState('')

  // A student and a parent read circulars but cannot send one. The section
  // list behind the composer is staff-only, so asking for it as a family
  // meant a 403 on every visit and a filter that never populated — a screen
  // that works but logs an error each time it opens.
  const session = useQuery({
    queryKey: ['session'],
    queryFn: () => api.call('GET /session'),
  })
  const canPublish = session.data?.permissions.includes('comms.announcements.write') ?? false
  /* A handset that enrolled by sign-in waits here for a person to say yes.

     The gateway's own screen is bound to a platform-scoped catalogue key, so
     it appears in the super-admin workspace and nowhere a principal can reach
     — the approval existed on the server and had no door in the product. This
     is that door, on the screen where SMS to parents is written, and it is
     gated on the same permission the approve endpoint requires so a role that
     would only be refused never sees it. */
  const canApproveGateway =
    session.data?.permissions.includes('institution.integrations.write') ?? false
  const gateway = useSMSGateway(canApproveGateway)
  const pendingPhones = canApproveGateway
    ? (gateway.data?.devices ?? []).filter((d) => d.pending)
    : []

  /* Signing a notice that asked to be signed.

     Not a statistic like the acknowledgement counts on the office's register —
     this is the one thing the school actually needs this parent to do, so it
     sits on the notice itself rather than in a column. */
  const ack = useMutation({
    mutationFn: (id: string) => api.post(`/api/v1/communication/circulars/${id}/ack`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['circulars'] }),
  })

  const sections = useQuery({
    queryKey: ['sections'],
    queryFn: () => api.get<List<Section>>('/api/v1/academics/sections'),
    enabled: canPublish,
  })
  const list = useQuery({
    queryKey: ['circulars'],
    queryFn: () => api.get<List<Circular>>('/api/v1/communication/circulars'),
  })
  /* Before sending: who it reaches on which channel, what it costs, and a
     plain warning when a channel is not live (services/delivery.ts). */
  const estimate = useChannelEstimate(['circular', audience, [...sectionIds].sort().join(',')], {
    message_type: 'notice', audience_role: audience, section_ids: [...sectionIds], channels, test,
  }, canPublish)
  const publish = useMutation({
    mutationFn: () =>
      api.post<{
        recipients: number; without_login: number; unreachable_children: number
        sms_queued: number; email_queued: number; whatsapp_queued: number
      }>(
        '/api/v1/communication/circulars',
        {
          title, body, section_ids: [...sectionIds],
          audience_role: audience,
          requires_ack: requiresAck, channels, test,
          attachment_file_id: file?.id ?? '',
        },
      ),
    onSuccess: () => {
      setTitle(''); setBody(''); setSectionIds(new Set()); setFile(null)
      qc.invalidateQueries({ queryKey: ['circulars'] })
    },
  })

  const [openId, setOpenId] = useState<string | null>(null)
  const rows = list.data?.items ?? []
  const toggle = (id: string) => {
    const n = new Set(sectionIds)
    n.has(id) ? n.delete(id) : n.add(id)
    setSectionIds(n)
  }

  return (
    <>
      <PageHead
        eyebrow="Communication"
        title="Circulars"
        description={
          canPublish
            ? 'Publish to the portal, with SMS or email, to chosen groups.'
            : 'Notices the school has published, newest first.'
        }
      />
      <PageBody>
        {pendingPhones.length > 0 && <PendingApprovals devices={pendingPhones} />}
        {!canPublish ? (
          /* A parent reads a notice; they do not administer one. Audience,
             Sections, Acknowledged and "Who got it" all answer questions the
             SCHOOL has about a notice — shown to somebody who cannot act on
             any of them, and standing in front of the one thing they came
             for, which is what it says. */
          <FamilyNotices loading={list.isLoading && !list.data} rows={rows} onAck={(id) => ack.mutate(id)} acking={ack.isPending} />
        ) : (
        <>
        <CellGrid cols={3}>
          <Stat label="Circulars" value={rows.length} />
          <Stat label="Awaiting reply"
            value={rows.filter((r) => r.requires_ack && r.acknowledgements === 0).length} />
          <Stat label="Acknowledged" value={rows.reduce((a, r) => a + r.acknowledgements, 0)} />
        </CellGrid>

        {canPublish && (
        <Card>
          <CardHeader title="New circular" />
          <form className="space-y-3 p-5" onSubmit={(e) => { e.preventDefault(); publish.mutate() }}>
            <Field label="Title" required><Input value={title} onChange={setTitle} className="w-full" /></Field>
            <Field label="Message" required><Textarea value={body} onChange={setBody} rows={4} className="w-full" /></Field>
            {/* AI draft from the title (the topic) and the points in the body; the
                first line of a draft is its title. Translation keeps the original
                and adds the Telugu or Hindi below it. Nothing is published until
                the form is sent as usual. */}
            <div className="flex flex-wrap items-start gap-3">
              <WriteWithAI kind="circular" context={{ topic: title || body.slice(0, 300) }} current={body}
                onInsert={(t) => {
                  const [first, ...rest] = t.split('\n')
                  if (rest.join('\n').trim()) { if (!title.trim()) setTitle(first.trim()); setBody(rest.join('\n').trim()) } else setBody(t)
                }} />
              {body.trim() && <TranslateNotice title={title} text={body} onUse={(tr) => setBody(tr.bilingual)} />}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground">
                <Paperclip className="h-3.5 w-3.5" />
                {uploading ? 'Uploading…' : file ? 'Replace the file' : 'Attach a file'}
                <input
                  type="file"
                  className="hidden"
                  disabled={uploading}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    // Cleared so the same file can be chosen twice running.
                    e.target.value = ''
                    if (!f) return
                    setUploading(true); setFileError('')
                    try {
                      const fd = new FormData()
                      fd.append('file', await shrinkImage(f))
                      fd.append('purpose', 'circular')
                      const res = await fetch('/api/v1/files', {
                        method: 'POST', body: fd, credentials: 'same-origin',
                      })
                      if (!res.ok) throw new Error((await res.text()) || 'Upload failed')
                      const made = await res.json()
                      setFile({ id: made.file_id, name: made.name })
                    } catch (err) {
                      setFileError(err instanceof Error ? err.message : 'Could not upload that file.')
                    } finally {
                      setUploading(false)
                    }
                  }}
                />
              </label>
              {file && (
                <span className="text-[13px]">
                  {file.name}
                  <button
                    type="button"
                    onClick={() => setFile(null)}
                    className="ml-2 underline underline-offset-2 text-muted-foreground hover:text-destructive"
                  >
                    remove
                  </button>
                </span>
              )}
              {fileError && <span className="text-[13px] text-destructive">{fileError}</span>}
            </div>

            {/* WHO, THEN HOW, THEN SEND.

                This was one flat run of controls: an audience dropdown, then
                nineteen identical section chips, then four bare browser
                checkboxes on one line, then a button. Everything looked
                equally important and nothing was grouped, so the two questions
                a circular actually asks -- who reads this, and by what route
                does it reach them -- had to be reassembled by eye every time.

                Three panels now, in the order the questions are asked, and the
                same chip language for both kinds of choice so a selected
                section and a selected channel look alike because they are
                alike: both narrow who this reaches. */}
            <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-full shrink-0 text-[13px] text-muted-foreground sm:w-20">Send to</span>
                <Select
                  value={audience}
                  onChange={setAudience}
                  options={[
                    { value: 'all', label: 'Parents and students' },
                    { value: 'parents', label: 'Parents only' },
                    { value: 'students', label: 'Students only' },
                    { value: 'staff', label: 'Staff only' },
                    { value: 'everyone', label: 'Everyone, parents and staff' },
                  ]}
                />
              </div>

              <div className="flex flex-wrap items-start gap-2">
                <span className="w-full shrink-0 text-[13px] text-muted-foreground sm:w-20 sm:pt-1.5">Sections</span>
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                    {/* The state of the filter, said as a sentence rather than
                        left to be counted off the chips. "Whole school" is the
                        empty case and is the one most likely to be published by
                        accident, so it says so instead of showing nothing. */}
                    <span className="text-[13px]">
                      {sectionIds.size === 0
                        ? 'The whole school'
                        : `${sectionIds.size} section${sectionIds.size === 1 ? '' : 's'}`}
                    </span>
                    {sectionIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setSectionIds(new Set())}
                        className="text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                      >
                        clear
                      </button>
                    )}
                    {/* A member of staff does not belong to a section the way a
                        child does: a subject teacher stands in five of them and
                        the office in none. Applying the filter to staff would
                        quietly drop the people the notice is for, so it narrows
                        families only -- said here rather than discovered
                        afterwards. */}
                    {(audience === 'staff' || audience === 'everyone') && (
                      <span className="text-[13px] text-muted-foreground">
                        · staff are included whichever sections you pick
                      </span>
                    )}
                  </div>
                  {/* Grouped by class, one row each.

                      Nineteen chips wrapped into an undifferentiated block that
                      had to be read left to right to find Class 8-B. A school
                      thinks in classes and the sections within them, so the
                      chips are laid out the way the school is: the class named
                      once, its sections beside it. */}
                  <div className="space-y-1">
                    {groupByClass(sections.data?.items ?? []).map(([className, group]) => (
                      <div key={className} className="flex flex-wrap items-center gap-1.5">
                        <span className="w-24 shrink-0 truncate text-[12px] text-muted-foreground" title={className}>
                          {className}
                        </span>
                        {group.map((sec) => (
                          <button
                            key={sec.id} type="button" onClick={() => toggle(sec.id)}
                            aria-pressed={sectionIds.has(sec.id)}
                            className={cn(
                              'min-h-[44px] min-w-[2.75rem] rounded-md border px-2 py-1 text-[14px] transition-colors sm:min-h-0 sm:min-w-[2.25rem] sm:text-[13px]',
                              sectionIds.has(sec.id)
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'hover:bg-accent',
                            )}
                          >
                            {sec.name}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* The portal copy always goes; these are the ways parents are told about it. */}
              <ChannelPicker value={channels} onChange={setChannels} estimate={channels.length ? estimate.data : undefined} />
              {channels.length === 0
                ? <p className="text-[13px] text-warning">{NOTHING_TICKED}</p>
                : estimate.data && <ChannelEstimate e={estimate.data} />}
              <TestSendTick on={test} onChange={setTest} />

            </div>

            {/* Acknowledgement is not a delivery channel and no longer sits in
                a row with three of them. It changes what the circular asks of
                the person reading it, which is a property of the notice. */}
            <Checkbox
              checked={requiresAck}
              onChange={setRequiresAck}
              label="Require acknowledgement"
              hint="Recipients confirm they have read it."
            />

            {publish.isError && (
              <p className="text-[13px] text-destructive">
                {publish.error instanceof Error ? publish.error.message : 'Publish failed'}
              </p>
            )}
            {publish.isSuccess && (
              // "Queued", not "sent": neither an SMS gateway nor an SMTP
              // provider is configured here, so the worker holds these until
              // one is. Claiming a delivery nothing performed is the single
              // thing a communication tool must not do.
              <p className="text-[13px] text-success">
                Published to {publish.data.recipients}{' '}
                {audience === 'students' ? 'students' : audience === 'parents' ? 'guardians' : 'recipients'}
                {publish.data.sms_queued > 0 && `, ${publish.data.sms_queued} SMS queued`}
                {publish.data.email_queued > 0 && `, ${publish.data.email_queued} emails queued`}
                {publish.data.whatsapp_queued > 0 && `, ${publish.data.whatsapp_queued} Yajur Connect queued`}.
              </p>
            )}
            {publish.isSuccess && publish.data.without_login > 0 && (
              /* The families counted above who cannot see the portal.

                 A guardian with a number and no login is reached by SMS,
                 email or WhatsApp -- the same fallback an absence alert has
                 always used -- and by nothing else. So when no channel was
                 ticked they were counted and not told, and the honest thing
                 is to say so beside the count. */
              <p className="text-[13px] text-warning">
                {publish.data.without_login} of them have no login and
                {publish.data.sms_queued + publish.data.email_queued + publish.data.whatsapp_queued > 0
                  ? ' were reached only by the message you ticked.'
                  : ' saw nothing, tick Yajur Connect or SMS to reach them, or issue logins on School setup → Students.'}
              </p>
            )}
            {publish.isSuccess && publish.data.unreachable_children > 0 && (
              /* The other half of the number, and the reason it looks small.
                 A school of sixty children publishing to "all parents" and
                 being told "12 recipients" reads it as a targeting fault. It
                 is not: those families have no login and no number or
                 address on record either, so there is nowhere at all to
                 deliver to. That is worth saying plainly, with where to fix
                 it. */
              <p className="text-[13px] text-warning">
                {publish.data.unreachable_children} children could not be reached at all, nobody on
                their record has a login, a phone number or an email. Add a contact on the
                student's profile, then issue logins on School setup → Students.
              </p>
            )}
            {/* The action, with what it is about to do beside it.

                A primary button that spends most of its life disabled reads as
                broken unless the screen says what is missing, and "Publish" on
                a school-wide notice is not an action to take on a guess about
                who it reaches. Both are said here, on one line, next to the
                button that does it. */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="text-[13px] text-muted-foreground">
                {!title.trim() || !body.trim()
                  ? 'A title and a body are needed before this can go out.'
                  : summarisePublish(audience, sectionIds.size,
                      [channels.length ? channels.map((c) => ({ in_app: 'the app', whatsapp: 'Yajur Connect', sms: 'SMS', email: 'email' })[c]).join(', ') : false])}
              </p>
              <Button type="submit" disabled={!title.trim() || !body.trim() || channels.length === 0 || publish.isPending}>
                <Send className="h-4 w-4" />
                {publish.isPending ? 'Publishing…' : test ? sendTo(estimate.data?.recipients ?? 0, true) : estimate.data ? `Publish to ${estimate.data.recipients} ${estimate.data.recipients === 1 ? 'person' : 'people'}` : 'Publish circular'}
              </Button>
            </div>
          </form>
        </Card>
        )}

        <Card>
          <CardHeader title="Published" description="Most recent first" />
          {list.isLoading ? <Table wide loading loadingRows={5} head={['Title', 'Kind', 'Audience', 'Sections', 'Acknowledged', 'Published', '']}>{null}</Table> : list.error ? <ErrorState error={list.error} /> : (
            /* Seven columns: without `wide` they were divided equally and
               crushed, and scrolling sideways carried the title out of view —
               leaving a column of identical "Who got it" buttons with nothing
               to say which circular each belonged to. */
            <Table wide
              head={['Title', 'Kind', 'Audience', 'Sections', 'Acknowledged', 'Published', '']}
              empty={!rows.length} emptyLabel="Nothing published yet.">
              {rows.map((c) => (
                <tr key={c.id}>
                  <Td className="whitespace-nowrap font-medium">{c.title}</Td>
                  <Td><Badge>{c.kind}</Badge></Td>
                  <Td>{c.audience_role}</Td>
                  <Td>{c.sections || 'all'}</Td>
                  <Td>
                    {c.requires_ack
                      ? <Badge tone={c.acknowledgements ? 'success' : 'warning'}>{c.acknowledgements}</Badge>
                      /* An em dash and a zero were being used for the same
                         state on the same column, which reads as two states.
                         This one means the circular never asked. */
                      : <span className="text-muted-foreground">not asked</span>}
                  </Td>
                  <Td className="text-muted-foreground">{formatDate(c.published_at)}</Td>
                  <Td>
                    <Button size="sm" variant="ghost" onClick={() => setOpenId(openId === c.id ? null : c.id)}>
                      {openId === c.id ? 'Hide' : 'Who got it'}
                    </Button>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        {openId && <Delivery id={openId} />}
        </>
        )}
      </PageBody>
    </>
  )
}

/* Who got it, and who said they read it.
 *
 * A principal could publish a notice and then had no way to find out what
 * happened to it: the published rows were not clickable, there was no recipient
 * list, no delivery state and no read receipt. The one question a person asks
 * after sending something to six hundred families had no answer anywhere in the
 * product, so the honest conclusion was that delivery was broken. It was not
 * broken; it was invisible, which for the person relying on it is the same
 * thing.
 *
 * Unreachable is the number that explains a small delivery count. A school of
 * sixty children told "12 reached" assumes the targeting is wrong. Told that
 * forty-nine families have never been issued a login, they know what to do.
 */
function Delivery({ id }: { id: string }) {
  const q = useQuery({
    queryKey: ['circular-delivery', id],
    queryFn: () =>
      api.get<{
        title: string
        delivered: number
        acknowledged: number
        unreachable_children: number
        people: { name: string; role: string; student?: string; acked_at?: string }[]
      }>(`/api/v1/communication/circulars/${id}/delivery`),
  })

  if (q.isLoading && !q.data) return <Table loading head={['Name', 'Who they are', 'About', 'Acknowledged']}>{null}</Table>
  if (q.error) return <ErrorState error={q.error} />
  const d = q.data!

  return (
    <Card>
      <CardHeader
        title={d.title}
        description="Delivered to, and read by"
      />
      <CellGrid cols={3}>
        <Stat label="Delivered to" value={d.delivered} hint="On their portal and in their bell" />
        <Stat label="Acknowledged" value={d.acknowledged} />
        <Stat
          label="Could not be reached"
          value={d.unreachable_children}
          hint={d.unreachable_children ? 'Children whose parent has no login' : 'Everyone has a login'}
        />
      </CellGrid>
      <Table
        head={['Name', 'Who they are', 'About', 'Acknowledged']}
        empty={d.people.length === 0}
        emptyLabel="No one matches this audience."
      >
        {d.people.map((p, i) => (
          <tr key={`${p.name}-${i}`}>
            <Td className="font-medium">{p.name}</Td>
            <Td>{p.role}</Td>
            <Td className="text-muted-foreground">{p.student ?? '-'}</Td>
            <Td>
              {p.acked_at
                ? <Badge tone="success">{p.acked_at}</Badge>
                : <span className="text-muted-foreground">not yet</span>}
            </Td>
          </tr>
        ))}
      </Table>
    </Card>
  )
}

/* What a parent came to read.

   The office's register answers the school's questions about a notice — who it
   was addressed to, how many acknowledged, who got it. A parent has one
   question, which is what it says, and one obligation, which is to sign the
   ones that ask. Everything else on that table is somebody else's work shown
   to somebody who cannot act on it.
*/
function FamilyNotices({ rows, onAck, acking, loading }: {
  loading?: boolean
  rows: Circular[]
  onAck: (id: string) => void
  acking: boolean
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  const waiting = rows.filter((r) => r.requires_ack && !r.acknowledged_by_me).length
  const open = rows.find((c) => c.id === openId) ?? null

  /* A NOTICE OPENS LIKE A CHAT.

     The list expanded a row in place, which on a phone put the notice's
     first line under the thumb and the rest below the fold. A tap now opens
     the notice on its own screen, drawn as a message from the school -- the
     same paper, bubble and header every other conversation here uses -- with
     the acknowledgement where the composer would be. The list itself is laid
     out as a phone lays out chats: the sender's initials, the title, a line
     of the notice, the time on the right. */
  const sender = (c: Circular) => c.published_by || 'School office'
  const when = (c: Circular) => (c.published_at_full ?? c.published_at).replace('T', ' ')
  const iso = (c: Circular) => {
    const s = c.published_at_full ?? c.published_at
    return s.length === 10 ? `${s}T09:00` : s
  }

  return (
    <Card>
      <CardHeader
        title="Notices"
        description={
          waiting
            ? `${waiting} waiting for you to acknowledge`
            : 'Everything the school has published, newest first.'
        }
      />
      {loading ? (
        /* The list's own rows while it loads (it said "Nothing yet" first). */
        <ul aria-hidden className="divide-y">
          {[0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="flex items-center gap-3 px-4 py-3">
              <Skeleton className="size-11 shrink-0" round="full" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-3.5" style={{ width: `${60 - (i % 3) * 12}%` }} />
                  <span className="flex-1" />
                  <Skeleton className="h-2.5 w-12" />
                </div>
                <Skeleton className="h-2.5 w-4/5" />
              </div>
            </li>
          ))}
        </ul>
      ) : rows.length === 0 ? (
        <EmptyState title="Nothing yet" body="Notices from the school will appear here." />
      ) : (
        <ul className="divide-y">
          {rows.map((c) => {
            const needsMe = c.requires_ack && !c.acknowledged_by_me
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(c.id)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50"
                >
                  <PersonAvatar name={sender(c)} size={44} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className={cn('min-w-0 flex-1 truncate text-[14.5px]', needsMe ? 'font-semibold' : 'font-medium')}>
                        {c.title}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-muted-foreground">{formatDate(c.published_at)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted-foreground">
                        {c.body?.replace(/\s+/g, ' ').trim() || sender(c)}
                      </span>
                      {needsMe && <Badge tone="warning">acknowledge</Badge>}
                      {c.requires_ack && c.acknowledged_by_me && <Badge tone="success">acknowledged</Badge>}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {open && (
        <ChatScreen
          open
          title={open.title}
          subtitle={`${sender(open)} \u00b7 ${when(open)}`}
          onBack={() => setOpenId(null)}
        >
          <ChatThread
            messages={[{
              id: open.id,
              body: open.body || 'This notice has no further detail.',
              at: iso(open),
              mine: false,
              sender: sender(open),
            }]}
            showSender
            canSend={false}
            onSend={() => {}}
            height="min-h-0"
            cannotSendNote={
              open.requires_ack ? (
                open.acknowledged_by_me ? (
                  <span className="inline-flex items-center gap-2 text-success">
                    <Check className="h-4 w-4" strokeWidth={3} />
                    You acknowledged this notice.
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>The school asks you to confirm you have read this.</span>
                    <Button size="sm" disabled={acking} onClick={() => onAck(open.id)}>
                      <Check className="h-4 w-4" />
                      I have read this
                    </Button>
                  </div>
                )
              ) : (
                'Notices are one-way.'
              )
            }
          />
        </ChatScreen>
      )}
    </Card>
  )
}
