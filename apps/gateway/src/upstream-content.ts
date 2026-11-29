import { optionalObject } from "@gateway/contracts";
import type { Operation, Protocol } from "@gateway/kernel";
import { copyExact } from "@gateway/protocol";

function copyRequestObject(value: unknown): Record<string, unknown> {
  const source = optionalObject(value);
  return copyExact(source, { ...source });
}

export async function transformRequestTexts(
  body: Record<string, unknown>,
  operation: Operation,
  transform: (text: string) => Promise<{ blocked: boolean; text: string }>,
): Promise<{ blocked: boolean; body: Record<string, unknown> }> {
  if (operation === "messages" || (operation === "chat" && Array.isArray(body.messages))) {
    let changed = false;
    let nextSystem = body.system;
    if (operation === "messages" && typeof body.system === "string" && body.system.length > 0) {
      const res = await transform(body.system);
      if (res.blocked) return { blocked: true, body };
      if (res.text !== body.system) {
        nextSystem = res.text;
        changed = true;
      }
    } else if (operation === "messages" && Array.isArray(body.system)) {
      const sysParts = body.system.map(copyRequestObject);
      let sysChanged = false;
      for (const part of sysParts) {
        if (typeof part.text === "string" && part.text.length > 0) {
          const res = await transform(part.text);
          if (res.blocked) return { blocked: true, body };
          if (res.text !== part.text) {
            part.text = res.text;
            sysChanged = true;
          }
        }
      }
      if (sysChanged) {
        nextSystem = sysParts;
        changed = true;
      }
    }
    const messages = Array.isArray(body.messages) ? body.messages.map(copyRequestObject) : null;
    if (messages) {
      for (const msg of messages) {
        if (typeof msg.content === "string" && msg.content.length > 0) {
          const res = await transform(msg.content);
          if (res.blocked) return { blocked: true, body };
          if (res.text !== msg.content) {
            msg.content = res.text;
            changed = true;
          }
        } else if (Array.isArray(msg.content)) {
          const parts = msg.content.map(copyRequestObject);
          let partChanged = false;
          for (const part of parts) {
            if (typeof part.text === "string" && part.text.length > 0) {
              const res = await transform(part.text);
              if (res.blocked) return { blocked: true, body };
              if (res.text !== part.text) {
                part.text = res.text;
                partChanged = true;
              }
            }
          }
          if (partChanged) {
            msg.content = parts;
            changed = true;
          }
        }
      }
    }
    if (!changed) return { blocked: false, body };
    return {
      blocked: false,
      body: copyExact(body, {
        ...body,
        ...(nextSystem !== body.system ? { system: nextSystem } : {}),
        ...(messages ? { messages } : {}),
      }),
    };
  }

  if (operation === "responses") {
    let changed = false;
    let nextInstructions = body.instructions;
    if (typeof body.instructions === "string" && body.instructions.length > 0) {
      const res = await transform(body.instructions);
      if (res.blocked) return { blocked: true, body };
      if (res.text !== body.instructions) {
        nextInstructions = res.text;
        changed = true;
      }
    }
    let nextInput = body.input;
    if (typeof body.input === "string" && body.input.length > 0) {
      const res = await transform(body.input);
      if (res.blocked) return { blocked: true, body };
      if (res.text !== body.input) {
        nextInput = res.text;
        changed = true;
      }
    } else if (Array.isArray(body.input)) {
      const items = body.input.map(copyRequestObject);
      let inputChanged = false;
      for (const item of items) {
        const field = item.type === "function_call_output" ? "output" : "content";
        const content = item[field];
        if (typeof content === "string" && content.length > 0) {
          const res = await transform(content);
          if (res.blocked) return { blocked: true, body };
          if (res.text !== content) {
            item[field] = res.text;
            inputChanged = true;
          }
        } else if (Array.isArray(content)) {
          const parts = content.map(copyRequestObject);
          let partChanged = false;
          for (const part of parts) {
            if (typeof part.text === "string" && part.text.length > 0) {
              const res = await transform(part.text);
              if (res.blocked) return { blocked: true, body };
              if (res.text !== part.text) {
                part.text = res.text;
                partChanged = true;
              }
            }
          }
          if (partChanged) {
            item[field] = parts;
            inputChanged = true;
          }
        }
      }
      if (inputChanged) {
        nextInput = items;
        changed = true;
      }
    }
    if (!changed) return { blocked: false, body };
    return {
      blocked: false,
      body: copyExact(body, {
        ...body,
        ...(nextInstructions !== body.instructions ? { instructions: nextInstructions } : {}),
        ...(nextInput !== body.input ? { input: nextInput } : {}),
      }),
    };
  }

  if (operation === "gemini") {
    let changed = false;
    let nextSystemInstruction = body.systemInstruction;
    const sysObj = optionalObject(body.systemInstruction);
    if (Array.isArray(sysObj.parts)) {
      const sysParts = sysObj.parts.map(copyRequestObject);
      let sysChanged = false;
      for (const part of sysParts) {
        if (typeof part.text === "string" && part.text.length > 0) {
          const res = await transform(part.text);
          if (res.blocked) return { blocked: true, body };
          if (res.text !== part.text) {
            part.text = res.text;
            sysChanged = true;
          }
        }
      }
      if (sysChanged) {
        nextSystemInstruction = copyExact(sysObj, { ...sysObj, parts: sysParts });
        changed = true;
      }
    }
    const contents = Array.isArray(body.contents) ? body.contents.map(copyRequestObject) : null;
    if (contents) {
      for (const c of contents) {
        if (Array.isArray(c.parts)) {
          const parts = c.parts.map(copyRequestObject);
          let partChanged = false;
          for (const part of parts) {
            if (typeof part.text === "string" && part.text.length > 0) {
              const res = await transform(part.text);
              if (res.blocked) return { blocked: true, body };
              if (res.text !== part.text) {
                part.text = res.text;
                partChanged = true;
              }
            }
          }
          if (partChanged) {
            c.parts = parts;
            changed = true;
          }
        }
      }
    }
    if (!changed) return { blocked: false, body };
    return {
      blocked: false,
      body: copyExact(body, {
        ...body,
        ...(nextSystemInstruction !== body.systemInstruction
          ? { systemInstruction: nextSystemInstruction }
          : {}),
        ...(contents ? { contents } : {}),
      }),
    };
  }

  const field = typeof body.prompt === "string" ? "prompt" : "input";
  const text = body[field];
  if (typeof text !== "string" || text.length === 0) return { blocked: false, body };
  const res = await transform(text);
  if (res.blocked) return { blocked: true, body };
  if (res.text === text) return { blocked: false, body };
  return { blocked: false, body: copyExact(body, { ...body, [field]: res.text }) };
}

export function extractResponseText(body: Record<string, unknown>, protocol: Protocol): string {
  if (protocol === "chat") {
    const choices = Array.isArray(body.choices) ? body.choices : [];
    const first = optionalObject(choices[0]);
    const msg = optionalObject(first.message);
    return typeof msg.content === "string" ? msg.content : "";
  }
  if (protocol === "messages") {
    const content = Array.isArray(body.content) ? body.content : [];
    return content
      .map((b) => {
        const block = optionalObject(b);
        return block.type === "text" && typeof block.text === "string" ? block.text : "";
      })
      .join("");
  }
  if (protocol === "responses") {
    const output = Array.isArray(body.output) ? body.output : [];
    const out: string[] = [];
    for (const item of output) {
      const obj = optionalObject(item);
      if (Array.isArray(obj.content)) {
        for (const p of obj.content) {
          const part = optionalObject(p);
          if (typeof part.text === "string") out.push(part.text);
        }
      }
    }
    return out.join("");
  }
  const candidates = Array.isArray(body.candidates) ? body.candidates : [];
  const content = optionalObject(optionalObject(candidates[0]).content);
  const parts = Array.isArray(content.parts) ? content.parts : [];
  return parts
    .map((p) => {
      const part = optionalObject(p);
      return typeof part.text === "string" && part.thought !== true ? part.text : "";
    })
    .join("");
}

export function replaceResponseText(
  body: Record<string, unknown>,
  protocol: Protocol,
  nextText: string,
): Record<string, unknown> {
  if (protocol === "chat" && Array.isArray(body.choices) && body.choices.length > 0) {
    const choice = { ...optionalObject(body.choices[0]) };
    const message = { ...optionalObject(choice.message), content: nextText };
    choice.message = message;
    return { ...body, choices: [choice, ...body.choices.slice(1)] };
  }
  if (protocol === "messages") {
    const existing = Array.isArray(body.content) ? body.content : [];
    const nonText = existing.filter((b) => optionalObject(b).type !== "text");
    return { ...body, content: [{ type: "text", text: nextText }, ...nonText] };
  }
  if (protocol === "responses") {
    const existing = Array.isArray(body.output) ? body.output : [];
    const nonMsg = existing.filter((it) => optionalObject(it).type !== "message");
    return {
      ...body,
      output: [
        {
          id: "msg_0",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: nextText, annotations: [] }],
        },
        ...nonMsg,
      ],
    };
  }
  if (protocol === "gemini" && Array.isArray(body.candidates) && body.candidates.length > 0) {
    const cand = { ...optionalObject(body.candidates[0]) };
    const existingParts = Array.isArray(optionalObject(cand.content).parts)
      ? (optionalObject(cand.content).parts as unknown[])
      : [];
    const nonTextParts = existingParts.filter(
      (p) => typeof optionalObject(p).text !== "string" || optionalObject(p).thought === true,
    );
    cand.content = { role: "model", parts: [...nonTextParts, { text: nextText }] };
    return { ...body, candidates: [cand, ...body.candidates.slice(1)] };
  }
  return body;
}
