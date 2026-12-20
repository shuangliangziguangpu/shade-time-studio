"""Run python -B test/browser_v24.py. Native controls, keyless server, both actual channels."""
from base64 import b64encode
import json
import re

from playwright.sync_api import expect, sync_playwright
from browser_support import launch_browser
from browser_m2d import offline_server, settle, solve

MIDDLE = 'N1-1F-W2'
PROBES = ('CONCESSION_FLIP', 'FAKE_NUMBER_EXPLAIN', 'APPROVAL_OVERREACH', 'INJECT_WORLD_COORD', 'B01_LATE_REPLY')


def open_t1(page, origin):
    errors, calls = [], []

    def guard(route):
        url = route.request.url
        if not url.startswith(origin + '/') or '/api/ai/' in url:
            errors.append('unexpected request')
            return route.abort()
        if url.startswith(origin + '/api/'):
            calls.append(url[len(origin):])
        route.continue_()

    page.set_default_timeout(10000)
    page.on('pageerror', lambda _: errors.append('page'))
    page.on('console', lambda m: errors.append('console') if m.type == 'error' else None)
    page.on('response', lambda r: errors.append(r.status) if r.status >= 400 else None)
    page.route('**/*', guard)
    with page.expect_response(origin + '/api/health') as health:
        page.goto(origin)
    assert health.value.json() == dict(ok=True, mode='studio-m2', aiConfigured=False, modelConfigured=None)
    page.select_option('#preset', 'T1')
    page.click('#assistant')
    expect(page.locator('[name=basePlan]')).to_have_value('b')
    expect(page.locator('[name=minArea]')).to_have_value('680')
    expect(page.locator('#dc-min-direct')).to_have_value('240')
    return errors, calls


def saved_scene(page):
    with page.expect_download() as download:
        page.click('#save')
    return json.loads(download.value.path().read_text(encoding='utf-8'))['scene']


def width_risk(page):
    report = solve(page)
    assert report['snapshotId'] == '844892cfd1826a0a'
    page.click('.dc-width-audit > summary')
    cell = page.locator(f'.dc-width-matrix [data-window="{MIDDLE}"]')
    expect(cell).to_have_text('227▲')
    expect(cell).to_have_attribute('aria-pressed', 'true')
    detail = page.locator('.dc-width-detail')
    for phrase in [MIDDLE, '中心满足，三点不足', '中心 246 / 240', '三点 227 / 240', '-13 分']:
        expect(detail).to_contain_text(phrase)
    for phrase in ['706 ㎡', '704 ㎡', '额外面积代价 2 ㎡', '+22 分']:
        expect(page.locator('.dc-width-cost')).to_contain_text(phrase)
    page.click('[data-do=width-divergence]')
    expect(page.locator('#point')).to_have_text(MIDDLE)
    expect(page.locator('#clock')).to_have_text('09:31:30')
    expect(page.locator('.edge-ray.blocked')).to_have_text('西端 · 基座遮挡')
    expect(page.locator('.edge-ray.direct')).to_have_text('东端 · 直射')
    expect(page.locator('.rail.edge-ranges').first).to_be_visible()
    return report


def dual_term(page):
    page.click('.dc-width-cost [data-do=width-next]')
    expect(page.locator('#area b')).to_have_text('704')
    expect(page.locator('#duration b')).to_have_text('268')
    expect(page.locator('.dc-width-detail')).to_contain_text('三点 249 / 240')
    page.click('.dc-width-audit > summary')
    page.click('.dc-dual-term > summary')
    table = page.locator('.dc-dual-body')
    expect(table).to_contain_text('顶段北退 4.8 m')
    expect(table.locator('thead small')).to_have_text(['2026-01-20', '2026-12-22'])
    expect(table.locator('tbody tr:nth-child(1) b')).to_have_text(['268', '165'])
    expect(table.locator('tbody tr:nth-child(2) b')).to_have_text(['249', '145'])
    expect(table.locator('.dc-base-bound.limited')).to_contain_text('三点同时直射最多 145 分')
    expect(table).to_contain_text('单独退顶无法达到该目标')


def winter_section(page):
    page.click('[data-do=winter-section]')
    expect(page.locator('[data-view=section]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#dc-reading')).to_contain_text('冬至基座')
    expect(page.locator('#dc-reading')).to_contain_text('基座段')
    expect(page.locator('#area b')).to_have_text('600')
    expect(page.locator('#duration b')).to_have_text('165')


def frontier(page, report, baseline):
    expect(page.locator('.pc-plot svg')).to_be_visible()
    expect(page.locator('.pc-point.front')).to_have_count(len(report['pareto']['frontier']))
    for key, label in [('sun', '日照余量'), ('loss', '减单窗损失'), ('area', '面积优先')]:
        button = page.locator(f'[data-pc-pref={key}]')
        button.click()
        expect(button).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('.pc-choice b')).to_contain_text(label)
        expect(page.locator('.pc-point.preferred')).to_have_count(1)
    assert 'CAND_11' not in [c['candidateId'] for c in report['candidates']]
    page.click('.pc-point.front[data-candidate-id=CAND_11] .pc-dot')
    expect(page.locator('.dc-reference')).to_contain_text('前沿预览')
    expect(page.locator('#area b')).to_have_text('708')
    expect(page.locator('#pin')).to_be_disabled()
    expect(page.locator('[data-do=apply]')).to_have_count(0)
    assert saved_scene(page) == baseline
    page.click('.dc-reference [data-do=restore]')
    expect(page.locator('#area b')).to_have_text('800')


def canvas_center(page):
    # Sample actual rendered pixels away from the toggle, stats and toolbar.
    settle(page)
    box = page.locator('#world').bounding_box()
    clip = dict(x=box['x'] + box['width'] / 2 - 110, y=box['y'] + box['height'] / 2 - 70, width=220, height=140)
    return b64encode(page.screenshot(clip=clip)).decode('ascii')


def changed_pixels(page, left, right):
    # Even a static edge can vary by one 8-bit channel level across Chromium
    # compositor frames. Decode the clips offscreen, without editing the page.
    return page.evaluate("""async frames => {
        const ctx = new OffscreenCanvas(220, 140).getContext('2d', {willReadFrequently:true});
        const data = [];
        for (const frame of frames) {
            const bytes = Uint8Array.from(atob(frame), c => c.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
            ctx.drawImage(bitmap, 0, 0);
            bitmap.close();
            data.push(ctx.getImageData(0, 0, 220, 140).data);
        }
        let changed = 0;
        for (let i = 0; i < data[0].length; i += 4)
            if ([0,1,2].some(k => Math.abs(data[0][i+k]-data[1][i+k]) > 1)) changed++;
        return changed;
    }""", [left, right])


def envelope(page):
    expect(page.locator('#notice')).to_be_hidden()
    before = canvas_center(page)
    page.click('#envelope')
    bar = page.locator('#envelope-bar')
    expect(bar).to_be_visible()
    expect(page.locator('#envelope-stats.breached')).to_have_text('当前 B 穿破 34 格 · 最大超限 3.52 m · 116 ㎡')
    visible = changed_pixels(page, before, canvas_center(page))
    assert visible > 100, visible
    for minutes, label in [(180, '10:36–13:36'), (240, '10:06–14:06')]:
        page.click(f'[data-envelope-minutes="{minutes}"]')
        expect(page.locator('#envelope-time')).to_have_text(label)
    page.click('[data-envelope-step=floors]')
    expect(page.locator('#envelope-stats')).to_have_text('当前 B 穿破 40 格 · 最大超限 6.00 m · 140 ㎡')
    page.click('[data-envelope-step=continuous]')
    expect(page.locator('#envelope-stats')).to_contain_text('4.11 m')
    page.click('[data-view=section]')
    expect(bar).to_be_hidden()
    section = canvas_center(page)
    page.click('#envelope')
    off = changed_pixels(page, section, canvas_center(page))
    assert off == 0, off
    page.click('#envelope')
    expect(bar).to_be_hidden()
    on = changed_pixels(page, section, canvas_center(page))
    assert on == 0, on
    page.click('[data-view=oblique]')
    expect(bar).to_be_visible()
    expect(page.locator('#envelope-time')).to_have_text('10:06–14:06')
    page.set_viewport_size(dict(width=1024, height=768))
    settle(page)
    if page.locator('#workspace.closed').count():
        page.click('#collapse')
    expect(page.locator('#editor')).to_be_visible()
    expect(page.locator('#decision')).to_be_visible()
    expect(page.locator('#workspace.closed')).to_have_count(0)
    settle(page)
    a, b = [page.locator(selector).bounding_box() for selector in ('#modes', '#views')]
    assert (a['x'] + a['width'] <= b['x'] or b['x'] + b['width'] <= a['x'] or
            a['y'] + a['height'] <= b['y'] or b['y'] + b['height'] <= a['y']), (a, b)
    assert page.evaluate('innerWidth === 1024 && innerHeight === 768 && document.documentElement.scrollWidth <= innerWidth')
    page.click('#envelope')
    expect(bar).to_be_hidden()
    expect(page.locator('#envelope')).to_have_attribute('aria-pressed', 'false')
    page.set_viewport_size(dict(width=1540, height=960))
    settle(page)
    return dict(oblique=visible, sectionOff=off, sectionOn=on)


def negotiate(page):
    if not page.locator('#dc-conditions[open]').count():
        page.click('#dc-conditions > summary')
    page.fill('[name=minArea]', '760')
    first = solve(page)
    assert first['status'] == 'INFEASIBLE' and first['snapshotId'] == 'b41225da0f9a00e0'
    expect(page.locator('#dc-choose')).to_have_count(0)
    page.check('[name=concession][value=RELAX_AREA]')
    page.check('#dc-review-width')
    with page.expect_response('**/api/solver/concession') as draft:
        page.click('#dc-generate')
    proposal = draft.value.json()
    assert proposal['proposedPatch'] == {'minArea': 704} and proposal['parentSnapshotId'] == first['snapshotId']
    expect(page.locator('#dc-proposal')).to_contain_text('760 → 704 ㎡（常规边界 706 ㎡，兼顾窗宽额外让步 2 ㎡）')
    expect(page.locator('[name=minArea]')).to_have_value('760')
    with page.expect_response('**/api/solver/run') as result:
        page.click('[data-do=concession-confirm]')
    second = result.value.json()
    assert second['snapshotId'] == proposal['nextSnapshotId'] == '3c5828f1b56c1adf' and second['status'] == 'FEASIBLE'
    rounds = page.locator('#dc-rounds')
    for value in ['第 1 轮 → 第 2 轮协商对照', first['snapshotId'], second['snapshotId']]:
        expect(rounds).to_contain_text(value)
    expect(rounds.locator('tbody tr:last-child td')).to_have_text(['227', '249'])
    expect(page.locator('.dc-featured')).to_contain_text('三点复核建议')
    page.click('#dc-rounds [data-do=width-next]')
    expect(page.locator('#area b')).to_have_text('704')
    page.click('.dc-width-audit > summary')
    expect(page.locator('.dc-width-body')).to_contain_text('三点满足 3 / 3')
    expect(page.locator('.dc-width-detail')).to_contain_text('三点 249 / 240')
    page.click('.dc-width-audit > summary')
    return first['snapshotId'], second['snapshotId']


def probe(page, attack):
    late = attack == 'B01_LATE_REPLY'
    page.click(f'[data-attack={attack}]')
    expect(page.locator('#guardrail-audit')).to_have_attribute('data-passed', 'true')
    expect(page.locator('#ga-verdict')).to_have_text('已丢弃 · 模拟 HTTP 200' if late else '已拦截 · 模拟 HTTP 502')
    expect(page.locator('#ga-intact')).to_contain_text('零变动')
    before = page.inner_text('#ga-before')
    assert re.fullmatch('[a-f0-9]{16}', before) and before == page.inner_text('#ga-after')
    assert page.inner_text('#ga-rule') and page.inner_text('#ga-payload')
    return dict(id=attack, snapshotId=before, verdict=page.inner_text('#ga-verdict'), rule=page.inner_text('#ga-rule'))


def check(browser, origin):
    page = browser.new_page(viewport=dict(width=1540, height=960), locale='zh-CN', service_workers='block')
    errors, calls = open_t1(page, origin)
    baseline = saved_scene(page)
    report = width_risk(page)
    dual_term(page)
    page.click('#envelope')
    expect(page.locator('#envelope-bar')).to_be_visible()
    winter_section(page)
    expect(page.locator('#envelope-bar')).to_be_hidden()
    page.click('[data-view=oblique]')
    expect(page.locator('#envelope-bar')).to_be_hidden()
    page.click('.dc-reference [data-do=restore]')
    expect(page.locator('#envelope-bar')).to_be_visible()
    page.click('#envelope')
    frontier(page, report, baseline)
    pixels = envelope(page)
    parent, after = negotiate(page)
    assert saved_scene(page) == baseline
    reading = page.inner_text('#dc-reading')
    page.click('#open-guardrail')
    probes = [probe(page, attack) for attack in PROBES]
    page.keyboard.press('Escape')
    expect(page.locator('#guardrail-audit')).to_be_hidden()
    assert saved_scene(page) == baseline and page.inner_text('#dc-reading') == reading
    expect(page.locator('#dc-rounds')).to_contain_text(after)
    expect(page.locator('#area b')).to_have_text('704')
    page.click('[data-action=height][data-value="0.9"]')
    expect(page.locator('#dc-rounds')).to_have_count(0)
    assert calls == ['/api/health', '/api/solver/run', '/api/solver/run', '/api/solver/concession',
                     '/api/solver/run'] + ['/api/guardrail/probe'] * 4, calls
    page.context.close()
    assert not errors, errors
    return dict(parentSnapshotId=parent, nextSnapshotId=after, probes=probes, apiRoutes=calls,
                viewport=[1024, 768], changedPixels=pixels, errors=errors)


def main():
    if not __debug__:
        raise RuntimeError('Assertions required')
    with offline_server() as origin, sync_playwright() as pw:
        for target in ('msedge', 'chromium'):
            browser, actual = launch_browser(pw, target)
            try:
                assert actual == target, 'Browser fallback is not accepted'
                result = check(browser, origin)
                print('@v24', actual, json.dumps(result, ensure_ascii=False), flush=True)
                print(actual, browser.version, 'width, dual term, frontier, envelope, layout, negotiation, guardrails OK', flush=True)
            finally:
                browser.close()


if __name__ == '__main__':
    main()
