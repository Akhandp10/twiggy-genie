// Genie chat: streaming replies, tool trace, preview/confirm cards and a live cart panel.
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { session, type Order, type Preview, type Profile } from "../api";
import { CartPanel } from "../components/CartPanel";
import { MicButton } from "../components/MicButton";
import { OrderCard, PreviewCard, ReconfirmCard, ToolTrace, type ToolPart } from "../components/ToolParts";

const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "clear_cart", "place_order", "preview_order"]);
const SUGGESTIONS = [
  "Something spicy under ₹300 that arrives in 30 minutes",
  "A light lunch, nothing fried",
  "What's in my cart?",
  "Track my last order",
  "Ek paneer roll mangwa do",
];
const APPROVE_TEXT = "Yes, place the order";

const storageKey = (userId: string) => `genie_chat_${userId}`;
function loadMessages(userId: string): UIMessage[] {
  try { return JSON.parse(localStorage.getItem(storageKey(userId)) ?? "[]"); } catch { return []; }
}

/** Minimal formatting for model text: paragraphs, **bold**, and "- " lists. */
function Text({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n{2,}/).map((block, i) => {
        const lines = block.split("\n");
        const bold = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((x, k) => (x.startsWith("**") ? <b key={k}>{x.slice(2, -2)}</b> : x));
        if (lines.every((l) => /^\s*([-*•]|\d+\.)\s/.test(l))) {
          return <ul key={i}>{lines.map((l, k) => <li key={k}>{bold(l.replace(/^\s*([-*•]|\d+\.)\s/, ""))}</li>)}</ul>;
        }
        return <p key={i}>{lines.map((l, k) => <span key={k}>{bold(l)}{k < lines.length - 1 && <br />}</span>)}</p>;
      })}
    </>
  );
}

export function ChatPage({ profile }: { profile: Profile }) {
  const [input, setInput] = useState("");
  const [cartKey, setCartKey] = useState(0);
  const [showCart, setShowCart] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const transport = useMemo(() => new DefaultChatTransport({
    api: "/api/chat",
    headers: () => ({ Authorization: `Bearer ${session.token ?? ""}` }),
  }), []);
  const { messages, sendMessage, status, error, regenerate, setMessages, stop, clearError } = useChat({
    id: `genie-${profile.id}`,
    messages: loadMessages(profile.id),
    transport,
    onFinish: () => setCartKey((k) => k + 1),
  });
  const busy = status === "submitted" || status === "streaming";

  // Persist the conversation locally; the server keeps no chat history (the cart is the source of truth).
  useEffect(() => { localStorage.setItem(storageKey(profile.id), JSON.stringify(messages.slice(-40))); }, [messages, profile.id]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [messages, status]);

  // Refresh the cart panel as soon as a cart-changing tool finishes, not only at the end of the turn.
  const finishedCartTools = messages.flatMap((m) => m.parts).filter((p) => {
    const t = p as unknown as ToolPart;
    return t.type === "dynamic-tool" && CART_TOOLS.has(t.toolName) && t.state === "output-available";
  }).length;
  useEffect(() => { setCartKey((k) => k + 1); }, [finishedCartTools]);

  const send = (text: string) => {
    if (!text.trim() || busy) return;
    clearError();
    void sendMessage({ text: text.trim() });
    setInput("");
  };
  const submit = (e: FormEvent) => { e.preventDefault(); send(input); };

  // Only the newest card of each kind, in the newest assistant message, gets action buttons.
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  // A finished turn with nothing to show (the model returned an empty answer): say so and offer a retry.
  const last = messages.at(-1);
  const silent = status === "ready" && !error && last !== undefined && (last.role === "user" ||
    !last.parts.some((p) => (p.type === "text" && p.text.trim()) || (p as unknown as ToolPart).type === "dynamic-tool"));

  return (
    <div className="chat-layout">
      <section className="chat card">
        <div className="chat-head">
          <div>
            <b>Genie</b>
            <span className="muted small"> · {profile.diet}{profile.allergens.length ? `, no ${profile.allergens.join(", ")}` : ""} · {profile.address.city}</span>
          </div>
          <div className="chat-tools">
            <button className="link mobile-only" onClick={() => setShowCart((s) => !s)}>{showCart ? "Hide cart" : "Cart"}</button>
            {messages.length > 0 && <button className="link" onClick={() => { stop(); setMessages([]); }}>New chat</button>}
          </div>
        </div>

        {showCart && <div className="mobile-only"><CartPanel refreshKey={cartKey} /></div>}

        <div className="messages" role="log" aria-live="polite">
          {messages.length === 0 && (
            <div className="empty">
              <p>Hi{profile.name ? ` ${profile.name}` : ""}! What are you in the mood for?</p>
              <p className="muted small">I already know you're {profile.diet}{profile.allergens.length ? ` and avoid ${profile.allergens.join(", ")}` : ""}. I'll always show you the order before placing it.</p>
              <div className="chips">{SUGGESTIONS.map((s) => <button key={s} className="chip" onClick={() => send(s)}>{s}</button>)}</div>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className={`msg ${m.role}`}>
              {m.parts.map((part, i) => {
                if (part.type === "text") return part.text ? <div key={i} className="bubble"><Text text={part.text} /></div> : null;
                const t = part as unknown as ToolPart;
                if (t.type !== "dynamic-tool") return null;
                const out = t.output;
                const sc = out?.structuredContent;
                const isLatest = m.id === lastAssistant?.id && !busy;
                return (
                  <div key={i} className="tool">
                    <ToolTrace part={t} />
                    {t.state === "output-available" && t.toolName === "preview_order" && !out?.isError && sc && (
                      <PreviewCard p={sc as Preview} actionable={isLatest} onConfirm={() => send(APPROVE_TEXT)} onRefresh={() => send("Please preview my order again")} />
                    )}
                    {t.state === "output-available" && t.toolName === "place_order" && out?.isError && sc?.error?.code === "RECONFIRMATION_REQUIRED" && (
                      <ReconfirmCard total={sc.error.details.total_inr} reasons={sc.error.details.reasons ?? []} actionable={isLatest} onApprove={() => send("Yes, go ahead")} />
                    )}
                    {t.state === "output-available" && t.toolName === "place_order" && !out?.isError && sc && <OrderCard initial={sc as Order} />}
                  </div>
                );
              })}
            </div>
          ))}

          {status === "submitted" && <div className="msg assistant"><div className="bubble typing" aria-label="Genie is thinking"><span /><span /><span /></div></div>}
          {silent && (
            <div className="error-box" role="status">
              <span>Genie didn't reply this time.</span>
              <button onClick={() => void regenerate()}>Retry</button>
            </div>
          )}
          {error && (
            <div className="error-box" role="alert">
              <span>{error.message || "Something went wrong."}</span>
              <button onClick={() => { clearError(); void regenerate(); }}>Retry</button>
            </div>
          )}
          <div ref={bottom} />
        </div>

        <form className="composer" onSubmit={submit}>
          <input
            aria-label="Message Genie"
            placeholder={busy ? "Genie is working…" : "e.g. paneer something under ₹250"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={500}
          />
          <MicButton onText={setInput} disabled={busy} />
          {busy ? <button type="button" onClick={() => stop()}>Stop</button> : <button className="primary" disabled={!input.trim()}>Send</button>}
        </form>
      </section>
      <div className="desktop-only"><CartPanel refreshKey={cartKey} /></div>
    </div>
  );
}
