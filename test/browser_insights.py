"""Offline decision UI regressions. Run python -B test/browser_insights.py."""
from playwright.sync_api import sync_playwright, expect
from browser_support import launch_browser
from browser_m2d import offline_server, settle, solve
from browser_edit import field


def decisions(page, calls):
    page.click('#solve-window')
    checked = page.locator('[name=protectedWindowIds]:checked')
    expect(checked).to_have_count(1)
    expect(checked).to_have_value('N1-1F-W2')
    expect(page.locator('[name=minDirectMinutes]')).to_have_value('120')
    assert not calls
    page.select_option('#preset', '2')
    for scope, count in [('all', 24), ('first', 6), ('N2', 15), ('N1', 9)]:
        page.click(f'[data-scope={scope}]')
        expect(checked).to_have_count(count)
    assert not calls
    report = solve(page)
    assert report['candidates'][0]['building']['x'] == 4
    warning = page.locator('#dc-spillover')
    for text in ['76 → 147 分', '119 → 111 分', '4 窗低于 120 分', '单窗最大降幅 67 分']:
        expect(warning).to_contain_text(text)
    page.click('[data-do=inspect]')
    expect(page.locator('#dc-reading')).to_contain_text('N2-4F-W3')
    expect(page.locator('#duration b')).to_have_text('216')
    page.click('[data-do=protect]')
    expect(checked).to_have_count(24)
    expect(page.locator('#dc-results')).to_be_hidden()
    assert len(calls) == 1
    solve(page)
    expect(warning).to_have_count(0)
    page.select_option('#preset', '1')
    page.click('#dc-request summary')
    page.click('[data-example=B]')
    for code, field_name, value in [('RELAX_AREA', 'minArea', '706'), ('RELAX_SUN', 'minDirectMinutes', '182'),
                                    ('EXPAND_ACTIONS', None, None)]:
        report = solve(page)
        assert report['status'] == 'INFEASIBLE'
        count = len(calls)
        page.click(f'[data-relax={code}]')
        settle(page)
        expect(page.locator('#dc-message')).to_contain_text('已按边界回填')
        expect(page.locator('#dc-conditions')).to_have_attribute('open', '')
        expect(page.locator('#dc-results')).to_be_hidden()
        if field_name:
            expect(page.locator(f'[name={field_name}]')).to_have_value(value)
        else:
            expect(page.locator('[value=shift_ew]')).to_be_checked()
            expect(page.locator('[value=side_setback]')).to_be_checked()
        expect(page.locator('#dc-edges [value=S]')).to_be_checked()
        assert len(calls) == count
        page.click('#dc-request summary')
        page.click('[data-example=B]')


def custom(page, calls):
    page.select_option('#preset', 'T1')
    expect(page.locator('[name=basePlan]')).to_have_value('b')
    report = solve(page)
    assert report['candidates'][0]['area'] == 706
    expect(page.locator('.dc-card:visible')).to_have_count(5)
    page.locator('.dc-compact[data-id=CAND_05] [data-do=preview]').click()
    expect(page.locator('#area b')).to_have_text('700')
    page.locator('.dc-featured [data-do=preview]').click()
    expect(page.locator('#duration b')).to_have_text('246')
    expect(page.locator('.dc-versus')).to_contain_text('+106 ㎡')
    expect(page.locator('.dc-versus')).to_contain_text('+64 分')
    page.click('#schemes')
    page.fill('[name=schemeName]', '只保存已确认的 B')
    page.click('#scheme-library form button')
    expect(page.locator('#scheme-library li')).to_contain_text('A 600 ㎡ / B 800 ㎡')
    page.click('[data-close]')
    page.click('#dc-close')
    page.select_option('#preset', 'T2')
    page.click('[data-group=site] > summary')
    expect(page.locator('[data-city] option')).to_have_count(19)
    page.select_option('[data-city]', '乌鲁木齐')
    for width in [1024, 1280, 1440, 1920]:
        page.set_viewport_size({'width': width, 'height': 900})
        settle(page)
        assert page.locator('#mast select, #editor select').evaluate_all("""els => els.length === 3 && els.every(el => {
            const css = getComputedStyle(el), ctx = document.createElement('canvas').getContext('2d');
            ctx.font = css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily;
            const free = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
            return [...el.options].every(o => ctx.measureText(o.text).width <= free + 1);
        })"""), width
    page.click('[data-action=solar-term][data-value="2026-12-22"]')
    expect(page.locator('[data-field=date]')).to_have_value('2026-12-22')
    for minutes in [0, 1440]:
        field(page, 'threshold', minutes)
        expect(page.locator('#threshold-minutes')).to_have_text(str(minutes))
    field(page, 'threshold', 24.5)
    expect(page.locator('[data-field=threshold]')).to_have_value('1440')
    field(page, 'threshold', 155)
    expect(page.locator('#threshold-minutes')).to_have_text('155')
    count = len(calls)
    page.click('#assistant')
    page.click('#dc-use-threshold')
    expect(page.locator('[name=minDirectMinutes]')).to_have_value('155')
    assert len(calls) == count
    page.reload()
    page.click('#schemes')
    page.click('[data-load]')
    expect(page.locator('#area b')).to_have_text('800')
    expect(page.locator('#duration b')).to_have_text('182')
    expect(page.locator('#totals b')).to_have_text(['480', '321', '182'])
    page.click('#schemes')
    title = page.locator('#scheme-library li input')
    title.fill('加建原案')
    title.press('Tab')
    page.click('[data-close]')
    page.evaluate("""() => {
        const key = 'shadetime.schemes.v1', rows = JSON.parse(localStorage.getItem(key));
        const doc = JSON.parse(rows[0].json);
        doc.scene.b.width = 201;
        rows[0].json = JSON.stringify(doc);
        localStorage.setItem(key, JSON.stringify(rows));
    }""")
    page.click('#schemes')
    expect(title).to_have_value('加建原案')
    page.click('[data-load]')
    expect(page.locator('#scheme-library [role=status]')).to_contain_text('宽度')
    expect(page.locator('#area b')).to_have_text('800')
    page.once('dialog', lambda dialog: dialog.accept())
    page.click('[data-delete]')
    expect(page.locator('#scheme-library li')).to_have_count(0)


def main():
    with offline_server() as origin, sync_playwright() as pw:
        for target in ['msedge', 'chromium']:
            browser, channel = launch_browser(pw, target)
            try:
                assert channel == target
                page = browser.new_page(viewport={'width': 1540, 'height': 960}, locale='zh-CN', service_workers='block')
                errors, calls = [], []

                def guard(route):
                    url = route.request.url
                    if not url.startswith(origin + '/') or '/api/ai/' in url:
                        errors.append('unexpected request')
                        return route.abort()
                    if url.endswith('/api/solver/run'):
                        calls.append(url)
                    route.continue_()

                page.route('**/*', guard)
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.set_default_timeout(7000)
                page.goto(origin)
                decisions(page, calls)
                custom(page, calls)
                assert not errors, errors
                print(channel, browser.version, 'spillover, manual patches, templates and storage OK', flush=True)
            finally:
                browser.close()


if __name__ == '__main__':
    main()
