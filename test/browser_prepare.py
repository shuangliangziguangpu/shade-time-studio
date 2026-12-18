"""Run both installed browsers against a keyless loopback server."""
import json
from pathlib import Path

from playwright.sync_api import sync_playwright, expect
from browser_support import launch_browser
from browser_m2d import offline_server, settle


def saved_scene(page):
    with page.expect_download() as download:
        page.click('#save')
    return json.loads(Path(download.value.path()).read_text(encoding='utf-8'))['scene']


def wizard(page, kind):
    if page.locator('#builder-panel').is_hidden():
        page.click('#builder-tab')
    if not page.locator('#builder-wizard').evaluate('el => el.open'):
        page.click('#builder-wizard > summary')
    page.click(f'[data-builder-kind="{kind}"]')


def accept_card(page):
    expect(page.locator('#builder-confirm')).to_be_disabled()
    page.check('#builder-ack')
    page.click('#builder-confirm')
    expect(page.locator('#builder-card')).to_be_hidden()


def offline(page, capture):
    page.click('#assistant')
    expect(page.locator('#decision-tab')).to_have_attribute('aria-selected', 'true')
    page.click('#dc-close')
    page.select_option('#preset', '3')
    original = saved_scene(page)
    page.get_by_role('button', name='✦ 快速建楼 / AI 起步').click()
    expect(page.locator('#builder-tab')).to_have_attribute('aria-selected', 'true')
    expect(page.locator('#builder-send')).to_be_disabled()
    expect(page.locator('#builder-text')).to_be_disabled()
    expect(page.locator('#builder-ai-hint')).to_contain_text('离线向导')
    expect(page.locator('[data-builder-example]:disabled')).to_have_count(3)
    form = page.locator('#builder-form')
    wizard(page, 'edit_action')
    expect(form.locator('[data-edit]:disabled')).to_have_count(3)
    wizard(page, 'protect_scope')
    expect(form).to_contain_text('请先放置邻楼')
    wizard(page, 'draft_massing')
    form.locator('[name=width]').fill('20')
    form.locator('[name=depth]').fill('10')
    form.locator('[name=floors]').fill('3')
    form.locator('[name$=gapMeters]').fill('8')
    form.locator('[name$=floors]').last.fill('4')
    page.click('#builder-add-neighbor')
    west = form.locator('.builder-neighbor').last
    west.locator('[value=W]').check()
    west.locator('[name$=gapMeters]').fill('6')
    form.get_by_role('button', name='准备建楼草案').click()
    expect(page.locator('#builder-stats dd')).to_have_text(['3 栋', '600 ㎡', '21 扇', '2 扇'])
    expect(page.locator('#builder-worst')).to_contain_text('N1-1F-W2 · 27 分钟')
    expect(page.locator('#builder-params')).to_contain_text('程序默认')
    expect(page.locator('#builder-impact')).to_contain_text('将替换当前场景')
    expect(page.locator('#undo')).to_be_disabled()
    assert saved_scene(page) == original
    accept_card(page)
    applied = saved_scene(page)
    assert applied['a'] == applied['b'] and [floor['floors'] for floor in applied['b']['segments']] == [3]
    assert [row['face'] for row in applied['neighbors']] == ['S', 'E']
    expect(page.locator('#blank')).to_be_hidden()
    expect(page.locator('#area b')).to_have_text('600')
    page.keyboard.press('Control+z')
    expect(page.locator('#blank-builder')).to_be_visible()
    expect(page.locator('#preset')).to_have_value('3')
    assert saved_scene(page) == original
    page.keyboard.press('Control+Shift+z')
    assert saved_scene(page) == applied
    expect(page.locator('#mast select, #editor select')).to_have_count(3)
    if capture:
        page.click('#builder-wizard > summary')
        form.get_by_role('button', name='准备建楼草案').click()
        page.click('#fan')
        page.click('#sunframe')
        page.wait_for_timeout(900)
        expect(page.locator('.sun-tlabel:visible').first).to_be_visible()
        expect(page.locator('#tags .caption:visible').first).to_be_visible()
        expect(page.locator('#builder-confirm')).to_be_in_viewport()
        expect(page.locator('#notice')).to_be_hidden()
        review = Path('tmp/v23-review/b4-builder-tab.png')
        review.parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=review)

    wizard(page, 'edit_action')
    form.locator('[data-edit=ADD_ONE_TOP_FLOOR]').click()
    assert saved_scene(page) == applied
    accept_card(page)
    edited = saved_scene(page)
    assert edited['a'] == applied['a'] and edited['neighbors'] == applied['neighbors']
    assert edited['b']['segments'][0]['floors'] == 4
    page.keyboard.press('Control+z')
    assert saved_scene(page) == applied
    for action, floors in [('REMOVE_ONE_TOP_FLOOR', [2]), ('SPLIT_TOP_FLOOR', [2, 1])]:
        wizard(page, 'edit_action')
        form.locator(f'[data-edit={action}]').click()
        accept_card(page)
        changed = saved_scene(page)
        assert [part['floors'] for part in changed['b']['segments']] == floors
        assert changed['a'] == applied['a'] and changed['neighbors'] == applied['neighbors']
        page.keyboard.press('Control+z')
        assert saved_scene(page) == applied

    page.click('#decision-tab')
    page.fill('[name=minArea]', '512')
    prior_scope = page.locator('[name=protectedWindowIds]:checked').evaluate_all('els => els.map(el => el.value)')
    wizard(page, 'protect_scope')
    form.locator('[name=buildingId][value=N2]').check()
    form.locator('[name=groundOnly]').check()
    form.get_by_role('button', name='准备保护范围草案').click()
    expect(page.locator('#builder-summary')).to_contain_text('N2 首层 · 3 窗')
    accept_card(page)
    page.click('#decision-tab')
    checked = page.locator('[name=protectedWindowIds]:checked')
    assert checked.evaluate_all('els => els.map(el => el.value)') == [f'N2-1F-W{index}' for index in range(1, 4)]
    expect(page.locator('[name=minArea]')).to_have_value('512')
    page.keyboard.press('Control+z')
    assert checked.evaluate_all('els => els.map(el => el.value)') == prior_scope
    page.keyboard.press('Control+y')
    expect(checked).to_have_count(3)
    assert saved_scene(page) == applied

    wizard(page, 'seed_template')
    form.locator('summary').click()
    for name, value in [('city', '上海'), ('solarTerm', '冬至'), ('neighborFloors', '5'), ('projectFloors', '7')]:
        form.locator(f'[name={name}]').fill(value)
    form.locator('[data-template=T2]').click()
    expect(page.locator('#builder-summary')).to_have_text('校园双朝向场')
    expect(page.locator('#preset')).to_have_value('4')
    accept_card(page)
    expect(page.locator('#preset')).to_have_value('T2')
    campus = saved_scene(page)
    assert (campus['lat'], campus['lon'], campus['date']) == (31.23, 121.474, '2026-12-22')
    assert [row['floors'] for row in campus['neighbors']] == [5, 5]
    assert sum(part['floors'] for part in campus['b']['segments']) == 7
    page.keyboard.press('Control+z')
    assert saved_scene(page) == applied
    wizard(page, 'draft_massing')
    form.locator('[name=width]').fill('180')
    form.get_by_role('button', name='准备建楼草案').click()
    expect(page.locator('#builder-message')).to_contain_text('红线')
    expect(page.locator('#builder-card')).to_be_hidden()
    assert saved_scene(page) == applied
    form.locator('[name=width]').fill('20')
    form.get_by_role('button', name='准备建楼草案').click()
    page.check('#builder-ack')
    page.click('#redo')
    expect(page.locator('#builder-card')).to_be_hidden()
    expect(page.locator('#builder-confirm')).to_be_disabled()
    expect(page.locator('#builder-message')).to_contain_text('失效')


def mocked(page, origin):
    page.route(origin + '/api/health', lambda route: route.fulfill(json={'aiConfigured': True}))
    calls = []

    def prepare(route):
        data = route.request.post_data_json
        calls.append(data['text'])
        if '拒收' in data['text']:
            return route.fulfill(status=502, json={'error': 'AI_PROTOCOL_REJECTED'})
        draft = dict(intent=dict(kind='draft_massing', project={'floors': 3}, neighbors=[dict(side='N')]),
                     fieldSpans={'project.floors': '三层'}, unmappedPhrases=['古树'], needsClarification=True,
                     questions=['是否暂时搁置古树保护要求？'])
        value = page.evaluate('''async ([data,draft]) => {
          const {intentDigest,materializeIntent} = await import('/src/scene-draft.js');
          return {sceneVersion:data.sceneVersion,intentDigest:await intentDigest(data,draft),draft,
                  materialized:materializeIntent(data.scene,draft.intent)};
        }''', [data, draft])
        value['materialized'] = dict(sorted(value['materialized'].items()))
        if '错版' in data['text']:
            value['sceneVersion'] -= 1
        if '改写' in data['text']:
            value['materialized']['nextScene']['b']['x'] = 2
        return route.fulfill(json=value)

    page.route(origin + '/api/ai/prepare-intent', prepare)
    page.reload()
    page.select_option('#preset', '3')
    page.click('#blank-builder')
    page.click('[data-builder-example=mass]')
    expect(page.locator('#builder-text')).to_have_value('在大连大寒的空白沙盘建楼，拟建楼宽20米、深10米、三层，北侧邻楼间距12米。')
    assert not calls
    original = saved_scene(page)
    text = '从空白沙盘建楼，拟建楼三层，北侧邻楼，保留古树。'
    page.fill('#builder-text', text)
    page.click('#builder-send')
    expect(page.locator('#builder-origin')).to_have_text('AI 转译')
    page.click('#builder-evidence > summary')
    expect(page.locator('#builder-evidence blockquote')).to_have_text(text)
    expect(page.locator('#builder-evidence li')).to_contain_text('三层')
    expect(page.locator('#builder-clarify')).to_contain_text('古树')
    page.check('#builder-ack')
    expect(page.locator('#builder-confirm')).to_be_disabled()
    page.check('#builder-clarify input')
    assert saved_scene(page) == original
    page.click('#builder-confirm')
    expect(page.locator('#area b')).to_have_text('600')
    applied = saved_scene(page)
    page.click('#builder-request > summary')
    for suffix, expected in [('拒收', '未通过核验'), ('错版', '不一致'), ('改写', '不一致')]:
        page.fill('#builder-text', text + suffix)
        page.click('#builder-send')
        expect(page.locator('#builder-message')).to_contain_text(expected)
        expect(page.locator('#builder-card')).to_be_hidden()
        assert saved_scene(page) == applied
    page.evaluate('''() => {
      const local = window.fetch;
      window.fetch = async (url, options) => {
        const response = await local(url, options);
        if (url !== '/api/ai/prepare-intent') return response;
        const value = await response.json();
        return {ok:true, json:() => new Promise(resolve => {window.late = {signal:options.signal,
          release() { resolve(value); this.delivered = true; }};})};
      };
    }''')
    page.fill('#builder-text', text)
    page.click('#builder-send')
    page.wait_for_function('typeof window.late?.release === "function"')
    page.click('#undo')
    page.click('#redo')
    assert saved_scene(page) == applied and page.evaluate('late.signal.aborted')
    page.evaluate('late.release()')
    settle(page)
    assert page.evaluate('late.delivered') and len(calls) == 5
    expect(page.locator('#builder-card')).to_be_hidden()
    expect(page.locator('#builder-message')).to_contain_text('失效')


def main():
    with offline_server() as origin, sync_playwright() as pw:
        for target in ['msedge', 'chromium']:
            browser, channel = launch_browser(pw, target)
            try:
                assert channel == target
                page = browser.new_page(viewport={'width': 1700, 'height': 1000}, device_scale_factor=1.5,
                                        locale='zh-CN', service_workers='block')
                errors = []

                def guard(route):
                    if not route.request.url.startswith(origin + '/') or '/api/ai/' in route.request.url:
                        errors.append('unexpected request')
                        return route.abort()
                    route.continue_()

                page.route('**/*', guard)
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.set_default_timeout(9000)
                page.goto(origin)
                offline(page, capture=target == 'msedge')
                mocked(page, origin)
                assert not errors, errors
                print(channel, browser.version, 'offline wizard, scope/scene undo, AI confirmation, 502 and stale response OK', flush=True)
            finally:
                browser.close()


if __name__ == '__main__':
    main()
