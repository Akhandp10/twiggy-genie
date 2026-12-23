import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, session, type Profile } from "../api";

export const DIETS = [["veg", "Vegetarian"], ["eggetarian", "Eggetarian"], ["jain", "Jain"], ["nonveg", "Non-vegetarian"]] as const;

export function useCities() {
  const [cities, setCities] = useState<string[]>([]);
  useEffect(() => { api<{ cities: string[] }>("/cities").then((r) => setCities(r.cities)).catch(() => {}); }, []);
  return cities;
}

export function LoginPage({ onLoggedIn }: { onLoggedIn: (p: Profile) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [form, setForm] = useState({ email: "", password: "", name: "", city: "Bengaluru", diet: "veg", allergens: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cities = useCities();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === "login"
        ? { email: form.email, password: form.password }
        : {
          email: form.email, password: form.password, name: form.name || undefined, diet: form.diet,
          allergens: form.allergens.split(",").map((s) => s.trim()).filter(Boolean), address: { city: form.city },
        };
      const r = await api<{ token: string; user: Profile }>(`/auth/${mode}`, { body });
      session.set(r.token);
      onLoggedIn(r.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.body.message + (err.body.details?.issues ? " Check the fields." : "") : "Could not reach Twiggy.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="card auth-card">
        <h1 className="brand big"><span className="brand-mark" aria-hidden>✦</span> Twiggy <b>Genie</b></h1>
        <p className="muted">Tell Genie what you feel like eating. It knows your diet and allergies and always asks before ordering.</p>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={mode === "login"} className={mode === "login" ? "on" : ""} onClick={() => setMode("login")}>Log in</button>
          <button role="tab" aria-selected={mode === "signup"} className={mode === "signup" ? "on" : ""} onClick={() => setMode("signup")}>Sign up</button>
        </div>
        <form onSubmit={submit} className="form">
          <label>Email<input type="email" required autoComplete="email" value={form.email} onChange={set("email")} /></label>
          <label>Password<input type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} value={form.password} onChange={set("password")} /></label>
          {mode === "signup" && (
            <>
              <label>Name (optional)<input value={form.name} onChange={set("name")} /></label>
              <div className="row">
                <label>City<select value={form.city} onChange={set("city")}>{cities.map((c) => <option key={c}>{c}</option>)}</select></label>
                <label>Diet<select value={form.diet} onChange={set("diet")}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              </div>
              <label>Allergies (comma separated)<input placeholder="e.g. peanuts, milk" value={form.allergens} onChange={set("allergens")} /></label>
            </>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}</button>
        </form>
      </div>
    </div>
  );
}
