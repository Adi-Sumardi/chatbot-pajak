"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function RootPage() {
  const router = useRouter();
  useEffect(() => {
    let loggedIn = false;
    try {
      loggedIn = !!localStorage.getItem("access_token");
    } catch {
      /* storage blocked: treat as logged out */
    }
    router.replace(loggedIn ? "/beranda" : "/login");
  }, [router]);
  return null;
}
