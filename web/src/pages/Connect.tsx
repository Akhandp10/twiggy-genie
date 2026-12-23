import { useState } from "react";
import { api } from "../api";

function Snippet({ title, code }: { title: string; code: string }) {
  return (
    <div className="snippet">
      <div className="snippet-head"><b>{title}</b><button className="link" onClick={() => navigator.clipboard.writeText(code)}>Copy</button></div>
      <pre>{code}</pre>
    </div>
  );
}

export function ConnectPage() {
  const [token, setToken] = useState<string | null>(null);
  const url = `${location.origin}/mcp`;
  const t = token ?? "<YOUR_TOKEN>";
  return (
    <div className="stack">
      <section className="card">
        <h2>Connect an outside assistant</h2>
        <p>Twiggy is a remote MCP server (Streamable HTTP). Any MCP client that can send a bearer token can search, build a cart and order for you, with the same safety rules as Genie: your diet and allergies are enforced by the server, and nothing is ordered without a preview and your confirmation.</p>
        <p><b>Server URL:</b> <code>{url}</code></p>
        <button className="primary" onClick={async () => setToken((await api<{ token: string }>("/me/mcp-token", { method: "POST" })).token)}>
          {token ? "Generate a new token" : "Generate my token"}
        </button>
        {token && <p className="small warn">Copy it now: it is shown once. Generating another revokes this one.</p>}
      </section>
      <section className="card">
        <Snippet title="Cursor (~/.cursor/mcp.json)" code={JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)} />
        <Snippet title="Claude Desktop (claude_desktop_config.json, via mcp-remote)" code={JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${t}` } } } }, null, 2)} />
        <Snippet title="MCP Inspector" code={`npx @modelcontextprotocol/inspector\n# Transport: Streamable HTTP\n# URL: ${url}\n# Authentication > Header: Authorization = Bearer ${t}`} />
        <Snippet title="Quick test with curl" code={`curl -s ${url} \\\n  -H "Authorization: Bearer ${t}" \\\n  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`} />
      </section>
    </div>
  );
}
