export const NIL_UUID = "00000000-0000-0000-0000-000000000000";

const HEX: string[] = Array.from({ length: 256 }, (_, value) =>
  value.toString(16).padStart(2, "0"),
);

const ENTROPY_POOL_BYTES = 4096;
const entropyPool = new Uint8Array(ENTROPY_POOL_BYTES);
let entropyOffset = ENTROPY_POOL_BYTES;

let lastTimestampMs = -1;
let sequenceCounter = 0;

function nextEntropyBytes(count: number): Uint8Array {
  if (entropyOffset + count > ENTROPY_POOL_BYTES) {
    crypto.getRandomValues(entropyPool);
    entropyOffset = 0;
  }
  const slice = entropyPool.subarray(entropyOffset, entropyOffset + count);
  entropyOffset += count;
  return slice;
}

export function fastUuidV7(): string {
  const nowMs = Date.now();
  const randomBytes = nextEntropyBytes(10);

  if (nowMs > lastTimestampMs) {
    lastTimestampMs = nowMs;
    sequenceCounter = (((randomBytes[0]! & 0x07) << 8) | randomBytes[1]!) & 0x07ff;
  } else {
    sequenceCounter += 1;
    if (sequenceCounter > 0x0fff) {
      lastTimestampMs += 1;
      sequenceCounter = 0;
    }
  }

  const tsHigh = Math.floor(lastTimestampMs / 0x10000);
  const tsLow = lastTimestampMs & 0xffff;

  const b0 = (tsHigh >>> 24) & 0xff;
  const b1 = (tsHigh >>> 16) & 0xff;
  const b2 = (tsHigh >>> 8) & 0xff;
  const b3 = tsHigh & 0xff;
  const b4 = (tsLow >>> 8) & 0xff;
  const b5 = tsLow & 0xff;
  const b6 = 0x70 | ((sequenceCounter >>> 8) & 0x0f);
  const b7 = sequenceCounter & 0xff;
  const b8 = 0x80 | (randomBytes[2]! & 0x3f);
  const b9 = randomBytes[3]!;
  const b10 = randomBytes[4]!;
  const b11 = randomBytes[5]!;
  const b12 = randomBytes[6]!;
  const b13 = randomBytes[7]!;
  const b14 = randomBytes[8]!;
  const b15 = randomBytes[9]!;

  return (
    `${HEX[b0]}${HEX[b1]}${HEX[b2]}${HEX[b3]}-` +
    `${HEX[b4]}${HEX[b5]}-` +
    `${HEX[b6]}${HEX[b7]}-` +
    `${HEX[b8]}${HEX[b9]}-` +
    `${HEX[b10]}${HEX[b11]}${HEX[b12]}${HEX[b13]}${HEX[b14]}${HEX[b15]}`
  );
}
