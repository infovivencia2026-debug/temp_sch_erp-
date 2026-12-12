import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useCan } from '@/lib/session'
import type { SmsBalance, SmsJob, SmsJobRow, SmsSendBody, SmsSendResult, SmsSetup, SmsStudent, SmsTarget, SmsTemplate } from '@shared/api/feature_sms'
import { PageHead, PageBody, ErrorState, Loading, Card, Button, Checkbox, Input, Textarea, Select, TAB_BAR, tabClass } from '@/components/ui'
import './sms.css'

/* SMS (communication.sms): every approved SMS template in one place, sent
   in four steps (owner, 2026-12-12, from the HTML preview he approved):
   1 pick a message by search, 2 who gets it (whole school, classes,
   sections, students, staff, typed numbers; today's absentees and children
   with dues come by themselves for those two messages), 3 check every
   family's own SMS and edit amounts and dates per child, 4 send.
   The server finds the phone numbers; this screen only names people. */

const KEY = 'communication.sms'
const VAR = /\{\{\s*(\w+)\s*\}\}/g
const MAXVAR = 30
const varsOf = (b: string) => [...new Set([...b.matchAll(VAR)].map((m) => m[1]))]
const LABEL: Record<string, string> = {
  amount_rs: 'Amount (Rs)', amount: 'Amount (Rs)', due_on: 'Pay by', on_date: 'Date', from_date: 'From date', to_date: 'To date',
  resume_on: 'Classes resume on', reopen_on: 'Reopens on', class_sought: 'Class', application_no: 'Enquiry / enrolment no.',
  fee_name: 'Fee name', exam_name: 'Exam name', from_time: 'From time', to_time: 'To time', mode: 'Payment mode', channel: 'Paid via', period: 'Period',
}
const lbl = (k: string) => LABEL[k] ?? k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
const isDateKey = (k: string) => /(date|_on)$/.test(k)
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const toDMY = (iso: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('-') : '')
const toISO = (dmy: string) => (dmy ? dmy.split('-').reverse().join('-') : '')
const inr = (n: number) => n.toLocaleString('en-IN')
const clsOf = (s: SmsStudent) => s.cls + (s.section ? '-' + s.section : '')
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

type Who = 'school' | 'class' | 'section' | 'students' | 'staff' | 'numbers'
type Mode = 'normal' | 'absent' | 'fees'
interface Rec { key: string; name: string; sub: string; kid?: SmsStudent; staffId?: string; phone?: string; to: string[]; params?: string[] }

function parts(text: string) {
  const gsm = /^[\x20-\x7E\n\r£¥èéùìòÇØøÅå€]*$/.test(text)
  const n = text.length
  return gsm ? { n, unicode: false, sms: n <= 160 ? 1 : Math.ceil(n / 153) } : { n, unicode: true, sms: n <= 70 ? 1 : Math.ceil(n / 67) }
}

export default function Sms() {
  const [tab, setTab] = useState<'send' | 'sent' | 'bal'>('send')
  const setup = useQuery({ queryKey: [KEY, 'setup'], queryFn: () => api.get<SmsSetup>('/api/v1/comms/sms/setup') })
  const bal = useQuery({ queryKey: [KEY, 'balance'], queryFn: () => api.get<SmsBalance>('/api/v1/comms/sms/balance'), staleTime: 60_000 })
  const balanceLine = bal.data?.balance_rs != null ? `₹${bal.data.balance_rs.toFixed(2)}` : bal.isLoading ? '…' : 'not available'
  return (
    <>
      <PageHead eyebrow="Communication" title="SMS" width="full"
        actions={<div className="sms-small" style={{ textAlign: 'right' }}>Wallet <b style={{ color: 'hsl(var(--foreground))', fontSize: 16 }}>{balanceLine}</b><br />
          <a href="https://control.msg91.com/" target="_blank" rel="noopener noreferrer" className="sms-link">Add money</a></div>} />
      <PageBody width="full">
        <div className={TAB_BAR} role="tablist" style={{ marginBottom: 16 }}>
          {([['send', 'Send SMS'], ['sent', 'Sent'], ['bal', 'Balance']] as const).map(([k, t]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tabClass(tab === k)} onClick={() => setTab(k)}>{t}</button>
          ))}
        </div>
        {setup.isError ? <ErrorState error={setup.error} onRetry={() => setup.refetch()} />
          : !setup.data ? <Loading />
          : tab === 'send' ? <Send setup={setup.data} balance={bal.data?.balance_rs ?? null} onSent={() => setTab('sent')} />
          : tab === 'sent' ? <Sent />
          : <Balance setup={setup.data} bal={bal.data} refetch={() => bal.refetch()} refreshing={bal.isFetching} />}
      </PageBody>
    </>
  )
}

/* ------------------------------------------------------------------ send */

function Send({ setup, balance, onSent }: { setup: SmsSetup; balance: number | null; onSent: () => void }) {
  const qc = useQueryClient()
  const mayWrite = useCan()('comms.sms.write')
  const [step, setStep] = useState(1)
  const [q, setQ] = useState('')
  const [code, setCode] = useState('')
  const [who, setWho] = useState<Who>('school')
  const [selC, setSelC] = useState<Set<string>>(new Set())
  const [selS, setSelS] = useState<Set<string>>(new Set())
  const [selStu, setSelStu] = useState<Set<string>>(new Set())
  const [selDep, setSelDep] = useState<Set<string>>(new Set())
  const [stuQ, setStuQ] = useState('')
  const [nums, setNums] = useState('')
  const [csv, setCsv] = useState<{ rows: string[][]; skipped: number } | null>(null)
  const [csvErr, setCsvErr] = useState('')
  const [gender, setGender] = useState('all')
  const [bus, setBus] = useState('all')
  const [contacts, setContacts] = useState<Set<string>>(new Set(['main']))
  const [vals, setVals] = useState<Record<string, string>>({})
  const [skip, setSkip] = useState<Set<string>>(new Set())
  const [ov, setOv] = useState<Record<string, Record<string, string>>>({})
  const [listQ, setListQ] = useState('')
  const [shown, setShown] = useState(50)

  const tpl: SmsTemplate | undefined = setup.templates.find((t) => t.code === code)
  const mode: Mode = code === 'attendance.absent' ? 'absent' : code === 'fees.overdue' ? 'fees' : 'normal'
  const studentBased = ['school', 'class', 'section', 'students'].includes(who)
  const dueMap = useMemo(() => new Map(setup.dues.map((d) => [d.student_id, d])), [setup.dues])
  const absent = useMemo(() => new Set(setup.absent_today), [setup.absent_today])
  const enrolled = useMemo(() => new Set(setup.students.map((s) => s.id)), [setup.students])
  const payBy = toDMY(addDays(setup.today, 7))
  const today = toDMY(setup.today)

  const pool = useMemo(() => mode === 'absent' ? setup.students.filter((s) => absent.has(s.id))
    : mode === 'fees' ? setup.students.filter((s) => dueMap.has(s.id)) : setup.students, [mode, setup.students, absent, dueMap])
  const classes = useMemo(() => [...new Set(pool.map((s) => s.cls))], [pool])
  const sections = useMemo(() => [...new Set(pool.map(clsOf))], [pool])
  const groups = useMemo(() => [...new Set(setup.staff.map((s) => s.group))], [setup.staff])

  const contactsOf = (s: SmsStudent) => {
    const out = new Set<string>()
    if (contacts.has('main') && s.contacts[0]) out.add(s.contacts[0])
    if (contacts.has('father') && s.contacts.includes('father')) out.add('father')
    if (contacts.has('mother') && s.contacts.includes('mother')) out.add('mother')
    return [...out]
  }
  const csvCols = csv ? Math.max(0, ...csv.rows.map((r) => r.length - 1)) : 0
  const csvKeys = tpl && csv ? varsOf(tpl.body).slice(0, csvCols) : []

  const recipients: Rec[] = useMemo(() => {
    if (!tpl) return []
    if (studentBased) {
      let base = pool
      if (who === 'class') base = base.filter((s) => selC.has(s.cls))
      if (who === 'section') base = base.filter((s) => selS.has(clsOf(s)))
      if (who === 'students') base = base.filter((s) => selStu.has(s.id))
      base = base.filter((s) => (gender === 'all' || s.gender === gender) && (bus === 'all' || (bus === 'yes') === s.bus))
      return base.map((s) => ({ key: s.id, name: s.name, sub: clsOf(s), kid: s, to: contactsOf(s) }))
    }
    if (who === 'staff') return setup.staff.filter((e) => selDep.has(e.group)).map((e) => ({ key: 'e:' + e.id, name: e.name, sub: e.group, staffId: e.id, to: e.has_phone ? ['staff'] : [] }))
    if (csv) return csv.rows.map((r, i) => ({ key: 'c:' + i + ':' + r[0], name: r[0], sub: 'from file', phone: r[0], to: [r[0]], params: r.slice(1) }))
    return [...new Set(nums.split(/[\s,;]+/).map((x) => x.replace(/^\+?91(?=\d{10}$)/, '')).filter((x) => /^[6-9]\d{9}$/.test(x)))]
      .map((n) => ({ key: 'n:' + n, name: n, sub: 'typed number', phone: n, to: [n] }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tpl, studentBased, pool, who, selC, selS, selStu, selDep, gender, bus, contacts, csv, nums, setup.staff])
  const badNums = who === 'numbers' && !csv ? nums.split(/[\s,;]+/).filter((x) => x && !/^(\+?91)?[6-9]\d{9}$/.test(x)) : []

  const autoKeys = new Set(['student_name', 'student', 'class_name', 'class', 'school_name', ...(mode === 'fees' ? ['amount_rs', 'amount', 'due_on', 'fee_name'] : []), ...(mode === 'absent' ? ['on_date'] : [])])
  const manual = tpl ? varsOf(tpl.body).filter((k) => !(studentBased && autoKeys.has(k)) && k !== 'school_name' && !csvKeys.includes(k)) : []

  const valueFor = (k: string, r?: Rec): string | undefined => {
    const o = (r && ov[r.key]) || {}
    if (k === 'school_name') return setup.school_name
    if (r?.kid && studentBased) {
      if (k === 'student_name' || k === 'student') return r.kid.name
      if (k === 'class_name' || k === 'class') return clsOf(r.kid)
      if (mode === 'fees') {
        const d = dueMap.get(r.kid.id)
        if (k === 'amount_rs' || k === 'amount') return o.amt ?? (d ? inr(d.amount) : '')
        if (k === 'due_on') return o.due ?? payBy
        if (k === 'fee_name') return o.fee ?? 'School'
      }
      if (mode === 'absent' && k === 'on_date') return o.day ?? today
    }
    if (r?.params) { const i = csvKeys.indexOf(k); if (i >= 0) return r.params[i] }
    return vals[k]
  }
  const fill = (r?: Rec) => {
    if (!tpl) return { nodes: [] as (string | { v: string; miss: boolean })[], text: '', miss: 0 }
    const nodes: (string | { v: string; miss: boolean })[] = []
    let text = '', miss = 0, last = 0
    for (const m of tpl.body.matchAll(VAR)) {
      const before = tpl.body.slice(last, m.index); nodes.push(before); text += before
      const v = valueFor(m[1], r)
      if (!v) { miss++; nodes.push({ v: lbl(m[1]) + '?', miss: true }) } else { nodes.push({ v, miss: false }); text += v }
      last = (m.index ?? 0) + m[0].length
    }
    const tail = tpl.body.slice(last); nodes.push(tail); text += tail
    return { nodes, text, miss }
  }
  const live = recipients.filter((r) => !skip.has(r.key))
  const totals = (() => {
    let msgs = 0, sms = 0, noPhone = 0
    for (const r of live) { if (!r.to.length) { noPhone++; continue } msgs += r.to.length; sms += r.to.length * parts(fill(r).text).sms }
    return { kids: live.length, msgs, sms, noPhone, cost: sms * setup.rate_rs }
  })()
  const sel = (set: Set<string>, setSet: (s: Set<string>) => void, v: string, on: boolean) => { const n = new Set(set); on ? n.add(v) : n.delete(v); setSet(n) }

  const problem = (() => {
    if (!mayWrite) return 'You can see SMS but not send it'
    if (!setup.sms_on) return 'SMS is switched off: Message Channels'
    if (step === 1) return tpl ? '' : 'Pick a message'
    if (step === 2) {
      if (who === 'class' && !selC.size) return 'Tick at least one class'
      if (who === 'section' && !selS.size) return 'Tick at least one section'
      if (who === 'students' && !selStu.size) return 'Tick at least one student'
      if (who === 'staff' && !selDep.size) return 'Tick at least one staff group'
      if (studentBased && !contacts.size) return 'Tick who to send to: main contact, father or mother'
      if (!recipients.length) return 'No one matches'
      return ''
    }
    if (step >= 3) {
      const missK = manual.filter((k) => !vals[k])
      if (missK.length) return 'Fill in: ' + missK.map(lbl).join(', ')
      if (!totals.msgs) return 'No one to send to'
      const blank = live.find((r) => r.to.length && fill(r).miss)
      if (blank) return blank.name + ': a value is empty'
      if (step === 4 && balance != null && totals.cost > balance) return `Not enough money: needs about ₹${totals.cost.toFixed(2)}, wallet has ₹${balance.toFixed(2)}`
    }
    return ''
  })()

  const send = useMutation({
    mutationFn: () => {
      const targets: SmsTarget[] = live.filter((r) => r.to.length).map((r) => {
        const own: Record<string, string> = {}
        if (r.kid && mode === 'fees') { for (const k of ['amount_rs', 'amount', 'due_on', 'fee_name']) { const v = valueFor(k, r); if (v) own[k] = v } }
        if (r.kid && mode === 'absent') { const v = valueFor('on_date', r); if (v) own.on_date = v }
        if (r.params) csvKeys.forEach((k, i) => { if (r.params![i]) own[k] = r.params![i] })
        return r.kid ? { student_id: r.kid.id, vars: own } : r.staffId ? { staff_id: r.staffId, vars: own } : { phone: r.phone, vars: own }
      })
      const shared: Record<string, string> = {}
      for (const k of manual) shared[k] = vals[k] ?? ''
      const body: SmsSendBody = { template_code: code, contacts: [...contacts], vars: shared, targets }
      return api.post<SmsSendResult>('/api/v1/comms/sms/send', body)
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: [KEY] }) },
  })

  const reset = () => { setStep(1); setCode(''); setQ(''); setVals({}); setSkip(new Set()); setOv({}); setListQ(''); send.reset() }
  const pickTemplate = (c: string) => {
    if (c === code) return
    setCode(c); setVals({}); setSkip(new Set()); setOv({}); setGender('all'); setBus('all')
    const m = c === 'attendance.absent' || c === 'fees.overdue'
    if (m && (who === 'staff' || who === 'numbers')) setWho('school')
    setSelC(new Set()); setSelS(new Set())
  }

  if (send.isSuccess) {
    const r = send.data
    return (
      <Card className="p-5">
        <h2 className="text-xl font-semibold">Sent</h2>
        <dl className="sms-sum" style={{ marginTop: 12 }}>
          <dt>Message</dt><dd>{tpl?.name}</dd>
          <dt>Going out now</dt><dd>{r.queued} SMS</dd>
          {r.held ? <><dt>Held by test mode</dt><dd>{r.held} (only the test numbers really receive SMS)</dd></> : null}
          {r.no_number ? <><dt>No mobile number</dt><dd>{r.no_number}</dd></> : null}
          {r.duplicates ? <><dt>Already sent</dt><dd>{r.duplicates}</dd></> : null}
        </dl>
        <div className="sms-row" style={{ marginTop: 16 }}>
          <Button onClick={onSent}>See in Sent</Button>
          <Button variant="secondary" onClick={reset}>Send another</Button>
        </div>
      </Card>
    )
  }

  const stepNames = ['Message', 'Who', 'Check', 'Send']
  return (
    <>
      <div className="sms-steps">{stepNames.map((n, i) => <div key={n} data-on={i + 1 === step} data-done={i + 1 < step}>{i + 1} · {n}</div>)}</div>
      {!setup.sms_on && <div className="sms-warn" style={{ marginBottom: 12 }}>SMS is switched off. Turn it on in Message Channels → SMS vendor.</div>}

      {step === 1 && (
        <Card className="p-4">
          <h2 className="text-xl font-semibold">Pick a message</h2>
          <p className="sms-small">Only these {setup.templates.length} approved messages can be sent by SMS.</p>
          <div style={{ margin: '12px 0' }}><Input value={q} onChange={setQ} placeholder="Search: fee, holiday, absent, PTM…" srLabel="Search messages" /></div>
          {(() => {
            const qq = q.toLowerCase().trim()
            const items = setup.templates.filter((t) => !qq || (t.name + ' ' + t.group + ' ' + t.body).toLowerCase().includes(qq))
            if (!items.length) return <p className="sms-small">No message matches “{q}”.</p>
            return [...new Set(items.map((t) => t.group))].map((g) => (
              <div key={g}>
                <div className="sms-grp">{g}</div>
                {items.filter((t) => t.group === g).map((t) => (
                  <label key={t.code} className="sms-pick">
                    <input type="radio" name="sms-tpl" checked={code === t.code} onChange={() => pickTemplate(t.code)} />
                    <span><b>{t.name}{t.code === 'attendance.absent' ? <span className="sms-ok" style={{ fontSize: 12, marginLeft: 8 }}>picks today’s absentees</span> : t.code === 'fees.overdue' ? <span className="sms-ok" style={{ fontSize: 12, marginLeft: 8 }}>picks children with dues</span> : null}</b>
                      <small>{t.body.replace(VAR, '…')}</small></span>
                  </label>
                ))}
              </div>
            ))
          })()}
        </Card>
      )}

      {step === 2 && tpl && (
        <>
          <Card className="p-4">
            <h2 className="text-xl font-semibold">Who gets it</h2>
            <p className="sms-small" style={{ marginBottom: 12 }}>{tpl.name}</p>
            {mode === 'absent' && <div className="sms-note" style={{ marginBottom: 12 }}><b>{pool.length} children are marked absent today.</b> Send to all of them, or narrow down below. You can leave anyone out on the next step.</div>}
            {mode === 'fees' && <div className="sms-note" style={{ marginBottom: 12 }}><b>{pool.length} children have fees overdue.</b> Each parent gets their own pending amount, which you can check and change on the next step.
              {setup.dues.filter((d) => !enrolled.has(d.student_id)).length ? <div className="sms-small">{setup.dues.filter((d) => !enrolled.has(d.student_id)).length} more with dues have left the school and are not included.</div> : null}</div>}
            <div className="sms-who" role="radiogroup" aria-label="Who gets it">
              {([['school', mode === 'absent' ? 'All absent today' : mode === 'fees' ? 'All with dues' : 'Whole school', pool.length + ' children'], ['class', 'Classes', 'tick one or more'], ['section', 'Sections', 'tick one or more'], ['students', 'Students', 'search and tick'],
                ...(mode === 'normal' ? [['staff', 'Staff', setup.staff.length + ' staff'], ['numbers', 'Mobile numbers', 'type or upload a file']] : [])] as [Who, string, string][]).map(([k, t, sub]) => (
                <label key={k} className="sms-pick"><input type="radio" name="sms-who" checked={who === k} onChange={() => { setWho(k); setSkip(new Set()) }} /><span><b>{t}</b><small>{sub}</small></span></label>
              ))}
            </div>
            <div style={{ marginTop: 14 }}>
              {who === 'school' && <p className="sms-small">Parents of all {pool.length} children{mode === 'absent' ? ' absent today' : mode === 'fees' ? ' with fees overdue' : ''}.</p>}
              {who === 'class' && <Multi all={classes} set={selC} setSet={setSelC} label="Tick the classes" />}
              {who === 'section' && <Multi all={sections} set={selS} setSet={setSelS} label="Tick the sections" />}
              {who === 'staff' && <Multi all={groups} set={selDep} setSet={setSelDep} label="Tick the staff groups" />}
              {who === 'students' && (() => {
                const qq = stuQ.toLowerCase().trim()
                const sh = pool.filter((s) => !qq || (s.name + ' ' + clsOf(s)).toLowerCase().includes(qq))
                return (
                  <>
                    <Input value={stuQ} onChange={setStuQ} placeholder="Search name or class (for example: grade 5)" srLabel="Search students" />
                    <div className="sms-row" style={{ margin: '8px 0' }}><span className="grow sms-small">{selStu.size} ticked</span>
                      <button type="button" className="sms-link" onClick={() => { const n = new Set(selStu); sh.forEach((s) => n.add(s.id)); setSelStu(n) }}>Tick all shown</button>
                      <button type="button" className="sms-link" onClick={() => setSelStu(new Set())}>Clear all</button></div>
                    <div className="sms-list">
                      {sh.slice(0, 200).map((s) => <label key={s.id}><input type="checkbox" checked={selStu.has(s.id)} onChange={(e) => sel(selStu, setSelStu, s.id, e.target.checked)} />{s.name}<em>{clsOf(s)}</em></label>)}
                      {sh.length > 200 && <label className="sms-small">{sh.length - 200} more: search to narrow down</label>}
                      {!sh.length && <label className="sms-small">No match</label>}
                    </div>
                  </>
                )
              })()}
              {who === 'numbers' && (
                <>
                  <Textarea value={nums} onChange={(v) => { setNums(v); setCsv(null) }} placeholder="Type or paste mobile numbers, one per line" />
                  {badNums.length > 0 && <p className="sms-bad" style={{ fontSize: 13 }}>Not a mobile number: {badNums.slice(0, 5).join(', ')}{badNums.length > 5 ? '…' : ''}</p>}
                  <p className="sms-small" style={{ marginTop: 12 }}><b>Or upload a file.</b> CSV from Excel: first column the mobile number, then one column for each blank in the message, in order.</p>
                  <div className="sms-row" style={{ marginTop: 8 }}>
                    <input type="file" accept=".csv,text/csv" aria-label="Upload a CSV file" onChange={async (e) => {
                      const f = e.target.files?.[0]; if (!f) return
                      const lines = (await f.text()).split(/\r?\n/).map((l) => l.split(',').map((x) => x.trim().replace(/^"|"$/g, ''))).filter((r) => r[0])
                      const rows = lines.filter((r) => /^(\+?91)?[6-9]\d{9}$/.test(r[0])).map((r) => [r[0].replace(/^\+?91/, ''), ...r.slice(1)])
                      setCsv(rows.length ? { rows, skipped: lines.length - rows.length } : null)
                      if (!rows.length) setCsvErr('No valid mobile numbers in this file.'); else setCsvErr('')
                    }} />
                    <Button variant="secondary" size="sm" onClick={() => {
                      const k = varsOf(tpl.body)
                      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + ['mobile', ...k].join(',') + '\n'], { type: 'text/csv' })); a.download = 'sms-sample.csv'; a.click()
                    }}>Download sample</Button>
                  </div>
                  {csvErr && <p className="sms-bad" style={{ fontSize: 13 }}>{csvErr}</p>}
                  {csv && <p className="sms-ok" style={{ fontSize: 13 }}>{csv.rows.length} numbers read{csv.skipped ? `. ${csv.skipped} lines skipped (no valid number, or a heading).` : '.'}</p>}
                </>
              )}
            </div>
          </Card>
          {studentBased && (
            <Card className="p-4">
              <div className="sms-row">
                <div className="grow" style={{ minWidth: 180 }}><Select value={gender} onChange={setGender} options={[{ value: 'all', label: 'Boys and girls' }, { value: 'male', label: 'Boys' }, { value: 'female', label: 'Girls' }]} /></div>
                <div className="grow" style={{ minWidth: 180 }}><Select value={bus} onChange={setBus} options={[{ value: 'all', label: 'Bus and no bus' }, { value: 'yes', label: 'Uses school bus' }, { value: 'no', label: 'No school bus' }]} /></div>
              </div>
              <p className="sms-small" style={{ margin: '14px 0 6px', fontWeight: 600 }}>Send to</p>
              <div className="sms-multi">
                {([['main', 'Main contact'], ['father', 'Father'], ['mother', 'Mother']] as const).map(([k, t]) => (
                  <Checkbox key={k} label={t} checked={contacts.has(k)} onChange={(v) => sel(contacts, setContacts, k, v)} />
                ))}
              </div>
              <p className="sms-small" style={{ marginTop: 6 }}>If father and mother share one number, it gets one SMS.</p>
            </Card>
          )}
          <Card className="p-4"><p className="sms-small">
            {recipients.length ? <>{gender !== 'all' || bus !== 'all' ? <span className="sms-wait">Filter: {[gender !== 'all' ? (gender === 'male' ? 'boys only' : 'girls only') : '', bus !== 'all' ? (bus === 'yes' ? 'bus users only' : 'no-bus only') : ''].filter(Boolean).join(', ')} · </span> : null}
              <b>{recipients.length}</b> {who === 'staff' ? 'staff' : who === 'numbers' ? 'numbers' : 'children'} · <b>{totals.msgs}</b> SMS{totals.noPhone ? <span className="sms-bad"> · {totals.noPhone} have no number for this choice</span> : null}</> : 'No one selected yet.'}
          </p></Card>
        </>
      )}

      {step === 3 && tpl && (
        <>
          {manual.length > 0 && (
            <Card className="p-4">
              <h2 className="text-xl font-semibold">Fill in</h2>
              <p className="sms-small" style={{ marginBottom: 6 }}>Same for everyone. Up to {MAXVAR} letters each.</p>
              {manual.map((k) => (
                <div key={k} style={{ marginTop: 10 }}>
                  <p className="sms-small" style={{ fontWeight: 600, marginBottom: 4 }}>{lbl(k)}</p>
                  {k === 'day' ? <Select value={vals.day ?? ''} onChange={(v) => setVals({ ...vals, day: v })} placeholder="Choose" options={DAYS.map((d) => ({ value: d, label: d }))} />
                    : isDateKey(k) ? <Input type="date" value={toISO(vals[k] ?? '')} onChange={(v) => setVals({ ...vals, [k]: toDMY(v) })} srLabel={lbl(k)} />
                    : <><Input value={vals[k] ?? ''} onChange={(v) => setVals({ ...vals, [k]: v.slice(0, MAXVAR) })} srLabel={lbl(k)} /><p className="sms-small" style={{ textAlign: 'right' }}>{(vals[k] ?? '').length} / {MAXVAR}</p></>}
                </div>
              ))}
            </Card>
          )}
          <Card className="p-4">
            <h2 className="text-xl font-semibold">Check</h2>
            {(() => { const a = studentBased ? varsOf(tpl.body).filter((k) => autoKeys.has(k)) : csvKeys; return a.length ? <p className="sms-ok" style={{ fontSize: 13, margin: '4px 0 8px' }}>Fills by itself for each one: {[...new Set(a.map(lbl))].join(', ')}</p> : null })()}
            {(() => { const r = live[0] ?? recipients[0]; const f = fill(r); const p = parts(f.text); return (<>
              <p className="sms-small" style={{ fontWeight: 600, margin: '8px 0 4px' }}>Example</p>
              <div className="sms-pv"><Filled nodes={f.nodes} /></div>
              {r && <p className="sms-small" style={{ marginTop: 6 }}>For {r.name} · {p.n} letters · {p.sms} SMS credit{p.sms > 1 ? 's' : ''} each{p.unicode ? ' (Telugu/Hindi letters use more credits)' : ''}</p>}
            </>) })()}
          </Card>
          <Card className="p-4">
            <h2 className="text-xl font-semibold">Who gets it ({recipients.length})</h2>
            <div style={{ margin: '8px 0' }}><Input value={listQ} onChange={(v) => { setListQ(v); setShown(50) }} placeholder="Search in this list" srLabel="Search in this list" /></div>
            {(() => {
              const qq = listQ.toLowerCase().trim()
              const F = recipients.filter((r) => !qq || (r.name + ' ' + r.sub).toLowerCase().includes(qq))
              return (
                <>
                  <div className="sms-row" style={{ marginBottom: 8 }}><span className="grow sms-small">{live.length} of {recipients.length} ticked</span>
                    <button type="button" className="sms-link" onClick={() => { const n = new Set(skip); F.forEach((r) => n.delete(r.key)); setSkip(n) }}>Tick all</button>
                    <button type="button" className="sms-link" onClick={() => { const n = new Set(skip); F.forEach((r) => n.add(r.key)); setSkip(n) }}>Untick all</button></div>
                  {F.slice(0, shown).map((r) => {
                    const off = skip.has(r.key), o = ov[r.key] ?? {}
                    const d = r.kid ? dueMap.get(r.kid.id) : undefined
                    const setO = (k: string, v: string) => setOv({ ...ov, [r.key]: { ...o, [k]: v } })
                    return (
                      <div key={r.key} className="sms-rc" data-off={off}>
                        <label className="top"><input type="checkbox" checked={!off} onChange={(e) => sel(skip, setSkip, r.key, !e.target.checked)} /><b>{r.name}</b>
                          <span className="meta">{r.sub}{mode === 'fees' && d ? <> · <span className="sms-pend">pending ₹{inr(d.amount)}</span> · due since {toDMY(d.due_on)}{d.bills > 1 ? ` · ${d.bills} bills` : ''}{d.fee_name ? ` · ${d.fee_name}` : ''}</> : null} · to: {r.to.length ? r.to.join(', ') : <span className="sms-bad">no number</span>}</span></label>
                        {mode === 'fees' && r.kid && (
                          <div className="ed">
                            <div><p className="sms-small">Fee name</p><Input value={o.fee ?? 'School'} onChange={(v) => setO('fee', v.slice(0, MAXVAR))} srLabel={'Fee name for ' + r.name} /></div>
                            <div><p className="sms-small">Amount (Rs)</p><Input value={o.amt ?? (d ? inr(d.amount) : '')} onChange={(v) => { const n = v.replace(/[^\d]/g, ''); setO('amt', n ? inr(+n) : '') }} srLabel={'Amount for ' + r.name} /></div>
                            <div><p className="sms-small">Pay by</p><Input type="date" value={toISO(o.due ?? payBy)} onChange={(v) => setO('due', toDMY(v))} srLabel={'Pay by for ' + r.name} /></div>
                          </div>
                        )}
                        {mode === 'absent' && r.kid && (
                          <div className="ed one"><div><p className="sms-small">Absent on</p><Input type="date" value={toISO(o.day ?? today)} onChange={(v) => setO('day', toDMY(v))} srLabel={'Absent on for ' + r.name} /></div></div>
                        )}
                        <div className="msg"><Filled nodes={fill(r).nodes} plain /></div>
                      </div>
                    )
                  })}
                  {F.length > shown && <Button variant="secondary" onClick={() => setShown(shown + 50)} className="w-full">Show {Math.min(50, F.length - shown)} more ({F.length - shown} left)</Button>}
                  {!F.length && <p className="sms-small">No one matches.</p>}
                </>
              )
            })()}
          </Card>
        </>
      )}

      {step === 4 && tpl && (
        <Card className="p-4">
          <h2 className="text-xl font-semibold">Ready to send</h2>
          <dl className="sms-sum" style={{ marginTop: 12 }}>
            <dt>Message</dt><dd>{tpl.name}</dd>
            <dt>Going to</dt><dd>{totals.kids} {who === 'staff' ? 'staff' : who === 'numbers' ? 'numbers' : 'children'}{studentBased ? ' · ' + [...contacts].map((c) => ({ main: 'main contact', father: 'father', mother: 'mother' } as Record<string, string>)[c]).join(', ') : ''}</dd>
            <dt>SMS</dt><dd>{totals.msgs} SMS · {totals.sms} credits</dd>
            <dt>Cost</dt><dd>about ₹{totals.cost.toFixed(2)} {balance != null && <span className="sms-small">(wallet ₹{balance.toFixed(2)})</span>}</dd>
            <dt>From</dt><dd>YAJURS</dd>
          </dl>
          {totals.noPhone > 0 && <div className="sms-warn" style={{ marginTop: 12 }}>{totals.noPhone} have no mobile number for this choice and will not get it.</div>}
          <p className="sms-small" style={{ fontWeight: 600, margin: '12px 0 4px' }}>First one</p>
          <div className="sms-pv"><Filled nodes={fill(live.find((r) => r.to.length)).nodes} /></div>
          {setup.test_numbers.length > 0 && <div className="sms-note" style={{ marginTop: 12 }}>Test mode is on: only {setup.test_numbers.join(' and ')} really receive SMS. Everyone else is held.</div>}
          {send.isError && <div style={{ marginTop: 12 }}><ErrorState error={send.error} /></div>}
        </Card>
      )}

      <div className="sms-bar">
        {step > 1 && <Button variant="secondary" onClick={() => { setStep(step - 1); window.scrollTo(0, 0) }}>Back</Button>}
        <div className="msg">{problem ? <span className="sms-bad">{problem}</span>
          : step > 1 ? <><b>{totals.msgs}</b> SMS to send · {totals.sms} credit{totals.sms === 1 ? '' : 's'} · about ₹{totals.cost.toFixed(2)}</> : tpl?.name}
          {problem.startsWith('Not enough money') && <> <a className="sms-link" href="https://control.msg91.com/" target="_blank" rel="noopener noreferrer">Add money</a></>}</div>
        <Button disabled={!!problem} pending={send.isPending} needsNetwork={step === 4}
          onClick={() => { if (problem) return; if (step === 4) send.mutate(); else { setStep(step + 1); if (step + 1 === 3) { setListQ(''); setShown(50) } window.scrollTo(0, 0) } }}>
          {step === 4 ? `Send ${totals.msgs} SMS` : 'Next'}
        </Button>
      </div>
    </>
  )
}

function Filled({ nodes, plain }: { nodes: (string | { v: string; miss: boolean })[]; plain?: boolean }) {
  return <>{nodes.map((n, i) => typeof n === 'string' ? <span key={i}>{n}</span> : <mark key={i} data-miss={n.miss || undefined} style={plain && !n.miss ? { background: 'none' } : undefined}>{n.v}</mark>)}</>
}

function Multi({ all, set, setSet, label }: { all: string[]; set: Set<string>; setSet: (s: Set<string>) => void; label: string }) {
  return (
    <>
      <div className="sms-row" style={{ marginBottom: 8 }}><span className="grow sms-small">{label}</span>
        <button type="button" className="sms-link" onClick={() => setSet(new Set(all))}>Tick all</button>
        <button type="button" className="sms-link" onClick={() => setSet(new Set())}>Clear</button></div>
      <div className="sms-multi">
        {all.map((v) => <Checkbox key={v} label={v} checked={set.has(v)} onChange={(on) => { const n = new Set(set); on ? n.add(v) : n.delete(v); setSet(n) }} />)}
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ sent */

function Sent() {
  const [open, setOpen] = useState<string | null>(null)
  const jobs = useQuery({ queryKey: [KEY, 'sent'], queryFn: () => api.get<{ items: SmsJob[] }>('/api/v1/comms/sms/sent') })
  const rows = useQuery({ queryKey: [KEY, 'sent', open], queryFn: () => api.get<{ items: SmsJobRow[] }>(`/api/v1/comms/sms/sent/${encodeURIComponent(open!)}`), enabled: !!open })
  if (jobs.isError) return <ErrorState error={jobs.error} onRetry={() => jobs.refetch()} />
  if (!jobs.data) return <Loading />
  const J = jobs.data.items
  const sum = (k: 'sent' | 'failed') => J.reduce((a, j) => a + j[k], 0)
  const download = () => {
    const lines = ['when,message,from,people,sent,failed,waiting,cost_rs', ...J.map((j) => [j.at, j.name, j.from, j.people, j.sent, j.failed, j.waiting, j.cost_rs.toFixed(2)].map((x) => '"' + String(x).replace(/"/g, '""') + '"').join(','))]
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\n')], { type: 'text/csv' })); a.download = 'sms-sent.csv'; a.click()
  }
  const when = (s: string) => new Date(s.endsWith('Z') || s.includes('+') ? s : s + 'Z').toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  return (
    <>
      <div className="sms-row" style={{ marginBottom: 14 }}>
        {[['Sent', sum('sent')], ['Failed', sum('failed')], ['Spent', '₹' + J.reduce((a, j) => a + j.cost_rs, 0).toFixed(2)]].map(([t, v]) => (
          <Card key={t as string} className="grow p-3" ><b style={{ fontSize: 22, display: 'block' }}>{v}</b><span className="sms-small">{t}</span></Card>
        ))}
      </div>
      <Card className="p-4">
        <div className="sms-row" style={{ marginBottom: 8 }}><h2 className="grow text-xl font-semibold">Every SMS</h2><Button variant="secondary" onClick={download} disabled={!J.length}>Download</Button></div>
        <p className="sms-small" style={{ marginBottom: 8 }}>From Attendance, Fees, Admissions and this screen. Click a row to see each person.</p>
        {!J.length ? <p className="sms-small">No SMS sent yet.</p> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="sms-jobs">
              <thead><tr><th>When</th><th>Message</th><th>From</th><th>People</th><th>Status</th><th>Cost</th></tr></thead>
              <tbody>
                {J.map((j) => (
                  <FragmentRow key={j.job} j={j} open={open === j.job} onToggle={() => setOpen(open === j.job ? null : j.job)} when={when(j.at)} rows={open === j.job ? rows.data?.items : undefined} loading={open === j.job && rows.isLoading} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  )
}

function FragmentRow({ j, open, onToggle, when, rows, loading }: { j: SmsJob; open: boolean; onToggle: () => void; when: string; rows?: SmsJobRow[]; loading: boolean }) {
  const st = j.failed && !j.sent ? <span className="sms-bad">Failed</span> : j.waiting ? <span className="sms-wait">Sending ({j.waiting})</span> : <span className="sms-ok">Sent{j.failed ? `, ${j.failed} failed` : ''}</span>
  const label = (s: string) => s === 'delivered' || s === 'read' ? <span className="sms-ok">Delivered</span> : s === 'sent' ? <span className="sms-ok">Sent, waiting for report</span> : s === 'failed' ? <span className="sms-bad">Failed</span> : <span className="sms-wait">{s === 'suppressed' ? 'Held' : 'Sending'}</span>
  return (
    <>
      <tr data-click="" onClick={onToggle} aria-expanded={open}><td>{when}</td><td>{j.name}</td><td>{j.from}</td><td>{j.people}</td><td>{st}</td><td>₹{j.cost_rs.toFixed(2)}</td></tr>
      {open && <tr><td colSpan={6}>
        {loading ? <Loading shape="page" /> : !rows?.length ? <p className="sms-small">No rows.</p> : (
          <table className="sms-jobs"><thead><tr><th>To</th><th>Message</th><th>Delivered</th></tr></thead>
            <tbody>{rows.slice(0, 300).map((r, i) => <tr key={i}><td>{r.name ? <>{r.name}<br /></> : null}<span className="sms-small">{r.to}</span></td><td className="sms-small">{r.text}</td><td>{label(r.status)}{r.error ? <div className="sms-small">{r.error}</div> : null}</td></tr>)}</tbody></table>
        )}
      </td></tr>}
    </>
  )
}

/* --------------------------------------------------------------- balance */

function Balance({ setup, bal, refetch, refreshing }: { setup: SmsSetup; bal?: SmsBalance; refetch: () => void; refreshing: boolean }) {
  const b = bal?.balance_rs ?? null
  return (
    <>
      <Card className="p-4">
        <div className="sms-row">
          <div className="grow"><p className="sms-small">MSG91 wallet</p><div className="sms-big">{b != null ? `₹${b.toFixed(2)}` : '—'}</div>
            <p className="sms-small">{b != null ? `About ${Math.floor(b / setup.rate_rs)} SMS left at about ₹${setup.rate_rs.toFixed(2)} each` : bal?.error ?? 'Reading…'}</p></div>
          <a className="btn inline-flex items-center rounded-sm px-4 font-medium" data-variant="primary" data-size="md" href="https://control.msg91.com/" target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none' }}>Add money in MSG91</a>
        </div>
        {b != null && b < 100 && <div className="sms-warn" style={{ marginTop: 10 }}>Low balance. Top up in MSG91 before sending to the whole school (about ₹{Math.ceil(setup.students.length * setup.rate_rs * 1.6)} for one SMS to every family).</div>}
      </Card>
      <Card className="p-4">
        <dl className="sms-sum">
          <dt>SMS</dt><dd className={setup.sms_on ? 'sms-ok' : 'sms-bad'}>{setup.sms_on ? 'On' : 'Off'}</dd>
          <dt>Who can receive</dt><dd>{setup.test_numbers.length ? `Test mode: ${setup.test_numbers.length} number${setup.test_numbers.length > 1 ? 's' : ''}` : 'Everyone'}</dd>
        </dl>
        <p className="sms-small" style={{ marginTop: 12 }}>To change the vendor, wording or test numbers: Message Channels.</p>
      </Card>
      <Card className="p-4">
        <h2 className="text-xl font-semibold">How to add money</h2>
        <ol className="sms-small" style={{ margin: '8px 0 0', paddingLeft: 20, lineHeight: 1.9 }}>
          <li>Press <b>Add money in MSG91</b>. It opens MSG91 in a new tab.</li>
          <li>Sign in with the school’s MSG91 account.</li>
          <li>Open <b>Wallet</b> and press <b>Add Money</b>.</li>
          <li>Pay by UPI, card or net banking. GST is added on top.</li>
          <li>Come back here and press <b>Refresh balance</b>.</li>
        </ol>
        <div style={{ marginTop: 12 }}><Button variant="secondary" onClick={refetch} pending={refreshing}>Refresh balance</Button></div>
      </Card>
    </>
  )
}
