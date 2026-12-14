import { validationError } from "../errors.ts";

const YAML_RESERVED_SCALAR = /^(?:true|false|null|yes|no|on|off|y|n|nan|inf)$/i;
const SAFE_PLAIN_IDENTIFIER = /^[A-Za-z][A-Za-z0-9._/@-]*$/;
const SAFE_PLAIN_IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?$/;

function formatScalar(value: string | number | boolean | null): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "null";
  }
  if (typeof value === "boolean") return String(value);
  if (
    value.length > 0 &&
    !YAML_RESERVED_SCALAR.test(value) &&
    (SAFE_PLAIN_IDENTIFIER.test(value) || SAFE_PLAIN_IPV4.test(value))
  ) {
    return value;
  }
  return JSON.stringify(value);
}

function renderYamlNode(value: unknown, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return [`${pad}${formatScalar(value)}`];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${pad}[]`];
    const lines: string[] = [];
    for (const item of value) {
      if (item === null || typeof item !== "object") {
        lines.push(`${pad}- ${formatScalar(item as string | number | boolean | null)}`);
      } else {
        const nested = renderYamlNode(item, indent + 2);
        const first = nested[0]?.trimStart() ?? "";
        lines.push(`${pad}- ${first}`);
        for (const rest of nested.slice(1)) lines.push(rest);
      }
    }
    return lines;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, v]) => v !== undefined,
  );
  if (entries.length === 0) return [`${pad}{}`];
  const lines: string[] = [];
  for (const [key, val] of entries) {
    if (val === null || typeof val !== "object") {
      lines.push(`${pad}${key}: ${formatScalar(val as string | number | boolean | null)}`);
    } else if (Array.isArray(val) && val.length === 0) {
      lines.push(`${pad}${key}: []`);
    } else if (!Array.isArray(val) && Object.keys(val as Record<string, unknown>).length === 0) {
      lines.push(`${pad}${key}: {}`);
    } else {
      lines.push(`${pad}${key}:`);
      for (const child of renderYamlNode(val, indent + 2)) {
        lines.push(child);
      }
    }
  }
  return lines;
}

export function parseYaml(source: string): unknown {
  try {
    return Bun.YAML.parse(source);
  } catch (error) {
    throw validationError(
      "invalid_yaml",
      `Failed to parse YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function stringifyYaml(value: unknown): string {
  return `${renderYamlNode(value, 0).join("\n")}\n`;
}
