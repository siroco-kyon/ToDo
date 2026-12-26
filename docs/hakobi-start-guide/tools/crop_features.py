"""Publish direct Electron captures, including the six full tour screens."""
import json
import shutil
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = root / '.build/feature-captures'
assets = root / 'assets'
info = json.loads((source / 'capture-info.json').read_text(encoding='utf-8'))
personal = json.loads((source / 'personal-capture-info.json').read_text(encoding='utf-8'))
info['personal'] = ['personal-gantt-focus', 'personal-launcher']
info['personalDate'] = personal['date']
info['personalViewport'] = personal['size']
info['launcherViewport'] = personal['launcherSize']
info['regions']['personal-gantt-focus'] = [0, 0, 1440, 320]
names = info['team'] + info['personal']
names.extend(['source-' + name for name in info['team'] if name.startswith('tour-')])
for name in names:
    if not (source / (name + '.png')).is_file():
        raise FileNotFoundError(name)
for name in names:
    shutil.copyfile(source / (name + '.png'), assets / (name + '.png'))
(assets / 'capture-info.json').write_text(json.dumps(info, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
