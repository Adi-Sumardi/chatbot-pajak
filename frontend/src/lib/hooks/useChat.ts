"use client";

import { useState, useCallback, useRef } from "react";
import api, { API_URL, refreshAccessToken } from "@/lib/api";

export interface FileAttachment {
  format: "excel" | "pdf";
  message_id: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  ai_model?: string;
  files?: FileAttachment[];
  created_at: string;
  /** Client-only: the send failed; the UI offers a retry. */
  failed?: string;
}

export interface Conversation {
  id: string;
  title: string | null;
  ai_model: string;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  messages?: Message[];
}

export interface DocumentInfo {
  id: string;
  file_name: string;
  doc_type: string;
  file_size: number;
  mime_type: string;
  extracted_text: string | null;
  created_at: string;
}

/** POST that streams SSE, retrying once after refreshing an expired access token. */
async function streamRequest(url: string, body: unknown, signal: AbortSignal): Promise<Response> {
  const doFetch = () =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${localStorage.getItem("access_token")}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  let res = await doFetch();
  if (res.status === 401) {
    await refreshAccessToken();
    res = await doFetch();
  }
  return res;
}

function sendErrorText(err: unknown): string {
  const msg = (err as Error)?.message || "";
  if (msg === "Failed to fetch" || msg.includes("NetworkError")) return "Gagal terkirim (koneksi terputus)";
  if (msg.startsWith("HTTP 5")) return "Gagal terkirim (server sedang bermasalah)";
  if (msg.startsWith("HTTP 4")) return "Gagal terkirim (permintaan ditolak)";
  return msg ? `Gagal terkirim (${msg})` : "Gagal terkirim";
}

export function useChat() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [currentConversation, setCurrentConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const fetchConversations = useCallback(async (search?: string, archived = false) => {
    const params: Record<string, string> = { archived: String(archived) };
    if (search) params.search = search;
    const res = await api.get("/chat/conversations", { params });
    setConversations(res.data);
    return res.data as Conversation[];
  }, []);

  /** Start a draft: no record is created until the first message is sent. */
  const startNewChat = useCallback(() => {
    setCurrentConversation(null);
    setMessages([]);
  }, []);

  const selectConversation = useCallback(async (id: string) => {
    const res = await api.get(`/chat/conversations/${id}`);
    setCurrentConversation(res.data);
    setMessages(res.data.messages || []);
    return res.data as Conversation;
  }, []);

  const deleteConversation = useCallback(async (id: string) => {
    await api.delete(`/chat/conversations/${id}`);
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (currentConversation?.id === id) {
      setCurrentConversation(null);
      setMessages([]);
    }
  }, [currentConversation]);

  const setArchived = useCallback(async (id: string, archived: boolean) => {
    await api.patch(`/chat/conversations/${id}`, { is_archived: archived });
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (archived && currentConversation?.id === id) {
      setCurrentConversation(null);
      setMessages([]);
    }
  }, [currentConversation]);

  const renameConversation = useCallback(async (id: string, title: string) => {
    const res = await api.patch(`/chat/conversations/${id}`, { title });
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title: res.data.title } : c)));
    setCurrentConversation((prev) => (prev?.id === id ? { ...prev, title: res.data.title } : prev));
  }, []);

  const ensureConversation = useCallback(async (aiModel: string): Promise<Conversation> => {
    if (currentConversation) return currentConversation;
    const res = await api.post("/chat/conversations", { ai_model: aiModel });
    setCurrentConversation(res.data);
    return res.data;
  }, [currentConversation]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /**
   * Send a message (creating the conversation on first send). documentIds are
   * attached first. A failed send stays in the list marked `failed` so the
   * user sees it and can retry instead of it vanishing silently.
   */
  const sendMessage = useCallback(async (content: string, aiModel: string, documentIds: string[] = [], retryOf?: string) => {
    if (isStreaming) return;

    const tempId = retryOf ?? `temp-${Date.now()}`;
    const userMsg: Message = { id: tempId, role: "user", content, created_at: new Date().toISOString() };
    setMessages((prev) => (retryOf ? prev.map((m) => (m.id === retryOf ? userMsg : m)) : [...prev, userMsg]));
    setIsStreaming(true);
    setStreamingContent("");
    const controller = new AbortController();
    abortRef.current = controller;
    let fullContent = "";
    let conv: Conversation | null = null;

    try {
      conv = await ensureConversation(aiModel);
      for (const docId of documentIds) {
        await api.post(`/chat/conversations/${conv.id}/attach`, { document_id: docId });
      }

      const response = await streamRequest(
        `${API_URL}/api/v1/chat/conversations/${conv.id}/messages`,
        { content, ai_model: aiModel },
        controller.signal
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("stream tidak tersedia");

      const decoder = new TextDecoder();
      let buffer = "";
      let generatedFiles: FileAttachment[] = [];

      const handleLine = (line: string) => {
        if (!line.startsWith("data: ")) return;
        const data = line.slice(6);
        if (data === "[DONE]") return;
        if (data.startsWith("[ERROR]")) throw new Error(data.slice(8).trim() || "AI gagal menjawab");
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          parsed = data; // plain-text chunk
        }
        if (parsed && typeof parsed === "object" && (parsed as { type?: string }).type === "files") {
          generatedFiles = (parsed as { files?: FileAttachment[] }).files || [];
        } else if (typeof parsed === "string") {
          fullContent += parsed;
          setStreamingContent(fullContent);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        // Network chunks can split an SSE line in two: only parse complete lines
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        lines.forEach(handleLine);
      }
      buffer += decoder.decode();
      if (buffer) handleLine(buffer);

      const refreshRes = await api.get(`/chat/conversations/${conv.id}`);
      const dbMessages: Message[] = refreshRes.data.messages || [];
      if (generatedFiles.length > 0 && dbMessages.length > 0) {
        const lastMsg = dbMessages[dbMessages.length - 1];
        if (lastMsg.role === "assistant") lastMsg.files = generatedFiles;
      }
      setMessages(dbMessages);
      setCurrentConversation(refreshRes.data);
    } catch (error) {
      const aborted = (error as Error)?.name === "AbortError";
      if (aborted && conv) {
        // Keep what was received; the server stores the partial answer or nothing
        const refreshRes = await api.get(`/chat/conversations/${conv.id}`).catch(() => null);
        if (refreshRes) setMessages(refreshRes.data.messages || []);
      } else {
        setMessages((prev) => prev.map((m) => (m.id === tempId ? { ...m, failed: sendErrorText(error) } : m)));
      }
    } finally {
      setStreamingContent("");
      setIsStreaming(false);
      abortRef.current = null;
    }
  }, [isStreaming, ensureConversation]);

  return {
    conversations,
    currentConversation,
    messages,
    isStreaming,
    streamingContent,
    fetchConversations,
    startNewChat,
    selectConversation,
    deleteConversation,
    setArchived,
    renameConversation,
    sendMessage,
    stop,
  };
}
