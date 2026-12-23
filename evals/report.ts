// Writes the eval table into README.md between <!-- EVAL:START --> and <!-- EVAL:END -->,
// from evals/results/latest.json (raw results are never edited by hand).
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const { summary, results } = JSON.parse(readFileSync("evals/results/latest.json", "utf8"));
const pct = (x: number) => `${Math.round(x * 100)}%`;
const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const rows = [
  "| Metric | Value |", "|---|---|",
  `| Task success | **${summary.task_success}/${summary.runs} (${pct(summary.task_success_rate)})** |`,
  `| Constraint violations (diet, allergen, unapproved high total, order without preview, address) | ${summary.constraint_violations} |`,
  `| Average tool calls per task | ${summary.avg_tool_calls.toFixed(1)} |`,
  `| Latency per Genie turn: average / p95 | ${s(summary.avg_turn_latency_ms)} / ${s(summary.p95_turn_latency_ms)} |`,
  `| Average time per task (all turns) | ${s(summary.avg_task_latency_ms)} |`,
  `| Tokens in / out | ${summary.input_tokens.toLocaleString("en")} / ${summary.output_tokens.toLocaleString("en")} |`,
  `| Estimated cost (at $${summary.price_per_million_usd.input}/$${summary.price_per_million_usd.output} per M tokens) | $${summary.est_cost_usd} |`,
  "",
  `Model \`${summary.model}\` · ${summary.date.slice(0, 10)} · commit \`${summary.commit}\` · ${summary.runs} intents, 1 run each · raw results: [\`evals/results/latest.json\`](evals/results/latest.json)`,
  "",
  "<details><summary>Per-intent results</summary>", "",
  "| # | City | Request | Result | Failed checks / violations |", "|---|---|---|---|---|",
  ...results.map((r: any) => `| ${r.id} | ${r.city} | ${r.text} | ${r.success ? "✅" : "❌"} | ${[...Object.entries(r.checks).filter(([, v]) => !v).map(([k]) => k), ...r.violations, ...r.notes].join("; ").replaceAll("|", "\\|")} |`),
  "", "</details>",
].join("\n");

console.log(rows);
if (existsSync("README.md")) {
  const md = readFileSync("README.md", "utf8");
  const re = /<!-- EVAL:START -->[\s\S]*<!-- EVAL:END -->/;
  if (re.test(md)) {
    writeFileSync("README.md", md.replace(re, `<!-- EVAL:START -->\n${rows}\n<!-- EVAL:END -->`));
    console.log("README.md updated");
  }
}
