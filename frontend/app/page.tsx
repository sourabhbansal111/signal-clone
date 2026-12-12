"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowDown, ArrowLeft, ArrowRight, Bell, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight,
  CircleHelp, CirclePlus, Clock3, Ellipsis, Fingerprint, Image, Info, LockKeyhole, LogOut, MessageCircle,
  MessageSquarePlus, Mic, MoreHorizontal, PanelLeftClose, Paperclip, Phone, Plus, Search, Send, Settings,
  Shield, Smile, Sparkles, ThumbsUp, UserPlus, Users, Video, X, Zap,
} from "lucide-react";
import { api, formatDay, formatListTime, formatMessageTime, initials, type Conversation, type Message, type Person, type User } from "@/lib/api";

const SIGNED_OUT = "signal-demo-signed-out";
const SESSION_KEY = "signal-demo-session";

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

function AuthScreen({ onSession, toast }: { onSession: (data: { token: string; user: User }) => void; toast: (value: string) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault(); setError("");
    if (step === "phone") { setStep("code"); return; }
    setBusy(true);
    try {
      const result = await api<{ token: string; user: User }>(`/auth/${mode}`, undefined, { method: "POST", body: JSON.stringify({ phone, otp: otp || "000000", display_name: displayName, username }) });
      onSession(result);
    } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong."); }
    finally { setBusy(false); }
  }

  async function demo() {
    setBusy(true); setError("");
    try { onSession(await api<{ token: string; user: User }>("/auth/demo", undefined, { method: "POST" })); }
    catch { setError("Can’t reach the messaging server. Start the backend and try again."); }
    finally { setBusy(false); }
  }

  return <main className="auth-shell">
    <div className="auth-left">
      <div className="auth-brand"><span className="signal-mark"><MessageCircle size={23} fill="currentColor" /></span><span>Signal</span></div>
      <div className="auth-copy">
        <div className="auth-orbit"><span className="orbit-ring ring-one" /><span className="orbit-ring ring-two" /><span className="orbit-core"><MessageCircle size={42} fill="currentColor" /></span><span className="orbit-spark">✳</span></div>
        <p className="eyebrow">A little more peace of mind</p><h1>Say hello to<br /><em>private</em> messaging.</h1>
        <p className="auth-description">Good conversations deserve a little privacy. Connect with your favorite people, without the noise.</p>
        <div className="auth-points"><span><Shield size={17} /> Private by design</span><span><Zap size={17} /> Made for moments</span></div>
      </div>
      <div className="auth-footer">A thoughtful messaging demo <span>·</span> Built with care</div>
    </div>
    <div className="auth-right">
      <div className="auth-form-wrap">
        <div className="mobile-brand"><span className="signal-mark"><MessageCircle size={20} fill="currentColor" /></span>Signal</div>
        <span className="welcome-chip"><Sparkles size={14} /> Your people are here</span>
        <h2>{step === "code" ? "Check your messages" : mode === "register" ? "Create your account" : "Welcome back"}</h2>
        <p className="auth-subtitle">{step === "code" ? `We sent a verification code to ${phone || "your phone"}.` : mode === "register" ? "A quieter corner of the internet starts here." : "Sign in to pick up right where you left off."}</p>
        <form onSubmit={submit} className="auth-form">
          {step === "phone" ? <>
            {mode === "register" && <>
              <label>Your name<input value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder="How people know you" required minLength={2} /></label>
              <label>Username<input value={username} onChange={e => setUsername(e.target.value.replace(/^@/, ""))} placeholder="Choose a username" required minLength={3} autoCapitalize="none" /><small>Your username makes it easy to find you.</small></label>
            </>}
            <label>{mode === "register" ? "Phone number" : "Phone number or username"}<input value={phone} onChange={e => setPhone(e.target.value)} placeholder={mode === "register" ? "+1 415 555 0100" : "+1 415 555 0101 or @username"} required autoComplete="username" /></label>
          </> : <label>Verification code<input className="otp-input" value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" inputMode="numeric" maxLength={6} autoFocus /><small>For this demo, use <b>000000</b>.</small></label>}
          {error && <div className="form-error">{error}</div>}
          <button className="primary-button auth-submit" disabled={busy}>{busy ? <span className="mini-spinner" /> : step === "code" ? "Verify & continue" : mode === "register" ? "Continue" : "Continue with phone"}<ArrowRight size={17} /></button>
        </form>
        {step === "code" && <button className="text-button auth-back" onClick={() => setStep("phone")}><ArrowLeft size={14} /> Change {mode === "register" ? "number" : "account"}</button>}
        <div className="auth-divider"><span />or<span /></div>
        <button className="secondary-button demo-button" onClick={demo} disabled={busy}><MessageCircle size={17} /> Try the demo inbox <span>→</span></button>
        <p className="switch-auth">{mode === "register" ? "Already have an account?" : "New to Signal?"} <button onClick={() => { setMode(mode === "register" ? "login" : "register"); setStep("phone"); setError(""); }}>{mode === "register" ? "Sign in" : "Create an account"}</button></p>
        <p className="auth-legal"><LockKeyhole size={12} /> Your conversations are private. Always.</p>
      </div>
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

  const enterSession = useCallback(async (session: { token: string; user: User }) => {
    localStorage.setItem(SESSION_KEY, session.token); localStorage.removeItem(SIGNED_OUT);
    setToken(session.token); setUser(session.user); setConnectionError(false);
    try { await loadInbox(session.token); } catch { setConnectionError(true); }
    setReady(true);
  }, [loadInbox]);

  useEffect(() => {
    setDark(localStorage.getItem("signal-dark") === "true");
    const activeToken = localStorage.getItem(SESSION_KEY);
    if (localStorage.getItem(SIGNED_OUT) === "true" && !activeToken) { setReady(true); return; }
    (async () => {
      try {
        let sessionToken = activeToken;
        let me: User;
        if (sessionToken) {
          try { me = await api<User>("/me", sessionToken); }
          catch { localStorage.removeItem(SESSION_KEY); sessionToken = null; me = {} as User; }
        } else me = {} as User;
        if (!sessionToken) {
          const session = await api<{ token: string; user: User }>("/auth/demo", undefined, { method: "POST" });
          sessionToken = session.token; me = session.user; localStorage.setItem(SESSION_KEY, sessionToken);
        }
        setToken(sessionToken); setUser(me); await loadInbox(sessionToken); setConnectionError(false);
      } catch { setConnectionError(true); }
      finally { setReady(true); }
    })();
  }, [loadInbox]);

  useEffect(() => {
    if (!token) return;
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout>;
    let stopped = false;
    const connect = () => {
      if (stopped) return;
      const wsBase = (process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000/api").replace(/^http/, "ws").replace(/\/api\/?$/, "");
      socket = new WebSocket(`${wsBase}/ws/${token}`); wsRef.current = socket;
      socket.onmessage = event => {
        const data = JSON.parse(event.data) as Record<string, any>;
        if (data.type === "message:new") {
          const message = data.message as Message;
          setConversations(current => current.map(c => c.id === data.conversation_id ? { ...c, last_message: { id: message.id, body: message.body, sender_id: message.sender_id, sender_name: message.sender_name, created_at: message.created_at }, unread_count: c.id === selectedIdRef.current ? 0 : c.unread_count + 1 } : c).sort((a, b) => new Date(b.last_message?.created_at || b.created_at).getTime() - new Date(a.last_message?.created_at || a.created_at).getTime()));
          if (data.conversation_id === selectedIdRef.current) {
            setMessages(current => current.some(m => m.id === message.id) ? current : [...current, message]);
            api(`/conversations/${data.conversation_id}/read`, token, { method: "POST" }).catch(() => undefined);
            if (notifications && typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && document.hidden) new Notification(message.sender_name, { body: message.body });
          }
        }
        if (data.type === "typing" && data.conversation_id === selectedIdRef.current) {
          setTyping(data.active ? data.display_name : "");
          if (data.active) { if (typingTimer.current) clearTimeout(typingTimer.current); typingTimer.current = setTimeout(() => setTyping(""), 2600); }
        }
        if (data.type === "read") setMessages(current => current.map(m => m.sender_id === user?.id && new Date(m.created_at) <= new Date(data.read_at) ? { ...m, status: "read" } : m));
        if (data.type === "presence") setConversations(current => current.map(c => ({ ...c, members: c.members.map(m => m.id === data.user_id ? { ...m, online: data.online } : m) })));
      };
      socket.onclose = () => { if (!stopped) retry = setTimeout(connect, 2000); };
    };
    connect();
    return () => { stopped = true; clearTimeout(retry); socket?.close(); wsRef.current = null; };
  }, [token, user?.id, notifications]);

  const selected = conversations.find(c => c.id === selectedId) || null;

  useEffect(() => {
    if (!token || !selectedId) { setMessages([]); return; }
    let alive = true; setLoadingMessages(true); setTyping(""); setReplyTo(null);
    Promise.all([
      api<Message[]>(`/conversations/${selectedId}/messages`, token),
      api(`/conversations/${selectedId}/read`, token, { method: "POST" }),
    ]).then(([list]) => { if (alive) { setMessages(list); setConversations(current => current.map(c => c.id === selectedId ? { ...c, unread_count: 0 } : c)); setTimeout(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }), 20); } })
      .catch(() => { if (alive) toast("Couldn’t load this conversation."); })
      .finally(() => { if (alive) setLoadingMessages(false); });
    return () => { alive = false; };
  }, [token, selectedId, toast]);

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
    try { const updated = await api<User>("/me", token, { method: "PATCH", body: JSON.stringify({ display_name: settingsName, about: settingsAbout, avatar: settingsAvatar }) }); setUser(updated); toast("Your profile has been updated."); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn’t save your profile."); }
    finally { setSettingsSaving(false); }
  }

  async function signOut() {
    if (token) api("/auth/logout", token, { method: "POST" }).catch(() => undefined);
    localStorage.removeItem(SESSION_KEY); localStorage.setItem(SIGNED_OUT, "true");
    setToken(null); setUser(null); setConversations([]); setContacts([]); setMessages([]); setSelectedId(null); setShowSettings(false); setMobileChat(false);
  }

  async function refreshConversations(preferred?: string) {
    if (!token) return;
    await loadInbox(token, preferred || selectedId);
  }

  function placeholder(label: string) { toast(`${label} is coming soon.`); }

  if (!ready) return <main className="boot-screen"><span className="boot-logo"><MessageCircle fill="currentColor" /></span><span className="boot-word">Signal</span><span className="loading-line" /></main>;
  if (!token || !user) return <AuthScreen onSession={enterSession} toast={toast} />;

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
          const memberOnline = !conversation.is_group && conversation.members.find(m => m.id !== user.id)?.online;
          return <button key={conversation.id} className={`conversation-row ${selectedId === conversation.id ? "selected" : ""}`} onClick={() => openConversation(conversation)}>
            <span className="row-avatar"><Avatar name={conversation.name} value={conversation.avatar} size="md" group={conversation.is_group} online={!!memberOnline} /></span>
            <span className="conversation-copy"><span className="conversation-title"><b>{conversation.name}</b><time>{formatListTime(last?.created_at)}</time></span>
              <span className="conversation-preview">{last ? <>{conversation.is_group && !ownLast && <span>{last.sender_name}: </span>}{ownLast && <MessageStatus status="sent" />}{last.body}</> : <span className="empty-preview">Start a conversation</span>}{conversation.unread_count > 0 && <i className="unread-dot" />}</span>
            </span>
          </button>;
        })}
        {!filtered.length && <div className="empty-list"><span className="empty-icon"><Search size={19} /></span><b>{query ? "No matches yet" : filter === "unread" ? "All caught up" : "Nothing here yet"}</b><span>{query ? "Try another name or message." : filter === "unread" ? "Your unread conversations will show up here." : "Start a conversation with someone you know."}</span>{!query && filter !== "unread" && <button onClick={() => setShowCompose(true)}><Plus size={14} /> New message</button>}</div>}
      </div>
      <footer className="sidebar-footer"><button onClick={() => setShowSettings(true)}><Shield size={15} /> <span>Signal is private</span></button><button className="help-link" onClick={() => placeholder("Help center")}><CircleHelp size={16} /></button></footer>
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
        <div className="encryption-note"><span className="lock-badge"><LockKeyhole size={12} /></span><span>Messages are end-to-end encrypted.</span><button onClick={() => placeholder("Safety number")}>Learn more</button></div>
        <div className={`chat-content ${infoOpen ? "with-info" : ""}`}>
          <div className="message-column" ref={listRef} onScroll={e => { const el = e.currentTarget; setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 180); }}>
            <div className="conversation-intro">
              <Avatar name={selected.name} value={selected.avatar} size="xl" group={selected.is_group} />
              <div className="intro-name">{selected.name}</div>
              <div className="intro-handle">{selected.is_group ? `${selected.members.length} people · ${selected.members.filter(m => m.online).length} online` : `@${selected.members.find(m => m.id !== user.id)?.username}`}</div>
              <span className="verified-note"><Shield size={13} /> Your messages are private</span>
            </div>
            {loadingMessages && <div className="messages-loading"><span className="mini-spinner" /></div>}
            {!loadingMessages && messages.map((message, index) => {
              const previous = messages[index - 1];
              const next = messages[index + 1];
              const sameDay = previous && new Date(previous.created_at).toDateString() === new Date(message.created_at).toDateString();
              const isOwn = message.sender_id === user.id;
              const compact = previous && previous.sender_id === message.sender_id && new Date(message.created_at).getTime() - new Date(previous.created_at).getTime() < 4 * 60 * 1000 && new Date(previous.created_at).toDateString() === new Date(message.created_at).toDateString();
              const replied = message.reply_to_id ? messages.find(m => m.id === message.reply_to_id) : null;
              const isLastOwn = isOwn && !messages.slice(index + 1).some(m => m.sender_id === user.id);
              return <div key={message.id} id={`message-${message.id}`}>
                {(!sameDay || index === 0) && <div className="date-divider"><span>{formatDay(message.created_at)}</span></div>}
                {!compact && !isOwn && selected.is_group && <div className="sender-name">{message.sender_name}</div>}
                <div className={`message-row ${isOwn ? "outgoing" : "incoming"} ${compact ? "compact-message" : ""}`} onMouseLeave={() => setActiveMessage(null)}>
                  {!isOwn && selected.is_group && <Avatar name={message.sender_name} value={message.sender_avatar} size="sm" />}
                  <div className={`message-wrap ${isOwn ? "own-wrap" : ""}`}>
                    {activeMessage === message.id && <div className={`message-actions ${isOwn ? "actions-own" : ""}`}>
                      <button title="Reply" aria-label="Reply" onClick={() => { setReplyTo(message); draftRef.current?.focus(); }}><ArrowLeft size={15} /></button>
                      <button title="React with a heart" aria-label="React with a heart" onClick={() => toggleReaction(message, "❤️")}>♡</button>
                      <button title="React with a thumbs up" aria-label="React with a thumbs up" onClick={() => toggleReaction(message, "👍")}><ThumbsUp size={14} /></button>
                      <button title="More reactions" aria-label="More reactions" onClick={() => toggleReaction(message, "✨")}><Smile size={14} /></button>
                    </div>}
                    <div className={`message-bubble ${isOwn ? "bubble-own" : "bubble-incoming"} ${compact ? "bubble-compact" : ""}`} onMouseEnter={() => setActiveMessage(message.id)} onTouchStart={() => setActiveMessage(message.id)}>
                      {replied && <button className="quoted-message" onClick={() => document.getElementById(`message-${replied.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}><span>{replied.sender_name}</span>{replied.body}</button>}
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
            <div className="info-profile"><Avatar name={selected.name} value={selected.avatar} size="xl" group={selected.is_group} /><b>{selected.name}</b><small>{selected.is_group ? "Group conversation" : `@${selected.members.find(m => m.id !== user.id)?.username}`}</small></div>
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
          {replyTo && <div className="reply-preview"><span><b>Replying to {replyTo.sender_name}</b><small>{replyTo.body}</small></span><button aria-label="Cancel reply" onClick={() => setReplyTo(null)}><X size={16} /></button></div>}
          {disappearing > 0 && <div className="expiry-note"><Clock3 size={12} /> Messages in this chat disappear after 24 hours <button onClick={() => setDisappearing(0)}>Turn off</button></div>}
          <form className="composer" onSubmit={sendMessage}>
            <button type="button" className="composer-icon attachment-button" aria-label="Attach file" onClick={() => placeholder("Attachments")}><Paperclip size={20} /></button>
            <div className="composer-field"><textarea ref={draftRef} rows={1} value={draft} onChange={e => changeDraft(e.target.value)} onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendMessage(); } }} placeholder="Write a message…" aria-label="Write a message" /><button type="button" className="composer-emoji" aria-label="Add emoji" onClick={() => changeDraft(`${draft}😊`)}><Smile size={19} /></button></div>
            {draft.trim() ? <button type="submit" className="send-button" aria-label="Send message"><Send size={18} fill="currentColor" /></button> : <button type="button" className="composer-icon voice-button" aria-label="Record voice message" onClick={() => placeholder("Voice messages")}><Mic size={20} /></button>}
          </form>
          <div className="composer-footnote"><LockKeyhole size={11} /> End-to-end encrypted <span>·</span> <kbd>Enter</kbd> to send</div>
        </div>
      </> : <div className="empty-chat"><div className="empty-chat-art"><span className="art-orbit" /><span className="art-orbit two" /><span className="art-message"><MessageCircle size={44} fill="currentColor" /></span><span className="art-star star-one">✳</span><span className="art-star star-two">✦</span></div><p className="eyebrow">Your inbox, your way</p><h1>Good conversations<br />start with <em>hello.</em></h1><p>Choose a conversation or reach out to someone new.</p><button className="primary-button" onClick={() => setShowCompose(true)}><MessageSquarePlus size={17} /> Start a conversation</button><div className="privacy-prompt"><LockKeyhole size={14} /> Private messages. Peaceful mind.</div></div>}
    </section>

    {showCompose && <ComposeModal token={token} conversations={conversations} contacts={contacts} onClose={() => setShowCompose(false)} onCreated={async (conversation, contact) => { setShowCompose(false); if (contact) setContacts(current => current.some(p => p.id === contact.id) ? current : [...current, contact].sort((a, b) => a.display_name.localeCompare(b.display_name))); await refreshConversations(conversation.id); setSelectedId(conversation.id); setMobileChat(true); toast("Conversation is ready."); }} toast={toast} />}
    {showAddMembers && selected?.is_group && <AddMembersModal token={token} conversation={selected} contacts={contacts} onClose={() => setShowAddMembers(false)} onAdded={async count => { await refreshConversations(selected.id); setShowAddMembers(false); toast(`${count} ${count === 1 ? "person" : "people"} added to the group.`); }} />}
    {showSettings && <Modal onClose={() => setShowSettings(false)} title="Settings">
      <div className="settings-modal"><div className="settings-top"><span className="settings-icon"><Settings size={18} /></span><span><b>Settings</b><small>Make Signal feel like yours.</small></span><button onClick={() => setShowSettings(false)} aria-label="Close settings"><X size={18} /></button></div>
        <div className="settings-profile"><Avatar name={settingsName || user.display_name} value={settingsAvatar} size="lg" online /><span><b>{settingsName || user.display_name}</b><small>@{user.username}</small></span><button onClick={() => document.getElementById("profile-name")?.focus()}>Edit</button></div>
        <form className="settings-form" onSubmit={saveProfile}><div className="settings-section-label">YOUR PROFILE</div><label>Display name<input id="profile-name" value={settingsName} onChange={e => setSettingsName(e.target.value)} maxLength={60} /></label><fieldset className="avatar-picker"><legend>Profile avatar</legend>{["", "🌿", "🌙", "☀️", "✳", "✨"].map((avatar, index) => <button type="button" key={index} className={settingsAvatar === avatar ? "chosen" : ""} aria-label={avatar ? `Choose ${avatar} avatar` : "Use initials as avatar"} onClick={() => setSettingsAvatar(avatar)}>{avatar || initials(settingsName || user.display_name)}</button>)}</fieldset><label>About<textarea value={settingsAbout} onChange={e => setSettingsAbout(e.target.value)} maxLength={140} placeholder="A little about you" rows={2} /></label><button className="primary-button save-profile" disabled={settingsSaving}>{settingsSaving ? "Saving…" : "Save changes"}</button></form>
        <div className="settings-section-label settings-label-gap">PREFERENCES</div>
        <div className="setting-row"><span className="setting-symbol"><Shield size={16} /></span><span><b>Read receipts</b><small>Let people know when you’ve read their messages.</small></span><button className={`toggle ${readReceipts ? "on" : ""}`} onClick={() => setReadReceipts(!readReceipts)} aria-label="Toggle read receipts"><i /></button></div>
        <div className="setting-row"><span className="setting-symbol"><Bell size={16} /></span><span><b>Notifications</b><small>Get notified when a message arrives.</small></span><button className={`toggle ${notifications ? "on" : ""}`} onClick={() => { const next = !notifications; setNotifications(next); if (next && "Notification" in window && Notification.permission === "default") Notification.requestPermission(); }} aria-label="Toggle notifications"><i /></button></div>
        <div className="setting-row"><span className="setting-symbol"><Sparkles size={16} /></span><span><b>Dark appearance</b><small>Easy on the eyes, day or night.</small></span><button className={`toggle ${dark ? "on" : ""}`} onClick={() => { const next = !dark; setDark(next); localStorage.setItem("signal-dark", String(next)); }} aria-label="Toggle dark appearance"><i /></button></div>
        <button className="logout-button" onClick={signOut}><LogOut size={16} /> Sign out</button>
        <div className="settings-version">Signal for the web <span>·</span> v1.0.0 <span>·</span> Made for good conversations</div>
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
      <div className="compose-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, username, or number" autoFocus />{search && <button onClick={() => setSearch("")} aria-label="Clear search"><X size={14} /></button>}</div>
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
      <div className="compose-search member-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, username, or number" autoFocus /></div>
      <div className="compose-results"><div className="results-label">PEOPLE YOU CAN ADD</div>
        {eligible.map(person => <div className="result-row" key={person.id}><Avatar name={person.display_name} value={person.avatar} size="md" online={!!person.online} /><span className="result-person"><b>{person.display_name}</b><small>@{person.username}</small></span><button className="result-message" disabled={adding} onClick={() => add(person)}>Add <Plus size={14} /></button></div>)}
        {!eligible.length && <div className="results-empty"><span><Users size={18} /></span><b>{search.length < 2 ? "Everyone’s already here" : "No one to add"}</b><small>{search.length < 2 ? "Search for someone outside this group." : "Try another name or username."}</small></div>}
      </div>{error && <p className="form-error compose-error">{error}</p>}
      <div className="compose-bottom"><span><Shield size={12} /> Only group admins can add people.</span></div>
    </div>
  </Modal>;
}
