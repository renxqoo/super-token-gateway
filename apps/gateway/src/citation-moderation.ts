import { optionalObject } from "@gateway/contracts";
import { copyExact } from "@gateway/protocol";

type JsonObject = Record<string, unknown>;
type MapTitle = (title: string) => string;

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
