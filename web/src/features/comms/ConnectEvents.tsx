/* Events & reminders (worker/src/routes/comms/yajur_connect_events.ts), laid
   out like the original Connect app (owner, 2026-12-12): Add event, an info
   line, and one card per upcoming event. Add event and delete go through the
   School Calendar's own API (academics/admin/calendar), so an event added here
   is the same entry the calendar shows. The ERP does not send event reminders
   by itself yet, so the info line says so and each card has Send a reminder,
   which opens Send a notice with the event filled in. */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarPlus, Info, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { Button, Card, ConfirmButton, Dialog, EmptyState, ErrorState, Field, FormNotice, Input, Loading, Select, Textarea } from '@/components/ui'

interface ConnectEvent {
  id: string
  name: string
  kind: string
  on_date: string
  ends_on: string | null
  starts_at: string | null
  venue: string | null
  section_id: string | null
  who: string
  source?: 'calendar' | 'event'
}

const longDay = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })
}
function untilLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const t = new Date(); t.setHours(0, 0, 0, 0)
  const days = Math.round((new Date(y, m - 1, d).getTime() - t.getTime()) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  return days > 0 ? `In ${days} days` : `${-days} days ago`
}
const KINDS = [
  { value: 'event', label: 'Event' }, { value: 'ptm', label: 'PTM' }, { value: 'exam', label: 'Exam' }, { value: 'holiday', label: 'Holiday' }, { value: 'vacation', label: 'Vacation' },
]
const WHO = [{ value: 'all', label: 'Whole school' }, { value: 'students', label: 'Students and parents' }, { value: 'staff', label: 'Staff' }]

export default function ConnectEvents({ onSend }: { onSend: (prefill: { name: string; sections: string[] }) => void }) {
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const q = useQuery({ queryKey: ['connect', 'events'], queryFn: () => api.get<{ items: ConnectEvent[] }>('/api/v1/comms/yajur-connect/events') })
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/academics/admin/calendar/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['connect', 'events'] }),
  })
  const items = q.data?.items ?? []
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button onClick={() => setAdding(true)}><CalendarPlus className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Add event</Button>
      </div>
      <p className="flex gap-2 rounded-lg border border-info/30 bg-info/10 p-3 text-[13px] text-info">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>Add an event with its date and who it is for; it goes into the School Calendar. Reminders are not sent automatically: use <b>Send a reminder</b> on an event to send parents an approved template. Opted-out parents are always excluded.</span>
      </p>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : items.length === 0 ? (
        <Card><EmptyState title="No upcoming events." body="Add an event here or in the School Calendar and it appears with a Send a reminder button." /></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((e) => (
            <Card key={e.id} className="flex min-w-0 flex-col gap-1 p-4 transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0">
              <div className="flex items-start justify-between gap-2">
                <span className="rounded-full bg-muted px-2 py-0.5 text-[12px] font-medium">{untilLabel(e.on_date)}</span>
                {e.source !== 'event' && (
                  <ConfirmButton variant="ghost" size="sm" tone="danger" aria-label={`Delete ${e.name}`} question={`Delete "${e.name}" from the School Calendar?`} confirmLabel="Delete" onConfirm={() => del.mutate(e.id)}>
                    <Trash2 className="size-4" aria-hidden />
                  </ConfirmButton>
                )}
              </div>
              <div className="break-words text-[16px] font-semibold">{e.name}</div>
              <div className="text-[13px] text-muted-foreground">
                {longDay(e.on_date)}{e.ends_on && e.ends_on !== e.on_date ? ` to ${longDay(e.ends_on)}` : e.starts_at ? ` · ${e.starts_at}` : ''}
              </div>
              <div className="text-[13px]"><span className="text-muted-foreground">To</span> {e.who}</div>
              {e.venue && <div className="text-[13px]"><span className="text-muted-foreground">At</span> {e.venue}</div>}
              <div className="text-[12px] text-muted-foreground">No automatic reminders</div>
              <div className="mt-auto pt-2">
                <Button size="sm" variant="secondary" onClick={() => onSend({ name: e.name, sections: e.section_id ? [e.section_id] : [] })}>Send a reminder</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      <FormNotice error={del.error} />
      {adding && <AddEvent onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void qc.invalidateQueries({ queryKey: ['connect', 'events'] }) }} />}
    </div>
  )
}

function AddEvent({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [on, setOn] = useState('')
  const [to, setTo] = useState('')
  const [kind, setKind] = useState('event')
  const [who, setWho] = useState('all')
  const [note, setNote] = useState('')
  const save = useMutation({
    mutationFn: () => api.post('/api/v1/academics/admin/calendar', { name: name.trim(), on_date: on, to_date: to || undefined, kind, applies_to: who, description: note.trim() || undefined }),
    onSuccess: onSaved,
  })
  return (
    <Dialog onClose={onClose} title="Add event" description="Saved in the School Calendar."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!name.trim() || !on} pending={save.isPending} onClick={() => save.mutate()}>Add event</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Event name" required><Input value={name} onChange={setName} placeholder="Sports day" /></Field></div>
        <Field label="Date" required><Input type="date" value={on} onChange={setOn} /></Field>
        <Field label="Last day (optional)"><Input type="date" value={to} onChange={setTo} /></Field>
        <Field label="Kind"><Select value={kind} onChange={setKind} options={KINDS} /></Field>
        <Field label="For"><Select value={who} onChange={setWho} options={WHO} /></Field>
        <div className="sm:col-span-2"><Field label="Notes (optional)"><Textarea value={note} onChange={setNote} rows={2} /></Field></div>
        <div className="sm:col-span-2"><FormNotice error={save.error} /></div>
      </div>
    </Dialog>
  )
}
