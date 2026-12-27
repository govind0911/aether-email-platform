// Sidebar registry. Add an item here only when its page is fully functional.
export type NavItem = { href: string; label: string; icon: "overview" | "contacts" | "sheets" | "templates" | "ai" | "campaigns" | "activity" | "settings" };

export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Overview", icon: "overview" },
  { href: "/contacts", label: "Contacts", icon: "contacts" },
  { href: "/sheets", label: "Google Sheets", icon: "sheets" },
  { href: "/templates", label: "Templates", icon: "templates" },
  { href: "/ai-studio", label: "AI Studio", icon: "ai" },
  { href: "/campaigns", label: "Campaigns", icon: "campaigns" },
  { href: "/activity", label: "Activity", icon: "activity" },
  { href: "/settings", label: "Settings", icon: "settings" },
];
