#!/usr/bin/env python3
"""Runs inside a real iTerm pane: a normal shell, with the script's keys typed at human speed.

  type.py <race folder> <without|with> <title> <shell label>

It waits for <race folder>/go, so that two panes start together. Your own keyboard works too.
The pane's title and badge show the time since the prompt was sent. It stops when Claude has been quiet for 25 seconds.
"""
import base64, fcntl, json, os, pty, random, re, select, signal, struct, sys, tempfile, termios, time, tty

race, side, title, label = sys.argv[1:5]
here = os.path.dirname(os.path.abspath(__file__))
prompt = open(f"{race}/prompt.txt").read().strip()
random.seed(7)  # the same rhythm in both panes
dots = tempfile.mkdtemp()
with open(f"{dots}/.zshrc", "w") as rc:  # `claude` is Claude Code with the limits that both sides share
    rc.write(f"PS1='%F{{blue}}{label}%f %# '\nunsetopt PROMPT_SP\nclaude() {{ RACE_DIR='{race}' '{here}/../race/race.sh' _agent {side}; }}\n")

pid, fd = pty.fork()
if pid == 0:
    os.chdir(f"{race}/{side}/app")
    env = {k: os.environ[k] for k in ("HOME", "USER", "PATH")} | {"ZDOTDIR": dots, "TERM": "xterm-256color", "LANG": "en_US.UTF-8", "SHELL": "/bin/zsh"}
    os.execve("/bin/zsh", ["zsh", "-i"], env)

def resize(*_): fcntl.ioctl(fd, termios.TIOCSWINSZ, fcntl.ioctl(1, termios.TIOCGWINSZ, b"\0" * 8))
resize(); signal.signal(signal.SIGWINCH, resize)
old = termios.tcgetattr(0); tty.setraw(0)
sent = end = None
last = shown = time.time()

def name(text):  # the pane's title, and the big clock (an iTerm badge)
    badge = base64.b64encode(text[len(title):].strip().encode()).decode()
    os.write(1, f"\x1b]0;{text}\x07\x1b]1337;SetBadgeFormat={badge}\x07".encode())
def clock():
    s = int((end or time.time()) - sent) if sent else 0
    return f"{title}   {s // 60}:{s % 60:02d}{'   done' if end else ''}"

def pump(seconds):
    global last, shown, end
    until = time.time() + seconds
    while (now := time.time()) < until:
        for ready in select.select([fd, 0], [], [], min(0.05, until - now))[0]:
            data = os.read(ready, 1 << 16)
            if ready == 0: os.write(fd, data); continue
            data = re.sub(rb"\x1b\][012];[^\x07\x1b]*(\x07|\x1b\\)", b"", data)  # the title is ours
            os.write(1, data); last = time.time()
        if sent and not end and time.time() - last > 25: end = last
        if time.time() - shown > 0.2: name(clock()); shown = time.time()

def type_(text):
    before = ""
    for char in text:
        os.write(fd, char.encode())
        d = random.lognormvariate(-2.95, 0.38)
        if before == " ": d += random.uniform(0.01, 0.07)
        if before in ",.": d += random.uniform(0.12, 0.35)
        if not char.isalnum() and char != " ": d += random.uniform(0.03, 0.09)
        pump(min(d, 0.5)); before = char

try:
    while not os.path.exists(f"{race}/go"): pump(0.05)
    pump(1.5)
    type_("claude" if side == "without" else "claude --mcp-config bugfork.json"); pump(0.7); os.write(fd, b"\r")
    while time.time() < os.path.getmtime(f"{race}/go") + 14: pump(0.05)  # the prompt starts at the same moment on both sides
    type_(prompt); pump(1.4)
    if not os.environ.get("DRY"): os.write(fd, b"\r"); sent = last = time.time()
    while not end: pump(1)
    json.dump({"seconds": round(end - sent, 1)}, open(f"{race}/{side}.time", "w"))
    while True: pump(1)
except (OSError, KeyboardInterrupt): pass
finally: termios.tcsetattr(0, termios.TCSADRAIN, old)
