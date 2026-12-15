import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard,
  Users,
  CalendarCheck2,
  HandCoins,
  CalendarDays,
  HandHelping,
  MessageSquare,
  BellRing,
  Wallet,
  Wheat,
  Settings,
  UserRoundPlus,
  ClipboardList,
  Heart,
  Users2,
  Target,
  History,
  BarChart3,
  Cake,
  Megaphone,
  BookUser,
  Calendar,
  ScrollText,
  BookMarked,
  Package,
  Receipt,
  DoorOpen,
  BookHeart,
  Sparkles,
  HeartHandshake,
  PiggyBank,
  CalendarClock,
  Crown,
  Baby,
  Sun,
  Download,
  Droplets,
  ScanFace,
  Landmark,
  ClipboardCheck,
  WalletMinimal,
  BriefcaseBusiness,
  Banknote,
  Bus,
  Wrench, Award, Church } from "lucide-react";

export interface NavItem {
  /** Coarse group (legacy). Gating now uses the fine section - see navSection(). */
  key: string;
  label: string;
  href: string;
  icon: LucideIcon;
  badge?: string;
  /** Fine section key for permission gating; defaults to the last href segment. */
  section?: string;
}

/** The fine section key a nav item gates on. Dashboard is always allowed. */
export function navSection(item: NavItem): string {
  if (item.section) return item.section;
  if (item.href === "/app") return "dashboard";
  return item.href.split("/").pop() || item.key;
}

export interface NavSection {
  title?: string;
  items: NavItem[];
}

export const nav: NavSection[] = [
  {
    items: [
      { key: "dashboard", label: "Dashboard", href: "/app", icon: LayoutDashboard },
      { key: "dashboard", label: "Reports", href: "/app/reports", icon: BarChart3 },
      { key: "dashboard", label: "My pay", href: "/app/my-pay", icon: WalletMinimal, section: "my-pay" },
    ],
  },
  {
    title: "Congregation",
    items: [
      { key: "people", label: "People", href: "/app/people", icon: Users },
      { key: "people", label: "Leaders", href: "/app/leaders", icon: Crown },
      { key: "attendance", label: "Attendance", href: "/app/attendance", icon: CalendarCheck2 },
      { key: "attendance", label: "Devices", href: "/app/devices", icon: ScanFace, section: "attendance" },
      { key: "events", label: "Events", href: "/app/events", icon: CalendarDays },
      { key: "events", label: "Calendar", href: "/app/calendar", icon: Calendar },
      { key: "people", label: "Groups", href: "/app/groups", icon: Users2 },
      { key: "people", label: "Visitors", href: "/app/visitors", icon: UserRoundPlus },
      { key: "people", label: "Baptisms", href: "/app/baptisms", icon: Droplets, section: "people" },
      { key: "people", label: "Birthdays", href: "/app/birthdays", icon: Cake },
      { key: "people", label: "Directory", href: "/app/directory", icon: BookUser },
      { key: "events", label: "Bookings", href: "/app/bookings", icon: DoorOpen },
      { key: "volunteers", label: "Rosters", href: "/app/rosters", icon: CalendarClock },
    ],
  },
  {
    title: "Finance & giving",
    items: [
      { key: "accounting", label: "Accounting", href: "/app/accounting", icon: Wallet },
      { key: "giving", label: "Giving", href: "/app/giving", icon: HandCoins },
      { key: "giving", label: "Service income", href: "/app/service-income", icon: ClipboardCheck },
      { key: "giving", label: "Day Born (Kofi ne Ama)", href: "/app/dayborn", icon: Sun },
      { key: "giving", label: "Pledges", href: "/app/pledges", icon: Target },
      { key: "giving", label: "Past records", href: "/app/past-records", icon: History },
      { key: "harvest", label: "Harvest", href: "/app/harvest", icon: Wheat },
      { key: "accounting", label: "Expenses", href: "/app/expenses", icon: Receipt },
      { key: "accounting", label: "Money out", href: "/app/money-out", icon: Receipt, section: "expenses" },
      { key: "accounting", label: "Levies", href: "/app/levies", icon: Landmark },
      { key: "accounting", label: "Budgets", href: "/app/budgets", icon: PiggyBank },
      { key: "giving", label: "Welfare", href: "/app/welfare", icon: HandHelping },
    ],
  },
  {
    title: "Engagement",
    items: [
      { key: "communications", label: "Communications", href: "/app/communications", icon: MessageSquare },
      { key: "reminders", label: "Reminders", href: "/app/reminders", icon: BellRing, badge: "Auto" },
      { key: "people", label: "Follow-ups", href: "/app/follow-ups", icon: ClipboardList },
      { key: "people", label: "Prayer requests", href: "/app/prayer-requests", icon: Heart },
      { key: "communications", label: "Notices", href: "/app/notices", icon: Megaphone },
      { key: "events", label: "Sermons", href: "/app/sermons", icon: BookMarked },
      { key: "communications", label: "Devotionals", href: "/app/devotionals", icon: BookHeart },
      { key: "communications", label: "Testimonies", href: "/app/testimonies", icon: Sparkles },
      { key: "people", label: "Counseling", href: "/app/counseling", icon: HeartHandshake },
      { key: "giving", label: "Member score", href: "/app/member-score", icon: Award, section: "member-score" },
    ],
  },
  {
    title: "Organisation",
    items: [
      { key: "settings", label: "Assets", href: "/app/assets", icon: Package },
      { key: "settings", label: "Ministries", href: "/app/ministries", icon: Church, section: "ministries" },
      { key: "settings", label: "Staff", href: "/app/staff", icon: BriefcaseBusiness, section: "staff" },
      { key: "settings", label: "Payroll", href: "/app/payroll", icon: Banknote, section: "payroll" },
      { key: "settings", label: "Vehicles", href: "/app/vehicles", icon: Bus },
      // Every team member can report a fault, so the item shows for all (the plan lock still applies by route).
      { key: "settings", label: "Maintenance", href: "/app/maintenance", icon: Wrench, section: "dashboard" },
      { key: "settings", label: "Download data", href: "/app/export", icon: Download },
      { key: "settings", label: "Audit log", href: "/app/audit-log", icon: ScrollText },
      { key: "settings", label: "Settings", href: "/app/settings", icon: Settings },
    ],
  },
];
