"""Initialize the dedicated localhost demo's single password."""
import json
import os
from pathlib import Path
import secrets
from urllib.error import URLError
from urllib.request import ProxyHandler, HTTPRedirectHandler, build_opener, Request


class LocalOnly(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


client = build_opener(ProxyHandler({}), LocalOnly())
base_url = "http://127.0.0.1:5007/account/"
folder = Path.home() / ".local" / "share" / "actual-household-demo"
password_file = folder / "password.txt"


def call(endpoint, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = Request(base_url + endpoint, data, {"Content-Type": "application/json"})
    with client.open(request, timeout=10) as response:
        return json.load(response)["data"]


def main():
    configured = call("needs-bootstrap")["bootstrapped"]
    if configured and not password_file.exists():
        raise SystemExit("This demo already has a password. Use the one set at first launch.")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not password_file.exists():
        with os.fdopen(os.open(password_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as file:
            file.write(secrets.token_urlsafe(24) + "\n")
    credentials = {"password": password_file.read_text().strip()}
    if not configured:
        call("bootstrap", credentials)
    token = call("login", credentials)["token"]
    call("logout", {"token": token})
    print(f"Demo login verified. Open the local password file: {password_file}")


if __name__ == "__main__":
    try:
        main()
    except URLError as error:
        raise SystemExit(f"Check the demo server on port 5007 and its saved password. {error}")
