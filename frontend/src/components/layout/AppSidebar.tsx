"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, MoreVertical, Settings } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-context";
import { ADMIN_NAV, MAIN_NAV, SETTINGS_NAV, isActive, type NavItem } from "@/lib/nav";
import { initials, isAdminRole, roleLabel } from "@/lib/roles";
import { BrandMark } from "./BrandMark";
import { LogoutDialog } from "./LogoutDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-11 items-center gap-3 rounded-xl px-3.5 text-sm transition-colors",
        active ? "bg-sidebar-primary font-bold text-white" : "font-semibold text-navy-muted hover:bg-white/[0.07] hover:text-white"
      )}
    >
      <item.icon className="size-[19px] shrink-0" />
      <span className="flex-1">{item.label}</span>
      {item.soon && (
        <span className="rounded-full border border-gold/60 px-[7px] py-px text-[11px] font-bold text-gold">Segera</span>
      )}
    </Link>
  );
}

export default function AppSidebar() {
  const pathname = usePathname();
  const { user } = useAuth();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const admin = isAdminRole(user?.role);

  return (
    <nav
      aria-label="Menu utama"
      className="hidden h-dvh w-[264px] shrink-0 flex-col gap-[22px] overflow-y-auto bg-sidebar px-4 py-[22px] text-sidebar-foreground lg:flex"
    >
      <Link href="/beranda" className="px-1.5" aria-label="Docscan AI Pajak, ke Beranda">
        <BrandMark />
      </Link>

      <div className="flex flex-col gap-1">
        <span className="px-3.5 pb-1.5 text-xs font-bold tracking-[0.1em] text-[#8FA3BF]">UTAMA</span>
        {MAIN_NAV.map((item) => (
          <NavLink key={item.href} item={item} active={isActive(pathname, item.href)} />
        ))}
      </div>

      {admin && (
        <div className="flex flex-col gap-1">
          <span className="px-3.5 pb-1.5 text-xs font-bold tracking-[0.1em] text-[#8FA3BF]">ADMIN</span>
          {ADMIN_NAV.map((item) => (
            <NavLink key={item.href} item={item} active={isActive(pathname, item.href)} />
          ))}
        </div>
      )}

      <div className="flex-1" />

      <NavLink item={SETTINGS_NAV} active={isActive(pathname, SETTINGS_NAV.href)} />

      <div className="flex items-center gap-3 rounded-2xl bg-white/[0.07] p-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gold text-[15px] font-extrabold text-[#0F1B2D]">
          {initials(user?.full_name)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-bold">{user?.full_name}</span>
          <span className="text-xs text-navy-muted">{roleLabel(user?.role)}</span>
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Menu akun"
            className="flex size-9 items-center justify-center rounded-[10px] text-navy-muted hover:bg-white/10 hover:text-white"
          >
            <MoreVertical className="size-[18px]" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" className="w-52">
            <DropdownMenuItem render={<Link href="/settings" />}>
              <Settings className="size-4" />
              Pengaturan
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => setLogoutOpen(true)}>
              <LogOut className="size-4" />
              Keluar…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <LogoutDialog open={logoutOpen} onOpenChange={setLogoutOpen} />
    </nav>
  );
}
