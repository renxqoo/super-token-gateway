import asyncio
import json

import litellm
from litellm.google_genai import agenerate_content, agenerate_content_stream
from openai import APIStatusError


WEATHER = {
    "name": "weather",
    "description": "Look up a city's forecast",
    "parameters": {
        "type": "object",
        "properties": {"city": {"type": "string"}},
        "required": ["city"],
    },
}
PROMPT = "Use the weather tool for 北京 and tell me the result."
CITIES = {"北京": 17, "上海": 23}


async def read_events(stream):
    frames = b"".join([chunk async for chunk in stream])
    return [
        json.loads(line[6:])
        for line in frames.splitlines()
        if line.startswith(b"data: ")
    ]


def execute_weather(case, call_id, name, arguments):
    assert isinstance(call_id, str) and call_id, case["alias"]
    assert name == "weather" and arguments in [
        {"city": city} for city in case.get("cities", ["北京"])
    ], (
        case["alias"],
        name,
        arguments,
    )
    city = arguments["city"]
    try:
        forecast = ({} if case.get("tool_failure") else CITIES)[city]
    except KeyError:
        return {"city": city, "error": "weather_unavailable"}
    return {"city": city, "temperature_c": forecast}


def chat_turn(options, messages, stream):
    response = litellm.completion(**options, messages=messages, stream=stream)
    if not stream:
        choice = response.choices[0]
        calls = [
            call.model_dump(exclude_none=True)
            for call in choice.message.tool_calls or []
        ]
        return choice.message.content or "", choice.finish_reason, calls
    calls = {}
    text = []
    finish = []
    for chunk in response:
        for choice in chunk.choices:
            if choice.delta.content:
                text.append(choice.delta.content)
            if choice.finish_reason:
                finish.append(choice.finish_reason)
            for update in choice.delta.tool_calls or []:
                entry = calls.setdefault(
                    update.index,
                    {
                        "id": None,
                        "type": "function",
                        "function": {"name": "", "arguments": ""},
                    },
                )
                if update.id:
                    assert entry["id"] in (None, update.id)
                    entry["id"] = update.id
                if update.function:
                    entry["function"]["name"] += update.function.name or ""
                    entry["function"]["arguments"] += update.function.arguments or ""
    assert len(finish) == 1, (options["model"], finish)
    return "".join(text), finish[0], list(calls.values())


def verify_chat_agent(connection, case, stream):
    options = {
        **connection,
        "model": f"openai/{case['alias']}",
        "max_completion_tokens": 32,
        "tools": [{"type": "function", "function": WEATHER}],
    }
    cities = case.get("cities", ["北京"])
    if len(cities) > 1:
        options["parallel_tool_calls"] = True
        options["allowed_openai_params"] = ["parallel_tool_calls"]
    messages = [
        {"role": "system", "content": "Use only the supplied forecast."},
        {"role": "user", "content": f"Use the weather tool for {' and '.join(cities)}."},
    ]
    first_text, finish, calls = chat_turn(options, messages, stream)
    assert (first_text, finish, len(calls)) == ("", "tool_calls", len(cities)), (
        case["alias"], stream, finish,
    )
    assert len({call["id"] for call in calls}) == len(cities), case["alias"]
    results = []
    for call in reversed(calls):
        fn = call["function"]
        result = execute_weather(case, call["id"], fn["name"], json.loads(fn["arguments"]))
        results.append((call["id"], result))
    assert sorted(result["city"] for _, result in results) == sorted(cities)
    messages += [
        {"role": "assistant", "content": None, "tool_calls": calls},
        *[
            {
                "role": "tool",
                "tool_call_id": call_id,
                "content": json.dumps(result, ensure_ascii=False),
            }
            for call_id, result in results
        ],
    ]
    text, finish, calls = chat_turn(options, messages, stream)
    assert (text, finish, calls) == (case["output"], "stop", []), (
        case["alias"],
        stream,
        text,
    )


def responses_turn(options, inputs, stream):
    response = litellm.responses(**options, input=inputs, stream=stream)
    if not stream:
        assert response.status == "completed", (options["model"], response.status)
        return response.output
    events = list(response)
    terminal = [event for event in events if event.type == "response.completed"]
    assert len(terminal) == 1 and events[-1] is terminal[0], (
        options["model"],
        events[-1].type,
    )
    output = terminal[0].response.output
    for item in output:
        if item.type == "function_call":
            args = "".join(
                event.delta
                for event in events
                if event.type == "response.function_call_arguments.delta"
            )
            assert args == item.arguments, (options["model"], args)
        elif item.type == "message":
            text = "".join(
                event.delta
                for event in events
                if event.type == "response.output_text.delta"
            )
            assert text == response_text(output), (options["model"], text)
    return output


def response_text(output):
    return "".join(
        part.text
        for item in output
        if item.type == "message"
        for part in item.content
        if part.type == "output_text"
    )


def verify_responses_agent(connection, case, stream):
    options = {
        **connection,
        "model": f"openai/{case['alias']}",
        "max_output_tokens": 32,
        "store": False,
        "tools": [{"type": "function", **WEATHER, "strict": False}],
    }
    inputs = [{"type": "message", "role": "user", "content": PROMPT}]
    output = responses_turn(options, inputs, stream)
    calls = [item for item in output if item.type == "function_call"]
    assert len(calls) == 1 and not response_text(output), (
        case["alias"],
        stream,
        output,
    )
    call = calls[0]
    result = execute_weather(case, call.call_id, call.name, json.loads(call.arguments))
    tool_output = json.dumps(result, ensure_ascii=False)
    if case.get("tool_image_url"):
        tool_output = [
            {"type": "input_text", "text": tool_output},
            {"type": "input_image", "image_url": case["tool_image_url"]},
        ]
    inputs += [
        call.model_dump(exclude_none=True),
        {"type": "function_call_output", "call_id": call.call_id, "output": tool_output},
    ]
    if case.get("reject_image"):
        try:
            responses_turn(options, inputs, stream)
        except APIStatusError as error:
            assert error.status_code == 422, (case["alias"], error.status_code)
            return
        raise AssertionError(f"{case['alias']} accepted unrepresentable tool image")
    output = responses_turn(options, inputs, stream)
    assert not any(item.type == "function_call" for item in output), (
        case["alias"],
        stream,
    )
    assert response_text(output) == case["output"], (case["alias"], stream, output)


async def messages_turn(options, messages, stream):
    response = await litellm.anthropic.messages.acreate(
        **options, messages=messages, stream=stream
    )
    if not stream:
        return response["stop_reason"], response["content"]
    events = await read_events(response)
    blocks = {}
    deltas = {}
    for event in events:
        if event["type"] == "content_block_start":
            blocks[event["index"]] = event["content_block"]
        elif event["type"] == "content_block_delta":
            delta = event["delta"]
            if delta["type"] == "input_json_delta":
                index = event["index"]
                deltas[index] = deltas.get(index, "") + delta["partial_json"]
            elif delta["type"] == "text_delta":
                blocks[event["index"]]["text"] += delta["text"]
    for index, arguments in deltas.items():
        blocks[index]["input"] = json.loads(arguments)
    finish = [
        event["delta"]["stop_reason"]
        for event in events
        if event["type"] == "message_delta"
    ]
    assert len(finish) == 1 and events[-1]["type"] == "message_stop", options["model"]
    return finish[0], [blocks[index] for index in sorted(blocks)]


async def verify_messages_agent(connection, case, stream):
    options = {
        **connection,
        "model": f"anthropic/{case['alias']}",
        "max_tokens": 32,
        "tools": [{"name": WEATHER["name"], "input_schema": WEATHER["parameters"]}],
    }
    messages = [{"role": "user", "content": PROMPT}]
    finish, blocks = await messages_turn(options, messages, stream)
    assert (finish, [block["type"] for block in blocks]) == (
        "tool_use",
        ["tool_use"],
    ), case["alias"]
    call = blocks[0]
    result = execute_weather(case, call["id"], call["name"], call["input"])
    messages += [
        {"role": "assistant", "content": blocks},
        {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": call["id"],
                    "content": json.dumps(result, ensure_ascii=False),
                }
            ],
        },
    ]
    finish, blocks = await messages_turn(options, messages, stream)
    assert finish == "end_turn", (case["alias"], stream, finish)
    assert [block["type"] for block in blocks] == ["text"], (
        case["alias"],
        stream,
        blocks,
    )
    assert blocks[0]["text"] == case["output"], (case["alias"], stream, blocks)


async def gemini_turn(options, contents, stream):
    if stream:
        events = await read_events(
            await agenerate_content_stream(**options, contents=contents)
        )
        candidates = [
            candidate for event in events for candidate in event.get("candidates", [])
        ]
    else:
        candidates = (await agenerate_content(**options, contents=contents)).candidates
    assert [c["finishReason"] for c in candidates if "finishReason" in c] == ["STOP"], (
        options["model"]
    )
    return [
        part
        for candidate in candidates
        for part in candidate.get("content", {}).get("parts", [])
    ]


async def verify_gemini_agent(connection, case, stream):
    options = {
        **connection,
        "api_base": f"{connection['api_base']}/v1beta",
        "model": f"gemini/{case['alias']}",
        "config": {"maxOutputTokens": 32},
        "tools": [{"functionDeclarations": [WEATHER]}],
    }
    contents = [{"role": "user", "parts": [{"text": PROMPT}]}]
    parts = await gemini_turn(options, contents, stream)
    assert len(parts) == 1 and "functionCall" in parts[0], (
        case["alias"],
        stream,
        parts,
    )
    call = parts[0]["functionCall"]
    result = execute_weather(case, call["id"], call["name"], call["args"])
    contents += [
        {"role": "model", "parts": parts},
        {
            "role": "user",
            "parts": [
                {
                    "functionResponse": {
                        "id": call["id"],
                        "name": call["name"],
                        "response": result,
                    }
                }
            ],
        },
    ]
    parts = await gemini_turn(options, contents, stream)
    assert parts == [{"text": case["output"]}], (case["alias"], stream, parts)


def run_agent(connection, cases):
    native = {**connection, "api_base": connection["api_base"].removesuffix("/v1")}
    completed = []
    for case in cases:
        protocol = case["protocol"]
        for stream in (False, True):
            if protocol == "chat":
                verify_chat_agent(connection, case, stream)
            elif protocol == "responses":
                verify_responses_agent(connection, case, stream)
            elif protocol == "messages":
                asyncio.run(verify_messages_agent(native, case, stream))
            elif protocol == "gemini":
                asyncio.run(verify_gemini_agent(native, case, stream))
            else:
                raise ValueError(protocol)
            completed.append(
                {"alias": case["alias"], "protocol": protocol, "stream": stream}
            )
    return completed
