// /mcp over Streamable HTTP, stateless: every POST carries the bearer token and gets its own
// server + transport. No session state means nothing to lose when the free host sleeps.
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type Request, type Response } from "express";
import { authenticate } from "../domain/users.js";
import { bearer } from "../rest/auth.js";
import { buildMcpServer } from "./server.js";

export const mcpRouter = Router();

function unauthorized(res: Response) {
  res.status(401)
    .set("WWW-Authenticate", 'Bearer realm="twiggy", error="invalid_token"')
    .json({ jsonrpc: "2.0", error: { code: -32001, message: "Missing, invalid or expired bearer token. Get one from POST /api/eval/token or the Connect page." }, id: null });
}

mcpRouter.post("/", async (req: Request, res: Response) => {
  const user = await authenticate(bearer(req));
  if (!user) return unauthorized(res);
  const server = buildMcpServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

// Stateless server: no server-initiated stream and no sessions to delete.
mcpRouter.all("/", async (req: Request, res: Response) => {
  const user = await authenticate(bearer(req));
  if (!user) return unauthorized(res);
  res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: use POST." }, id: null });
});
