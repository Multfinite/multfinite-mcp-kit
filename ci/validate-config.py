#!/usr/bin/env python3
"""Config validation gate (SW-E7.1a, I8).

Validates kit.config.yaml and kit.config.example.yaml against
kit.schema.json. Preferred local runner when the `ajv` CLI is absent:
same schema, same pass/fail. Requires PyYAML + jsonschema.
Exit 0 = valid; exit 1 = validation or tooling error (details on stdout).
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main() -> int:
    try:
        import yaml
        from jsonschema import Draft7Validator
    except ImportError as exc:
        # Exit 2 = tooling absent (runner reports SKIP locally; CI installs deps).
        print(f"SKIP validate-config: missing dependency ({exc}); pip install pyyaml jsonschema")
        return 2

    schema = json.loads((ROOT / "kit.schema.json").read_text(encoding="utf-8"))
    validator = Draft7Validator(schema)
    gates = json.loads((ROOT / "ci" / "gates.json").read_text(encoding="utf-8"))
    data_files = gates["ajv"]["data"]
    ok = True
    for rel in data_files:
        path = ROOT / rel
        doc = yaml.safe_load(path.read_text(encoding="utf-8"))
        errors = sorted(validator.iter_errors(doc), key=lambda e: list(e.absolute_path))
        if errors:
            ok = False
            for err in errors:
                where = ".".join(str(p) for p in err.absolute_path) or "<root>"
                print(f"FAIL {rel}: {where}: {err.message}")
        else:
            print(f"PASS ajv-equivalent {rel} against kit.schema.json")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
