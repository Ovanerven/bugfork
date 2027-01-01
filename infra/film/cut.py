#!/usr/bin/env python3
"""cut.py <take.mp4> <out.mp4> <start-end@speed> ... [hold=seconds]   cuts a take to 1920x1080 and puts the speed on screen where it is not 1x"""
import os, subprocess, sys, tempfile
take, out, *parts = sys.argv[1:]
hold = next((float(p[5:]) for p in parts if p.startswith("hold=")), 0)
parts = [p for p in parts if not p.startswith("hold=")]
chrome = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
tmp = tempfile.mkdtemp(); files = []; total = 0
def label(speed):
    page, png = f"{tmp}/{speed}.html", f"{tmp}/{speed}.png"
    open(page, "w").write(f"<body style='margin:0;display:grid;place-items:center;height:100vh'><b style='font:600 30px Helvetica Neue;background:#e4edff;color:#06112a;border-radius:99px;padding:13px 30px'>Sped up {speed}x</b>")
    subprocess.run([chrome, "--headless=new", "--disable-gpu", "--default-background-color=00000000", "--window-size=400,200", f"--screenshot={png}", f"file://{page}"], check=True, capture_output=True)
    return png
jobs = []
for i, part in enumerate(parts):
    span, speed = part.split("@"); start, end = map(float, span.split("-")); file = f"{tmp}/{i}.mp4"; files.append(file)
    last = i == len(parts) - 1
    length = (end - start) / float(speed) + (hold if last else 0)
    chain = f"[0:v]setpts=(PTS-STARTPTS)/{speed},scale=1920:1080:flags=lanczos,fps=30" + (f",tpad=stop_mode=clone:stop_duration={hold}" if last and hold else "")
    inputs = ["-ss", str(start), "-t", str(end - start), "-i", take]
    if float(speed) != 1: inputs += ["-i", label(speed)]; chain += "[v];[v][1:v]overlay=(W-w)/2:H-h+30"
    jobs.append(subprocess.Popen(["ffmpeg", "-loglevel", "error", "-y", *inputs, "-filter_complex", chain, "-an", "-t", f"{length:.3f}", "-c:v", "h264_videotoolbox", "-b:v", "12M", "-pix_fmt", "yuv420p", file]))
    print(f"{total:6.1f}  {part}"); total += length
assert not any([job.wait() for job in jobs])
open(f"{tmp}/list", "w").write("".join(f"file '{f}'\n" for f in files))
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", f"{tmp}/list", "-c", "copy", "-movflags", "+faststart", out], check=True)
print(f"{total:6.1f}  end")
