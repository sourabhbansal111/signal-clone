"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Archive, ArrowDown, ArrowLeft, ArrowRight, Bell, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight,
  CircleHelp, CirclePlus, Clock3, Ellipsis, Fingerprint, FolderPlus, Image, Info, Link2, LockKeyhole, LogOut,
  MessageCircle, ListFilter, Menu, MessageSquarePlus, Mic, Moon, MoreHorizontal, Paperclip, Phone, Plus, Search,
  Send, Settings, Shield, Smile, Sparkles, Smartphone, ThumbsUp, UserPlus, Users, Video, X, Zap,
} from "lucide-react";
import { api, formatDay, formatListTime, formatMessageTime, getApiBase, getMediaUrl, initials, type Conversation, type Message, type Person, type User } from "@/lib/api";

const SESSION_TOKEN_KEY = "signal-session-token";
const MAX_ATTACHMENTS = 8;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const ALLOWED_ATTACHMENT_TYPES = new Set([
  "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "image/heic", "image/heif",
  "video/mp4", "video/webm", "video/quicktime", "video/ogg",
]);
const ATTACHMENT_ACCEPT = [...ALLOWED_ATTACHMENT_TYPES].join(",");
const PHONE_COUNTRIES = [
  { id: "IN", name: "India", dial: "+91", flag: "🇮🇳" },
  { id: "US", name: "United States", dial: "+1", flag: "🇺🇸" },
  { id: "CA", name: "Canada", dial: "+1", flag: "🇨🇦" },
  { id: "GB", name: "United Kingdom", dial: "+44", flag: "🇬🇧" },
  { id: "AU", name: "Australia", dial: "+61", flag: "🇦🇺" },
  { id: "NZ", name: "New Zealand", dial: "+64", flag: "🇳🇿" },
  { id: "AE", name: "United Arab Emirates", dial: "+971", flag: "🇦🇪" },
  { id: "SA", name: "Saudi Arabia", dial: "+966", flag: "🇸🇦" },
  { id: "PK", name: "Pakistan", dial: "+92", flag: "🇵🇰" },
  { id: "BD", name: "Bangladesh", dial: "+880", flag: "🇧🇩" },
  { id: "LK", name: "Sri Lanka", dial: "+94", flag: "🇱🇰" },
  { id: "NP", name: "Nepal", dial: "+977", flag: "🇳🇵" },
  { id: "SG", name: "Singapore", dial: "+65", flag: "🇸🇬" },
  { id: "MY", name: "Malaysia", dial: "+60", flag: "🇲🇾" },
  { id: "PH", name: "Philippines", dial: "+63", flag: "🇵🇭" },
  { id: "ID", name: "Indonesia", dial: "+62", flag: "🇮🇩" },
  { id: "TH", name: "Thailand", dial: "+66", flag: "🇹🇭" },
  { id: "JP", name: "Japan", dial: "+81", flag: "🇯🇵" },
  { id: "KR", name: "South Korea", dial: "+82", flag: "🇰🇷" },
  { id: "CN", name: "China", dial: "+86", flag: "🇨🇳" },
  { id: "DE", name: "Germany", dial: "+49", flag: "🇩🇪" },
  { id: "FR", name: "France", dial: "+33", flag: "🇫🇷" },
  { id: "IT", name: "Italy", dial: "+39", flag: "🇮🇹" },
  { id: "ES", name: "Spain", dial: "+34", flag: "🇪🇸" },
  { id: "NL", name: "Netherlands", dial: "+31", flag: "🇳🇱" },
  { id: "IE", name: "Ireland", dial: "+353", flag: "🇮🇪" },
  { id: "BR", name: "Brazil", dial: "+55", flag: "🇧🇷" },
  { id: "MX", name: "Mexico", dial: "+52", flag: "🇲🇽" },
  { id: "NG", name: "Nigeria", dial: "+234", flag: "🇳🇬" },
  { id: "ZA", name: "South Africa", dial: "+27", flag: "🇿🇦" },
  { id: "KE", name: "Kenya", dial: "+254", flag: "🇰🇪" },
  { id: "EG", name: "Egypt", dial: "+20", flag: "🇪🇬" },
];

function Avatar({ name, value, size = "md", group = false, online = false }: { name: string; value?: string; size?: "sm" | "md" | "lg" | "xl"; group?: boolean; online?: boolean }) {
  const colors = ["av-blue", "av-lilac", "av-peach", "av-mint", "av-slate"];
  const color = colors[Math.abs([...name].reduce((sum, c) => sum + c.charCodeAt(0), 0)) % colors.length];
  const avatarContent = value && value !== "✳" ? value : initials(name);
  return <span className={`avatar ${size} ${color} ${group ? "group-avatar" : ""}`} aria-label={name}>{group ? <Users size={size === "sm" ? 14 : 17} /> : avatarContent}{online && <i className="online-dot" />}</span>;
}

function Modal({ children, onClose, wide = false, title }: { children: React.ReactNode; onClose: () => void; wide?: boolean; title?: string }) {
  useEffect(() => {
    const close = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section className={`modal-card ${wide ? "modal-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title || "Dialog"}>
      {children}
    </section>
  </div>;
}

function MessageStatus({ status }: { status: Message["status"] }) {
  if (status === "read") return <CheckCheck size={15} className="status-read" />;
  if (status === "delivered") return <CheckCheck size={15} />;
  return <Check size={14} />;
}

function messagePreview(message: Pick<Message, "body" | "attachments">) {
  if (message.body) return message.body;
  if (message.attachments.length > 1) return `${message.attachments.length} attachments`;
  return message.attachments[0]?.media_type === "image" ? "Photo" : "Video";
}

function LocalMediaPreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [previewUrl, setPreviewUrl] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className="attachment-preview" title={file.name}>
    {previewUrl && (file.type.startsWith("video/")
      ? <video src={previewUrl} muted preload="metadata" playsInline />
      : <img src={previewUrl} alt={file.name} />)}
    <span className="attachment-preview-name">{file.name}</span>
    <button type="button" onClick={onRemove} aria-label={`Remove ${file.name}`}><X size={13} /></button>
  </div>;
}

type ReadReceipt = { ok: boolean; conversation_id: string; user_id: string; read_at: string; read_through: Record<string, string | null> };

function mergeHistory(history: Message[], current: Message[], conversationId: string) {
  const merged = new Map<string, Message>();
  for (const message of history) merged.set(message.id, message);
  for (const message of current) if (message.conversation_id === conversationId) merged.set(message.id, message);
  return [...merged.values()].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

function applyReadReceipt(messages: Message[], receipt: ReadReceipt, currentUserId: string) {
  const readThrough = receipt.read_through?.[currentUserId];
  if (!readThrough) return messages;
  return messages.map(message => message.conversation_id === receipt.conversation_id && message.sender_id === currentUserId && message.created_at <= readThrough ? { ...message, status: "read" as const } : message);
}

function PhoneNumberField({ countryId, phone, onCountryChange, onPhoneChange, hint, duplicate }: { countryId: string; phone: string; onCountryChange: (value: string) => void; onPhoneChange: (value: string) => void; hint: string; duplicate?: boolean }) {
  const country = PHONE_COUNTRIES.find(item => item.id === countryId) || PHONE_COUNTRIES[0];
  const nationalDigits = country.id === "IN" ? 10 : undefined;
  const maxDigits = nationalDigits || 15 - (country.dial.length - 1);
  return <label>Phone number
    <span className="phone-input-row">
      <select aria-label="Country calling code" value={country.id} onChange={event => {
        const nextCountry = PHONE_COUNTRIES.find(item => item.id === event.target.value) || PHONE_COUNTRIES[0];
        onCountryChange(nextCountry.id);
        onPhoneChange(phone.slice(0, nextCountry.id === "IN" ? 10 : 15 - (nextCountry.dial.length - 1)));
      }}>
        {PHONE_COUNTRIES.map(item => <option key={item.id} value={item.id}>{item.flag} {item.dial} — {item.name}</option>)}
      </select>
      <input type="tel" value={phone} onChange={event => onPhoneChange(event.target.value.replace(/\D/g, "").slice(0, maxDigits))} placeholder={nationalDigits ? "10-digit number" : "Phone number"} required minLength={nationalDigits || 4} maxLength={maxDigits} autoComplete="tel-national" inputMode="numeric" />
    </span>
    <small className={duplicate ? "field-error" : ""}>{duplicate ? "This phone number is already registered." : hint}</small>
  </label>;
}

function AuthScreen({ onSession }: { onSession: (data: { user: User; token: string }) => void | Promise<void> }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [step, setStep] = useState<"account" | "code">("account");
  const [phone, setPhone] = useState("");
  const [phoneCountry, setPhoneCountry] = useState("IN");
  const [identifier, setIdentifier] = useState("");
  const [deliveryHint, setDeliveryHint] = useState("");
  const [otp, setOtp] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [duplicateFields, setDuplicateFields] = useState<string[]>([]);
  const selectedPhoneCountry = PHONE_COUNTRIES.find(country => country.id === phoneCountry) || PHONE_COUNTRIES[0];

  useEffect(() => {
    if (step !== "code" || resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn(seconds => Math.max(0, seconds - 1)), 1000);
    return () => clearTimeout(timer);
  }, [step, resendIn]);

  async function submit(event: FormEvent) {
    event.preventDefault(); setError("");
    setBusy(true);
    try {
      const result = await api<{ user: User; token: string }>("/auth/otp/verify", undefined, { method: "POST", body: JSON.stringify({ challenge_id: challengeId, code: otp }) });
      await onSession(result);
    } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong."); }
    finally { setBusy(false); }
  }

  async function sendCode(event?: FormEvent) {
    event?.preventDefault(); setBusy(true); setError(""); setNotice(""); setDuplicateFields([]);
    try {
      const body = mode === "register"
        ? { intent: mode, phone: `${selectedPhoneCountry.dial}${phone}`, username, display_name: displayName }
        : { intent: mode, identifier: /^[\d\s()-]+$/.test(identifier.trim()) && !identifier.trim().startsWith("+") ? `${selectedPhoneCountry.dial}${identifier.trim()}` : identifier.trim() };
      const result = await api<{ challenge_id: string; resend_in_seconds: number; delivery_hint: string; message: string }>("/auth/otp/send", undefined, { method: "POST", body: JSON.stringify(body) });
      setChallengeId(result.challenge_id); setDeliveryHint(result.delivery_hint); setNotice(result.message); setResendIn(result.resend_in_seconds); setOtp(""); setStep("code");
    }
    catch (e) {
      const message = e instanceof Error ? e.message : "We couldn’t send a verification code.";
      setError(message);
      const normalized = message.toLowerCase();
      setDuplicateFields(["phone number", "username"].filter(field => normalized.includes(field)));
    }
    finally { setBusy(false); }
  }

  return <main className="auth-shell">
    <div className="auth-form-wrap">
      <div className="auth-brand"><span className="signal-mark"><MessageCircle size={21} fill="currentColor" /></span><span>Signal</span></div>
      <h2>{step === "code" ? "Enter your code" : mode === "register" ? "Create your account" : "Sign in to Signal"}</h2>
      <p className="auth-subtitle">{step === "code" ? `Enter the verification code for ${deliveryHint}.` : mode === "register" ? "Create your account with your name, username, and phone number." : "Sign in with your phone number or username."}</p>
      <form onSubmit={step === "code" ? submit : sendCode} className="auth-form">
        {step === "account" ? mode === "register" ? <>
            <label>Your name<input value={displayName} onChange={e => { setDisplayName(e.target.value); setError(""); setDuplicateFields([]); }} placeholder="Display name" required minLength={2} maxLength={60} autoComplete="name" /></label>
            <label>Username<input value={username} onChange={e => { setUsername(e.target.value.replace(/^@/, "")); setError(""); setDuplicateFields([]); }} placeholder="Username" required minLength={3} maxLength={32} autoCapitalize="none" autoComplete="username" />{duplicateFields.includes("username") && <small className="field-error">This username is already registered.</small>}</label>
            <PhoneNumberField countryId={phoneCountry} phone={phone} onCountryChange={value => { setPhoneCountry(value); setError(""); setDuplicateFields([]); }} onPhoneChange={value => { setPhone(value); setError(""); setDuplicateFields([]); }} hint="Choose your country code and enter digits only." duplicate={duplicateFields.includes("phone number")} />
          </> : <>
            <label>Phone number or username<input value={identifier} onChange={e => setIdentifier(e.target.value)} placeholder="+91 98765 43210 or username" required autoComplete="username" autoCapitalize="none" /><small>Use your username or a phone number with its country code. Local numbers default to +91.</small></label>
          </> : <label>4-digit verification code<input className="otp-input" value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="0000" inputMode="numeric" autoComplete="one-time-code" maxLength={4} autoFocus required /></label>}
        {notice && <div className="auth-notice">{notice}</div>}
        {step === "code" && <div className="auth-notice">This assignment clone uses a fixed demo code: <b>0000</b>. Your account is created after you verify it.</div>}
        {error && <div className="form-error">{error}</div>}
        <button className="primary-button auth-submit" disabled={busy}>{busy ? <span className="mini-spinner" /> : step === "code" ? "Verify and continue" : mode === "register" ? "Create account" : "Continue"}<ArrowRight size={17} /></button>
      </form>
      {step === "code" && <div className="auth-code-actions"><button className="text-button" onClick={() => { setStep("account"); setOtp(""); setChallengeId(""); setError(""); }}>Change sign-in details</button><button className="text-button" disabled={busy || resendIn > 0} onClick={() => void sendCode()}>{resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}</button></div>}
      <p className="switch-auth">{mode === "register" ? "Already have an account?" : "New to Signal?"} <button onClick={() => { setMode(mode === "register" ? "login" : "register"); setStep("account"); setError(""); setNotice(""); setChallengeId(""); setDuplicateFields([]); }}>{mode === "register" ? "Sign in" : "Create an account"}</button></p>
      <p className="auth-legal"><LockKeyhole size={12} /> Demo verification code: 0000</p>
    </div>
  </main>;
}

export default function Home() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [contacts, setContacts] = useState<Person[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [ready, setReady] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const [liveState, setLiveState] = useState<"connecting" | "connected" | "reconnecting" | "offline">("offline");
  const [query, setQuery] = useState("");
  const [storyQuery, setStoryQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [showFilterMenu, setShowFilterMenu] = useState(false);
  const [showSidebarMenu, setShowSidebarMenu] = useState(false);
  const [showNotificationSubmenu, setShowNotificationSubmenu] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [showNewChatPanel, setShowNewChatPanel] = useState(false);
  const [showCompose, setShowCompose] = useState(false);
  const [composeInitialMode, setComposeInitialMode] = useState<"message" | "group">("message");
  const [activeSection, setActiveSection] = useState<"chats" | "calls" | "stories" | "settings">("chats");
  const [settingsTab, setSettingsTab] = useState("General");
  const [infoOpen, setInfoOpen] = useState(false);
  const [showConversationMenu, setShowConversationMenu] = useState(false);
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [messageSearchQuery, setMessageSearchQuery] = useState("");
  const [mobileChat, setMobileChat] = useState(false);
  const [typing, setTyping] = useState("");
  const [draft, setDraft] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [imagePreview, setImagePreview] = useState<{ url: string; file_name: string } | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [activeMessage, setActiveMessage] = useState<string | null>(null);
  const [toastText, setToastText] = useState("");
  const [toastVisible, setToastVisible] = useState(false);
  const [sendError, setSendError] = useState("");
  const [dark, setDark] = useState(true);
  const [disappearing, setDisappearing] = useState(0);
  const [showJump, setShowJump] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [settingsName, setSettingsName] = useState("");
  const [settingsAbout, setSettingsAbout] = useState("");
  const [settingsAvatar, setSettingsAvatar] = useState("");
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [contactNameDraft, setContactNameDraft] = useState("");
  const [contactNameEditing, setContactNameEditing] = useState(false);
  const [contactNameSaving, setContactNameSaving] = useState(false);
  const [readReceipts, setReadReceipts] = useState(true);
  const [notifications, setNotifications] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const toast = useCallback((value: string) => {
    setToastText(value); setToastVisible(true);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastVisible(false), 2600);
  }, []);

  const loadInbox = useCallback(async (activeToken: string, preferred?: string | null) => {
    const [chats, people] = await Promise.all([api<Conversation[]>("/conversations", activeToken), api<Person[]>("/contacts", activeToken)]);
    setConversations(chats); setContacts(people);
    setSelectedId(current => preferred && chats.some(c => c.id === preferred) ? preferred : current && chats.some(c => c.id === current) ? current : chats[0]?.id || null);
  }, []);

  const markConversationRead = useCallback(async (conversationId: string, activeToken = token) => {
    if (!activeToken) return null;
    try {
      const receipt = await api<ReadReceipt>(`/conversations/${conversationId}/read`, activeToken, { method: "POST" });
      if (user?.id) setMessages(current => applyReadReceipt(current, receipt, user.id));
      return receipt;
    } catch { return null; }
  }, [token, user?.id]);

  const enterSession = useCallback(async (session: { user: User; token: string }) => {
    localStorage.removeItem("signal-demo-session"); localStorage.removeItem("signal-demo-signed-out");
    localStorage.setItem(SESSION_TOKEN_KEY, session.token);
    setToken(session.token); setUser(session.user); setConnectionError(false); setActiveSection("chats");
    try { await loadInbox(session.token); } catch { setConnectionError(true); }
    setReady(true);
  }, [loadInbox]);

  useEffect(() => {
    setDark(localStorage.getItem("signal-dark") !== "false");
    localStorage.removeItem("signal-demo-session"); localStorage.removeItem("signal-demo-signed-out");
    (async () => {
      const savedToken = localStorage.getItem(SESSION_TOKEN_KEY);
      if (!savedToken) { setToken(null); setUser(null); setReady(true); return; }
      try {
        const me = await api<User>("/me", savedToken);
        setToken(savedToken); setUser(me); await loadInbox(savedToken); setConnectionError(false);
      } catch { localStorage.removeItem(SESSION_TOKEN_KEY); setToken(null); setUser(null); }
      finally { setReady(true); }
    })();
  }, [loadInbox]);

  useEffect(() => {
    if (!token) { setLiveState("offline"); return; }
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout>;
    let stopped = false;
    let hasConnected = false;
    setLiveState("connecting");

    const syncAfterConnect = async () => {
      try {
        const activeConversation = selectedIdRef.current;
        await loadInbox(token, activeConversation);
        if (!stopped) setConnectionError(false);
        if (!activeConversation) return;
        const [history, receipt] = await Promise.all([
          api<Message[]>(`/conversations/${activeConversation}/messages`, token),
          api<ReadReceipt>(`/conversations/${activeConversation}/read`, token, { method: "POST" }),
        ]);
        if (!stopped && selectedIdRef.current === activeConversation) {
          setMessages(current => applyReadReceipt(mergeHistory(history, current, activeConversation), receipt, user?.id || ""));
          setConversations(current => current.map(conversation => conversation.id === activeConversation ? { ...conversation, unread_count: 0 } : conversation));
        }
      } catch { if (!stopped) setConnectionError(true); }
    };

    const connect = () => {
      if (stopped) return;
      setLiveState(hasConnected ? "reconnecting" : "connecting");
      const wsBase = getApiBase().replace(/^http/, "ws").replace(/\/api\/?$/, "");
      const currentSocket = new WebSocket(`${wsBase}/ws`); socket = currentSocket; wsRef.current = currentSocket;
      currentSocket.onopen = () => currentSocket.send(JSON.stringify({ type: "auth", token }));
      currentSocket.onmessage = event => {
        const data = JSON.parse(event.data) as Record<string, any>;
        if (data.type === "ready") { hasConnected = true; setLiveState("connected"); void syncAfterConnect(); return; }
        if (data.type === "inbox:changed") {
          void syncAfterConnect();
        }
        if (data.type === "conversation:removed") {
          const removedId = String(data.conversation_id);
          setConversations(current => current.filter(conversation => conversation.id !== removedId));
          if (selectedIdRef.current === removedId) {
            selectedIdRef.current = null;
            setSelectedId(null); setMessages([]); setMobileChat(false); setInfoOpen(false);
          }
          void loadInbox(token, null).catch(() => setConnectionError(true));
        }
        if (data.type === "message:new") {
          const message = data.message as Message;
          setConversations(current => current.map(c => c.id === data.conversation_id ? { ...c, last_message: { id: message.id, body: messagePreview(message), sender_id: message.sender_id, sender_name: message.sender_name, created_at: message.created_at }, unread_count: c.id === selectedIdRef.current || message.sender_id === user?.id ? 0 : c.unread_count + 1 } : c).sort((a, b) => new Date(b.last_message?.created_at || b.created_at).getTime() - new Date(a.last_message?.created_at || a.created_at).getTime()));
          if (data.conversation_id === selectedIdRef.current) {
            setMessages(current => current.some(m => m.id === message.id) ? current : [...current, message]);
            if (message.sender_id !== user?.id) void markConversationRead(data.conversation_id, token);
            if (message.sender_id !== user?.id && notifications && typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && document.hidden) new Notification(message.sender_name, { body: messagePreview(message) });
          }
        }
        if (data.type === "message:updated") {
          const updated = data.message as Message;
          setMessages(current => current.map(message => message.id === updated.id ? updated : message));
        }
        if (data.type === "typing" && data.conversation_id === selectedIdRef.current) {
          setTyping(data.active ? data.display_name : "");
          if (data.active) { if (typingTimer.current) clearTimeout(typingTimer.current); typingTimer.current = setTimeout(() => setTyping(""), 2600); }
        }
        if (data.type === "read" && data.conversation_id === selectedIdRef.current && data.read_through) {
          setMessages(current => applyReadReceipt(current, data as ReadReceipt, user?.id || ""));
        }
        if (data.type === "presence") setConversations(current => current.map(c => ({ ...c, members: c.members.map(m => m.id === data.user_id ? { ...m, online: data.online } : m) })));
      };
      currentSocket.onerror = () => currentSocket.close();
      currentSocket.onclose = event => {
        if (!stopped && event.code !== 4401) { setLiveState("reconnecting"); retry = setTimeout(connect, 1500); }
        else if (event.code === 4401) setLiveState("offline");
      };
    };
    connect();
    return () => { stopped = true; clearTimeout(retry); socket?.close(); wsRef.current = null; };
  }, [token, user?.id, notifications, loadInbox, markConversationRead]);

  const selected = conversations.find(c => c.id === selectedId) || null;
  const selectedPerson = selected?.members.find(member => member.id !== user?.id) || null;
  const isGroupAdmin = !!selected?.is_group && selected.members.some(member => member.id === user?.id && member.role === "admin");
  const visibleMessages = useMemo(() => {
    const term = messageSearchQuery.trim().toLocaleLowerCase();
    return term ? messages.filter(message => `${message.sender_name} ${message.body} ${message.attachments.map(attachment => attachment.file_name).join(" ")}`.toLocaleLowerCase().includes(term)) : messages;
  }, [messages, messageSearchQuery]);
  const commonGroupCount = selectedPerson && user ? conversations.filter(conversation => conversation.is_group && conversation.members.some(member => member.id === user.id) && conversation.members.some(member => member.id === selectedPerson.id)).length : 0;

  useEffect(() => {
    setContactNameDraft(selectedPerson?.nickname || "");
    setContactNameEditing(false);
  }, [selectedId, selectedPerson?.nickname]);

  useEffect(() => { setSelectedFiles([]); setSendError(""); }, [selectedId]);

  useEffect(() => {
    if (!token || !selectedId) { setMessages([]); return; }
    let alive = true; setLoadingMessages(true); setTyping(""); setReplyTo(null);
    Promise.all([
      api<Message[]>(`/conversations/${selectedId}/messages`, token),
      api<ReadReceipt>(`/conversations/${selectedId}/read`, token, { method: "POST" }),
    ]).then(([list, receipt]) => { if (alive) { setMessages(current => applyReadReceipt(mergeHistory(list, current, selectedId), receipt, user?.id || "")); setConversations(current => current.map(c => c.id === selectedId ? { ...c, unread_count: 0 } : c)); setTimeout(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }), 20); } })
      .catch(() => { if (alive) toast("Couldn’t load this conversation."); })
      .finally(() => { if (alive) setLoadingMessages(false); });
    return () => { alive = false; };
  }, [token, selectedId, toast, user?.id]);

  useEffect(() => { if (listRef.current && !showJump) listRef.current.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); }, [messages.length, typing, showJump]);

  useEffect(() => {
    if (!user) return;
    setSettingsName(user.display_name); setSettingsAbout(user.about || ""); setSettingsAvatar(user.avatar || "");
  }, [user]);

  const filtered = useMemo(() => conversations.filter(c => {
    const matchesSearch = !query || `${c.name} ${c.last_message?.body || ""} ${c.members.map(m => m.display_name).join(" ")}`.toLowerCase().includes(query.toLowerCase());
    const matchesFilter = filter === "all" || (filter === "unread" && c.unread_count > 0) || (filter === "groups" && c.is_group);
    return matchesSearch && matchesFilter;
  }), [conversations, filter, query]);

  async function openConversation(conversation: Conversation) {
    setSelectedId(conversation.id); setMobileChat(true); setInfoOpen(false); setShowJump(false); setShowConversationMenu(false); setMessageSearchOpen(false); setMessageSearchQuery("");
  }

  function emitTyping(active: boolean) {
    if (!selected || !user) return;
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ type: "typing", conversation_id: selected.id, active, display_name: user.display_name }));
  }

  function changeDraft(value: string) {
    setDraft(value);
    const el = draftRef.current;
    if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 132)}px`; }
    if (value.trim()) {
      emitTyping(true);
      if (typingTimer.current) clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => emitTyping(false), 1600);
    } else emitTyping(false);
  }

  function addAttachments(files: FileList | null) {
    if (!files) return;
    const incoming = Array.from(files);
    const supported = incoming.filter(file => ALLOWED_ATTACHMENT_TYPES.has(file.type));
    const tooLarge = supported.some(file => file.size > MAX_ATTACHMENT_BYTES);
    const combined = [...selectedFiles, ...supported].slice(0, MAX_ATTACHMENTS);
    if (supported.length !== incoming.length) toast("Choose a supported photo or video format.");
    else if (tooLarge) toast("Each photo or video must be 25 MB or smaller.");
    if (selectedFiles.length + supported.length > MAX_ATTACHMENTS) toast(`You can attach up to ${MAX_ATTACHMENTS} files per message.`);
    setSelectedFiles(combined.filter(file => file.size <= MAX_ATTACHMENT_BYTES));
    setSendError("");
    if (attachmentInputRef.current) attachmentInputRef.current.value = "";
  }

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault();
    if (!token || !selected || (!draft.trim() && !selectedFiles.length)) return;
    const body = draft.trim();
    const files = selectedFiles;
    setDraft(""); setSelectedFiles([]); setSendError(""); setReplyTo(null); emitTyping(false);
    if (draftRef.current) draftRef.current.style.height = "auto";
    try {
      let message: Message;
      if (files.length) {
        const form = new FormData();
        files.forEach(file => form.append("files", file, file.name));
        form.append("body", body);
        if (replyTo?.id) form.append("reply_to_id", replyTo.id);
        if (disappearing) form.append("disappearing_seconds", String(disappearing));
        message = await api<Message>(`/conversations/${selected.id}/messages/media`, token, { method: "POST", body: form });
      } else {
        message = await api<Message>(`/conversations/${selected.id}/messages`, token, { method: "POST", body: JSON.stringify({ body, reply_to_id: replyTo?.id || null, disappearing_seconds: disappearing || null }) });
      }
      setMessages(current => current.some(m => m.id === message.id) ? current : [...current, message]);
      const preview = messagePreview(message);
      setConversations(current => current.map(c => c.id === selected.id ? { ...c, unread_count: 0, last_message: { id: message.id, body: preview, sender_id: user?.id || "", sender_name: user?.display_name || "You", created_at: message.created_at } } : c).sort((a, b) => new Date(b.last_message?.created_at || b.created_at).getTime() - new Date(a.last_message?.created_at || a.created_at).getTime()));
    } catch (e) { setDraft(body); setSelectedFiles(files); setSendError(e instanceof Error ? e.message : "Message wasn’t sent. Try again."); }
  }

  async function toggleReaction(message: Message, emoji: string) {
    if (!token) return;
    try {
      const updated = await api<Message>(`/messages/${message.id}/reaction`, token, { method: "PUT", body: JSON.stringify({ emoji }) });
      setMessages(current => current.map(m => m.id === updated.id ? updated : m));
    } catch { toast("Couldn’t add that reaction."); }
    setActiveMessage(null);
  }

  async function changeGroupMemberRole(member: Person, role: "admin" | "member") {
    if (!token || !selected?.is_group) return;
    try {
      await api<Conversation>(`/conversations/${selected.id}/members/${member.id}`, token, { method: "PATCH", body: JSON.stringify({ role }) });
      await refreshConversations(selected.id);
      toast(role === "admin" ? `${member.display_name} is now a group admin.` : `${member.display_name} is now a member.`);
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn’t update this member’s role."); }
  }

  async function removeGroupMember(member: Person) {
    if (!token || !selected?.is_group || !window.confirm(`Remove ${member.display_name} from ${selected.name}?`)) return;
    try {
      await api(`/conversations/${selected.id}/members/${member.id}`, token, { method: "DELETE" });
      await refreshConversations(selected.id);
      toast(`${member.display_name} was removed from the group.`);
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn’t remove this member."); }
  }

  async function leaveGroup() {
    if (!token || !selected?.is_group || !user || !window.confirm(`Leave ${selected.name}?`)) return;
    try {
      await api(`/conversations/${selected.id}/members/${user.id}`, token, { method: "DELETE" });
      setInfoOpen(false); setMobileChat(false); setMessages([]); setSelectedId(null);
      await loadInbox(token, null);
      toast(`You left ${selected.name}.`);
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn’t leave this group."); }
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault(); if (!token) return;
    setSettingsSaving(true);
    try { const updated = await api<User>("/me", token, { method: "PATCH", body: JSON.stringify({ display_name: settingsName, about: settingsAbout, avatar: settingsAvatar }) }); setUser(updated); await loadInbox(token, selectedId); toast("Your profile has been updated."); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn’t save your profile."); }
    finally { setSettingsSaving(false); }
  }

  async function savePrivateName(event: FormEvent) {
    event.preventDefault();
    if (!token || !selected || selected.is_group || !selectedPerson) return;
    setContactNameSaving(true);
    try {
      const result = await api<Person>(`/users/${selectedPerson.id}/name`, token, { method: "PATCH", body: JSON.stringify({ nickname: contactNameDraft }) });
      await loadInbox(token, selected.id);
      setContactNameDraft(result.nickname || ""); setContactNameEditing(false);
      toast(result.nickname ? "Private name saved. Only you can see it." : "Private name removed.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn’t save this private name."); }
    finally { setContactNameSaving(false); }
  }

  async function signOut() {
    if (token) api("/auth/logout", token, { method: "POST" }).catch(() => undefined);
    localStorage.removeItem(SESSION_TOKEN_KEY);
    localStorage.removeItem("signal-demo-session"); localStorage.removeItem("signal-demo-signed-out");
    setToken(null); setUser(null); setConversations([]); setContacts([]); setMessages([]); setSelectedId(null); setActiveSection("chats"); setMobileChat(false);
  }

  async function refreshConversations(preferred?: string) {
    if (!token) return;
    await loadInbox(token, preferred || selectedId);
  }

  function placeholder(label: string) { toast(`${label} is coming soon.`); }

  if (!ready) return <main className="boot-screen"><span className="boot-logo"><MessageCircle fill="currentColor" /></span><span className="boot-word">Signal</span><span className="loading-line" /></main>;
  if (!token || !user) return <AuthScreen onSession={enterSession} />;

  return <main className={`app-shell ${dark ? "dark" : ""} ${activeSection === "settings" ? "settings-open" : ""} ${railOpen ? "" : "rail-collapsed"}`}>
    <header className="signal-titlebar" aria-label="Signal desktop menu">
      <div className="titlebar-brand"><span className="titlebar-mark"><MessageCircle size={13} fill="currentColor" /></span><b>Signal</b></div>
      <div className="titlebar-menus"><span>File</span><span>Edit</span><span>View</span><span>Window</span><span>Help</span></div>
    </header>
    {connectionError && <div className="connection-banner"><span>Can’t connect to Signal</span><button onClick={() => window.location.reload()}>Try again</button></div>}
    <nav className="desktop-rail" aria-label="Main navigation">
      <button className="rail-button rail-menu" onClick={() => setRailOpen(false)} aria-label="Close navigation panel" aria-expanded={railOpen} title="Close navigation panel"><Menu size={21} /></button>
      <button className={`rail-button ${activeSection === "chats" ? "active" : ""}`} onClick={() => { setActiveSection("chats"); setShowSidebarMenu(false); setShowNotificationSubmenu(false); setShowFilterMenu(false); }} aria-label="Chats" title="Chats"><MessageCircle size={20} /></button>
      <button className={`rail-button ${activeSection === "calls" ? "active" : ""}`} onClick={() => { setActiveSection("calls"); setShowNewChatPanel(false); setShowSidebarMenu(false); setShowNotificationSubmenu(false); }} aria-label="Calls" title="Calls"><Phone size={20} /></button>
      <button className={`rail-button ${activeSection === "stories" ? "active" : ""}`} onClick={() => { setActiveSection("stories"); setShowNewChatPanel(false); setShowSidebarMenu(false); setShowNotificationSubmenu(false); }} aria-label="Stories" title="Stories"><span className="story-tab-icon" aria-hidden="true"><i /><i /></span></button>
      <span className="rail-spacer" />
      <button className={`rail-button ${activeSection === "settings" ? "active" : ""}`} onClick={() => { setActiveSection("settings"); setShowNewChatPanel(false); setSettingsTab("General"); setShowSidebarMenu(false); }} aria-label="Settings" title="Settings"><Settings size={20} /></button>
    </nav>
    {activeSection === "settings" ? <aside className="settings-sidebar">
      <header className={`sidebar-top ${railOpen ? "" : "sidebar-top-rail-collapsed"}`}>{!railOpen && <button className="icon-button rail-reopen" onClick={() => setRailOpen(true)} aria-label="Open navigation panel" title="Open navigation panel"><Menu size={20} /></button>}<b className="section-heading">Settings</b><button className="icon-button" aria-label="Back to chats" onClick={() => setActiveSection("chats")}><ArrowLeft size={18} /></button></header>
      <button className="settings-account" onClick={() => setSettingsTab("Account")}><Avatar name={settingsName || user.display_name} value={settingsAvatar || user.avatar} size="lg" /><span><b>{settingsName || user.display_name}</b><small>{user.phone}</small></span><ChevronRight size={16} /></button>
      <div className="settings-navigation">{["Account", "General", "Appearance", "Chats", "Calls", "Notifications", "Linked devices", "Privacy", "Data usage", "Backups"].map((item, index) => {
        const icons = [<Fingerprint size={17} />, <Settings size={17} />, <Sparkles size={17} />, <MessageCircle size={17} />, <Phone size={17} />, <Bell size={17} />, <Smartphone size={17} />, <LockKeyhole size={17} />, <Zap size={17} />, <Clock3 size={17} />];
        return <button key={item} className={settingsTab === item ? "selected" : ""} onClick={() => setSettingsTab(item)}>{icons[index]}<span>{item}</span></button>;
      })}</div>
      <button className="settings-signout" onClick={signOut}><LogOut size={16} /> Sign out</button>
    </aside> : <aside className={`sidebar ${activeSection === "stories" ? "stories-sidebar" : ""} ${mobileChat ? "sidebar-hidden-mobile" : ""}`}>
      {activeSection === "chats" && showNewChatPanel ? <NewChatPanel token={token} contacts={contacts} railOpen={railOpen} onOpenRail={() => setRailOpen(true)} onBack={() => setShowNewChatPanel(false)} onNewGroup={() => { setComposeInitialMode("group"); setShowCompose(true); }} onCreated={async (conversation, contact) => { setShowNewChatPanel(false); if (contact) setContacts(current => current.some(person => person.id === contact.id) ? current : [...current, contact].sort((a, b) => a.display_name.localeCompare(b.display_name))); await refreshConversations(conversation.id); setSelectedId(conversation.id); setMobileChat(true); toast("Conversation is ready."); }} /> : <>
      <header className={`sidebar-top ${railOpen ? "" : "sidebar-top-rail-collapsed"}`}>
        {!railOpen && <button className="icon-button rail-reopen" onClick={() => setRailOpen(true)} aria-label="Open navigation panel" title="Open navigation panel"><Menu size={20} /></button>}
        <b className="section-heading">{activeSection === "calls" ? "Calls" : activeSection === "stories" ? "Stories" : "Chats"}</b>
        <div className="sidebar-actions">
          {activeSection === "chats" && <button className="icon-button compose-button" aria-label="New message" title="New message" onClick={() => { setShowNewChatPanel(true); setShowSidebarMenu(false); }}><MessageSquarePlus size={19} /></button>}
          {activeSection === "calls" && <button className="icon-button compose-button" aria-label="Start a call" title="Start a call" onClick={() => placeholder("Start a call")}><span className="call-create-icon"><Phone size={17} /><Plus size={9} /></span></button>}
          {activeSection === "stories" && <button className="icon-button compose-button" aria-label="Add a story" title="Add a story" onClick={() => placeholder("Add a story")}><Plus size={19} /></button>}
          <div className="sidebar-menu-wrap"><button className="icon-button" aria-label="More options" title="More options" aria-expanded={showSidebarMenu} onClick={() => { setShowSidebarMenu(open => !open); setShowNotificationSubmenu(false); }}><MoreHorizontal size={19} /></button>
            {showSidebarMenu && <div className="sidebar-menu" role="menu">
              <button role="menuitem" onClick={() => { setShowSidebarMenu(false); placeholder("View Archive"); }}><Archive size={16} /> View Archive</button>
              <button role="menuitem" onClick={() => { setShowSidebarMenu(false); placeholder("Add chat folder"); }}><FolderPlus size={16} /> Add chat folder</button>
              <button className="notification-menu-trigger" role="menuitem" aria-expanded={showNotificationSubmenu} onMouseEnter={() => setShowNotificationSubmenu(true)} onClick={() => setShowNotificationSubmenu(true)}><Moon size={16} /> Notification profile <ChevronRight size={15} /></button>
              {showNotificationSubmenu && <div className="notification-profile-menu" role="menu"><b>Notification Profile</b><button role="menuitem" onClick={() => { setActiveSection("settings"); setSettingsTab("Notifications"); setShowSidebarMenu(false); setShowNotificationSubmenu(false); }}><Settings size={16} /> Settings</button></div>}
            </div>}
          </div>
        </div>
      </header>
      {(activeSection === "chats" || activeSection === "calls") && <div className="search-row">
        <div className="search-wrap"><Search size={16} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search" aria-label={activeSection === "calls" ? "Search calls" : "Search conversations"} />{query && <button aria-label="Clear search" onClick={() => setQuery("")}><X size={14} /></button>}</div>
        <div className="filter-menu-wrap">
          <button className={`filter-menu-trigger ${filter !== "all" ? "filter-active" : ""}`} aria-label={activeSection === "calls" ? "Filter calls" : "Filter conversations"} aria-expanded={showFilterMenu} title={activeSection === "calls" ? "Filter calls" : "Filter conversations"} onClick={() => setShowFilterMenu(open => !open)}><ListFilter size={18} /></button>
          {showFilterMenu && <div className="filter-menu" role="menu" aria-label={activeSection === "calls" ? "Call filters" : "Conversation filters"}>
            {(activeSection === "calls" ? [["all", "All calls"], ["missed", "Missed calls"], ["incoming", "Incoming calls"]] : [["all", "All conversations"], ["unread", "Unread"], ["groups", "Groups"]]).map(([key, label]) => <button key={key} role="menuitemradio" aria-checked={filter === key} onClick={() => { setFilter(key); setShowFilterMenu(false); }}><span>{label}</span>{filter === key && <Check size={15} />}</button>)}
          </div>}
        </div>
      </div>}
      {activeSection === "stories" && <div className="search-row story-search-row"><div className="search-wrap"><Search size={16} /><input value={storyQuery} onChange={e => setStoryQuery(e.target.value)} placeholder="Search" aria-label="Search stories" />{storyQuery && <button aria-label="Clear search" onClick={() => setStoryQuery("")}><X size={14} /></button>}</div></div>}
      <div className="conversation-list">
        {activeSection === "chats" && filtered.map(conversation => {
          const last = conversation.last_message;
          const ownLast = last?.sender_id === user.id;
          const lastSenderName = last ? conversation.members.find(member => member.id === last.sender_id)?.display_name || last.sender_name : "";
          const memberOnline = !conversation.is_group && conversation.members.find(m => m.id !== user.id)?.online;
          return <button key={conversation.id} className={`conversation-row ${selectedId === conversation.id ? "selected" : ""}`} onClick={() => openConversation(conversation)}>
            <span className="row-avatar"><Avatar name={conversation.name} value={conversation.avatar} size="md" group={conversation.is_group} online={!!memberOnline} /></span>
            <span className="conversation-copy"><span className="conversation-title"><b>{conversation.name}</b><time>{formatListTime(last?.created_at)}</time></span>
              <span className="conversation-preview">{last ? <>{conversation.is_group && !ownLast && <span>{lastSenderName}: </span>}{ownLast && <MessageStatus status="sent" />}{last.body}</> : <span className="empty-preview">Start a conversation</span>}{conversation.unread_count > 0 && <i className="unread-dot" />}</span>
            </span>
          </button>;
        })}
        {activeSection === "chats" && !filtered.length && (
          <div className="empty-list">
            <span className="empty-icon"><Search size={19} /></span>
            <b>{query ? "No matches yet" : filter === "unread" ? "All caught up" : "Nothing here yet"}</b>
            <span>{query ? "Try another name or message." : filter === "unread" ? "Your unread conversations will show up here." : "Start a conversation with someone you know."}</span>
            {!query && filter !== "unread" && (
              <button onClick={() => setShowNewChatPanel(true)}><Plus size={14} /> New message</button>
            )}
          </div>
        )}
        {activeSection === "calls" && <div className="section-side-list calls-side-list"><button className="call-link-row" onClick={() => placeholder("Create a Call Link")}><span><Link2 size={18} /></span><b>Create a Call Link</b></button><div className="call-history-empty"><b>No calls</b><small>Recent calls will appear here.</small></div></div>}
        {activeSection === "stories" && <div className="section-side-list story-side-list">{"my story add a story".includes(storyQuery.trim().toLowerCase()) && <button className="story-own-row" onClick={() => placeholder("Add a story")}><span className="story-own-avatar"><Avatar name={settingsName || user.display_name} value={settingsAvatar || user.avatar} size="md" /><i><Plus size={12} /></i></span><span><b>My Story</b><small>Add a story</small></span></button>}</div>}
      </div>
      {activeSection === "chats" && <footer className="sidebar-footer"><span className={`live-indicator ${liveState}`} title={`Real-time connection: ${liveState}`} aria-live="polite"><i />{liveState === "connected" ? "Connected" : liveState === "connecting" ? "Connecting" : liveState === "reconnecting" ? "Retrying" : "Offline"}</span></footer>}
      </>}
    </aside>}

    {activeSection === "chats" ? <section className={`chat-pane ${mobileChat ? "chat-mobile-active" : ""}`}>
      {selected ? <>
        <header className="chat-header">
          <button className="mobile-back icon-button" aria-label="Back to conversations" onClick={() => setMobileChat(false)}><ArrowLeft size={19} /></button>
          <button className="chat-identity" onClick={() => setInfoOpen(!infoOpen)}>
            <Avatar name={selected.name} value={selected.avatar} size="md" group={selected.is_group} online={!selected.is_group && !!selected.members.find(m => m.id !== user.id)?.online} />
            <span><b>{selected.name}</b><small>{selected.is_group ? `${selected.members.length} members` : selected.members.find(m => m.id !== user.id)?.online ? "online" : "last seen recently"}</small></span>
          </button>
          <div className="header-actions">
            <button className="icon-button" title="Voice call" aria-label="Voice call" onClick={() => placeholder("Voice calls")}><Phone size={18} /></button>
            <button className="icon-button" title="Video call" aria-label="Video call" onClick={() => placeholder("Video calls")}><Video size={19} /></button>
            <button className={`icon-button ${messageSearchOpen ? "active-icon" : ""}`} title="Search messages" aria-label="Search messages" aria-expanded={messageSearchOpen} onClick={() => { setMessageSearchOpen(open => !open); setMessageSearchQuery(""); setShowConversationMenu(false); }}><Search size={18} /></button>
            <span className="header-divider" />
            <button className={`icon-button ${infoOpen ? "active-icon" : ""}`} title="Conversation info" aria-label="Conversation info" onClick={() => setInfoOpen(!infoOpen)}><Info size={18} /></button>
            <div className="conversation-menu-wrap"><button className="icon-button more-header" title="More options" aria-label="More options" aria-expanded={showConversationMenu} onClick={() => setShowConversationMenu(open => !open)}><Ellipsis size={19} /></button>
              {showConversationMenu && <div className="conversation-menu" role="menu"><button role="menuitem" onClick={() => { setInfoOpen(true); setShowConversationMenu(false); }}><Info size={15} /> Conversation details</button><button role="menuitem" onClick={() => { setMessageSearchOpen(true); setShowConversationMenu(false); }}><Search size={15} /> Search messages</button><button role="menuitem" onClick={() => { setDisappearing(value => value ? 0 : 86400); setShowConversationMenu(false); toast(disappearing ? "Disappearing messages are off." : "Messages will disappear after 24 hours."); }}><Clock3 size={15} /> {disappearing ? "Turn off disappearing messages" : "Disappearing messages"}</button></div>}
            </div>
          </div>
        </header>
        <div className="encryption-note"><span className="lock-badge"><LockKeyhole size={12} /></span><span>End-to-end encryption is not enabled in this demo.</span><button onClick={() => placeholder("Safety number")}>Learn more</button></div>
        {messageSearchOpen && <div className="message-search-bar"><Search size={16} /><input value={messageSearchQuery} onChange={event => setMessageSearchQuery(event.target.value)} placeholder="Search messages" aria-label="Search messages" autoFocus /><span>{messageSearchQuery ? `${visibleMessages.length} ${visibleMessages.length === 1 ? "result" : "results"}` : ""}</span><button aria-label="Close message search" onClick={() => { setMessageSearchOpen(false); setMessageSearchQuery(""); }}><X size={16} /></button></div>}
        <div className={`chat-content ${infoOpen ? "with-info" : ""}`}>
          <div className="message-column" ref={listRef} onScroll={e => { const el = e.currentTarget; setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 180); }}>
            <div className="conversation-intro">
              <Avatar name={selected.name} value={selected.avatar} size="xl" group={selected.is_group} />
              <div className="intro-name">{selected.name}<ChevronRight size={17} /></div>
              <div className="intro-handle"><Users size={15} /> {selected.is_group ? `${selected.members.length} people` : commonGroupCount ? `${commonGroupCount} groups in common` : "No groups in common"}</div>
            </div>
            {loadingMessages && <div className="messages-loading"><span className="mini-spinner" /></div>}
            {!loadingMessages && visibleMessages.map((message, index) => {
              const previous = visibleMessages[index - 1];
              const sameDay = previous && new Date(previous.created_at).toDateString() === new Date(message.created_at).toDateString();
              const isOwn = message.sender_id === user.id;
              const senderName = selected.members.find(member => member.id === message.sender_id)?.display_name || message.sender_name;
              const compact = previous && previous.sender_id === message.sender_id && new Date(message.created_at).getTime() - new Date(previous.created_at).getTime() < 4 * 60 * 1000 && new Date(previous.created_at).toDateString() === new Date(message.created_at).toDateString();
              const replied = message.reply_to_id ? messages.find(m => m.id === message.reply_to_id) : null;
              const repliedSenderName = replied ? selected.members.find(member => member.id === replied.sender_id)?.display_name || replied.sender_name : "";
              const isLastOwn = isOwn && !visibleMessages.slice(index + 1).some(m => m.sender_id === user.id);
              return <div key={message.id} id={`message-${message.id}`}>
                {(!sameDay || index === 0) && <div className="date-divider"><span>{formatDay(message.created_at)}</span></div>}
                {!compact && !isOwn && selected.is_group && <div className="sender-name">{senderName}</div>}
                <div className={`message-row ${isOwn ? "outgoing" : "incoming"} ${compact ? "compact-message" : ""}`} onMouseLeave={() => setActiveMessage(null)}>
                  {!isOwn && selected.is_group && <Avatar name={senderName} value={message.sender_avatar} size="sm" />}
                  <div className={`message-wrap ${isOwn ? "own-wrap" : ""}`}>
                    {activeMessage === message.id && <div className={`message-actions ${isOwn ? "actions-own" : ""}`}>
                      <button title="Reply" aria-label="Reply" onClick={() => { setReplyTo(message); draftRef.current?.focus(); }}><ArrowLeft size={15} /></button>
                      <button title="React with a heart" aria-label="React with a heart" onClick={() => toggleReaction(message, "❤️")}>♡</button>
                      <button title="React with a thumbs up" aria-label="React with a thumbs up" onClick={() => toggleReaction(message, "👍")}><ThumbsUp size={14} /></button>
                      <button title="More reactions" aria-label="More reactions" onClick={() => toggleReaction(message, "✨")}><Smile size={14} /></button>
                    </div>}
                    <div className={`message-bubble ${isOwn ? "bubble-own" : "bubble-incoming"} ${compact ? "bubble-compact" : ""}`} onMouseEnter={() => setActiveMessage(message.id)} onTouchStart={() => setActiveMessage(message.id)}>
                      <div className="bubble-content">
                        {replied && <button className="quoted-message" onClick={() => document.getElementById(`message-${replied.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}><span>{repliedSenderName}</span>{messagePreview(replied)}</button>}
                        {!!message.attachments.length && <div className="message-media-list">{message.attachments.map(attachment => {
                          const mediaUrl = getMediaUrl(attachment.url);
                          return attachment.media_type === "image"
                            ? <button type="button" className="message-image-button" key={attachment.id} onClick={() => setImagePreview({ url: mediaUrl, file_name: attachment.file_name })} aria-label={`View photo ${attachment.file_name}`}><img className="message-media" src={mediaUrl} alt={attachment.file_name} loading="lazy" crossOrigin="use-credentials" /></button>
                            : <video className="message-media message-video" key={attachment.id} src={mediaUrl} controls preload="metadata" playsInline aria-label={attachment.file_name} crossOrigin="use-credentials" />;
                        })}</div>}
                        {message.body && <span className="bubble-text">{message.body}</span>}
                      </div>
                      <span className="message-meta"><time>{formatMessageTime(message.created_at)}</time>{isOwn && <MessageStatus status={message.status} />}</span>
                    </div>
                    {!!message.reactions.length && <div className={`reaction-list ${isOwn ? "reaction-own" : ""}`}>{Array.from(new Set(message.reactions.map(r => r.emoji))).map(emoji => { const selectedByMe = message.reactions.some(reaction => reaction.emoji === emoji && reaction.user_id === user.id); return <button key={emoji} className={selectedByMe ? "reaction-selected" : ""} aria-pressed={selectedByMe} title={selectedByMe ? "Remove your reaction" : `React with ${emoji}`} onClick={() => toggleReaction(message, emoji)}>{emoji}<small>{message.reactions.filter(r => r.emoji === emoji).length}</small></button>; })}</div>}
                    {isLastOwn && message.status === "read" && <span className="read-label">Read</span>}
                  </div>
                </div>
              </div>;
            })}
            {typing && <div className="typing-row">{selected.is_group && <Avatar name={typing} size="sm" />}<span className="typing-bubble"><i /><i /><i /></span><small>{typing} is typing</small></div>}
            {!loadingMessages && !messages.length && <div className="first-message-hint"><span>👋</span><b>Say hello to {selected.name}</b><small>This is the start of your conversation.</small></div>}
            {!loadingMessages && !!messageSearchQuery.trim() && !visibleMessages.length && <div className="message-search-empty">No messages found for “{messageSearchQuery}”.</div>}
          </div>
          {showJump && <button className="jump-bottom" aria-label="Jump to latest message" onClick={() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); setShowJump(false); }}><ArrowDown size={17} /></button>}
          {infoOpen && <aside className="info-panel">
            <div className="info-header"><b>Conversation details</b><button className="icon-button" onClick={() => setInfoOpen(false)} aria-label="Close details"><X size={17} /></button></div>
            <div className="info-profile"><Avatar name={selected.name} value={selected.avatar} size="xl" group={selected.is_group} /><b>{selected.name}</b><small>{selected.is_group ? "Group conversation" : `@${selectedPerson?.username}`}</small>
              {!selected.is_group && (contactNameEditing ? <form className="private-name-form" onSubmit={savePrivateName}><label>Private name<input autoFocus value={contactNameDraft} onChange={event => setContactNameDraft(event.target.value)} maxLength={60} placeholder={selectedPerson?.account_display_name || selectedPerson?.display_name} /><small>Only you will see this name. Leave blank to use their profile name.</small></label><div><button type="button" onClick={() => { setContactNameDraft(selectedPerson?.nickname || ""); setContactNameEditing(false); }}>Cancel</button><button type="submit" className="primary-button" disabled={contactNameSaving}>{contactNameSaving ? "Saving…" : "Save name"}</button></div></form> : <button className="private-name-button" onClick={() => { setContactNameDraft(selectedPerson?.nickname || ""); setContactNameEditing(true); }}>{selectedPerson?.nickname ? "Edit private name" : "Set private name"}</button>)}
            </div>
            {!selected.is_group && <div className="info-status"><span className="status-dot" /> {selected.members.find(m => m.id !== user.id)?.online ? "Active now" : "Active recently"}</div>}
            <div className="info-section"><div className="info-section-title">{selected.is_group ? `PEOPLE · ${selected.members.length}` : "ABOUT"}{isGroupAdmin && <button title="Add people" onClick={() => setShowAddMembers(true)}><UserPlus size={15} /></button>}</div>
              {selected.is_group ? selected.members.map(member => <div className="member-row" key={member.id}><Avatar name={member.display_name} value={member.avatar} size="sm" online={!!member.online} /><span>{member.display_name}<small>{member.role === "admin" ? "Admin" : `@${member.username}`}</small></span>{member.id === user.id && <small className="you-label">You</small>}{isGroupAdmin && member.id !== user.id && <div className="member-admin-actions"><button className="member-role-button" title={member.role === "admin" ? `Remove admin role from ${member.display_name}` : `Make ${member.display_name} an admin`} aria-label={member.role === "admin" ? `Remove admin role from ${member.display_name}` : `Make ${member.display_name} an admin`} onClick={() => void changeGroupMemberRole(member, member.role === "admin" ? "member" : "admin")}><Shield size={14} /></button><button className="remove-member" title={`Remove ${member.display_name} from group`} aria-label={`Remove ${member.display_name} from group`} onClick={() => void removeGroupMember(member)}><X size={14} /></button></div>}</div>) : <p className="about-copy">{selected.members.find(m => m.id !== user.id)?.about || "Nothing here just yet."}</p>}
            </div>
            <div className="info-section info-options"><button onClick={() => { setDisappearing(disappearing ? 0 : 86400); toast(disappearing ? "Disappearing messages are off." : "Messages will disappear after 24 hours."); }}><Clock3 size={16} /><span>Disappearing messages</span><small>{disappearing ? "24 hours" : "Off"}</small></button><button onClick={() => placeholder("Shared media")}><Image size={16} /><span>Media & links</span><ChevronRight size={15} /></button><button onClick={() => placeholder("Safety number")}><Shield size={16} /><span>Verify safety number</span><ChevronRight size={15} /></button></div>
            {selected.is_group ? <button className="danger-action" onClick={() => void leaveGroup()}>Leave group</button> : <button className="danger-action" onClick={() => placeholder("Block contact")}>Block contact</button>}
          </aside>}
        </div>
        <div className="composer-zone">
          {sendError && <div className="send-error">{sendError}<button onClick={() => setSendError("")} aria-label="Dismiss error"><X size={13} /></button></div>}
          {replyTo && <div className="reply-preview"><span><b>Replying to {selected?.members.find(member => member.id === replyTo.sender_id)?.display_name || replyTo.sender_name}</b><small>{messagePreview(replyTo)}</small></span><button aria-label="Cancel reply" onClick={() => setReplyTo(null)}><X size={16} /></button></div>}
          {disappearing > 0 && <div className="expiry-note"><Clock3 size={12} /> Messages in this chat disappear after 24 hours <button onClick={() => setDisappearing(0)}>Turn off</button></div>}
          {!!selectedFiles.length && <div className="attachment-preview-list">{selectedFiles.map((file, index) => <LocalMediaPreview key={`${file.name}-${file.lastModified}-${index}`} file={file} onRemove={() => setSelectedFiles(current => current.filter((_, itemIndex) => itemIndex !== index))} />)}</div>}
          <form className="composer" onSubmit={sendMessage}>
            <input ref={attachmentInputRef} className="attachment-input" type="file" accept={ATTACHMENT_ACCEPT} multiple onChange={event => addAttachments(event.currentTarget.files)} />
            <button type="button" className="composer-icon attachment-button" aria-label="Attach photos or videos" title="Attach photos or videos" onClick={() => attachmentInputRef.current?.click()}><Paperclip size={20} /></button>
            <div className="composer-field"><textarea ref={draftRef} rows={1} maxLength={10000} value={draft} onChange={e => changeDraft(e.target.value)} onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendMessage(); } }} placeholder="Write a message…" aria-label="Write a message" /><button type="button" className="composer-emoji" aria-label="Add emoji" onClick={() => changeDraft(`${draft}😊`)}><Smile size={19} /></button></div>
            {draft.trim() || selectedFiles.length ? <button type="submit" className="send-button" aria-label="Send message"><Send size={18} fill="currentColor" /></button> : <button type="button" className="composer-icon voice-button" aria-label="Record voice message" onClick={() => placeholder("Voice messages")}><Mic size={20} /></button>}
          </form>
          <div className="composer-footnote"><LockKeyhole size={11} /> Saved to your demo account <span>·</span> <kbd>Enter</kbd> to send</div>
        </div>
      </> : <div className="empty-chat"><div className="empty-chat-art"><span className="art-orbit" /><span className="art-orbit two" /><span className="art-message"><MessageCircle size={44} fill="currentColor" /></span><span className="art-star star-one">✳</span><span className="art-star star-two">✦</span></div><h1>Choose a conversation</h1><p>Select a chat or start a new message.</p><button className="primary-button" onClick={() => setShowNewChatPanel(true)}><MessageSquarePlus size={17} /> New message</button></div>}
    </section> : activeSection === "calls" ? <section className="section-main call-main"><div className="call-empty"><Phone size={34} /><p>Click <span className="call-empty-action"><Phone size={14} /><Plus size={8} /></span> to start a new voice or video call.</p></div></section> : activeSection === "stories" ? <section className="section-main story-main"><div className="story-select-prompt"><span className="story-view-icon" aria-hidden="true"><i /><i /></span><span>Click to view a story</span></div></section> : <section className="settings-content">
      <header className="settings-page-heading"><button className="icon-button" onClick={() => setActiveSection("chats")} aria-label="Back to chats"><ArrowLeft size={18} /></button><b>{settingsTab}</b></header>
      {settingsTab === "Account" ? <div className="settings-account-page"><div className="settings-profile-large"><Avatar name={settingsName || user.display_name} value={settingsAvatar || user.avatar} size="xl" /><div><b>{settingsName || user.display_name}</b><small>@{user.username}</small></div></div><form className="settings-form" onSubmit={saveProfile}><div className="settings-section-label">PROFILE</div><label>Display name<input value={settingsName} onChange={e => setSettingsName(e.target.value)} maxLength={60} required /></label><fieldset className="avatar-picker"><legend>Avatar</legend>{["", "🌿", "🌙", "☀️", "✳", "✨"].map((avatar, index) => <button type="button" key={index} className={settingsAvatar === avatar ? "chosen" : ""} onClick={() => setSettingsAvatar(avatar)}>{avatar || initials(settingsName || user.display_name)}</button>)}</fieldset><label>About<textarea value={settingsAbout} onChange={e => setSettingsAbout(e.target.value)} maxLength={140} rows={2} /></label><button className="primary-button save-profile" disabled={settingsSaving}>{settingsSaving ? "Saving…" : "Save profile"}</button></form><div className="settings-card"><div className="settings-row"><span>Phone Number</span><b>{user.phone}</b></div><div className="settings-row"><span>Username</span><b>@{user.username}</b></div></div></div> : <div className="settings-preferences">
        {settingsTab === "General" && <><h2>General</h2><div className="settings-card"><div className="settings-row"><span>Phone Number</span><b>{user.phone}</b></div><div className="settings-row"><span>Device Name</span><b>This computer</b></div></div><h3>System</h3><div className="settings-card"><div className="settings-row"><span>Open at computer login</span><button className="toggle on"><i /></button></div><div className="settings-row"><span>Hide menu bar</span><button className="toggle"><i /></button></div><div className="settings-row"><span>Minimize to system tray</span><button className="toggle"><i /></button></div></div><h3>Permissions</h3><div className="settings-card"><div className="settings-row"><span>Microphone</span><b>Allow access</b></div><div className="settings-row"><span>Camera</span><b>Allow access</b></div></div><h3>Updates</h3><div className="settings-card"><div className="settings-row"><span>Automatically download updates</span><button className="toggle on"><i /></button></div></div></>}
        {settingsTab === "Appearance" && <><h2>Appearance</h2><div className="settings-card"><div className="settings-row"><span>Theme</span><button className="select-pill" onClick={() => { const next = !dark; setDark(next); localStorage.setItem("signal-dark", String(next)); }}>{dark ? "Dark" : "Light"}<ChevronDown size={14} /></button></div><div className="settings-row"><span>Chat color</span><button className="select-pill" onClick={() => placeholder("Chat color")}>Signal Blue<span className="blue-dot" /></button></div><div className="settings-row"><span>Zoom level</span><button className="select-pill" onClick={() => placeholder("Zoom level")}>100%<ChevronDown size={14} /></button></div></div></>}
        {settingsTab === "Linked devices" && <><h2>Linked devices</h2><div className="settings-card linked-device-card"><div className="settings-row"><span><Smartphone size={18} />This computer</span><b>Current device <Check size={16} /></b></div><small>Use your account on this computer.</small></div><p className="linked-device-copy">Link Signal on another device to use your account there.</p><button className="primary-button linked-device-button" onClick={() => placeholder("Link new device")}><Plus size={16} /> Link new device</button></>}
        {settingsTab === "Chats" && <><h2>Chats</h2><div className="settings-card"><div className="settings-row"><span>Read receipts</span><button className={`toggle ${readReceipts ? "on" : ""}`} onClick={() => setReadReceipts(value => !value)}><i /></button></div><div className="settings-row"><span>Enter key sends message</span><button className="toggle on"><i /></button></div></div></>}
        {settingsTab === "Calls" && <><h2>Calls</h2><div className="settings-card"><div className="settings-row"><span>Enable incoming calls</span><button className="toggle on"><i /></button></div><div className="settings-row"><span>Play calling sounds</span><button className="toggle on"><i /></button></div><div className="settings-row"><span>Microphone</span><b>Default device</b></div><div className="settings-row"><span>Speakers</span><b>Default device</b></div></div></>}
        {settingsTab === "Notifications" && <><h2>Notifications</h2><div className="settings-card"><div className="settings-row"><span>Desktop notifications</span><button className={`toggle ${notifications ? "on" : ""}`} onClick={() => setNotifications(value => !value)}><i /></button></div><div className="settings-row"><span>Message previews</span><button className="toggle on"><i /></button></div></div></>}
        {settingsTab === "Privacy" && <><h2>Privacy</h2><div className="settings-card"><div className="settings-row"><span>Read receipts</span><button className={`toggle ${readReceipts ? "on" : ""}`} onClick={() => setReadReceipts(value => !value)}><i /></button></div><div className="settings-row"><span>Blocked users</span><button className="select-pill" onClick={() => placeholder("Blocked users")}>Manage<ChevronRight size={14} /></button></div></div></>}
        {settingsTab === "Data usage" && <><h2>Data usage</h2><div className="settings-card"><div className="settings-row"><span>Auto-download media</span><button className="select-pill" onClick={() => placeholder("Media settings")}>Wi-Fi and cellular<ChevronDown size={14} /></button></div></div></>}
        {settingsTab === "Backups" && <><h2>Backups</h2><div className="settings-card"><div className="settings-row"><span>Chat backups</span><button className="select-pill" onClick={() => placeholder("Backups")}>Not configured<ChevronRight size={14} /></button></div></div></>}
      </div>}
      <footer className="settings-page-footer">Secure Messaging Platform <span>·</span> v1.0.0</footer>
    </section>}

    {imagePreview && <Modal onClose={() => setImagePreview(null)} title={`Photo: ${imagePreview.file_name}`} wide>
      <div className="image-viewer">
        <header className="image-viewer-header"><span><b>{imagePreview.file_name}</b><small>Photo preview</small></span><button type="button" onClick={() => setImagePreview(null)} aria-label="Close photo preview"><X size={20} /></button></header>
        <div className="image-viewer-stage"><img src={imagePreview.url} alt={imagePreview.file_name} crossOrigin="use-credentials" /></div>
      </div>
    </Modal>}
    {showCompose && <ComposeModal token={token} conversations={conversations} contacts={contacts} initialMode={composeInitialMode} onClose={() => setShowCompose(false)} onCreated={async (conversation, contact) => { setShowCompose(false); setShowNewChatPanel(false); if (contact) setContacts(current => current.some(p => p.id === contact.id) ? current : [...current, contact].sort((a, b) => a.display_name.localeCompare(b.display_name))); await refreshConversations(conversation.id); setSelectedId(conversation.id); setMobileChat(true); toast("Conversation is ready."); }} toast={toast} />}
    {showAddMembers && selected?.is_group && <AddMembersModal token={token} conversation={selected} contacts={contacts} onClose={() => setShowAddMembers(false)} onAdded={async count => { await refreshConversations(selected.id); setShowAddMembers(false); toast(`${count} ${count === 1 ? "person" : "people"} added to the group.`); }} />}
    <div className={`toast ${toastVisible ? "toast-visible" : ""}`}><span><Check size={14} /></span>{toastText}</div>
  </main>;
}

function NewChatPanel({ token, contacts, railOpen, onOpenRail, onBack, onNewGroup, onCreated }: { token: string; contacts: Person[]; railOpen: boolean; onOpenRail: () => void; onBack: () => void; onNewGroup: () => void; onCreated: (conversation: Conversation, contact?: Person) => void | Promise<void> }) {
  const [search, setSearch] = useState("");
  const [searchMode, setSearchMode] = useState<"name" | "username" | "phone">("name");
  const [results, setResults] = useState<Person[]>([]);
  const [loadingId, setLoadingId] = useState("");
  const [error, setError] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { searchRef.current?.focus(); }, [searchMode]);
  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) { setResults([]); return; }
    let alive = true;
    const timer = setTimeout(() => {
      api<Person[]>(`/users/search?q=${encodeURIComponent(term)}`, token)
        .then(people => { if (alive) setResults(people); })
        .catch(() => { if (alive) setResults([]); });
    }, 180);
    return () => { alive = false; clearTimeout(timer); };
  }, [search, token]);

  async function startConversation(person: Person) {
    setLoadingId(person.id); setError("");
    try {
      let contact: Person | undefined;
      if (!person.is_contact) contact = await api<Person>("/contacts", token, { method: "POST", body: JSON.stringify({ user_id: person.id }) });
      const conversation = await api<Conversation>("/conversations", token, { method: "POST", body: JSON.stringify({ user_id: person.id }) });
      await onCreated(conversation, contact || person);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t start this conversation."); }
    finally { setLoadingId(""); }
  }

  const people = search.trim().length >= 2 ? results : contacts;
  const searchPlaceholder = searchMode === "username" ? "Find by username" : searchMode === "phone" ? "Find by phone number" : "Name, username, or number";
  return <div className="new-chat-panel">
    <header className={`new-chat-header ${railOpen ? "" : "new-chat-header-rail-collapsed"}`}>{!railOpen && <button className="icon-button rail-reopen" onClick={onOpenRail} aria-label="Open navigation panel" title="Open navigation panel"><Menu size={20} /></button>}<button className="icon-button new-chat-back" onClick={onBack} aria-label="Back to chats" title="Back to chats"><ChevronLeft size={22} /></button><b>New chat</b></header>
    <div className="search-wrap new-chat-search"><Search size={17} /><input ref={searchRef} value={search} onChange={event => setSearch(event.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder} />{search && <button onClick={() => setSearch("")} aria-label="Clear search"><X size={14} /></button>}</div>
    <div className="new-chat-actions">
      <button onClick={onNewGroup}><span><Users size={19} /></span><b>New group</b></button>
      <button onClick={() => { setSearchMode("username"); setSearch(""); }}><span className="new-chat-symbol">@</span><b>Find by username</b></button>
      <button onClick={() => { setSearchMode("phone"); setSearch(""); }}><span className="new-chat-symbol">#</span><b>Find by phone number</b></button>
    </div>
    <div className="new-chat-results">
      <b className="new-chat-section-title">{search.trim().length >= 2 ? "People" : "Contacts"}</b>
      {error && <p className="new-chat-error">{error}</p>}
      {people.map(person => <button key={person.id} className="new-chat-person" disabled={loadingId === person.id} onClick={() => startConversation(person)}><Avatar name={person.display_name} value={person.avatar} size="md" online={!!person.online} /><span><b>{person.display_name}</b>{search.trim().length >= 2 && <small>@{person.username} · {person.phone}</small>}</span>{loadingId === person.id ? <span className="new-chat-loading">Opening…</span> : <CirclePlus size={15} />}</button>)}
      {!people.length && <p className="new-chat-empty">{search.trim().length >= 2 ? "No one found. Check the name or number and try again." : "Your contacts will appear here."}</p>}
    </div>
  </div>;
}

function ComposeModal({ token, conversations, contacts, initialMode, onClose, onCreated, toast }: { token: string; conversations: Conversation[]; contacts: Person[]; initialMode: "message" | "group"; onClose: () => void; onCreated: (conversation: Conversation, contact?: Person) => void | Promise<void>; toast: (s: string) => void }) {
  const [mode, setMode] = useState<"message" | "group">(initialMode);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Person[]>([]);
  const [selected, setSelected] = useState<Person[]>([]);
  const [groupName, setGroupName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [addingId, setAddingId] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (search.trim().length < 2) { setResults([]); return; }
    timer.current = setTimeout(() => api<Person[]>(`/users/search?q=${encodeURIComponent(search)}`, token).then(setResults).catch(() => setResults([])), 180);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [search, token]);

  async function startDm(person: Person) {
    setLoading(true); setError("");
    try {
      let contact: Person | undefined;
      if (!person.is_contact) contact = await api<Person>("/contacts", token, { method: "POST", body: JSON.stringify({ user_id: person.id }) });
      const conversation = await api<Conversation>("/conversations", token, { method: "POST", body: JSON.stringify({ user_id: person.id }) });
      await onCreated(conversation, contact || person);
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t start this conversation."); }
    finally { setLoading(false); }
  }

  async function addContact(person: Person) {
    setAddingId(person.id);
    try { await api<Person>("/contacts", token, { method: "POST", body: JSON.stringify({ user_id: person.id }) }); toast(`${person.display_name} added to your contacts.`); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn’t add this contact."); }
    finally { setAddingId(""); }
  }

  async function makeGroup() {
    if (!groupName.trim() || !selected.length) { setError("Add a group name and at least one person."); return; }
    setLoading(true); setError("");
    try { const conversation = await api<Conversation>("/conversations", token, { method: "POST", body: JSON.stringify({ name: groupName, member_ids: selected.map(p => p.id) }) }); await onCreated(conversation); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t create this group."); }
    finally { setLoading(false); }
  }

  const listed = search.trim().length >= 2 ? results : contacts;
  return <Modal onClose={onClose} title={mode === "group" ? "Create a group" : "New message"} wide>
    <div className="compose-modal"><div className="compose-modal-top"><span className="compose-heading-icon"><MessageSquarePlus size={19} /></span><span><b>{mode === "group" ? "Create a group" : "New message"}</b><small>{mode === "group" ? "Bring your favorite people together." : "Find someone to start a conversation."}</small></span><button onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      <div className="compose-tabs"><button className={mode === "message" ? "active" : ""} onClick={() => { setMode("message"); setError(""); }}><MessageCircle size={15} /> Message</button><button className={mode === "group" ? "active" : ""} onClick={() => { setMode("group"); setError(""); }}><Users size={15} /> New group</button></div>
      {mode === "group" && <div className="group-fields"><label>Group name<input value={groupName} onChange={e => setGroupName(e.target.value)} placeholder="Give your group a name" maxLength={60} /></label><label>Add people</label></div>}
      <div className="compose-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, username, or phone" autoFocus />{search && <button onClick={() => setSearch("")} aria-label="Clear search"><X size={14} /></button>}</div>
      {mode === "group" && selected.length > 0 && <div className="selected-chips">{selected.map(p => <button key={p.id} onClick={() => setSelected(current => current.filter(item => item.id !== p.id))}><Avatar name={p.display_name} value={p.avatar} size="sm" />{p.display_name}<X size={12} /></button>)}</div>}
      <div className="compose-results">
        <div className="results-label">{search.length >= 2 ? "PEOPLE" : mode === "group" ? "YOUR CONTACTS" : "YOUR CONTACTS"}</div>
        {listed.map(person => {
          const isSelected = selected.some(p => p.id === person.id);
          return <div className="result-row" key={person.id}><Avatar name={person.display_name} value={person.avatar} size="md" online={!!person.online} /><span className="result-person"><b>{person.display_name}</b><small>@{person.username} <span>·</span> {person.online ? "Online" : person.phone}</small></span>
            {mode === "group" ? <button className={`result-add ${isSelected ? "added" : ""}`} onClick={() => setSelected(current => isSelected ? current.filter(p => p.id !== person.id) : [...current, person])}>{isSelected ? <Check size={15} /> : <Plus size={15} />}</button> : <><button className="result-message" disabled={loading} onClick={() => startDm(person)}>Message <ArrowRight size={14} /></button>{!person.is_contact && <button className="result-contact" disabled={addingId === person.id} onClick={() => addContact(person)} title="Add to contacts"><UserPlus size={15} /></button>}</>}
          </div>;
        })}
        {!listed.length && <div className="results-empty"><span><Users size={18} /></span><b>{search.length < 2 ? "No contacts yet" : "No one found"}</b><small>{search.length < 2 ? "Search for someone by name or username." : "Double-check the spelling or try their phone number."}</small></div>}
      </div>
      {error && <p className="form-error compose-error">{error}</p>}
      <div className="compose-bottom">{mode === "message" ? <span><LockKeyhole size={12} /> Only people you choose can message you.</span> : <button className="primary-button" onClick={makeGroup} disabled={loading}><Users size={15} />{loading ? "Creating…" : `Create group${selected.length ? ` · ${selected.length + 1}` : ""}`}</button>}</div>
    </div>
  </Modal>;
}

function AddMembersModal({ token, conversation, contacts, onClose, onAdded }: { token: string; conversation: Conversation; contacts: Person[]; onClose: () => void; onAdded: (count: number) => void | Promise<void> }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Person[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const memberIds = new Set(conversation.members.map(member => member.id));

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (search.trim().length < 2) { setResults(contacts.filter(person => !memberIds.has(person.id))); return; }
    timer.current = setTimeout(() => api<Person[]>(`/users/search?q=${encodeURIComponent(search)}`, token).then(setResults).catch(() => setResults([])), 180);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [search, token, contacts, conversation.id]);

  async function add(person: Person) {
    setError(""); setAdding(true);
    try {
      await api(`/conversations/${conversation.id}/members`, token, { method: "POST", body: JSON.stringify({ member_ids: [person.id] }) });
      await onAdded(1);
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t add this person."); }
    finally { setAdding(false); }
  }

  const eligible = results.filter(person => !memberIds.has(person.id));
  return <Modal onClose={onClose} title="Add people to group" wide>
    <div className="compose-modal"><div className="compose-modal-top"><span className="compose-heading-icon"><UserPlus size={19} /></span><span><b>Add people</b><small>Invite someone to {conversation.name}.</small></span><button onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      <div className="compose-search member-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, username, or phone" autoFocus /></div>
      <div className="compose-results"><div className="results-label">PEOPLE YOU CAN ADD</div>
        {eligible.map(person => <div className="result-row" key={person.id}><Avatar name={person.display_name} value={person.avatar} size="md" online={!!person.online} /><span className="result-person"><b>{person.display_name}</b><small>@{person.username}</small></span><button className="result-message" disabled={adding} onClick={() => add(person)}>Add <Plus size={14} /></button></div>)}
        {!eligible.length && <div className="results-empty"><span><Users size={18} /></span><b>{search.length < 2 ? "Everyone’s already here" : "No one to add"}</b><small>{search.length < 2 ? "Search for someone outside this group." : "Try another name or username."}</small></div>}
      </div>{error && <p className="form-error compose-error">{error}</p>}
      <div className="compose-bottom"><span><Shield size={12} /> Only group admins can add people.</span></div>
    </div>
  </Modal>;
}
