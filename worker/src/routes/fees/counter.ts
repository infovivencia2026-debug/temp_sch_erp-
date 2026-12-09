import { ownAttachment } from '../comms/concern_shared'
import { SchoolPDF, schoolFacts, logoBytes, inr as docINR } from '../../services/document'
import type { Router } from '../../router'
import type { Ctx } from '../../router'
import { reply } from '../../router'
import type { FeeLedger, FeeReceipt } from '@shared/api'
import { badRequest, bool, created, forbidden, notFound, now, ok, readJSON, uuidParam, isUUID, HttpError } from '../../http'
import { can } from '../../identity'
import {
  CLASS_SQL, SECTION_SQL, assertInBatch, daysBetween, householdUserIds, indianGroup, isBatchGuardFailure, isDate, items,
  nameSQL, notifyStmt, omitNulls, p, paise, requireFresh, requireOpenPeriod, rupeesFixed, rupeesInWords, financialYear,
  studentPredicate, syncInvoice, syncPayment, syncWallet, today,
} from './common'
import { nextNumber } from './numbering'
import { school } from '../school'
import { qrDataURL } from '../../services/qrpng'

/* Port of the fee counter: fees.go (ledger, collect, receipt, cheques, PDC,
   defaulters), wallet.go and upi_qr.go, with internal/fees.Collect,
   ClearCheque and BounceCheque folded in. The sync_invoice_paid,
   sync_payment_allocated and sync_wallet_balance triggers are re-implemented
   in the batches that write the rows they derived from. */

interface Due { invoice_id: string; invoice_no: string; issued_on: string; due_on: string | null; net_paise: number; paid_paise: number; balance_paise: number; fine_paise: number; status: string }

/** fees.Outstanding: a student's unsettled invoices, oldest first (allocation order). */
export async function outstanding(c: Ctx, studentId: string): Promise<Due[]> {
  const rows = await c.db.prepare(`
    SELECT id AS invoice_id, invoice_no, issued_on, due_on, net_paise, paid_paise, net_paise - paid_paise AS balance_paise, fine_paise, status
      FROM invoices WHERE student_id = ? AND status IN ('unpaid','partial','overdue') AND net_paise > paid_paise
     ORDER BY COALESCE(due_on, issued_on), invoice_no`).bind(studentId).all<Due>()
  return rows.results.map((d) => ({ ...d, net_paise: p(d.net_paise), paid_paise: p(d.paid_paise), balance_paise: p(d.balance_paise), fine_paise: p(d.fine_paise) }))
}

export interface Allocation { invoice_id: string; invoice_no: string; amount_paise: number }

/**
 * fees.allocate: spread a payment across outstanding invoices, oldest first.
 * Returns the allocation rows to insert plus the trigger statements. A
 * remainder stays unallocated (an advance against next term).
 */
export async function allocate(c: Ctx, studentId: string, paymentId: string, amount: number, invoiceIds: string[]):
  Promise<{ allocated: Allocation[]; unallocated: number; stmts: D1PreparedStatement[] }> {
  let dues = await outstanding(c, studentId)
  if (invoiceIds.length) {
    const wanted = new Set(invoiceIds)
    dues = dues.filter((d) => wanted.has(d.invoice_id))
    if (!dues.length) throw badRequest('none of the selected invoices are outstanding for this student')
  }
  let remaining = amount
  const allocated: Allocation[] = []
  const stmts: D1PreparedStatement[] = []
  for (const d of dues) {
    if (remaining <= 0) break
    const amt = Math.min(d.balance_paise, remaining)
    if (amt <= 0) continue
    stmts.push(c.db.prepare(`INSERT INTO payment_allocations (id, institution_id, payment_id, invoice_id, amount_paise, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), school(c).id, paymentId, d.invoice_id, amt, now()))
    stmts.push(...syncInvoice(c, d.invoice_id))
    allocated.push({ invoice_id: d.invoice_id, invoice_no: d.invoice_no, amount_paise: amt })
    remaining -= amt
  }
  stmts.push(syncPayment(c, paymentId))
  return { allocated, unallocated: remaining, stmts }
}

export interface LinePick { invoice_line_id: string; amount_paise: number }

/**
 * Explicit fee-line allocation (0136): the counter ticked these fee lines and
 * typed what goes on each. One payment_allocations row per invoice (the sum
 * of its picked lines) plus one payment_line_allocations row per line, then
 * the invoice sync. Every line must be the student's, on a bill still open,
 * and not paid past its amount.
 */
export async function allocateLines(c: Ctx, studentId: string, paymentId: string, picks: LinePick[]):
  Promise<{ allocated: Allocation[]; total: number; stmts: D1PreparedStatement[] }> {
  if (!picks.length) throw badRequest('tick at least one fee line')
  const ids = picks.map((x) => x.invoice_line_id)
  if (new Set(ids).size !== ids.length) throw badRequest('a fee line is listed twice')
  const rows = await c.db.prepare(`
    SELECT il.id, il.invoice_id, il.fee_head_id, i.invoice_no, i.student_id, i.status,
           max(il.amount_paise - il.discount_paise, 0) - COALESCE((SELECT sum(x.amount_paise) FROM payment_line_allocations x WHERE x.invoice_line_id = il.id), 0) AS left_paise,
           i.net_paise - i.paid_paise AS invoice_left
      FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
     WHERE il.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))
    .all<{ id: string; invoice_id: string; fee_head_id: string; invoice_no: string; student_id: string; status: string; left_paise: number; invoice_left: number }>()
  const byId = new Map(rows.results.map((r) => [r.id, r]))
  const perInvoice = new Map<string, { no: string; amt: number; left: number }>()
  for (const pk of picks) {
    const r = byId.get(pk.invoice_line_id)
    if (!r || r.student_id !== studentId) throw badRequest("that fee line is not this student's")
    if (r.status === 'cancelled' || r.status === 'paid') throw badRequest(`bill ${r.invoice_no} is already settled`)
    if (pk.amount_paise <= 0) throw badRequest('each ticked line needs an amount above nought')
    if (pk.amount_paise > p(r.left_paise)) throw new HttpError(409, `That is more than is left on a ${r.invoice_no} line: at most ₹${rupeesFixed(p(r.left_paise))}.`, { code: 'over_payment' })
    const e = perInvoice.get(r.invoice_id) ?? { no: r.invoice_no, amt: 0, left: p(r.invoice_left) }
    e.amt += pk.amount_paise; perInvoice.set(r.invoice_id, e)
  }
  const stmts: D1PreparedStatement[] = []
  const allocated: Allocation[] = []
  const inst = school(c).id
  let total = 0
  for (const [invoiceId, e] of perInvoice) {
    if (e.amt > e.left) throw new HttpError(409, `That is more than is owed on ${e.no}: at most ₹${rupeesFixed(e.left)}.`, { code: 'over_payment' })
    const allocId = crypto.randomUUID()
    stmts.push(c.db.prepare(`INSERT INTO payment_allocations (id, institution_id, payment_id, invoice_id, amount_paise, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(allocId, inst, paymentId, invoiceId, e.amt, now()))
    for (const pk of picks) {
      const r = byId.get(pk.invoice_line_id)!
      if (r.invoice_id !== invoiceId) continue
      stmts.push(c.db.prepare(`INSERT INTO payment_line_allocations (institution_id, payment_allocation_id, payment_id, invoice_id, invoice_line_id, fee_head_id, amount_paise, source)
                               VALUES (?, ?, ?, ?, ?, ?, ?, 'explicit')`).bind(inst, allocId, paymentId, invoiceId, r.id, r.fee_head_id, pk.amount_paise))
    }
    stmts.push(...syncInvoice(c, invoiceId))
    allocated.push({ invoice_id: invoiceId, invoice_no: e.no, amount_paise: e.amt })
    total += e.amt
  }
  stmts.push(syncPayment(c, paymentId))
  return { allocated, total, stmts }
}

/** A transaction ID beside the receipt number: T + IST time to the second + 6 hex. */
export function txnId(paymentId: string): string {
  const ist = new Date(Date.now() + 330 * 60000).toISOString()
  return 'T' + ist.slice(0, 19).replace(/[-T:]/g, '') + paymentId.replace(/-/g, '').slice(0, 6).toUpperCase()
}

/**
 * UTR rules (owner, 2026-11-21): a UPI UTR is 12 digits; no UTR (UPI, NEFT,
 * card) is accepted twice while the first receipt stands.
 */
export async function checkUTR(c: Ctx, mode: string, reference: string, exceptPaymentId = ''): Promise<void> {
  if (!['upi', 'neft', 'card', 'netbanking'].includes(mode) || reference === '') return
  if (mode === 'upi' && !/^\d{12}$/.test(reference)) throw badRequest('a UPI UTR is 12 digits')
  const dup = await c.db.prepare(`SELECT receipt_no FROM payments WHERE reference_no = ? AND mode IN ('upi','neft','card','netbanking')
      AND status IN ('success','pending') AND id <> ? LIMIT 1`).bind(reference, exceptPaymentId).first<{ receipt_no: string | null }>()
  if (dup) throw new HttpError(409, `This UTR is already on receipt ${dup.receipt_no ?? '-'}. A UTR can be used once.`, { code: 'duplicate_utr' })
}

/**
 * fees.Collect: record a payment under the school's receipt series and
 * allocate it (unless post-dated). Returns the statements for the caller's
 * batch; no notifications, wallet or period checks, which are the counter
 * handler's own. Used by the fee-payment importer.
 */
export async function collect(c: Ctx, req: { studentId: string; amount: number; mode: string; paidOn: string; referenceNo?: string; bankName?: string;
  chequeDate?: string | null; remarks?: string; payerName?: string; payerRelation?: string; invoiceIds?: string[] }):
  Promise<{ paymentId: string; receiptNo: string; allocated: Allocation[]; unallocated: number; cleared: boolean; stmts: D1PreparedStatement[] }> {
  if (req.amount <= 0) throw badRequest('amount must be positive')
  const st = await c.db.prepare(`SELECT institution_id, campus_id FROM students WHERE id = ?`).bind(req.studentId).first<{ institution_id: string; campus_id: string }>()
  if (!st) throw notFound()
  const chequeDate = req.chequeDate ?? null
  /* A CHEQUE IS NOT MONEY UNTIL IT CLEARS.
   *
   * This held back only POST-DATED cheques: a cheque written today was
   * recorded as success the moment it was handed over, so it counted in the
   * day's collection, left the child's dues, printed a clean receipt, and
   * never appeared in the Cheques register -- which meant there was no row
   * anywhere to bounce when the bank returned it. The school's books said
   * the money had arrived because somebody had handed over a piece of paper.
   *
   * Every cheque and demand draft now waits, whatever its date. They land in
   * the Cheques register, which already lists every pending cheque and
   * already offers Clear and Bounce, and the money counts when it clears.
   * The receipt still prints -- a parent needs it -- carrying the status, so
   * what the paper says and what the ledger says are the same thing. */
  const pdc = req.mode === 'cheque' || req.mode === 'dd'
  const number = await nextNumber(c, 'receipt', req.paidOn)
  const paymentId = crypto.randomUUID()
  const stmts: D1PreparedStatement[] = [
    ...number.stmts,
    c.db.prepare(`INSERT INTO payments (id, institution_id, campus_id, student_id, receipt_no, receipt_seq, receipt_fy, amount_paise, allocated_paise, mode, paid_on,
                    reference_no, bank_name, cheque_date, status, collected_by, remarks, payer_name, payer_relation, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, 0, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?)`)
      .bind(paymentId, st.institution_id, st.campus_id, req.studentId, number.text, number.seq, number.fy, req.amount, req.mode, req.paidOn,
        req.referenceNo ?? '', req.bankName ?? '', chequeDate, pdc ? 'pending' : 'success', c.id.userId ?? null, req.remarks ?? '',
        (req.payerName ?? '').trim(), (req.payerRelation ?? '').trim(), now()),
  ]
  if (pdc) return { paymentId, receiptNo: number.text, allocated: [], unallocated: req.amount, cleared: false, stmts }
  const a = await allocate(c, req.studentId, paymentId, req.amount, req.invoiceIds ?? [])
  stmts.push(...a.stmts)
  return { paymentId, receiptNo: number.text, allocated: a.allocated, unallocated: a.unallocated, cleared: true, stmts }
}

const VALID_MODES = new Set(['cash', 'cheque', 'dd', 'neft', 'upi', 'card', 'netbanking', 'adjustment', 'wallet'])
const WALLET_SOURCE_MODES = new Set(['cash', 'upi', 'neft', 'card', 'gateway', 'cheque', 'dd'])

interface WalletRow { id: string; status: string; balance_paise: number }

/**
 * walletDebit: the spend statements for a wallet-paid fee, after the checks
 * the Go code made under the row lock. The batch guard is the trigger's
 * "cannot go negative" backstop.
 */
export async function walletDebitStmts(c: Ctx, campusId: string | null, studentId: string, amount: number, reference: string,
  note: string, paymentId: string | null, posSaleId: string | null): Promise<D1PreparedStatement[]> {
  const w = await c.db.prepare(`SELECT id, status, balance_paise FROM wallet_accounts WHERE student_id = ?`).bind(studentId).first<WalletRow>()
  if (!w) throw badRequest('this child has no wallet yet -- top it up at the fee office first, or take another mode')
  if (w.status !== 'active') throw badRequest(`this wallet is ${w.status} and cannot be spent from`)
  if (p(w.balance_paise) < amount) throw badRequest(`not enough in the wallet: ${indianGroup(p(w.balance_paise))} left, ${indianGroup(amount)} needed`)
  return [
    c.db.prepare(`INSERT INTO wallet_transactions (id, institution_id, campus_id, wallet_id, student_id, kind, delta_paise, source_mode, reference_no, payment_id, pos_sale_id, note, created_by, created_at)
                  VALUES (?, ?, ?, ?, ?, 'spend', ?, 'wallet', NULLIF(?, ''), ?, ?, NULLIF(?, ''), ?, ?)`)
      .bind(crypto.randomUUID(), school(c).id, campusId, w.id, studentId, -amount, reference, paymentId, posSaleId, note, c.id.userId, now()),
    syncWallet(c, w.id),
    assertInBatch(c, `(SELECT balance_paise FROM wallet_accounts WHERE id = ?) >= 0`, [w.id]),
  ]
}

export function registerCounter(r: Router): void {
  // ---------------------------------------------------------------- ledger
  r.typed('GET /fees/students/{id}/ledger', 'auth', async (c) => {
    const studentId = uuidParam(c.params.id)
    const scope = await studentPredicate(c, 'st')
    const head = await c.db.prepare(`SELECT st.admission_no, ${nameSQL('st')} AS full_name, ${CLASS_SQL('st')} AS class_name, ${SECTION_SQL('st')} AS section_name
        FROM students st WHERE st.id = ? AND ${scope.sql}`).bind(studentId, ...scope.args)
      .first<{ admission_no: string; full_name: string; class_name: string | null; section_name: string | null }>()
    if (!head) throw notFound()

    const totals = await c.db.prepare(`
      SELECT COALESCE((SELECT sum(net_paise) FROM invoices WHERE student_id = ?1 AND status <> 'cancelled'), 0) AS charged,
             COALESCE((SELECT sum(amount_paise) FROM payments WHERE student_id = ?1 AND status = 'success'), 0) AS paid,
             COALESCE((SELECT sum(amount_paise) FROM payments WHERE student_id = ?1 AND status = 'pending'), 0) AS pending`)
      .bind(studentId).first<{ charged: number; paid: number; pending: number }>()
    const charged = p(totals?.charged), paid = p(totals?.paid), pending = p(totals?.pending)

    const t = today()
    const dues = (await outstanding(c, studentId)).map((d) => omitNulls({
      invoice_id: d.invoice_id, invoice_no: d.invoice_no, issued_on: d.issued_on, due_on: d.due_on,
      net_paise: d.net_paise, paid_paise: d.paid_paise, balance_paise: d.balance_paise, fine_paise: d.fine_paise, status: d.status,
      days_overdue: d.due_on && t > d.due_on ? daysBetween(d.due_on, t) : 0,
    }))

    const concessions = await c.db.prepare(`SELECT fc.kind, fc.percent, fc.amount_paise, fc.reason, fh.name AS fee_head
        FROM fee_concessions fc LEFT JOIN fee_heads fh ON fh.id = fc.fee_head_id WHERE fc.student_id = ? ORDER BY fc.created_at DESC`)
      .bind(studentId).all<{ kind: string; percent: string | null; amount_paise: number | null; reason: string | null; fee_head: string | null }>()

    const entries = await c.db.prepare(`
      SELECT * FROM (
        SELECT i.issued_on AS date, 'invoice' AS kind, i.invoice_no AS reference,
               COALESCE((SELECT REPLACE(group_concat(DISTINCT fh.name), ',', ', ') FROM invoice_lines il JOIN fee_heads fh ON fh.id = il.fee_head_id WHERE il.invoice_id = i.id), 'Fee invoice') AS description,
               i.net_paise AS debit_paise, 0 AS credit_paise, i.status, NULL AS mode
          FROM invoices i WHERE i.student_id = ?1
        UNION ALL
        SELECT p.paid_on, 'payment', COALESCE(p.receipt_no, '-'),
               CASE WHEN p.status = 'pending' THEN 'Cheque held (post-dated)'
                    WHEN p.status = 'bounced' THEN 'Cheque dishonoured'
                    WHEN p.mode = 'adjustment' THEN COALESCE(p.remarks, 'Adjustment')
                    ELSE 'Payment received' END,
               0, p.amount_paise, p.status, p.mode
          FROM payments p WHERE p.student_id = ?1
        UNION ALL
        SELECT substr(rf.created_at, 1, 10), 'refund', 'REF', rf.reason, rf.amount_paise, 0, rf.status, rf.mode
          FROM refunds rf WHERE rf.student_id = ?1 AND rf.status IN ('approved', 'processed')
      ) x ORDER BY date DESC, kind`).bind(studentId).all<Record<string, unknown>>()

    const lineRows = await c.db.prepare(`
      SELECT i.id AS iid, i.invoice_no, ay.name AS year, fh.name AS fee_type, COALESCE(il.description, fh.name) AS description,
             i.due_on, il.amount_paise AS amount, il.discount_paise AS disc, i.net_paise AS net, i.paid_paise AS paid, i.status,
             (SELECT count(*) FROM invoice_lines x WHERE x.invoice_id = i.id) AS n,
             (SELECT sum(x.amount_paise) FROM invoice_lines x WHERE x.invoice_id = i.id) AS tot
        FROM invoices i JOIN invoice_lines il ON il.invoice_id = i.id JOIN fee_heads fh ON fh.id = il.fee_head_id
        LEFT JOIN academic_years ay ON ay.id = i.academic_year_id
       WHERE i.student_id = ? AND i.status <> 'cancelled' ORDER BY i.due_on DESC, i.invoice_no`).bind(studentId)
      .all<{ invoice_no: string; year: string | null; fee_type: string; description: string; due_on: string | null; amount: number; disc: number; net: number | null; paid: number; status: string; n: number; tot: number }>()
    const fees = lineRows.results.map((x) => {
      // One line: the invoice's own figures (they include any late fee). Several: the line's share by amount.
      const toPay = x.n === 1 ? p(x.net ?? x.amount - x.disc) : p(x.amount) - p(x.disc)
      const paidShare = x.n === 1 ? p(x.paid) : Math.round(p(x.paid) * (x.tot ? p(x.amount) / p(x.tot) : 0))
      return omitNulls({ invoice_no: x.invoice_no, year: x.year ?? '', fee_type: x.fee_type, description: x.description,
        due_on: x.due_on ?? undefined, amount_paise: p(x.amount), concession_paise: p(x.disc), paid_paise: paidShare,
        balance_paise: toPay - paidShare, status: x.status })
    })

    type Entry = FeeLedger['entries'][number]
    const ledger: FeeLedger = omitNulls({
      student_id: studentId, admission_no: head.admission_no, full_name: head.full_name,
      charged_paise: charged, paid_paise: paid, balance_paise: charged - paid, pending_paise: pending,
      class_name: head.class_name ?? undefined, section_name: head.section_name ?? undefined,
      concessions: concessions.results.map((x) => omitNulls({ kind: x.kind, percent: x.percent ?? undefined,
        amount_paise: x.amount_paise === null ? undefined : p(x.amount_paise), reason: x.reason ?? undefined, fee_head: x.fee_head ?? undefined })),
      dues: dues as FeeLedger['dues'],
      fees: fees as FeeLedger['fees'],
      entries: entries.results.map((e) => omitNulls({
        date: String(e.date), kind: String(e.kind), reference: String(e.reference), description: String(e.description ?? ''),
        debit_paise: p(e.debit_paise), credit_paise: p(e.credit_paise), status: String(e.status),
        mode: e.mode === null || e.mode === undefined ? undefined : String(e.mode),
      }) as Entry),
    })
    return ledger
  })

  /* ---------------------------------------------------------------- collections
     Who paid, how and to whom, for a day, a month or any range (owner,
     2026-11-20). Admin and accounts see every collector; a clerk who only
     takes fees sees the money they took themselves. */
  r.get('/fees/collections', 'auth', async (c) => {
    const id = c.id
    if (!can(id, 'finance.payments.read') && !can(id, 'finance.payments.write')) throw forbidden()
    const all = can(id, 'finance.export') || can(id, 'finance.refunds.write')
    if (!all && !id.userId) throw forbidden()
    const q = c.url.searchParams
    const from = q.get('from') ?? today(), to = q.get('to') ?? from
    if (!isDate(from) || !isDate(to)) throw badRequest('from and to must be dates (YYYY-MM-DD)')
    const mode = q.get('mode') ?? ''
    const by = all ? (q.get('collector') ?? '') : (id.userId ?? '')
    // Every parameter is always used, so the bind list never outnumbers the placeholders.
    const where = ["p.paid_on BETWEEN ?1 AND ?2", "(?3 = '' OR p.mode = ?3)",
      "(?4 = '' OR (?4 = 'none' AND p.collected_by IS NULL) OR p.collected_by = ?4)"]
    const rows = await c.db.prepare(`
      SELECT p.id, p.receipt_no, p.paid_on, p.created_at, p.amount_paise, p.mode, p.status,
             COALESCE(p.gateway_txn_id, p.reference_no, '') AS reference, COALESCE(p.remarks, '') AS remarks, p.attachment_file_id,
             p.collected_by, COALESCE(u.full_name, '') AS collector,
             st.id AS student_id, st.admission_no, ${nameSQL('st')} AS student, ${CLASS_SQL('st')} AS class_name, ${SECTION_SQL('st')} AS section_name,
             (SELECT REPLACE(group_concat(DISTINCT fh.name), ',', ', ') FROM payment_allocations pa JOIN invoice_lines il ON il.invoice_id = pa.invoice_id
                JOIN fee_heads fh ON fh.id = il.fee_head_id WHERE pa.payment_id = p.id) AS fee_types
        FROM payments p JOIN students st ON st.id = p.student_id LEFT JOIN users u ON u.id = p.collected_by
       WHERE ${where.join(' AND ')}
       ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 5000`).bind(from, to, mode, by).all<Record<string, unknown>>()
    const collectors = all ? (await c.db.prepare(`SELECT DISTINCT p.collected_by AS id, COALESCE(u.full_name, '') AS name FROM payments p
        LEFT JOIN users u ON u.id = p.collected_by WHERE p.collected_by IS NOT NULL ORDER BY name`).all<{ id: string; name: string }>()).results : []
    return ok({
      from, to, all,
      collectors,
      items: rows.results.map((x) => omitNulls({
        id: String(x.id), receipt_no: String(x.receipt_no ?? ''), paid_on: String(x.paid_on), at: String(x.created_at ?? ''),
        amount_paise: p(x.amount_paise as number), mode: String(x.mode ?? ''), status: String(x.status),
        reference: String(x.reference ?? ''), remarks: String(x.remarks ?? ''), attachment_file_id: (x.attachment_file_id as string | null) ?? undefined,
        collector: String(x.collector || (x.collected_by ? '' : 'Imported / online')),
        student_id: String(x.student_id), admission_no: String(x.admission_no ?? ''), student: String(x.student ?? ''),
        class_name: [x.class_name, x.section_name].filter(Boolean).join('-'), fee_types: String(x.fee_types ?? ''),
      })),
    })
  })

  // ---------------------------------------------------------------- UPI code
  r.get('/fees/upi-code', 'auth', async (c) => {
    if (!c.id.institution) throw badRequest("this screen belongs to a school. Sign in against one, or pick a school first - a platform operator's account is not attached to any.")
    const q = c.url.searchParams
    const amountRaw = (q.get('amount_paise') ?? '').trim()
    const amount = /^-?\d+$/.test(amountRaw) ? Number(amountRaw) : NaN
    if (!Number.isSafeInteger(amount) || amount <= 0) throw badRequest('amount_paise must be a whole number of paise greater than zero')
    const row = await c.db.prepare(`SELECT COALESCE(upi_vpa, '') AS vpa, COALESCE(NULLIF(upi_payee_name, ''), name) AS payee, COALESCE(upi_merchant_code, '') AS mc FROM institutions WHERE id = ?`)
      .bind(c.id.institution.id).first<{ vpa: string; payee: string; mc: string }>()
    if (!row || row.vpa === '') throw notFound()
    const note = upiNote(q.get('note') ?? '')
    const ref = (q.get('ref') ?? '').trim() || note
    const pay = { vpa: row.vpa, payee: row.payee, amount, note, mc: row.mc, ref }
    const intent = upiIntent(pay)
    const sizeRaw = (q.get('size') ?? '').trim()
    const size = /^[+-]?\d+$/.test(sizeRaw) ? Number(sizeRaw) : 440
    const image = await qrDataURL(intent, size) // fees.UPIQRPNG
    const body = { vpa: row.vpa, payee_name: row.payee, amount_paise: amount, ...(note ? { note } : {}), intent, apps: upiAppLinks(intent), image }
    const res = ok(body)
    res.headers.set('cache-control', 'private, max-age=86400')
    return res
  })

  // ---------------------------------------------------------------- wallet
  r.get('/fees/students/{id}/wallet', 'auth', async (c) => {
    if (!can(c.id, 'finance.wallet.read') && !can(c.id, 'self.wallet.read')) throw forbidden('finance.wallet.read')
    const studentId = uuidParam(c.params.id)
    const scope = await studentPredicate(c, 'st')
    const st = await c.db.prepare(`SELECT st.admission_no, ${nameSQL('st')} AS full_name FROM students st WHERE st.id = ? AND ${scope.sql}`)
      .bind(studentId, ...scope.args).first<{ admission_no: string; full_name: string }>()
    if (!st) throw notFound()
    const out: Record<string, unknown> = { student_id: studentId, admission_no: st.admission_no, full_name: st.full_name, wallet_id: null, status: 'none', balance_paise: 0, transactions: [] as unknown[] }
    const w = await c.db.prepare(`SELECT id, status, balance_paise FROM wallet_accounts WHERE student_id = ?`).bind(studentId).first<WalletRow>()
    if (!w) return ok(out)
    out.wallet_id = w.id; out.status = w.status; out.balance_paise = p(w.balance_paise)
    const tx = await c.db.prepare(`SELECT t.id, t.kind, t.delta_paise, t.source_mode, t.reference_no, t.payment_id, t.note, u.full_name AS recorded_by, t.created_at
        FROM wallet_transactions t LEFT JOIN users u ON u.id = t.created_by WHERE t.wallet_id = ? ORDER BY t.created_at DESC LIMIT 200`).bind(w.id).all<Record<string, unknown>>()
    out.transactions = tx.results.map((t) => ({ id: t.id, kind: t.kind, delta_paise: p(t.delta_paise), source_mode: t.source_mode ?? null, reference_no: t.reference_no ?? null,
      payment_id: t.payment_id ?? null, note: t.note ?? null, recorded_by: t.recorded_by ?? null, created_at: t.created_at }))
    return ok(out)
  })

  /** openWallet: the student's wallet, created on first use inside the caller's batch. */
  async function openWallet(c: Ctx, campusId: string | null, studentId: string): Promise<{ id: string; status: string; create: D1PreparedStatement[] }> {
    const w = await c.db.prepare(`SELECT id, status, balance_paise FROM wallet_accounts WHERE student_id = ?`).bind(studentId).first<WalletRow>()
    if (w) return { id: w.id, status: w.status, create: [c.db.prepare(`UPDATE wallet_accounts SET updated_at = ? WHERE id = ?`).bind(now(), w.id)] }
    const id = crypto.randomUUID()
    return { id, status: 'active', create: [c.db.prepare(`INSERT INTO wallet_accounts (id, institution_id, campus_id, student_id, balance_paise, status, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 'active', ?, ?)`)
      .bind(id, school(c).id, campusId, studentId, now(), now())] }
  }

  r.post('/fees/wallet/topups', 'finance.wallet.manage', async (c) => {
    await requireFresh(c)
    const req = await readJSON<{ student_id?: string; amount_paise?: unknown; source_mode?: string; reference_no?: string; note?: string }>(c.req)
    if (!isUUID(req.student_id)) throw badRequest('student_id must be a uuid')
    const amount = paise(req.amount_paise)
    if (amount <= 0) throw badRequest('amount_paise must be greater than zero')
    const mode = (req.source_mode ?? '').trim().toLowerCase()
    if (!WALLET_SOURCE_MODES.has(mode)) throw badRequest('unsupported source_mode: ' + (req.source_mode ?? ''))
    const reference = (req.reference_no ?? '').trim()
    if ((mode === 'upi' || mode === 'neft' || mode === 'cheque' || mode === 'dd') && reference === '') throw badRequest(`reference_no (UTR or instrument number) is required for ${mode}`)
    const st = await c.db.prepare(`SELECT institution_id, campus_id FROM students WHERE id = ?`).bind(req.student_id).first<{ institution_id: string; campus_id: string | null }>()
    if (!st) throw notFound()
    await requireOpenPeriod(c, today())
    const w = await openWallet(c, st.campus_id, req.student_id)
    if (w.status !== 'active') throw badRequest(`this wallet is ${w.status} and cannot be topped up`)
    const txnId = crypto.randomUUID()
    await c.db.batch([
      ...w.create,
      c.db.prepare(`INSERT INTO wallet_transactions (id, institution_id, campus_id, wallet_id, student_id, kind, delta_paise, source_mode, reference_no, note, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, 'top_up', ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?)`)
        .bind(txnId, school(c).id, st.campus_id, w.id, req.student_id, amount, mode, reference, (req.note ?? '').trim(), c.id.userId, now()),
      syncWallet(c, w.id),
    ])
    const bal = await c.db.prepare(`SELECT balance_paise FROM wallet_accounts WHERE id = ?`).bind(w.id).first<{ balance_paise: number }>()
    return created({ transaction_id: txnId, wallet_id: w.id, balance_paise: p(bal?.balance_paise) })
  })

  r.post('/fees/wallet/adjustments', 'finance.wallet.manage', async (c) => {
    await requireFresh(c)
    const req = await readJSON<{ student_id?: string; delta_paise?: unknown; note?: string }>(c.req)
    if (!isUUID(req.student_id)) throw badRequest('student_id must be a uuid')
    const delta = paise(req.delta_paise, 'delta_paise')
    if (delta === 0) throw badRequest('delta_paise must not be zero')
    const note = (req.note ?? '').trim()
    if (note === '') throw badRequest('note is required: say why the balance is being adjusted')
    const st = await c.db.prepare(`SELECT institution_id, campus_id FROM students WHERE id = ?`).bind(req.student_id).first<{ institution_id: string; campus_id: string | null }>()
    if (!st) throw notFound()
    await requireOpenPeriod(c, today())
    const w = await openWallet(c, st.campus_id, req.student_id)
    const txnId = crypto.randomUUID()
    try {
      await c.db.batch([
        ...w.create,
        c.db.prepare(`INSERT INTO wallet_transactions (id, institution_id, campus_id, wallet_id, student_id, kind, delta_paise, source_mode, note, created_by, created_at)
                      VALUES (?, ?, ?, ?, ?, 'adjustment', ?, 'adjustment', ?, ?, ?)`)
          .bind(txnId, school(c).id, st.campus_id, w.id, req.student_id, delta, note, c.id.userId, now()),
        syncWallet(c, w.id),
        assertInBatch(c, `(SELECT balance_paise FROM wallet_accounts WHERE id = ?) >= 0`, [w.id]),
      ])
    } catch (e) {
      if (isBatchGuardFailure(e)) throw badRequest('insufficient wallet balance for this adjustment')
      throw e
    }
    const bal = await c.db.prepare(`SELECT balance_paise FROM wallet_accounts WHERE id = ?`).bind(w.id).first<{ balance_paise: number }>()
    return created({ transaction_id: txnId, wallet_id: w.id, balance_paise: p(bal?.balance_paise) })
  })

  // ---------------------------------------------------------------- collect
  r.typed('POST /fees/payments', 'finance.payments.write', async (c) => {
    /* No password re-check to collect a fee (owner, 2026-10-05): money coming
       IN at the counter; wallet changes and payroll still ask. */
    const req = await readJSON<{ student_id?: string; amount_paise?: unknown; mode?: string; paid_on?: string; reference_no?: string; bank_name?: string;
      cheque_date?: string; remarks?: string; payer_name?: string; payer_relation?: string; invoice_ids?: string[]; attachment_file_id?: string
      lines?: { invoice_line_id?: unknown; amount_paise?: unknown }[]; receiving_account?: string; offline_id?: string }>(c.req)
    if (!isUUID(req.student_id)) throw badRequest('student_id must be a uuid')
    /* Ticked fee lines with their own amounts (Fees all in one place): the
       receipt amount is their sum, and the money lands on exactly those lines. */
    const picks: LinePick[] = []
    for (const l of req.lines ?? []) {
      if (!isUUID(l.invoice_line_id)) throw badRequest('lines[].invoice_line_id must be a uuid')
      picks.push({ invoice_line_id: l.invoice_line_id as string, amount_paise: paise(l.amount_paise, 'lines[].amount_paise') })
    }
    const amount = picks.length ? picks.reduce((s, x) => s + x.amount_paise, 0) : paise(req.amount_paise)
    if (picks.length && req.amount_paise !== undefined && paise(req.amount_paise) !== amount) throw badRequest('amount_paise must equal the sum of the ticked lines')
    if (amount <= 0) throw badRequest('amount_paise must be greater than zero')
    const mode = req.mode ?? ''
    if (!VALID_MODES.has(mode)) throw badRequest('unsupported payment mode: ' + mode)
    let paidOn = today()
    if (req.paid_on) { if (!isDate(req.paid_on)) throw badRequest('paid_on must be YYYY-MM-DD'); paidOn = req.paid_on }
    if (paidOn > today()) throw badRequest('a receipt cannot be dated in the future')
    let chequeDate: string | null = null
    if (req.cheque_date) { if (!isDate(req.cheque_date)) throw badRequest('cheque_date must be YYYY-MM-DD'); chequeDate = req.cheque_date }
    const reference = (req.reference_no ?? '').trim()
    if ((mode === 'cheque' || mode === 'dd') && reference === '') throw badRequest('reference_no (instrument number) is required for cheque or DD')
    /* A UPI RECEIPT CARRIES ITS UTR (owner, 2026-10-12: "utr is not a
       optional in take fee payment").

       It used to be optional here and on the counter screen, on the reasoning
       that a receipt must never wait on the parent reading a number off their
       phone. What that produced was UPI receipts with nothing to match in the
       bank statement: reconciliation keys on the UTR, so a payment without
       one can only ever be matched by hand, by amount and date, against every
       other payment of the same amount that day.

       So it is required now, exactly as a cheque number is. The rule lives
       here as well as on the screen because the counter is not the only way
       in -- the assistant posts to this same endpoint. */
    if (mode === 'upi' && reference === '') throw badRequest('a UPI payment needs its UTR: it is what the bank statement is matched on')
    await checkUTR(c, mode, reference)
    const account = (req.receiving_account ?? '').trim().slice(0, 120)
    const invoiceIds: string[] = []
    for (const raw of req.invoice_ids ?? []) { if (!isUUID(raw)) throw badRequest('invoice_ids must be uuids'); invoiceIds.push(raw) }

    const st = await c.db.prepare(`SELECT institution_id, campus_id, status FROM students WHERE id = ?`).bind(req.student_id)
      .first<{ institution_id: string; campus_id: string; status: string }>()
    if (!st) throw notFound()
    /* A child who has left can still settle what they owe (owner, 2026-11-21:
       "allow"). Only their pending bills: the over-payment check below caps
       the amount at what is outstanding, so nothing new is charged. */
    await requireOpenPeriod(c, paidOn)
    /* Never more than is owed (2026-10-12): an amount above the dues was taken
       as a receipt and left the account in credit with no one deciding it. */
    {
      const due = (await outstanding(c, req.student_id)).filter((d) => !invoiceIds.length || invoiceIds.includes(d.invoice_id)).reduce((s, d) => s + d.balance_paise, 0)
      if (amount > due) throw new HttpError(409, due > 0 ? `That is more than is owed: the most that can be collected is ₹${rupeesFixed(due)}.` : 'Nothing is owed on this account.', { code: 'over_payment' })
    }

    /* The counter's own copy of the rule above: a cheque waits to clear,
       whatever its date. Two copies of one rule is how the helper was
       fixed and the screen people actually use was not -- the cheque
       still allocated itself and never reached the Cheques register.
       Found by taking one through the counter rather than by reading. */
    const pdc = mode === 'cheque' || mode === 'dd'
    const status = pdc ? 'pending' : 'success'
    // Check the picks now, so a held cheque cannot be saved against lines it could never pay.
    if (picks.length) await allocateLines(c, req.student_id, crypto.randomUUID(), picks)
    /* A file with the comment (owner, 2026-11-20): any type, the clerk's own upload, 2 MB at most. */
    const attachment = await ownAttachment(c, req.attachment_file_id)
    if (attachment) {
      const f = await c.db.prepare(`SELECT size_bytes FROM files WHERE id = ?`).bind(attachment).first<{ size_bytes: number | null }>()
      if ((f?.size_bytes ?? 0) > 2 * 1024 * 1024) throw badRequest('the attached file must be 2 MB or smaller')
    }
    /* A receipt for a payment the family reported (0137): still pending, theirs, and only once. */
    let offlineId: string | null = null
    if (req.offline_id !== undefined) {
      if (!isUUID(req.offline_id)) throw badRequest('offline_id must be a uuid')
      const o = await c.db.prepare(`SELECT status, student_id FROM fee_offline_payments WHERE id = ?`).bind(req.offline_id).first<{ status: string; student_id: string }>()
      if (!o || o.student_id !== req.student_id) throw badRequest("that reported payment is not this student's")
      if (o.status !== 'pending') throw new HttpError(409, 'that reported payment has already been dealt with', { code: 'decided' })
      offlineId = req.offline_id
    }
    const number = await nextNumber(c, 'receipt', paidOn)
    const paymentId = crypto.randomUUID()
    const stmts: D1PreparedStatement[] = [
      ...number.stmts,
      c.db.prepare(`INSERT INTO payments (id, institution_id, campus_id, student_id, receipt_no, receipt_seq, receipt_fy, amount_paise, allocated_paise, mode, paid_on,
                      reference_no, bank_name, cheque_date, status, collected_by, remarks, payer_name, payer_relation, created_at, attachment_file_id, txn_id, receiving_account, line_plan)
                    VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, 0, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?, NULLIF(?, ''), ?)`)
        .bind(paymentId, st.institution_id, st.campus_id, req.student_id, number.text, number.seq, number.fy, amount, mode, paidOn,
          reference, req.bank_name ?? '', chequeDate, status, c.id.userId, req.remarks ?? '', (req.payer_name ?? '').trim(), (req.payer_relation ?? '').trim(), now(), attachment,
          txnId(paymentId), account, picks.length ? JSON.stringify(picks) : null),
    ]
    let allocated: Allocation[] = []
    let unallocated = amount
    if (!pdc && picks.length) {
      const a = await allocateLines(c, req.student_id, paymentId, picks)
      allocated = a.allocated; unallocated = amount - a.total; stmts.push(...a.stmts)
    } else if (!pdc) {
      const a = await allocate(c, req.student_id, paymentId, amount, invoiceIds)
      allocated = a.allocated; unallocated = a.unallocated; stmts.push(...a.stmts)
    }
    if (offlineId) stmts.push(c.db.prepare(`UPDATE fee_offline_payments SET status = 'receipted', payment_id = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'`)
      .bind(paymentId, c.id.userId, now(), offlineId))
    if (mode === 'wallet') {
      stmts.push(...await walletDebitStmts(c, st.campus_id, req.student_id, amount, number.text, 'Fee receipt ' + number.text, paymentId, null))
    }
    const amountText = '₹' + rupeesFixed(amount)
    const body = pdc ? `${amountText} taken by ${mode}, receipt ${number.text}. It counts once it clears.` : `${amountText} received, receipt ${number.text}.`
    for (const u of await householdUserIds(c, req.student_id)) {
      stmts.push(notifyStmt(c, u, req.student_id, 'fee_receipt', 'Fee received', body, `/go/fee_receipts?tab=receipts&receipt=${paymentId}`, 'payment', paymentId))
    }
    try { await c.db.batch(stmts) } catch (e) {
      if (isBatchGuardFailure(e)) throw new HttpError(409, 'another receipt was issued at the same moment; try again')
      throw e
    }
    return reply({
      payment_id: paymentId, receipt_no: number.text, amount_paise: amount, allocated, unallocated_paise: unallocated, cleared: !pdc,
      receipt_url: '/api/v1/fees/receipts/' + paymentId,
    }, 201)
  })

  // ---------------------------------------------------------------- receipt
  r.typed('GET /fees/receipts/{id}', 'finance.payments.read', async (c): Promise<FeeReceipt> => {
    const paymentId = uuidParam(c.params.id)
    const row = await c.db.prepare(`
      SELECT COALESCE(p.receipt_no, '-') AS receipt_no, p.amount_paise, p.mode, p.status, p.paid_on, p.reference_no,
             p.txn_id, p.receiving_account, p.bank_name, p.cheque_date, p.payer_name,
             ${nameSQL('st')} AS student_name, st.admission_no, i.name AS institution, ${CLASS_SQL('st')} AS class_name, ${SECTION_SQL('st')} AS section_name,
             u.full_name AS collected_by
        FROM payments p JOIN students st ON st.id = p.student_id JOIN institutions i ON i.id = p.institution_id
        LEFT JOIN users u ON u.id = p.collected_by WHERE p.id = ?`).bind(paymentId).first<Record<string, unknown>>()
    if (!row) throw notFound()
    /* Each fee and instalment the receipt paid (0136 line rows); a payment
       with none (pending cheque) falls back to its bills. */
    let lines = await c.db.prepare(`
      SELECT i.invoice_no, sum(x.amount_paise) AS amount_paise,
             COALESCE(fh.name, 'Late fee / other') || CASE WHEN i.instalment_no IS NOT NULL THEN ' (Instalment ' || i.instalment_no || ')' ELSE '' END AS particulars
        FROM payment_line_allocations x JOIN invoices i ON i.id = x.invoice_id LEFT JOIN fee_heads fh ON fh.id = x.fee_head_id
       WHERE x.payment_id = ? GROUP BY i.id, x.fee_head_id ORDER BY min(x.rowid)`).bind(paymentId).all<Record<string, unknown>>()
    if (!lines.results.length) lines = await c.db.prepare(`
      SELECT i.invoice_no, pa.amount_paise,
             COALESCE((SELECT REPLACE(group_concat(DISTINCT fh.name), ',', ', ') FROM invoice_lines il JOIN fee_heads fh ON fh.id = il.fee_head_id WHERE il.invoice_id = i.id), 'Fee') AS particulars
        FROM payment_allocations pa JOIN invoices i ON i.id = pa.invoice_id WHERE pa.payment_id = ?`).bind(paymentId).all<Record<string, unknown>>()
    const amount = p(row.amount_paise)
    const s = (v: unknown) => String(v ?? '')
    const n = (v: unknown) => (v === null || v === undefined ? null : String(v))
    return {
      receipt_no: s(row.receipt_no), amount_paise: amount, amount_words: rupeesInWords(amount), mode: s(row.mode), status: s(row.status), paid_on: s(row.paid_on),
      reference_no: n(row.reference_no), student_name: s(row.student_name), admission_no: s(row.admission_no), institution: s(row.institution),
      class_name: n(row.class_name), section_name: n(row.section_name), collected_by: n(row.collected_by),
      financial_year: financialYear(String(row.paid_on)),
      lines: lines.results.map((l) => ({ invoice_no: s(l.invoice_no), amount_paise: p(l.amount_paise), particulars: s(l.particulars) })),
      txn_id: n(row.txn_id), receiving_account: n(row.receiving_account), bank_name: n(row.bank_name), cheque_date: n(row.cheque_date), payer_name: n(row.payer_name),
    }
  })

  /* THE COUNTER'S RECEIPT AS A FILE TOO.

     The counter has printed receipts since the fee module shipped and could
     never save one: an office asked for a copy to email a parent, or to file
     against a scholarship form, had to print to paper or fight the browser's
     Save as PDF. The family's side now downloads a real PDF, and there is no
     reason the people who took the money should have less.

     The same builder and the same look as the family's copy, with the one
     thing the counter's version carries and theirs does not: who collected
     it. A receipt that cannot say which hand took the cash is no use in a
     reconciliation. */
  r.get('/fees/receipts/{id}/pdf', 'finance.payments.read', async (c) => {
    const paymentId = uuidParam(c.params.id)
    const row = await c.db.prepare(`
      SELECT COALESCE(p.receipt_no, '-') AS receipt_no, p.amount_paise, p.mode, p.status, p.paid_on, p.reference_no,
             ${nameSQL('st')} AS student_name, st.admission_no, ${CLASS_SQL('st')} AS class_name, ${SECTION_SQL('st')} AS section_name,
             u.full_name AS collected_by
        FROM payments p JOIN students st ON st.id = p.student_id
        LEFT JOIN users u ON u.id = p.collected_by WHERE p.id = ?`).bind(paymentId).first<Record<string, unknown>>()
    if (!row) throw notFound()
    const lines = (await c.db.prepare(`
      SELECT i.invoice_no, pa.amount_paise,
             COALESCE((SELECT REPLACE(group_concat(DISTINCT fh.name), ',', ', ') FROM invoice_lines il JOIN fee_heads fh ON fh.id = il.fee_head_id WHERE il.invoice_id = i.id), 'Fee') AS particulars
        FROM payment_allocations pa JOIN invoices i ON i.id = pa.invoice_id WHERE pa.payment_id = ?`)
      .bind(paymentId).all<Record<string, unknown>>()).results

    const s = (v: unknown) => String(v ?? '')
    const amount = p(row.amount_paise)
    const paidOn = s(row.paid_on).slice(0, 10)
    const facts = await schoolFacts(c.db, c.id.institution!)
    const logo = await logoBytes(c.env, c.db, facts.logoKey)
    const pending = s(row.status) !== 'success'
    const pdf = await SchoolPDF.create(facts, {
      title: 'Fee receipt',
      subtitle: `${s(row.student_name)} · ${financialYear(paidOn)}`,
      docNo: s(row.receipt_no),
      date: paidOn,
      logo: logo ?? undefined,
      /* A cheque that has not cleared is not a receipt. The counter may still
         need the paper, so it is drawn and stamped rather than refused. */
      watermark: pending ? s(row.status).toUpperCase() : undefined,
    })

    const where = [row.class_name, row.section_name].filter(Boolean).map(s).join(' ')
    const about: [string, string][] = [['Received from', s(row.student_name)], ['Admission no', s(row.admission_no)]]
    if (where) about.push(['Class', where])
    about.push(['Paid on', paidOn], ['Mode', s(row.mode) || '-'])
    if (row.reference_no) about.push(['Reference', s(row.reference_no)])
    if (row.collected_by) about.push(['Collected by', s(row.collected_by)])
    pdf.facts(about)

    pdf.table(
      [{ label: 'Particulars', width: 4 }, { label: 'Invoice', width: 2 }, { label: 'Amount', width: 2, align: 'right' }],
      lines.length
        ? lines.map((l) => [s(l.particulars), s(l.invoice_no), docINR(p(l.amount_paise), true)])
        : [['Fee', '-', docINR(amount, true)]],
    )
    pdf.total('Total received', docINR(amount, true), true)
    /* rupeesInWords already ends in "Rupees Only"; prefixing it printed
       "Rupees One Hundred Eighty Eight Rupees Only". */
    pdf.paragraph(`${rupeesInWords(amount)}.`)
    pdf.paragraph('This is a computer-generated receipt and needs no signature.')

    const bytes = await pdf.save()
    const name = `receipt-${s(row.receipt_no).replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${name}"`,
        'cache-control': 'private, no-store',
      },
    })
  })

  // ---------------------------------------------------------------- cheques
  r.post('/fees/payments/{id}/clear', 'finance.payments.write', async (c) => {
    const paymentId = uuidParam(c.params.id)
    const pay = await c.db.prepare(`SELECT student_id, amount_paise, line_plan FROM payments WHERE id = ? AND status = 'pending'`).bind(paymentId).first<{ student_id: string; amount_paise: number; line_plan: string | null }>()
    if (!pay) throw badRequest('no pending payment with that id')
    /* A cheque taken against ticked fee lines lands on those lines when it
       clears; if they were paid some other way meanwhile, oldest dues first. */
    let planned: D1PreparedStatement[] | null = null
    if (pay.line_plan) {
      try { planned = (await allocateLines(c, pay.student_id, paymentId, JSON.parse(pay.line_plan) as LinePick[])).stmts } catch { planned = null }
    }
    const stmtsA = planned ?? (await allocate(c, pay.student_id, paymentId, p(pay.amount_paise), [])).stmts
    await c.db.batch([c.db.prepare(`UPDATE payments SET status = 'success' WHERE id = ?`).bind(paymentId), ...stmtsA])
    return ok({ id: paymentId, status: 'success' })
  })

  r.post('/fees/payments/{id}/bounce', 'finance.payments.write', async (c) => {
    const paymentId = uuidParam(c.params.id)
    let reqFine = 0
    // The body is optional (Go: r.ContentLength > 0), so an empty one is not a 400.
    const raw = (await c.req.text()).trim()
    if (raw !== '') {
      let body: { fine_paise?: unknown }
      try { body = JSON.parse(raw) } catch { throw badRequest('malformed JSON body') }
      reqFine = paise(body.fine_paise, 'fine_paise')
    }
    const pay = await c.db.prepare(`SELECT student_id, paid_on FROM payments WHERE id = ?`).bind(paymentId).first<{ student_id: string; paid_on: string }>()
    if (!pay) throw notFound()
    await requireOpenPeriod(c, pay.paid_on)
    let fine = reqFine
    if (fine <= 0) {
      const v = await c.db.prepare(`SELECT json_extract(config, '$.cheque_bounce_fine_paise') AS v FROM module_settings WHERE module = 'finance'`).first<{ v: unknown }>()
      const n = v?.v === null || v?.v === undefined ? NaN : Number(v.v)
      if (Number.isSafeInteger(n)) fine = n
    }
    const allocs = await c.db.prepare(`SELECT invoice_id FROM payment_allocations WHERE payment_id = ?`).bind(paymentId).all<{ invoice_id: string }>()
    const stmts: D1PreparedStatement[] = [
      c.db.prepare(`DELETE FROM payment_allocations WHERE payment_id = ?`).bind(paymentId),
      c.db.prepare(`UPDATE payments SET status = 'bounced' WHERE id = ?`).bind(paymentId),
    ]
    for (const a of allocs.results) stmts.push(...syncInvoice(c, a.invoice_id))
    stmts.push(syncPayment(c, paymentId))
    if (fine > 0) {
      stmts.push(c.db.prepare(`UPDATE invoices SET fine_paise = fine_paise + ?2, net_paise = gross_paise - discount_paise + fine_paise + ?2, updated_at = ?3
         WHERE id = (SELECT id FROM invoices WHERE student_id = ?1 AND status IN ('unpaid','partial','overdue') ORDER BY COALESCE(due_on, issued_on) LIMIT 1)`)
        .bind(pay.student_id, fine, now()))
    }
    await c.db.batch(stmts)
    return ok({ id: paymentId, status: 'bounced', fine_paise: reqFine })
  })

  r.get('/fees/pdc', 'finance.payments.read', async (c) => {
    const rows = await c.db.prepare(`
      SELECT p.id AS payment_id, p.receipt_no, ${nameSQL('st')} AS student_name, st.admission_no, p.amount_paise, p.bank_name, p.reference_no AS instrument_no,
             p.cheque_date, (p.cheque_date IS NOT NULL AND p.cheque_date <= ?) AS due_today
        FROM payments p JOIN students st ON st.id = p.student_id
       WHERE p.status = 'pending' AND p.mode IN ('cheque','dd') ORDER BY p.cheque_date IS NULL, p.cheque_date`).bind(today()).all<Record<string, unknown>>()
    return ok(items(rows.results.map((v) => omitNulls({ payment_id: v.payment_id, receipt_no: v.receipt_no, student_name: v.student_name, admission_no: v.admission_no,
      amount_paise: p(v.amount_paise), bank_name: v.bank_name, instrument_no: v.instrument_no, cheque_date: v.cheque_date, due_today: bool(v.due_today) }))))
  })

  // ---------------------------------------------------------------- defaulters
  r.get('/fees/defaulters', 'finance.invoices.read', async (c) => {
    const all = c.url.searchParams.get('all') === '1'
    const t = today()
    const rows = await c.db.prepare(`
      SELECT st.id AS student_id, st.admission_no, ${nameSQL('st')} AS full_name, ${CLASS_SQL('st')} AS class_name, ${SECTION_SQL('st')} AS section_name,
             st.status AS student_status, st.exit_date,
             (SELECT gg.full_name FROM student_guardians sg JOIN guardians gg ON gg.id = sg.guardian_id WHERE sg.student_id = st.id ORDER BY sg.is_primary DESC LIMIT 1) AS guardian_name,
             (SELECT gg.phone FROM student_guardians sg JOIN guardians gg ON gg.id = sg.guardian_id WHERE sg.student_id = st.id ORDER BY sg.is_primary DESC LIMIT 1) AS phone,
             sum(i.net_paise - i.paid_paise) AS balance_paise, min(i.due_on) AS oldest_due, substr(st.last_fee_reminder_at, 1, 16) AS last_reminded,
             COALESCE(MAX(0, CAST(julianday(?1) - julianday(min(i.due_on)) AS INTEGER)), 0) AS days_overdue,
             (SELECT group_concat(DISTINCT fh.name) FROM invoices i2 JOIN invoice_lines il ON il.invoice_id = i2.id JOIN fee_heads fh ON fh.id = il.fee_head_id
               WHERE i2.student_id = st.id AND i2.status IN ('unpaid','partial','overdue') AND i2.net_paise > i2.paid_paise) AS fees
        FROM invoices i JOIN students st ON st.id = i.student_id
       WHERE i.status IN ('unpaid','partial','overdue') AND (?2 OR (i.due_on IS NOT NULL AND i.due_on < ?1))
       GROUP BY st.id HAVING sum(i.net_paise - i.paid_paise) > 0
       ORDER BY sum(i.net_paise - i.paid_paise) DESC LIMIT 500`).bind(t, all ? 1 : 0).all<Record<string, unknown>>()
    return ok(items(rows.results.map((v) => {
      const d = p(v.days_overdue)
      const bucket = d > 90 ? '90+' : d > 60 ? '61-90' : d > 30 ? '31-60' : '0-30'
      return omitNulls({ student_id: v.student_id, admission_no: v.admission_no, full_name: v.full_name, class_name: v.class_name, section_name: v.section_name,
        guardian_name: v.guardian_name, phone: v.phone, balance_paise: p(v.balance_paise), oldest_due: v.oldest_due, last_reminded: v.last_reminded, days_overdue: d, bucket,
        fees: v.fees ? String(v.fees).split(',').map((x) => x.trim()).filter(Boolean) : [],
        // A child who has left keeps their dues on this list, marked as left (owner, 2026-11-21).
        left: v.student_status !== 'active' && v.student_status !== 'suspended' ? true : undefined,
        exit_date: v.student_status !== 'active' && v.student_status !== 'suspended' ? (v.exit_date ?? undefined) : undefined })
    })))
  })
}

/* ---------------------------------------------------------------------- UPI (internal/fees/upi.go) */

const clipRunes = (s: string, n: number): string => { const r = [...s]; return r.length <= n ? s : r.slice(0, n).join('').trim() }
function percentEncode(s: string): string {
  const bytes = new TextEncoder().encode(s); let out = ''
  for (const b of bytes) {
    const ch = String.fromCharCode(b)
    if (/[A-Za-z0-9\-._~]/.test(ch) && b < 128) out += ch
    else out += '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}
const upiRupees = (paiseAmt: number): string => rupeesFixed(paiseAmt)
function upiRef(s: string): string {
  let out = ''
  for (const ch of s.trim()) { if (/[A-Za-z0-9-]/.test(ch)) out += ch; else if (ch === ' ' || ch === '/' || ch === '_') out += '-' }
  return clipRunes(out, 35)
}
export function upiNote(s: string): string {
  s = s.replace(/[!"#$%&'()*+,:;<=>?@[\\\]^_`{|}~]/g, '')
  s = s.split(/\s+/).filter(Boolean).join(' ')
  return clipRunes(s, 50)
}
interface UpiPayment { vpa: string; payee: string; amount: number; note: string; mc: string; ref: string }
export function upiIntent(pm: UpiPayment): string {
  let s = 'upi://pay?pa=' + pm.vpa + '&pn=' + percentEncode(clipRunes(pm.payee.trim(), 99))
  const mc = pm.mc.trim()
  if (mc) { s += '&mc=' + percentEncode(mc); const ref = upiRef(pm.ref); if (ref) s += '&tr=' + ref }
  s += '&am=' + upiRupees(pm.amount) + '&cu=INR'
  const n = clipRunes(pm.note.trim(), 50)
  if (n) s += '&tn=' + percentEncode(n)
  return s
}
const UPI_APPS = [
  ['gpay', 'Google Pay', 'com.google.android.apps.nbu.paisa.user', 'tez://upi/pay'],
  ['phonepe', 'PhonePe', 'com.phonepe.app', 'phonepe://pay'],
  ['paytm', 'Paytm', 'net.one97.paytm', 'paytmmp://pay'],
  ['bhim', 'BHIM', 'in.org.npci.upiapp', 'bhim://pay'],
]
export function upiAppLinks(intent: string): Record<string, string>[] {
  const query = intent.replace(/^upi:\/\/pay\?/, '')
  const out = UPI_APPS.map(([key, label, pkg, scheme]) => ({ key, label,
    android: `intent://pay?${query}#Intent;scheme=upi;action=android.intent.action.VIEW;package=${pkg};end`, ios: `${scheme}?${query}` }))
  out.push({ key: 'other', label: 'Another UPI app' } as { key: string; label: string; android: string; ios: string })
  return out
}
