import { expect, test } from "bun:test";
import { estimateRequestTokens } from "../characters.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

const audio = { data: "UklGRiQAAABXQVZFZm10IA==", format: "wav" };
const chat = {
  messages: [
    {
      role: "user",
      content: [
        { type: "text", text: "First" },
        { type: "input_audio", input_audio: audio },
        { type: "text", text: "Last" },
      ],
    },
  ],
};
const gemini = {
  contents: [
    {
      role: "user",
      parts: [
        { text: "First" },
        { inlineData: { mimeType: "audio/wav", data: audio.data } },
        { text: "Last" },
      ],
    },
  ],
};
const responses = {
  input: [
    {
      role: "user",
      content: [
        { type: "input_text", text: "First" },
        { type: "input_audio", input_audio: audio },
        { type: "input_text", text: "Last" },
      ],
    },
  ],
};

test("Chat input_audio reaches Gemini with its bytes and position intact", () => {
  expect(
    encodeRequest(decodeRequest(chat, "chat"), "gemini", "m", {
      audioInputFormats: ["wav"],
    }),
  ).toMatchObject(gemini);
});

test("Gemini inline audio is carried into OpenAI Chat and opted-in Responses", () => {
  const decoded = decodeRequest(gemini, "gemini");
  expect(encodeRequest(decoded, "chat", "m", { audioInputFormats: ["wav"] })).toMatchObject(chat);
  expect(encodeRequest(decoded, "responses", "m", { audioInputFormats: ["wav"] })).toMatchObject(
    responses,
  );
  expect(
    encodeRequest(decodeRequest(responses, "responses"), "gemini", "m", {
      audioInputFormats: ["wav"],
    }),
  ).toMatchObject(gemini);
});

test("Cross-protocol audio rejects a missing or incompatible declared format", () => {
  const decoded = decodeRequest(chat, "chat", { mode: "compat" });
  for (const target of ["chat", "responses", "gemini", "messages"] as const) {
    expect(() => encodeRequest(decoded, target, "m", { mode: "compat" })).toThrow("input audio");
    expect(() =>
      encodeRequest(decoded, target, "m", { mode: "compat", audioInputFormats: ["mp3"] }),
    ).toThrow("input audio");
  }
});

test("Non-user or malformed inline audio cannot be projected away", () => {
  for (const [role, input] of [
    ["assistant", audio],
    ["user", { ...audio, data: "https://example.com/recording.wav" }],
    ["user", { ...audio, format: "flac" }],
    ["user", { ...audio, time_range: [0, 5] }],
  ] as const) {
    expect(() =>
      decodeRequest(
        { messages: [{ role, content: [{ type: "input_audio", input_audio: input }] }] },
        "chat",
        { mode: "compat" },
      ),
    ).toThrow("input_audio");
  }
});

test.each([
  [
    "chat",
    { messages: [{ role: "user", content: "Listen", input_audio: audio }] },
    "message.input_audio",
  ],
  [
    "gemini",
    {
      contents: [
        {
          role: "user",
          parts: [{ text: "Listen" }],
          inlineData: { data: audio.data, mimeType: "audio/wav" },
        },
      ],
    },
    "content.inlineData",
  ],
] as const)(
  "Misplaced audio fields on the %s message envelope remain semantic",
  (source, body, path) => {
    expect(() => decodeRequest(body, source, { mode: "compat" })).toThrow(path);
  },
);

test("PCM WAV duration contributes to TPM on both the incoming and outgoing wire", () => {
  const wav = (seconds: number, metadataBytes = 0) => {
    const audioBytes = seconds * 32_000;
    const dataEnd = 44 + audioBytes;
    const bytes = Buffer.alloc(
      dataEnd + (metadataBytes ? 8 + metadataBytes + (metadataBytes % 2) : 0),
    );
    bytes.write("RIFF");
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write("WAVEfmt ", 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(16_000, 24);
    bytes.writeUInt32LE(32_000, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write("data", 36);
    bytes.writeUInt32LE(audioBytes, 40);
    if (metadataBytes) {
      bytes.write("JUNK", dataEnd);
      bytes.writeUInt32LE(metadataBytes, dataEnd + 4);
    }
    return bytes.toString("base64");
  };
  for (const seconds of [1, 8, 20]) {
    let baseline: number | undefined;
    for (const metadataBytes of [0, 1, 4096, 96_001]) {
      const request = {
        messages: [
          {
            role: "user",
            content: [
              {
                type: "input_audio",
                input_audio: { format: "wav", data: wav(seconds, metadataBytes) },
              },
            ],
          },
        ],
      };
      const converted = encodeRequest(decodeRequest(request, "chat"), "gemini", "m", {
        audioInputFormats: ["wav"],
      });
      for (const [protocol, body] of [
        ["chat", request],
        ["gemini", converted],
      ] as const) {
        const estimate = estimateRequestTokens(protocol, body);
        expect(estimate).toBeGreaterThanOrEqual(seconds * 32);
        baseline ??= estimate;
        expect(estimate).toBe(baseline);
      }
    }
  }
});

test("Gemini audio/mpeg and audio/mp3 converge to the explicit Chat MP3 format", () => {
  const data = "//OEwAAAAAAAAAAAAA==";
  for (const mimeType of ["audio/mpeg", "audio/mp3"]) {
    const source = { contents: [{ role: "user", parts: [{ inlineData: { mimeType, data } }] }] };
    const input = encodeRequest(decodeRequest(source, "gemini"), "chat", "m", {
      audioInputFormats: ["mp3"],
    });
    expect(input.messages).toEqual([
      {
        role: "user",
        content: [{ type: "input_audio", input_audio: { format: "mp3", data } }],
      },
    ]);
  }
});
