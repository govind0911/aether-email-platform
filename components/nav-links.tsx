"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, FileText, LayoutDashboard, Send, Settings, Sparkles, Table2, Users } from "lucide-react";
import type { NavItem } from "@/lib/nav";

const ICONS = { overview: LayoutDashboard, contacts: Users, sheets: Table2, templates: FileText, ai: Sparkles, campaigns: Send, activity: Activity, settings: Settings } as const;

export function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  return (
    <nav className="grid grid-cols-4 gap-1.5 pb-1 sm:flex sm:flex-wrap md:flex-col md:flex-nowrap md:gap-0.5 md:overflow-visible md:pb-0" aria-label="Main">
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`group relative flex min-h-14 flex-col items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 text-[10px] transition-colors sm:min-h-10 sm:flex-row sm:gap-2.5 sm:px-3 sm:text-[13px] md:justify-start ${
              active ? "bg-accent-soft font-semibold text-accent" : "font-medium text-muted hover:bg-slate-100 hover:text-ink"
            }`}
          >
            {active && <span className="absolute left-0 top-1/2 hidden h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-accent md:block" aria-hidden />}
            <Icon size={16} strokeWidth={active ? 2.1 : 1.8} aria-hidden />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
