"use client";

import React, { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Settings,
  User,
  Briefcase,
  Server,
  CheckCircle2,
  Plus,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { useAuthStore, WorkspaceItem } from "@/store/auth-store";

export default function SettingsPage() {
  const user = useAuthStore((s) => s.user);
  const workspaces = useAuthStore((s) => s.workspaces);
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);
  const setActiveWorkspace = useAuthStore((s) => s.setActiveWorkspace);
  const addWorkspace = useAuthStore((s) => s.addWorkspace);

  const [fullName, setFullName] = useState(user?.fullName || "");
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [newWorkspaceDesc, setNewWorkspaceDesc] = useState("");
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  const { data: healthData } = useQuery({
    queryKey: ["system-health"],
    queryFn: () =>
      apiFetch<{
        status: string;
        service: string;
        aiService: {
          status: string;
          chat_model?: string;
          embedding_model?: string;
          langfuse_enabled?: boolean;
        };
      }>("/health"),
  });

  const updateProfileMutation = useMutation({
    mutationFn: () =>
      apiFetch("/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({ fullName }),
      }),
    onSuccess: () => {
      setSavedBanner("Profile updated successfully.");
      setTimeout(() => setSavedBanner(null), 3000);
    },
  });

  const createWorkspaceMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ workspace: WorkspaceItem }>("/workspaces", {
        method: "POST",
        body: JSON.stringify({
          name: newWorkspaceName,
          description: newWorkspaceDesc || undefined,
        }),
      }),
    onSuccess: (res) => {
      addWorkspace(res.workspace);
      setNewWorkspaceName("");
      setNewWorkspaceDesc("");
      setSavedBanner(`Workspace "${res.workspace.name}" created and activated.`);
      setTimeout(() => setSavedBanner(null), 3000);
    },
  });

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-6 lg:p-8">
      {/* Header */}
      <div className="border-b border-slate-800 pb-6">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-indigo-400">
          <Settings className="h-3.5 w-3.5" />
          <span>Account, Workspaces & Platform Configuration</span>
        </div>
        <h1 className="mt-1 text-2xl font-bold text-white">
          Workspace & System Settings
        </h1>
      </div>

      {savedBanner && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-300">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span>{savedBanner}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        {/* User Profile Card */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <User className="h-4 w-4 text-indigo-400" />
            User Profile
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateProfileMutation.mutate();
            }}
            className="mt-4 space-y-4"
          >
            <div>
              <label className="mb-1 block text-xs text-slate-400">
                Email Address (Read-only)
              </label>
              <input
                type="email"
                disabled
                value={user?.email || ""}
                className="w-full rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-300">
                Full Name
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={updateProfileMutation.isPending}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              {updateProfileMutation.isPending ? "Saving..." : "Update Profile"}
            </button>
          </form>
        </div>

        {/* Workspace Management Card */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Briefcase className="h-4 w-4 text-emerald-400" />
            Workspaces ({workspaces.length})
          </h2>

          <div className="mt-4 space-y-2">
            {workspaces.map((ws) => (
              <div
                key={ws.id}
                onClick={() => setActiveWorkspace(ws.id)}
                className={`flex cursor-pointer items-center justify-between rounded-xl border p-3 text-xs transition ${
                  ws.id === activeWorkspaceId
                    ? "border-indigo-500 bg-indigo-500/10 text-white"
                    : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700"
                }`}
              >
                <div>
                  <p className="font-semibold">{ws.name}</p>
                  <p className="text-[11px] text-slate-500">Slug: {ws.slug}</p>
                </div>
                {ws.id === activeWorkspaceId && (
                  <span className="rounded-full bg-indigo-600 px-2.5 py-0.5 text-[10px] font-medium text-white">
                    Active
                  </span>
                )}
              </div>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (newWorkspaceName.trim()) createWorkspaceMutation.mutate();
            }}
            className="mt-6 space-y-3 border-t border-slate-800 pt-4"
          >
            <h3 className="text-xs font-semibold text-slate-300">
              Create Additional Workspace
            </h3>
            <input
              type="text"
              required
              value={newWorkspaceName}
              onChange={(e) => setNewWorkspaceName(e.target.value)}
              placeholder="New Workspace Name (e.g., FinTech R&D)"
              className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <input
              type="text"
              value={newWorkspaceDesc}
              onChange={(e) => setNewWorkspaceDesc(e.target.value)}
              placeholder="Description (optional)"
              className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <button
              type="submit"
              disabled={createWorkspaceMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <Plus className="h-3.5 w-3.5" /> Create Workspace
            </button>
          </form>
        </div>
      </div>

      {/* Platform Service & LLM Model Status */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <Server className="h-4 w-4 text-cyan-400" />
          Service Architecture & Environment Health
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5">
            <span className="text-slate-400">Express API Gateway</span>
            <p className="mt-1 font-semibold text-emerald-400">
              {healthData?.status || "Checking..."}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5">
            <span className="text-slate-400">FastAPI AI Backend</span>
            <p className="mt-1 font-semibold text-emerald-400">
              {healthData?.aiService?.status || "Connected"}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5">
            <span className="text-slate-400">Configured Chat Model</span>
            <p className="mt-1 font-mono font-semibold text-indigo-300">
              {healthData?.aiService?.chat_model || "gpt-4o-mini"}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5">
            <span className="text-slate-400">Embedding Model</span>
            <p className="mt-1 font-mono font-semibold text-cyan-300">
              {healthData?.aiService?.embedding_model ||
                "text-embedding-3-small"}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
