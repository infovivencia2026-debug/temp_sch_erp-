/* The API contract between web/ and worker/. Types only.

   `Api` maps "METHOD /path" (the path as the Worker registers it, under
   /api/v1, with {placeholders}) to what goes in and comes out. The Worker
   registers these with `r.typed(...)` (worker/src/router.ts) and the web
   calls them with `api.call(...)` (web/src/lib/api.ts), so both are compiled
   against the same shape. Routes not listed here still work through r.get /
   api.get; scripts/check-api-contract.mjs lists them. */
export * from './contract'
export * from './session'
export * from './catalog'
export * from './students'
export * from './attendance'
export * from './timetable'
export * from './fees'
export * from './exams'
export * from './staff'
export * from './notifications'
export * from './messages'
export * from './dashboards'
export * from './bootstrap'

import type { SessionApi } from './session'
import type { CatalogApi } from './catalog'
import type { StudentsApi } from './students'
import type { AttendanceApi } from './attendance'
import type { TimetableApi } from './timetable'
import type { FeesApi } from './fees'
import type { ExamsApi } from './exams'
import type { StaffApi } from './staff'
import type { NotificationsApi } from './notifications'
import type { MessagesApi } from './messages'
import type { DashboardsApi } from './dashboards'
import type { BootstrapApi } from './bootstrap'
import type { ClassStatusApi } from './feature_class_status' // feature:communication.class_status
import type { HelpdeskApi } from './feature_helpdesk' // feature:help.helpdesk
import type { YearEndPayoutApi } from './feature_year_end_payout' // feature:payroll.year_end_payout
import type { SubjectOverviewApi } from './feature_subject_overview' // feature:academics.subject_overview
import type { SubjectMeetingsApi } from './feature_subject_meetings' // feature:academics.subject_meetings
import type { InboxApi } from './feature_inbox' // feature:communication.inbox
import type { MailAddressesApi } from './feature_mail_addresses' // feature:communication.mail_addresses
import type { ParentConcernsApi } from './feature_parent_concerns' // feature:communication.parent_concerns
import type { ConcernsFromParentsApi } from './feature_concerns_from_parents' // feature:communication.concerns_from_parents
import type { SchoolActivityApi } from './feature_school_activity' // feature:activity.school_activity
import type { WebsiteFormsApi } from './feature_website_forms' // feature:communication.website_forms
import type { YajurConnectApi } from './feature_yajur_connect' // feature:communication.yajur_connect
import type { GalleryAlbumsApi } from './feature_gallery_albums' // feature:communication.gallery_albums
import type { AlbumsApi } from './feature_albums' // feature:school_life.albums
import type { SmsApi } from './feature_sms' // feature:communication.sms

export interface Api extends SessionApi, CatalogApi, StudentsApi, AttendanceApi, TimetableApi, FeesApi, ExamsApi,
  StaffApi, NotificationsApi, MessagesApi, DashboardsApi, BootstrapApi, ClassStatusApi, HelpdeskApi, YearEndPayoutApi, SubjectOverviewApi, SubjectMeetingsApi, InboxApi, MailAddressesApi, ParentConcernsApi, ConcernsFromParentsApi, SchoolActivityApi, WebsiteFormsApi, YajurConnectApi, GalleryAlbumsApi, AlbumsApi, SmsApi {}
