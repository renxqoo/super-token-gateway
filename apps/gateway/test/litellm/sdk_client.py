import asyncio
import json
import sys

import litellm
from litellm.google_genai import agenerate_content, agenerate_content_stream

from agent import read_events, run_agent
from boundaries import run_boundaries
from faults import run_errors


async def verify_messages(connection, case):
    options = {
        **connection,
        "model": f"anthropic/{case['native_model']}",
        "messages": [{"role": "user", "content": "Hello from the Messages SDK"}],
        "max_tokens": 32,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": "high"},
    }
    message = await litellm.anthropic.messages.acreate(**options)
    text = "".join(
        block["text"] for block in message["content"] if block["type"] == "text"
    )
    assert text == case["output"], (case["native_model"], text)
    stream = await litellm.anthropic.messages.acreate(**options, stream=True)
    events = await read_events(stream)
    text = "".join(
        event["delta"].get("text", "")
        for event in events
        if event["type"] == "content_block_delta"
    )
    assert text == case["output"], (case["native_model"], text)
    assert any(event["type"] == "message_stop" for event in events), case[
        "native_model"
    ]


async def verify_gemini(connection, case):
    options = {
        **connection,
        "api_base": f"{connection['api_base']}/v1beta",
        "model": f"gemini/{case['native_model']}",
        "contents": [
            {"role": "user", "parts": [{"text": "Hello from the Gemini SDK"}]}
        ],
        "config": {
            "maxOutputTokens": 32,
            "thinkingConfig": {"thinkingLevel": "HIGH"},
        },
    }
    response = await agenerate_content(**options)
    parts = response.candidates[0]["content"]["parts"]
    text = "".join(part.get("text", "") for part in parts)
    assert text == case["output"], (case["native_model"], text)
    stream = await agenerate_content_stream(**options)
    events = await read_events(stream)
    candidates = [
        candidate for event in events for candidate in event.get("candidates", [])
    ]
    text = "".join(
        part.get("text", "")
        for candidate in candidates
        for part in candidate.get("content", {}).get("parts", [])
    )
    assert text == case["output"], (case["native_model"], text)
    assert any(candidate.get("finishReason") == "STOP" for candidate in candidates), (
        case["native_model"]
    )


async def verify_native(connection, cases):
    await verify_messages(connection, cases["messages"])
    await verify_gemini(connection, cases["gemini"])


def main():
    fixture = json.load(sys.stdin)
    litellm.telemetry = False
    litellm.register_model(
        {
            case["alias"]: {
                "litellm_provider": "openai",
                "mode": "chat",
                "supports_native_streaming": True,
                "supports_reasoning": "effort" in case,
            }
            for case in fixture["cases"]
        },
        persist_across_reloads=False,
    )
    connection = {
        "api_base": fixture["base_url"],
        "api_key": fixture["key"],
        "timeout": 5,
        "num_retries": 0,
    }

    if fixture["journey"] == "agent":
        print(json.dumps(run_agent(connection, fixture["cases"])))
    elif fixture["journey"] == "errors":
        print(json.dumps(run_errors(connection, fixture["cases"])))
    elif fixture["journey"] == "boundaries":
        print(json.dumps(run_boundaries(connection, fixture["cases"])))
    else:
        run_smoke(connection, fixture["cases"])


def run_smoke(connection, cases):
    for case in cases:
        options = {
            **connection,
            "model": f"openai/{case['alias']}",
            "messages": [{"role": "user", "content": "Hello from LiteLLM"}],
            "max_completion_tokens": 32,
        }
        if "effort" in case:
            options["reasoning_effort"] = case["effort"]
            options["allowed_openai_params"] = ["reasoning_effort"]
        response = litellm.completion(**options)
        assert response.choices[0].message.content == case["output"], case["alias"]
        assert response.usage.completion_tokens == 5, (case["alias"], response.usage)
        chunks = list(litellm.completion(**options, stream=True))
        output = "".join(
            chunk.choices[0].delta.content or "" for chunk in chunks if chunk.choices
        )
        assert output == case["output"], (case["alias"], output)
        assert any(
            choice.finish_reason == "stop"
            for chunk in chunks
            for choice in chunk.choices
        ), case["alias"]

    responses = 0
    for case in cases:
        if not case.get("responses"):
            continue
        options = {
            **connection,
            "model": f"openai/{case['alias']}",
            "input": "Hello from the Responses SDK",
            "max_output_tokens": 32,
            "reasoning": {"effort": case["effort"]},
        }
        completed = litellm.responses(**options)
        text = "".join(
            part.text
            for item in completed.output
            if item.type == "message"
            for part in item.content
            if part.type == "output_text"
        )
        assert text == case["output"], (case["alias"], text)
        events = list(litellm.responses(**options, stream=True))
        text = "".join(
            event.delta
            for event in events
            if event.type == "response.output_text.delta"
        )
        assert text == case["output"], (case["alias"], text)
        assert any(event.type == "response.completed" for event in events), case[
            "alias"
        ]
        responses += 2
    native_connection = {
        **connection,
        "api_base": connection["api_base"].removesuffix("/v1"),
    }
    native_cases = {
        case["native_operation"]: case for case in cases if "native_operation" in case
    }
    asyncio.run(verify_native(native_connection, native_cases))
    print(
        json.dumps(
            {
                "providers": len(cases),
                "chat": len(cases) * 2,
                "responses": responses,
                "messages": 2,
                "gemini": 2,
            }
        )
    )


if __name__ == "__main__":
    main()
