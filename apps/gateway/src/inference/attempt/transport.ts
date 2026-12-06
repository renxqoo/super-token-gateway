import type {
  CancelRegistrar,
  FastUpstreamResult,
  UpstreamTimingObserver,
} from "@gateway/contracts";

export type OutboundRequest = {
  method: "POST";
  headers: Headers | Record<string, string>;
  body: BodyInit;
  onCancelRegister: CancelRegistrar;
  dispatchDeadline: number;
  headersValidated?: boolean;
  onTiming?: UpstreamTimingObserver;
};

export type DispatchLease = {
  fetchFast(request: OutboundRequest): Promise<FastUpstreamResult>;
  release(): void;
};

export type ModelTransport = {
  send(url: URL, request: OutboundRequest): Promise<FastUpstreamResult>;
};
