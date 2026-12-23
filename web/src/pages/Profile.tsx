import { useState, type FormEvent } from "react";
import { api, ApiError, type Profile } from "../api";
import { DIETS, useCities } from "./Login";

export function ProfilePage({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const cities = useCities();
  const [f, setF] = useState({
    name: profile.name ?? "", diet: profile.diet, allergens: [...profile.allergens, ...profile.custom_allergens].join(", "),
    budget: profile.budget_inr?.toString() ?? "", city: profile.address.city ?? "Bengaluru", line: profile.address.line ?? "",
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      const cityChanged = f.city !== profile.address.city;
      const r = await api<{ user: Profile }>("/me", {
        method: "PATCH",
        body: {
          name: f.name || undefined, diet: f.diet,
          allergens: f.allergens.split(",").map((s) => s.trim()).filter(Boolean),
          budget_inr: f.budget === "" ? null : Number(f.budget),
          address: { city: f.city, line: f.line || undefined, ...(cityChanged ? {} : { lat: profile.address.lat ?? undefined, lng: profile.address.lng ?? undefined }) },
        },
      });
      onSaved(r.user);
      const unmapped = r.user.custom_allergens;
      setMsg({ ok: true, text: `Saved. Any order preview made before this change is no longer valid.${unmapped.length ? ` We can't fully verify: ${unmapped.join(", ")} (only dish names are checked).` : ""}` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? err.body.message : "Could not save." });
    }
  }

  async function regenerate() {
    if (!confirm("Create a new MCP token? Any assistant using the old one will stop working.")) return;
    setToken((await api<{ token: string }>("/me/mcp-token", { method: "POST" })).token);
  }

  return (
    <div className="two-col">
      <form className="card form" onSubmit={save}>
        <h2>Profile</h2>
        <p className="small muted">Genie and every connected assistant must follow these. Chat can tighten them for one order, but only this page can loosen them.</p>
        <label>Name<input value={f.name} onChange={set("name")} /></label>
        <label>Diet<select value={f.diet} onChange={set("diet")}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Allergies (comma separated)<input value={f.allergens} onChange={set("allergens")} placeholder="peanuts, milk, prawns" /></label>
        <label>Default budget per order (₹, optional)<input type="number" min={0} value={f.budget} onChange={set("budget")} /></label>
        <div className="row">
          <label>City<select value={f.city} onChange={set("city")}>{cities.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label>Address<input value={f.line} onChange={set("line")} placeholder="Flat, street" /></label>
        </div>
        {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
        <button className="primary">Save profile</button>
      </form>
      <section className="card">
        <h2>MCP token</h2>
        <p className="small">Use this token to let Claude Desktop, Cursor or another assistant order for you. We only store a hash of it, so it is shown once.</p>
        <button onClick={regenerate}>{token ? "Regenerate again" : "Create / regenerate token"}</button>
        {token && <div className="token"><code>{token}</code><button onClick={() => navigator.clipboard.writeText(token)}>Copy</button></div>}
        <p className="small"><a href="#/connect">How to connect an assistant →</a></p>
      </section>
    </div>
  );
}
