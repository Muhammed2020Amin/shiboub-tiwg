"""Fail closed: never silently switch the user's always-Live runtime for a test."""
import json
import os
import urllib.request


def require_mode(expected, base='http://127.0.0.1:5180'):
    with urllib.request.urlopen(base + '/api-studio/status', timeout=15) as response:
        mode = json.load(response).get('mode')
    if mode != expected:
        raise SystemExit(f'Unsafe test mode: requires {expected}, runtime is {mode}. No writes performed; mode was not changed.')


def require_opt_in(variable):
    if os.environ.get(variable) != '1':
        raise SystemExit(f'This test mutates data. Explicit opt-in required: {variable}=1. No writes performed.')
