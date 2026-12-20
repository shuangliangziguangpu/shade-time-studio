"""Four native, keyless 3840x2160 PNG captures. Run from the repository root."""
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys
import tempfile

for key in list(os.environ):
    if key.startswith('SHADETIME_AI_') or key in ('DEBUG', 'PWDEBUG', 'NODE_DEBUG', 'NODE_OPTIONS'):
        del os.environ[key]

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, 'test')
from browser_m2d import offline_server, settle
from browser_v24 import open_t1, width_risk, dual_term, winter_section, negotiate, probe


def scroll_to(page, selector):
    body = page.locator('.dc-body').bounding_box()
    top = page.locator(selector).bounding_box()['y']
    page.mouse.move(body['x'] + 5, body['y'] + body['height'] / 2)
    page.mouse.wheel(0, round(top - body['y'] - 12))
    settle(page)


def envelope(page):
    page.click('#dc-close')
    page.click('#fan')
    page.click('#envelope')
    page.click('[data-envelope-minutes="240"]')
    page.click('#reset')
    expect(page.locator('#envelope-stats.breached')).to_have_text('当前 B 穿破 40 格 · 最大超限 4.11 m · 140 ㎡')
    return dict(time=page.inner_text('#envelope-time'), stats=page.inner_text('#envelope-stats'), step='continuous')


def risk(page):
    report = width_risk(page)
    scroll_to(page, '.dc-width-detail')
    for selector in ('.edge-ray.blocked', '.edge-ray.direct', '.dc-width-detail', '.dc-width-cost', '.pc-plot svg'):
        expect(page.locator(selector)).to_be_in_viewport(ratio=1)
    return dict(snapshotId=report['snapshotId'], window=page.inner_text('#point'), clock=page.inner_text('#clock'),
                readings=page.inner_text('.dc-width-detail'), cost=page.inner_text('.dc-width-cost'))


def section(page):
    report = width_risk(page)
    dual_term(page)
    winter_section(page)
    scroll_to(page, '.dc-reference')
    expect(page.locator('.dc-base-bound')).to_be_in_viewport(ratio=1)
    expect(page.locator('#envelope-bar')).to_be_hidden()
    return dict(snapshotId=report['snapshotId'], clock=page.inner_text('#clock'), plan=page.inner_text('#dc-reading'),
                readings=page.inner_text('.dc-dual-body'))


def guardrail(page):
    parent, after = negotiate(page)
    page.click('#reset')
    scroll_to(page, '#dc-rounds')
    page.click('#open-guardrail')
    result = probe(page, 'CONCESSION_FLIP')
    expect(page.locator('#dc-rounds')).to_be_in_viewport(ratio=1)
    expect(page.locator('#guardrail-audit')).to_be_in_viewport(ratio=1)
    return dict(parentSnapshotId=parent, snapshotId=after, comparison=page.inner_text('#dc-rounds'), probe=result)


def safe(text):
    if re.search(r'(?i)authorization|bearer\s|api[_-]?key|sk-[\w-]{8,}|[a-z]:[\\/]|file:|https?:|/(?:users|home|mnt|root)/|[\w.-]+@[\w.-]+', text):
        raise ValueError('Unsafe capture')
    return text


def main():
    if not __debug__ or sys.argv[1:]:
        raise SystemExit('Run python -B scripts/capture-v24.py')
    Path('tmp').mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix='v24-screens-', dir='tmp'))
    print(folder.relative_to(Path.cwd()), flush=True)
    state = dict(channel='chromium', keyless=True, deviceScaleFactor=2, viewport=[1920, 1080], captures=[])
    with offline_server() as origin, sync_playwright() as pw:
        browser = pw.chromium.launch()
        state['version'] = browser.version
        try:
            for name, action in [('solar-envelope-breach', envelope), ('width-risk-704', risk),
                                 ('dual-term-base-bound', section), ('negotiation-guardrail', guardrail)]:
                page = browser.new_page(viewport=dict(width=1920, height=1080), device_scale_factor=2,
                                        locale='zh-CN', service_workers='block')
                errors, calls = open_t1(page, origin)
                row = action(page)
                page.mouse.move(8, 8)
                expect(page.locator('#notice')).to_be_hidden()
                expect(page.locator('#world')).to_be_visible()
                expect(page.locator('#preset')).to_have_value('T1')
                settle(page)
                safe(page.locator('body').inner_text())
                data = page.screenshot(type='png', timeout=30000)
                pixels = [int.from_bytes(data[i:i+4], 'big') for i in (16, 20)]
                assert pixels == [3840, 2160] and not errors and not any('/api/ai/' in url for url in calls)
                row.update(file='v24-' + name + '.png', preset='T1', apiRoutes=calls, pixels=pixels,
                           capturedAtUtc=datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                           sha256=sha256(data).hexdigest())
                state['captures'].append(row)
                manifest = safe(json.dumps(state, ensure_ascii=False, indent=2))
                (folder / row['file']).write_bytes(data)
                (folder / 'captures.json').write_text(manifest + '\n', encoding='utf-8', newline='\n')
                print(row['file'], pixels, row['sha256'], flush=True)
                page.context.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
