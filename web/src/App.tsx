// Layout, hash routing and the logged-in profile.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, session, type Profile } from "./api";
import { ChatPage } from "./pages/Chat";
import { ConnectPage } from "./pages/Connect";
import { GroupPage } from "./pages/Group";
import { LoginPage } from "./pages/Login";
import { OrdersPage } from "./pages/Orders";
import { ProfilePage } from "./pages/Profile";

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/chat");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/chat");
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

const NAV = [["#/chat", "Genie"], ["#/orders", "Orders"], ["#/group", "Group"], ["#/profile", "Profile"], ["#/connect", "Connect"]] as const;

/** Tabs with a pill that slides to the active one. */
function Nav({ hash }: { hash: string }) {
  const nav = useRef<HTMLElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = nav.current?.querySelector<HTMLAnchorElement>("a.active");
      setPill(a ? { left: a.offsetLeft, width: a.offsetWidth } : null);
    };
    place();
    addEventListener("resize", place);
    void document.fonts?.ready.then(place);
    return () => removeEventListener("resize", place);
  }, [hash]);
  return (
    <nav ref={nav} aria-label="Main">
      {pill && <span className="nav-pill" style={{ transform: `translateX(${pill.left}px)`, width: pill.width }} aria-hidden />}
      {NAV.map(([href, label]) => (
        <a key={href} href={href} className={hash.startsWith(href) ? "active" : ""} aria-current={hash.startsWith(href) ? "page" : undefined}>{label}</a>
      ))}
    </nav>
  );
}

export function App() {
  const hash = useHash();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(Boolean(session.token));

  const loadProfile = useCallback(async () => {
    if (!session.token) { setProfile(null); setLoading(false); return; }
    try { setProfile((await api<{ user: Profile }>("/me")).user); }
    catch { session.clear(); setProfile(null); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void loadProfile(); }, [loadProfile]);

  if (loading) return <div className="center muted"><span className="shimmer">Loading…</span></div>;
  if (!profile) return <LoginPage onLoggedIn={(p) => { setProfile(p); if (!location.hash.startsWith("#/group/")) location.hash = "#/chat"; }} />;

  const [, route, param] = hash.split("/");
  const logout = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    session.clear();
    setProfile(null);
  };

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/chat"><span className="brand-mark" aria-hidden>✦</span> Twiggy <b>Genie</b></a>
        <Nav hash={hash} />
        <button className="ghost logout" onClick={logout} title={profile.email ?? ""}>Log out</button>
      </header>
      <main className="content">
        {route === "orders" ? <OrdersPage selected={param} />
          : route === "profile" ? <ProfilePage profile={profile} onSaved={setProfile} />
          : route === "connect" ? <ConnectPage />
          : route === "group" ? <GroupPage key={param ?? ""} code={param || undefined} />
          : <ChatPage profile={profile} />}
      </main>
    </div>
  );
}
