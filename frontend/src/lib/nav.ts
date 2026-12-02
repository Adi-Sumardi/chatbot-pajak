import {
  BarChart3,
  FileText,
  Home,
  MessageSquare,
  ScanLine,
  Settings,
  UserCircle,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  adminOnly?: boolean;
  soon?: boolean;
}

/** Single source for the desktop sidebar and the mobile bottom nav. */
export const MAIN_NAV: NavItem[] = [
  { href: "/beranda", label: "Beranda", icon: Home },
  { href: "/chat", label: "Chat AI", icon: MessageSquare },
  { href: "/scanner", label: "Scanner OCR", icon: ScanLine },
  { href: "/documents", label: "Dokumen", icon: FileText },
  { href: "/reports", label: "Laporan", icon: BarChart3, soon: true },
];

export const ADMIN_NAV: NavItem[] = [{ href: "/admin", label: "Kelola User", icon: Users, adminOnly: true }];

export const SETTINGS_NAV: NavItem = { href: "/settings", label: "Pengaturan", icon: Settings };

/** Bottom nav on phones: five slots, scanner in the raised centre. */
export const MOBILE_NAV: NavItem[] = [
  { href: "/beranda", label: "Beranda", icon: Home },
  { href: "/chat", label: "Chat", icon: MessageSquare },
  { href: "/scanner", label: "Scan", icon: ScanLine },
  { href: "/documents", label: "Dokumen", icon: FileText },
  { href: "/settings", label: "Akun", icon: UserCircle },
];

export function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(href + "/");
}
