"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowDown, ArrowLeft, ArrowRight, Bell, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight,
  CircleHelp, CirclePlus, Clock3, Ellipsis, Eye, EyeOff, Fingerprint, Image, Info, LockKeyhole, LogOut, MessageCircle,
  MessageSquarePlus, Mic, MoreHorizontal, PanelLeftClose, Paperclip, Phone, Plus, Search, Send, Settings,
  Shield, Smile, Sparkles, ThumbsUp, UserPlus, Users, Video, X, Zap,
} from "lucide-react";
import { api, formatDay, formatListTime, formatMessageTime, getApiBase, initials, type Conversation, type Message, type Person, type User } from "@/lib/api";

const COOKIE_SESSION = "cookie-session";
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
  return <span className={`avatar ${size} ${color} ${group ? "group-avatar" : ""}`} aria-label={name}>{group ? <Users size={size === "sm" ? 14 : 17} /> : value || initials(name)}{online && <i className="online-dot" />}</span>;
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

function PasswordField({ label, value, onChange, placeholder, autoComplete, minLength }: { label: string; value: string; onChange: (value: string) => void; placeholder: string; autoComplete: string; minLength?: number }) {
  const [visible, setVisible] = useState(false);
  return <label>{label}<span className="password-input-wrap">
    <input type={visible ? "text" : "password"} value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} required minLength={minLength} maxLength={128} autoComplete={autoComplete} />
    <button type="button" aria-label={visible ? "Hide password" : "Show password"} title={visible ? "Hide password" : "Show password"} onClick={() => setVisible(value => !value)}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
  </span></label>;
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

function AuthScreen({ onSession }: { onSession: (data: { user: User }) => void | Promise<void> }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [loginMethod, setLoginMethod] = useState<"phone" | "email">("phone");
  const [step, setStep] = useState<"account" | "code">("account");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneCountry, setPhoneCountry] = useState("IN");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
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
      const result = await api<{ user: User }>("/auth/otp/verify", undefined, { method: "POST", body: JSON.stringify({ challenge_id: challengeId, code: otp }) });
      await onSession(result);
    } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong."); }
    finally { setBusy(false); }
  }

  async function sendCode(event?: FormEvent) {
    event?.preventDefault(); setBusy(true); setError(""); setNotice(""); setDuplicateFields([]);
    try {
      const body = mode === "register"
        ? { intent: mode, email, phone: `${selectedPhoneCountry.dial}${phone}`, password, username, display_name: displayName }
        : { intent: mode, identifier: loginMethod === "phone" ? `${selectedPhoneCountry.dial}${phone}` : identifier, password };
      const result = await api<{ challenge_id: string; resend_in_seconds: number; delivery_hint: string; message: string }>("/auth/otp/send", undefined, { method: "POST", body: JSON.stringify(body) });
      setChallengeId(result.challenge_id); setDeliveryHint(result.delivery_hint); setNotice(result.message); setResendIn(result.resend_in_seconds); setOtp(""); setStep("code");
    }
    catch (e) {
      const message = e instanceof Error ? e.message : "We couldn’t send a verification code.";
      setError(message);
      const normalized = message.toLowerCase();
      setDuplicateFields(["email address", "phone number", "username"].filter(field => normalized.includes(field)));
    }
    finally { setBusy(false); }
  }

  return <main className="auth-shell">
    <div className="auth-form-wrap">
      <div className="auth-brand"><span className="signal-mark"><MessageCircle size={21} fill="currentColor" /></span><span>Signal</span></div>
      <h2>{step === "code" ? "Enter your code" : mode === "register" ? "Create your account" : "Sign in to Signal"}</h2>
      <p className="auth-subtitle">{step === "code" ? `Enter the code sent to ${deliveryHint}.` : mode === "register" ? "Create your account with a phone number and email." : "Sign in with your phone or email, then confirm the email code."}</p>
      <form onSubmit={step === "code" ? submit : sendCode} className="auth-form">
        {step === "account" ? mode === "register" ? <>
            <label>Your name<input value={displayName} onChange={e => { setDisplayName(e.target.value); setError(""); setDuplicateFields([]); }} placeholder="Display name" required minLength={2} maxLength={60} autoComplete="name" /></label>
            <label>Username<input value={username} onChange={e => { setUsername(e.target.value.replace(/^@/, "")); setError(""); setDuplicateFields([]); }} placeholder="Username" required minLength={3} maxLength={32} autoCapitalize="none" autoComplete="username" />{duplicateFields.includes("username") && <small className="field-error">This username is already registered.</small>}</label>
            <PhoneNumberField countryId={phoneCountry} phone={phone} onCountryChange={value => { setPhoneCountry(value); setError(""); setDuplicateFields([]); }} onPhoneChange={value => { setPhone(value); setError(""); setDuplicateFields([]); }} hint="The selected country code is added automatically. Enter digits only. Each number can belong to one account." duplicate={duplicateFields.includes("phone number")} />
            <label>Email address<input type="email" value={email} onChange={e => { setEmail(e.target.value); setError(""); setDuplicateFields([]); }} placeholder="you@example.com" required autoComplete="email" autoCapitalize="none" /><small className={duplicateFields.includes("email address") ? "field-error" : ""}>{duplicateFields.includes("email address") ? "This email address is already registered." : "Your one-time verification code will be sent here."}</small></label>
            <PasswordField label="Password" value={password} onChange={setPassword} placeholder="At least 8 characters" autoComplete="new-password" minLength={8} />
          </> : <>
            <div className="login-method-switch" aria-label="Sign in with">
              <button type="button" className={loginMethod === "phone" ? "active" : ""} aria-pressed={loginMethod === "phone"} onClick={() => { setLoginMethod("phone"); setError(""); }}>Phone</button>
              <button type="button" className={loginMethod === "email" ? "active" : ""} aria-pressed={loginMethod === "email"} onClick={() => { setLoginMethod("email"); setError(""); }}>Email</button>
            </div>
            {loginMethod === "phone"
              ? <PhoneNumberField countryId={phoneCountry} phone={phone} onCountryChange={setPhoneCountry} onPhoneChange={setPhone} hint="Choose your country code and enter your number." />
              : <label>Email address<input type="email" value={identifier} onChange={e => setIdentifier(e.target.value)} placeholder="you@example.com" required autoComplete="email" autoCapitalize="none" /></label>}
            <PasswordField label="Password" value={password} onChange={setPassword} placeholder="Your password" autoComplete="current-password" />
          </> : <label>Email verification code<input className="otp-input" value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="Enter code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus required /></label>}
        {notice && <div className="auth-notice">{notice}</div>}
        {step === "code" && <div className="auth-notice">{mode === "register" ? "Your account is created only after you verify this code. " : "You can sign in only after you verify this code. "}If no email arrives, check Spam or go back and correct the email address.</div>}
        {error && <div className="form-error">{error}</div>}
        <button className="primary-button auth-submit" disabled={busy}>{busy ? <span className="mini-spinner" /> : step === "code" ? "Verify and continue" : mode === "register" ? "Create account & email code" : "Continue with email code"}<ArrowRight size={17} /></button>
      </form>
      {step === "code" && <div className="auth-code-actions"><button className="text-button" onClick={() => { setStep("account"); setOtp(""); setChallengeId(""); setError(""); }}>Change sign-in details</button><button className="text-button" disabled={busy || resendIn > 0} onClick={() => void sendCode()}>{resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}</button></div>}
      <p className="switch-auth">{mode === "register" ? "Already have an account?" : "New to Signal?"} <button onClick={() => { setMode(mode === "register" ? "login" : "register"); setStep("account"); setError(""); setNotice(""); setChallengeId(""); setDuplicateFields([]); }}>{mode === "register" ? "Sign in" : "Create an account"}</button></p>
      <p className="auth-legal"><LockKeyhole size={12} /> Sign-up and sign-in codes are sent to email.</p>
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
  const [filter, setFilter] = useState("all");
  const [showCompose, setShowCompose] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [mobileChat, setMobileChat] = useState(false);
  const [typing, setTyping] = useState("");
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [activeMessage, setActiveMessage] = useState<string | null>(null);
  const [toastText, setToastText] = useState("");
  const [toastVisible, setToastVisible] = useState(false);
  const [sendError, setSendError] = useState("");
  const [dark, setDark] = useState(false);
  const [disappearing, setDisappearing] = useState(0);
  const [showJump, setShowJump] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [settingsName, setSettingsName] = useState("");
  const [settingsAbout, setSettingsAbout] = useState("");
  const [settingsAvatar, setSettingsAvatar] = useState("");
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsCurrentPassword, setSettingsCurrentPassword] = useState("");
  const [settingsNewPassword, setSettingsNewPassword] = useState("");
  const [settingsConfirmPassword, setSettingsConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [contactNameDraft, setContactNameDraft] = useState("");
  const [contactNameEditing, setContactNameEditing] = useState(false);
  const [contactNameSaving, setContactNameSaving] = useState(false);
  const [readReceipts, setReadReceipts] = useState(true);
  const [notifications, setNotifications] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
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

  const enterSession = useCallback(async (session: { user: User }) => {
    localStorage.removeItem("signal-demo-session"); localStorage.removeItem("signal-demo-signed-out");
    setToken(COOKIE_SESSION); setUser(session.user); setConnectionError(false);
    try { await loadInbox(COOKIE_SESSION); } catch { setConnectionError(true); }
    setReady(true);
  }, [loadInbox]);

  useEffect(() => {
    setDark(localStorage.getItem("signal-dark") === "true");
    localStorage.removeItem("signal-demo-session"); localStorage.removeItem("signal-demo-signed-out");
    (async () => {
      try {
        const me = await api<User>("/me");
        setToken(COOKIE_SESSION); setUser(me); await loadInbox(COOKIE_SESSION); setConnectionError(false);
      } catch { setToken(null); setUser(null); }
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
      currentSocket.onopen = () => { hasConnected = true; setLiveState("connected"); void syncAfterConnect(); };
      currentSocket.onmessage = event => {
        const data = JSON.parse(event.data) as Record<string, any>;
        if (data.type === "message:new") {
          const message = data.message as Message;
          setConversations(current => current.map(c => c.id === data.conversation_id ? { ...c, last_message: { id: message.id, body: message.body, sender_id: message.sender_id, sender_name: message.sender_name, created_at: message.created_at }, unread_count: c.id === selectedIdRef.current ? 0 : c.unread_count + 1 } : c).sort((a, b) => new Date(b.last_message?.created_at || b.created_at).getTime() - new Date(a.last_message?.created_at || a.created_at).getTime()));
          if (data.conversation_id === selectedIdRef.current) {
            setMessages(current => current.some(m => m.id === message.id) ? current : [...current, message]);
            void markConversationRead(data.conversation_id, token);
            if (notifications && typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && document.hidden) new Notification(message.sender_name, { body: message.body });
          }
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

  useEffect(() => {
    setContactNameDraft(selectedPerson?.nickname || "");
    setContactNameEditing(false);
  }, [selectedId, selectedPerson?.nickname]);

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
    setSelectedId(conversation.id); setMobileChat(true); setInfoOpen(false); setShowJump(false);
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

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault();
    if (!token || !selected || !draft.trim()) return;
    const body = draft.trim(); setDraft(""); setSendError(""); setReplyTo(null); emitTyping(false);
    if (draftRef.current) draftRef.current.style.height = "auto";
    try {
      const message = await api<Message>(`/conversations/${selected.id}/messages`, token, { method: "POST", body: JSON.stringify({ body, reply_to_id: replyTo?.id || null, disappearing_seconds: disappearing || null }) });
      setMessages(current => current.some(m => m.id === message.id) ? current : [...current, message]);
      setConversations(current => current.map(c => c.id === selected.id ? { ...c, unread_count: 0, last_message: { id: message.id, body: message.body, sender_id: user?.id || "", sender_name: user?.display_name || "You", created_at: message.created_at } } : c).sort((a, b) => new Date(b.last_message?.created_at || b.created_at).getTime() - new Date(a.last_message?.created_at || a.created_at).getTime()));
    } catch (e) { setDraft(body); setSendError(e instanceof Error ? e.message : "Message wasn’t sent. Try again."); }
  }

  async function toggleReaction(message: Message, emoji: string) {
    if (!token) return;
    try {
      const updated = await api<Message>(`/messages/${message.id}/reaction`, token, { method: "PUT", body: JSON.stringify({ emoji }) });
      setMessages(current => current.map(m => m.id === updated.id ? updated : m));
    } catch { toast("Couldn’t add that reaction."); }
    setActiveMessage(null);
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault(); if (!token) return;
    setSettingsSaving(true);
    try { const updated = await api<User>("/me", token, { method: "PATCH", body: JSON.stringify({ display_name: settingsName, about: settingsAbout, avatar: settingsAvatar }) }); setUser(updated); await loadInbox(token, selectedId); toast("Your profile has been updated."); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn’t save your profile."); }
    finally { setSettingsSaving(false); }
  }

  async function savePassword(event: FormEvent) {
    event.preventDefault(); if (!token) return;
    setPasswordError("");
    if (settingsNewPassword !== settingsConfirmPassword) { setPasswordError("The new passwords do not match."); return; }
    if (settingsNewPassword === settingsCurrentPassword) { setPasswordError("Choose a new password that differs from your current password."); return; }
    setPasswordSaving(true);
    try {
      await api<{ ok: boolean }>("/me/password", token, { method: "POST", body: JSON.stringify({ current_password: settingsCurrentPassword, new_password: settingsNewPassword }) });
      setSettingsCurrentPassword(""); setSettingsNewPassword(""); setSettingsConfirmPassword("");
      toast("Your password has been changed.");
    } catch (e) { setPasswordError(e instanceof Error ? e.message : "Couldn’t change your password."); }
    finally { setPasswordSaving(false); }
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
    localStorage.removeItem("signal-demo-session"); localStorage.removeItem("signal-demo-signed-out");
    setToken(null); setUser(null); setConversations([]); setContacts([]); setMessages([]); setSelectedId(null); setShowSettings(false); setMobileChat(false);
  }

  async function refreshConversations(preferred?: string) {
    if (!token) return;
    await loadInbox(token, preferred || selectedId);
  }

  function placeholder(label: string) { toast(`${label} is coming soon.`); }

  if (!ready) return <main className="boot-screen"><span className="boot-logo"><MessageCircle fill="currentColor" /></span><span className="boot-word">Signal</span><span className="loading-line" /></main>;
  if (!token || !user) return <AuthScreen onSession={enterSession} />;

  return <main className={`app-shell ${dark ? "dark" : ""}`}>
    {connectionError && <div className="connection-banner"><span>Can’t connect to Signal</span><button onClick={() => window.location.reload()}>Try again</button></div>}
    <aside className={`sidebar ${mobileChat ? "sidebar-hidden-mobile" : ""}`}>
      <header className="sidebar-top">
        <button className="brand-button" aria-label="Signal home"><span className="signal-mark"><MessageCircle size={21} fill="currentColor" /></span><span>Signal</span></button>
        <div className="sidebar-actions">
          <button className="icon-button" aria-label="Settings" title="Settings" onClick={() => setShowSettings(true)}><Settings size={19} /></button>
          <button className="icon-button compose-button" aria-label="New message" title="New message" onClick={() => setShowCompose(true)}><MessageSquarePlus size={19} /></button>
        </div>
      </header>
      <div className="profile-strip" onClick={() => setShowSettings(true)} role="button" tabIndex={0} onKeyDown={e => e.key === "Enter" && setShowSettings(true)}>
        <Avatar name={user.display_name} value={user.avatar} size="sm" online />
        <span className="profile-copy"><b>{user.display_name}</b><small>My profile</small></span>
        <ChevronDown size={15} className="muted-icon" />
      </div>
      <div className="search-wrap"><Search size={16} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search" aria-label="Search conversations" />{query && <button aria-label="Clear search" onClick={() => setQuery("")}><X size={14} /></button>}<kbd>⌘ K</kbd></div>
      <div className="conversation-toolbar"><div className="filter-tabs" role="tablist" aria-label="Conversation filters">
        {[ ["all", "All"], ["unread", "Unread"], ["groups", "Groups"] ].map(([key, label]) => <button key={key} role="tab" aria-selected={filter === key} className={filter === key ? "active" : ""} onClick={() => setFilter(key)}>{label}</button>)}
      </div><button className="small-round-button" onClick={() => setShowCompose(true)} aria-label="Start a conversation"><Plus size={18} /></button></div>
      <div className="inbox-heading"><span>{filter === "unread" ? "UNREAD" : filter === "groups" ? "YOUR GROUPS" : "MESSAGES"}</span><button className="dots-button" aria-label="More inbox options" onClick={() => placeholder("Inbox options")}><Ellipsis size={17} /></button></div>
      <div className="conversation-list">
        {filtered.map(conversation => {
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
        {!filtered.length && <div className="empty-list"><span className="empty-icon"><Search size={19} /></span><b>{query ? "No matches yet" : filter === "unread" ? "All caught up" : "Nothing here yet"}</b><span>{query ? "Try another name or message." : filter === "unread" ? "Your unread conversations will show up here." : "Start a conversation with someone you know."}</span>{!query && filter !== "unread" && <button onClick={() => setShowCompose(true)}><Plus size={14} /> New message</button>}</div>}
      </div>
      <footer className="sidebar-footer"><button onClick={() => setShowSettings(true)}><Shield size={15} /> <span>Signal is private</span></button><span className={`live-indicator ${liveState}`} title={`Real-time connection: ${liveState}`} aria-live="polite"><i />{liveState === "connected" ? "Live" : liveState === "connecting" ? "Connecting" : liveState === "reconnecting" ? "Retrying" : "Offline"}</span><button className="help-link" onClick={() => placeholder("Help center")}><CircleHelp size={16} /></button></footer>
    </aside>

    <section className={`chat-pane ${mobileChat ? "chat-mobile-active" : ""}`}>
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
            <span className="header-divider" />
            <button className={`icon-button ${infoOpen ? "active-icon" : ""}`} title="Conversation info" aria-label="Conversation info" onClick={() => setInfoOpen(!infoOpen)}><Info size={18} /></button>
            <button className="icon-button more-header" title="More options" aria-label="More options" onClick={() => placeholder("Conversation options")}><Ellipsis size={19} /></button>
          </div>
        </header>
        <div className="encryption-note"><span className="lock-badge"><LockKeyhole size={12} /></span><span>End-to-end encryption is not enabled in this demo.</span><button onClick={() => placeholder("Safety number")}>Learn more</button></div>
        <div className={`chat-content ${infoOpen ? "with-info" : ""}`}>
          <div className="message-column" ref={listRef} onScroll={e => { const el = e.currentTarget; setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 180); }}>
            <div className="conversation-intro">
              <Avatar name={selected.name} value={selected.avatar} size="xl" group={selected.is_group} />
              <div className="intro-name">{selected.name}</div>
              <div className="intro-handle">{selected.is_group ? `${selected.members.length} people · ${selected.members.filter(m => m.online).length} online` : `@${selected.members.find(m => m.id !== user.id)?.username}`}</div>
              <span className="verified-note"><Shield size={13} /> Demo conversation</span>
            </div>
            {loadingMessages && <div className="messages-loading"><span className="mini-spinner" /></div>}
            {!loadingMessages && messages.map((message, index) => {
              const previous = messages[index - 1];
              const next = messages[index + 1];
              const sameDay = previous && new Date(previous.created_at).toDateString() === new Date(message.created_at).toDateString();
              const isOwn = message.sender_id === user.id;
              const senderName = selected.members.find(member => member.id === message.sender_id)?.display_name || message.sender_name;
              const compact = previous && previous.sender_id === message.sender_id && new Date(message.created_at).getTime() - new Date(previous.created_at).getTime() < 4 * 60 * 1000 && new Date(previous.created_at).toDateString() === new Date(message.created_at).toDateString();
              const replied = message.reply_to_id ? messages.find(m => m.id === message.reply_to_id) : null;
              const repliedSenderName = replied ? selected.members.find(member => member.id === replied.sender_id)?.display_name || replied.sender_name : "";
              const isLastOwn = isOwn && !messages.slice(index + 1).some(m => m.sender_id === user.id);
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
                      {replied && <button className="quoted-message" onClick={() => document.getElementById(`message-${replied.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}><span>{repliedSenderName}</span>{replied.body}</button>}
                      <span className="bubble-text">{message.body}</span>
                      <span className="message-meta"><time>{formatMessageTime(message.created_at)}</time>{isOwn && <MessageStatus status={message.status} />}</span>
                    </div>
                    {!!message.reactions.length && <div className={`reaction-list ${isOwn ? "reaction-own" : ""}`}>{Array.from(new Set(message.reactions.map(r => r.emoji))).map(emoji => <button key={emoji} onClick={() => toggleReaction(message, emoji)}>{emoji}<small>{message.reactions.filter(r => r.emoji === emoji).length}</small></button>)}</div>}
                    {isLastOwn && message.status === "read" && <span className="read-label">Read</span>}
                  </div>
                </div>
              </div>;
            })}
            {typing && <div className="typing-row">{selected.is_group && <Avatar name={typing} size="sm" />}<span className="typing-bubble"><i /><i /><i /></span><small>{typing} is typing</small></div>}
            {!loadingMessages && !messages.length && <div className="first-message-hint"><span>👋</span><b>Say hello to {selected.name}</b><small>This is the start of your conversation.</small></div>}
          </div>
          {showJump && <button className="jump-bottom" aria-label="Jump to latest message" onClick={() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); setShowJump(false); }}><ArrowDown size={17} /></button>}
          {infoOpen && <aside className="info-panel">
            <div className="info-header"><b>Conversation details</b><button className="icon-button" onClick={() => setInfoOpen(false)} aria-label="Close details"><X size={17} /></button></div>
            <div className="info-profile"><Avatar name={selected.name} value={selected.avatar} size="xl" group={selected.is_group} /><b>{selected.name}</b><small>{selected.is_group ? "Group conversation" : `@${selectedPerson?.username}`}</small>
              {!selected.is_group && (contactNameEditing ? <form className="private-name-form" onSubmit={savePrivateName}><label>Private name<input autoFocus value={contactNameDraft} onChange={event => setContactNameDraft(event.target.value)} maxLength={60} placeholder={selectedPerson?.account_display_name || selectedPerson?.display_name} /><small>Only you will see this name. Leave blank to use their profile name.</small></label><div><button type="button" onClick={() => { setContactNameDraft(selectedPerson?.nickname || ""); setContactNameEditing(false); }}>Cancel</button><button type="submit" className="primary-button" disabled={contactNameSaving}>{contactNameSaving ? "Saving…" : "Save name"}</button></div></form> : <button className="private-name-button" onClick={() => { setContactNameDraft(selectedPerson?.nickname || ""); setContactNameEditing(true); }}>{selectedPerson?.nickname ? "Edit private name" : "Set private name"}</button>)}
            </div>
            {!selected.is_group && <div className="info-status"><span className="status-dot" /> {selected.members.find(m => m.id !== user.id)?.online ? "Active now" : "Active recently"}</div>}
            <div className="info-section"><div className="info-section-title">{selected.is_group ? `PEOPLE · ${selected.members.length}` : "ABOUT"}{selected.is_group && selected.members.find(m => m.id === user.id)?.role === "admin" && <button title="Add people" onClick={() => setShowAddMembers(true)}><UserPlus size={15} /></button>}</div>
              {selected.is_group ? selected.members.map(member => <div className="member-row" key={member.id}><Avatar name={member.display_name} value={member.avatar} size="sm" online={!!member.online} /><span>{member.display_name}<small>{member.role === "admin" ? "Admin" : `@${member.username}`}</small></span>{member.id === user.id && <small className="you-label">You</small>}{member.role !== "admin" && selected.members.find(m => m.id === user.id)?.role === "admin" && <button className="remove-member" title={`Remove ${member.display_name}`} onClick={async () => { try { await api(`/conversations/${selected.id}/members/${member.id}`, token, { method: "DELETE" }); await refreshConversations(selected.id); toast(`${member.display_name} was removed.`); } catch (e) { toast(e instanceof Error ? e.message : "Couldn’t remove member."); } }}>×</button>}</div>) : <p className="about-copy">{selected.members.find(m => m.id !== user.id)?.about || "Nothing here just yet."}</p>}
            </div>
            <div className="info-section info-options"><button onClick={() => { setDisappearing(disappearing ? 0 : 86400); toast(disappearing ? "Disappearing messages are off." : "Messages will disappear after 24 hours."); }}><Clock3 size={16} /><span>Disappearing messages</span><small>{disappearing ? "24 hours" : "Off"}</small></button><button onClick={() => placeholder("Shared media")}><Image size={16} /><span>Media & links</span><ChevronRight size={15} /></button><button onClick={() => placeholder("Safety number")}><Shield size={16} /><span>Verify safety number</span><ChevronRight size={15} /></button></div>
            <button className="danger-action" onClick={() => placeholder("Block contact")}>Block {selected.is_group ? "group" : "contact"}</button>
          </aside>}
        </div>
        <div className="composer-zone">
          {sendError && <div className="send-error">{sendError}<button onClick={() => setSendError("")} aria-label="Dismiss error"><X size={13} /></button></div>}
          {replyTo && <div className="reply-preview"><span><b>Replying to {selected?.members.find(member => member.id === replyTo.sender_id)?.display_name || replyTo.sender_name}</b><small>{replyTo.body}</small></span><button aria-label="Cancel reply" onClick={() => setReplyTo(null)}><X size={16} /></button></div>}
          {disappearing > 0 && <div className="expiry-note"><Clock3 size={12} /> Messages in this chat disappear after 24 hours <button onClick={() => setDisappearing(0)}>Turn off</button></div>}
          <form className="composer" onSubmit={sendMessage}>
            <button type="button" className="composer-icon attachment-button" aria-label="Attach file" onClick={() => placeholder("Attachments")}><Paperclip size={20} /></button>
            <div className="composer-field"><textarea ref={draftRef} rows={1} value={draft} onChange={e => changeDraft(e.target.value)} onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendMessage(); } }} placeholder="Write a message…" aria-label="Write a message" /><button type="button" className="composer-emoji" aria-label="Add emoji" onClick={() => changeDraft(`${draft}😊`)}><Smile size={19} /></button></div>
            {draft.trim() ? <button type="submit" className="send-button" aria-label="Send message"><Send size={18} fill="currentColor" /></button> : <button type="button" className="composer-icon voice-button" aria-label="Record voice message" onClick={() => placeholder("Voice messages")}><Mic size={20} /></button>}
          </form>
          <div className="composer-footnote"><LockKeyhole size={11} /> Saved to your demo account <span>·</span> <kbd>Enter</kbd> to send</div>
        </div>
      </> : <div className="empty-chat"><div className="empty-chat-art"><span className="art-orbit" /><span className="art-orbit two" /><span className="art-message"><MessageCircle size={44} fill="currentColor" /></span><span className="art-star star-one">✳</span><span className="art-star star-two">✦</span></div><p className="eyebrow">Your inbox, your way</p><h1>Good conversations<br />start with <em>hello.</em></h1><p>Choose a conversation or reach out to someone new.</p><button className="primary-button" onClick={() => setShowCompose(true)}><MessageSquarePlus size={17} /> Start a conversation</button><div className="privacy-prompt"><LockKeyhole size={14} /> Private messages. Peaceful mind.</div></div>}
    </section>

    {showCompose && <ComposeModal token={token} conversations={conversations} contacts={contacts} onClose={() => setShowCompose(false)} onCreated={async (conversation, contact) => { setShowCompose(false); if (contact) setContacts(current => current.some(p => p.id === contact.id) ? current : [...current, contact].sort((a, b) => a.display_name.localeCompare(b.display_name))); await refreshConversations(conversation.id); setSelectedId(conversation.id); setMobileChat(true); toast("Conversation is ready."); }} toast={toast} />}
    {showAddMembers && selected?.is_group && <AddMembersModal token={token} conversation={selected} contacts={contacts} onClose={() => setShowAddMembers(false)} onAdded={async count => { await refreshConversations(selected.id); setShowAddMembers(false); toast(`${count} ${count === 1 ? "person" : "people"} added to the group.`); }} />}
    {showSettings && <Modal onClose={() => setShowSettings(false)} title="Settings">
      <div className="settings-modal"><div className="settings-top"><span className="settings-icon"><Settings size={18} /></span><span><b>Settings</b><small>Make Signal feel like yours.</small></span><button onClick={() => setShowSettings(false)} aria-label="Close settings"><X size={18} /></button></div>
        <div className="settings-profile"><Avatar name={settingsName || user.display_name} value={settingsAvatar} size="lg" online /><span><b>{settingsName || user.display_name}</b><small>@{user.username}</small></span><button onClick={() => document.getElementById("profile-name")?.focus()}>Edit</button></div>
        <form className="settings-form" onSubmit={saveProfile}>
          <div className="settings-section-label">YOUR PROFILE</div>
          <label>Display name<input id="profile-name" value={settingsName} onChange={e => setSettingsName(e.target.value)} maxLength={60} required /></label>
          <fieldset className="avatar-picker"><legend>Profile avatar</legend>{["", "🌿", "🌙", "☀️", "✳", "✨"].map((avatar, index) => <button type="button" key={index} className={settingsAvatar === avatar ? "chosen" : ""} aria-label={avatar ? `Choose ${avatar} avatar` : "Use initials as avatar"} onClick={() => setSettingsAvatar(avatar)}>{avatar || initials(settingsName || user.display_name)}</button>)}</fieldset>
          <label>About<textarea value={settingsAbout} onChange={e => setSettingsAbout(e.target.value)} maxLength={140} placeholder="A little about you" rows={2} /></label>
          <button className="primary-button save-profile" disabled={settingsSaving}>{settingsSaving ? "Saving…" : "Save profile"}</button>
        </form>
        <div className="settings-section-label settings-label-gap">ACCOUNT DETAILS · CANNOT BE CHANGED</div>
        <div className="settings-form account-readonly">
          <label>Username<input value={`@${user.username}`} readOnly /></label>
          <label>Phone number<input value={user.phone || "Not set"} readOnly /></label>
          <label>Email address<input value={user.email || "Not set"} readOnly /></label>
          <small>Username, phone number, and email are permanent for this account.</small>
        </div>
        <div className="settings-section-label settings-label-gap">CHANGE PASSWORD</div>
        <form className="settings-form" onSubmit={savePassword}>
          <PasswordField label="Current password" value={settingsCurrentPassword} onChange={setSettingsCurrentPassword} placeholder="Current password" autoComplete="current-password" />
          <PasswordField label="New password" value={settingsNewPassword} onChange={setSettingsNewPassword} placeholder="At least 8 characters" autoComplete="new-password" minLength={8} />
          <PasswordField label="Confirm new password" value={settingsConfirmPassword} onChange={setSettingsConfirmPassword} placeholder="Re-enter new password" autoComplete="new-password" minLength={8} />
          {passwordError && <div className="form-error">{passwordError}</div>}
          <button className="primary-button save-profile" disabled={passwordSaving}>{passwordSaving ? "Updating…" : "Update password"}</button>
        </form>
        <div className="settings-section-label settings-label-gap">PREFERENCES</div>
        <div className="setting-row"><span className="setting-symbol"><Shield size={16} /></span><span><b>Read receipts</b><small>Let people know when you’ve read their messages.</small></span><button className={`toggle ${readReceipts ? "on" : ""}`} onClick={() => setReadReceipts(!readReceipts)} aria-label="Toggle read receipts"><i /></button></div>
        <div className="setting-row"><span className="setting-symbol"><Bell size={16} /></span><span><b>Notifications</b><small>Get notified when a message arrives.</small></span><button className={`toggle ${notifications ? "on" : ""}`} onClick={() => { const next = !notifications; setNotifications(next); if (next && "Notification" in window && Notification.permission === "default") Notification.requestPermission(); }} aria-label="Toggle notifications"><i /></button></div>
        <div className="setting-row"><span className="setting-symbol"><Sparkles size={16} /></span><span><b>Dark appearance</b><small>Easy on the eyes, day or night.</small></span><button className={`toggle ${dark ? "on" : ""}`} onClick={() => { const next = !dark; setDark(next); localStorage.setItem("signal-dark", String(next)); }} aria-label="Toggle dark appearance"><i /></button></div>
        <button className="logout-button" onClick={signOut}><LogOut size={16} /> Sign out</button>
        <div className="settings-version"><a href="mailto:signal.chat.app.1@gmail.com">Need help? signal.chat.app.1@gmail.com</a><br />Signal for the web <span>·</span> v1.0.0 <span>·</span> Made for good conversations</div>
      </div>
    </Modal>}
    <div className={`toast ${toastVisible ? "toast-visible" : ""}`}><span><Check size={14} /></span>{toastText}</div>
  </main>;
}

function ComposeModal({ token, conversations, contacts, onClose, onCreated, toast }: { token: string; conversations: Conversation[]; contacts: Person[]; onClose: () => void; onCreated: (conversation: Conversation, contact?: Person) => void | Promise<void>; toast: (s: string) => void }) {
  const [mode, setMode] = useState<"message" | "group">("message");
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
      <div className="compose-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, username, or email" autoFocus />{search && <button onClick={() => setSearch("")} aria-label="Clear search"><X size={14} /></button>}</div>
      {mode === "group" && selected.length > 0 && <div className="selected-chips">{selected.map(p => <button key={p.id} onClick={() => setSelected(current => current.filter(item => item.id !== p.id))}><Avatar name={p.display_name} value={p.avatar} size="sm" />{p.display_name}<X size={12} /></button>)}</div>}
      <div className="compose-results">
        <div className="results-label">{search.length >= 2 ? "PEOPLE" : mode === "group" ? "YOUR CONTACTS" : "YOUR CONTACTS"}</div>
        {listed.map(person => {
          const isSelected = selected.some(p => p.id === person.id);
          return <div className="result-row" key={person.id}><Avatar name={person.display_name} value={person.avatar} size="md" online={!!person.online} /><span className="result-person"><b>{person.display_name}</b><small>@{person.username} <span>·</span> {person.online ? "Online" : person.email || person.phone}</small></span>
            {mode === "group" ? <button className={`result-add ${isSelected ? "added" : ""}`} onClick={() => setSelected(current => isSelected ? current.filter(p => p.id !== person.id) : [...current, person])}>{isSelected ? <Check size={15} /> : <Plus size={15} />}</button> : <><button className="result-message" disabled={loading} onClick={() => startDm(person)}>Message <ArrowRight size={14} /></button>{!person.is_contact && <button className="result-contact" disabled={addingId === person.id} onClick={() => addContact(person)} title="Add to contacts"><UserPlus size={15} /></button>}</>}
          </div>;
        })}
        {!listed.length && <div className="results-empty"><span><Users size={18} /></span><b>{search.length < 2 ? "No contacts yet" : "No one found"}</b><small>{search.length < 2 ? "Search for someone by name or username." : "Double-check the spelling or try their email address."}</small></div>}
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
      <div className="compose-search member-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, username, or email" autoFocus /></div>
      <div className="compose-results"><div className="results-label">PEOPLE YOU CAN ADD</div>
        {eligible.map(person => <div className="result-row" key={person.id}><Avatar name={person.display_name} value={person.avatar} size="md" online={!!person.online} /><span className="result-person"><b>{person.display_name}</b><small>@{person.username}</small></span><button className="result-message" disabled={adding} onClick={() => add(person)}>Add <Plus size={14} /></button></div>)}
        {!eligible.length && <div className="results-empty"><span><Users size={18} /></span><b>{search.length < 2 ? "Everyone’s already here" : "No one to add"}</b><small>{search.length < 2 ? "Search for someone outside this group." : "Try another name or username."}</small></div>}
      </div>{error && <p className="form-error compose-error">{error}</p>}
      <div className="compose-bottom"><span><Shield size={12} /> Only group admins can add people.</span></div>
    </div>
  </Modal>;
}
