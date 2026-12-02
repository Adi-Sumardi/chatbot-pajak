"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { MOBILE_NAV, isActive } from "@/lib/nav";
import { BrandIcon } from "./BrandMark";

export function MobileTopBar() {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2.5 border-b bg-card px-4 lg:hidden">
      <Link href="/beranda" className="flex items-center gap-2.5" aria-label="Docscan AI Pajak, ke Beranda">
        <BrandIcon className="size-8 rounded-[10px] [&_svg]:size-5" />
        <span className="text-[16px] font-extrabold tracking-tight">Docscan</span>
        <span className="text-[11px] font-bold tracking-[0.14em] text-[#B07D0B] dark:text-gold">AI PAJAK</span>
      </Link>
    </header>
  );
}

export function MobileBottomNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Menu utama"
      className="fixed inset-x-0 bottom-0 z-50 border-t bg-card pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <div className="mx-auto flex h-16 max-w-lg items-center justify-around px-2">
        {MOBILE_NAV.map((item) => {
          const active = isActive(pathname, item.href);
          if (item.href === "/scanner") {
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-label="Scan rekening koran"
                aria-current={active ? "page" : undefined}
                className="-mt-7 flex size-14 items-center justify-center rounded-2xl bg-primary text-white shadow-lg shadow-primary/30 ring-4 ring-card"
              >
                <item.icon className="size-6" />
              </Link>
            );
          }
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-w-0 flex-1 flex-col items-center gap-1 py-1.5 text-xs font-semibold",
                active ? "text-primary" : "text-muted-foreground"
              )}
            >
              <item.icon className="size-[22px]" />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
