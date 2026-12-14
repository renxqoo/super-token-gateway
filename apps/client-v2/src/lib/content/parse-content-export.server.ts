import 'server-only';
import { createHash } from 'node:crypto';
import { isRecord } from '../validation';
import { ContentReadError } from './content-error';
import { contentBudgets } from './content-policy';
import { isPublicContract } from './content-envelope';
import { isContentId } from './content-id';

export async function parseContentExport(
  response: Response,
  expected: { kind: string; locale?: string },
) {
  const reader = response.body?.getReader();
  if (!reader) invalid();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const frames = exportFrames(expected);
  let bytes = 0;
  let pending = '';
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > contentBudgets.exportMaximumBytes) invalid();
      pending += decoder.decode(result.value, { stream: true });
      let delimiter = pending.indexOf('\n');
      while (delimiter >= 0) {
        frames.line(pending.slice(0, delimiter));
        pending = pending.slice(delimiter + 1);
        delimiter = pending.indexOf('\n');
      }
      if (new TextEncoder().encode(pending).byteLength > contentBudgets.exportMaximumFrameBytes)
        invalid();
    }
    pending += decoder.decode();
    if (pending) invalid();
    return frames.finish();
  } catch {
    return invalid();
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function exportFrames(expected: { kind: string; locale?: string }) {
  const digest = createHash('sha256');
  const items: Record<string, unknown>[] = [];
  let contractVersion: unknown;
  let started = false;
  let ended = false;
  let parsedBytes = 0;
  return {
    line(value: string) {
      const bytes = new TextEncoder().encode(value).byteLength;
      if (ended || !value || bytes > contentBudgets.exportMaximumFrameBytes) invalid();
      const frame: unknown = JSON.parse(value);
      if (!isRecord(frame)) invalid();
      if (!started) {
        validateStart(frame, expected);
        ({ contractVersion } = frame);
        started = true;
        return;
      }
      validateStreamVersion(frame, contractVersion);
      if (frame.type === 'end') {
        if (frame.count !== items.length || frame.digest !== digest.digest('hex')) invalid();
        ended = true;
        return;
      }
      if (
        frame.type !== 'item' ||
        frame.sequence !== items.length ||
        !isRecord(frame.data) ||
        items.length >= contentBudgets.exportMaximumItems
      )
        invalid();
      parsedBytes += bytes * 4;
      if (parsedBytes > contentBudgets.exportMaximumParsedBytes) invalid();
      digest.update(`${value}\n`);
      items.push(frame.data);
    },
    finish() {
      if (!started || !ended) invalid();
      return items;
    },
  };
}

function validateStart(
  frame: Record<string, unknown>,
  expected: { kind: string; locale?: string },
) {
  if (
    frame.type !== 'start' ||
    !isPublicContract(frame.contractVersion) ||
    frame.kind !== expected.kind ||
    typeof frame.locale !== 'string' ||
    !isContentId(frame.id)
  )
    invalid();
  if (expected.locale !== undefined && frame.locale !== expected.locale) invalid();
}

function invalid(): never {
  throw new ContentReadError('invalid-response');
}

function validateStreamVersion(frame: Record<string, unknown>, contractVersion: unknown) {
  if (frame.contractVersion !== undefined && frame.contractVersion !== contractVersion) invalid();
}
