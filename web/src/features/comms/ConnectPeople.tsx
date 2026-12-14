import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, MessageCircle, MessageSquare, Pencil, Upload, UserPlus } from 'lucide-react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, apiPath } from '@/lib/api'
import { Button, Card, Checkbox, Dialog, EmptyState, ErrorState, Loading, Select, Table, Td } from '@/components/ui'
import { useFeatureHref } from '@/features/bento/bento-kit'
import AdmitStudent from '@/features/setup/AdmitStudent'
import ImportStudents from '@/features/setup/ImportStudents'
import { ExportRows, SearchBox, type Column } from '@/components/rows'
import { TitleActions } from './connect-title'

/* Students & parents, one row per student with Father and Mother side by
   side, as the original Connect app (owner, 2026-12-12). Import CSV and Add
   student open the ERP's own student import and admission forms; the pencil
   opens the student's record. There is no second student store here.
   Earlier note: Students & parents (worker/src/routes/comms/yajur_connect_people.ts):
   every active student with each parent's number, straight from the ERP.
   "Has a number" means a number that can be read; the ERP does not know who
   is on WhatsApp. */

type Status = 'has_number' | 'no_number' | 'opted_out'
interface PersonRow {
  student_id: string; student_name: string; admission_no: string | null; class_id: string | null; class_name: string | null; section_name: string | null
  guardian_id: string | null; guardian_name: string | null; relation: string | null; phone: string | null; status: Status
}
interface PeopleList { items: PersonRow[]; classes: { id: string; name: string }[]; truncated: boolean }

type Parent = { id: string | null; name: string; phone: string | null; status: Status }
interface Student {
  id: string; name: string; admission_no: string | null; class_name: string; section: string
  father: Parent | null; mother: Parent | null; others: Parent[]
}
const GUARDIANS: { value: string; label: string }[] = [
  { value: '', label: 'All guardians' }, { value: 'has_number', label: 'Has a number' }, { value: 'no_number', label: 'No number' }, { value: 'opted_out', label: 'Opted out' },
]
const parentCell = (g: Parent | null) => (g ? [g.name, g.phone ? `+${g.phone}` : ''].filter(Boolean).join(' ') : '')
const EXPORT: Column<Student>[] = [
  { header: 'Student', value: (p) => p.name },
  { header: 'Admission no', value: (p) => p.admission_no },
  { header: 'Class', value: (p) => p.class_name },
  { header: 'Section', value: (p) => p.section },
  { header: 'Father', value: (p) => p.father?.name ?? '' },
  { header: 'Father number', value: (p) => p.father?.phone ?? '' },
  { header: 'Mother', value: (p) => p.mother?.name ?? '' },
  { header: 'Mother number', value: (p) => p.mother?.phone ?? '' },
  { header: 'Other guardians', value: (p) => p.others.map(parentCell).join('; ') },
]

function group(rows: PersonRow[]): Student[] {
  const out = new Map<string, Student>()
  for (const r of rows) {
    let s = out.get(r.student_id)
    if (!s) {
      s = { id: r.student_id, name: r.student_name, admission_no: r.admission_no, class_name: r.class_name ?? '', section: r.section_name ?? '', father: null, mother: null, others: [] }
      out.set(r.student_id, s)
    }
    if (!r.guardian_id && !r.guardian_name) continue
    const g: Parent = { id: r.guardian_id, name: r.guardian_name ?? '', phone: r.phone, status: r.status }
    const rel = (r.relation ?? '').toLowerCase()
    if (/father|dad/.test(rel) && !s.father) s.father = g
    else if (/mother|mom|mum/.test(rel) && !s.mother) s.mother = g
    else s.others.push(g)
  }
  return [...out.values()]
}

function ParentCell({ g, studentId, onMessage }: { g: Parent | null; studentId: string; onMessage: (guardianId: string, studentId: string) => void }) {
  const [copied, setCopied] = useState(false)
  if (!g) return <span className="text-muted-foreground">—</span>
  return (
    <div className="min-w-0">
      <div className="break-words font-medium">{g.name || '—'}</div>
      {g.phone ? (
        <div className="mt-1 flex flex-wrap items-center gap-1 text-[12.5px] text-muted-foreground">
          <MessageCircle className="size-3.5 text-success" aria-hidden />
          <span className="tabular-nums">+{g.phone}</span>
          <button type="button" aria-label={`Copy +${g.phone}`} title={copied ? 'Copied' : 'Copy number'} className="grid size-7 place-items-center rounded hover:bg-muted"
            onClick={() => { void navigator.clipboard?.writeText(`+${g.phone}`); setCopied(true); window.setTimeout(() => setCopied(false), 1500) }}>
            <Copy className="size-3.5" aria-hidden />
          </button>
          {g.status === 'has_number' && g.id && (
            <button type="button" aria-label={`Message ${g.name}`} title="Message on WhatsApp" className="grid size-7 place-items-center rounded hover:bg-muted"
              onClick={() => onMessage(g.id!, studentId)}><MessageSquare className="size-3.5" aria-hidden /></button>
          )}
          {g.status === 'opted_out' && <span className="text-destructive">Opted out</span>}
        </div>
      ) : <div className="mt-1 text-[12.5px] text-muted-foreground">No number</div>}
    </div>
  )
}

export default function ConnectPeople({ onMessage }: { onMessage: (guardianId: string, studentId: string) => void }) {
  const navigate = useNavigate()
  const studentHref = useFeatureHref('institution_admin.students.student_360')
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const [classId, setClassId] = useState('')
  const [section, setSection] = useState('')
  const [status, setStatus] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState<'' | 'add' | 'import'>('')
  useEffect(() => { const h = setTimeout(() => setTerm(q.trim()), 300); return () => clearTimeout(h) }, [q])
  useEffect(() => setSection(''), [classId])
  const query = { q: term || undefined, class_id: classId || undefined, status: (status || undefined) as Status | undefined }
  const list = useQuery({
    queryKey: ['connect', 'people', query],
    queryFn: () => api.get<PeopleList>(apiPath('GET /comms/yajur-connect/people', undefined, query)),
    placeholderData: keepPreviousData,
  })
  const all = useQuery({
    queryKey: ['connect', 'people', {}],
    queryFn: () => api.get<PeopleList>(apiPath('GET /comms/yajur-connect/people', undefined, {})),
    staleTime: 300_000,
  })
  const d = list.data
  const grouped = useMemo(() => group(d?.items ?? []), [d])
  const sections = useMemo(() => [...new Set(grouped.map((s) => s.section).filter(Boolean))].sort(), [grouped])
  const students = section ? grouped.filter((s) => s.section === section) : grouped
  const total = useMemo(() => new Set((all.data?.items ?? []).map((r) => r.student_id)).size, [all.data])
  const chosen = picked.size > 0 ? students.filter((s) => picked.has(s.id)) : students
  const allTicked = students.length > 0 && students.every((s) => picked.has(s.id))

  return (
    <div className="space-y-3">
      <TitleActions className="flex flex-wrap justify-end gap-2">
        <ExportRows rows={chosen} columns={EXPORT} name="students-and-parents" />
        <Button variant="secondary" onClick={() => setDialog('import')}><Upload className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Import CSV</Button>
        <Button onClick={() => setDialog('add')}><UserPlus className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Add student</Button>
      </TitleActions>
      <Card>
        <div className="flex flex-col gap-2 p-3 sm:flex-row sm:flex-wrap sm:items-center">
          <SearchBox value={q} onChange={setQ} placeholder="Search student or parent name / number" className="w-full sm:min-w-[240px] sm:flex-1" />
          <div className="grid grid-cols-3 gap-2 sm:flex">
            <div className="min-w-0 sm:w-40">
              <Select value={classId} onChange={setClassId} options={[{ value: '', label: 'All classes' }, ...(d?.classes ?? []).map((k) => ({ value: k.id, label: k.name }))]} />
            </div>
            <div className="min-w-0 sm:w-36">
              <Select value={section} onChange={setSection} options={[{ value: '', label: 'All sections' }, ...sections.map((x) => ({ value: x, label: x }))]} />
            </div>
            <div className="min-w-0 sm:w-40"><Select value={status} onChange={setStatus} options={GUARDIANS} /></div>
          </div>
          <span className="text-[13px] text-muted-foreground sm:ms-auto">{students.length} of {total || students.length} students</span>
        </div>
      </Card>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : students.length === 0 ? (
        <Card><EmptyState title="No students match." body="Students and parents come from the student records. Change the search or filters." /></Card>
      ) : (
        <>
          <div className="flex items-center gap-3 px-1 text-[13px]">
            <Checkbox label={picked.size > 0 ? `${picked.size} selected, Export takes only these` : 'Select all'} checked={allTicked} onChange={(on) => setPicked(on ? new Set(students.map((s) => s.id)) : new Set())} />
          </div>
          <Table head={['',
            'Student', 'Class', 'Section', 'Father', 'Mother', 'Actions',
          ]} noExport>
            {students.map((s) => (
              <tr key={s.id} className="align-top">
                <Td label="">
                  <Checkbox label="" srLabel={`Select ${s.name}`} checked={picked.has(s.id)} onChange={(on) => { const n = new Set(picked); if (on) n.add(s.id); else n.delete(s.id); setPicked(n) }} />
                </Td>
                <Td label="Student" className="min-w-[160px] font-medium">
                  <div className="break-words">{s.name}</div>
                  {s.others.length > 0 && <div className="mt-1 text-[12.5px] font-normal text-muted-foreground">Also: {s.others.map(parentCell).join('; ')}</div>}
                </Td>
                <Td label="Class"><span className="whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-[12.5px]">{s.class_name || '—'}</span></Td>
                <Td label="Section" className="text-muted-foreground">{s.section || '—'}</Td>
                <Td label="Father" className="min-w-[180px]"><ParentCell g={s.father} studentId={s.id} onMessage={onMessage} /></Td>
                <Td label="Mother" className="min-w-[180px]"><ParentCell g={s.mother} studentId={s.id} onMessage={onMessage} /></Td>
                <Td label="Actions">
                  {studentHref && (
                    <Button size="sm" variant="secondary" aria-label={`Edit ${s.name}`} title="Open the student's record" onClick={() => navigate(`${studentHref}?student=${s.id}`)}>
                      <Pencil className="size-4" aria-hidden />
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
          {d?.truncated && <p className="text-[14px] text-muted-foreground">Showing the first 3000 rows. Search or choose a class to see the rest.</p>}
        </>
      )}
      {dialog === 'add' && (
        <Dialog onClose={() => setDialog('')} title="Add student" size="lg">
          <AdmitStudent onDone={() => { void list.refetch(); void all.refetch() }} />
        </Dialog>
      )}
      {dialog === 'import' && (
        <Dialog onClose={() => { setDialog(''); void list.refetch(); void all.refetch() }} title="Import CSV" size="lg">
          <ImportStudents />
        </Dialog>
      )}
    </div>
  )
}
