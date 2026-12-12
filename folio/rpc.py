"""Bidirectional Codex App Server JSONL client; reader never blocks on a turn."""

import json
import os
import queue
import subprocess
import threading


class Problem(Exception):
    """A redacted transport failure. Keep provider diagnostics out of local history."""


class CodexRPC:
    def __init__(self, command, cwd, callback):
        allowed = {"PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "CODEX_HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "SSL_CERT_FILE"}
        env = {key: value for key, value in os.environ.items() if key in allowed or key.startswith("LC_")}
        self.process = subprocess.Popen(command, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", env=env, start_new_session=True)
        self.callback = callback
        self.pending = {}
        self.serial = 0
        self.lock = threading.RLock()
        self.closed = False
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()
        self.stderr_reader = threading.Thread(target=self._stderr, daemon=True)
        self.stderr_reader.start()

    def _stderr(self):
        # Drain to avoid pipe deadlock. Raw diagnostics may contain private paths;
        # do not forward them to chat or retain credentials in a public log.
        for _ in self.process.stderr: pass

    def _send(self, message):
        with self.lock:
            if self.closed:
                raise Problem("runtime_unavailable")
            self.process.stdin.write(json.dumps(message) + "\n")
            self.process.stdin.flush()

    def request(self, method, params=None, timeout=30):
        with self.lock:
            self.serial += 1
            identifier = self.serial
            answer = queue.Queue(maxsize=1)
            self.pending[identifier] = answer
        try:
            self._send({"id": identifier, "method": method, "params": params or {}})
            try:
                response = answer.get(timeout=timeout)
            except queue.Empty as exc:
                raise Problem("runtime_timeout") from exc
            if "error" in response:
                raise Problem("codex_error")
            return response.get("result", {})
        finally:
            with self.lock: self.pending.pop(identifier, None)

    def notify(self, method, params=None):
        self._send({"method": method, "params": params or {}})

    def respond(self, identifier, result=None, error=None):
        self._send({"id": identifier, **({"error": error} if error else {"result": result})})

    def _read(self):
        try:
            for line in self.process.stdout:
                try: message = json.loads(line)
                except ValueError: continue
                if "method" not in message and "id" in message:
                    with self.lock: answer = self.pending.get(message["id"])
                    if answer:
                        try: answer.put_nowait(message)
                        except queue.Full: pass
                else: self.callback(message)
        finally:
            self.closed = True
            with self.lock:
                for answer in self.pending.values():
                    try: answer.put_nowait({"error": {"message": "Codex process disconnected."}})
                    except queue.Full: pass
            self.callback({"method": "folio/disconnected", "params": {}})

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try: self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill(); self.process.wait()
        self.reader.join(timeout=2)
        self.stderr_reader.join(timeout=2)
        self.process.stdin.close()
        if not self.reader.is_alive(): self.process.stdout.close()
        if not self.stderr_reader.is_alive(): self.process.stderr.close()
