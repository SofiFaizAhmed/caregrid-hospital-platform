#!/bin/zsh
# Local Mac helper. Keep the secret off the terminal and out of process arguments.
cd "$(dirname "$0")" || exit 1
python3 - <<'PY'
import json
import os
from pathlib import Path
import subprocess
import sys

files = [p for p in Path('/private/tmp').glob('caregrid-private-*/accounts.json')
         if p.parent.stat().st_uid == os.getuid() and p.stat().st_uid == os.getuid()
         and not p.is_symlink() and p.stat().st_mode & 0o077 == 0]
if len(files) != 1:
    sys.exit('Use the dashboard buttons on /login. The optional helper requires one preview started with --password-helper.')
users = json.loads(files[0].read_text())
result = subprocess.run(['osascript', '-e',
    'text returned of (display dialog "Enter a practice username from the local guide. Its temporary password will be copied to your clipboard." default answer "" with title "CareGrid · Local preview")'],
    capture_output=True, text=True)
if result.returncode == 0:
    name = result.stdout.strip()
    if name not in users:
        sys.exit('Unknown practice username. See docs/LOCAL_PORTFOLIO.md.')
    subprocess.run(['pbcopy'], input=users[name], text=True, check=True)
    print('Copied. Paste into the password field, then clear your clipboard.')
PY
