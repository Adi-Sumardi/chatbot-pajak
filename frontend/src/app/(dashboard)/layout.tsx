"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, WifiOff } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import AppSidebar from "@/components/layout/AppSidebar";
import { MobileBottomNav, MobileTopBar } from "@/components/layout/MobileNav";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/layout/BrandMark";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, connectionError, refreshUser } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user && !connectionError) {
      router.push("/login");
    }
  }, [user, loading, connectionError, router]);

  if (loading) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <BrandIcon className="size-12 animate-pulse" />
          <p className="text-sm font-medium text-muted-foreground">Memuat...</p>
        </div>
      </div>
    );
  }

  if (!user && connectionError) {
    return (
      <div className="flex h-dvh items-center justify-center p-6">
        <div className="flex max-w-sm flex-col items-center gap-4 text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-warn-soft text-warn">
            <WifiOff className="size-7" />
          </span>
          <h1 className="text-xl font-extrabold">Tidak dapat terhubung ke server</h1>
          <p className="text-[15px] text-muted-foreground">
            Sesi Anda masih aman. Periksa koneksi internet lalu coba lagi.
          </p>
          <Button onClick={() => refreshUser()}>
            <RefreshCw />
            Coba lagi
          </Button>
        </div>
      </div>
    );
  }

  if (!user) return null;

  return (
    <div className="flex h-dvh overflow-hidden">
      <AppSidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <MobileTopBar />
        <main className="flex-1 overflow-hidden pb-[calc(4rem+env(safe-area-inset-bottom))] lg:pb-0">{children}</main>
      </div>
      <MobileBottomNav />
    </div>
  );
}
