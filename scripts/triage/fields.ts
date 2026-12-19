/**
 * Second pass: the Area and Priority fields. Priority had no option and Area is not a
 * single-select field: options are added only to a single-select field that has none, a text
 * field gets the text of the label, and anything else is only reported.
 */
import { readFileSync } from "node:fs";

type Entry = { area?: string; priority?: string; remove?: boolean };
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

const projects = await graphql<{ organization: { projectsV2: { nodes: { id: string; title: string; closed: boolean }[] } } }>(
  `query ($owner: String!) { organization(login: $owner) { projectsV2(first: 20, query: "Roadmap") { nodes { id title closed } } } }`,
  { owner },
);
const project = projects.organization.projectsV2.nodes.find((one) => !one.closed && one.title.trim().toLowerCase() === "roadmap")!;

type Field = { __typename: string; id: string; name: string; dataType: string; options?: { id: string; name: string }[] };
async function fields() {
  const data = await graphql<{ node: { fields: { nodes: Field[] } } }>(
    `query ($id: ID!) { node(id: $id) { ... on ProjectV2 { fields(first: 50) { nodes {
      __typename
      ... on ProjectV2FieldCommon { id name dataType }
      ... on ProjectV2SingleSelectField { options { id name } }
    } } } } }`,
    { id: project.id },
  );
  return data.node.fields.nodes;
}

const before = await fields();
for (const field of before) console.log(`Field ${field.name}: ${field.__typename} ${field.dataType} [${field.options?.map((o) => o.name).join(", ") ?? ""}]`);

const wanted: Record<string, { name: string; color: string }[]> = {
  priority: [
    { name: "High", color: "RED" },
    { name: "Medium", color: "YELLOW" },
    { name: "Low", color: "GRAY" },
  ],
  area: ["api", "web", "executor", "supervisor", "generator", "definition", "workflow", "docs", "ci"].map((n) => ({ name: n, color: "BLUE" })),
};
for (const field of before) {
  const key = field.name.toLowerCase();
  if (!wanted[key] || field.dataType !== "SINGLE_SELECT" || field.options?.length) continue;
  await graphql(
    `mutation ($field: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) { updateProjectV2Field(input: { fieldId: $field, singleSelectOptions: $options }) { projectV2Field { __typename } } }`,
    { field: field.id, options: wanted[key].map((o) => ({ ...o, description: "" })) },
  );
  console.log(`Options added to ${field.name}`);
}

const after = await fields();
const byKey = new Map(after.map((field) => [field.name.toLowerCase(), field]));
const simple = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

let failures = 0;
for (const [number, entry] of Object.entries(plan)) {
  if (entry.remove) continue;
  try {
    const issue = await graphql<{ repository: { issue: { projectItems: { nodes: { id: string; project: { id: string } }[] } } } }>(
      `query ($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { projectItems(first: 10) { nodes { id project { id } } } } } }`,
      { owner, name, number: Number(number) },
    );
    const item = issue.repository.issue.projectItems.nodes.find((one) => one.project.id === project.id)?.id;
    if (!item) { console.log(`#${number}: not in the project`); continue; }
    const set: string[] = [];
    for (const [key, value] of [["area", entry.area], ["priority", entry.priority]] as const) {
      const field = byKey.get(key);
      if (!field || !value) continue;
      let input: Record<string, unknown> | undefined;
      if (field.dataType === "TEXT") input = { text: value };
      else if (field.dataType === "SINGLE_SELECT") {
        const option = field.options?.find((o) => simple(o.name) === simple(value));
        if (option) input = { singleSelectOptionId: option.id };
      }
      if (!input) { console.log(`  no way to set ${key}=${value} (${field.dataType})`); continue; }
      await graphql(
        `mutation ($project: ID!, $item: ID!, $field: ID!, $value: ProjectV2FieldValue!) { updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: $value }) { projectV2Item { id } } }`,
        { project: project.id, item, field: field.id, value: input },
      );
      set.push(`${key}=${value}`);
    }
    console.log(`#${number}: ${set.join(" ")}`);
  } catch (error) {
    failures++;
    console.log(`#${number}: FAILED ${String(error)}`);
  }
}
if (failures) process.exit(1);
