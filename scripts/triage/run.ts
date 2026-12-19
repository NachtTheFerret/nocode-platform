/**
 * One pass over the Roadmap project: sets Status, Horizon, Area and Priority of each issue from
 * plan.json, and removes the issues closed as not planned. Run once by its workflow, on a branch
 * that is never merged.
 */
import { readFileSync } from "node:fs";

type Entry = { status?: string; horizon?: string; area?: string; priority?: string; remove?: boolean };
const plan = JSON.parse(readFileSync(new URL("plan.json", import.meta.url), "utf8")) as Record<string, Entry>;
const token = process.env.PROJECT_TOKEN!;
const [owner, name] = process.env.GITHUB_REPOSITORY!.split("/") as [string, string];

async function graphql<T>(query: string, variables: Record<string, unknown>) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const result = (await response.json()) as { data?: T; errors?: unknown };
  if (!response.ok || result.errors || !result.data) throw new Error(JSON.stringify(result.errors ?? response.status));
  return result.data;
}

const projects = await graphql<{ organization: { projectsV2: { nodes: { id: string; number: number; title: string; closed: boolean }[] } } }>(
  `query ($owner: String!) { organization(login: $owner) { projectsV2(first: 20, query: "Roadmap") { nodes { id number title closed } } } }`,
  { owner },
);
const project = projects.organization.projectsV2.nodes.find((one) => !one.closed && one.title.trim().toLowerCase() === "roadmap");
if (!project) throw new Error("No Roadmap project");

const fieldsData = await graphql<{ node: { fields: { nodes: { id?: string; name?: string; options?: { id: string; name: string }[] }[] } } }>(
  `query ($id: ID!) { node(id: $id) { ... on ProjectV2 { fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } } } } }`,
  { id: project.id },
);
const fields = new Map<string, { id: string; options: { id: string; name: string }[] }>();
for (const field of fieldsData.node.fields.nodes) {
  if (field.id && field.name && field.options) fields.set(field.name.toLowerCase(), { id: field.id, options: field.options });
}
for (const [fieldName, field] of fields) console.log(`Field ${fieldName}: ${field.options.map((option) => option.name).join(", ")}`);

const simple = (text: string) => text.toLowerCase().replace(/^(area|priority):/, "").replace(/[^a-z0-9]/g, "");
function option(fieldName: string, value: string | undefined) {
  if (!value) return undefined;
  const field = fields.get(fieldName);
  const found = field?.options.find((one) => simple(one.name) === simple(value)) ??
    field?.options.find((one) => simple(one.name).includes(simple(value)));
  if (!field || !found) {
    console.log(`  no option "${value}" in ${fieldName}`);
    return undefined;
  }
  return { field: field.id, option: found.id };
}

let failures = 0;
for (const [number, entry] of Object.entries(plan)) {
  try {
    const issue = await graphql<{ repository: { issue: { id: string; projectItems: { nodes: { id: string; project: { id: string } }[] } } } }>(
      `query ($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { id projectItems(first: 10) { nodes { id project { id } } } } } }`,
      { owner, name, number: Number(number) },
    );
    const existing = issue.repository.issue.projectItems.nodes.find((item) => item.project.id === project.id);
    if (entry.remove) {
      if (existing) {
        await graphql(`mutation ($project: ID!, $item: ID!) { deleteProjectV2Item(input: { projectId: $project, itemId: $item }) { deletedItemId } }`, { project: project.id, item: existing.id });
      }
      console.log(`#${number}: removed`);
      continue;
    }
    const item = existing?.id ?? (await graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
      `mutation ($project: ID!, $content: ID!) { addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } } }`,
      { project: project.id, content: issue.repository.issue.id },
    )).addProjectV2ItemById.item.id;
    const values = [option("status", entry.status), option("horizon", entry.horizon), option("area", entry.area), option("priority", entry.priority)];
    for (const value of values) {
      if (!value) continue;
      await graphql(
        `mutation ($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } } }`,
        { project: project.id, item, field: value.field, option: value.option },
      );
    }
    console.log(`#${number}: ${[entry.status, entry.horizon, entry.area, entry.priority].filter(Boolean).join(" · ")}`);
  } catch (error) {
    failures++;
    console.log(`#${number}: FAILED ${String(error)}`);
  }
}
if (failures) process.exit(1);
