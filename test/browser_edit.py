"""Run python -B test/browser_edit.py with the installed Edge and Chromium."""
from playwright.sync_api import sync_playwright, expect
from browser_support import launch_browser
from browser_m2d import DELAY_AI, offline_server, settle, solve, stale


def field(page, key, value):
    control = page.locator(f'[data-field="{key}"]')
    control.fill(str(value))
    control.press('Tab')
    settle(page)


def drag(page, dx, dy, steps):
    settle(page)
    handle = page.locator('[data-handle=move]').bounding_box()
    x = handle['x'] + handle['width'] / 2
    y = handle['y'] + handle['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y + dy, steps=steps)
    page.mouse.up()
    settle(page)
    expect(page.locator('#notice.limit')).to_be_visible()
    expect(page.locator('#stage.invalid, #notice.error')).to_have_count(0)


def boundaries(page):
    page.click('[data-view=plan]')
    page.click('[data-group=shape] > summary')
    drag(page, 300, 38, 8)
    expect(page.locator('#notice')).to_contain_text('东侧红线')
    x = page.locator('[data-field="b.x"]')
    expect(x).to_have_value('8')
    assert float(page.input_value('[data-field="b.z"]')) > 0
    page.keyboard.press('Control+z')
    expect(x).to_have_value('0')
    expect(page.locator('#undo')).to_be_disabled()
    page.keyboard.press('Control+Shift+z')
    expect(x).to_have_value('8')
    page.click('#undo')
    page.keyboard.press('Control+y')
    expect(x).to_have_value('8')
    page.click('#undo')
    field(page, 'b.z', 4)
    page.click('[data-mode=b]')
    page.click('[data-object=N1]')
    drag(page, 0, 410, 1)
    expect(page.locator('#notice')).to_contain_text('与基线 A 净距已达 0.5 m')
    expect(page.locator('.tag.contact')).to_have_text('净距 0.5 m')
    assert abs(float(page.input_value('[data-field="neighbors.0.z"]')) + 9.5) < 0.000003
    expect(page.locator('.tag.contact')).to_have_count(0)
    page.click('#undo')
    expect(page.locator('[data-field="neighbors.0.z"]')).to_have_value('-22')


def objects_and_badges(page):
    page.select_option('#preset', '2')
    expect(page.locator('#mast select, #editor select')).to_have_count(3)
    expect(page.locator('#badge-mode')).to_be_hidden()
    page.click('[data-action=quick-n][data-value="5"]')
    page.click('[data-group=neighborSize] > summary')
    field(page, 'neighbors.0.columns', 4)
    page.click('[data-group=neighbors] > summary')
    expect(page.locator('#badge-mode')).to_have_attribute('aria-pressed', 'true')
    page.mouse.move(909, 384)
    settle(page)
    focus = page.locator('.badge[data-window-id="N2-4F-W2"]')
    expect(focus).to_be_visible()
    page.mouse.click(909, 384)
    page.mouse.move(4, 4)
    settle(page)
    expect(focus).to_be_visible()
    expect(page.locator('[data-object=N2]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('[data-neighbor]')).to_have_value('N2')
    expect(page.locator('[data-field="neighbors.1.width"]')).to_be_visible()
    page.select_option('[data-neighbor]', 'N1')
    expect(page.locator('[data-object=N1]')).to_have_attribute('aria-pressed', 'true')
    page.select_option('#preset', '1')
    field(page, 'neighbors.0.floors', 12)
    field(page, 'neighbors.0.width', 30)
    field(page, 'b.total', 13)
    expect(page.locator('[data-action=merge]')).to_be_disabled()
    expect(page.locator('[data-output=mergeLimit]')).to_contain_text('12')
    field(page, 'b.total', 12)
    page.click('#pin')
    if not page.locator('[data-field="b.width"]').is_visible():
        page.click('[data-group=shape] > summary')
    field(page, 'b.width', 23.8)
    page.click('#reset')
    page.mouse.move(4, 4)
    settle(page)
    labels = page.locator('.badge:visible').all_text_contents()
    assert len(labels) <= 4 and '-47 分 ×9' in labels and '-47 分' in labels, labels
    page.click('#badge-mode')
    settle(page)
    assert page.locator('.badge:visible').count() > len(labels)


def history_gate(page, origin):
    page.route(origin + '/api/health', lambda r: r.fulfill(json={'aiConfigured': True}))
    page.reload()
    page.click('[data-action=quick-n][data-value="4"]')
    page.click('#assistant')
    old = solve(page)
    item = old['candidates'][0]
    chip = {k: item['evidenceAnchors'][0][k] for k in ('minute', 'mode', 'blockerPartId', 'windowId')}
    page.evaluate(DELAY_AI, dict(snapshotId=old['snapshotId'], sceneVersion=old['sceneVersion'],
                                recommendedCandidateId=item['candidateId'], summary='迟到的模拟回复', evidenceChips=[chip]))
    page.click('#dc-explain')
    page.wait_for_function('typeof window.pendingAI?.release === "function"')
    page.click('#undo')
    stale(page)
    assert page.evaluate('pendingAI.signal.aborted')
    expect(page.locator('#area b')).to_have_text('800')
    page.click('#redo')
    fresh = solve(page)
    assert fresh['sceneVersion'] == old['sceneVersion'] + 2
    assert fresh['snapshotId'] == old['snapshotId']
    page.evaluate('pendingAI.release()')
    settle(page)
    assert page.evaluate('pendingAI.delivered')
    expect(page.locator('#dc-comment')).to_be_empty()
    expect(page.locator('#dc-stale')).to_be_hidden()

    # Starting a slider edit cancels the pending reply before the thumb moves.
    # A pointer-down at the current thumb and invalid input do not advance the scene.
    page.click('#dc-explain')
    page.wait_for_function('typeof window.pendingAI?.release === "function"')
    slider = page.locator('[data-range="b.segments.1.n"]')
    slider.scroll_into_view_if_needed()
    rect = slider.bounding_box()
    ratio = slider.evaluate('el => (el.value - el.min) / (el.max - el.min)')
    x = rect['x'] + 7.5 + ratio * (rect['width'] - 15)
    y = rect['y'] + rect['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    assert page.evaluate('pendingAI.signal.aborted')
    stale(page)
    page.mouse.up()
    page.evaluate('pendingAI.release()')
    field(page, 'b.total', '2.5')
    expect(page.locator('#notice.error')).to_be_visible()
    expect(page.locator('[data-field="b.total"]')).to_have_value('4')
    same = solve(page)
    assert same['sceneVersion'] == fresh['sceneVersion'] and same['snapshotId'] == fresh['snapshotId']
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(rect['x'] + 10, y, steps=6)
    page.mouse.up()
    expect(page.locator('#area b')).not_to_have_text('720')
    page.click('#undo')
    expect(page.locator('#area b')).to_have_text('720')


def main():
    with offline_server() as origin, sync_playwright() as pw:
        for target in ['msedge', 'chromium']:
            browser, channel = launch_browser(pw, target)
            try:
                assert channel == target
                page = browser.new_page(viewport={'width': 1440, 'height': 900}, locale='zh-CN', service_workers='block')
                errors = []

                def guard(route):
                    if route.request.url.startswith(origin + '/') and '/api/ai/' not in route.request.url:
                        return route.continue_()
                    errors.append('unexpected request')
                    route.abort()

                page.route('**/*', guard)
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.set_default_timeout(8000)
                page.goto(origin)
                boundaries(page)
                objects_and_badges(page)
                history_gate(page, origin)
                assert not errors, errors
                print(channel, browser.version, 'drag, selection, dense badges, undo/redo and late reply OK', flush=True)
            finally:
                browser.close()


if __name__ == '__main__':
    main()
