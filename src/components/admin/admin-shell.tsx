import Link from "@/components/ui/app-link";
import { LayoutDashboard, FileText, Megaphone, LogOut, CreditCard, Wallet, Undo2, DatabaseBackup, KeyRound, TrendingUp, Mail, Receipt, Users, UserCog, Menu, PiggyBank, ScrollText, MessageSquare, BookOpen, CalendarClock, Sparkles, Inbox, LineChart, MailCheck, Image as ImageIcon, MonitorCheck, PackageCheck, Clapperboard, Activity } from "lucide-react";
import { superAdminSignOut } from "@/app/actions/admin";
import { AdminSidebarFrame } from "@/components/admin/admin-sidebar-frame";

const GROUPS: { title: string; items: { href: string; label: string; icon: React.ComponentType<{ className?: string }> }[] }[] = [
  {
    title: "Platform",
    items: [
      { href: "/admin", label: "Overview", icon: LayoutDashboard },
      { href: "/admin/accounts", label: "Accounts", icon: Users },
      { href: "/admin/growth", label: "Growth", icon: LineChart },
      { href: "/admin/usage", label: "Usage", icon: Activity },
      { href: "/admin/outreach", label: "Outreach", icon: Mail },
      { href: "/admin/sequence", label: "Email sequence", icon: MailCheck },
      { href: "/admin/trials", label: "Free trials", icon: Sparkles },
      { href: "/admin/broadcast", label: "Broadcast", icon: Megaphone },
      { href: "/admin/sms", label: "SMS records", icon: MessageSquare },
      { href: "/admin/emails", label: "Emails", icon: Inbox },
    ],
  },
  {
    title: "Money",
    items: [
      { href: "/admin/pricing", label: "Pricing", icon: CreditCard },
      { href: "/admin/revenue", label: "Revenue", icon: TrendingUp },
      { href: "/admin/renewals", label: "Renewals", icon: CalendarClock },
      { href: "/admin/payments", label: "Payments", icon: Wallet },
      { href: "/admin/refunds", label: "Refunds", icon: Undo2 },
      { href: "/admin/receipts", label: "Receipts", icon: Receipt },
    ],
  },
  {
    title: "System",
    items: [
      { href: "/admin/content", label: "Site content", icon: FileText },
      { href: "/admin/backups", label: "Backups", icon: DatabaseBackup },
      { href: "/admin/bibles", label: "Bibles (Live)", icon: BookOpen },
      { href: "/admin/stock", label: "Backgrounds (Live)", icon: ImageIcon },
      { href: "/admin/media-trials", label: "WorshipHQ Live", icon: MonitorCheck },
      { href: "/admin/live-releases", label: "Live versions", icon: PackageCheck },
      { href: "/admin/live-ad", label: "Live panel", icon: Clapperboard },
      { href: "/admin/access", label: "Access log", icon: KeyRound },
      { href: "/admin/team", label: "Admin team", icon: UserCog },
    ],
  },
];

/** The WorshipHQ logo sits on a white tile, because the logo is dark on white. */
function Brand() {
  return (
    <Link href="/admin" className="block rounded-xl bg-white px-3 py-2 transition-opacity hover:opacity-90 group-data-[collapsed=true]/side:hidden" aria-label="WorshipHQ admin home">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo2.png" alt="WorshipHQ" className="h-9 w-auto" />
    </Link>
  );
}

function NavLinks({ isOwner = false }: { isOwner?: boolean }) {
  // Money is the owner's private book. Hidden entirely from an admin SuperAdmin, and the page
  // itself refuses them too - the link is a convenience, never the guard.
  const groups = isOwner
    ? GROUPS.map((g) =>
      g.title === "Money"
        ? { ...g, items: [...g.items, { href: "/admin/audit", label: "Audit logs", icon: ScrollText }, { href: "/admin/money", label: "My money", icon: PiggyBank }] }
        : g)
    : GROUPS;
  return (
    <nav aria-label="Admin" className="space-y-5">
      {groups.map((g) => (
        <div key={g.title}>
          <div className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 group-data-[collapsed=true]/side:hidden">{g.title}</div>
          <div className="mx-2 mb-1.5 hidden border-t border-white/10 group-data-[collapsed=true]/side:block" aria-hidden />
          <div className="space-y-0.5">
            {g.items.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                title={n.label}
                className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-300 transition-colors hover:bg-white/5 hover:text-white group-data-[collapsed=true]/side:justify-center group-data-[collapsed=true]/side:px-0"
              >
                <n.icon className="size-4 shrink-0 text-slate-400" />
                <span className="truncate group-data-[collapsed=true]/side:sr-only">{n.label}</span>
              </Link>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}

function SignOut() {
  return (
    <form action={superAdminSignOut}>
      <button
        type="submit"
        title="Sign out"
        className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-400 transition-colors hover:bg-red-500/10 hover:text-red-300 group-data-[collapsed=true]/side:justify-center group-data-[collapsed=true]/side:px-0"
      >
        <LogOut className="size-4 shrink-0" />
        <span className="group-data-[collapsed=true]/side:sr-only">Sign out</span>
      </button>
    </form>
  );
}

export function AdminShell({
  children,
  isOwner = false,
}: {
  /** Kept so existing pages do not need to change. Not shown. */
  email?: string;
  /** Owner-only items are not rendered for an admin SuperAdmin (the partner). The pages refuse them
   *  anyway via requireSuperAdminOwner, but a link they can see and not open invites questions. */
  isOwner?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="lg:flex">
      {/* Sidebar on large screens */}
      <AdminSidebarFrame>
        <Brand />
        <div className="flex-1"><NavLinks isOwner={isOwner} /></div>
        <SignOut />
      </AdminSidebarFrame>

      {/* Menu on small screens */}
      <header className="border-b border-white/10 bg-[#0a0e13] px-4 py-3 lg:hidden">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
            <Brand />
            <span className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm text-slate-200 group-open:bg-white/5">
              <Menu className="size-4" /> Menu
            </span>
          </summary>
          <div className="mt-4 space-y-4 pb-2">
            <NavLinks isOwner={isOwner} />
            <SignOut />
          </div>
        </details>
      </header>

      <div className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1800px] px-4 py-6 sm:px-6 lg:px-8">
          <main id="main-content" tabIndex={-1} className="outline-none [color-scheme:dark] [&_option]:bg-slate-800 [&_option]:text-slate-100">{children}</main>
        </div>
      </div>
    </div>
  );
}

export function AdminCard({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`rounded-2xl border border-white/10 bg-white/[0.03] ${className}`}>
      {children}
    </div>
  );
}
