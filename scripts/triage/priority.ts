/** Third pass: the Priority issue field of the organization, from the priority: labels. */
import { readFileSync } from "node:fs";

type Entry = { priority?: string; remove?: boolean };
const plan = JSON.parse(readFileSync(new URL("plan.json", import.meta.url), "utf8")) as Record<string, Entry>;
const repository = process.env.GITHUB_REPOSITORY!;
const [owner] = repository.split("/");

async function rest(token: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, body: text ? JSON.parse(text) : undefined };
}

type IssueField = { id: number; name: string; data_type: string; options?: { name: string }[] };
let field: IssueField | undefined;
let writer = "";
for (const [label, token] of [["PROJECT_TOKEN", process.env.PROJECT_TOKEN], ["GITHUB_TOKEN", process.env.GITHUB_TOKEN]] as const) {
  if (!token) continue;
  const found = await rest(token, `orgs/${owner}/issue-fields`);
  console.log(`issue-fields with ${label}: ${found.status}`);
  if (!found.ok) continue;
  for (const one of found.body as IssueField[]) console.log(`  ${one.id} ${one.name} ${one.data_type} [${one.options?.map((o) => o.name).join(", ") ?? ""}]`);
  field ??= (found.body as IssueField[]).find((one) => one.name.toLowerCase() === "priority");
}
if (!field) throw new Error("No Priority issue field readable");

let failures = 0;
for (const [number, entry] of Object.entries(plan)) {
  if (entry.remove || !entry.priority) continue;
  const option = field.options?.find((o) => o.name.toLowerCase() === entry.priority!.toLowerCase());
  if (!option) { console.log(`#${number}: no option ${entry.priority}`); continue; }
  let done = false;
  for (const [label, token] of [["GITHUB_TOKEN", process.env.GITHUB_TOKEN], ["PROJECT_TOKEN", process.env.PROJECT_TOKEN]] as const) {
    if (!token || (writer && writer !== label)) continue;
    const result = await rest(token, `repos/${repository}/issues/${number}/issue-field-values`, {
      method: "POST",
      body: JSON.stringify({ issue_field_values: [{ field_id: field.id, value: option.name }] }),
    });
    if (result.ok) { writer = label; done = true; break; }
    console.log(`#${number}: ${label} ${result.status} ${JSON.stringify(result.body).slice(0, 200)}`);
  }
  if (done) console.log(`#${number}: Priority ${option.name} (${writer})`);
  else failures++;
}
if (failures) process.exit(1);
