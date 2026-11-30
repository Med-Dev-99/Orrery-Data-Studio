import { TEMPLATE_META as META, TEMPLATE_ORDER as ORDER } from "./templateMeta";

const files = import.meta.glob("../../../examples/*.yaml", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

export interface Example {
  id: string;
  title: string;
  description: string;
  /** One-word theme for the template card. */
  tag: string;
  yaml: string;
}


export const EXAMPLES: Example[] = Object.entries(files)
  .map(([path, yaml]) => {
    const id = path.split("/").pop()!.replace(/\.yaml$/, "");
    const description = /^description:\s*(.+)$/m.exec(yaml)?.[1] ?? "";
    const meta = META[id];
    return { id, title: meta?.title ?? id.replace(/-/g, " "), tag: meta?.tag ?? "Example", description, yaml };
  })
  .sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99) || a.id.localeCompare(b.id));

export function getExample(id: string): Example | undefined {
  return EXAMPLES.find((e) => e.id === id);
}
