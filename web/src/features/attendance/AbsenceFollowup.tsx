import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CheckCircle2, Download, Phone, Printer } from 'lucide-react'
import { api } from '@/lib/api'
import { MoreActions } from '@/components/MoreActions'
import { printDocument } from '@/lib/print'
import { saveFile } from '@/lib/save-file'
import {
  PageHead, PageBody, Card, CardHeader, Button, Select, Input,
  Field, SkeletonTable, ErrorState, EmptyState, FormNotice, Badge, ExportButton } from '@/components/ui'

/* Absentee follow-up.
 *
 * The register says who is away; this screen is what the office does next —
 * ring the parent and write down why. The day's absentees come grouped by
 * section; each row shows the child, admission number, and the father's and
 * mother's numbers as tap-to-call buttons, with a Pending/Called dropdown and
 * the reason the parent gave.
 *
 * The office works one section at a time: fill in the rows, then press Done
 * at the bottom of the section. Done saves every row in that section in one
 * go and stamps the section as finished, by whom and when.
 *
 * The same screen reviews a past day: changing the date refetches and shows
 * the responses already stored, and which sections were finished.
 *
 * Nothing is gated here. The server scopes the rows by permission — a class
 * teacher sees only their own sections, and a read.all holder sees the whole
 * school — from the one screen. */

type CallStatus = 'not_called' | 'called' | 'no_answer' | 'reached'

interface Contact {
  name: string
  phone: string
  relation: string
  /** The guardian the school treats as first contact. */
  primary?: number | boolean
}

interface Absentee {
  student_id: string
  name: string
  admission_no: string
  /* Every guardian with a number on file, father first then mother then the
     primary. Only those with a number are here, so there is nothing to draw a
     dead "no number" row for. */
  contacts?: Contact[]
  /** What the register says: absent, late or half_day. */
  mark?: string
  call_status: CallStatus
  parent_response?: string
  /** The guardian number rung, picked on the row. */
  called_phone?: string
  /** "reason|status" when the parent applied for leave or reported the absence. */
  informed?: string | null
}

/* "father" -> "Father". The relation is whatever the guardian was stored as,
   so an unusual one still reads sensibly rather than as a raw lowercase word. */
function relationLabel(relation: string, name: string): string {
  const r = relation?.trim()
  if (!r) return name || 'Guardian'
  return r.charAt(0).toUpperCase() + r.slice(1)
}

interface AbsenteeSection {
  section_id: string
  section_name: string
  class_name: string
  students: Absentee[]
  done: boolean
  done_by?: string
  done_at?: string
}

interface AbsenteesResponse {
  date: string
  sections: AbsenteeSection[]
}

/* Two choices on the dropdown: has this family been rung or not. Older rows
   may carry 'no_answer'/'reached' from before the dropdown was simplified;
   those still display, under their own label, until the row is re-saved. */
const STATUS_OPTIONS: { value: CallStatus; label: string }[] = [
  { value: 'not_called', label: 'Pending' },
  { value: 'called', label: 'Called' },
]
const LEGACY_LABEL: Partial<Record<CallStatus, string>> = {
  no_answer: 'No answer',
  reached: 'Reached',
}

function statusOptions(current: CallStatus) {
  const legacy = LEGACY_LABEL[current]
  return legacy ? [...STATUS_OPTIONS, { value: current, label: legacy }] : STATUS_OPTIONS
}

/** Today, as YYYY-MM-DD in the browser's own timezone. */
function today(): string {
  const d = new Date()
  const off = d.getTimezoneOffset()
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 10)
}

/* THE DAY'S SHEET (owner, 2026-10-30): one block per child -- name, class,
   admission no, date, parent name and number on one line, the remark on the
   line below. Built from the list on screen, so it can be taken out before
   anyone has rung (remarks left blank, to write in by hand) as well as after. */
interface SheetRow { name: string; cls: string; adm: string; date: string; parent: string; phone: string; remark: string }

function sheetRows(sections: AbsenteeSection[], onDate: string, withRemarks: boolean): SheetRow[] {
  const [y, m, d] = onDate.split('-')
  const date = `${d}-${m}-${y}`
  return sections.flatMap((s) => s.students.map((st) => {
    /* With remarks, the parent who was rung replaces the full list. */
    const all = st.contacts ?? []
    const rung = withRemarks && st.called_phone ? all.find((c) => c.phone === st.called_phone) : undefined
    const cs: Contact[] = rung ? [rung] : withRemarks && st.called_phone ? [{ name: '', phone: st.called_phone, relation: '' }] : all
    const informed = st.informed ? `Informed by parent: ${st.informed.split('|')[0]}` : ''
    return {
      name: st.name,
      cls: `${s.class_name} ${s.section_name}`.trim(),
      adm: st.admission_no,
      date,
      parent: cs.map((c) => `${relationLabel(c.relation, c.name)}${c.name ? `: ${c.name}` : ''}${c.primary ? ' (Primary)' : ''}`).join(' / '),
      phone: cs.map((c) => c.phone).join(' / '),
      remark: withRemarks ? [st.parent_response ?? '', informed].filter(Boolean).join(' · ') : '',
    }
  }))
}

const SHEET_HEAD = ['Name', 'Class', 'Adm No', 'Date', 'Parent name', 'Number']

/* The sheet as a real Excel file, built by the server so the remark is one
   merged cell under Name to Number (worker/src/routes/daily.ts absenteeSheet). */
function downloadSheet(onDate: string, sectionId: string, withRemarks: boolean) {
  const q = new URLSearchParams({ on_date: onDate, remarks: withRemarks ? '1' : '0' })
  if (sectionId) q.set('section_id', sectionId)
  return saveFile(`/api/v1/attendance/absentees/sheet?${q}`, `absentees-${onDate}.xlsx`)
}

function printSheetRows(rows: SheetRow[], onDate: string) {
  const table = document.createElement('table')
  const head = table.createTHead().insertRow()
  for (const h of SHEET_HEAD) {
    const th = document.createElement('th')
    th.textContent = h
    head.appendChild(th)
  }
  const body = table.createTBody()
  for (const r of rows) {
    const tr = body.insertRow()
    for (const v of [r.name, r.cls, r.adm, r.date, r.parent, r.phone]) tr.insertCell().textContent = v
    const rr = body.insertRow()
    // The remark spans the whole row, Name to Number.
    const remark = rr.insertCell()
    remark.colSpan = SHEET_HEAD.length
    const label = document.createElement('strong')
    label.textContent = 'Reason for absence: '
    remark.append(label, r.remark)
    // A blank remark gets room to write in by hand.
    remark.style.height = r.remark ? '' : '28px'
  }
  const wrap = document.createElement('div')
  wrap.appendChild(table)
  printDocument({ source: wrap, title: 'Absentee follow-up', subtitle: `${rows.length} absent · ${rows[0]?.date ?? onDate}` })
}

function fmtStamp(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })
}

export default function AbsenceFollowup({ embedded = false }: { embedded?: boolean } = {}) {
  const [onDate, setOnDate] = useState(today)
  const [sectionId, setSectionId] = useState('')
  // Find one child across the day's absentees by name or admission number.
  const [nameQ, setNameQ] = useState('')
  // Export: who was called, and what the parent said, over a date range the office picks.
  const [exportFrom, setExportFrom] = useState(today)
  const [exportTo, setExportTo] = useState(today)

  const params = new URLSearchParams({ on_date: onDate })
  if (sectionId) params.set('section_id', sectionId)

  const { data, isLoading, error } = useQuery({
    queryKey: ['absentees', onDate, sectionId],
    queryFn: () => api.get<AbsenteesResponse>(`/api/v1/attendance/absentees?${params}`),
    /* A leave sent after the child was marked absent moves them to "Informed by parent" within a minute. */
    refetchInterval: 60_000,
  })

  /* The section dropdown is built from what the day returns, but a filtered
     fetch returns only the one section — which would collapse the dropdown to
     that single choice and strand the teacher there. So the full list is
     remembered from the last unfiltered load and kept for the picker. */
  const [allSections, setAllSections] = useState<{ value: string; label: string }[]>([])
  useEffect(() => {
    if (!sectionId && data?.sections) {
      setAllSections(
        data.sections.map((s) => ({
          value: s.section_id,
          label: `${s.class_name} ${s.section_name}`,
        })),
      )
    }
  }, [data, sectionId])

  const sections = data?.sections ?? []
  const total = sections.reduce((n, s) => n + s.students.length, 0)
  const pending = sections.reduce(
    (n, s) => n + s.students.filter((st) => st.call_status === 'not_called' && !st.informed).length,
    0,
  )

  /* The date / section / search controls, kept together so the hub can show
     them at the top of the tab body while the standalone screen keeps them in
     the PageHead. Either way they are the same controls. */
  const controls = (
    <>
      <Field label="Date">
        <Input type="date" value={onDate} onChange={setOnDate} />
      </Field>
      <Field label="Section">
        <Select
          value={sectionId}
          onChange={setSectionId}
          placeholder={isLoading ? "Loading…" : "All sections"}
          options={allSections}
        />
      </Field>
      <Field label="Search">
        <Input value={nameQ} onChange={setNameQ} placeholder="Name or admission no." />
      </Field>
    </>
  )

  /* Export: a call log over whatever range the office picks, not just today
     (owner, 2026-10-29: "add export for absentee follow up ... custom date
     from and to"). absentee_followups (worker/src/routes/admin/export.ts)
     already existed for the last 180 days; it now takes from/to instead. */
  const exportRow = (
    <div className="flex flex-wrap items-end gap-3">
      <Field label="Export from">
        <Input type="date" value={exportFrom} onChange={setExportFrom} />
      </Field>
      <Field label="Export to">
        <Input type="date" value={exportTo} onChange={setExportTo} />
      </Field>
      <ExportButton report="absentee_followups" label="Export call log" query={{ from: exportFrom, to: exportTo }} />
    </div>
  )

  /* The day on screen as a sheet: before the calls (no remarks) or after. */
  const dayRows = (withRemarks: boolean) => sheetRows(sections, onDate, withRemarks)
  /* The four sheet buttons and the call log under one button (owner,
     2026-12-22: "many options like print export import, on the phone it
     looks clumsy"). */
  const sheetRow = total > 0 && (
    <MoreActions label="Export or print">
      <Button variant="secondary" onClick={() => void downloadSheet(onDate, sectionId, false)}>
        <Download className="h-4 w-4" />
        Export list
      </Button>
      <Button variant="secondary" onClick={() => void downloadSheet(onDate, sectionId, true)}>
        <Download className="h-4 w-4" />
        Export with remarks
      </Button>
      <Button variant="secondary" onClick={() => printSheetRows(dayRows(false), onDate)}>
        <Printer className="h-4 w-4" />
        Print list
      </Button>
      <Button variant="secondary" onClick={() => printSheetRows(dayRows(true), onDate)}>
        <Printer className="h-4 w-4" />
        Print with remarks
      </Button>
      <div className="border-t p-2">{exportRow}</div>
    </MoreActions>
  )

  const content = (
    <>
        {isLoading ? (
          <SkeletonTable columns={5} />
        ) : error ? (
          <ErrorState error={error} />
        ) : total === 0 ? (
          <EmptyState
            title="Nobody is marked absent for this day."
            body="No absent children yet."
          />
        ) : (
          <>
            <p className="text-[13px] text-muted-foreground">
              {total} absent · {pending} pending ·{' '}
              {sections.filter((s) => s.done).length}/{sections.length} sections done
            </p>
            {(() => {
              /* Name/admission search narrows the rows shown, across every
                 section, without touching what a section's Done saves (that
                 works off the edits a person actually made, not the list). A
                 section with no match after filtering drops out. */
              const nq = nameQ.trim().toLowerCase()
              const shown = nq
                ? sections
                    .map((s) => ({
                      ...s,
                      students: s.students.filter(
                        (st) =>
                          st.name.toLowerCase().includes(nq) ||
                          st.admission_no.toLowerCase().includes(nq),
                      ),
                    }))
                    .filter((s) => s.students.length > 0)
                : sections.filter((s) => s.students.length > 0)
              if (nq && shown.length === 0) {
                return (
                  <p className="text-[13px] text-muted-foreground">
                    No absentee matches “{nameQ}” on this day.
                  </p>
                )
              }
              return shown.map((s) => (
                <SectionCard
                  key={`${s.section_id}:${onDate}`}
                  section={s}
                  onDate={onDate}
                  filterSectionId={sectionId}
                />
              ))
            })()}
          </>
        )}
    </>
  )

  return (
    <>
      {/* Embedded in the Attendance hub, this screen drops its own PageHead —
          the hub carries the one title (and its own PageBody) — but keeps its
          controls, shown as a row above the body instead. */}
      {embedded ? (
        <>
          {/* Full-width stacked on a phone; the desktop row (sm+) is unchanged. */}
          <div className="mb-3 grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">{controls}{sheetRow}</div>
          {!sheetRow && <div className="mb-3">{exportRow}</div>}
          {content}
        </>
      ) : (
        <>
          {/* Filters and buttons in the body, full width: the header's slot beside
              search is too narrow and squeezed the date into a column. */}
          <PageHead eyebrow="Attendance" title="Absentee follow-up" />
          <PageBody>
            <div className="mb-3 grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">{controls}{sheetRow}</div>
            {!sheetRow && <div className="mb-3">{exportRow}</div>}
            {content}
          </PageBody>
        </>
      )}
    </>
  )
}

/* One section's absentees, edited together and saved with one Done. The edits
   live here (keyed by student) so Done can send every row in one request. */
function SectionCard({
  section,
  onDate,
  filterSectionId,
}: {
  section: AbsenteeSection
  onDate: string
  filterSectionId: string
}) {
  const qc = useQueryClient()

  type Edit = { call_status: CallStatus; parent_response: string; called_phone: string }

  /* `edits` holds ONLY the rows this person has changed and not yet had
     confirmed by the server — a thin overlay, never a full snapshot. Every
     row's effective value is its override if one exists, otherwise whatever
     the server last returned. Keeping it this way means fresh server data
     (from a refetch, or another clerk's save) shows through automatically on
     any row this person hasn't touched, and a successful save leaves the typed
     value on screen until the refetch confirms it — no revert flash, and no
     stale display if that refetch never lands. */
  const [edits, setEdits] = useState<Record<string, Edit>>({})

  const serverValue = (st: Absentee): Edit => ({
    call_status: st.call_status ?? 'not_called',
    parent_response: st.parent_response ?? '',
    called_phone: st.called_phone ?? '',
  })
  const effective = (st: Absentee): Edit => edits[st.student_id] ?? serverValue(st)

  /* When new server data arrives, drop any override the server has now caught
     up to — that change is saved, so the row can read from the server again.
     Overrides that still differ are genuine unsaved edits and are kept. */
  useEffect(() => {
    setEdits((prev) => {
      const next: Record<string, Edit> = {}
      for (const st of section.students) {
        const e = prev[st.student_id]
        if (!e) continue
        const srv = serverValue(st)
        if (e.call_status !== srv.call_status || e.parent_response !== srv.parent_response || e.called_phone !== srv.called_phone) {
          next[st.student_id] = e
        }
      }
      return next
    })
  }, [section.students])

  const dirty = section.students.some((st) => Boolean(edits[st.student_id]))

  const finish = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean }>('/api/v1/attendance/absentees/section-done', {
        section_id: section.section_id,
        on_date: onDate,
        entries: section.students.map((st) => ({
          student_id: st.student_id,
          ...effective(st),
        })),
      }),
    onSuccess: () => {
      // Keep the overlay; the refetch's reconciliation above clears each row as
      // the server confirms it, so nothing flashes back and nothing is lost.
      qc.invalidateQueries({ queryKey: ['absentees', onDate, filterSectionId] })
    },
  })

  const called = section.students.filter(
    (st) => effective(st).call_status !== 'not_called',
  ).length

  return (
    <Card>
      <CardHeader
        title={`${section.class_name} ${section.section_name}`}
        description={`${section.students.length} absent · ${called} called`}
        action={
          section.done && section.done_at ? (
            <Badge tone="success">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Done{section.done_by ? ` by ${section.done_by}` : ''} · {fmtStamp(section.done_at)}
            </Badge>
          ) : undefined
        }
      />
      <div className="divide-y">
        {[...section.students].sort((a, b) => Number(!!a.informed || a.mark === 'leave') - Number(!!b.informed || b.mark === 'leave')).map((st, i, all) => {
          const e = effective(st)
          /* THE PARENT ALREADY WROTE IN: below the ones to ring, under their own
             heading, so the list to call is only the families nobody has heard from. */
          const isInf = (x: Absentee) => !!x.informed || x.mark === 'leave'
          const firstInformed = isInf(st) && (i === 0 || !isInf(all[i - 1]))
          return (<div key={st.student_id}>
            {firstInformed && (
              <div className="bg-[#f0fdf4] px-5 py-2 text-[12px] font-bold uppercase tracking-wide text-[#15803d]">
                Informed by parent · no call needed
              </div>
            )}
            <AbsenteeRow
              key={st.student_id}
              student={st}
              edit={e}
              onChange={(patch) =>
                setEdits((prev) => ({ ...prev, [st.student_id]: { ...e, ...patch } }))
              }
            />
          </div>)
        })}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t px-5 py-3">
        {finish.isError && <FormNotice error={finish.error} />}
        {section.done && !dirty && !finish.isPending && (
          <span className="text-[13px] text-muted-foreground">
            All responses for this section are saved.
          </span>
        )}
        <Button onClick={() => finish.mutate()} disabled={finish.isPending}>
          <Check className="h-4 w-4" />
          {finish.isPending
            ? 'Saving…'
            : section.done
              ? dirty ? 'Save changes' : 'Done'
              : 'Done'}
        </Button>
      </div>
    </Card>
  )
}

/* A phone number, as a button that dials it. Only rendered for a guardian who
   has a number, so there is never a dead control. The relation (Father, Mother,
   …) leads, with the guardian's own name beneath it and the number to dial. */
function CallButton({ label, name, phone, primary }: { label: string; name: string; phone: string; primary?: boolean }) {
  return (
    <a
      href={`tel:${phone}`}
      /* max-w-full + min-w-0: a long guardian name ran past the card at 360-430 (owner, 2026-11-20). */
      className="inline-flex min-w-0 max-w-full shrink-0 items-center gap-2 rounded-full bg-primary px-3.5 py-1.5 text-[13px] font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
    >
      <Phone className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block break-words">
          {label}
          {name && name !== label ? (
            <span className="font-normal"> · {name}</span>
          ) : null}
          {primary ? <span className="font-normal"> · Primary</span> : null}
        </span>
        <span className="block font-mono text-[12px]">{phone}</span>
      </span>
    </a>
  )
}

function AbsenteeRow({
  student,
  edit,
  onChange,
}: {
  student: Absentee
  edit: { call_status: CallStatus; parent_response: string; called_phone: string }
  onChange: (patch: Partial<{ call_status: CallStatus; parent_response: string; called_phone: string }>) => void
}) {
  return (
    <div className="grid gap-3 px-5 py-4 sm:grid-cols-[1fr_auto] sm:items-start">
      <div className="min-w-0 space-y-2">
        <div>
          <span className="text-[14px] font-medium">{student.name}</span>
          {student.informed && (
            <span className="ml-2 rounded-md bg-[#dcfce7] px-2 py-0.5 text-[12px] font-semibold text-[#15803d]">
              {student.mark === 'leave' ? 'On leave (LV)' : 'Informed by parent'}: {student.informed.split('|')[0]}
            </span>
          )}
          <span className="ml-2 font-mono text-[12px] text-muted-foreground">
            {student.admission_no}
          </span>
          {/* Absent, late or half day -- said before anybody dials, because
              "why is he not in school" is the wrong question for a child who
              walked in at ten. */}
          {student.mark && (
            <Badge
              tone={student.mark === 'absent' ? 'danger' : 'warning'}
              className="ml-2 align-middle"
            >
              {student.mark === 'half_day' ? 'Half day' : student.mark === 'late' ? 'Came late' : 'Absent'}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {student.contacts && student.contacts.length > 0 ? (
            student.contacts.map((c, i) => (
              <CallButton
                key={`${c.phone}:${i}`}
                label={relationLabel(c.relation, c.name)}
                name={c.name}
                phone={c.phone}
                primary={Boolean(c.primary)}
              />
            ))
          ) : (
            <span className="text-[13px] text-muted-foreground">No number on file</span>
          )}
        </div>
      </div>

      <div className="grid gap-2 sm:w-[420px] sm:grid-cols-[130px_1fr]">
        <Select
          value={edit.call_status}
          onChange={(v) => {
            const cs = student.contacts ?? []
            const first = (cs.find((c) => c.primary) ?? cs[0])?.phone ?? ''
            onChange(v === 'not_called'
              ? { call_status: v as CallStatus, called_phone: '' }
              : { call_status: v as CallStatus, called_phone: edit.called_phone || first })
          }}
          options={statusOptions(edit.call_status)}
        />
        <Input
          value={edit.parent_response}
          onChange={(v) => onChange({ parent_response: v })}
          placeholder="Why absent, the parent's reason"
          srLabel="Parent's reason for the absence"
        />
        {/* Which parent was rung, once the row says Called. */}
        {edit.call_status !== 'not_called' && (student.contacts?.length ?? 0) > 0 && (
          <div className="sm:col-span-2">
            <Select
              value={edit.called_phone}
              onChange={(v) => onChange({ called_phone: v })}
              placeholder="Who was called"
              options={(student.contacts ?? []).map((c) => ({
                value: c.phone,
                label: `${relationLabel(c.relation, c.name)}${c.name ? ` ${c.name}` : ''}${c.primary ? ' (Primary)' : ''} · ${c.phone}`,
              }))}
            />
          </div>
        )}
      </div>
    </div>
  )
}
