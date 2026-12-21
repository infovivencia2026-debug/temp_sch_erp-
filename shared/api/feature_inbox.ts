/* Inbox (communication.inbox): a member of staff's own school email address.
   Every route reads and writes only the signed-in person's mailbox; none takes
   a user id. Routes: worker/src/routes/comms/inbox.ts. Mail arrives through
   worker/src/services/mail.ts (receiveMail). */
import type { Ok } from './contract'

export type MailFolder = 'inbox' | 'sent' | 'trash' | 'drafts' | 'archive' | 'spam' | 'scheduled'
/** A list view: a folder, or every folder's starred, important or snoozed mail. */
export type MailView = MailFolder | 'starred' | 'important' | 'snoozed'

export interface MailPerson { name: string; address: string }

/** One line of a folder. */
export interface MailSummary {
  id: string
  folder: MailFolder
  from: MailPerson
  to: MailPerson[]
  subject: string
  snippet: string
  received_at: string
  read: boolean
  starred: boolean
  has_attachments: boolean
  important: boolean
  /** Label ids on this message. */
  labels: string[]
  /** Messages in this conversation in the same view (grouped lists only; 1 otherwise). */
  thread_count: number
  snoozed_until: string | null
  scheduled_at: string | null
}

export interface MailAttachmentInfo { id: string; filename: string; content_type: string; size_bytes: number }

/** A message opened. `html` is the sender's HTML as received: show it only in a sandboxed frame. */
export interface MailMessage extends MailSummary {
  cc: MailPerson[]
  text: string
  html: string | null
  message_id: string | null
  attachments: MailAttachmentInfo[]
  /** The rest of the conversation, oldest first, this message included. */
  thread: MailMessageBrief[]
  muted: boolean
  /** The extra address (e.g. info@) it came in on; null = the person's own. */
  delivered_to: string | null
  /** A draft or a scheduled mail: what to put back in the editor. */
  draft: MailDraft | null
  send_error: string | null
}

export interface MailMessageBrief { id: string; folder: MailFolder; from: MailPerson; to: MailPerson[]; received_at: string; text: string; html: string | null; attachments: MailAttachmentInfo[] }

export interface MailDraft {
  to: string[]; cc: string[]; bcc?: string[]; subject: string; text: string; html: string | null
  reply_to_id: string | null; forward_of: string | null; from: string | null
}

export interface MailLabel { id: string; name: string; count: number }

export interface MailSettings {
  signature: string
  vacation_on: boolean
  /** YYYY-MM-DD, school time; null = no limit. */
  vacation_from: string | null
  vacation_to: string | null
  vacation_subject: string
  vacation_text: string
  /** Read only. The school's designed signature, when it has one. */
  card?: MailSigCard | null
  /** Read only. What is used while signature is blank: name, job title, school, phone, mail. '' without a card. */
  signature_default?: string
}

/** A school's designed mail signature (kept in mail_settings under 'sig:card').
    banner: version of the picture at /<country>/<slug>/mail-banner. */
export interface MailSigCard {
  banner?: string; banner_alt?: string; website?: string; phone?: string
  facebook?: string; instagram?: string; youtube?: string
}

/** A signature the person may put in a mail: their own ('mine') or a school-wide one. */
export type MailSignatureKey = 'mine' | 'school' | 'principal' | 'director'
/** text has {principal_name}, {my_name} and {my_email} filled in; raw is as saved (for editing). */
export interface MailSignature { key: MailSignatureKey; label: string; text: string; raw: string; editable: boolean }

export interface MailFilter {
  id: string; from_has: string; subject_has: string; label_id: string | null
  archive: boolean; star: boolean; important: boolean
}

export type MailBulkAction = 'read' | 'unread' | 'star' | 'unstar' | 'important' | 'unimportant'
  | 'archive' | 'inbox' | 'trash' | 'restore' | 'spam' | 'not_spam'

export interface MailboxInfo {
  /** The person's address, or null when the office has not given them one. */
  address: string | null
  /** active | disabled; null with no address. */
  status: 'active' | 'disabled' | null
  unread: number
  /** Unread in the inbox per address, when the inbox has extra addresses. */
  unread_by?: Record<string, number>
  /** The address that got the newest inbox mail, so Mail opens where the mail is. */
  latest?: string | null
  /** Extra addresses delivered to this same inbox (e.g. info@), shown as a switch in Mail. */
  aliases?: string[]
}

export interface MailPage {
  items: MailSummary[]
  total: number
  limit: number
  offset: number
}

export interface MailSendInput {
  to: string[]
  cc?: string[]
  /** Hidden recipients. */
  bcc?: string[]
  subject: string
  text: string
  /** The message being answered, from this mailbox. */
  reply_to_id?: string
  /** Send as one of the inbox's extra addresses instead of the person's own. */
  from?: string
  /** Files to send with it, base64. At most 10, 15 MB together. */
  attachments?: { filename: string; content_type: string; data: string }[]
  /** The same message with formatting (bold, italic, links). */
  html?: string
  /** Forwarding this message: its files go along. */
  forward_of?: string
  /** The draft this was written in: removed once sent or scheduled. */
  draft_id?: string
  /** Send later: an ISO time in the future. The mail waits in Scheduled. */
  send_at?: string
}

/** The person's own mailbox on the school's mail server. The password is never sent back. */
export interface MailConnection {
  /** The school has set its mail server (Communication > Mail addresses). */
  server_ready: boolean
  /** The address the person signs in with: their school address. */
  address: string | null
  connected: boolean
  connected_at: string | null
  import: MailImportStatus
}

export interface MailImportStatus {
  state: 'none' | 'queued' | 'running' | 'done' | 'failed'
  /** Messages gone through so far in this run (copied or already here). */
  done: number
  total: number
  error: string | null
  updated_at: string | null
}

export interface InboxApi {
  'GET /comms/mail/box': { res: MailboxInfo }
  /** q understands from: to: subject: has:attachment is:unread is:starred before:YYYY-MM-DD after:YYYY-MM-DD label:name. */
  'GET /comms/mail': { query: { folder?: MailView; box?: string; q?: string; starred?: boolean; label?: string; threads?: boolean; limit?: number; offset?: number }; res: MailPage }
  'GET /comms/mail/{id}': { res: MailMessage }
  'PATCH /comms/mail/{id}': { body: { read?: boolean; starred?: boolean; important?: boolean; snoozed_until?: string | null; label_ids?: string[]; muted?: boolean }; res: Ok }
  /** One action on many messages; threads=true takes each one's whole conversation in that folder. */
  'POST /comms/mail/bulk': { body: { ids: string[]; action: MailBulkAction; threads?: boolean }; res: { changed: string[] } }
  'POST /comms/mail/read-all': { body: { folder?: MailView; box?: string }; res: { changed: number } }
  /** Saves a draft (new when no id). */
  'POST /comms/mail/drafts': { body: MailDraft & { id?: string }; res: { id: string } }
  'DELETE /comms/mail/drafts/{id}': { res: Ok }
  /** A scheduled mail back to Drafts. */
  'POST /comms/mail/{id}/unschedule': { res: Ok }
  'GET /comms/mail/{id}/original': { res: { headers: string } }
  'GET /comms/mail/contacts': { query: { q?: string }; res: { items: MailPerson[] } }
  'GET /comms/mail/labels': { res: { items: MailLabel[] } }
  'POST /comms/mail/labels': { body: { name: string }; res: MailLabel }
  'DELETE /comms/mail/labels/{id}': { res: Ok }
  'GET /comms/mail/settings': { res: MailSettings }
  'PUT /comms/mail/settings': { body: MailSettings; res: MailSettings }
  /** Own signature plus the school-wide ones the caller's roles allow. */
  'GET /comms/mail/signatures': { res: { items: MailSignature[] } }
  /** Saves a school-wide signature (school, principal, director). */
  'PUT /comms/mail/signatures/{key}': { body: { text: string }; res: MailSignature }
  'GET /comms/mail/filters': { res: { items: MailFilter[] } }
  'POST /comms/mail/filters': { body: Omit<MailFilter, 'id'>; res: MailFilter }
  'DELETE /comms/mail/filters/{id}': { res: Ok }
  'GET /comms/mail/blocked': { res: { items: string[] } }
  'POST /comms/mail/blocked': { body: { address: string; blocked: boolean }; res: Ok }
  'POST /comms/mail/{id}/trash': { res: Ok }
  'POST /comms/mail/{id}/restore': { res: Ok }
  'DELETE /comms/mail/{id}': { res: Ok }
  'POST /comms/mail/send': { body: MailSendInput; res: { id: string } }
  'GET /comms/mail/connection': { res: MailConnection }
  /** Signs in to the mail server with this password (or the saved one) and out again. Saves nothing. */
  'POST /comms/mail/connection/test': { body: { password?: string }; res: Ok }
  /** Signs in with the password, then keeps it sealed. */
  'PUT /comms/mail/connection': { body: { password: string }; res: MailConnection }
  /** Forgets the password. Mail already copied stays. */
  'DELETE /comms/mail/connection': { res: Ok }
  /** Copies old mail from the server: Inbox and Sent. Carries on from where the last copy stopped. */
  'POST /comms/mail/connection/import': { res: MailConnection }
}
