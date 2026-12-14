import {
  BarChart3, Bot, CalendarDays, FileText, LayoutDashboard, Megaphone, MessagesSquare, NotebookPen, ScrollText, Send, Settings, Users,
  type LucideIcon,
} from 'lucide-react'

/* Yajur Connect's screens, by the original app's names and in its menu order
   and groups (owner, 2026-11-23). Yajur Connect is one entry in the main menu and opens as
   its own app with this as its left menu (owner, 2026-12-12: like Mail).
   Line icons from the same set as the rest of the menu (owner: "within our
   theme"). 'campaigns' and 'scheduled' stay valid keys so old links open
   Notice history. */
export type ConnectTabKey = 'overview' | 'chats' | 'send' | 'workbooks' | 'people' | 'templates' | 'history' | 'campaigns' | 'scheduled' | 'log' | 'insights' | 'events' | 'rules' | 'settings'

export const CONNECT_MENU: { key: ConnectTabKey; label: string; group: string; icon: LucideIcon; reader?: boolean; subtitle: string }[] = [
  { key: 'overview', label: 'Overview', group: 'Communication', icon: LayoutDashboard, reader: true, subtitle: "Today at a glance: replies waiting, notices sent and what is coming up." },
  { key: 'chats', label: 'Parent inbox', group: 'Communication', icon: MessagesSquare, reader: true, subtitle: "" },
  { key: 'send', label: 'Send a notice', group: 'Communication', icon: Send, subtitle: "Choose who receives it, personalise your message, then review before sending." },
  { key: 'workbooks', label: 'Daily workbooks', group: 'Communication', icon: NotebookPen, subtitle: "Each class-section has its own locked row — you can never pick the wrong grade. Attach the photo, verify, send." },
  { key: 'people', label: 'Students & parents', group: 'School directory', icon: Users, subtitle: "Find a student, check their guardian details, or message a parent." },
  { key: 'templates', label: 'Message templates', group: 'School directory', icon: FileText, reader: true, subtitle: "Approved starting points for school notices. Choose a template to make it yours." },
  { key: 'history', label: 'Notice history', group: 'Activity', icon: Megaphone, subtitle: "" },
  { key: 'log', label: 'Delivery log', group: 'Activity', icon: ScrollText, reader: true, subtitle: "Check what happened to each message, from submission to delivery." },
  { key: 'insights', label: 'Insights', group: 'Activity', icon: BarChart3, reader: true, subtitle: "Understand message delivery and see what needs your attention." },
  { key: 'events', label: 'Events & reminders', group: 'Activity', icon: CalendarDays, subtitle: "Plan school events and keep parents informed at the right time." },
  { key: 'rules', label: 'Auto-replies', group: 'Workspace', icon: Bot, subtitle: "Automatic answers to common parent messages." },
  { key: 'settings', label: 'Settings', group: 'Workspace', icon: Settings, subtitle: "Manage your account, team, connections and workspace preferences." },
]

/** The feature slug the main menu lifts out of Communication into its own group. */
export const CONNECT_SLUG = 'yajur_connect'
