"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { SidebarNav } from "@/components/sidebar-nav";
import { useAuthStore } from "@/store/auth-store";
import { apiFetch } from "@/lib/api-client";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const token = useAuthStore((s) => s.token);
  const hydrated = useAuthStore((s) => s.hydrated);
  const activeWorkspace = useAuthStore((s) => s.activeWorkspace);
  const hydrateFromStorage = useAuthStore((s) => s.hydrateFromStorage);
  const setSession = useAuthStore((s) => s.setSession);

  useEffect(() => {
    if (!hydrated) {
      hydrateFromStorage();
    }
  }, [hydrated, hydrateFromStorage]);

  // Recover workspaces if token exists but activeWorkspace is missing
  useEffect(() => {
    if (hydrated && token && !activeWorkspace) {
      apiFetch<{
        user: any;
        workspaces: any[];
        activeWorkspace: any;
      }>("/auth/me")
        .then((res) => {
          setSession({
            token,
            user: res.user,
            workspaces: res.workspaces || [],
            activeWorkspace: res.activeWorkspace || res.workspaces?.[0] || null,
          });
        })
        .catch(() => {
          router.replace("/login");
        });
    }
  }, [hydrated, token, activeWorkspace, setSession, router]);

  useEffect(() => {
    if (hydrated && !token) {
      router.replace("/login");
    }
  }, [hydrated, token, router]);

  if (!hydrated || !token) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950">
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
          <span>Loading workspace...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden bg-slate-950 text-slate-100">
      <SidebarNav />
      <main className="flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}
