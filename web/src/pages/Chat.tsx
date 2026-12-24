// Genie workspace: streaming chat with live activity steps, dish cards you can add from, preview and
// confirm cards, follow-up chips, and the smart cart beside it (a bottom bar and drawer on phones).
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { session, type Cart, type Order, type Preview, type Profile } from "../api";
import { rupees } from "../api";
import { CartPanel } from "../components/CartPanel";
import { DishCards, dishesFrom } from "../components/DishCards";
import { MicButton } from "../components/MicButton";
import { ActivityStep, OrderCard, PreviewCard, ReconfirmCard, toolError, type ToolPart } from "../components/ToolParts";
import { useCart } from "../hooks/useCart";
import { chatLimits, chatState } from "../../../src/agent/limits";
import { carriedAllergies, requestPayload } from "../../../src/agent/chat-memory";
import { LimitChips } from "../components/LimitChips";

const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "clear_cart", "place_order", "preview_order"]);
const SUGGESTIONS = [
  "Something spicy under ₹300 that arrives in 30 minutes",
  "A light lunch, nothing fried",
  "Fastest delivery near me",
  "Track my last order",
  "Ek paneer roll mangwa do",
];
const APPROVE_TEXT = "Yes, place the order";
const REVIEW_TEXT = "Show me the order preview";

const storageKey = (userId: string) => `genie_chat_${userId}`;
const vegKey = (userId: string) => `genie_veg_only_${userId}`;
// The chat's allergies (after confirmed removals), kept apart from the trimmed message history.
const allergyKey = (userId: string) => `genie_chat_allergies_${userId}`;
function loadAllergies(userId: string): string[] {
  try { const a = JSON.parse(localStorage.getItem(allergyKey(userId)) ?? "[]"); return Array.isArray(a) ? a.filter((x) => typeof x === "string") : []; } catch { return []; }
}
function loadMessages(userId: string): UIMessage[] {
  try { return JSON.parse(localStorage.getItem(storageKey(userId)) ?? "[]"); } catch { return []; }
}
const toolParts = (m: UIMessage) => m.parts.map((p) => p as unknown as ToolPart).filter((p) => p.type === "dynamic-tool");
const ok = (t: ToolPart) => t.state === "output-available" && !t.output?.isError;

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

/** Server errors reach useChat as the raw response body; show the message inside our { error } shape. */
function readableError(message: string): string {
  try { return (JSON.parse(message) as { error?: { message?: string } }).error?.message ?? message; }
  catch { return message || "Something went wrong."; }
}

/** The newest preview the user hasn't answered yet, if it is still valid for the cart as it is now. */
function pendingPreview(messages: UIMessage[], cart: Cart | null): Preview | null {
  if (!cart || cart.items.length === 0) return null;
  for (const t of messages.flatMap(toolParts).reverse()) {
    if (t.toolName === "place_order" && ok(t)) return null; // already ordered
    if (t.toolName === "preview_order" && ok(t)) {
      const p = t.output!.structuredContent as Preview;
      const same = p.total_inr === cart.total_inr && p.items.length === cart.items.length &&
        p.items.every((i) => cart.items.some((c) => c.dish_id === i.dish_id && c.quantity === i.quantity));
      return same && new Date(p.expires_at).getTime() > Date.now() ? p : null;
    }
  }
  return null;
}

/** Quick replies that fit where the conversation is. Generic: never tied to a dish or restaurant. */
function followUps(last: UIMessage | undefined, cart: Cart | null, preview: Preview | null): string[] {
  if (!last || last.role !== "assistant") return [];
  const tools = toolParts(last);
  if (tools.some((t) => t.toolName === "place_order" && ok(t))) return ["Track my order", "Something sweet for later"];
  if (preview) return [];
  const searched = tools.some((t) => ok(t) && dishesFrom(t.toolName, t.output?.structuredContent).length > 0);
  if (searched) return ["Compare the top 2", "Fastest delivery", "Something cheaper", "Less spicy"];
  if (cart && cart.items.length > 0) return ["Review my order", "Add a cold beverage", "Something sweet to finish"];
  return ["Something spicy under ₹300", "Fastest delivery", "Track my last order"];
}

export function ChatPage({ profile }: { profile: Profile }) {
  const [input, setInput] = useState("");
  const [cartKey, setCartKey] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const strictDiet = profile.diet === "veg" || profile.diet === "jain";
  const [vegOnly, setVegOnly] = useState(() => localStorage.getItem(vegKey(profile.id)) === "1");
  const vegRef = useRef(vegOnly);
  const carriedRef = useRef<string[]>(loadAllergies(profile.id));
  const bottom = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // The same limits Genie enforces (stated in this chat, plus the switch) also bind the dish cards and steppers.
  const limitsRef = useRef<() => ReturnType<typeof chatLimits>>(() => ({}));
  const cart = useCart(cartKey, () => limitsRef.current());

  useEffect(() => { vegRef.current = vegOnly; localStorage.setItem(vegKey(profile.id), vegOnly ? "1" : "0"); }, [vegOnly, profile.id]);

  const transport = useMemo(() => new DefaultChatTransport({
    api: "/api/chat",
    headers: () => ({ Authorization: `Bearer ${session.token ?? ""}` }),
    // The toggle travels with each turn; the server enforces it on searches and cart changes.
    body: () => ({ prefs: { veg_only: vegRef.current } }),
    // Long chats: send only the latest messages (the server takes at most 200), plus every allergy of the chat.
    prepareSendMessagesRequest: ({ id, messages, body, trigger, messageId }) =>
      ({ body: { ...body, id, trigger, messageId, ...requestPayload(messages, carriedRef.current) } }),
  }), []);
  const { messages, sendMessage, status, error, regenerate, setMessages, stop, clearError } = useChat({
    id: `genie-${profile.id}`,
    messages: loadMessages(profile.id),
    transport,
    onFinish: () => setCartKey((k) => k + 1),
  });
  const busy = status === "submitted" || status === "streaming";
  limitsRef.current = () => chatLimits(messages, { vegOnly: !strictDiet && vegOnly, carried: carriedRef.current });
  const said = chatState(messages, { carried: carriedRef.current }); // the user's own words, for the chips (the switch is shown on its own)
  // Keep the chat's allergies (including confirmed removals) apart from the trimmed history below.
  useEffect(() => {
    carriedRef.current = carriedAllergies(messages, carriedRef.current);
    localStorage.setItem(allergyKey(profile.id), JSON.stringify(carriedRef.current));
  }, [messages, profile.id]);
  // On load, and whenever the switch or New chat changes them, this chat's limits go to the server at once,
  // not only at the next click or turn. Sending the same limits again changes nothing (a preview stays valid).
  useEffect(() => {
    void cart.syncLimits();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vegOnly, messages.length === 0]);

  // Persist the conversation locally; the server keeps no chat history (the cart is the source of truth).
  useEffect(() => { localStorage.setItem(storageKey(profile.id), JSON.stringify(messages.slice(-40))); }, [messages, profile.id]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [messages, status]);

  // Refresh the cart as soon as a cart-changing tool finishes, not only at the end of the turn.
  const finishedCartTools = messages.flatMap(toolParts).filter((t) => CART_TOOLS.has(t.toolName) && t.state === "output-available").length;
  useEffect(() => { setCartKey((k) => k + 1); }, [finishedCartTools]);

  // Grow the composer with its text, up to a few lines.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

  const send = (text: string, opts: { review?: boolean } = {}) => {
    if (!text.trim() || busy) return;
    clearError();
    void sendMessage({ text: text.trim() }, opts.review ? { body: { review: true } } : undefined);
    setInput("");
    setDrawer(false);
  };
  const review = () => send(REVIEW_TEXT, { review: true });
  const submit = (e: FormEvent) => { e.preventDefault(); send(input); };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(input); }
  };

  // Only the newest card of each kind, in the newest assistant message, gets action buttons.
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const last = messages.at(-1);
  // A finished turn with nothing to show (the model returned an empty answer): say so and offer a retry.
  const silent = status === "ready" && !error && last !== undefined && (last.role === "user" ||
    !last.parts.some((p) => (p.type === "text" && p.text.trim()) || (p as unknown as ToolPart).type === "dynamic-tool"));
  const preview = pendingPreview(messages, cart.cart);
  const chips = busy || error || silent ? [] : followUps(last, cart.cart, preview);
  const pick = (chip: string) => (chip === "Review my order" ? review() : send(chip));

  const panel = (onClose?: () => void) => (
    <CartPanel cart={cart} genieBusy={busy} preview={preview} onAsk={send} onReview={review} onConfirm={() => send(APPROVE_TEXT)} onClose={onClose}
      limits={<LimitChips said={said} switchOn={!strictDiet && vegOnly} busy={busy} onSend={send} onSwitchOff={() => setVegOnly(false)} />} />
  );
  const items = cart.cart?.item_count ?? 0;

  return (
    <div className="workspace">
      <section className="chat card">
        <header className="chat-head">
          <div className="scope" aria-label="What Genie keeps to">
            <span className="genie-mark" aria-hidden>✦</span>
            {strictDiet ? (
              <a className="scope-pill on" href="#/profile" title="From your profile">
                <span className="vegdot" aria-hidden /> {profile.diet === "jain" ? "Jain" : "Pure veg"}
              </a>
            ) : (
              <button type="button" className={`scope-pill toggle ${vegOnly ? "on" : ""}`} role="switch" aria-checked={vegOnly}
                onClick={() => setVegOnly((v) => !v)} title="Only vegetarian dishes in this chat (enforced by the server)">
                <span className="vegdot" aria-hidden /> Veg only <span className="switch" aria-hidden><i /></span>
              </button>
            )}
            {profile.allergens.length > 0 && (
              <a className="scope-pill warn-pill" href="#/profile" title="Your allergies, from your profile">
                No {profile.allergens.map((a) => a.replace("_", " ")).join(", ")}
              </a>
            )}
            <a className="scope-pill" href="#/profile" title="Change your delivery address">
              <span aria-hidden>📍</span> {profile.address.city ?? "Set address"} <span className="caret" aria-hidden>▾</span>
            </a>
          </div>
          {messages.length > 0 && (
            <button className="ghost" onClick={() => { stop(); carriedRef.current = []; localStorage.removeItem(allergyKey(profile.id)); setMessages([]); }}>
              <span aria-hidden>＋</span><span className="hide-xs"> New chat</span>
            </button>
          )}
        </header>

        <div className="messages" role="log" aria-live="polite">
          {messages.length === 0 && (
            <div className="empty">
              <div className="hero-mark" aria-hidden>✦</div>
              <h1>Hi{profile.name ? ` ${profile.name}` : ""}, what are you craving?</h1>
              <p className="muted">I know you're {profile.diet}{profile.allergens.length ? ` and avoid ${profile.allergens.join(", ")}` : ""}. I'll always show you the bill before placing an order.</p>
              <div className="chips hero-chips">{SUGGESTIONS.map((s) => <button key={s} className="chip" onClick={() => send(s)}>{s}</button>)}</div>
            </div>
          )}

          {messages.map((m) => {
            const parts = m.parts.map((p) => p as unknown as ToolPart);
            // One strip of dish cards per reply: from its last search or menu with results.
            const stripAt = parts.findLastIndex((t) => t.type === "dynamic-tool" && ok(t) && dishesFrom(t.toolName, t.output?.structuredContent).length > 0);
            return (
              <div key={m.id} className={`msg ${m.role}`}>
                {m.role === "assistant" && <span className="avatar" aria-hidden>✦</span>}
                <div className="msg-body">
                  {m.parts.map((part, i) => {
                    if (part.type === "text") return part.text ? <div key={i} className="bubble"><Text text={part.text} /></div> : null;
                    const t = part as unknown as ToolPart;
                    if (t.type !== "dynamic-tool") return null;
                    const out = t.output;
                    const sc = out?.structuredContent;
                    const err = toolError(out);
                    const isLatest = m.id === lastAssistant?.id && !busy;
                    const done = t.state === "output-available";
                    return (
                      <div key={i} className="tool">
                        <ActivityStep part={t} />
                        {i === stripAt && <DishCards dishes={dishesFrom(t.toolName, sc)} cart={cart} />}
                        {done && t.toolName === "preview_order" && !out?.isError && sc && (
                          <PreviewCard p={sc as Preview} actionable={isLatest} onConfirm={() => send(APPROVE_TEXT)} onRefresh={review} />
                        )}
                        {done && t.toolName === "place_order" && out?.isError && err?.code === "RECONFIRMATION_REQUIRED" && (
                          <ReconfirmCard total={err.details.total_inr} reasons={err.details.reasons ?? []} actionable={isLatest} onApprove={() => send("Yes, go ahead")} />
                        )}
                        {done && t.toolName === "place_order" && !out?.isError && sc && <OrderCard initial={sc as Order} />}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {status === "submitted" && (
            <div className="msg assistant">
              <span className="avatar pulse" aria-hidden>✦</span>
              <div className="step running" role="status"><span className="step-dot" aria-hidden /><span className="shimmer">Genie is thinking…</span></div>
            </div>
          )}
          {silent && (
            <div className="error-box" role="status">
              <span>Genie didn't reply this time.</span>
              <button onClick={() => void regenerate()}>Retry</button>
            </div>
          )}
          {error && (
            <div className="error-box" role="alert">
              <span>{readableError(error.message)}</span>
              <button onClick={() => { clearError(); void regenerate(); }}>Retry</button>
            </div>
          )}
          {chips.length > 0 && (
            <div className="chips followups" aria-label="Suggested replies">
              {chips.map((c) => <button key={c} className="chip" onClick={() => pick(c)}>{c}</button>)}
            </div>
          )}
          <div ref={bottom} />
        </div>

        <div className="composer-wrap">
          <form className="composer" onSubmit={submit}>
            <textarea
              ref={field}
              rows={1}
              aria-label="Message Genie"
              placeholder={busy ? "Genie is working…" : "What are you craving?"}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKey}
              maxLength={500}
            />
            <MicButton onText={setInput} disabled={busy} />
            {busy
              ? <button type="button" className="send stop" onClick={() => stop()} aria-label="Stop"><span className="rec-square" /></button>
              : <button className="send" disabled={!input.trim()} aria-label="Send"><span className="hide-xs">Send</span><kbd className="hide-xs">↵</kbd><span className="show-xs" aria-hidden>↑</span></button>}
          </form>
          <p className="composer-hint small muted">Genie checks every dish against your diet and allergies on the server.</p>
        </div>
      </section>

      <div className="cart-col desktop-only">{panel()}</div>

      {/* Phones: a floating bar that opens the cart as a drawer. */}
      <button className={`cart-bar mobile-only ${items > 0 ? "has" : ""}`} onClick={() => setDrawer(true)} aria-label="Open cart">
        <span className="cart-bar-count num">{items}</span>
        <span>{items > 0 ? `${items} item${items > 1 ? "s" : ""}` : "Cart"}</span>
        {items > 0 && cart.cart && <b className="num">{rupees(cart.cart.total_inr)}</b>}
        <span className="cart-bar-go">View cart ›</span>
      </button>
      <div className={`drawer-scrim mobile-only ${drawer ? "open" : ""}`} onClick={() => setDrawer(false)} aria-hidden />
      <div className={`drawer mobile-only ${drawer ? "open" : ""}`} role="dialog" aria-modal="true" aria-label="Cart" inert={!drawer}>
        {panel(() => setDrawer(false))}
      </div>
    </div>
  );
}
