"""Manual Chromium evidence. Four keyless views; --live adds one paid, unconfirmed AI draft.

Run from the project root. Each run writes a new ignored directory, never the archive.
Only native controls, pointer gestures and read-only page observations are used.
"""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from time import perf_counter

for key in list(os.environ):
    if key.startswith('SHADETIME_AI_') or key in ('DEBUG', 'PWDEBUG', 'NODE_DEBUG', 'NODE_OPTIONS'):
        del os.environ[key]

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, 'test')
from browser_edit import field
from browser_m2d import offline_server, settle, solve

PROMPT = '在哈尔滨冬至建一栋4层社区楼，拟建楼宽22米、深11米，北侧邻楼5层、间距15米。'
LEAK = re.compile(r'(?i)(?:authorization|bearer|api[_-]?key|sk-[\w-]{8,}|[a-z]:[\\/]|file:|https?:|/(?:users|home|mnt|root)/|[\w.-]+@[\w.-]+|\\\\[^\\]+\\[^\\]+)')


def require(condition):
    if not condition:
        raise ValueError('CHECK_FAILED')


def utc():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def safe(value):
    text = json.dumps(value, ensure_ascii=False, indent=2)
    require(not LEAK.search(text))
    return text


@contextmanager
def live_server():
    origin = 'http://127.0.0.1:43764'
    server = subprocess.Popen(['node', 'server.js'], env={**os.environ, 'PORT': '43764'},
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        require(origin.encode() in server.stdout.readline())
        yield origin
    finally:
        server.terminate()
        server.wait(timeout=5)


def default(page, row):
    field(page, 'b.segments.1.n', 4.7)
    expect(page.locator('[data-field="b.segments.1.n"]')).to_have_value('4.7')
    expect(page.locator('#totals b')).to_have_text(['480', '182', '246'])
    expect(page.locator('#area b')).to_have_text('706')
    expect(page.locator('.caption:visible')).to_contain_text(['邻楼 N1 · 3F', '拟建楼 · 4F', '−94 ㎡'])
    row.update(northSetbackMeters=4.7, area=706, directMinutes=246)


def extreme(page, row):
    page.click('[data-group=project] > summary')
    field(page, 'neighbors.0.floors', 12)
    field(page, 'neighbors.0.width', 200)
    page.click('[data-group=neighborSize] > summary')
    for key, value in [('floors', '12'), ('width', '200'), ('columns', '3'), ('toFloor', '12')]:
        control = page.locator(f'[data-field="neighbors.0.{key}"]')
        expect(control).to_have_value(value)
        expect(control).to_be_in_viewport(ratio=1)
    for selector in ('[data-mode=before]', '#fan', '#sunpath', '#minimize', '#reset'):
        page.click(selector)
    settle(page)
    box = page.locator('#world').bounding_box()
    x, y = box['x'] + 120, box['y'] + 180
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + box['height'] * .12, y + box['height'] * .014, steps=8)
    page.mouse.up()
    page.mouse.wheel(0, -2250)
    expect(page.locator('#count')).to_contain_text('36')
    expect(page.locator('[data-mode=before]')).to_have_attribute('aria-pressed', 'true')
    row.update(neighbor='N1', widthMeters=200, floors=12, columns=3, windows=36)


def preview(page, row, preset):
    page.select_option('#preset', preset)
    if preset == 'T1':
        page.click('[data-group=project] > summary')
        page.click('[data-group=neighbors] > summary')
        page.click('[data-object=site]')
        field(page, 'threshold', 210)
    page.click('#assistant')
    if preset == '2':
        page.click('[data-scope=N1]')
        expect(page.locator('[name=protectedWindowIds]:checked')).to_have_count(9)
    report = solve(page)
    candidate = report['candidates'][0]
    page.click('.dc-featured [data-do=preview]')
    expect(page.locator('.dc-card.selected')).to_have_attribute('data-id', candidate['candidateId'])
    page.click('#fan')
    expect(page.locator('.dc-featured')).to_be_in_viewport(ratio=1)
    row.update(snapshotId=report['snapshotId'], candidateId=candidate['candidateId'],
               area=candidate['area'], directMinutes=candidate['worstWindow']['minutes'])
    return candidate['building']


def spillover(page, row):
    building = preview(page, row, '2')
    require(building['x'] == 4)
    expect(page.locator('.dc-featured')).to_contain_text('整栋东移 4 m')
    warning = page.locator('#dc-spillover')
    for text in ['跨楼栋利益转移告警', '76 → 147 分', '119 → 111 分', '4 窗低于 120 分', '单窗最大降幅 67 分']:
        expect(warning).to_contain_text(text)
    expect(warning).to_be_in_viewport(ratio=1)
    page.click('#reset')
    row.update(protected='N1', eastShiftMeters=4, warning=warning.inner_text())


def community(page, row):
    building = preview(page, row, 'T1')
    require(building['segments'][-1]['n'] == 4.7)
    expect(page.locator('.dc-featured')).to_contain_text('顶段北退 4.7 m')
    expect(page.locator('[data-city] option')).to_have_count(19)  # Includes custom coordinates.
    expect(page.locator('[data-action=solar-term]:visible')).to_have_count(5)
    expect(page.locator('[data-field=threshold]')).to_be_in_viewport(ratio=1)
    expect(page.locator('#threshold-minutes')).to_have_text('210')
    page.click('#sunframe')
    row.update(northSetbackMeters=4.7, threshold=210, fullSunPath=True)


def builder(page, row, save):
    page.select_option('#preset', '3')
    page.click('#blank-builder')
    expect(page.locator('#dc-status')).to_have_text('AI 已就绪')
    page.fill('#builder-text', PROMPT)
    row.update(text=PROMPT, attempts=[])
    for attempt in (1, 2):
        entry = dict(attempt=attempt, http=None)
        row['attempts'].append(entry)
        start = None

        def requested(request):
            nonlocal start
            start = perf_counter()
            entry.update(startedAtUtc=utc(), request=request.post_data_json,
                         requestSha256=sha256(request.post_data_buffer).hexdigest())
            save()

        page.once('request', requested)
        with page.expect_response('**/api/ai/prepare-intent', timeout=30000) as observed:
            page.click('#builder-send')
        response = observed.value
        request = response.request
        entry.update(http=response.status)
        require(response.finished() is None)
        entry.update(endedAtUtc=utc(), elapsedMs=round((perf_counter() - start) * 1000))
        body = response.json()
        entry.update(response=body, responseSha256=sha256(response.body()).hexdigest())
        save()
        require(request.method == 'POST' and request.post_data_json == entry['request'] and entry['request']['text'] == PROMPT)
        print('prepare-intent', response.status, entry['elapsedMs'], 'ms', flush=True)
        if response.status == 200:
            break
        require(response.status == 502 and attempt == 1)
        expect(page.locator('#builder-send')).to_be_enabled()
    expect(page.locator('#builder-origin')).to_have_text('AI 转译')
    expect(page.locator('#builder-card header')).to_contain_text('待确认草案')
    page.click('#builder-params > summary')
    page.click('#builder-evidence > summary')
    expect(page.locator('#builder-evidence blockquote')).to_have_text(PROMPT)
    expect(page.locator('#builder-evidence li').first).to_be_visible()
    frame = page.locator('#builder-card').bounding_box()
    if frame['y'] + frame['height'] + 24 > page.viewport_size['height']:
        page.set_viewport_size({'width': 1920, 'height': round(frame['y'] + frame['height'] + 24)})
    expect(page.locator('#builder-card')).to_be_in_viewport(ratio=1)
    expect(page.locator('#builder-confirm')).to_be_disabled()
    expect(page.locator('#builder-ack')).not_to_be_checked()
    expect(page.locator('#blank')).to_be_visible()
    expect(page.locator('#undo')).to_be_disabled()
    stats = body['materialized']['previewStats']
    expect(page.locator('#builder-stats dd')).to_have_text([f"{stats['buildingCount']} 栋", f"{stats['projectArea']} ㎡",
        f"{stats['totalWindows']} 扇", f"{stats['belowThresholdCount']} 扇"])
    row.update(confirmed=False)
    page.click('#sunframe')


def capture(browser, origin, folder, state, name, action, preset):
    live = action is builder
    page = browser.new_page(viewport={'width': 1920, 'height': 1080}, locale='zh-CN',
                            device_scale_factor=state['deviceScaleFactor'])
    row = dict(file='v23-' + name + '.png', preset=preset)
    state['captures'].append(row)
    errors, requests = [], []
    page.on('pageerror', lambda _: errors.append('page'))
    page.on('request', lambda req: requests.append(req.url))
    page.set_default_timeout(12000)
    with page.expect_response(origin + '/api/health') as health:
        page.goto(origin)
    config = health.value.json()
    require(health.value.ok and config['aiConfigured'] is live)
    row.update(health=dict(http=health.value.status, response=config))
    if live:
        require(config['modelConfigured'] == 'deepseek-flash')
        def save():
            (folder / 'captures.json').write_text(safe(state) + '\n', encoding='utf-8')
        try:
            action(page, row, save)
        except Exception:
            # Preserve this paid session if an unexpected layout prevents formal capture.
            safe(page.locator('body').inner_text())
            page.screenshot(path=folder / 'diagnostic.png', type='png')
            raise
    else:
        action(page, row)
    page.mouse.move(8, 8)
    page.wait_for_timeout(900)  # Let the native full-day camera flight finish.
    settle(page)
    expect(page.locator('#preset')).to_have_value(preset)
    expect(page.locator('#world')).to_be_visible()
    expect(page.locator('#notice')).to_be_hidden()
    expect(page.locator('[data-view=oblique]')).to_have_attribute('aria-pressed', 'true')
    if action is not extreme:
        expect(page.locator('[data-mode=overlay]')).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('#sunpath')).to_have_attribute('aria-pressed', 'true')
        # The fan supplies the tick labels when it has a selected window.
        ticks = '.tlabel' if action is default else '.sun-tlabel'
        expect(page.locator(ticks + ':visible').first).to_be_visible()
    require(not errors and all(url.startswith(origin + '/') for url in requests))
    calls = [url[len(origin):] for url in requests if url.startswith(origin + '/api/')]
    require(calls == ['/api/health'] + ['/api/solver/run'] * (preset in ('2', 'T1')) +
            ['/api/ai/prepare-intent'] * len(row.get('attempts', [])))
    safe(page.locator('body').inner_text())
    row.update(apiRoutes=calls, capturedAtUtc=utc(), viewport=[page.viewport_size['width'], page.viewport_size['height']])
    safe(row)
    data = page.screenshot(type='png', timeout=30000)
    with (folder / row['file']).open('xb') as image:
        image.write(data)
    row.update(sha256=sha256(data).hexdigest(), pixels=[int.from_bytes(data[i:i+4], 'big') for i in (16, 20)])
    page.close()
    print(row['file'], row['pixels'], row['sha256'], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='also run one real builder case (one retry only on local 502)')
    args = parser.parse_args()
    folder = Path('tmp') / datetime.now(timezone.utc).strftime('v23-screens-%Y%m%dT%H%M%S%fZ')
    folder.mkdir(parents=True, exist_ok=False)
    print(folder.as_posix(), flush=True)
    state = dict(channel='chromium', deviceScaleFactor=2, captures=[])
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            state.update(version=browser.version)
            with offline_server() as origin:
                for view in [('default-sunpath', default, '1'), ('extreme-200m-fixed', extreme, '1'),
                             ('spillover-alert', spillover, '2'), ('old-community-custom', community, 'T1')]:
                    capture(browser, origin, folder, state, *view)
            if args.live:
                with live_server() as origin:
                    capture(browser, origin, folder, state, 'live-ai-builder', builder, '3')
            browser.close()
    except Exception as error:
        state['failure'] = type(error).__name__
        trace = error.__traceback__
        while trace.tb_next and trace.tb_next.tb_frame.f_code.co_filename == __file__:
            trace = trace.tb_next
        print('FAILED', state['failure'], 'line', trace.tb_lineno)
        return 1
    finally:
        (folder / 'captures.json').write_text(safe(state) + '\n', encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())
