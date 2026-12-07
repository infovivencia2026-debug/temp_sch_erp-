import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen, CalendarDays, Check, CheckCheck, Clock, DoorOpen, ExternalLink, Inbox, IndianRupee, PencilLine, UserPlus,
} from 'lucide-react'
import { api } from '@/lib/api'
import { refreshConcessions } from '@/lib/concession-refresh'
import { useVisibleInterval } from '@/lib/visible'
import {
  PageHead, PageBody, Card, CardHeader, CellGrid, Stat,
  Badge, Button, Input, SkeletonTiles, ErrorState, EmptyState,
} from '@/components/ui'
import { cn, formatPaise } from '@/lib/utils'
import { useToast } from '@/components/Toast'
import { useOptimisticMutation } from '@/lib/optimistic'

/* One queue instead of three.

   Leave sat on the HR screen, attendance corrections on the attendance screen
   and fee concessions on the finance screen. Nothing told a principal that any
   of them were waiting, so the answer to "is anything blocked on me?" was to
   remember to visit three places. Teachers learned to walk to the office
   instead, which is the failure mode an approval workflow exists to prevent.

   The server decides what belongs here from the viewer's permissions, so an
   accountant sees only the concessions and a head of school sees all three. */

interface Approval {
  id: string
  kind: string
  title: string
  detail: string
  requested_by?: string
  raised_at: string
  decide_url: string
  amount_paise?: number
  /* kind 'lms': a teacher's lesson, assignment or quiz (worker teaching/lms_approval.ts). */
  lms_type?: 'lesson' | 'assignment' | 'quiz'
  preview?: string
  open_url?: string
}
interface Inboxed {
  items: Approval[]
  total: number
  by_kind: Record<string, number>
}

const KINDS: Record<string, { label: string; icon: typeof CalendarDays }> = {
  leave: { label: 'Leave', icon: CalendarDays },
  attendance_correction: { label: 'Attendance', icon: PencilLine },
  /* A member of staff asking to fix a day's punch; refusing needs a note they will read. */
  attendance_fix: { label: 'Punch fix', icon: Clock },
  fee_concession: { label: 'Concession', icon: IndianRupee },
  /* A new joining. The button that approved one lived on a screen only the
     admissions desk has, so a school requiring the head's signature had a
     head with nowhere to sign. */
  admission: { label: 'Joining', icon: UserPlus },
  /* A member of staff leaving, sent up by HR once every department signed.
     Approving relieves them and switches off their login; rejecting needs a
     note, which goes back to HR. */
  staff_exit: { label: 'Staff exit', icon: DoorOpen },
  /* A month's payroll sent up for the principal's approval; rejecting
     (send back) needs a note, which goes back to the maker. */
  payroll: { label: 'Payroll', icon: IndianRupee },
  /* A class or subject teacher's LMS lesson, assignment or quiz: hidden from
     the class until approved; approving tells the class as creating would have. */
  lms: { label: 'LMS', icon: BookOpen },
}

export default function Approvals() {
  const toast = useToast()
  const qc = useQueryClient()
  const [note, setNote] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState('')

  /* The inbox polls only while somebody is looking at it, not from a
     background tab; it asks again on returning to the tab and on every
     opening, including from a notification. */
  const every = useVisibleInterval(20_000)
  const { data, isLoading, error } = useQuery({
    queryKey: ['approvals'],
    queryFn: () => api.get<Inboxed>('/api/v1/workflow/approvals'),
    refetchInterval: every,
    refetchOnWindowFocus: true,
    refetchOnMount: 'always',
  })

  /* Rows waiting on the server: only the pressed row is held, the rest of
     the list stays usable while it saves. */
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const removeRow = (old: Inboxed | undefined, id: string, kind: string): Inboxed | undefined => {
    if (!old || !old.items.some((i) => i.id === id)) return old
    return {
      ...old,
      items: old.items.filter((i) => i.id !== id),
      total: Math.max(0, old.total - 1),
      by_kind: { ...old.by_kind, [kind]: Math.max(0, (old.by_kind[kind] ?? 1) - 1) },
    }
  }
  const decide = useMutation({
    mutationFn: ({ url, approve, reason }: { id: string; kind: string; url: string; approve: boolean; reason?: string }) =>
      api.post(url, { decision: approve ? 'approved' : 'rejected', note: reason }),
    onMutate: (v) => setBusy((b) => ({ ...b, [v.id]: true })),
    onSettled: (_r, _e, v) => setBusy((b) => { const n = { ...b }; delete n[v.id]; return n }),
    onSuccess: (_res, v) => {
      // The server has recorded it: drop the row here instead of re-reading the whole inbox.
      qc.setQueryData<Inboxed>(['approvals'], (old) => removeRow(old, v.id, v.kind))
      refreshConcessions(qc)
      toast.ok(v.approve ? 'Approved' : 'Rejected, the requester is told')
    },
  })

  /* LEAVE AND ATTENDANCE CORRECTIONS LEAVE THE LIST ON THE PRESS.

     Optimistic (lib/optimistic): the row goes and the counts drop at once;
     a refusal brings it back with the reason. A fee concession (money) and a
     joining (admission) and a staff exit (it switches off a login) are NOT
     faked -- those keep `decide` above, with that row's buttons held while
     the server records it, and say so only after. */
  type Vote = { id: string; kind: string; url: string; approve: boolean; reason?: string }
  const quick = useOptimisticMutation<Vote>({
    mutationFn: ({ url, approve, reason }) =>
      api.post(url, { decision: approve ? 'approved' : 'rejected', note: reason }),
    queryKeys: [['approvals']],
    apply: (old, v) => removeRow(old as Inboxed, v.id, v.kind),
    confirm: (v) => (v.approve ? 'Approved' : 'Rejected, the requester is told'),
    failure: "Couldn't record that decision",
  })
  const fast = (kind: string) => kind === 'leave' || kind === 'attendance_correction' || kind === 'attendance_fix'
  const vote = (it: Approval, approve: boolean) => {
    if (fast(it.kind)) quick.mutate({ id: it.id, kind: it.kind, url: it.decide_url, approve, reason: note[it.id] })
    else decide.mutate({ id: it.id, kind: it.kind, url: it.decide_url, approve, reason: note[it.id] })
  }

  if (isLoading && !data) return <SkeletonTiles count={2} label="Checking what is waiting on you…" />
  if (error) return <ErrorState error={error} />
  const d = data!
  const items = filter ? d.items.filter((i) => i.kind === filter) : d.items

  return (
    <>
      <PageHead
        eyebrow="Approvals"
        title={d.total === 0 ? 'Nothing is waiting on you' : `${d.total} waiting on you`}
        description="Pending approvals, oldest first."
      />
      <PageBody>
        {/* FIVE ZEROES IS NOT A SUMMARY.

            An empty queue drew the full strip -- Waiting 0, Leave 0,
            Corrections 0, Concessions 0, Admissions 0 -- and then a card
            underneath saying the same thing a sixth time. Six pieces of
            furniture to report that there is no work, on the screen somebody
            opens precisely to find out whether there is any.

            The counts are worth their space the moment one of them is not
            zero: which kind is waiting decides whether this is two minutes or
            an afternoon. So the strip stays for that case exactly, and the
            empty case is one line. */}
        {d.total === 0 ? (
          <Card className="flex flex-col items-center gap-2 px-5 py-10 text-center">
            <span className="rounded-full bg-[hsl(var(--ok,152_45%_92%))] p-2.5">
              <Check className="h-5 w-5 text-[hsl(var(--ok-fg,152_60%_24%))]" aria-hidden />
            </span>
            <p className="text-[15px] font-medium">Nothing is waiting on you</p>
            <p className="max-w-sm text-[13px] text-muted-foreground">
              Every leave request, attendance correction, concession and staff exit has been
              decided. New ones appear here as they are raised.
            </p>
          </Card>
        ) : (
          <>
            <CellGrid cols={4}>
              <Stat label="Waiting" value={d.total} icon={Inbox} />
              {Object.entries(KINDS).map(([key, k]) => (
                <Stat key={key} label={k.label} value={d.by_kind[key] ?? 0} icon={k.icon} />
              ))}
            </CellGrid>

            <Card>
          <CardHeader
            title="Queue"
            description={
              d.total === 0
                ? 'Every request has been decided.'
                : 'Oldest first, the one at the top has waited longest.'
            }
            action={
              <div className="flex flex-wrap gap-1.5">
                <FilterChip on={!filter} onClick={() => setFilter('')}>
                  All
                </FilterChip>
                {Object.entries(KINDS)
                  .filter(([k]) => (d.by_kind[k] ?? 0) > 0)
                  .map(([k, v]) => (
                    <FilterChip key={k} on={filter === k} onClick={() => setFilter(k)}>
                      {v.label} {d.by_kind[k]}
                    </FilterChip>
                  ))}
              </div>
            }
          />
          {items.length === 0 ? (
            <EmptyState
              title="Clear"
              body="Nothing pending."
            />
          ) : (
            /* Five rows, then it scrolls inside itself.

               The queue is the bottom of a page that also carries four stat
               cells and a header, so a principal with twenty requests was
               scrolling the whole document to reach the twentieth and losing
               the counts off the top on the way. Bounding the list keeps the
               summary and the work in one view, which is the only arrangement
               where the counts are any use while you are clearing them.

               Sized in rem rather than by counting rows: a row is two or three
               lines depending on how long the reason is, so a fixed row height
               would clip some and pad others. 34rem is about five typical
               rows, and the last one sits half-visible at the fold, which is
               what tells the eye there is more without needing a shadow. */
            <ul className="max-h-[34rem] divide-y overflow-y-auto overscroll-contain rounded-b-[10px]">
              {items.map((it) => {
                const K = KINDS[it.kind] ?? { label: it.kind, icon: Inbox }
                const Icon = K.icon
                return (
                  <li key={it.id} className="px-5 py-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex min-w-0 gap-3">
                        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <p className="text-[14px] font-medium">{it.title}</p>
                          <p className="mt-0.5 text-[14px] text-muted-foreground [overflow-wrap:anywhere]">{it.detail}</p>
                          {(it.preview || it.open_url) && (
                            <details className="mt-1.5 text-[13px]">
                              <summary className="cursor-pointer select-none text-primary">Preview</summary>
                              {it.preview && (
                                <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-2.5 text-foreground [overflow-wrap:anywhere]">
                                  {it.preview}
                                </p>
                              )}
                              {it.open_url && (
                                <a className="mt-1 inline-flex items-center gap-1 text-primary hover:underline" href={it.open_url} target="_blank" rel="noreferrer">
                                  <ExternalLink className="h-3.5 w-3.5" /> Open the file or link
                                </a>
                              )}
                            </details>
                          )}
                          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                            <Badge>{K.label}</Badge>
                            {it.requested_by && <span>raised by {it.requested_by}</span>}
                            <span>{waited(it.raised_at)}</span>
                            {it.amount_paise != null && (
                              <span className="tabular-nums">{formatPaise(it.amount_paise)}</span>
                            )}
                          </p>
                        </div>
                      </div>
                      {/* On a phone: the note on its own line, Approve and
                          Reject as an even pair under it. It wrapped into
                          note + Approve with Reject stranded on a third line. */}
                      <div className="grid w-full shrink-0 grid-cols-2 items-center gap-2 sm:flex sm:w-auto sm:flex-wrap">
                        <Input
                          value={note[it.id] ?? ''}
                          onChange={(x) => setNote({ ...note, [it.id]: x })}
                          placeholder={it.kind === 'staff_exit' || it.kind === 'attendance_fix' || it.kind === 'payroll' ? 'Note (needed to reject)' : 'Note (optional)'}
                          className="col-span-2 w-full sm:w-56"
                        />
                        <Button
                          size="sm"
                          disabled={!!busy[it.id]}
                          pending={!!busy[it.id] && decide.variables?.id === it.id && decide.variables?.approve}
                          onClick={() => vote(it, true)}
                        >
                          <CheckCheck className="h-3.5 w-3.5" />
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!!busy[it.id]}
                          onClick={() => vote(it, false)}
                        >
                          Reject
                        </Button>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {decide.isError && (
            <p className="border-t px-5 py-2.5 text-[13px] text-destructive">
              {decide.error instanceof Error ? decide.error.message : 'Could not record the decision'}
            </p>
              )}
            </Card>
          </>
        )}
      </PageBody>
    </>
  )
}

function FilterChip({
  on,
  onClick,
  children,
}: {
  on: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'rounded-md border px-2 py-0.5 text-[13px] transition-colors duration-150',
        on ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent',
      )}
    >
      {children}
    </button>
  )
}

/**
 * How long this has sat unanswered.
 *
 * An absolute timestamp makes a reader do arithmetic. The number that matters
 * to whoever is holding up a teacher's leave is the elapsed one.
 */
function waited(iso: string) {
  /* Postgres wrote the offset as "+00" — an hour with no minutes, which is
     valid ISO 8601 and which JavaScript refuses to parse. Every date on this
     screen therefore came out Invalid, and the arithmetic below printed
     "NaNd waiting" against a request somebody was actually waiting on.
  
     The server emits "+00:00" now. This still repairs the short form, because
     a page held open across the deploy is reading the old shape, and a stored
     row somewhere may yet carry it. */
  const at = new Date(/[+-]\d{2}$/.test(iso) ? iso + ':00' : iso)
  if (Number.isNaN(at.getTime())) return ''
  const mins = Math.max(0, (Date.now() - at.getTime()) / 60000)
  if (mins < 60) return 'just now'
  const hours = mins / 60
  if (hours < 24) return `${Math.round(hours)}h waiting`
  return `${Math.round(hours / 24)}d waiting`
}
