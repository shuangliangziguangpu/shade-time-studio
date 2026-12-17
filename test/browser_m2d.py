"""Run `python -B test/browser_m2d.py` from the repository root (Playwright, Chromium, Edge).

Starts an isolated, keyless Node server. Network traffic is restricted to its
loopback port. Only the race fixture simulates AI; all solver reports are real.
"""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import traceback

from playwright.sync_api import sync_playwright, expect
from browser_support import launch_browser


OUT = Path('tmp/m2d')
SIZES = [(1024, 768), (1280, 800), (1440, 900), (1920, 1080)]


@contextmanager
def offline_server():
    script = """import {studioServer} from './server.js';
        const server = studioServer();
        server.listen(0, '127.0.0.1', () => console.log(server.address().port));"""
    env = {k: v for k, v in os.environ.items() if not k.startswith('SHADETIME_AI_') and k != 'NODE_OPTIONS'}
    proc = subprocess.Popen(['node', '--input-type=module', '-e', script], env=env,
                            stdout=subprocess.PIPE, text=True)
    try:
        yield 'http://127.0.0.1:' + str(int(proc.stdout.readline()))
    finally:
        proc.terminate()
        proc.wait(timeout=5)


def solve(p):
    with p.expect_response('**/api/solver/run') as response:
        p.click('#dc-solve')
    assert response.value.ok
    expect(p.locator('.dc-card').first).to_be_visible()
    return response.value.json()


def settle(p):
    p.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')


def stale(p):
    expect(p.locator('#dc-stale')).to_be_visible()
    expect(p.locator('#dc-stale')).to_have_attribute('data-state', 'STALE')
    expect(p.locator('#dc-results')).to_be_hidden()
    expect(p.locator('[data-do=chip], #dc-comment, #dc-questions input, #dc-badges span')).to_have_count(0)


def export_unchanged(p):
    def state():
        return p.evaluate('''() => [document.querySelector('#dc-reading').textContent,
            document.querySelector('#area').textContent, document.querySelector('#duration').textContent,
            document.querySelector('#fan').getAttribute('aria-pressed'), document.querySelector('#pin').disabled,
            document.querySelector('.dc-card.selected')?.dataset.id, document.querySelector('#scrub').value,
            document.querySelector('[data-mode][aria-pressed=true]').dataset.mode]''')
    before = state()
    with p.expect_download() as download:
        p.click('[data-do=export]')
    assert download.value.failure() is None
    assert state() == before
    html = download.value.path().read_text(encoding='utf-8')
    assert '0 / 800 / 706' in html and 'data:image/png;base64,' in html
    assert '<script' not in html and 'https://' not in html and 'http://' not in html
    return html


def open_editor(p):
    if not p.locator('#editor').is_visible():
        p.click('#collapse')


def jump(p, anchor, index):
    if p.get_attribute('#fan', 'aria-pressed') == 'true':
        p.click('#fan')
    expect(p.locator('.tlabel')).to_have_count(0)
    p.locator('[data-do=chip]').nth(index).click()
    minute = anchor['minute']
    blocker = {'P_BASE': '基座段', 'P_TOP': '顶段'}[anchor['blockerPartId']]
    expect(p.locator('#point')).to_have_text(anchor['windowId'])
    expect(p.locator('#scrub')).to_have_value(str(minute))
    expect(p.locator('#clock')).to_have_text(f'{minute // 60:02}:{minute % 60:02}')
    expect(p.locator(f'[data-mode={anchor["mode"]}]')).to_have_attribute('aria-pressed', 'true')
    expect(p.locator('#instant strong')).to_have_text('命中 · ' + blocker)
    expect(p.locator('#dc-reading')).to_contain_text(blocker)
    expect(p.locator('#fan')).to_have_attribute('aria-pressed', 'true')
    assert p.locator('#tags .tlabel').count() > 0


def offline_flow(p, row, shot):
    p.click('[data-action=quick-n][data-value="4"]')
    p.click('#fan')
    p.click('#assistant')
    expect(p.locator('#dc-parse')).to_be_disabled()
    expect(p.locator('#dc-status')).to_contain_text('离线')
    expect(p.locator('#evidence')).to_be_hidden()
    report = solve(p)
    assert report['status'] == 'FEASIBLE'
    candidate = report['candidates'][0]
    assert [candidate['building']['segments'][-1]['n'], candidate['area'], candidate['worstWindow']['minutes']] == [4.7, 706, 246]
    expect(p.locator('#area b')).to_have_text('720')
    expect(p.locator('.dc-card.selected')).to_have_count(0)
    row['checks'].append('offline-diy-solve')
    assert report['snapshotId'] in export_unchanged(p)
    row['checks'].append('export-without-preview')
    p.locator('[data-do=preview]').first.click()
    expect(p.locator('#area b')).to_have_text('706')
    expect(p.locator('#duration b')).to_have_text('246')
    expect(p.locator('#pin')).to_be_disabled()
    expect(p.locator('[data-row=a] .read b')).to_have_text(['182', '800'])
    expect(p.locator('[data-row=b] .read b')).to_have_text(['246', '706'])
    row['checks'].append('preview-keeps-A')
    shot('preview')
    anchors = candidate['evidenceAnchors']
    assert {a['mode'] for a in anchors} == {'a', 'b'}
    assert {a['blockerPartId'] for a in anchors} == {'P_BASE', 'P_TOP'}
    for index, anchor in enumerate(anchors):
        jump(p, anchor, index)
    row['anchorCount'] = len(anchors)
    row['checks'].append('chips-window-clock-mode-blocker-fan')
    shot('chip')
    assert report['snapshotId'] in export_unchanged(p)
    row['checks'].append('export-with-preview')
    p.locator('[data-do=apply]').first.click()
    expect(p.locator('#pin')).to_be_enabled()
    expect(p.locator('[data-row=a] .read b')).to_have_text(['182', '800'])
    expect(p.locator('[data-row=b] .read b')).to_have_text(['246', '706'])
    stale(p)
    p.click('#restore')
    expect(p.locator('#area b')).to_have_text('800')
    row['checks'].append('apply-B-restore-A')
    p.click('#dc-request summary')
    p.click('[data-example=B]')
    conflict = solve(p)
    assert conflict['status'] == 'INFEASIBLE' and conflict['stats']['feasibleCount'] == 0
    boundary = conflict['infeasibleBoundary']
    assert boundary['bestWithinArea']['gapToSunTargetMinutes'] == 58
    assert boundary['bestMeetingSun']['gapToMinArea'] == 54
    for name, area, minutes in [('bestWithinArea', 800, 182), ('bestMeetingSun', 706, 246)]:
        item = boundary[name]
        assert (item['area'], item['worstWindow']['minutes']) == (area, minutes)
        p.locator(f'.dc-boundaries [data-id="{item["candidateId"]}"] [data-do=preview]').click()
        expect(p.locator('.dc-card.selected')).to_have_attribute('data-id', item['candidateId'])
        expect(p.locator('#area b')).to_have_text(str(area))
        expect(p.locator('#duration b')).to_have_text(str(minutes))
        row['checks'].append(name)
    shot('boundary')
    open_editor(p)
    p.click('[data-action=height][data-value="0.9"]')
    stale(p)
    expect(p.locator('#area b')).to_have_text('800')
    expect(p.locator('#instant strong')).to_contain_text('基座段')
    row['checks'].append('B01-height')
    shot('stale')


# Deliberately ignore transport cancellation: the page must reject an old
# successful JSON body even after an edit + undo recreates the same snapshot.
DELAY_AI = """reply => {
    const original = window.fetch;
    window.fetch = (url, options) => {
        if (url !== '/api/ai/explain-comparison') return original(url, options);
        window.pendingAI = { signal: options.signal };
        return Promise.resolve({ok: true, json: () => new Promise(resolve => {
            pendingAI.release = () => { resolve(reply); pendingAI.delivered = true; };
        })});
    };
}"""


def race_flow(p, row, origin, shot):
    p.route(origin + '/api/health', lambda r: r.fulfill(json={'aiConfigured': True}))
    p.reload()
    p.add_style_tag(content='#dc-status:after { content: "· 模拟迟到回复"; color: #96541e }')
    p.click('#assistant')
    old = solve(p)
    item = old['candidates'][0]
    chip = {k: item['evidenceAnchors'][0][k] for k in ('minute', 'mode', 'blockerPartId', 'windowId')}
    p.evaluate(DELAY_AI, dict(snapshotId=old['snapshotId'], sceneVersion=old['sceneVersion'],
                             recommendedCandidateId=item['candidateId'], summary='迟到的模拟回复', evidenceChips=[chip]))
    p.click('#dc-explain')
    p.wait_for_function('typeof window.pendingAI?.release === "function"')
    settle(p)
    expect(p.locator('[data-handle]')).to_have_count(0)
    p.click('[data-do=restore]')
    assert p.evaluate('pendingAI.signal.aborted')
    handle = p.locator('[data-handle=move]')
    expect(handle).to_be_visible()
    settle(p)  # A visible handle can still be waiting for its projected position.
    box = handle.bounding_box()
    x, y = box['x'] + box['width']/2, box['y'] + box['height']/2
    p.mouse.move(x, y)
    p.mouse.down()
    stale(p)
    assert p.evaluate('pendingAI.signal.aborted')
    p.mouse.move(x + 28, y + 8, steps=5)
    p.mouse.up()
    expect(p.locator('#pin')).to_be_enabled()
    row['checks'].append('B01-before-drag-movement')
    p.click('#restore')
    fresh = solve(p)
    assert fresh['snapshotId'] == old['snapshotId'] and fresh['sceneVersion'] > old['sceneVersion']
    p.evaluate('pendingAI.release()')
    settle(p)
    assert p.evaluate('pendingAI.delivered')
    expect(p.locator('#dc-comment')).to_be_empty()
    expect(p.locator('#dc-message')).to_be_hidden()
    expect(p.locator('#dc-stale')).to_be_hidden()
    expect(p.locator('.dc-card.selected')).to_have_count(0)
    expect(p.locator('#dc-notes')).to_contain_text(fresh['snapshotId'])
    expect(p.locator('[data-do=chip]')).to_have_count(len(item['evidenceAnchors']))
    row['checks'].append('B01-mock-late-body-after-edit-undo')
    row['race'] = {'snapshotId': fresh['snapshotId'], 'versions': [old['sceneVersion'], fresh['sceneVersion']]}
    shot('mock-late')


def run(browser, channel, width, height, origin):
    row = dict(channel=channel, version=browser.version, viewport=[width, height], checks=[], errors=[])
    p = browser.new_page(viewport=dict(width=width, height=height), locale='zh-CN', service_workers='block')
    p.set_default_timeout(8000)

    def guard(route):
        url = route.request.url
        if url.startswith(origin + '/') and '/api/ai/' not in url:
            return route.continue_()
        row['errors'].append('unexpected-network')
        route.abort()

    def shot(name):
        settle(p)
        assert p.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if width == 1440:
            # A previous action's transient toast must not cover the evidence.
            expect(p.locator('#notice')).to_be_hidden()
            p.screenshot(path=OUT / f'{channel}-{width}-{name}.png')

    p.on('pageerror', lambda _: row['errors'].append('page-error'))
    p.on('response', lambda r: row['errors'].append(f'http-{r.status}') if r.status >= 400 else None)
    p.route('**/*', guard)
    try:
        with p.expect_response(origin + '/api/health') as health:
            p.goto(origin)
        assert health.value.json()['aiConfigured'] is False
        offline_flow(p, row, shot)
        race_flow(p, row, origin, shot)
    except Exception as error:
        line = [f.lineno for f in traceback.extract_tb(error.__traceback__) if f.filename == __file__]
        row['errors'].append(f'{type(error).__name__} at test line {line[-1] if line else 0}')
        p.screenshot(path=OUT / f'{channel}-{width}-failure.png')
    finally:
        p.context.close()
    row['passed'] = not row['errors'] and len(row['checks']) == 11
    print(channel, width, len(row['checks']), row['errors'] or 'OK', flush=True)
    return row


def main():
    if not __debug__:
        raise RuntimeError('Assertions must be enabled')
    OUT.mkdir(exist_ok=True, parents=True)
    rows = []
    with offline_server() as origin, sync_playwright() as pw:
        requested = os.getenv('BROWSER_CHANNEL')
        channels = [requested] if requested else ['msedge', 'chromium']
        for target in channels:
            if any(row['channel'] == target for row in rows):
                continue
            browser, channel = launch_browser(pw, target)
            try:
                for width, height in SIZES:
                    rows.append(run(browser, channel, width, height, origin))
            finally:
                browser.close()
    result = {'keyless': True, 'aiRace': 'mock delayed JSON after abort', 'rows': rows}
    (OUT / 'matrix.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    return 0 if all(row['passed'] for row in rows) else 1


if __name__ == '__main__':
    raise SystemExit(main())
