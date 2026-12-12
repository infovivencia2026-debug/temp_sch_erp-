import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, IndianRupee, Receipt } from 'lucide-react'
import { api, type List } from '@/lib/api'
import {
  PageHead, PageBody, Card, CardHeader, CellGrid, Stat, Table, Td, Badge, Button,
  Select, EmptyState, FormNotice,
} from '@/components/ui'
import { ScreenError } from './screen-error'
import { useParentYear } from './parent-child'
import { Freshness } from './screen-state'
import { Skeleton } from '@/components/Skeleton'
import { formatDate, formatPaise, cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { useFocusItem, FOCUS_RING } from '@/lib/focus-item'
import { useSearchParams } from 'react-router-dom'
import { useSession } from '@/lib/session'
import { upiNote } from '@/lib/upi'
import UpiQr from '@/components/UpiQr'
import { printFeeStatement } from './fee-statement'
import IHavePaid from './IHavePaid'

/* The family's own bill.

   This catalogue entry used to open the cashier's counter — the screen that
   searches every student in the school and takes money over a till. A parent
   got a 403 on its first request and a blank page, which is worse than the
   feature not existing: it looks built and it is not.

   What a parent actually wants is three numbers and two lists: what is owed,
   by when, what has been paid. */

interface InvoiceLine { head: string; amount_paise: number; is_fine?: boolean }

interface Invoice {
  id?: string
  invoice_no: string
  instalment_no?: number
  lines?: InvoiceLine[]
  issued_on: string
  due_on?: string
  net_paise: number
  paid_paise: number
  due_paise: number
  fine_paise: number
  status: string
  days_overdue: number
}
interface ReceiptRow {
  receipt_no: string
  paid_on: string
  amount_paise: number
  mode: string
  reference_no?: string
  status: string
}
interface FeeView {
  student_id: string
  student_name: string
  /** Goes into the note on a UPI payment, so the office can tell whose money
      arrived from the bank narration alone. */
  admission_no?: string
  outstanding_paise: number
  invoices: Invoice[]
  receipts: ReceiptRow[]
}
interface Child {
  student_id: string
  full_name: string
  class_name?: string
  section_name?: string
}

const STATUS_TONE: Record<string, 'success' | 'danger' | 'warning' | 'neutral'> = {
  paid: 'success',
  cleared: 'success',
  unpaid: 'warning',
  partial: 'warning',
  overdue: 'danger',
  bounced: 'danger',
  cancelled: 'neutral',
}

export default function PortalFees() {
  const t = useT()
  const children = useQuery({
    queryKey: ['portal-children'],
    queryFn: () => api.get<List<Child>>('/api/v1/portal/students'),
  })
  const kids = children.data?.items ?? []
  // A fee alert names the child and the bill (?student_id=&invoice=, owner, 2026-12-12).
  const [params] = useSearchParams()
  const [picked, setPicked] = useState(() => params.get('student_id') ?? '')
  const child = picked || kids[0]?.student_id || ''
  /* The year picked in the home child card (owner, 2026-11-28). */
  const [year] = useParentYear()

  /* Paying, with nothing moving. See internal/api/portal_pay.go: it writes the
     receipt and the ledger entry the counter would, stamped SIMULATED, so the
     day a gateway arrives the only new code is the part that takes the money. */
  const qc = useQueryClient()
  const [paid, setPaid] = useState('')
  const pay = useMutation({
    mutationFn: (v: { invoice_no?: string }) =>
      api.post<{ receipt_no: string }>(
        `/api/v1/portal/fees/pay?student_id=${child}`, v),
    onSuccess: (r) => {
      setPaid(`Paid. Receipt ${r.receipt_no}. This was a test payment, no money was taken.`)
      qc.invalidateQueries({ queryKey: ['portal-fees', child] })
      qc.invalidateQueries({ queryKey: ['notifications'] })
      qc.invalidateQueries({ queryKey: ['attention'] })
    },
    onError: () => setPaid(''),
  })

  const fees = useQuery({
    queryKey: ['portal-fees', child, year],
    queryFn: () => api.get<FeeView>(`/api/v1/portal/fees?student_id=${child}${year ? `&academic_year_id=${year}` : ''}`),
    enabled: !!child,
  })
  const { data, isLoading, error } = fees
  const focus = useFocusItem('invoice', !!data)

  /* PAYING FOR REAL, WITH NO GATEWAY.

     Where the school has set its UPI address (Setup → School profile), the
     screen draws the same QR the counter has taped to it -- amount and
     admission number inside -- and the simulated button below goes away: a
     "Pay" button that writes a test receipt beside a code that moves real
     money is how a parent comes to believe they have paid twice. The receipt
     for a UPI payment appears once the office records the transfer, and the
     card says so.

     One code at a time. The whole balance by default; an instalment's own
     button points the code at that instalment instead, so a family paying
     one term of three scans a code for one term. */
  const session = useSession()
  const inst = session.institution
  const upiVpa = inst?.upi_vpa ?? ''
  /* The test button exists only where the server says so. In production it
     is gone whether or not the school has set a UPI address: a family whose
     school has not must see "pay at the office", not a button that would
     clear their dues for free. */
  const simulated = !upiVpa && !!inst?.simulated_pay
  const upiPayee = inst?.upi_payee_name || inst?.name || ''
  const [upiInvoice, setUpiInvoice] = useState<string | null>(null)

  /* The children request is a state of this screen too.

     `isLoading || !child` sent a parent whose list failed — or whose account is
     linked to nobody — to a spinner that never resolved, because the fee query
     stays disabled while there is no child and a disabled query never stops
     being pending. Three separate answers, in the order the page learns them. */
  /* Loading: the real header, the three figure cells and the instalments
     card, with placeholders where the amounts and instalments go. */
  if ((children.isLoading && !children.data) || (isLoading && !data)) {
    const bone = <Skeleton className="h-6 w-24" />
    return (
      <>
        <PageHead eyebrow={t('portal.fees.eyebrow')} title={t('portal.fees.title')} actions={<Button variant="secondary" disabled>{t('portal.fees.action_print')}</Button>} />
        <PageBody>
          {/* Most families owe something when they open this, so the UPI card
              is held open where the school has one. */}
          {upiVpa && (
            <Card>
              <CardHeader title={t('portal.fees.upi_title')} />
              <div aria-hidden className="flex flex-col items-center gap-3 p-5">
                <Skeleton className="size-[236px] max-w-full" round="card" />
                <Skeleton className="h-6 w-28" />
                <Skeleton className="h-3 w-48" />
              </div>
            </Card>
          )}
          <CellGrid cols={3}>
            <Stat label={t('portal.fees.stat_outstanding')} value={bone} icon={IndianRupee} />
            <Stat label={t('portal.fees.stat_overdue')} value={bone} icon={AlertTriangle} />
            <Stat label={t('portal.fees.stat_paid')} value={bone} icon={Receipt} />
          </CellGrid>
          <Card>
            <CardHeader title={t('portal.fees.instalments_title')} description={t('portal.fees.instalments_description')} />
            <ul aria-hidden className="space-y-3 p-4">
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4">
                  <div className="flex min-w-0 flex-col gap-2">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-28" />
                  </div>
                  <Skeleton className="h-10 w-28" />
                </li>
              ))}
            </ul>
          </Card>
        </PageBody>
      </>
    )
  }
  if (children.error && !children.data) return <ScreenError error={children.error} />
  if (!kids.length)
    return (
      <>
        <PageHead eyebrow={t('portal.fees.eyebrow')} title={t('portal.fees.title')} />
        <PageBody>
          <EmptyState
            title={t('portal.fees.no_link_title')}
            body={t('portal.fees.no_link_body')}
          />
        </PageBody>
      </>
    )
  if (error && !data) return <ScreenError error={error} />
  if (!data)
    return (
      <>
        <PageHead eyebrow={t('portal.fees.eyebrow')} title={t('portal.fees.title')} />
        <PageBody>
          <EmptyState
            title={t('portal.fees.no_record_title')}
            body={t('portal.fees.no_record_body')}
          />
        </PageBody>
      </>
    )
  const d = data

  const overdue = d.invoices.filter((i) => i.due_paise > 0 && i.days_overdue > 0)
  const paidThisYear = d.receipts
    .filter((r) => r.status === 'success')
    .reduce((n, r) => n + r.amount_paise, 0)

  // The instalment the code is pointed at, if it is still owed; otherwise
  // (and by default) the whole balance.
  const upiTarget = d.invoices.find((i) => i.invoice_no === upiInvoice && i.due_paise > 0)
  const upiAmount = upiTarget ? upiTarget.due_paise : d.outstanding_paise
  const pointUpiAt = (invoiceNo: string) => {
    setUpiInvoice(invoiceNo)
    document.getElementById('portal-upi')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <>
      <PageHead
        eyebrow={t('portal.fees.eyebrow')}
        title={d.outstanding_paise > 0 ? t('portal.fees.title_due', { amount: formatPaise(d.outstanding_paise) }) : t('portal.fees.title_nothing_due')}
        description={
          d.outstanding_paise > 0
            ? t(upiVpa ? 'portal.fees.description_due_upi' : 'portal.fees.description_due', { name: d.student_name })
            : t('portal.fees.description_paid', { name: d.student_name })
        }
        actions={
          <>
            {/* A fee statement is a document a parent takes to the office, so
                it is built as one rather than captured from this page. Printing
                the page produced the letterhead, the amount due, and two blank
                sheets: the cards below are laid out with grid and flex and the
                print stylesheet flattened them into empty boxes. */}
            <Button
              variant="secondary"
              onClick={() =>
                printFeeStatement({
                  school: {
                    name: inst?.name ?? 'This school',
                    affiliation: inst?.affiliation,
                    address: inst?.address,
                    phone: inst?.phone,
                    email: inst?.email,
                    logoKey: inst?.logo_key,
                  },
                  student: {
                    name: d.student_name,
                    admissionNo: d.admission_no,
                    className: (() => {
                      const k = kids.find((x) => x.student_id === d.student_id)
                      return k ? [k.class_name, k.section_name].filter(Boolean).join('-') : undefined
                    })(),
                    guardian: session.user?.full_name,
                  },
                  outstandingPaise: d.outstanding_paise,
                  invoices: d.invoices,
                  receipts: d.receipts,
                  upi: upiVpa ? { vpa: upiVpa, note: upiNote(d.admission_no, d.student_name) } : undefined,
                  printedBy: session.user?.full_name,
                })
              }
            >
              {t('portal.fees.action_print')}
            </Button>
            {/* The switcher is only for a guardian with more than one child;
                a student has one bill and it would be furniture. */}
            {kids.length > 1 && (
              <Select
                value={child}
                onChange={setPicked}
                options={kids.map((k) => ({
                  value: k.student_id,
                  label: `${k.full_name}${k.class_name ? ` · ${k.class_name}-${k.section_name ?? ''}` : ''}`,
                }))}
              />
            )}
          </>
        }
      />
      <Freshness query={fees} />
      <PageBody>
        {/* NO MONEY MOVES HERE YET, AND IT SAYS SO.

            There is no payment gateway in this product. The button records the
            payment the way the counter does — same receipt, same ledger, same
            notification — and stamps every row SIMULATED, so the whole family
            side of the fee flow can be exercised before a gateway is wired in,
            which is the worst day to find a fault in it. */}
        {d.outstanding_paise > 0 && upiVpa && (
          <div id="portal-upi">
            <Card>
              <CardHeader title={t('portal.fees.upi_title')} description={t('portal.fees.upi_description')} />
              <div className="p-5">
                <UpiQr
                  vpa={upiVpa}
                  payeeName={upiPayee}
                  amountPaise={upiAmount}
                  note={upiNote('Fee', d.admission_no, upiTarget?.invoice_no)}
                  reference={upiTarget?.invoice_no}
                  caption={t('portal.fees.upi_caption')}
                />
                {upiTarget && (
                  <p className="mt-3 text-center text-[12.5px] text-muted-foreground">
                    {t('portal.fees.upi_for_invoice', {
                      invoice: upiTarget.instalment_no
                        ? t('portal.fees.instalment_no', { number: upiTarget.instalment_no })
                        : upiTarget.invoice_no,
                    })}{' '}
                    <button
                      type="button"
                      className="font-medium text-primary underline-offset-2 hover:underline"
                      onClick={() => setUpiInvoice(null)}
                    >
                      {t('portal.fees.upi_whole')}
                    </button>
                  </p>
                )}
              </div>
            </Card>
          </div>
        )}

        {d.outstanding_paise > 0 && simulated && (
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="text-[15px] font-semibold">
                  {formatPaise(d.outstanding_paise)} outstanding
                </p>
                <p className="text-[12.5px] text-muted-foreground">
                  Test payment only, no money is taken and no card is asked for.
                  The receipt is issued exactly as it would be at the office.
                </p>
              </div>
              <Button needsNetwork disabled={pay.isPending} onClick={() => pay.mutate({})}>
                {pay.isPending ? 'Paying…' : `Pay ${formatPaise(d.outstanding_paise)}`}
              </Button>
            </div>
            <FormNotice error={pay.error} ok={paid} />
          </Card>
        )}

        <CellGrid cols={3}>
          <Stat label={t('portal.fees.stat_outstanding')} value={formatPaise(d.outstanding_paise)} icon={IndianRupee} />
          <Stat
            label={t('portal.fees.stat_overdue')}
            value={overdue.length}
            icon={AlertTriangle}
            delta={
              overdue.length
                ? { value: t('portal.fees.stat_overdue_delta', { days: Math.max(...overdue.map((o) => o.days_overdue)) }), positive: false }
                : { value: t('portal.fees.stat_overdue_none'), positive: true }
            }
          />
          <Stat label={t('portal.fees.stat_paid')} value={formatPaise(paidThisYear)} icon={Receipt} />
        </CellGrid>

        <Card>
          <CardHeader title={t('portal.fees.instalments_title')} description={t('portal.fees.instalments_description')} />
          {d.invoices.length === 0 ? (
            <EmptyState
              title={t('portal.fees.instalments_empty_title')}
              body={t('portal.fees.instalments_empty_body')}
            />
          ) : (
            <ul className="space-y-3 p-4">
              {d.invoices.map((i) => (
                <li key={i.invoice_no} data-focus-id={i.id} className={cn('rounded-xl border bg-card p-4', i.id === focus && FOCUS_RING)}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold">
                        {i.instalment_no
                          ? t('portal.fees.instalment_no', { number: i.instalment_no })
                          : i.invoice_no}
                        {/* The number beside the instalment's name; without an
                            instalment the number is the name, and printing it
                            twice read "INV-ADM0001INV-ADM0001". */}
                        {!!i.instalment_no && (
                          <span className="ml-2 font-mono text-[12px] font-normal text-muted-foreground">
                            {i.invoice_no}
                          </span>
                        )}
                      </p>
                      <p
                        className={cn(
                          'mt-0.5 text-[13px]',
                          i.days_overdue > 0 && i.due_paise > 0
                            ? 'font-medium text-destructive'
                            : 'text-muted-foreground',
                        )}
                      >
                        {t('portal.fees.col_due')}: {formatDate(i.due_on)}
                        {i.days_overdue > 0 && i.due_paise > 0
                          && ` · ${t('portal.fees.days_late', { days: i.days_overdue })}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-4">
                      <div className="text-right">
                        <span className="block text-[11px] text-muted-foreground">
                          {t('portal.fees.col_still_due')}
                        </span>
                        <span className="text-[15px] font-semibold tabular-nums">
                          {i.due_paise > 0 ? formatPaise(i.due_paise) : '-'}
                        </span>
                      </div>
                      <Badge tone={STATUS_TONE[i.status] ?? 'neutral'}>{i.status}</Badge>
                    </div>
                  </div>

                  {/* What the instalment is made of, and what it adds up to.

                      "Instalment 1 — ₹11,833" and nothing else meant a parent
                      asking what they were paying for had to telephone the
                      office to be read a list the school already holds. */}
                  {/* A grid, not a sentence.

                      Six charges written as a wrapped line read as prose: the
                      eye cannot compare "Transport ₹833" with "Uniform ₹333"
                      when they sit at different points on different lines. A
                      column each, with the label above the figure, is how a
                      bill is read. */}
                  {i.lines && i.lines.length > 0 && (
                    <div className="mt-3 border-t pt-3">
                      <p className="eyebrow mb-2">{t('portal.fees.col_amount')}</p>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,7.5em),1fr))] gap-3 rounded-xl bg-muted/40 p-3 text-[12.5px] sm:grid-cols-3 md:grid-cols-4">
                        {i.lines.map((l, n) => (
                          <div key={n}>
                            <span className={cn('block', l.is_fine ? 'text-destructive' : 'text-muted-foreground')}>
                              {l.head}
                            </span>
                            <span className="whitespace-nowrap font-semibold tabular-nums">
                              {formatPaise(l.amount_paise)}
                            </span>
                          </div>
                        ))}
                        <div className="col-span-full flex flex-wrap items-center justify-between gap-x-3 border-t pt-2 sm:col-span-3 md:col-span-4">
                          <span className="font-semibold">{t('portal.fees.col_amount')}</span>
                          <span className="whitespace-nowrap font-semibold tabular-nums">{formatPaise(i.net_paise)}</span>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-[12.5px] text-muted-foreground">
                      {t('portal.fees.col_paid')}{' '}
                      <strong className="tabular-nums text-foreground">
                        {formatPaise(i.paid_paise)}
                      </strong>
                    </span>
                    {i.due_paise > 0 && upiVpa && (
                      <Button
                        size="sm"
                        variant={upiTarget?.invoice_no === i.invoice_no ? 'ink' : 'primary'}
                        onClick={() => pointUpiAt(i.invoice_no)}
                      >
                        {t('portal.fees.action_pay_upi', { amount: formatPaise(i.due_paise) })}
                      </Button>
                    )}
                    {i.due_paise > 0 && simulated && (
                      <Button needsNetwork
                        size="sm"
                        disabled={pay.isPending}
                        onClick={() => pay.mutate({ invoice_no: i.invoice_no })}
                      >
                        {pay.isPending ? 'Paying…' : `Pay ${formatPaise(i.due_paise)}`}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title={t('portal.fees.receipts_title')} description={t('portal.fees.receipts_description')} />
          {d.receipts.length === 0 ? (
            <EmptyState title={t('portal.fees.receipts_empty_title')} />
          ) : (
            <Table head={[t('portal.fees.col_receipt'), t('portal.fees.col_date'), t('portal.fees.col_amount'), t('portal.fees.col_mode'), t('portal.fees.col_reference'), t('portal.fees.col_status')]}>
              {d.receipts.map((r) => (
                <tr key={r.receipt_no}>
                  <Td className="font-medium">{r.receipt_no}</Td>
                  <Td>{formatDate(r.paid_on)}</Td>
                  <Td className="tabular-nums">{formatPaise(r.amount_paise)}</Td>
                  <Td className="capitalize">{r.mode}</Td>
                  <Td className="text-muted-foreground">{r.reference_no ?? '-'}</Td>
                  <Td>
                    <Badge tone={STATUS_TONE[r.status] ?? 'neutral'}>{r.status}</Badge>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          {d.receipts.some((r) => r.status === 'bounced') && (
            <p className="border-t px-5 py-2.5 text-[13px] text-destructive">
              {t('portal.fees.bounced_note')}
            </p>
          )}
        </Card>
        {child && <IHavePaid studentId={child} />}
      </PageBody>
    </>
  )
}
