// The Express app: REST under /api, MCP at /mcp. Kept separate from server.ts for tests.
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import { pool } from "./db/client.js";
import { DomainError } from "./domain/errors.js";
import { api } from "./rest/routes.js";
import { mcpRouter } from "./mcp/http.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1); // behind the host's proxy: rate limits use the real client IP
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", async (_req, res) => {
    await pool.query("select 1");
    res.json({ ok: true });
  });
  app.use("/api", api);
  // Browser-based MCP clients (e.g. MCP Inspector in direct mode) need CORS. Auth is a bearer header,
  // not a cookie, so allowing any origin does not expose anyone's session.
  app.use("/mcp", cors({ origin: true, allowedHeaders: ["Authorization", "Content-Type", "Accept", "Mcp-Protocol-Version", "Mcp-Session-Id"], exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate"] }), mcpRouter);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) return res.status(err.httpStatus).json({ error: err.toJSON() });
    if (err instanceof ZodError) {
      return res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "The request is not valid.", next_step: "Fix the fields listed in details.", details: { issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) } } });
    }
    if (err instanceof SyntaxError) return res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Body is not valid JSON.", next_step: "Send a JSON body.", details: {} } });
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong on our side.", next_step: "Try again shortly.", details: {} } });
  });
  return app;
}
