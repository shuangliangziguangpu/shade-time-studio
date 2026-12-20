"""Run seven keyless suites, or add the eighth with --v24. Never overwrite archived runs."""
from datetime import datetime, timezone
import hashlib
from importlib.metadata import version
import json
import os
from pathlib import Path
import platform
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

CHANNELS = ('msedge', 'chromium')
SINGLE = ('m15', 'm2c', 'm2d', 'm2_replay')
DUAL = ('edit', 'insights', 'prepare')  # These scripts loop over both channels themselves.
RUNNER = Path('scripts') / Path(__file__).name


def utc():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def child(suite):
    # Observe the real return value, including fallback, without changing launch options.
    sys.path.insert(0, str(Path.cwd() / 'test'))
    import browser_support
    assert Path(browser_support.__file__).resolve().parent == Path.cwd() / 'test'
    launch = browser_support.launch_browser

    def measured(pw, channel=None):
        requested = channel or os.environ['BROWSER_CHANNEL']
        start = time.monotonic()
        print('@start', requested, utc(), flush=True)
        browser, actual = launch(pw, channel)
        print('@browser', requested, actual, browser.version, flush=True)
        browser.on('disconnected', lambda _: print('@end', requested, utc(),
                                                  round((time.monotonic() - start) * 1000), flush=True))
        return browser, actual

    browser_support.launch_browser = measured
    sys.argv = [f'test/browser_{suite}.py']
    if suite in ('m15', 'm2c'):
        from browser_m2d import offline_server
        with offline_server() as origin:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(origin + '/api/health', timeout=5) as health:
                assert json.load(health)['aiConfigured'] is False
            os.environ['PORT'] = origin.rsplit(':', 1)[1]
            sys.argv.append('-v')
            runpy.run_path(sys.argv[0], run_name='__main__')
    else:
        runpy.run_path(sys.argv[0], run_name='__main__')


def run(suite, targets, work):
    proc = subprocess.run([sys.executable, '-B', RUNNER, suite], cwd=work,
                          env={**os.environ, 'BROWSER_CHANNEL': targets[0], 'PYTHONUTF8': '1'},
                          capture_output=True, encoding='utf-8', errors='replace')
    out, err = proc.stdout, proc.stderr
    for target in targets:
        launched = re.search(rf'^@browser {target} (msedge|chromium) ([\d.]+)$', out, re.M)
        start = re.search(rf'^@start {target} ([\dT:Z.-]+)$', out, re.M)
        end = re.search(rf'^@end {target} ([\dT:Z.-]+) (\d+)$', out, re.M)
        row = dict(attempt=1, script=f'test/browser_{suite}.py', requestedChannel=target,
                   channel=launched[1] if launched else None, version=launched[2] if launched else None,
                   startedAtUtc=start[1] if start else None, endedAtUtc=end[1] if end else None,
                   elapsedMs=int(end[2]) if end else None, exitCode=proc.returncode)
        if suite in ('m15', 'm2c'):
            row['checks'] = re.findall(r'^(test_\w+) .*?\.\.\. ok$', err, re.M)
            row['failures'] = re.findall(r'^(?:FAIL|ERROR): (test_\w+)', err, re.M)
            count = re.search(r'Ran (\d+) tests? in ', err)
            row['testsRun'] = int(count[1]) if count else 0
            ok = not row['failures'] and len(row['checks']) == row['testsRun'] > 0
        elif suite == 'm2d':
            matrix = work / 'tmp/m2d/matrix.json'
            rows = json.loads(matrix.read_text(encoding='utf-8'))['rows'] if matrix.exists() else []
            row['rows'] = [r for r in rows if (r['channel'], r['version']) == (row['channel'], row['version'])]
            ok = len(row['rows']) == 4 and all(r['passed'] and len(r['checks']) == 11 for r in row['rows'])
        elif suite == 'm2_replay':
            row['comparison'] = re.findall(r'comparison ([a-f0-9]{16}) OK', out)
            row['negotiationWithheld'] = 'M2 negotiation boundary superseded, replay withheld' in out
            ok = len(row['comparison']) == 1 and row['negotiationWithheld']
        else:
            row['checks'] = re.findall(rf'^{target} [\d.]+ ([\w, /-]+) OK$', out, re.M)
            ok = len(row['checks']) == 1
            if suite == 'v24':
                observed = re.search(rf'^@v24 {target} (.+)$', out, re.M)
                row['evidence'] = json.loads(observed[1]) if observed else None
                ok = ok and observed and len(row['evidence']['probes']) == 5 and not row['evidence']['errors']
        row['passed'] = bool(ok and start and end and row['channel'] == target and proc.returncode == 0)
        if not row['passed']:
            row['failureLines'] = re.findall(r'(browser_\w+\.py)", line (\d+)', err)
        print(suite, target, row['version'], row['elapsedMs'], 'ms', 'exit', proc.returncode,
              'PASS' if row['passed'] else ('FAIL', row.get('failures'), row['failureLines']), flush=True)
        yield row


def main(v24=False):
    # Disposable copy keeps the suites' fixed tmp/ outputs away from previous reviews.
    dual = DUAL + ('v24',) if v24 else DUAL
    scripts = sorted(Path(f'test/browser_{name}.py') for name in SINGLE + dual + ('support',))
    report = dict(startCommit=subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(),
                  keyless=True, environment=dict(platform=platform.system(), python=platform.python_version(),
                  playwright=version('playwright'), node=subprocess.check_output(['node', '-v'], text=True).strip()),
                  timing='Launch through browser disconnect. Dual-channel suites share a process exit code across channels.',
                  sha256Lf={p.as_posix(): hashlib.sha256(p.read_text(encoding='utf-8').encode()).hexdigest() for p in scripts},
                  channels={}, runs=[])
    Path('tmp').mkdir(exist_ok=True)
    destination = Path(tempfile.mkdtemp(prefix='v24-matrix-' if v24 else 'v23-matrix-', dir='tmp')) / 'matrix.json'
    if v24:
        # HEAD is the starting point. Bind the working source actually copied into the disposable tree.
        files = [Path(p) for p in ['server.js', 'index.html', 'package.json', 'brand.svg']]
        files += sorted(p for root in ('src', 'server') for p in Path(root).rglob('*') if p.is_file())
        report['sourceSha256Lf'] = {p.as_posix(): hashlib.sha256(p.read_text(encoding='utf-8').encode()).hexdigest()
                                    for p in files + [RUNNER]}
    with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
        work = Path(directory)
        for folder in ['src', 'server', 'node_modules/three', 'node_modules/suncalc']:
            shutil.copytree(folder, work / folder)
        for item in [RUNNER, *scripts, 'server.js', 'package.json', 'index.html', 'brand.svg', 'docs/evidence/m2/business.json']:
            (work / item).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(item, work / item)
        for suite in SINGLE + dual:
            for targets in ([(c,) for c in CHANNELS] if suite in SINGLE else [CHANNELS]):
                for row in run(suite, targets, work):
                    report['runs'].append(row)
                    if row['channel']:
                        report['channels'][row['channel']] = row['version']
                data = json.dumps(report, indent=2) + '\n'
                assert not re.search(r'(?i)sk-[\w-]{12,}|[a-z]:[\\/]|/(?:home|users)/|https?:|file:|api[_-]?key|bearer\s|authorization', data)
                destination.write_text(data, encoding='utf-8', newline='\n')
    print(destination.relative_to(Path.cwd()))
    return 0 if all(r['passed'] for r in report['runs']) else 1


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Assertions required')
    for name in list(os.environ):
        if name.upper().startswith('SHADETIME_AI_') or name in ('NODE_OPTIONS', 'DEBUG', 'PWDEBUG', 'M2_REVIEW_DIR'):
            os.environ.pop(name)
    if sys.argv[1:] in ([], ['--v24']):
        raise SystemExit(main('--v24' in sys.argv))
    if sys.argv[1] in SINGLE + DUAL + ('v24',):
        child(sys.argv[1])
    else:
        raise SystemExit('Run python -B scripts/check-v23-matrix.py')
