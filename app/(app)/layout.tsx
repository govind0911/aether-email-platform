import { LogOut } from "lucide-react";
import { Logo } from "@/components/brand";
import { NavLinks } from "@/components/nav-links";
import { requireUser } from "@/lib/auth/current-user";
import { NAV_ITEMS } from "@/lib/nav";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const initial = (user.name ?? user.email).trim().charAt(0).toUpperCase();
  return (
    <div className="min-h-screen md:flex">
      <aside className="border-b border-line bg-surface md:sticky md:top-0 md:flex md:h-screen md:w-60 md:shrink-0 md:flex-col md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-4 pb-2 pt-3.5 md:px-5 md:pb-4 md:pt-5">
          <Logo variant="compact" height={34} />
          <form action="/api/auth/logout" method="post" className="md:hidden">
            <button type="submit" className="btn btn-sm" aria-label="Sign out"><LogOut size={14} strokeWidth={1.9} aria-hidden />Sign out</button>
          </form>
        </div>
        <div className="px-3 pb-2 sm:px-4 md:flex-1 md:overflow-y-auto md:px-3 md:pb-3">
          <NavLinks items={NAV_ITEMS} />
        </div>
        <div className="hidden border-t border-line p-3 md:block">
          <div className="flex items-center gap-2.5 rounded-lg px-3 py-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[13px] font-bold text-accent" aria-hidden>{initial}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold text-ink">{user.name ?? "Signed in"}</div>
              <div className="truncate text-xs text-muted" title={user.email}>{user.email}</div>
            </div>
          </div>
          <form action="/api/auth/logout" method="post" className="mt-1">
            <button type="submit" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium text-muted transition-colors hover:bg-slate-100 hover:text-ink">
              <LogOut size={15} strokeWidth={1.8} aria-hidden />
              Sign out
            </button>
          </form>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-3 py-5 sm:px-5 sm:py-6 md:px-10 md:py-8">{children}</main>
    </div>
  );
}
