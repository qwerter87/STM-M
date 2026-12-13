
#!/usr/bin/env python3
"""Background PTY bridge for STM-M.

Run with:
  python3 stm_pty.py --daemon

The process owns one STM TUI session and exposes a private Unix socket.
Python dependencies are vendored in ./vendor (pyte and wcwidth).
"""

from __future__ import annotations

import argparse
import codecs
import errno
import fcntl
import json
import os
import pty
import re
import select
import signal
import socket
import struct
import sys
import termios
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENDOR = HERE / "vendor"

if VENDOR.is_dir():
    sys.path.insert(0, str(VENDOR))

try:
    import pyte
except ImportError as exc:
    raise SystemExit(
        "Missing vendored pyte dependency. Expected tools/vendor/pyte."
    ) from exc


DEFAULT_STM = "/home/reone/.local/bin/stm"
DEFAULT_ROWS = 52
DEFAULT_COLS = 213

HANDOFF_TIMEOUT = 180.0
NAVIGATION_TIMEOUT = 60.0
NAVIGATION_STEP_DELAY = 0.35
SEARCH_RESULT_DELAY = 1.2

MAX_REQUEST_BYTES = 16 * 1024

KEYS = {
    "UP": b"\x1b[A",
    "DOWN": b"\x1b[B",
    "LEFT": b"\x1b[D",
    "RIGHT": b"\x1b[C",
    "SPACE": b" ",
    "ESC": b"\x1b",
    "D": b"D",
    "A": b"A",
}

DEPOT_PATTERN = re.compile(
    r"^\s*(?P<cursor>▶\s*)?"
    r"(?P<state>\[✓\]|\[ \]|\[🔒\])"
    r"\s+(?P<id>\d+)\s+(?P<label>.*?)"
    r"\s+(?P<size>\d+(?:\.\d+)?\s*(?:B|KiB|MiB|GiB|TiB)|-)\s*$"
)

# A search-result row has an AppID followed by a nonempty game name.
# The selected row normally starts with the ▶ cursor marker.
SEARCH_RESULT_PATTERN = re.compile(
    r"^\s*(?P<cursor>▶\s*)?"
    r"(?P<appid>\d{4,})\s+"
    r"(?P<name>\S.*?)\s*$"
)


class Bridge:
    def __init__(self, args: argparse.Namespace):
        self.args = args

        self.master: int | None = None
        self.child_pid: int | None = None
        self.server: socket.socket | None = None

        self.running = True

        self.pending_handoff: dict | None = None
        self.pending_navigation: dict | None = None

        self.log = None
        self.raw_log = None

        self.screen = pyte.Screen(args.cols, args.rows)
        self.stream = pyte.Stream(self.screen)
        self.decoder = codecs.getincrementaldecoder("utf-8")("replace")

    # ------------------------------------------------------------------
    # Logging and terminal setup
    # ------------------------------------------------------------------

    def log_message(self, message: str) -> None:
        line = f"[STM-PTY] {message}\n"

        try:
            if self.log:
                self.log.write(line.encode("utf-8", errors="replace"))
                self.log.flush()
        except OSError:
            pass

    @staticmethod
    def set_winsize(fd: int, rows: int, cols: int) -> None:
        fcntl.ioctl(
            fd,
            termios.TIOCSWINSZ,
            struct.pack("HHHH", rows, cols, 0, 0),
        )

    def handle_resize(self, _signum=None, _frame=None) -> None:
        if self.master is None or self.child_pid is None:
            return

        try:
            self.set_winsize(
                self.master,
                self.args.rows,
                self.args.cols,
            )
            os.kill(self.child_pid, signal.SIGWINCH)
        except (OSError, ProcessLookupError):
            pass

    def stop(self, _signum=None, _frame=None) -> None:
        self.running = False

    # ------------------------------------------------------------------
    # Socket and STM startup
    # ------------------------------------------------------------------

    def start_server(self) -> None:
        path = Path(self.args.socket)
        path.parent.mkdir(parents=True, exist_ok=True)

        if path.exists():
            probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            probe.settimeout(0.25)

            try:
                probe.connect(str(path))
                probe.sendall(b'{"action":"state"}\n')
                response = probe.recv(1024)

                if response:
                    raise RuntimeError(
                        f"STM-M bridge is already running at {path}"
                    )

            except (
                ConnectionRefusedError,
                FileNotFoundError,
                socket.timeout,
            ):
                pass
            finally:
                probe.close()

            try:
                path.unlink()
            except FileNotFoundError:
                pass

        self.server = socket.socket(
            socket.AF_UNIX,
            socket.SOCK_STREAM,
        )

        self.server.bind(str(path))
        os.chmod(path, 0o600)
        self.server.listen(8)
        self.server.setblocking(False)

    def start_stm(self) -> None:
        pid, master = pty.fork()

        if pid == 0:
            try:
                self.set_winsize(
                    0,
                    self.args.rows,
                    self.args.cols,
                )

                env = os.environ.copy()
                env["TERM"] = "xterm-256color"
                env["COLORTERM"] = "truecolor"
                env.setdefault("NO_COLOR", "0")

                os.execvpe(
                    self.args.stm,
                    [self.args.stm, "tui"],
                    env,
                )

            except BaseException as exc:
                os.write(
                    2,
                    f"STM-M could not start STM: {exc}\n".encode(),
                )
                os._exit(127)

        self.child_pid = pid
        self.master = master

        self.set_winsize(
            master,
            self.args.rows,
            self.args.cols,
        )

        try:
            os.kill(pid, signal.SIGWINCH)
        except ProcessLookupError:
            pass

    # ------------------------------------------------------------------
    # Screen parsing
    # ------------------------------------------------------------------

    @staticmethod
    def clean_line(line: str) -> str:
        return line.strip().strip("│").strip()

    def screen_text(self) -> str:
        return "\n".join(self.screen.display)

    def find_search_results(self) -> list[dict]:
        results = []

        for line in self.screen.display:
            cleaned = self.clean_line(line)
            match = SEARCH_RESULT_PATTERN.match(cleaned)

            if not match:
                continue

            name = match.group("name").strip()

            # Ignore empty rows and the search input itself.
            if not name:
                continue

            results.append({
                "appid": int(match.group("appid")),
                "name": name,
                "selected": bool(match.group("cursor")),
            })

        return results

    def find_search_result(self, appid: int) -> dict | None:
        results = self.find_search_results()

        matches = [
            result
            for result in results
            if result["appid"] == appid
        ]

        if not matches:
            return None

        # Prefer the currently selected result.
        for result in matches:
            if result["selected"]:
                return result

        # A numeric AppID search should normally return one exact result.
        if len(matches) == 1:
            return matches[0]

        return None

    def screen_state(self) -> dict:
        if self.master is None:
            return {
                "ok": False,
                "error": "STM PTY is not running",
            }

        lines = list(self.screen.display)
        full_text = "\n".join(lines)

        appid = None
        game = None
        category = None

        depots = []
        status_lines = []

        for line in lines:
            if appid is None:
                match = re.search(r"AppID:\s*(\d+)", line)

                if match:
                    appid = int(match.group(1))

            if game is None:
                match = re.search(r"✦\s*(.*?)\s*$", line)

                if match:
                    game = (
                        match.group(1)
                        .strip()
                        .rstrip("│")
                        .strip()
                    )

            if (
                "Added to Steam Library" in line
                or re.search(r"\bError:", line)
                or "depot(s) missing key/manifest" in line
            ):
                status_lines.append(line.strip())

            cleaned = self.clean_line(line)

            if "Base Content" in cleaned:
                category = "base"
                continue

            if "DLC Content" in cleaned:
                category = "dlc"
                continue

            if "Shared / Runtime" in cleaned:
                category = "shared"
                continue

            match = DEPOT_PATTERN.match(cleaned)

            if not match:
                continue

            state = match.group("state")

            depots.append({
                "id": int(match.group("id")),
                "name": match.group("label").strip(),
                "size": match.group("size").strip(),
                "category": category or "unknown",
                "selected": state == "[✓]",
                "shared": state == "[🔒]",
                "selectable": state != "[🔒]",
                "cursor": bool(match.group("cursor")),
            })

        loading = "Loading..." in full_text

        # --------------------------------------------------------------
        # Distinguish the actual STM Library from Search / Add results.
        #
        # Both screens contain numeric AppID rows, so numeric rows alone
        # must NEVER be used to identify the Search / Add screen.
        # --------------------------------------------------------------

        library_screen = bool(
            re.search(
                r"Unlocked Content\s*\(\s*\d+\s+items?\s*\)",
                full_text,
                re.IGNORECASE,
            )
        )

        all_results = self.find_search_results()

        search_screen = (
            "Search / Add" in full_text
            or "Search Results" in full_text
            or "Edit Query" in full_text
        )

        # A Library can contain many numeric AppID rows.
        # Do not expose those rows as search results.
        if library_screen:
            search_results = []
        elif search_screen:
            search_results = all_results
        else:
            search_results = []

        # --------------------------------------------------------------
        # Determine the active STM view.
        # The order matters: Library detection must precede row parsing.
        # --------------------------------------------------------------

        if "Depot Selection" in full_text:
            view = "depots"

        elif (
            "Unlock in Library Only" in full_text
            and appid is not None
        ):
            view = "details"

        elif library_screen:
            view = "library"

        elif search_screen:
            view = "results"

        elif loading:
            view = "loading"

        else:
            view = "other"

        search_error = None

        for line in lines:
            cleaned = self.clean_line(line)

            if (
                "Search error:" in cleaned
                or "app details request failed" in cleaned.lower()
                or "app details not found or unreleased" in cleaned.lower()
            ):
                search_error = cleaned
                break

        return {
            "ok": True,
            "appid": appid,
            "game": game,
            "view": view,
            "loading": loading,
            "status": status_lines,
            "depots": depots,
            "depot_count": len(depots),
            "selected_count": sum(
                1 for depot in depots if depot["selected"]
            ),
            "search_results": search_results,
            "search_error": search_error,
            "terminal": {
                "rows": self.args.rows,
                "cols": self.args.cols,
            },
        }

    # ------------------------------------------------------------------
    # Socket responses
    # ------------------------------------------------------------------

    @staticmethod
    def respond(conn: socket.socket, response: dict) -> None:
        try:
            conn.sendall(
                (
                    json.dumps(response, ensure_ascii=False) + "\n"
                ).encode("utf-8")
            )
        except OSError:
            pass

        try:
            conn.close()
        except OSError:
            pass

    # ------------------------------------------------------------------
    # PTY input
    # ------------------------------------------------------------------

    def send_navigation_bytes(self, data: bytes) -> bool:
        if self.master is None:
            return False

        try:
            os.write(self.master, data)
            return True

        except OSError as exc:
            self.log_message(
                f"Navigation input failed: {exc}"
            )
            return False

    # ------------------------------------------------------------------
    # Navigation: Library -> Search -> Details -> Depots
    # ------------------------------------------------------------------

    def start_navigation(
        self,
        conn: socket.socket,
        request: dict,
    ) -> None:
        appid = request.get("appid")

        if (
            not isinstance(appid, int)
            or isinstance(appid, bool)
            or appid <= 0
            or appid > 2_147_483_647
        ):
            self.respond(conn, {
                "ok": False,
                "error": "A valid numeric AppID is required",
            })
            return

        if self.pending_navigation is not None:
            self.respond(conn, {
                "ok": False,
                "error": "Another navigation is already running",
            })
            return

        if self.pending_handoff is not None:
            self.respond(conn, {
                "ok": False,
                "error": "A handoff is already running",
            })
            return

        state = self.screen_state()

        if not state.get("ok") or state.get("loading"):
            self.respond(conn, {
                "ok": False,
                "error": "STM is not ready for navigation",
                "screen": state,
            })
            return

        if state.get("view") != "library":
            self.respond(conn, {
                "ok": False,
                "error": "Navigation must start from the STM Library screen",
                "current_view": state.get("view"),
                "current_appid": state.get("appid"),
                "current_game": state.get("game"),
            })
            return

        if not self.send_navigation_bytes(b"2"):
            self.respond(conn, {
                "ok": False,
                "error": "Could not open STM Search / Add",
            })
            return

        now = time.monotonic()

        self.pending_navigation = {
            "conn": conn,
            "appid": appid,
            "phase": "clear_search",
            "started": now,
            "next_at": now + NAVIGATION_STEP_DELAY,
            "last_log_phase": None,
        }

        self.log_message(
            f"Opening STM search for AppID {appid}"
        )

    def check_navigation(self) -> None:
        pending = self.pending_navigation

        if pending is None:
            return

        now = time.monotonic()
        appid = pending["appid"]
        phase = pending["phase"]

        state = self.screen_state()
        full_text = self.screen_text()

        def fail(message: str) -> None:
            self.pending_navigation = None

            excerpt = full_text[-1200:]

            self.respond(pending["conn"], {
                "ok": False,
                "completed": True,
                "error": message,
                "appid": appid,
                "phase": phase,
                "screen": self.screen_state(),
                "screen_excerpt": excerpt,
            })

            self.log_message(
                f"Navigation failed for {appid} "
                f"during {phase}: {message}"
            )

        if now - pending["started"] >= NAVIGATION_TIMEOUT:
            fail("Timed out while navigating STM")
            return

        if not state.get("ok"):
            fail("Could not read STM screen")
            return

        # STM may briefly show a loading indicator alongside the result.
        # Never submit the result until loading has finished.
        if state.get("loading"):
            return

        if now < pending["next_at"]:
            return

        # Log each phase once to make failures easier to diagnose.
        if pending.get("last_log_phase") != phase:
            self.log_message(
                f"Navigation phase for {appid}: {phase}"
            )
            pending["last_log_phase"] = phase

        # --------------------------------------------------------------
        # Search input is automatically focused after pressing 2.
        # Escape clears the retained query and unfocuses the input.
        # --------------------------------------------------------------

        if phase == "clear_search":
            if not self.send_navigation_bytes(b"\x1b"):
                fail("Could not clear the previous search query")
                return

            pending["phase"] = "focus_search"
            pending["next_at"] = now + NAVIGATION_STEP_DELAY
            return

        # Slash focuses the search input again.
        if phase == "focus_search":
            if not self.send_navigation_bytes(b"/"):
                fail("Could not focus the search input")
                return

            pending["phase"] = "enter_search"
            pending["next_at"] = now + NAVIGATION_STEP_DELAY
            return

        # Enter the numeric AppID.
        if phase == "enter_search":
            if not self.send_navigation_bytes(
                str(appid).encode("ascii")
            ):
                fail("Could not enter the AppID")
                return

            pending["phase"] = "submit_search"
            pending["next_at"] = now + NAVIGATION_STEP_DELAY
            return

        # Submit the search exactly once.
        if phase == "submit_search":
            if not self.send_navigation_bytes(b"\r"):
                fail("Could not submit the STM search")
                return

            pending["phase"] = "wait_result"
            pending["next_at"] = now + SEARCH_RESULT_DELAY
            return

        # Wait for the exact AppID result.
        if phase == "wait_result":
            if state.get("search_error"):
                fail(
                    "STM search failed: "
                    + str(state["search_error"])
                )
                return

            result = self.find_search_result(appid)

            if result is None:
                return

            self.log_message(
                f"Found search result {appid}: {result['name']}"
            )

            if not self.send_navigation_bytes(b"\r"):
                fail("Could not open the matching search result")
                return

            pending["phase"] = "wait_details"
            pending["next_at"] = now + NAVIGATION_STEP_DELAY
            return

        # Confirm details screen and exact AppID before opening depots.
        if phase == "wait_details":
            if state.get("view") != "details":
                return

            if state.get("appid") != appid:
                fail("STM opened a different AppID")
                return

            if not self.send_navigation_bytes(b"D"):
                fail("Could not open the depot selector")
                return

            pending["phase"] = "wait_depots"
            pending["next_at"] = now + NAVIGATION_STEP_DELAY
            return

        # Confirm depot selector belongs to the requested game.
        if phase == "wait_depots":
            if state.get("view") != "depots":
                return

            if state.get("appid") != appid:
                fail("Depot selector AppID does not match")
                return

            self.pending_navigation = None

            self.respond(pending["conn"], {
                "ok": True,
                "completed": True,
                "appid": appid,
                "screen": state,
            })

            self.log_message(
                f"Depot selector opened for AppID {appid}"
            )

    # ------------------------------------------------------------------
    # Handoff
    # ------------------------------------------------------------------

    def start_handoff(
        self,
        conn: socket.socket,
        request: dict,
    ) -> None:
        if self.pending_handoff is not None:
            self.respond(conn, {
                "ok": False,
                "error": "Another handoff is already running",
            })
            return

        expected_appid = request.get("appid")

        if (
            not isinstance(expected_appid, int)
            or isinstance(expected_appid, bool)
            or expected_appid <= 0
        ):
            self.respond(conn, {
                "ok": False,
                "error": "A valid numeric appid is required",
            })
            return

        state = self.screen_state()

        if not state.get("ok"):
            self.respond(conn, {
                "ok": False,
                "error": "Could not read STM screen",
                "details": state.get("error"),
            })
            return

        if state.get("view") != "details":
            self.respond(conn, {
                "ok": False,
                "error": "STM is not on the game details screen",
                "current_view": state.get("view"),
            })
            return

        if state.get("loading"):
            self.respond(conn, {
                "ok": False,
                "error": "STM is already loading",
            })
            return

        if state.get("appid") != expected_appid:
            self.respond(conn, {
                "ok": False,
                "error": (
                    "The current STM AppID does not match "
                    "the requested AppID"
                ),
                "expected_appid": expected_appid,
                "current_appid": state.get("appid"),
            })
            return

        # This is deliberately the only place that sends lowercase "a".
        # It is only allowed after validating the exact details screen.
        if not self.send_navigation_bytes(b"a"):
            self.respond(conn, {
                "ok": False,
                "error": "Could not send STM handoff shortcut",
            })
            return

        self.pending_handoff = {
            "conn": conn,
            "appid": expected_appid,
            "started": time.monotonic(),
            "baseline_status": state.get("status", []),
        }

        self.log_message(
            f"Started library-only handoff for AppID {expected_appid}"
        )

    def check_handoff(self) -> None:
        pending = self.pending_handoff

        if pending is None:
            return

        state = self.screen_state()

        if not state.get("ok"):
            return

        current_status = state.get("status", [])
        new_status = current_status != pending["baseline_status"]

        success = (
            new_status
            and state.get("appid") is None
            and any(
                "Added to Steam Library" in line
                for line in current_status
            )
        )

        failure = (
            new_status
            and any(
                re.search(r"\bError:", line)
                for line in current_status
            )
        )

        if success or failure:
            self.pending_handoff = None

            self.respond(pending["conn"], {
                "ok": True,
                "completed": True,
                "success": success,
                "appid": pending["appid"],
                "status": current_status,
                "screen": state,
            })

            self.log_message(
                f"Handoff completed for {pending['appid']}: "
                f"{'success' if success else 'failure'}"
            )
            return

        if time.monotonic() - pending["started"] >= HANDOFF_TIMEOUT:
            self.pending_handoff = None

            self.respond(pending["conn"], {
                "ok": False,
                "completed": False,
                "error": "Timed out waiting for STM handoff result",
                "appid": pending["appid"],
                "last_screen": state,
            })

            self.log_message(
                f"Handoff timed out for {pending['appid']}"
            )

    # ------------------------------------------------------------------
    # Request handling
    # ------------------------------------------------------------------

    def handle_request(
        self,
        conn: socket.socket,
        request: object,
    ) -> None:
        if not isinstance(request, dict):
            self.respond(conn, {
                "ok": False,
                "error": "Request must be a JSON object",
            })
            return

        action = request.get("action")

        if action == "state":
            self.respond(conn, self.screen_state())
            return

        if action == "open_game":
            self.start_navigation(conn, request)
            return

        if action == "key":
            if self.pending_navigation is not None:
                self.respond(conn, {
                    "ok": False,
                    "error": "STM navigation is in progress",
                })
                return

            if self.pending_handoff is not None:
                self.respond(conn, {
                    "ok": False,
                    "error": "STM handoff is in progress",
                })
                return

            key = request.get("key")

            if key not in KEYS:
                self.respond(conn, {
                    "ok": False,
                    "error": "Unsupported key",
                    "allowed": list(KEYS.keys()),
                })
                return

            if self.master is None:
                self.respond(conn, {
                    "ok": False,
                    "error": "STM PTY is not running",
                })
                return

            if not self.send_navigation_bytes(KEYS[key]):
                self.respond(conn, {
                    "ok": False,
                    "error": "Could not send key to STM",
                })
                return

            self.respond(conn, {
                "ok": True,
                "sent": key,
            })
            return

        if action == "handoff":
            if self.pending_navigation is not None:
                self.respond(conn, {
                    "ok": False,
                    "error": "STM navigation is still in progress",
                })
                return

            self.start_handoff(conn, request)
            return

        if action == "shutdown":
            self.respond(conn, {
                "ok": True,
                "stopping": True,
            })

            self.running = False
            return

        self.respond(conn, {
            "ok": False,
            "error": "Unknown action",
        })

    def handle_client(self, conn: socket.socket) -> None:
        try:
            conn.settimeout(1.0)

            data = bytearray()

            while (
                b"\n" not in data
                and len(data) <= MAX_REQUEST_BYTES
            ):
                chunk = conn.recv(4096)

                if not chunk:
                    break

                data.extend(chunk)

            if len(data) > MAX_REQUEST_BYTES:
                self.respond(conn, {
                    "ok": False,
                    "error": "Request too large",
                })
                return

            if not data:
                conn.close()
                return

            line = bytes(data).split(b"\n", 1)[0]
            request = json.loads(line.decode("utf-8"))

            self.handle_request(conn, request)

        except Exception as exc:
            self.respond(conn, {
                "ok": False,
                "error": str(exc),
            })

    # ------------------------------------------------------------------
    # Main event loop and cleanup
    # ------------------------------------------------------------------

    def run(self) -> int:
        self.args.log.parent.mkdir(
            parents=True,
            exist_ok=True,
        )

        self.log = open(
            self.args.log,
            "ab",
            buffering=0,
        )

        raw_log_path = self.args.log.with_suffix(
            self.args.log.suffix + ".raw"
        )

        self.raw_log = open(
            raw_log_path,
            "wb",
            buffering=0,
        )

        self.log_message(
            f"Starting STM TUI; executable={self.args.stm}; "
            f"terminal={self.args.cols}x{self.args.rows}"
        )

        self.start_server()
        self.start_stm()

        signal.signal(signal.SIGTERM, self.stop)
        signal.signal(signal.SIGINT, self.stop)
        signal.signal(signal.SIGWINCH, self.handle_resize)

        self.log_message(
            f"Ready; pid={os.getpid()}; "
            f"child_pid={self.child_pid}; "
            f"socket={self.args.socket}"
        )

        try:
            while self.running:
                if self.master is None or self.server is None:
                    break

                readable, _, _ = select.select(
                    [self.master, self.server],
                    [],
                    [],
                    0.1,
                )

                if self.master in readable:
                    try:
                        data = os.read(
                            self.master,
                            65536,
                        )

                    except OSError as exc:
                        if exc.errno == errno.EIO:
                            self.log_message(
                                "STM PTY closed"
                            )
                            break
                        raise

                    if not data:
                        self.log_message(
                            "STM PTY returned EOF"
                        )
                        break

                    if self.raw_log:
                        self.raw_log.write(data)

                    decoded = self.decoder.decode(data)

                    if decoded:
                        self.stream.feed(decoded)

                if self.server in readable:
                    conn, _ = self.server.accept()
                    self.handle_client(conn)

                self.check_navigation()
                self.check_handoff()

                if self.child_pid is not None:
                    result, _ = os.waitpid(
                        self.child_pid,
                        os.WNOHANG,
                    )

                    if result == self.child_pid:
                        self.log_message(
                            "STM TUI process exited"
                        )
                        self.child_pid = None
                        break

        except Exception as exc:
            self.log_message(
                f"Bridge event loop error: {exc}"
            )
            raise

        finally:
            self.running = False

            if self.pending_navigation is not None:
                self.respond(
                    self.pending_navigation["conn"],
                    {
                        "ok": False,
                        "error": "PTY session ended during navigation",
                    },
                )
                self.pending_navigation = None

            if self.pending_handoff is not None:
                self.respond(
                    self.pending_handoff["conn"],
                    {
                        "ok": False,
                        "error": "PTY session ended before handoff completed",
                    },
                )
                self.pending_handoff = None

            if self.child_pid is not None:
                try:
                    os.kill(
                        self.child_pid,
                        signal.SIGTERM,
                    )
                except ProcessLookupError:
                    pass

                try:
                    os.waitpid(
                        self.child_pid,
                        0,
                    )
                except ChildProcessError:
                    pass

                self.child_pid = None

            if self.server is not None:
                self.server.close()
                self.server = None

            try:
                Path(self.args.socket).unlink()
            except FileNotFoundError:
                pass

            if self.master is not None:
                try:
                    os.close(self.master)
                except OSError:
                    pass

                self.master = None

            self.log_message("Bridge stopped")

            if self.raw_log:
                self.raw_log.close()
                self.raw_log = None

            if self.log:
                self.log.close()
                self.log = None

        return 0


# ----------------------------------------------------------------------
# CLI
# ----------------------------------------------------------------------

def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="STM-M background PTY bridge"
    )

    parser.add_argument(
        "--daemon",
        action="store_true",
        help="run the bridge in background-service mode",
    )

    parser.add_argument(
        "--stm",
        default=os.environ.get(
            "STM_M_STM",
            DEFAULT_STM,
        ),
    )

    parser.add_argument(
        "--socket",
        default=os.environ.get(
            "STM_M_SOCKET",
            f"/tmp/stm-m-{os.getuid()}.sock",
        ),
    )

    parser.add_argument(
        "--log",
        type=Path,
        default=Path(os.environ.get(
            "STM_M_LOG",
            str(Path.home() / ".cache/stm-m/stm-pty.log"),
        )),
    )

    parser.add_argument(
        "--rows",
        type=int,
        default=int(os.environ.get(
            "STM_M_ROWS",
            DEFAULT_ROWS,
        )),
    )

    parser.add_argument(
        "--cols",
        type=int,
        default=int(os.environ.get(
            "STM_M_COLS",
            DEFAULT_COLS,
        )),
    )

    args = parser.parse_args()
    args.log = args.log.expanduser().resolve()

    if args.rows < 10 or args.cols < 40:
        parser.error(
            "terminal dimensions must be at least 10 rows by 40 columns"
        )

    if (
        not os.path.isfile(args.stm)
        or not os.access(args.stm, os.X_OK)
    ):
        parser.error(
            f"STM executable is missing or not executable: {args.stm}"
        )

    return args


def main() -> int:
    args = parse_args()

    if not args.daemon:
        print(
            "Run this helper with --daemon "
            "(the Millennium backend manages its lifecycle)."
        )
        return 2

    try:
        return Bridge(args).run()

    except Exception as exc:
        print(
            f"STM-M PTY bridge failed: {exc}",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
