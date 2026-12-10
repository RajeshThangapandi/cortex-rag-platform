import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";

export const metadata: Metadata = {
  title: "Nexus AI — Intelligent Workspace & AI Agent Platform",
  description:
    "Full-stack AI workspace featuring OpenAI Streaming Chat, LangChain pgvector RAG, Stateful LangGraph Agents, Multi-Step Workflows, CSV Analytics, and Langfuse Observability.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-slate-950 text-slate-100">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
