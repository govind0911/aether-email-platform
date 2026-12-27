"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, FileText, LayoutDashboard, Send, Settings, Sparkles, Table2, Users } from "lucide-react";
import type { NavItem } from "@/lib/nav";

const ICONS = { overview: LayoutDashboard, contacts: Users, sheets: Table2, templates: FileText, ai: Sparkles, campaigns: Send, activity: Activity, settings: Settings } as const;

export function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1.5 overflow-x-auto pb-1 md:flex-col md:gap-0.5 md:overflow-visible md:pb-0" aria-label="Main">
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`group relative flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-[13px] transition-colors ${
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
