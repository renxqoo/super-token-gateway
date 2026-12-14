import {
  estimateInlineImageInput,
  matchesTextDialect,
  textInputOverhead,
} from "./input-estimate.ts";
import { hasUnmeteredContext, inspectMeteredRequestSignals } from "./metering.ts";
import {
  measureRequestInputTokens,
  type RequestInputTokenEstimate,
} from "./protocol/characters.ts";
import type { TextInputControls } from "./provider/config.ts";
import { isConversationalOperation, type Operation, type Protocol } from "./values/vocabulary.ts";

export type InputMeasurement = RequestInputTokenEstimate & {
  wireBytes: number;
  wireTokens?: number;
  coverage:
    "complete" | "provider_template" | "media" | "external_context" | "hosted_tool" | "unknown";
  reservationBasis: "wire" | "wire_with_images" | "provider" | "ceiling";
};

type MeasurementOptions = {
  operation: Operation;
  upstreamProtocol: Protocol | null;
  usageDialect: string;
  allowReservation: boolean;
  controls?: TextInputControls | undefined;
  imageTokenLimit?: number | undefined;
  original?: RequestInputTokenEstimate | undefined;
  countBody?: string | undefined;
};

export function measureOutboundInput(
  payload: Record<string, unknown>,
  body: string,
  options: MeasurementOptions,
): InputMeasurement | undefined {
  const { upstreamProtocol, usageDialect, allowReservation, controls, original, countBody } =
    options;
  const protocol = upstreamProtocol ?? options.operation;
  if (!isConversationalOperation(protocol) && protocol !== "completions") return;
  const measurement: InputMeasurement = {
    ...(original ?? measureRequestInputTokens(protocol, payload)),
    wireBytes: Buffer.byteLength(body),
    coverage: "unknown",
    reservationBasis: "ceiling",
  };
  if (protocol === "completions") {
    const { prompt } = payload;
    if (
      typeof prompt === "string" ||
      (Array.isArray(prompt) && prompt.length === 1 && typeof prompt[0] === "string")
    )
      measurement.coverage = "complete";
    return measurement;
  }
  if (hasUnmeteredContext(payload, protocol)) {
    measurement.coverage = "external_context";
    return measurement;
  }
  const matches = upstreamProtocol !== null && matchesTextDialect(protocol, usageDialect);
  if (measurement.mediaEstimateTokens > 0) {
    measurement.coverage = "media";
    if (matches && options.imageTokenLimit !== undefined) {
      const bound = estimateInlineImageInput(
        protocol,
        payload,
        measurement.wireBytes,
        options.imageTokenLimit,
        controls,
      );
      if (bound) {
        measurement.wireTokens = bound.wireTokens;
        measurement.mediaEstimateTokens = bound.mediaEstimateTokens;
        if (allowReservation) measurement.reservationBasis = "wire_with_images";
      }
    }
    return measurement;
  }
  if (upstreamProtocol && !matches && usageDialect !== "custom") return measurement;
  const overhead = textInputOverhead(protocol, payload, controls);
  if (typeof overhead === "number") {
    measurement.coverage = "complete";
    measurement.wireTokens = measurement.wireBytes + overhead;
    if (matches && allowReservation) measurement.reservationBasis = "wire";
  } else if (overhead === "provider_template") {
    measurement.coverage = overhead;
    if (matches && allowReservation && body === countBody)
      measurement.reservationBasis = "provider";
  } else if (payload.tools || payload.web_search_options !== undefined) {
    const { hostedTools, hasUnknownServerTool } = inspectMeteredRequestSignals(payload, protocol);
    if (hostedTools.size || hasUnknownServerTool) measurement.coverage = "hosted_tool";
  }
  return measurement;
}
