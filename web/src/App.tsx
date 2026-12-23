// Layout, hash routing and the logged-in profile.
import { useCallback, useEffect, useState } from "react";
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

  if (loading) return <div className="center muted">Loading…</div>;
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
        <a className="brand" href="#/chat"><span aria-hidden>🌿</span> Twiggy <b>Genie</b></a>
        <nav>
          {NAV.map(([href, label]) => (
            <a key={href} href={href} className={hash.startsWith(href) ? "active" : ""}>{label}</a>
          ))}
        </nav>
        <button className="link" onClick={logout} title={profile.email ?? ""}>Log out</button>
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
