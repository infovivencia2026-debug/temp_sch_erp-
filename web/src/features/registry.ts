import { screen } from '@/lib/screen'
import { type ComponentType, type LazyExoticComponent } from 'react'
import { financeKeys } from './finance/keys'
import { boardMemberKeys } from './board/keys'
import { facultyCommsKeys } from './faculty/keys'
import { channelSetupKeys } from './communication/channel-setup-keys'
import { hrLifecycleKeys } from './hr/lifecycle-keys'
import { staffTasksKeys } from './hr/tasks-keys'
import { readinessKeys } from './principal/readiness-keys'
import { parentKeys } from './portal/parent-keys'
import { familyKeys } from './portal/family-keys'
import { adminAcademicsKeys } from './academics/admin-keys'
import { learningKeys } from './portal/learning-keys'
import { platformKeys } from './super_admin/platform-keys'
import { teachingKeys } from './faculty/teaching-keys'
import { boardKeys } from './exams/board-keys'
import { messagingKeys } from './super_admin/messaging-keys'
import { rollupKeys } from './analytics/rollup-keys'
import { statutoryKeys } from './compliance/statutory-keys'
import { tallyKeys } from './finance/tally-keys'
import { periodCloseKeys } from './finance/period-close-keys'
import { timetableOpsKeys } from './academics/timetable-ops-keys'
import { hodKeys } from './hod/keys'
import { adminOpsKeys } from './operations/admin-ops-keys'
import { hrGrowthKeys } from './hr/growth-keys'
import { commsKeys } from './communication/comms-keys'
import { studentLifeKeys } from './learning/student-life-keys'
import { classroomKeys } from './faculty/classroom-keys'
import { admissionsGrowthKeys } from './admissions/growth-keys'
import { mdmKeys } from './operations/mdm-keys'
import { masterTimetableKeys } from './academics/master-timetable-keys'
import { connectorsKeys } from './super_admin/connectors-keys'
import { whatsappKeys } from './super_admin/whatsapp-keys'
import { smsGatewayKeys } from './communication/sms-gateway-keys'
import { integrationsKeys } from './super_admin/integrations-keys'
import { messageRulesKeys } from './communication/message-rules-keys'
import { reportBuilderKeys } from './analytics/report-builder-keys'
import { digitalLibraryKeys } from './operations/digital-library-keys'
import { liveTrackingKeys } from './operations/live-tracking-keys'
import { geofenceKeys } from './operations/geofence-keys'
import { safetyKeys } from './operations/safety-keys'
import { childBusKeys } from './portal/child-bus-keys'
import { transportPrefsKeys } from './portal/transport-prefs-keys'
import { trackerKeys } from './super_admin/tracker-keys'
import { libraryYearKeys } from './operations/library-year-keys'
import { welfareKeys } from './welfare/welfare-keys'
import { attendanceDevicesKeys } from './hr/attendance-devices-keys'
import { signalsKeys } from './super_admin/signals-keys'
import { examControllerKeys } from './exams/exam-controller-keys'
import { itAdminKeys } from './super_admin/it-admin-keys'
import { operationsKeys } from './operations/operations-keys'
import { driverKeys } from './operations/driver-keys'
import { transportDeskKeys } from './operations/transport-desk-keys'

/**
 * Maps a catalog feature key to the component that implements it.
 *
 * The catalog has 419 entries; this map holds the ones with a real screen and
 * a real endpoint behind them. Anything absent renders the honest placeholder
 * in FeatureRoute — a catalogued-but-unbuilt feature says so, rather than
 * showing invented data that looks live.
 *
 * This file is the single source of truth for "what is built".
 * scripts/gen_implemented.py parses it to generate internal/api/implemented_gen.go,
 * so the navigation dots the server marks `live` can never disagree with what
 * the client can actually render. Run `make catalog` after editing.
 */
export const FEATURE_COMPONENTS: Record<string, LazyExoticComponent<ComponentType>> = {
  // Built screens that had no menu entry, added back (owner, 2026-10-31).
  'institution_admin.students.student_council': screen(() => import('./students/StudentCouncil')),
  'institution_admin.analysis.today_at_school': screen(() => import('./analytics/Today')),
  'institution_admin.statutory_returns.child_info_reconciliation': screen(() => import('./compliance/ChildInfoReconciliation')),
  'institution_admin.statutory_returns.sqaa_compliance': screen(() => import('./compliance/SQAACompliance')),
  'institution_admin.mid_day_meal.mid_day_meal_return': screen(() => import('./operations/MDMUtilisation')),
  'hod.academics.department_students': screen(() => import('./students/DepartmentStudents')),
  'faculty.my_classes.montessori_tracking': screen(() => import('./faculty/MontessoriTracking')),
  'faculty.my_classes.student_portfolio': screen(() => import('./faculty/PortfolioBuilder')),
  'faculty.attendance.absence_alerts_to_parents': screen(() => import('./communication/AbsenceAlerts')),
  'faculty.teaching.virtual_classes': screen(() => import('./faculty/VirtualClasses')),
  'faculty.marks_report_cards.holistic_progress_card': screen(() => import('./exams/HolisticCard')),
  'faculty.question_papers_online_tests.online_test_grading': screen(() => import('./faculty/ExamGrading')),
  'admissions.enquiries.follow_up_sequences': screen(() => import('./admissions/CampaignSequences')),
  'institution_admin.students.student_360': screen(() => import('./shared/StudentProfile')),
  /* The office that admits a child is the office that hands their family the
     login — internal/api/api.go has said so beside the endpoint all along, and
     the screen that does it was catalogued only for the principal. So an
     admissions clerk could create a child and had no way to add a parent to
     them. */
  'admissions.applications.student_360': screen(() => import('./shared/StudentProfile')),
  'institution_admin.students.student_photographs': screen(() => import('./students/StudentPhotos')),
  /* One screen, two entries: the staff groups are the same thing over a
     different set of people, and two copies would drift within a month. The
     component reads which from the route. */
  'institution_admin.students.groups_lists': screen(() => import('./students/PeopleGroups')),
  'institution_admin.staff.staff_groups_lists': screen(() => import('./students/PeopleGroups')),
  /* The principal's own way in to setting the school up.
     The wizard carried every form a new school needs -- academic year,
     classes, sections, subjects, the school day, staff, students, grading,
     fees and exams -- and was registered only under super_admin, so the one
     person actually responsible for the school could not reach it. A school
     bought on the website therefore arrived at a dashboard of zeroes with no
     way to enter anything, which is the state a principal reported. */
  /* Setting the school up is the first thing a new principal does and it was
     filed under Academics, three sections down, next to the syllabus tracker.
     It has its own entry directly under the dashboard now; the Academics keys
     still point at the same screen, because somebody returning to change one
     step will look for it where they last saw it. */
  'institution_admin.getting_started.school_setup': screen(() => import('./setup/Wizard')),
  'super_admin.institution_setup.institutions_campuses': screen(() => import('./setup/Wizard')),
  'super_admin.platform_configuration.data_operations': screen(() => import('./setup/ImportStudents')),
  'institution_admin.students.certificates_transfers': screen(() => import('./lifecycle/Certificates')),
  // The desk builds the application form the city fills in.
  'admissions.applications.form_builder': screen(() => import('./admissions/FormBuilder')),
  /* The same screen, in the admissions workspace. The desk that admits a
     child is the desk the family returns to when the child leaves, and the
     dashboard was already telling them a certificate was waiting -- pointing
     at a screen that existed only in the principal's workspace, so the row
     had nowhere to go. */
  'admissions.applications.certificates_transfers': screen(() => import('./lifecycle/Certificates')),
  'super_admin.access_security.users': screen(() => import('./super_admin/Users')),
  'super_admin.access_security.roles_permissions': screen(() => import('./super_admin/RolesPermissions')),
  /* The same screen for the school itself.

     A principal already holds access.roles.read and access.roles.write, and
     the endpoints behind this screen would have answered them all along --
     there was simply no navigation to it outside the vendor console. So a
     school could merge two whole roles onto a person, and could copy a role,
     but could never then tune the copy: "front desk, plus seeing fees, and
     nothing else" was not expressible.

     Safe to expose as it stands, and not because this screen is careful: the
     server refuses to rewrite a built-in role at all (errSystemRole), and
     refuses to grant platform.* to anyone who is not the vendor even if the
     grid asks for it. Both checks sit inside the tenant transaction, so they
     hold whatever the client sends. */
  'institution_admin.staff.roles_permissions': screen(() => import('./super_admin/RolesPermissions')),
  /* The logins themselves, next to the roles that describe them.

     Roles & permissions above answers "what may a bursar do"; it has never
     been able to answer "who is a bursar here, and can they still sign in".
     That second question had no screen on a school's menu at all, even though
     institution_admin has held access.users.read, access.users.write and
     access.sessions.revoke throughout -- the permissions were granted and the
     door was never built, so a principal could not see their own school's
     accounts, let alone close one.

     It does not reuse super_admin/Users the way the line above reuses
     RolesPermissions. The role grid is the same artefact for both audiences.
     The user directory is not: it is built around a School column and a
     cross-tenant sweep, and it says nothing about live sessions or about a
     login whose person has been deleted, which are the two things a school
     actually needs from it. See the file for the longer version. */
  'institution_admin.staff.logins_access': screen(() => import('./principal/Logins')),
  'institution_admin.staff.privacy': screen(() => import('./principal/Privacy')),
  'institution_admin.staff.interaction_log': screen(() => import('./principal/InteractionLog')),
  /* The same Branding screen the vendor uses, now in the school's own menu.
     The endpoints behind it ask for settings.write and institution.read, which
     an institution admin already holds -- it was only ever the navigation that
     kept a principal from setting their own logo. */
  'institution_admin.staff.branding': screen(() => import('./super_admin/Branding')),
  'super_admin.platform_configuration.module_configuration': screen(() => import('./super_admin/ModuleConfiguration')),
  'super_admin.access_security.login_session_audit': screen(() => import('./super_admin/SessionAudit')),
  // Approvals — one queue for leave, corrections and concessions.
  'institution_admin.approvals.approvals': screen(() => import('./workflow/Approvals')),

  // Homework — the same screen from the teacher's and the child's side.
  'faculty.teaching.homework_classwork': screen(() => import('./workflow/Homework')),
  // Every course in the school, for the optional LMS Admin role.
  'lms_admin.lms.courses': screen(() => import('./faculty/TeacherLMS')),
  'student.homework.homework_assignments': screen(() => import('./portal/StudentHomework')),
  'parent.academics.homework_academics': screen(() => import('./portal/ParentAcademics')),

  'super_admin.platform_configuration.audit_log': screen(() => import('./super_admin/AuditLog')),

  // The vendor's back office. One screen carries the directory, provisioning,
  // the handover and the plan list, because in practice they are one job.
  // The vendor's own first screen. Every other role opens on a dashboard;
  // this one opened on a table of schools with the business's four numbers
  // squeezed above it as a header.
  'seller_admin.home.dashboard': screen(() => import('./seller/SellerDashboard')),
  /* The sidebar layout's own Homes. The Bento layout serves these roles
     their boards through bento-registry.ts; the sidebar layout draws no
     bento, so it keeps the classic dashboards. */
  'institution_admin.home.dashboard': screen(() => import('./principal/Dashboard')),
  'faculty.home.todays_classes': screen(() => import('./faculty/TodaysClasses')),
  'admissions.home.dashboard': screen(() => import('./admissions/Dashboard')),
  'student.home.my_day': screen(() => import('./portal/StudentHome')),
  'parent.home.dashboard': screen(() => import('./portal/Portal')),
  'parent.attendance.attendance': screen(() => import('./portal/Portal')),
  'hr.home.dashboard': screen(() => import('./hr/Dashboard')),
  // The seller's own mail server and SMS channel, which carry every school's
  // password-reset links. The school's Email Server screen, told who it is for.
  'seller_admin.delivery.password_reset_delivery': screen(() => import('./seller/EduCloudChannels')),
  'seller_admin.delivery.educloud_channels': screen(() => import('./seller/EduCloudChannels')),
  'seller_admin.schools.schools': screen(() => import('./seller/Tenants')),
  'seller_admin.schools.add_school': screen(() => import('./seller/Tenants')),
  'seller_admin.schools.access': screen(() => import('./seller/Tenants')),
  // Onboarding tracker: milestones read from each school's own records.
  'seller_admin.schools.setup': screen(() => import('./seller/Onboarding')),
  'seller_admin.subscriptions_billing.plans_pricing': screen(() => import('./seller/Tenants')),
  // Invoices, payments and balances per school (seller billing).
  'seller_admin.subscriptions_billing.subscription_ledger': screen(() => import('./seller/Billing')),
  'seller_admin.subscriptions_billing.license_capacity': screen(() => import('./seller/Tenants')),
  'seller_admin.subscriptions_billing.message_credits': screen(() => import('./seller/RechargeQueue')),
  // Schools renewing in 30/60/90 days with a churn-risk flag; resellers and their commission.
  'seller_admin.subscriptions_billing.renewals': screen(() => import('./seller/Renewals')),
  'seller_admin.subscriptions_billing.partners': screen(() => import('./seller/Partners')),
  // The sales pipeline: leads, quotes, demo schools, "Set up school" when won.
  'seller_admin.sales.leads': screen(() => import('./super_admin/Leads')),

  'institution_admin.academics.attendance_audit': screen(() => import('./principal/AttendanceMonitoring')),
  'faculty.home.my_work': screen(() => import('./faculty/MyWork')),
  'faculty.home.my_calendar': screen(() => import('./faculty/MyCalendar')),

  // The NEP holistic card. One screen for the teacher recording observations
  // and the family reading them — the same card from two sides, and building
  // two would guarantee they drift.

  /* Syllabus, lesson plans and coverage — one loop, one screen. The chapters,
     the plans that deliver them, and the percentage that follows; three
     screens would each show a third of an answer. */
  'institution_admin.academics.curriculum_roadmap': screen(() => import('./academics/Syllabus')),
  'institution_admin.academics.lesson_plans': screen(() => import('./academics/LessonRegister')),
  'institution_admin.academics.syllabus_progress': screen(() => import('./academics/Syllabus')),
  'faculty.teaching.lesson_plans_content': screen(() => import('./academics/LessonRegister')),

  /* Exam day. One screen, two halves: the office allocates halls and prints
     the invigilator's plan, a candidate reads their own ticket. Which half you
     get follows from whether you can write exams. */
  'institution_admin.examinations.exams_papers': screen(() => import('./exams/Exams')),
  'institution_admin.examinations.hall_ticket_issue': screen(() => import('./exams/HallTicket')),
  /* Class Status: the teacher's composer and own posts; the principal's school-wide view, approvals and settings. */
  'faculty.communication.class_status': screen(() => import('./comms/ClassStatus')), // feature:communication.class_status
  'institution_admin.communication.class_status': screen(() => import('./comms/ClassStatusAdmin')), // feature:communication.class_status
  'institution_admin.help.helpdesk': screen(() => import('./help/Helpdesk')), // feature:help.helpdesk
  'hr.payroll.year_end_payout': screen(() => import('./payroll/YearEndPayout')), // feature:payroll.year_end_payout
  'front_office.communication.parent_concerns': screen(() => import('./comms/ParentConcerns')), // feature:communication.parent_concerns
  'admissions.communication.parent_concerns': screen(() => import('./comms/ParentConcerns')), // feature:communication.parent_concerns
  'faculty.communication.concerns_from_parents': screen(() => import('./comms/ConcernsFromParents')), // feature:communication.concerns_from_parents
  'hod.academics.subject_overview': screen(() => import('./academics/SubjectOverview')), // feature:academics.subject_overview
  'institution_admin.academics.subject_overview': screen(() => import('./academics/SubjectOverview')), // feature:academics.subject_overview
  'hod.academics.subject_meetings': screen(() => import('./academics/SubjectMeetings')), // feature:academics.subject_meetings
  'institution_admin.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'hod.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'exam_controller.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'faculty.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'librarian.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'transport_manager.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'operations.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'driver.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'nurse.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'counsellor.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'discipline_officer.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'hostel_warden.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'activity_coord.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'finance.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'admissions.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'front_office.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'hr.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'it_admin.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'institution_admin.communication.mail_addresses': screen(() => import('./comms/MailAddresses')), // feature:communication.mail_addresses
  'board_member.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'lms_admin.communication.inbox': screen(() => import('./comms/Inbox')), // feature:communication.inbox
  'activity_coord.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'admissions.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'board_member.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'counsellor.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'discipline_officer.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'driver.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'exam_controller.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'faculty.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'finance.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'front_office.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'hod.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'hostel_warden.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'hr.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'institution_admin.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'it_admin.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'librarian.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'lms_admin.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'nurse.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'operations.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'transport_manager.school_gallery.school_gallery': screen(() => import('./comms/status/GalleryScreen')), // feature:school_gallery.school_gallery
  'institution_admin.communication.sms': screen(() => import('./comms/sms/Sms')), // feature:communication.sms
  'hod.communication.sms': screen(() => import('./comms/sms/Sms')), // feature:communication.sms
  'front_office.communication.sms': screen(() => import('./comms/sms/Sms')), // feature:communication.sms
  'finance.communication.sms': screen(() => import('./comms/sms/Sms')), // feature:communication.sms
  'admissions.communication.sms': screen(() => import('./comms/sms/Sms')), // feature:communication.sms
  'faculty.communication.gallery_albums': screen(() => import('./comms/GalleryAlbums')), // feature:communication.gallery_albums
  'institution_admin.communication.gallery_albums': screen(() => import('./comms/GalleryAlbums')), // feature:communication.gallery_albums
  'parent.school_life.albums': screen(() => import('./portal/Albums')), // feature:school_life.albums
  /* Attendance — three separate menu tiles, one screen each: Take attendance,
     Present & absent and Absentee follow-up. Each is scoped server-side, so a
     class teacher gets their sections and a read.all holder gets the school.
     Class 360's "Mark attendance" button navigates('/go/take_attendance'). */
  'faculty.attendance.take_attendance': screen(() => import('./shared/Attendance')),
  'institution_admin.communication.website_forms': screen(() => import('./comms/WebsiteForms')), // feature:communication.website_forms
  'institution_admin.communication.yajur_connect': screen(() => import('./comms/YajurConnect')), // feature:communication.yajur_connect
  'institution_admin.activity.school_activity': screen(() => import('./admin/SchoolActivity')), // feature:activity.school_activity
  /* Same register, wider reach. Which sections it offers is decided by the
     permission the feature carries, not by the screen: with
     academics.attendance.write.any it lists every section in the school,
     without it only the ones this person is class teacher of. */
  'faculty.attendance.take_attendance_school': screen(() => import('./shared/Attendance')),
  // The register says who is away; this is the call home that follows. Scoped
  // server-side, so a class teacher gets their sections and a read.all holder
  // gets the school, from the one screen.
  'faculty.attendance.absentee_followup': screen(() => import('./attendance/AbsenceFollowup')),
  /* The read-only companion to Absentee follow-up: the same scoped endpoint,
     laid out as one flat table that shows who called and what the parent said,
     refreshing live as colleagues record calls. Two catalog keys, one screen —
     the office watches the whole school, a teacher watches their sections. */
  'faculty.attendance.student_absentees': screen(() => import('./attendance/StudentAbsentees')),
  'institution_admin.academics.student_absentees': screen(() => import('./attendance/StudentAbsentees')),
  'faculty.timetable.my_timetable': screen(() => import('./shared/Timetable')),
  // Where is my admission. The only parent screen that is not about a pupil:
  // at enquiry there is no student yet, so it scopes to the caller's own
  // login rather than to a selected child.
  'parent.admissions.admission_status': screen(() => import('./portal/AdmissionStatus')),
  // Fees & payments with a Receipts tab (FeesHub).
  'parent.fees.fees_payments': screen(() => import('./portal/FeesHub')),
  'student.fees.fees': screen(() => import('./portal/Fees')),
  /* Fee & enrolment is the admitted queue and the money that settles
     before a child becomes a student. Seat allotment was the same Pipeline
     screen with no filter of its own, so the two read as one page. */
  'admissions.admissions.fee_enrollment': screen(() => import('./admissions/FeeEnrolment')),
  'admissions.admissions.rte_quota': screen(() => import('./admissions/Pipeline')),
  /* The receptionist's own workspace.
   *
   * front_office is a role a school can actually hand out — it sits in the
   * "Office staff" preset — and until it had a catalogue of its own, doing so
   * gave somebody a product with no menu in it. It is deliberately just the
   * desk: the same screen the admissions clerk uses for it, because it is the
   * same desk, and none of the admissions decisions, which are not this
   * person's to make. */
  'front_office.my_profile.my_pay': screen(() => import('./me/MyPay')),
  'student.attendance.attendance': screen(() => import('./portal/StudentAttendance')),
  'student.timetable.timetable': screen(() => import('./portal/StudentTimetable')),
  /* One Dashboard, where there were four entries.

     Child switcher and Child summary opened the identical screen, so the menu
     named the same page twice; Needs attention was a third click for the list
     a parent most wants on arrival. Real-Time Push Notifications was a menu
     entry for something that is not a screen — the notifications already
     arrive, on the bell and on the phone, and a page about them tells somebody
     what is already happening to them. */
  'admissions.reports.admission_reports': screen(() => import('./admissions/Pipeline')),
  'institution_admin.admissions.admissions_pipeline': screen(() => import('./admissions/Pipeline')),
  'faculty.marks_report_cards.marks_entry': screen(() => import('./exams/Gradebook')),
  'student.exams_results.exams_grades': screen(() => import('./portal/StudentResults')),
  'parent.academics.results_report_cards': screen(() => import('./portal/Results')),
  'student.exams_results.hall_ticket': screen(() => import('./exams/HallTicket')),
  'parent.academics.hall_ticket': screen(() => import('./exams/HallTicket')),
  /* What a school is waiting on a guardian for: a circular to sign and a trip
     to agree to. The outpass half is load-bearing — the gate will not sign a
     boarder out without a guardian's consent, so with nowhere to give it the
     pass never completes. */
  /* The front desk: the visitor register with its block list, the appointment
     diary, the telephone book and the post. Each is a paper register in most
     schools and each is asked for after something has gone wrong. */
  /* The admissions funnel: where leads came from, who is chasing them, the
     quota register an inspection reads, the waiting list, open days and the
     prospectus cash book. */
  'admissions.front_desk.front_desk': screen(() => import('./admissions/FrontDesk')),
  'admissions.front_desk.alumni': screen(() => import('./students/Alumni')),
  'front_office.front_desk.front_desk': screen(() => import('./admissions/FrontDesk')),
  'admissions.admissions.waitlist': screen(() => import('./admissions/Funnel')),
  'institution_admin.hostel.hostel_rooms': screen(() => import('./operations/Hostel')),
  'institution_admin.hostel.outpasses_mess': screen(() => import('./operations/HostelLife')),
  'institution_admin.hostel.night_study_attendance': screen(() => import('./operations/HostelNightStudy')),
  'institution_admin.hostel.room_inventory_checklists': screen(() => import('./operations/HostelRoomChecks')),
  'institution_admin.hostel.hostel_visitor_log': screen(() => import('./operations/HostelVisitors')),
  'institution_admin.hostel.boarder_laundry': screen(() => import('./operations/HostelLaundry')),
  'admissions.communication.applicant_communication': screen(() => import('./admissions/ApplicantMessages')),
  'admissions.communication.messages': screen(() => import('./comms/StaffMessages')),
  'front_office.communication.messages': screen(() => import('./comms/StaffMessages')),
  'admissions.enquiries.assign_leads': screen(() => import('./admissions/Funnel')),
  'admissions.enquiries.campus_visits': screen(() => import('./admissions/Funnel')),

  'parent.consent_permissions.permission_slips': screen(() => import('./portal/Consent')),

  // Communication is a nav group of two screens (Yajur, 2026-11-19), not one
  // tabbed/dropdown row: Concerns and Circulars from school each get a menu
  // entry, the way Academics lists its screens.
  'parent.communication.concerns': screen(() => import('./portal/Concerns')),
  'parent.communication.circulars_from_school': screen(() => import('./comms/Circulars')),
  'super_admin.statutory_boards.udise_data_sync': screen(() => import('./compliance/UDISE')),

  /* --- the six workspaces added for roles that had permissions and no menu --

     Every entry below points at a screen that already exists. A vice principal
     reads the same attendance monitor the principal does and the same academic
     structure the office does; what differs is the scope resolved for them and
     the menu they arrive at. Building six parallel copies of those screens
     would have been six places for the same bug.

     Anything in these roles' catalogues without a line here renders the honest
     "not built yet" placeholder, exactly as it does for every other role. */

  // Vice Principal / Academic Coordinator — runs teaching and learning.
  /* Class Setup is the reference table, not the wizard.
   *
   * It opened the setup wizard, which resumes at whatever step is unfinished
   * — so clicking "Class Setup" on a nearly-configured school landed on
   * "Schedule an exam". Two entries opening the same wizard is exactly the
   * duplication the menu trim was meant to remove, and the wizard already has
   * its own door under Getting Started. This one shows the grades, their
   * sections and the rooms, which is what the entry says it does. */
  'institution_admin.academics.class_setup': screen(() => import('./shared/Academics')),
  'institution_admin.academics.year_rollover': screen(() => import('./academics/YearRollover')),
  /* Clubs, coaching and electives. The register was a notebook in the
     coordinator's bag and the money was cash against a list; enrolling now
     raises a real bill the family can pay in the app. */
  'institution_admin.academics.activities_electives': screen(() => import('./academics/ActivitiesSetup')),
  /* The principal allocates, rather than only watching.

     "Teacher Assignment" opened a read-only workload table: it showed who
     teaches what and gave no way to change it, which is the one thing its own
     name promises. Only a HOD could allocate — and a HOD allocates inside
     their department, so a school with no departments defined had nobody who
     could assign a teacher to a subject at all.

     The same screen the HOD uses. It narrows itself by the caller's scope, so
     a principal gets the whole school and a HOD gets their department, from
     one component rather than two that would drift. The workload view it
     replaced is still in principal/StaffWorkload.tsx if it earns a menu entry
     of its own later; today it was standing where the work should have been. */
  'institution_admin.academics.teacher_assignment': screen(() => import('./academics/FacultyAllocation')),
  'institution_admin.examinations.exams_results': screen(() => import('./exams/ReportCards')),
  /* The principal's report card is the class teacher's report card.
     It pointed at HolisticCard — the NEP progress card, a different document
     with different columns — so the school had two screens both called
     "report cards" showing different numbers for the same child, and no way
     to tell which one a parent had been sent. */
  /* The four a principal opens weekly. Two existed under names describing
     the system rather than the question; two had no entry on this menu at
     all, so a principal could not see who was away or who was behind on fees
     without borrowing HR's or the accountant's screen. */
  'institution_admin.fees.fee_default': screen(() => import('./finance/Defaulters')),
  'institution_admin.communication.messages': screen(() => import('./comms/StaffMessages')),
  /* The other end of the same conversation.
   *
   * A principal could write to a teacher and the teacher had nowhere to read
   * it: the notification appeared, and clicking it went to the principal's own
   * URL, which a teacher cannot open. One screen, both directions — the thread
   * is a pair of people, not a thing one of them owns. */
  'faculty.communication.messages': screen(() => import('./comms/StaffMessages')),

  /* A head of department teaches.
   *
   * They had the department's timetable, its cover and its leave, and none of
   * the work they do in front of a class — no register, no homework, no marks,
   * no lesson plan of their own, and no way to write to a parent. Every one of
   * these is the screen a teacher already uses, pointed at from a second
   * catalogue key: the same component, narrowed by the same scope, rather than
   * a second copy that would drift. */
  'hod.timetable.my_timetable': screen(() => import('./shared/Timetable')),
  'hod.attendance.take_attendance': screen(() => import('./shared/Attendance')),
  'hod.teaching.homework_classwork': screen(() => import('./workflow/Homework')),
  'hod.teaching.lesson_plans_content': screen(() => import('./academics/LessonRegister')),
  'hod.marks_report_cards.marks_entry': screen(() => import('./exams/Gradebook')),
  'hod.marks_report_cards.report_cards': screen(() => import('./exams/ReportCards')),
  'hod.communication.communication': screen(() => import('./faculty/Communication')),
  'hod.communication.messages': screen(() => import('./comms/StaffMessages')),
  'institution_admin.communication.circulars': screen(() => import('./comms/Circulars')),

  // Class Teacher — one section, and the pastoral load that comes with it.
  /* One row per child across attendance, marks, homework and conduct, with
     the reason wherever something needs attention. The conduct file and the
     accommodations agreed for a child who needs them hang off the same row,
     because they are what a teacher does with the flag. */
  'faculty.my_classes.student_progress': screen(() => import('./faculty/MyClasses')),
  'faculty.my_classes.behaviour': screen(() => import('./faculty/Behaviour')),
  'faculty.my_classes.student_details': screen(() => import('./shared/StudentProfile')),
  'faculty.marks_report_cards.report_cards': screen(() => import('./exams/ReportCards')),
  'faculty.my_profile.profile': screen(() => import('./shared/Profile')),

  // Transport Manager, Librarian, Hostel Warden — the operations umbrella
  // split into the three jobs a larger school staffs separately.



  /* HR. The staff file and the register: employee records exist to answer
     "who works here" and "produce that document" -- the second being the one
     that lapses quietly. Both staff-attendance endpoints existed with no
     caller, which is why every dashboard's "teachers absent" read an empty
     table. */

  /* Fees: the two ways money leaves a ledger, and the two ways it arrives.
     Concessions and refunds share a screen because they are one decision from
     two ends; payments splits by mode because cash in the drawer and a cheque
     that may yet bounce are not the same collection. */

  /* Operations. Four screens for the school's physical side, each collapsing
     the catalogue's many entries onto the one place the work happens. */

  /* The rest of a warden's evening: who is off campus, what is broken, and
     what is being served. Kept apart from the bed list because allocation is
     a termly job and these three are daily ones. */


  // The display-only store catalogue, the same screen for whoever may browse it.
  'institution_admin.stores.store_catalogue': screen(() => import('./finance/StoreCatalogue')),
  'finance.campus_money.store_catalogue': screen(() => import('./finance/StoreCatalogue')),
  'parent.store.product_catalogue': screen(() => import('./finance/StoreCatalogue')),

  // Scheduled daily/weekly report digests to board members and admins.
  'institution_admin.standard.scheduled_digests': screen(() => import('./principal/ReportDigests')),

  // Class 360 — a whole section on one page. Same screen for admin (any class)
  // and a teacher (their own sections); the endpoint's scope check confines it.
  'institution_admin.students.class_360': screen(() => import('./shared/ClassOverview')),
  'faculty.my_classes.class_360': screen(() => import('./shared/ClassOverview')),


  /* The transport office. Live GPS tracking, geofenced arrival alerts,
     speeding detection, fuel-tank telematics, in-bus CCTV and AIS-140/VAHAN
     registration are deliberately absent: each needs a certified device in the
     vehicle and a vendor feed, and drawing a bus on a map from no position
     data would be a lie told convincingly. */
  'transport_manager.transport.vehicle_fuel_maintenance_log': screen(() => import('./operations/TransportOffice')),
  'transport_manager.transport.driver_sobriety_safety_checklist': screen(() => import('./operations/TransportOffice')),
  'transport_manager.transport.drivers_attendants': screen(() => import('./operations/TransportOffice')),
  'transport_manager.transport.student_allocation': screen(() => import('./operations/TransportOffice')),
  'transport_manager.transport.route_attendance': screen(() => import('./operations/TransportOffice')),
  'transport_manager.transport.delays_exceptions': screen(() => import('./operations/TransportOffice')),

  'transport_manager.transport.vehicles': screen(() => import('./operations/Transport')),
  'transport_manager.transport.routes_stops': screen(() => import('./operations/Transport')),

  /* Library. One screen answers the three questions a counter gets asked --
     do we have it, who has it, what do they owe -- so the catalogue, the
     circulation list and the overdue list are tabs rather than three menu
     entries that would each open the same data. */
  'librarian.library.books_copies': screen(() => import('./operations/Library')),
  // opac_digital_book_search is the digital catalogue: see digital-library-keys.ts.

  /* The rest of a librarian's year, kept off the issue counter: the hold
     queue, the annual stock audit, the textbook indent and the label sheet.
     Cataloguing and issuing are daily; these are weekly, yearly and yearly. */
  'librarian.library.reservations': screen(() => import('./operations/LibraryDesk')),

  /* The application ladder: submitted through to enrolled. Four endpoints
     existed for this and only the list had a caller, so an application could
     be taken and never moved. Distinct from Pipeline, which is merit ranking
     and seat matrix -- a different question about the same applicants. */
  'admissions.applications.application_forms': screen(() => import('./admissions/Applications')),
  'admissions.applications.document_verification': screen(() => import('./admissions/Applications')),

  // Admissions: the enquiry queue, not the dashboard it used to point at.
  'admissions.enquiries.enquiries': screen(() => import('./admissions/Enquiries')),

  // Leave, for the queue that decides it.
  'hr.leave.leave': screen(() => import('./hr/Leave')),
  /* Statutory payroll: PF, ESI and professional tax computed from each wage,
     the returns they generate, and the three things a payroll office does
     around the payslip — withhold tax, lend against salary, and check the
     security agency billed for guards who turned up. */

  'faculty.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  /* The people who approve leave also take it.
   *
   * A principal and a head of department each had "Leaves & Subs" — everybody
   * else's requests — and no way to raise their own. The endpoint has never
   * cared who is asking; there was simply no door to it from either menu, so
   * the two people most likely to be away were the two who had to ask somebody
   * else to enter it for them. Same screen as a teacher's. */
  'institution_admin.staff.my_pay': screen(() => import('./me/MyPay')),
  'hod.my_profile.my_pay': screen(() => import('./me/MyPay')),
  'faculty.my_profile.my_pay': screen(() => import('./me/MyPay')),
  'hr.my_profile.my_pay': screen(() => import('./me/MyPay')),
  'admissions.my_profile.my_pay': screen(() => import('./me/MyPay')),
  'librarian.my_profile.my_pay': screen(() => import('./me/MyPay')),
  'transport_manager.my_profile.my_pay': screen(() => import('./me/MyPay')),
  'faculty.exams.question_papers': screen(() => import('./exams/QuestionPapers')),
  'hod.exams.question_paper_approval': screen(() => import('./exams/QuestionPapers')),
  'institution_admin.exams.question_paper_approval': screen(() => import('./exams/QuestionPapers')),
  'hod.exams.mark_moderation': screen(() => import('./exams/MarkModeration')),
  'institution_admin.exams.mark_moderation': screen(() => import('./exams/MarkModeration')),
  'hod.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'exam_controller.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'librarian.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'transport_manager.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'operations.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'driver.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'nurse.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'counsellor.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'discipline_officer.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'hostel_warden.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'activity_coord.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'finance.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'admissions.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'front_office.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'hr.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  'it_admin.my_profile.leave_self_service': screen(() => import('./hr/Leave')),
  /* Two leave queues, deliberately two doors. Your own leave is an employment
     matter that goes to HR and your head of department; a child's leave is a
     note from a parent that the class teacher has to act on before tomorrow's
     register. They were one entry, and the second was the one nobody found. */
  'faculty.my_profile.student_leave_requests': screen(() => import('./workflow/Approvals')),
  'faculty.my_profile.remarks_about_me': screen(() => import('./shared/MyRemarks')),

  // One export screen, filtered server-side by what the caller may take out.
  'super_admin.platform_configuration.import_export': screen(() => import('./shared/Exports')),
  'institution_admin.standard.reports': screen(() => import('./shared/Exports')),

  /* Screens built against endpoints that already existed and had no caller.
     Each of these was a working handler the product could not reach: the
     corrections queue, the annual promotion, and the step that turns a fee
     structure into money owed. */
  'faculty.attendance.attendance_correction': screen(() => import('./workflow/Corrections')),
  'institution_admin.students.class_promotion': screen(() => import('./lifecycle/Promotion')),

  // IT Administrator — the same screens super_admin uses, bounded to one
  // school by RLS rather than by a second implementation.
  /* The cockpit: every campus on the installation, side by side. The
     principal's dashboard is one school by design; this is the row above. */
  /* One dashboard. Seven entries opened this identical screen — campus
     cards, the summary, alerts, revenue, the funnel, the heatmap and system
     alerts — so the section listed seven doors into one room. */
  'super_admin.dashboard.dashboard': screen(() => import('./super_admin/PlatformDashboard')),
  'super_admin.dashboard.system_health': screen(() => import('./shared/Jobs')),

  /* Domains built in parallel hand over their own key map rather than editing
     this file, so several screens can land at once without several agents
     rewriting one object. */
  /* Vehicle tracking, all six maps. The office map, the geofenced stop
     ledger and the safety events; the parent's view of their own child's
     bus and the alert preferences behind it; and the pairing screen that
     turns a driver's phone into the tracker. */
  ...liveTrackingKeys,
  ...geofenceKeys,
  ...safetyKeys,
  ...childBusKeys,
  ...transportPrefsKeys,
  ...trackerKeys,
  ...signalsKeys,
  /* Four roles that held capabilities and no workspace. */
  ...examControllerKeys,
  ...itAdminKeys,
  ...operationsKeys,
  ...driverKeys,
  ...transportDeskKeys,

  'hr.onboarding_exit.staff_joinings_exits': screen(() => import('./hr/Lifecycle')),
  'hr.leave.leave_rules': screen(() => import('./hr/LeavePolicy')),
  'hr.payroll.monthly_payroll': screen(() => import('./payroll/Payroll')),
  'hr.payroll.salary_setup': screen(() => import('./payroll/SalarySetup')),
  'hr.payroll.taxes_statutory': screen(() => import('./hr/Statutory')),
  'hr.hiring_training.staff_hiring': screen(() => import('./hr/Recruitment')),
  'hr.hiring_training.staff_performance_reviews': screen(() => import('./hr/Appraisal')),
  'hr.hiring_training.staff_training_development': screen(() => import('./hr/Training')),
  'hr.attendance.staff_register': screen(() => import('./hr/StaffAttendance')),
  'hr.attendance.staff_duty_roster': screen(() => import('./hr/Rostering')),
  'hr.attendance.staff_working_hours': screen(() => import('./hr/WorkPatterns')),
  'hr.attendance.staff_hours_this_month': screen(() => import('./hr/StaffHours')),
  'institution_admin.attendance_devices.staff_working_hours': screen(() => import('./hr/WorkPatterns')),
  'institution_admin.attendance_devices.staff_hours_this_month': screen(() => import('./hr/StaffHours')),
  // The same screen HR uses. The principal decides pay in most schools and
  // had no way to see, let alone set, the rules the payslip is built from.
  'institution_admin.attendance_devices.leave_rules_lop': screen(() => import('./hr/LeavePolicy')),
  'hr.reports.staff_analytics_reports': screen(() => import('./analytics/HRReports')),
  'hr.welfare.staff_welfare': screen(() => import('./hr/Welfare')),
  'hr.records.staff_records': screen(() => import('./hr/Employees')),
  'hr.records.service_book_qualifications': screen(() => import('./hr/ServiceRecords')),
  ...boardMemberKeys,
  ...financeKeys,

  ...facultyCommsKeys,

  ...channelSetupKeys,
  ...hrLifecycleKeys,
  ...staffTasksKeys,
  ...readinessKeys,
  ...parentKeys,
  ...rollupKeys,
  ...statutoryKeys,
  ...tallyKeys,
  ...periodCloseKeys,
  ...hodKeys,
  ...timetableOpsKeys,
  ...adminOpsKeys,
  ...hrGrowthKeys,
  ...commsKeys,
  ...studentLifeKeys,
  ...classroomKeys,
  ...admissionsGrowthKeys,
  ...mdmKeys,
  ...masterTimetableKeys,
  ...connectorsKeys,
  ...whatsappKeys,
  ...smsGatewayKeys,
  ...integrationsKeys,
  ...messageRulesKeys,
  ...reportBuilderKeys,
  ...digitalLibraryKeys,
  ...libraryYearKeys,
  ...welfareKeys,
  ...attendanceDevicesKeys,
  ...familyKeys,
  ...adminAcademicsKeys,
  ...learningKeys,
  ...platformKeys,
  ...teachingKeys,
  ...boardKeys,
  ...messagingKeys,
}

export function componentFor(key: string) {
  return FEATURE_COMPONENTS[key]
}
