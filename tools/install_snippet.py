#!/usr/bin/env python3
"""The only way to install or upgrade tools/ozon.js in the browser.

  python3 tools/install_snippet.py          -> prints a javascript_tool snippet: stores the code
                                               (full-line // comments stripped) in localStorage.ozx,
                                               evals it unconditionally and reports version + length.
  python3 tools/install_snippet.py --check  -> prints a short snippet that compares the browser copy
                                               with this file by VERSION and length.
"""
import json, os, re, sys

src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ozon.js'), encoding='utf-8').read()
code = '\n'.join(l for l in src.splitlines() if not l.lstrip().startswith('//')) + '\n'
version = re.search(r"VERSION = '([^']+)'", code).group(1)
length = len(code.encode('utf-16-le')) // 2  # JS string length (UTF-16 code units)
check = (f"(() => {{ const s = localStorage.ozx || ''; if (s) eval(s); "
         f"return {{ ok: s.length === {length} && window.ozx && ozx.VERSION === '{version}', "
         f"have: window.ozx && ozx.VERSION, haveLen: s.length, want: '{version}', wantLen: {length} }}; }})()")
if '--check' in sys.argv:
    print(check)
else:
    print('localStorage.ozx = ' + json.dumps(code) + ';\n' + check)
