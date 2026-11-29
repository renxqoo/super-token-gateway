import asyncio
import json

import httpx
import litellm
from openai import APIStatusError


def sdk_options(connection, case):
    return {
        **connection,
        "api_key": case.get("key", connection["api_key"]),
        "model": f"openai/{case['alias']}",
        "max_completion_tokens": 32,
        "extra_headers": case.get("headers", {}),
    }


async def close_after_text(connection, case):
    options = sdk_options(connection, case)
    messages = [{"role": "user", "content": "Start the forecast"}]
    stream = await litellm.acompletion(**options, messages=messages, stream=True)
    status_codes = []
    try:
        async for chunk in stream:
            choices = chunk.choices
            assert all(choice.finish_reason is None for choice in choices), case["alias"]
            text = "".join(choice.delta.content or "" for choice in choices)
            if text:
                break
        else:
            raise AssertionError("The paused stream ended before its first text")
        if case.get("check_replay"):
            for request in (messages, [{"role": "user", "content": "Different forecast"}]):
                try:
                    duplicate = await litellm.acompletion(**options, messages=request, stream=True)
                except (APIStatusError, litellm.APIError) as error:
                    status_codes.append(error.status_code)
                else:
                    await duplicate.aclose()
                    raise AssertionError("An in-flight idempotent request dispatched twice")
    finally:
        await stream.aclose()
    return {"text": text, "replay_statuses": status_codes}


def run_requests(connection, cases):
    results = []
    with httpx.Client(
        base_url=connection["api_base"],
        headers={"Authorization": f"Bearer {connection['api_key']}"},
        timeout=5,
    ) as client:
        for case in cases:
            if case.get("wire"):
                body = json.dumps({
                    "model": case["alias"],
                    "messages": [{"role": "user", "content": "fixture-content"}],
                }).encode()
                if case["wire"] == "chunked":
                    prefix, suffix = body.split(b"fixture-content", 1)
                    request = client.build_request(
                        "POST",
                        "chat/completions",
                        content=iter((prefix, b"x" * 1024, b"y" * 1024, suffix)),
                        headers={"content-type": "application/json"},
                    )
                    assert request.headers.get("transfer-encoding") == "chunked"
                    assert "content-length" not in request.headers
                    response = client.send(request)
                else:
                    body = (
                        b'{"model":' if case["wire"] == "malformed"
                        else body.replace(b"fixture-content", b"\xff", 1)
                    )
                    response = client.post(
                        "chat/completions", content=body, headers={"content-type": "application/json"}
                    )
                results.append(response.status_code)
                continue
            options = sdk_options(connection, case)
            try:
                response = litellm.completion(
                    **options,
                    messages=[{"role": "user", "content": case.get("message", "Hi")}],
                    stream=case.get("stream", False),
                )
            except (APIStatusError, litellm.APIError) as error:
                results.append(error.status_code)
            else:
                results.append(response.choices[0].message.content)
    return results


def close_before_text(connection, case):
    with httpx.stream(
        "POST",
        f"{connection['api_base']}/chat/completions",
        headers={"Authorization": f"Bearer {connection['api_key']}"},
        json={
            "model": case["alias"],
            "messages": [{"role": "user", "content": "Start the forecast"}],
            "max_completion_tokens": 32,
            "stream": True,
        },
        timeout=5,
    ) as response:
        assert response.status_code == 200
        for line in response.iter_lines():
            if line.startswith("data: "):
                event = json.loads(line[6:])
                assert event["choices"][0]["delta"]["role"] == "assistant"
                assert not event["choices"][0]["delta"].get("content")
                break
        else:
            raise AssertionError("No upstream SSE frame arrived")
    return {"text": "", "replay_statuses": []}


def run_boundaries(connection, cases):
    if cases[0].get("cancel"):
        case = cases[0]
        if case.get("close_before_text"):
            return close_before_text(connection, case)
        return asyncio.run(close_after_text(connection, case))
    return run_requests(connection, cases)
