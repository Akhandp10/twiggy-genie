// Voice input with the browser's Web Speech API (Chrome, Edge, Safari). en-IN copes with Hinglish
// ("ek paneer roll order kar do"). Hidden where the browser doesn't support it. Audio never reaches
// our server: only the transcript is sent, like typed text, and the user still sends it themselves.
import { useEffect, useRef, useState } from "react";

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
  onend: () => void; onerror: (e: { error: string }) => void;
  start: () => void; stop: () => void;
};
const Ctor = (globalThis as any).SpeechRecognition ?? (globalThis as any).webkitSpeechRecognition;

export function MicButton({ onText, disabled }: { onText: (text: string) => void; disabled?: boolean }) {
  const [listening, setListening] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  useEffect(() => () => rec.current?.stop(), []);
  if (!Ctor) return null;

  const toggle = () => {
    if (listening) { rec.current?.stop(); return; }
    const r: Recognition = new Ctor();
    r.lang = "en-IN";
    r.interimResults = true;
    r.continuous = false;
    r.onresult = (e) => onText(Array.from(e.results).map((x) => x[0]?.transcript ?? "").join(" ").trim());
    r.onend = () => setListening(false);
    r.onerror = (e) => { setErr(e.error === "not-allowed" ? "Microphone permission denied." : "Didn't catch that."); setListening(false); };
    rec.current = r;
    setErr(null);
    setListening(true);
    r.start();
  };
  return (
    <>
      <button type="button" className={`mic ${listening ? "on" : ""}`} onClick={toggle} disabled={disabled}
        aria-label={listening ? "Stop listening" : "Speak your order"} title={err ?? (listening ? "Listening… tap to stop" : "Speak (English or Hinglish)")}>
        {listening ? "■" : "🎤"}
      </button>
    </>
  );
}
