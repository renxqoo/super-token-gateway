import { optionalObject } from "@gateway/contracts";
import { copyExact } from "@gateway/protocol";

type JsonObject = Record<string, unknown>;
type MapTitle = (title: string) => string;

export function createCitationTitleRewrites() {
  const occurrences = new Map<string, number>();
  const replacements = new Map<string, string>();
  let growth = 0;

  return {
    collect(title: string): string {
      occurrences.set(title, (occurrences.get(title) ?? 0) + 1);
      return title;
    },
    approve(title: string, replacement: string, growthLimit: number): void {
      const count = occurrences.get(title);
      if (title === replacement || count === undefined) return;
      const bytes =
        Buffer.byteLength(JSON.stringify(replacement)) - Buffer.byteLength(JSON.stringify(title));
      const additionalBytes = Math.max(0, bytes) * count;
      if (growth + additionalBytes > growthLimit) replacements.set(title, "");
      else {
        growth += additionalBytes;
        replacements.set(title, replacement);
      }
    },
    replace: (title: string) => replacements.get(title) ?? title,
    get changed() {
      return replacements.size > 0;
    },
  };
}

function mapObjectField(value: JsonObject, field: string, map: (entry: JsonObject) => JsonObject) {
  const entry = optionalObject(value[field]);
  const mapped = map(entry);
  return mapped === entry ? value : copyExact(value, { ...value, [field]: mapped });
}

function mapArrayField(value: JsonObject, field: string, map: (entry: JsonObject) => JsonObject) {
  const entries = value[field];
  if (!Array.isArray(entries)) return value;
  let changed = false;
  const mapped = entries.map((raw) => {
    const entry = optionalObject(raw);
    const result = map(entry);
    changed ||= result !== entry;
    return result === entry ? raw : result;
  });
  return changed ? copyExact(value, { ...value, [field]: mapped }) : value;
}

function mapTitle(value: JsonObject, map: MapTitle): JsonObject {
  if (typeof value.title !== "string" || !value.title) return value;
  const title = map(value.title);
  return title === value.title ? value : copyExact(value, { ...value, title });
}

export function mapChatCitationTitle(value: JsonObject, map: MapTitle): JsonObject {
  return value.type === "url_citation"
    ? mapObjectField(value, "url_citation", (citation) => mapTitle(citation, map))
    : value;
}

export function mapChatResponseCitationTitles(value: JsonObject, map: MapTitle): JsonObject {
  return mapArrayField(value, "choices", (choice) =>
    mapObjectField(choice, "message", (message) =>
      mapArrayField(message, "annotations", (annotation) => mapChatCitationTitle(annotation, map)),
    ),
  );
}

export function mapResponsesCitationTitles(value: JsonObject, map: MapTitle): JsonObject {
  const annotation = (entry: JsonObject) =>
    entry.type === "url_citation" ? mapTitle(entry, map) : entry;
  const part = (entry: JsonObject) => mapArrayField(entry, "annotations", annotation);
  const item = (entry: JsonObject) => mapArrayField(entry, "content", part);
  const response = (body: JsonObject) => mapArrayField(body, "output", item);
  return mapObjectField(
    mapObjectField(
      mapObjectField(mapObjectField(response(value), "response", response), "item", item),
      "part",
      part,
    ),
    "annotation",
    annotation,
  );
}
