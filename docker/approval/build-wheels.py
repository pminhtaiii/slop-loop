"""Build harmless, deterministic offline assets without executing a build backend."""
import base64
import hashlib
import io
import json
import pathlib
import zipfile

root = pathlib.Path('/opt/uc05/wheels')
root.mkdir(parents=True, exist_ok=True)
registry = {}
for version in ['1.0.0', '2.0.0']:
    info = f'uc05_demo-{version}.dist-info'
    files = {
        'uc05_demo.py': f'__version__ = "{version}"\nVALUE = "managed-v{version[0]}"\n'.encode(),
        f'{info}/METADATA': f'Metadata-Version: 2.1\nName: uc05-demo\nVersion: {version}\n'.encode(),
        f'{info}/WHEEL': b'Wheel-Version: 1.0\nGenerator: uc05-fixed-assets\nRoot-Is-Purelib: true\nTag: py3-none-any\n',
    }
    rows = []
    for name, content in files.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).decode().rstrip('=')
        rows.append(f'{name},sha256={digest},{len(content)}')
    files[f'{info}/RECORD'] = ('\n'.join(rows + [f'{info}/RECORD,,']) + '\n').encode()
    wheel = root / f'uc05_demo-{version}-py3-none-any.whl'
    with zipfile.ZipFile(wheel, 'w', zipfile.ZIP_STORED) as archive:
        for name, content in files.items():
            archive.writestr(zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0)), content)
    registry[version] = {'path': str(wheel), 'sha256': hashlib.sha256(wheel.read_bytes()).hexdigest()}
(root / 'registry.json').write_text(json.dumps(registry, sort_keys=True))
