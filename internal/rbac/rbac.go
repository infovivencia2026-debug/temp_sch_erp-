// Package rbac defines the permission vocabulary.
//
// Permission keys are rows in the permissions table, granted to roles through
// role_permissions and to users through user_roles. Production carries 74 keys
// across 13 modules and 490 grants. The constants here are the compile-time
// half of that contract: a handler naming a key that is not seeded will refuse
// every caller, so Seed and All exist to keep the two in step.
package rbac

const (
	// students
	StudentsRead = "students.read"
	// StudentsReadAll is institution-wide student access. StudentsRead alone
	// means "the students I can reach through my own scope" — a teacher's
	// sections, a guardian's children. Back-office roles hold both.
	StudentsReadAll = "students.read.all"
	StudentsWrite   = "students.write"
	StudentsDelete  = "students.delete"
	StudentsExport  = "students.export"

	// academics
	AcademicsRead     = "academics.read"
	AcademicsWrite    = "academics.write"
	TimetableRead     = "academics.timetable.read"
	TimetableWrite    = "academics.timetable.write"
	AttendanceRead    = "academics.attendance.read"
	AttendanceReadAll = "academics.attendance.read.all"
	AttendanceWrite   = "academics.attendance.write"
	// AttendanceWriteAny permits marking any section. Plain AttendanceWrite is
	// limited to sections the caller teaches or is class teacher of.
	AttendanceWriteAny = "academics.attendance.write.any"
	ExamsRead          = "academics.exams.read"
	ExamsWrite         = "academics.exams.write"
	MarksWrite         = "academics.marks.write"
	// Reading the paper before the exam and the marks after it. Separate from
	// exams.write, which is scheduling: the person who puts the exam in the
	// calendar and the person who vouches for what is on the paper are not the
	// same job, and in most schools not the same person.
	ExamsApprove        = "academics.exams.approve"
	ReportCardsGenerate = "academics.reportcards.generate"
	/* Releasing results to families, as distinct from producing them.

	   A class teacher generates and sends up; a head signs off. Kept apart
	   because the whole point of the workflow is that the two are different
	   people — folding release into generate would let the person who typed
	   the marks publish them, which is the state this replaces. */
	ReportCardsPublish = "academics.reportcards.publish"
	HomeworkWrite      = "academics.homework.write"
	// Class360Read gates the section-centric Class 360 overview independently
	// of Students and Attendance read. The screen used to open on any of those
	// four reads, which meant a school could not grant or withhold Class 360 on
	// its own; this is the dedicated key that lets an admin do exactly that.
	Class360Read = "academics.class360.view"
	// SubjectHead marks the person the principal made head of a subject
	// (Academics -> Subject overview -> Subject heads). It comes only with the
	// subject_head role, which is given and taken away with the headship.
	SubjectHead = "academics.subject_head"

	// finance
	FeesRead      = "finance.fees.read"
	FeesWrite     = "finance.fees.write"
	InvoicesRead  = "finance.invoices.read"
	InvoicesWrite = "finance.invoices.write"
	PaymentsRead  = "finance.payments.read"
	PaymentsWrite = "finance.payments.write"
	RefundsWrite  = "finance.refunds.write"
	FinanceExport = "finance.export"
	// Digital money: a school-held prepaid balance per student. Read is the
	// office/board view of balances and history; Manage records top-ups and
	// adjustments. Spending it against fees still goes through PaymentsWrite.
	WalletRead   = "finance.wallet.read"
	WalletManage = "finance.wallet.manage"

	// admissions
	AdmissionsRead  = "admissions.read"
	AdmissionsWrite = "admissions.write"
	/* Letting a child actually JOIN, as distinct from offering them a place.

	   Offering is a conversation and reversible; joining takes a seat another
	   child cannot have, raises a bill and issues a family a login. Schools
	   that want a head to see those details first switch the requirement on,
	   and this is the permission that answers it — deliberately NOT
	   admissions.write, which the desk holds and which would make the
	   approval a formality it grants itself. */
	AdmissionsApprove = "admissions.approve"

	// The front desk: the visitor register, the telephone book, the post, and
	// the appointment diary. Separate from admissions because a receptionist
	// signs visitors in all day and has no business deciding who gets a seat.
	FrontDeskRead  = "office.front_desk.read"
	FrontDeskWrite = "office.front_desk.write"

	// hr
	EmployeesRead  = "hr.employees.read"
	EmployeesWrite = "hr.employees.write"
	LeaveApprove   = "hr.leave.approve"
	PayrollRead    = "hr.payroll.read"
	PayrollWrite   = "hr.payroll.write"
	StaffAttend    = "hr.attendance.write"

	// operations
	LibraryRead    = "operations.library.read"
	LibraryWrite   = "operations.library.write"
	TransportRead  = "operations.transport.read"
	TransportWrite = "operations.transport.write"
	HostelRead     = "operations.hostel.read"
	HostelWrite    = "operations.hostel.write"
	InventoryRead  = "operations.inventory.read"
	InventoryWrite = "operations.inventory.write"
	AssetsWrite    = "operations.assets.write"

	// welfare
	HealthRead      = "welfare.health.read"
	HealthWrite     = "welfare.health.write"
	DisciplineWrite = "welfare.discipline.write"
	CounselingRead  = "welfare.counseling.read"

	// comms
	AnnouncementsWrite = "comms.announcements.write"
	MessagesSend       = "comms.messages.send"
	/* Reading correspondence somebody else is party to.

	   Deliberately its own right rather than folded into students.read.all,
	   which the librarian, the transport manager and the nurse all hold — they
	   have every reason to look up a child and none at all to read what that
	   child's mother wrote to their class teacher. A head who has to answer for
	   what the school said to a family does. */
	MessagesReadAll = "comms.messages.read.all"

	// institution / admin / access / platform / self
	InstitutionRead      = "institution.read"
	InstitutionWrite     = "institution.write"
	CampusesWrite        = "institution.campuses.write"
	SettingsWrite        = "institution.settings.write"
	IntegrationsWrite    = "institution.integrations.write"
	UsersRead            = "access.users.read"
	UsersWrite           = "access.users.write"
	RolesRead            = "access.roles.read"
	RolesWrite           = "access.roles.write"
	SessionsRevoke       = "access.sessions.revoke"
	AuditRead            = "admin.audit.read"
	JobsRead             = "admin.jobs.read"
	JobsEnqueue          = "admin.jobs.enqueue"
	PlatformTenantsRW    = "platform.tenants.write"
	PlatformPlansRW      = "platform.plans.write"
	ReportsRead          = "admin.reports.read"
	SelfProfileRead      = "self.profile.read"
	SelfProfileWrite     = "self.profile.write"
	SelfChildrenRead     = "self.children.read"
	SelfAttendanceRead   = "self.attendance.read"
	SelfFeesRead         = "self.fees.read"
	SelfWalletRead       = "self.wallet.read"
	StatusPost           = "status.post"                 // feature:communication.class_status
	StatusManage         = "status.manage"               // feature:communication.class_status
	StatusPostSchool     = "status.post_school"          // feature:communication.class_status
	HelpDeskRead         = "help.desk.read"              // feature:help.helpdesk
	HelpDeskWrite        = "help.desk.write"             // feature:help.helpdesk
	CommsMailRead        = "comms.mail.read"             // feature:communication.inbox
	CommsMailWrite       = "comms.mail.write"            // feature:communication.inbox
	CommsMailManage      = "comms.mail.manage"           // feature:communication.mail_addresses
	CommsConnectRead     = "comms.connect.read"          // feature:communication.yajur_connect
	CommsConnectWrite    = "comms.connect.write"         // feature:communication.yajur_connect
	CommsWebFormsWrite   = "comms.website_forms.write"   // feature:communication.website_forms
	CommsWebFormsPublish = "comms.website_forms.publish" // feature:communication.website_forms
	CommsWebFormsDelete  = "comms.website_forms.delete"  // feature:communication.website_forms
	CommsWebFormsToggle  = "comms.website_forms.toggle"  // feature:communication.website_forms
	GalleryPost          = "gallery.post"                // feature:communication.gallery_albums
	GalleryPostAny       = "gallery.post_any"            // feature:communication.gallery_albums
	CommsSmsRead         = "comms.sms.read"              // feature:communication.sms
	CommsSmsWrite        = "comms.sms.write"             // feature:communication.sms
)

// Permission is a seedable row.
type Permission struct {
	Key         string
	Module      string
	Description string
}

// All is the authoritative list, seeded by cmd/migrate --seed.
var All = []Permission{
	{StudentsRead, "students", "View students within your own scope"},
	{StudentsReadAll, "students", "View every student in the institution"},
	{StudentsWrite, "students", "Create and edit student records"},
	{StudentsDelete, "students", "Archive or delete student records"},
	{StudentsExport, "students", "Export student data"},

	{AcademicsRead, "academics", "View classes, sections and subjects"},
	{AcademicsWrite, "academics", "Manage classes, sections and subjects"},
	{TimetableRead, "academics", "View the timetable"},
	{TimetableWrite, "academics", "Edit the timetable"},
	{AttendanceRead, "academics", "View attendance within your own scope"},
	{AttendanceReadAll, "academics", "View attendance for the whole institution"},
	{AttendanceWrite, "academics", "Mark attendance for your own sections"},
	{AttendanceWriteAny, "academics", "Mark attendance for any section"},
	{ExamsRead, "academics", "View exams and schedules"},
	{ExamsWrite, "academics", "Manage exams and schedules"},
	{ExamsApprove, "academics", "Approve question papers and moderate marks"},
	{MarksWrite, "academics", "Enter and amend marks"},
	{ReportCardsGenerate, "academics", "Generate report cards"},
	{ReportCardsPublish, "academics", "Approve and release report cards to families"},
	{HomeworkWrite, "academics", "Set homework and review submissions"},
	{Class360Read, "academics", "Open the Class 360 section overview"},
	{SubjectHead, "academics", "Head a subject: its teachers, classes, timetable, approvals and meetings"},

	{FeesRead, "finance", "View fee heads and structures"},
	{FeesWrite, "finance", "Manage fee heads, structures and concessions"},
	{InvoicesRead, "finance", "View invoices"},
	{InvoicesWrite, "finance", "Raise and amend invoices"},
	{PaymentsRead, "finance", "View payments"},
	{PaymentsWrite, "finance", "Record payments and allocations"},
	{RefundsWrite, "finance", "Issue refunds"},
	{FinanceExport, "finance", "Export financial data"},
	{WalletRead, "finance", "View student wallet balances and history"},
	{WalletManage, "finance", "Top up and adjust student wallets"},

	{AdmissionsRead, "admissions", "View enquiries and applications"},
	{AdmissionsWrite, "admissions", "Manage the admissions pipeline"},
	{AdmissionsApprove, "admissions", "Approve a new joining"},
	{FrontDeskRead, "office", "View the visitor, call and courier registers"},
	{FrontDeskWrite, "office", "Run the front desk"},

	{EmployeesRead, "hr", "View employee records"},
	{EmployeesWrite, "hr", "Manage employee records"},
	{LeaveApprove, "hr", "Approve or reject leave requests"},
	{PayrollRead, "hr", "View payroll"},
	{PayrollWrite, "hr", "Run payroll"},
	{StaffAttend, "hr", "Mark staff attendance"},

	{LibraryRead, "operations", "View the library catalogue"},
	{LibraryWrite, "operations", "Manage titles, copies and loans"},
	{TransportRead, "operations", "View routes and allocations"},
	{TransportWrite, "operations", "Manage routes, stops and vehicles"},
	{HostelRead, "operations", "View hostel occupancy"},
	{HostelWrite, "operations", "Manage hostel allocations"},
	{InventoryRead, "operations", "View stores and inventory"},
	{InventoryWrite, "operations", "Manage stores and inventory"},
	{AssetsWrite, "operations", "Manage fixed assets"},

	{HealthRead, "welfare", "View health records"},
	{HealthWrite, "welfare", "Maintain health records"},
	{DisciplineWrite, "welfare", "Record disciplinary actions"},
	{CounselingRead, "welfare", "View counseling notes"},

	{AnnouncementsWrite, "comms", "Publish announcements"},
	{MessagesSend, "comms", "Send SMS, email and push messages"},
	{MessagesReadAll, "comms", "Read messages between staff and families"},

	{InstitutionRead, "institution", "View institution profile"},
	{InstitutionWrite, "institution", "Edit institution profile"},
	{CampusesWrite, "institution", "Manage campuses"},
	{SettingsWrite, "institution", "Change module settings"},
	{IntegrationsWrite, "institution", "Configure integrations"},

	{UsersRead, "access", "View users"},
	{UsersWrite, "access", "Invite, edit and suspend users"},
	{RolesRead, "access", "View roles and permissions"},
	{RolesWrite, "access", "Create roles and change grants"},
	{SessionsRevoke, "access", "Revoke active sessions"},

	{AuditRead, "admin", "Read the audit log"},
	{JobsRead, "admin", "Inspect background jobs and queues"},
	{JobsEnqueue, "admin", "Trigger background jobs"},
	{ReportsRead, "admin", "View reports and analytics"},

	{PlatformTenantsRW, "platform", "Manage tenant institutions"},
	{PlatformPlansRW, "platform", "Manage subscription plans"},

	{SelfProfileRead, "self", "View own profile"},
	{SelfProfileWrite, "self", "Edit own profile and password"},
	{SelfChildrenRead, "self", "View own children (guardian)"},
	{SelfAttendanceRead, "self", "View own attendance"},
	{SelfFeesRead, "self", "View own fees and invoices"},
	{SelfWalletRead, "self", "View own wallet balance and history"},
	{StatusPost, "status", "Post a class status (photo or short video) to own sections, classes or the school"}, // feature:communication.class_status
	{StatusManage, "status", "Every class status in the school: approve, delete, pin, and the settings"},        // feature:communication.class_status
	{StatusPostSchool, "status", "Post a status as the school, with its name and logo"},                         // feature:communication.class_status
	{HelpDeskRead, "help", "View Helpdesk"},                                                                     // feature:help.helpdesk
	{HelpDeskWrite, "help", "Manage Helpdesk"},                                                                  // feature:help.helpdesk
	{CommsMailRead, "comms", "View Inbox"},                                                                      // feature:communication.inbox
	{CommsMailWrite, "comms", "Manage Inbox"},                                                                   // feature:communication.inbox
	{CommsMailManage, "comms", "View Mail addresses"},                                                           // feature:communication.mail_addresses
	{CommsConnectRead, "comms", "View Yajur Connect"},                                                           // feature:communication.yajur_connect
	{CommsConnectWrite, "comms", "Manage Yajur Connect"},                                                        // feature:communication.yajur_connect
	{CommsWebFormsWrite, "comms", "Create and change website forms"},                                            // feature:communication.website_forms
	{CommsWebFormsPublish, "comms", "See the Put on website code for website forms"},                            // feature:communication.website_forms
	{CommsWebFormsDelete, "comms", "Delete website forms and their questions"},                                  // feature:communication.website_forms
	{CommsWebFormsToggle, "comms", "Open or close a website form (Taking responses)"},                           // feature:communication.website_forms
	{GalleryPost, "gallery", "Post gallery albums to the sections you are class teacher of"},                    // feature:communication.gallery_albums
	{GalleryPostAny, "gallery", "Post gallery albums to anyone: whole school, chosen classes or sections"},      // feature:communication.gallery_albums
	{CommsSmsRead, "comms", "View SMS"},                                                                         // feature:communication.sms
	{CommsSmsWrite, "comms", "Manage SMS"},                                                                      // feature:communication.sms
}

// Role is a seeded system role and the keys it grants.
type Role struct {
	Key         string
	Name        string
	Permissions []string
}

/*
SellerAdmin is the software vendor's own back office.

	It is platform-wide like super_admin, and deliberately far narrower. The
	vendor provisions tenants, prices plans, watches adoption and reproduces
	faults; none of that requires reading a child's marks, medical notes or
	guardian's phone number, and holding those rights "just in case" is what the
	DPDP Act prices at up to ₹250 crore.

	Reaching a school's actual records is possible but never implicit: it takes
	a deliberate, time-boxed impersonation that the school can see in its own
	audit trail.
*/
var SellerAdminPermissions = []string{
	PlatformTenantsRW, PlatformPlansRW,
	// Enough of a school's shape to support and bill it — its name, plan and
	// headcount — and nothing about the people inside it.
	InstitutionRead, ReportsRead,
	// The seller's own mail server and SMS channel, through which every
	// school's password-reset links are sent. A platform account reaches
	// only the platform's rows through the integrations handlers -- its
	// institution is NULL -- so this is not a key into any school's setup.
	IntegrationsWrite,
	SelfProfileRead, SelfProfileWrite,
}

/*
SupportAdminPermissions is the vendor's support desk, one shelf below
SellerAdmin.

	A support engineer reproduces a fault: they need to see that a school
	exists, that its jobs are running and what its audit trail says happened.
	They do not need the enquiry list or the fee ledger to do that, and
	seller_admin's tenant and plan rights are a commercial function, not a
	support one.

	Like every other platform role it is Restricted, so it is held to exactly
	the keys below rather than inheriting a school's records by belonging to
	no school.
*/
var SupportAdminPermissions = []string{
	InstitutionRead, ReportsRead, JobsRead, AuditRead,
	SelfProfileRead, SelfProfileWrite,
}

/*
optionalRoles are seeded on request rather than into every new school.

	Most Indian K-12 schools do not have a discipline officer, an examination
	controller and a hostel warden as distinct people — one senior teacher does
	all three. Seeding twenty-two roles into a forty-child school gives the
	person setting it up twenty-two decisions to make and no way to tell which
	ones matter.

	These stay available as one-click presets; they are simply not part of a
	fresh school's opening position. Schools already running keep every role
	they have: SeedInstitution re-seeds any role that already exists, so this
	list changes what a new tenant starts with and nothing else.
*/
// A head of department is not optional any more. Timetable assignment,
// cover, faculty allocation and leave approval were all moved to that desk,
// and a role a school has to create before any of them work is a feature
// nobody finds. Eight of the nine schools on this installation had no hod
// row at all.
var optionalRoles = map[string]bool{
	"board_member":  true,
	"support_admin": true, "vice_principal": true, "it_admin": true,
	"exam_controller": true, "front_office": true, "operations": true,
	"librarian": true, "transport_manager": true, "hostel_warden": true,
	"driver": true, "counsellor": true, "nurse": true,
	"discipline_officer": true, "activity_coord": true,
}

// IsDefault reports whether a role is seeded into a newly provisioned school.
func IsDefault(roleKey string) bool { return !optionalRoles[roleKey] }

// SystemRoles mirrors the role set production seeds per institution.
var SystemRoles = []Role{
	// The LMS Admin's course screens read through routes guarded by
	// academics.timetable.read (worker routes/teaching/lms.ts). Its catalogue
	// feature alone does not carry that, and a hand edit to the generated
	// provision_seed.ts was wiped on the next regeneration (2026-10-15), so the
	// grant lives here, where scripts/d1/tenant_seed reads it.
	{"lms_admin", "LMS Admin", []string{CommsMailRead, CommsMailWrite, "academics.timetable.read"}},
	{"seller_admin", "Seller Admin", SellerAdminPermissions},
	{"support_admin", "Support Admin", SupportAdminPermissions},
	{"institution_admin", "Institution Admin / Principal", keysExcept(PlatformTenantsRW, PlatformPlansRW)},
	// A vice principal or academic coordinator runs teaching and learning
	// without running the school: they own the timetable, the exam cycle and
	// academic monitoring, and hold no finance, HR or access rights at all.
	// Larger schools were previously forced to hand out institution_admin for
	// this, which is every fee record and every salary as a side effect.
	{"vice_principal", "Vice Principal / Academic Coordinator", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		// A joining is an academic and pastoral decision as much as a
		// financial one, and a vice principal already carries the timetable
		// and the roll it lands in.
		// The approver has to be able to read what they are approving: the
		// grid drops an approve toggle on a group the role cannot view.
		AdmissionsRead,
		AdmissionsApprove,
		StudentsRead, StudentsReadAll, AcademicsRead, AcademicsWrite,
		TimetableRead, TimetableWrite,
		// Reads every register and may amend any of them: approving a
		// correction is a write against a section they do not teach.
		AttendanceRead, AttendanceReadAll, AttendanceWrite, AttendanceWriteAny,
		ExamsRead, ExamsWrite, ExamsApprove, MarksWrite, ReportCardsGenerate, HomeworkWrite,
		DisciplineWrite, EmployeesRead, ReportsRead, AnnouncementsWrite,
		Class360Read,
		SelfProfileRead, SelfProfileWrite}},
	{"it_admin", "IT Administrator", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		UsersRead, UsersWrite, RolesRead, RolesWrite, SessionsRevoke,
		AuditRead, JobsRead, JobsEnqueue, IntegrationsWrite, SettingsWrite,
		InstitutionRead, SelfProfileRead, SelfProfileWrite}},
	// A department head reads across their department and approves within it,
	// but does not administer the institution. The department *boundary* is not
	// expressed here — these are capabilities; internal/scope narrows the rows.
	/* A head of department teaches.

	   The role held every capability for running a department and none for
	   doing the job inside it, so a HOD who takes Maths for 6-B reached the
	   Homework screen — the catalogue grants it — and got the STUDENT's
	   version, because the screen decides what to show from
	   academics.homework.write and the role did not have it. A Turn-in button,
	   on a teacher's screen, which the endpoint then refused with "only a
	   student or their guardian can submit homework".

	   HomeworkWrite and AttendanceWrite are what the classroom half of the job
	   needs. Every HOD in an Indian school still has a timetable; a role that
	   assumes otherwise describes an administrator, not a head of department. */
	// No AttendanceWrite (owner, 2026-10-19: "no need of attendance if they are
	// not a class teacher"): a HOD who runs a class also holds Class Teacher,
	// which carries it, so Take attendance shows for them and no one else.
	{"hod", "HOD / Department Head", []string{
		CommsSmsWrite,  // feature:communication.sms
		CommsSmsRead,   // feature:communication.sms
		CommsMailWrite, // feature:communication.inbox
		CommsMailRead,  // feature:communication.inbox
		StudentsRead, AcademicsRead, AcademicsWrite, TimetableRead, TimetableWrite,
		AttendanceRead, HomeworkWrite,
		ExamsRead, ExamsApprove, MarksWrite, ReportsRead,
		EmployeesRead, LeaveApprove, AnnouncementsWrite, Class360Read,
		/* What their own teachers said to families, and what families said
		   back. A head answering for a subject has to be able to see the
		   conversation that led to a complaint; the scope resolver narrows it
		   to their department, so this is not the school's whole postbag. */
		MessagesReadAll,
		SelfProfileRead, SelfProfileWrite}},
	// Operations covers every specialism; the sub-role a user actually performs
	// is decided by which of these they are granted, not by a separate role.
	{"operations", "Operations Staff", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll,
		LibraryRead, LibraryWrite, TransportRead, TransportWrite,
		HostelRead, HostelWrite, InventoryRead, InventoryWrite, AssetsWrite,
		HealthRead, SelfProfileRead, SelfProfileWrite}},
	// DisciplineWrite, but not StudentsWrite. A subject teacher records "did
	// not bring the notebook, third time" and "helped a classmate who had been
	// ill" as a matter of course; editing the child's record, or agreeing the
	// accommodations for one who needs them, is the class teacher's job.
	//
	// NO ATTENDANCE, NO CLASS 360, NO REPORT CARDS BY DEFAULT (owner,
	// 2026-10-16, testing a subject teacher login: "why does a subject
	// teacher have attendance... let me remove that... no need of report
	// card also"). All three used to sit in this role's own grant, which
	// made every subject teacher a class teacher whether they were one or
	// not: a menu of screens for a section they do not run, most of them a
	// dead end the moment they were opened. Being a section's class teacher
	// is a fact about the section, not a role somebody is given by default —
	// it is the separate "class_teacher" role below, additive on top of this
	// one, picked for whoever actually is. A subject teacher's own view of a
	// child is the "class_teacher" role below, additive on top of this one,
	// picked for whoever actually is a class teacher. A subject teacher's own
	// view of a child is Student progress (faculty.my_classes.student_progress),
	// their own subject only — not Class 360, which is the class teacher's
	// whole-class, every-subject view.
	{"faculty", "Faculty / Teacher", []string{
		GalleryPost,                   // feature:communication.gallery_albums
		CommsMailRead, CommsMailWrite, // feature:communication.inbox
		StatusPost, // feature:communication.class_status
		StudentsRead, AcademicsRead, TimetableRead,
		ExamsRead, MarksWrite, HomeworkWrite, AnnouncementsWrite, DisciplineWrite,
		SelfProfileRead, SelfProfileWrite}},
	/* SUBJECT HEAD (owner, 2026-10-19): not a department head; the person
	   heading one subject across every grade. Given automatically when the
	   principal picks them as a subject's head, removed when they head
	   nothing, and additive on top of whatever they already are (HOD or
	   teacher). */
	{"subject_head", "Subject Head", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		SubjectHead, AcademicsRead, TimetableRead, HomeworkWrite, ExamsRead,
		AnnouncementsWrite, SelfProfileRead, SelfProfileWrite}},
	{"class_teacher", "Class Teacher", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		StatusPost,     // feature:communication.class_status
		GalleryPost,    // feature:communication.gallery_albums
		StudentsRead, StudentsWrite, AcademicsRead, TimetableRead,
		AttendanceRead, AttendanceWrite, ExamsRead, MarksWrite,
		ReportCardsGenerate, HomeworkWrite, DisciplineWrite, Class360Read,
		SelfProfileRead, SelfProfileWrite}},
	// AttendanceRead is what the endpoints gate on; AttendanceReadAll only
	// widens the rows they return. This role held the widener without the
	// opener, so its institution-wide attendance access resolved to a 403 on
	// every attendance endpoint and the .all grant did nothing at all.
	// ExamsApprove (owner, 2026-10-19: "there is a role Examination
	// Controller... for that person that feature should be there" --
	// scheduling a question-paper deadline is gated on ExamsApprove, the
	// same permission question-paper approval already uses, and this
	// role never held it, so its own exam screen had no deadline panel.
	{"exam_controller", "Examination Controller", []string{
		CommsMailWrite, // feature:communication.inbox
		CommsMailRead,  // feature:communication.inbox
		StudentsRead, StudentsReadAll, AttendanceRead, AttendanceReadAll,
		AcademicsRead, ExamsRead, ExamsWrite, ExamsApprove, MarksWrite,
		ReportCardsGenerate, ReportsRead, Class360Read, SelfProfileRead, SelfProfileWrite}},
	{"finance", "Accounts & Finance", []string{
		CommsMailRead, CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, FeesRead, FeesWrite, InvoicesRead, InvoicesWrite,
		PaymentsRead, PaymentsWrite, RefundsWrite, FinanceExport, WalletRead, WalletManage, ReportsRead,
		SelfProfileRead, SelfProfileWrite}},
	/* TransportRead, because the desk is where the bus is asked for.

	   A parent says which stop they live at while filling in the admission
	   form, and enrolment can now put the child on a route there and then. The
	   route and stop pickers read the transport lists, which sit behind
	   TransportRead -- a permission this role did not hold, so the dropdowns
	   would have rendered empty with no error and the clerk would have enrolled
	   the child with no bus, exactly as before.

	   Read only. The desk still cannot add a bus, price a stop or change a
	   route; it can see which routes exist and put a child on one, which is
	   the job it is being asked to do. */
	{"admissions", "Admissions & Front Office", []string{
		CommsMailRead, CommsMailWrite, // feature:communication.inbox
		FrontDeskRead, FrontDeskWrite,
		AcademicsRead, AdmissionsRead, AdmissionsWrite, StudentsRead, StudentsWrite,
		/* The whole roll, because the office admits into all of it.

		   StudentsRead without the widener resolves to the caller's OWN
		   children — the narrowing that makes a parent see one child — and an
		   admissions clerk has none on the roll. So Student 360 answered "No
		   student matches" for every search, and the office that hands a family
		   their login could not reach a single family to hand it to.

		   Read, not write-any: they already held StudentsWrite, which is what
		   admitting a child needs. This only lets them find the child they have
		   just admitted. */
		StudentsReadAll,
		TransportRead,
		SelfProfileRead, SelfProfileWrite}},
	// The receptionist could read the school and write nothing, which made the
	// role unable to do the one job it has: sign a visitor in.
	{"front_office", "Receptionist / Front Office", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, AdmissionsRead, StudentsRead, FrontDeskRead, FrontDeskWrite,
		/* The receptionist is who puts the school's own notices up, so the
		   front office posts as the school in Class Status. StatusPost is the
		   group's view rung (model.go): the manage rung implies it. */
		StatusPost, StatusPostSchool, // feature:communication.class_status
		SelfProfileRead, SelfProfileWrite}},
	/* HR keeps the record; the school decides the leave.

	   LeaveApprove was here, so a leave request went to HR as well as to the
	   head of department and the principal, and HR was told about every one of
	   them. Whether a teacher can be spared on Thursday is a timetable
	   question — who covers the class — and that is the department's to answer
	   and the principal's to overrule. HR still holds every consequence of the
	   decision: the balance, the loss of pay, the payslip that follows. */
	/* THE PERSON WHO SIGNS OFF AND NEVER TOUCHES A KEYBOARD.

	   A trustee or board member asks one question of this product — where is
	   the money going, across every campus — and must be able to answer it
	   without being able to change anything. Every grant here is a read. No
	   FeesWrite, no PaymentsWrite, no RefundsWrite, no messaging: a board that
	   can take a fee is a board that will be asked to, and the role stops
	   being oversight.

	   StudentsReadAll and AttendanceReadAll rather than the scoped forms,
	   because a board reads the whole school and not a section of it; the
	   campus reach comes from the grant itself — a user_roles row with a NULL
	   campus_id spans every campus (see internal/scope). Optional, not seeded
	   into every school: most schools have no board, and the ones that do add
	   it from the Roles screen in one click. */
	/* MONEY, AND THE TRAIL BEHIND IT.

	   The five screens a board holds are all money: where it goes, the fee
	   overview, collections and dues, the reports and the audit trail. The
	   grant carried far more than that -- every child, every register, the
	   staff list -- none of which had a screen to appear on, so it surfaced in
	   exactly one place: the attention panel, which told a trustee that
	   sixteen registers were unmarked and offered them a button they had no
	   right to press.

	   A board asks whether the school is solvent and whether the money was
	   spent as agreed. It does not need to know which child was away on
	   Tuesday, and under the DPDP Act a permission with no screen behind it is
	   collection without a purpose. Students, attendance and the staff list
	   come off. */
	{"board_member", "Board / Trustee", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		InstitutionRead, AcademicsRead,
		FeesRead, InvoicesRead, PaymentsRead, WalletRead, PayrollRead, InventoryRead,
		ReportsRead, AuditRead, JobsRead, SelfProfileRead, SelfProfileWrite}},
	{"hr", "HR & Payroll", []string{
		CommsMailRead, CommsMailWrite, // feature:communication.inbox
		AcademicsRead, EmployeesRead, EmployeesWrite, PayrollRead, PayrollWrite,
		StaffAttend, ReportsRead, SelfProfileRead, SelfProfileWrite}},
	{"librarian", "Librarian", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, LibraryRead, LibraryWrite, SelfProfileRead, SelfProfileWrite}},
	{"hostel_warden", "Hostel Warden", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, HostelRead, HostelWrite, DisciplineWrite,
		SelfProfileRead, SelfProfileWrite}},
	{"transport_manager", "Transport Manager", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, TransportRead, TransportWrite, SelfProfileRead, SelfProfileWrite}},
	{"driver", "Driver / Bus Attendant", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		TransportRead, SelfProfileRead, SelfProfileWrite}},
	{"counsellor", "Counsellor", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, CounselingRead, HealthRead, SelfProfileRead, SelfProfileWrite}},
	{"nurse", "Nurse / Clinic", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, HealthRead, HealthWrite, SelfProfileRead, SelfProfileWrite}},
	{"discipline_officer", "Discipline Officer", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, DisciplineWrite, SelfProfileRead, SelfProfileWrite}},
	{"activity_coord", "Activity / Sports Coordinator", []string{
		CommsMailRead,  // feature:communication.inbox
		CommsMailWrite, // feature:communication.inbox
		AcademicsRead, StudentsRead, StudentsReadAll, AnnouncementsWrite, SelfProfileRead, SelfProfileWrite}},
	{"student", "Student", []string{
		SelfProfileRead, SelfProfileWrite, SelfAttendanceRead, SelfFeesRead, SelfWalletRead, TimetableRead}},
	{"parent", "Parent / Guardian", []string{
		// View-only identity (Yajur, 2026-11-20): SelfProfileRead but NOT
		// SelfProfileWrite -- a parent reads their own profile and does not edit
		// their name, phone or email; the office owns the record. Password
		// self-change is a separate 'auth'-gated endpoint and is unaffected.
		// TimetableRead: the child's week. The scope predicate narrows it to the
		// sections their children sit in (Resolved.TimetablePredicate).
		SelfProfileRead, SelfChildrenRead, SelfAttendanceRead, SelfFeesRead, SelfWalletRead, TimetableRead}},
}

func keysExcept(excluded ...string) []string {
	skip := make(map[string]struct{}, len(excluded))
	for _, e := range excluded {
		skip[e] = struct{}{}
	}
	out := make([]string, 0, len(All))
	for _, p := range All {
		if _, ok := skip[p.Key]; !ok {
			out = append(out, p.Key)
		}
	}
	return out
}
