import type { Entry } from "./ledger.ts";
import type { Order } from "./order.ts";

type ReviewInput = {
  order: Order;
  entries: Entry[];
  finished: Extract<Entry, { event: "run.finished" }>;
  diff: string;
};

/** Everything shown here may come from a coding agent, so all of it is escaped */
function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatCost(costUsd: number | null): string {
  return costUsd === null ? "unknown" : `$${costUsd.toFixed(2)}`;
}

function renderDiff(diff: string): string {
  return diff
    .split("\n")
    .map((line) => {
      const kind = line.startsWith("+")
        ? "add"
        : line.startsWith("-")
          ? "del"
          : line.startsWith("diff ")
            ? "file"
            : "";
      return `<span class="${kind}">${escape(line)}</span>`;
    })
    .join("\n");
}

const styles = `
:root { color-scheme: light dark; --line: light-dark(#d8dadf, #3a3d44); --good: light-dark(#17693a, #6fd195); --bad: light-dark(#a82a22, #ff958b); --muted: light-dark(#5b606a, #a4a9b3); }
body { font: 15px/1.5 system-ui, sans-serif; max-width: 860px; margin: 2rem auto; padding: 0 1rem; background: light-dark(#fff, #17181b); color: light-dark(#1b1d21, #e8e9ec); }
h1 { font-size: 1.5rem; margin: 0 0 .25rem; } h2 { font-size: 1.05rem; margin: 1.75rem 0 .5rem; }
.muted { color: var(--muted); } .pass { color: var(--good); } .fail { color: var(--bad); }
.state { border: 1px solid var(--line); border-radius: 8px; padding: .75rem 1rem; margin: 1rem 0; } .state p { margin: .25rem 0; }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; vertical-align: top; padding: .35rem .75rem .35rem 0; border-bottom: 1px solid var(--line); }
pre { overflow-x: auto; border: 1px solid var(--line); border-radius: 8px; padding: .75rem; font-size: 12.5px; line-height: 1.45; }
.add { color: var(--good); } .del { color: var(--bad); } .file { font-weight: 700; }
`;

/** Builds the one page a person reads before deciding */
function renderReview({ order, entries, finished, diff }: ReviewInput): string {
  const passed = finished.result === "awaiting-approval";
  const checks = entries.filter((entry) => entry.event === "check.finished");
  const last = checks.filter(({ attempt }) => attempt === finished.attempts);
  const attempts = entries
    .filter((entry) => entry.event === "attempt.finished")
    .map((entry) => {
      const failed = checks
        .filter(
          ({ attempt, verdict }) =>
            attempt === entry.attempt && verdict === "fail",
        )
        .map(({ check }) => check);
      const checked = checks.some(({ attempt }) => attempt === entry.attempt);
      const result = !checked
        ? "Not checked"
        : failed.length === 0
          ? "Passed"
          : `Failed: ${failed.join(", ")}`;
      return `<tr><td>${entry.attempt}</td><td>${escape(result)}</td><td>${escape(entry.summary)}</td><td>${formatCost(entry.costUsd)}</td><td>${entry.seconds.toFixed(0)}s</td></tr>`;
    });
  const next = passed
    ? `<p>Approving commits it to a new branch called <code>factory/${escape(order.id)}</code> in ${escape(order.project.name)}. Nothing is pushed.</p><p>To accept it: <code>npm run factory -- approve ${finished.run}</code></p><p>To turn it down: <code>npm run factory -- reject ${finished.run}</code></p>`
    : `<p>${escape(finished.reason)}</p><p>Nothing was changed in the project, and this run can't be approved.</p>`;
  const failures = last
    .filter(({ verdict }) => verdict === "fail")
    .map(
      ({ check, detail }) =>
        `<h2>Why ${escape(check)} failed</h2><pre>${escape(detail)}</pre>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${escape(order.title)}</title>
<style>${styles}</style>
<h1>${escape(order.title)}</h1>
<div class="muted">Order ${escape(order.id)}, run ${finished.run}, project ${escape(order.project.name)}</div>
<div class="state"><p><strong class="${passed ? "pass" : "fail"}">${passed ? "Passed every check. Waiting for your approval." : "Blocked"}</strong></p>${next}</div>
<p>${escape(order.objective)}</p>
<h2>Done when</h2>
<ul>${order.doneWhen.map(({ text }) => `<li>${escape(text)}</li>`).join("")}</ul>
<h2>Checks on the last attempt</h2>
<table>${last.map(({ check, verdict }) => `<tr><td>${escape(check)}</td><td class="${verdict}">${verdict === "not-run" ? "not run" : verdict}</td></tr>`).join("") || "<tr><td>None ran</td></tr>"}</table>
${failures}
<h2>Attempts</h2>
<table><tr><th>#</th><th>Result</th><th>What the coding agent said</th><th>Cost</th><th>Time</th></tr>${attempts.join("")}</table>
<p>Total cost ${formatCost(finished.costUsd)} of a ${formatCost(order.budgets.costUsd)} budget.</p>
<h2>The change</h2>
<pre>${diff === "" ? "No files were changed" : renderDiff(diff)}</pre>
</html>
`;
}

export { formatCost, renderReview };
