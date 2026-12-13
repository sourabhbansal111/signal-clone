const API_HOST = process.env.NEXT_PUBLIC_API_HOST?.replace(/^https?:\/\//, "").replace(/\/+$/, "");
const CONFIGURED_API = process.env.NEXT_PUBLIC_API_URL
  || (API_HOST ? `https://${API_HOST}/api` : "http://127.0.0.1:8000/api");
const COOKIE_SESSION = "cookie-session";

export function getApiBase() {
  if (typeof window === "undefined") return CONFIGURED_API;
  try {
    const url = new URL(CONFIGURED_API);
    const browserHost = window.location.hostname;
    if (["localhost", "127.0.0.1"].includes(browserHost) && ["localhost", "127.0.0.1"].includes(url.hostname)) {
      url.hostname = browserHost;
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return CONFIGURED_API;
  }
}

export function getMediaUrl(path: string) {
  try { return new URL(path, `${new URL(getApiBase()).origin}/`).toString(); }
  catch { return path; }
}

export type Person = {
  id: string; phone: string | null; username: string; display_name: string; avatar: string; about: string;
  nickname?: string | null; account_display_name?: string; online?: boolean; is_contact?: boolean; role?: string;
};
export type Reaction = { emoji: string; user_id: string };
export type Attachment = {
  id: string; file_name: string; media_type: "image" | "video"; mime_type: string;
  file_size: number; url: string;
};
export type Message = {
  id: string; conversation_id: string; sender_id: string; sender_name: string; sender_avatar: string;
  body: string; created_at: string; reply_to_id: string | null; expires_at: string | null;
  status: "sent" | "delivered" | "read"; reactions: Reaction[]; attachments: Attachment[];
};
export type Conversation = {
  id: string; is_group: boolean; name: string; avatar: string; members: Person[];
  last_message: { id: string; body: string; sender_id: string; sender_name: string; created_at: string } | null;
  unread_count: number; created_at: string;
};
export type User = Person;

export async function api<T>(path: string, token?: string | null, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (token && token !== COOKIE_SESSION) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${getApiBase()}${path}`, { ...init, headers, cache: "no-store", credentials: "include" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data as T;
}

export function initials(name: string) {
  return name.split(/[\s-]+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
}

export function formatListTime(date: string | null | undefined) {
  if (!date) return "";
  const then = new Date(date);
  const now = new Date();
  if (then.toDateString() === now.toDateString()) return then.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (then.getFullYear() === now.getFullYear()) return then.toLocaleDateString([], { month: "short", day: "numeric" });
  return then.toLocaleDateString([], { year: "2-digit", month: "numeric", day: "numeric" });
}

export function formatMessageTime(date: string) {
  return new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatDay(date: string) {
  const d = new Date(date);
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
}
