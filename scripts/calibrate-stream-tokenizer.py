import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path
import re
import sys


IDENTITY = ("provider", "upstream_model", "model_revision", "protocol", "template_version")
MAX_SAMPLE_BYTES = 2_000_000


def open_profile(path):
    profile = json.loads(path.read_text())
    identity = {field: profile[field] for field in IDENTITY}
    if not all(isinstance(value, str) and value for value in identity.values()):
        raise ValueError("Every profile identity field needs a value")
    if identity["protocol"] not in {"chat", "messages", "responses", "gemini"}:
        raise ValueError("Unsupported protocol")
    if profile["engine"] == "tiktoken":
        import tiktoken

        version = importlib.metadata.version("tiktoken")
        if profile["engine_version"] != version:
            raise ValueError("tiktoken version differs from the profile")
        encoding = tiktoken.get_encoding(profile["encoding"])
        return identity, f"tiktoken:{version}:{encoding.name}", lambda value: len(
            encoding.encode_ordinary(value)
        )
    if profile["engine"] == "tokenizers":
        from tokenizers import Tokenizer

        version = importlib.metadata.version("tokenizers")
        if profile["engine_version"] != version:
            raise ValueError("tokenizers version differs from the profile")
        asset = (path.parent / profile["artifact"]).read_bytes()
        digest = hashlib.sha256(asset).hexdigest()
        if profile["sha256"] != digest:
            raise ValueError("Tokenizer artifact does not match the profile digest")
        tokenizer = Tokenizer.from_str(asset.decode())
        return identity, f"tokenizers:{version}:{digest}", lambda value: len(
            tokenizer.encode(value, add_special_tokens=False).ids
        )
    raise ValueError("Unsupported tokenizer engine")


def count_sample(sample, identity, revision, count):
    if any(sample.get(field) != value for field, value in identity.items()):
        raise ValueError("Sample route or template differs from the profile")
    sample_id = sample.get("sample_id")
    if not isinstance(sample_id, str) or not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", sample_id):
        raise ValueError("Sample ID must be an opaque reference")
    if sample.get("scope") not in {"completed", "cancelled"}:
        raise ValueError("Sample scope must be completed or cancelled")
    fields = {}
    rendered_input = sample.get("rendered_input")
    if rendered_input is not None:
        if not isinstance(rendered_input, str):
            raise ValueError("Rendered input must be text")
        fields["input_tokens"] = count(rendered_input)
    outputs = sample.get("output_sequences")
    if outputs is not None:
        if not isinstance(outputs, list) or not all(
            isinstance(seq, list) and all(isinstance(delta, str) for delta in seq) for seq in outputs
        ):
            raise ValueError("Output requires a list of delta sequences")
        fields["output_tokens"] = sum(count("".join(seq)) for seq in outputs)
    usage = sample.get("provider_usage", {})
    if not isinstance(usage, dict) or not all(
        type(value) is int and value >= 0 for value in usage.values()
    ):
        raise ValueError("Provider usage must contain nonnegative integers")
    return {
        **identity,
        "tokenizer": revision,
        "sample_id": sample_id,
        "scope": sample["scope"],
        "observed_estimate": fields,
        "provider_usage": {key: usage[key] for key in fields.keys() & usage.keys()},
        "error": {
            key: value - usage[key] for key, value in fields.items() if key in usage
        } if sample["scope"] == "completed" else {},
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", required=True, type=Path)
    args = parser.parse_args()
    try:
        identity, revision, count = open_profile(args.profile)
    except (OSError, KeyError, TypeError, ValueError, ImportError, RuntimeError):
        parser.exit(2, "Invalid tokenizer profile, asset, or installation\n")
    for index, line in enumerate(iter(lambda: sys.stdin.buffer.readline(MAX_SAMPLE_BYTES + 1), b""), 1):
        try:
            if len(line) > MAX_SAMPLE_BYTES:
                raise ValueError("Sample too large")
            print(json.dumps(count_sample(json.loads(line), identity, revision, count), sort_keys=True))
        except (AttributeError, KeyError, TypeError, ValueError, RuntimeError):
            parser.exit(2, f"Invalid or unsupported tokenizer sample on input line {index}\n")


if __name__ == "__main__":
    main()
