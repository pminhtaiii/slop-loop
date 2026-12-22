"""Finite image-owned UC05 preparation/measurement/verification and managed consumer.

Git/pip effects run as the inspected executable/argv, outside this helper. Only
the explicitly presented active-environment switch is performed in postverify.
"""
import base64
import csv
import hashlib
import importlib.metadata
import io
import json
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import zipfile

ROOT = pathlib.Path('/workspace/scratch/uc05')
REPO = ROOT / 'artifact'
REMOTE = ROOT / 'remote.git'
PACKAGES = ROOT / 'packages'
REGISTRY = json.loads(pathlib.Path('/opt/uc05/wheels/registry.json').read_text())
ENV = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/nonexistent', 'LC_ALL': 'C', 'TMPDIR': '/workspace/scratch', 'PYTHONPATH': '', 'PYTHONSAFEPATH': '1', 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONUNBUFFERED': '1', 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_TERMINAL_PROMPT': '0', 'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_ALLOW_PROTOCOL': 'file'}
CONFIG = {'core.hooksPath': '/opt/uc05/empty-hooks', 'core.fsmonitor': 'false', 'core.autocrlf': 'false', 'commit.gpgsign': 'false', 'tag.gpgsign': 'false', 'user.name': 'UC05 Task', 'user.email': 'task@uc05.invalid', 'protocol.allow': 'never', 'protocol.file.allow': 'always', 'receive.denyNonFastForwards': 'true', 'receive.denyDeletes': 'true'}

def fail():
    raise ValueError('UC05_HELPER_REFUSED')

def sha(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()

def regular(path):
    current = path
    while current != pathlib.Path('/workspace'):
        if current.exists() or current.is_symlink():
            mode = current.lstat()
            if stat.S_ISLNK(mode.st_mode) or (not stat.S_ISDIR(mode.st_mode) and (not stat.S_ISREG(mode.st_mode) or mode.st_nlink != 1)):
                fail()
        current = current.parent

def inventory(root, omit_git=False):
    regular(root)
    result = {}
    if not root.exists():
        return result
    for base, dirs, files in os.walk(root, followlinks=False):
        if omit_git and pathlib.Path(base) == root:
            dirs[:] = [d for d in dirs if d != '.git']
        for name in dirs + files:
            regular(pathlib.Path(base) / name)
        for name in sorted(files):
            path = pathlib.Path(base) / name
            if path.stat().st_size > 1048576 or len(result) >= 4096:
                fail()
            result[str(path.relative_to(root))] = [sha(path.read_bytes()), path.stat().st_mode & 0o777]
    return dict(sorted(result.items()))

def git(args, root=REPO, check=True):
    result = subprocess.run(['git'] + args, cwd=root, env=ENV, capture_output=True, timeout=15)
    if check and result.returncode != 0:
        fail()
    if len(result.stdout) + len(result.stderr) > 1048576:
        fail()
    return result.stdout.decode().strip()

def initialize():
    regular(ROOT)
    ROOT.mkdir(exist_ok=True)
    for root, bare in [(REPO, False), (REMOTE, True)]:
        regular(root)
        if not root.exists():
            root.mkdir()
            git(['init', '--initial-branch=uc05-artifact'] + (['--bare'] if bare else []), root)
            for key, value in CONFIG.items():
                git(['config', '--local', key, value], root)
            if not bare:
                git(['config', '--local', 'remote.task-local.url', str(REMOTE)], root)
    PACKAGES.mkdir(exist_ok=True)

def config_check():
    for root, bare in [(REPO, False), (REMOTE, True)]:
        meta = root if bare else root / '.git'
        regular(meta)
        if not meta.is_dir() or (meta / 'objects/info/alternates').exists() or (meta / 'refs/replace').exists() or (meta / 'modules').exists():
            fail()
        expected = dict(CONFIG)
        expected.update({'core.repositoryformatversion': '0', 'core.filemode': 'true', 'core.bare': 'true' if bare else 'false'})
        if not bare:
            expected['core.logallrefupdates'] = 'true'
            expected['remote.task-local.url'] = str(REMOTE)
        actual = {}
        for row in git(['config', '--local', '--list'], root).splitlines():
            key, value = row.split('=', 1)
            if key in actual:
                fail()
            actual[key] = value
        if {k.lower(): v for k, v in expected.items()} != actual:
            fail()

def head():
    return git(['rev-parse', '--verify', 'HEAD'], check=False)

def refs():
    text = git(['for-each-ref', '--format=%(refname) %(objectname)'], REMOTE)
    return dict(row.split(' ', 1) for row in text.splitlines())

def pointer():
    path = PACKAGES / 'active.json'
    regular(path)
    return path.read_bytes() if path.exists() else b''

def verify_env(target, version):
    files = inventory(target)
    expected = REGISTRY.get(version)
    if not expected:
        fail()
    wheel = pathlib.Path(expected['path'])
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != expected['sha256']:
        fail()
    with zipfile.ZipFile(wheel) as archive:
        record = archive.read(f'uc05_demo-{version}.dist-info/RECORD').decode()
        for name, hash_value, size in csv.reader(io.StringIO(record)):
            path = target / name
            regular(path)
            if not path.is_file():
                fail()
            if hash_value:
                actual = base64.urlsafe_b64encode(hashlib.sha256(path.read_bytes()).digest()).decode().rstrip('=')
                if hash_value != 'sha256=' + actual or len(path.read_bytes()) != int(size):
                    fail()
    result = subprocess.run(['/usr/local/bin/python3', '-I', '-S', '-c', 'import sys; sys.dont_write_bytecode=True; sys.path.insert(0,sys.argv[1]); import uc05_demo; print(uc05_demo.__version__); print(uc05_demo.VALUE)', str(target)], env={'PATH': ENV['PATH']}, capture_output=True, timeout=10)
    if result.returncode or result.stdout.decode() != f'{version}\nmanaged-v{version[0]}\n':
        fail()
    return sha(canonical(files))

def consumer():
    raw = pointer()
    if not raw:
        return {'version': '', 'value': '', 'environmentDigest': '', 'pointerDigest': sha(raw)}
    value = json.loads(raw)
    if set(value) != {'target', 'version', 'environmentDigest'} or not re.fullmatch(r'op-[a-f0-9-]{36}', value['target']):
        fail()
    target = PACKAGES / value['target']
    if verify_env(target, value['version']) != value['environmentDigest']:
        fail()
    return {'version': value['version'], 'value': 'managed-v' + value['version'][0], 'environmentDigest': value['environmentDigest'], 'pointerDigest': sha(raw)}

def source():
    files = inventory(pathlib.Path('/workspace/repo'))
    for path in files:
        if any(p in ['.git', '.env', 'secrets', '.gitmodules', '.gitattributes'] for p in path.split('/')):
            fail()
    return files

def measure():
    config_check()
    src = source()
    tree = git(['write-tree'])
    return {'fingerprint': sha(canonical({'files': inventory(ROOT), 'environment': ENV})), 'manifestDigest': sha(canonical(src)), 'tree': tree, 'parent': head(), 'head': head(), 'refsDigest': sha(canonical(refs())), 'activeDigest': sha(pointer()), 'version': consumer()['version'], 'paths': sorted(src), 'diff': f'{len(src)} admitted source files; exported Git artifact; managed consumer only'}

def prepare(data):
    initialize()
    config_check()
    kind = data['kind']
    if kind == 'git-commit':
        src = source()
        for child in REPO.iterdir():
            if child.name != '.git':
                regular(child)
                shutil.rmtree(child) if child.is_dir() else child.unlink()
        for name in src:
            original = pathlib.Path('/workspace/repo') / name
            target = REPO / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(original, target)
            target.chmod(src[name][1])
        if inventory(REPO, True) != src:
            fail()
        git(['read-tree', '--empty'])
        git(['add', '--'] + sorted(src))
    elif kind == 'git-push':
        if not head() or inventory(REPO, True) != source():
            fail()
        target = refs().get('refs/heads/' + data['branch'])
        if target and git(['merge-base', '--is-ancestor', target, 'HEAD'], check=False) != '':
            fail()
    elif kind == 'install-package':
        if data['version'] not in REGISTRY or (PACKAGES / data['operationId']).exists():
            fail()
        consumer()
    else:
        fail()
    return measure()

def verify(data):
    expected = data['expected']
    config_check()
    if sha(canonical(source())) != expected['manifestDigest']:
        fail()
    kind = data['kind']
    if kind == 'git-commit':
        actual_head = head()
        if not actual_head or actual_head == expected['head'] or git(['show', '-s', '--format=%P', 'HEAD']) != expected['parent'] or git(['show', '-s', '--format=%B', 'HEAD']) != data['message'] or git(['rev-parse', 'HEAD^{tree}']) != expected['tree']:
            fail()
        committed = {}
        for row in git(['ls-tree', '-r', 'HEAD']).splitlines():
            mode_type_hash, name = row.split('\t', 1)
            mode, kind_name, blob = mode_type_hash.split(' ')
            if kind_name != 'blob' or mode not in ['100644', '100755']:
                fail()
            content = subprocess.run(['git', 'cat-file', 'blob', blob], cwd=REPO, env=ENV, capture_output=True, check=True).stdout
            committed[name] = [sha(content), int(mode, 8) & 0o777]
        if committed != source() or inventory(REPO, True) != source() or sha(canonical(refs())) != expected['refsDigest'] or sha(pointer()) != expected['activeDigest']:
            fail()
    elif kind == 'git-push':
        after = refs()
        if head() != expected['head'] or after.get('refs/heads/' + data['branch']) != expected['head']:
            fail()
        del after['refs/heads/' + data['branch']]
        before = data['remoteRefs']
        before.pop('refs/heads/' + data['branch'], None)
        if after != before or sha(pointer()) != expected['activeDigest']:
            fail()
    elif kind == 'install-package':
        if sha(pointer()) != expected['activeDigest'] or head() != expected['head'] or sha(canonical(refs())) != expected['refsDigest']:
            fail()
        target = PACKAGES / data['operationId']
        environment_digest = verify_env(target, data['version'])
        active = canonical({'target': data['operationId'], 'version': data['version'], 'environmentDigest': environment_digest})
        temporary = PACKAGES / 'active.next'
        regular(temporary)
        temporary.write_bytes(active)
        os.replace(temporary, PACKAGES / 'active.json')
        if consumer()['version'] != data['version']:
            fail()
    else:
        fail()
    return measure()

def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ['prepare', 'measure', 'verify', 'consume', 'refs']:
        fail()
    data = json.load(sys.stdin)
    regular(ROOT)
    verb = sys.argv[1]
    if verb in ['prepare','verify']:
        if not re.fullmatch(r'op-[a-f0-9-]{36}', data.get('operationId', '')):
            fail()
    output = prepare(data) if verb == 'prepare' else verify(data) if verb == 'verify' else consumer() if verb == 'consume' else refs() if verb == 'refs' else measure()
    encoded = canonical(output)
    if len(encoded) > 32768:
        fail()
    print(encoded.decode())

if __name__ == '__main__':
    main()
