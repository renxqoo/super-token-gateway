import json

import httpx
import litellm
from openai import APIStatusError

from agent import PROMPT, WEATHER, chat_turn


def run_errors(connection, cases):
    results = []
    for case in cases:
        alias = case["alias"]
        options = {
            **connection,
            "model": f"openai/{alias}",
            "max_completion_tokens": case.get("max_tokens", 32),
        }
        if case.get("bad_key"):
            options["api_key"] = "invalid-fixture-key"
        messages = [{"role": "user", "content": PROMPT}]
        if case.get("tool_mismatch"):
            options["tools"] = [{"type": "function", "function": WEATHER}]
            _, finish, calls = chat_turn(options, messages, False)
            assert finish == "tool_calls" and len(calls) == 1, alias
            messages += [
                {"role": "assistant", "content": None, "tool_calls": calls},
                {
                    "role": "tool",
                    "tool_call_id": f"{calls[0]['id']}-wrong",
                    "content": '{"city":"北京","temperature_c":17}',
                },
            ]
        if case.get("fallback"):
            output, finish, calls = chat_turn(options, messages, case["stream"])
            assert (output, finish, calls) == (case["output"], "stop", []), (
                alias,
                output,
            )
            results.append({"alias": alias, "status": 200, "finish": finish})
        elif case.get("truncate"):
            results.append(
                {"alias": alias, **read_truncated_stream(connection, alias, messages)}
            )
        else:
            try:
                litellm.completion(**options, messages=messages)
            except (APIStatusError, litellm.Timeout) as error:
                if error.status_code == 401:
                    assert isinstance(error, litellm.AuthenticationError), type(error)
                if error.status_code == 429:
                    assert isinstance(error, litellm.RateLimitError), type(error)
                if error.status_code == 504:
                    assert isinstance(error, litellm.Timeout), type(error)
                assert "mock-secret-error-must-not-persist" not in str(error), alias
                body = error.response.json()
                results.append(
                    {
                        "alias": alias,
                        "status": error.status_code,
                        "code": body["error"]["code"],
                    }
                )
            else:
                raise AssertionError(f"{alias} unexpectedly returned a completion")
    return results


def read_truncated_stream(connection, alias, messages):
    with httpx.stream(
        "POST",
        f"{connection['api_base']}/chat/completions",
        headers={"Authorization": f"Bearer {connection['api_key']}"},
        json={
            "model": alias,
            "messages": messages,
            "max_completion_tokens": 32,
            "stream": True,
        },
        timeout=5,
    ) as response:
        assert response.status_code == 200, response.status_code
        text = []
        errors = []
        for line in response.iter_lines():
            if not line.startswith("data: "):
                continue
            data = line[6:]
            assert data != "[DONE]", "An incomplete upstream stream reported success"
            event = json.loads(data)
            if "error" in event:
                errors.append(event["error"]["code"])
            for choice in event.get("choices", []):
                assert choice.get("finish_reason") is None, choice
                text.append(choice.get("delta", {}).get("content") or "")
        return {"status": response.status_code, "text": "".join(text), "errors": errors}
