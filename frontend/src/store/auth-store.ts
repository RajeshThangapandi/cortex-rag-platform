"use client";

import { create } from "zustand";

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  role: string;
  createdAt?: string;
}

export type AuthUser = UserProfile;

export interface WorkspaceItem {
  id: string;
  name: string;
  slug: string;
  owner_id?: string;
  description?: string | null;
  created_at?: string;
}

export interface ToastNotification {
  id: string;
  title: string;
  message?: string;
  variant: "success" | "error" | "info";
}

interface AuthWorkspaceState {
  token: string | null;
  user: UserProfile | null;
  workspaces: WorkspaceItem[];
  activeWorkspace: WorkspaceItem | null;
  activeWorkspaceId: string | null;
  hydrated: boolean;
  toasts: ToastNotification[];
  hydrateFromStorage: () => void;
  setSession: (payload: {
    token: string;
    user: UserProfile;
    workspaces: WorkspaceItem[];
    activeWorkspace?: WorkspaceItem | null;
  }) => void;
  setActiveWorkspace: (workspaceOrId: WorkspaceItem | string) => void;
  addWorkspace: (workspace: WorkspaceItem) => void;
  updateUserProfile: (user: UserProfile) => void;
  clearSession: () => void;
  pushToast: (toast: Omit<ToastNotification, "id">) => void;
  dismissToast: (id: string) => void;
}

const STORAGE_KEY = "nexus_ai_auth_session_v1";

export const useAuthStore = create<AuthWorkspaceState>((set, get) => ({
  token: null,
  user: null,
  workspaces: [],
  activeWorkspace: null,
  activeWorkspaceId: null,
  hydrated: false,
  toasts: [],

  hydrateFromStorage: () => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const cleanWorkspaces: WorkspaceItem[] = Array.isArray(
          parsed.workspaces
        )
          ? parsed.workspaces.filter((w: any) => Boolean(w && w.id))
          : [];
        const activeWs: WorkspaceItem | null =
          (parsed.activeWorkspace && parsed.activeWorkspace.id
            ? parsed.activeWorkspace
            : cleanWorkspaces[0]) || null;
        set({
          token: parsed.token || null,
          user: parsed.user || null,
          workspaces: cleanWorkspaces,
          activeWorkspace: activeWs,
          activeWorkspaceId: activeWs?.id || null,
          hydrated: true,
        });
        return;
      }
    } catch (_err) {
      // Ignore malformed storage
    }
    set({ hydrated: true });
  },

  setSession: ({ token, user, workspaces, activeWorkspace }) => {
    const cleanWorkspaces = (workspaces || []).filter((w) => Boolean(w && w.id));
    const resolvedActive =
      (activeWorkspace && activeWorkspace.id
        ? activeWorkspace
        : cleanWorkspaces[0]) ?? null;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          token,
          user,
          workspaces: cleanWorkspaces,
          activeWorkspace: resolvedActive,
        })
      );
    }
    set({
      token,
      user,
      workspaces: cleanWorkspaces,
      activeWorkspace: resolvedActive,
      activeWorkspaceId: resolvedActive?.id || null,
      hydrated: true,
    });
  },

  setActiveWorkspace: (workspaceOrId) => {
    const state = get();
    const resolved =
      typeof workspaceOrId === "string"
        ? state.workspaces.find((w) => w && w.id === workspaceOrId) ||
          state.activeWorkspace
        : workspaceOrId;
    if (!resolved || !resolved.id) return;

    if (typeof window !== "undefined" && state.token && state.user) {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          token: state.token,
          user: state.user,
          workspaces: state.workspaces,
          activeWorkspace: resolved,
        })
      );
    }
    set({ activeWorkspace: resolved, activeWorkspaceId: resolved.id });
  },

  addWorkspace: (workspace) => {
    if (!workspace || !workspace.id) return;
    const state = get();
    const updated = [...state.workspaces.filter(Boolean), workspace];
    if (typeof window !== "undefined" && state.token && state.user) {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          token: state.token,
          user: state.user,
          workspaces: updated,
          activeWorkspace: workspace,
        })
      );
    }
    set({
      workspaces: updated,
      activeWorkspace: workspace,
      activeWorkspaceId: workspace.id,
    });
  },

  updateUserProfile: (user) => {
    const state = get();
    if (typeof window !== "undefined" && state.token) {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          token: state.token,
          user,
          workspaces: state.workspaces,
          activeWorkspace: state.activeWorkspace,
        })
      );
    }
    set({ user });
  },

  clearSession: () => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(STORAGE_KEY);
    }
    set({
      token: null,
      user: null,
      workspaces: [],
      activeWorkspace: null,
      activeWorkspaceId: null,
      hydrated: true,
    });
  },

  pushToast: (toast) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts, { ...toast, id }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4500);
  },

  dismissToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
}));
