/* SMS (communication.sms): one screen to send any approved SMS template to
   the parents of the whole school, chosen classes, sections or students,
   today's absentees, children with fees due, staff or typed numbers; then
   see what was sent and the wallet. The server resolves every phone number
   itself: the screen only names people and the values to fill in. */

export interface SmsTemplate { code: string; name: string; group: string; body: string }
export interface SmsStudent { id: string; name: string; cls: string; section: string; gender: string; bus: boolean
  /** Relations with a mobile number on file ('father', 'mother', ...); the first is the main contact. */
  contacts: string[] }
export interface SmsDue { student_id: string; amount: number; due_on: string; bills: number; fee_name: string }
export interface SmsStaff { id: string; name: string; group: string; has_phone: boolean }

export interface SmsSetup {
  templates: SmsTemplate[]
  students: SmsStudent[]
  absent_today: string[]
  dues: SmsDue[]
  staff: SmsStaff[]
  today: string
  school_name: string
  sms_on: boolean
  /** Allowlist mode: only these numbers really receive SMS. Empty when everyone does. */
  test_numbers: string[]
  rate_rs: number
}

export interface SmsTarget {
  /** One of these names the person. */
  student_id?: string
  staff_id?: string
  phone?: string
  /** Values for this person; merged over the shared ones. */
  vars?: Record<string, string>
}
export interface SmsSendBody {
  template_code: string
  /** main | father | mother, for students. */
  contacts: string[]
  vars: Record<string, string>
  targets: SmsTarget[]
}
export interface SmsSendResult { job: string; queued: number; held: number; no_number: number; duplicates: number }

export interface SmsJob { job: string; at: string; template_code: string; name: string; from: string; people: number; sent: number; failed: number; waiting: number; cost_rs: number }
export interface SmsJobRow { to: string; name: string; text: string; status: string; error: string | null }
/** What this school sent by SMS this calendar month (IST), counted here; MSG91 gives no wallet API. */
export interface SmsBalance { month_sms: number; month_credits: number; month_rs: number; rate_rs: number }

export interface SmsApi {
  'GET /comms/sms/setup': { res: SmsSetup }
  'POST /comms/sms/send': { body: SmsSendBody; res: SmsSendResult }
  'GET /comms/sms/sent': { res: { items: SmsJob[] } }
  'GET /comms/sms/sent/{job}': { res: { items: SmsJobRow[] } }
  'GET /comms/sms/balance': { res: SmsBalance }
}
