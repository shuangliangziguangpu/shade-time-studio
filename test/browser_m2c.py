"""Focused 2C checks. Run against the local offline server; never calls a provider."""
import os
from pathlib import Path
import unittest
from playwright.sync_api import sync_playwright, expect
from browser_support import launch_browser


class DecisionDrawer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser, cls.channel = launch_browser(cls.pw)
        cls.origin = 'http://127.0.0.1:' + os.getenv('PORT', '43151')
        cls.out = Path(os.getenv('M2_REVIEW_DIR', 'tmp/m2-review')).resolve()
        cls.out.mkdir(parents=True, exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.errors = []
        self.page = p = self.browser.new_page(viewport={'width': 1540, 'height': 960}, locale='zh-CN')
        self.addCleanup(p.context.close)
        p.set_default_timeout(6000)
        p.on('pageerror', lambda error: self.errors.append(str(error)))
        p.route('**/*', self.local_only)
        p.goto(self.origin)
        p.wait_for_selector('[data-handle=n]')
        p.click('#assistant')
        expect(p.locator('#decision')).to_be_visible()
        expect(p.locator('#evidence')).to_be_hidden()

    def local_only(self, route):
        url = route.request.url
        if url.startswith(self.origin + '/') and '/api/ai/' not in url:
            return route.continue_()
        self.errors.append('unexpected nonlocal or model request')
        route.abort()

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def settle(self):
        self.page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')

    def shot(self, name):
        p = self.page
        self.settle()
        self.assertTrue(p.evaluate('document.documentElement.scrollWidth <= innerWidth'))
        p.screenshot(path=self.out / (name + '.png'))

    def solve(self):
        with self.page.expect_response('**/api/solver/run') as response:
            self.page.click('#dc-solve')
        self.page.wait_for_selector('.dc-card')
        return response.value.json()

    def test_offline_preview_and_print(self):
        p = self.page
        expect(p.locator('#dc-parse')).to_be_disabled()
        self.shot('01-offline')
        report = self.solve()
        self.assertEqual(report['status'], 'FEASIBLE')
        expect(p.locator('#dc-stale')).to_be_hidden(timeout=500)
        p.locator('[data-do=preview]').first.click()
        expect(p.locator('#duration b')).to_have_text('246')
        expect(p.locator('#area b')).to_have_text('706')
        expect(p.locator('[data-row=a] .read b').first).to_have_text('182')
        expect(p.locator('#pin')).to_be_disabled()
        expect(p.locator('[data-handle]')).to_have_count(0)
        self.shot('02-preview')
        with p.expect_download() as download:
            p.click('[data-do=export]')
        html = self.out / 'brief.html'
        download.value.save_as(html)
        brief = self.browser.new_page(offline=True, locale='zh-CN')
        self.addCleanup(brief.context.close)
        brief.goto(html.as_uri())
        self.assertGreaterEqual(brief.locator('img').evaluate('el => el.naturalWidth'), 1600)
        expect(brief.locator('footer')).to_contain_text(report['snapshotId'])
        self.assertEqual(brief.locator('tbody tr').count(), 9)
        brief.pdf(path=self.out / 'brief.pdf', prefer_css_page_size=True, print_background=True)
        with brief.expect_download() as data:
            brief.locator('nav a').first.click()
        p.click('[data-do=restore]')
        expect(p.locator('#area b')).to_have_text('800')
        p.set_input_files('#file', data.value.path())
        expect(p.locator('#dc-message')).to_contain_text(report['snapshotId'])
        self.assertEqual(self.solve()['snapshotId'], report['snapshotId'])
        expect(p.locator('#area b')).to_have_text('706')

    def test_boundary_and_height(self):
        p = self.page
        p.click('[data-example=B]')
        report = self.solve()
        self.assertEqual(report['status'], 'INFEASIBLE')
        expect(p.locator('#dc-notes')).to_contain_text('瓶颈 N1-1F-W2', timeout=500)
        expect(p.locator('.dc-boundaries [data-do=preview]')).to_have_count(2)
        p.locator('[data-do=preview]').last.click()
        expect(p.locator('#area b')).to_have_text('706')
        self.shot('03-boundary')
        p.click('[data-action=height][data-value="0.9"]')
        expect(p.locator('#dc-stale')).to_be_visible()
        expect(p.locator('#dc-results')).to_be_hidden()
        expect(p.locator('#area b')).to_have_text('800')
        expect(p.locator('#duration b')).to_have_text('182')
        self.shot('04-stale')

    def test_export_restores_unpreviewed_edits_and_handles_capture_failure(self):
        p = self.page
        p.click('[data-action=quick-n][data-value="4"]')
        p.click('#fan')
        self.solve()
        expect(p.locator('#area b')).to_have_text('720')
        with p.expect_download() as download:
            p.click('[data-do=export]')
        expect(p.locator('#area b')).to_have_text('720', timeout=500)
        expect(p.locator('#pin')).to_be_enabled()
        expect(p.locator('#fan')).to_have_attribute('aria-pressed', 'false')
        expect(p.locator('.dc-card.selected')).to_have_count(0)
        expect(p.locator('[data-do=restore]')).to_have_count(0)
        self.assertIn('0 / 800 / 706', download.value.path().read_text(encoding='utf-8'))
        p.evaluate("() => { document.querySelector('#world').toDataURL = () => { throw Error('capture failed') } }")
        p.click('[data-do=export]')
        expect(p.locator('#dc-message')).to_contain_text('导出失败')
        expect(p.locator('#area b')).to_have_text('720')
        expect(p.locator('.dc-card.selected')).to_have_count(0)
        expect(p.locator('#fan')).to_have_attribute('aria-pressed', 'false')

    def test_export_keeps_existing_evidence_mode(self):
        p = self.page
        self.solve()
        p.locator('[data-mode-ref=a]').last.click()
        expect(p.locator('[data-mode=a]')).to_have_attribute('aria-pressed', 'true')
        before = p.inner_text('#dc-reading')
        with p.expect_download() as exported:
            p.click('[data-do=export]')
        self.assertIn('基线 A · N1-1F-W2', exported.value.path().read_text(encoding='utf-8'))
        self.assertEqual(p.inner_text('#dc-reading'), before)
        expect(p.locator('[data-mode=a]')).to_have_attribute('aria-pressed', 'true')
        expect(p.locator('.dc-card.selected')).to_have_count(1)
        expect(p.locator('[data-do=restore]')).to_be_enabled()

    def test_compact_layout_and_apply(self):
        p = self.page
        p.click('#dc-close')
        p.set_viewport_size({'width': 1024, 'height': 768})
        p.click('#assistant')
        for width in [1024, 1280, 1440, 1920]:
            p.set_viewport_size({'width': width, 'height': 800})
            self.assertEqual(p.locator('#decision select').evaluate_all('''nodes => nodes.map(el => {
                const css = getComputedStyle(el), ctx = document.createElement('canvas').getContext('2d');
                ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
                const available = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
                return css.appearance === 'none' && css.whiteSpace === 'nowrap' && css.backgroundImage !== 'none'
                  && css.backgroundRepeat === 'no-repeat' && [...el.options].every(o => ctx.measureText(o.text).width <= available + 1);
            })'''), [True, True])
            self.assertTrue(p.evaluate('''() => {
                const rect = id => document.getElementById(id).getBoundingClientRect();
                return rect('assistant').right <= innerWidth && rect('decision').width === 340 &&
                  rect('modes').right < rect('views').left && rect('world').right <= rect('decision').left;
            }'''), width)
        self.solve()
        p.locator('[data-do=preview]').first.click()
        p.locator('[data-do=apply]').first.click()
        expect(p.locator('#pin')).to_be_enabled()
        expect(p.locator('#area b')).to_have_text('706')
        expect(p.locator('[data-row=a] .read b').last).to_have_text('800')
        expect(p.locator('#dc-results')).to_be_hidden()
        p.click('#restore')
        expect(p.locator('#area b')).to_have_text('800')

    def test_translation_distinguishes_moved_area_from_net(self):
        p = self.page
        p.select_option('#preset', '2')
        p.click('[data-group=shape] > summary')
        x = p.locator('[data-field="b.x"]')
        x.fill('4')
        x.press('Tab')
        expect(p.locator('#area .delta')).to_have_text('0 ㎡')
        labels = p.locator('.tag.caption.muted, .tag.caption.added')
        self.assertEqual(labels.all_text_contents(), ['移出 336 ㎡', '移入 336 ㎡'])
        for view in ['oblique', 'plan', 'section']:
            p.click(f'[data-view={view}]')
            p.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
            visible = labels.evaluate_all("els => els.filter(e => getComputedStyle(e).visibility === 'visible').map(e => e.textContent)")
            self.assertTrue(all(t.startswith(('移出 ', '移入 ')) for t in visible))
            if view == 'plan':
                self.assertTrue(visible)
                self.shot('09-translation')

    def test_reference_label_and_single_row_actions(self):
        p = self.page
        p.click('[data-group=site] > summary')
        for threshold in [120, 180, 240]:
            p.click(f'[data-action=threshold][data-value="{threshold}"]')
            with self.subTest(threshold=threshold):
                self.assertEqual(p.inner_text('#worst > span').strip(), f'低于 {threshold} 分参考线')
        p.select_option('#preset', '2')
        with self.subTest(reset=True):
            self.assertEqual(p.inner_text('#worst > span').strip(), '低于 120 分参考线')
        for height in [720, 960]:
            p.set_viewport_size({'width': 1280, 'height': height})
            with self.subTest(height=height):
                self.assertTrue(p.locator('#dc-actions').evaluate('''row => {
                    const boxes = [...row.querySelectorAll('label')].map(e => e.getBoundingClientRect());
                    return boxes.length === 5 && boxes.every(b => b.top === boxes[0].top && b.height < 24)
                      && row.scrollWidth <= row.clientWidth;
                }'''))

    def test_all_selects_with_open_drawer(self):
        p = self.page
        p.select_option('#preset', '2')
        p.click('[data-group=site] > summary')
        p.click('[data-group=project] > summary')
        p.select_option('[data-neighbor]', 'N2')
        p.click('[data-group=neighborSize] > summary')
        for field, value in [('floors', '12'), ('columns', '6')]:
            control = p.locator('#ed-neighbors-1-' + field)
            control.fill(value)
            control.press('Tab')
        p.click('[data-group=neighborSize] > summary')
        p.select_option('[name=preference]', 'minimal_change')
        for width in [1024, 1051, 1120, 1121, 1190, 1280, 1440, 1920]:
            p.set_viewport_size({'width': width, 'height': 900})
            with self.subTest(width=width):
                self.assertEqual(p.locator('select').evaluate_all('''els => els.map(el => {
                    const css = getComputedStyle(el), ctx = document.createElement('canvas').getContext('2d');
                    ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
                    const available = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
                    return css.appearance === 'none' && css.whiteSpace === 'nowrap' && css.backgroundRepeat === 'no-repeat'
                      && css.backgroundImage === getComputedStyle(els[0]).backgroundImage
                      && css.backgroundImage.split('url(').length === 2 && css.backgroundSize === '14px 14px'
                      && css.backgroundPosition === getComputedStyle(els[0]).backgroundPosition
                      && css.backgroundPositionY === '50%' && css.paddingRight === '23px'
                      && css.textOverflow === 'ellipsis' && getComputedStyle(el.selectedOptions[0]).whiteSpace === 'nowrap'
                      && !el.parentElement.querySelector('[data-i=down]')
                      && [...el.options].every(o => ctx.measureText(o.text).width <= available + 1);
                })'''), [True] * 5)
                self.assertTrue(p.evaluate('document.querySelector("#assistant").getBoundingClientRect().right <= innerWidth'))
                if width == 1051:
                    self.shot('10-controls-1051')

    def test_evidence_and_drag(self):
        p = self.page
        report = self.solve()
        anchor = report['candidates'][0]['evidenceAnchors'][0]
        p.click('#fan')
        p.locator('[data-do=chip]').first.click()
        expect(p.locator('#point')).to_have_text(anchor['windowId'])
        expect(p.locator('#scrub')).to_have_value(str(anchor['minute']))
        expect(p.locator('#fan')).to_have_attribute('aria-pressed', 'true')
        expect(p.locator('#instant strong')).to_contain_text('基座段')
        self.shot('05-evidence')
        expect(p.locator('[data-handle]')).to_have_count(0)
        p.click('[data-do=restore]')
        self.settle()  # Restored handles are projected on the next render frame.
        rect = p.locator('[data-handle=move]').bounding_box()
        mouse = p.mouse
        x, y = rect['x'] + rect['width']/2, rect['y'] + rect['height']/2
        mouse.move(x, y)
        mouse.down()
        expect(p.locator('#dc-stale')).to_be_visible()
        mouse.move(x + 28, y + 8, steps=5)
        mouse.up()
        expect(p.locator('[data-do=chip]')).to_have_count(0)
        expect(p.locator('#pin')).to_be_enabled()

    def test_mock_gate_and_stale(self):
        p = self.page
        calls = []
        spec = dict(basePlan='a', protectedWindowIds=['N1-1F-W1', 'N1-1F-W2', 'N1-1F-W3'],
                    minDirectMinutes=240, maxLossMinutes=None, minArea=680, lockedEdges=['S'],
                    allowedActions=['north_setback', 'lower_floors'], maxFloorCut=2, preference='preserve_area')

        def fixture(route):
            req = route.request
            data = req.post_data_json
            calls.append(req.url.split('/')[-1])
            payload = dict(scene=data['scene'], sceneVersion=data['sceneVersion'], constraints=spec)
            # Ask only the local arithmetic endpoint for the expected binding.
            r = p.request.post(self.origin + '/api/solver/run', data=payload).json()
            reply = dict(snapshotId=r['snapshotId'], sceneVersion=r['sceneVersion'])
            if calls[-1] == 'parse-constraints':
                reply.update(constraints=spec, needsClarification=True, unmappedPhrases=['消防车道'], fieldSpans={}, questions=['是否只保护首层三扇窗？'])
            else:
                candidate = r['candidates'][0]
                chip = next(a for a in candidate['evidenceAnchors'] if a['mode'] == 'a' and a['blockerPartId'] == 'P_TOP')
                reply.update(recommendedCandidateId=candidate['candidateId'], summary='模拟程序事实。', focusSummary='建议先核对遮挡变化。', riskAdvice='权衡楼面代价。',
                             evidenceChips=[{k: chip[k] for k in ['windowId', 'minute', 'blockerPartId', 'mode']}])
            route.fulfill(json=reply)

        p.route(self.origin + '/api/health', lambda route: route.fulfill(json=dict(aiConfigured=True)))
        p.route(self.origin + '/api/ai/**', fixture)
        p.reload()
        # Keep fixture screenshots unmistakable even outside the test folder.
        p.add_style_tag(content='''#dc-status:after { content: "· 模拟回复"; color: #96541e; font-weight: bold }''')
        p.click('#assistant')
        p.fill('#dc-text', '请保留消防车道，保护北楼首层窗位。')
        p.click('#dc-parse')
        expect(p.locator('#dc-questions input')).to_be_visible()
        expect(p.locator('.dc-unmapped')).to_contain_text('消防车道')
        self.shot('07-mock-draft')
        expect(p.locator('#dc-solve')).to_have_text('确认约束并求解')
        p.click('#dc-solve')
        expect(p.locator('#dc-results')).to_be_hidden()
        p.locator('#dc-questions input').check()
        self.solve()
        expect(p.locator('#dc-stale')).to_be_hidden(timeout=500)
        p.click('#dc-explain')
        expect(p.locator('#dc-comment')).to_contain_text('核对遮挡')
        p.click('[data-do=chip]')
        expect(p.locator('[data-mode=a]')).to_have_attribute('aria-pressed', 'true')
        expect(p.locator('#instant strong')).to_contain_text('顶段')
        expect(p.locator('#duration b')).to_have_text('182')
        self.shot('08-mock-chip')
        p.locator('[data-do=preview]').last.click()
        expect(p.locator('#dc-comment')).to_be_empty()
        expect(p.locator('#duration b')).to_have_text('321')
        p.locator('[data-do=preview]').first.click()
        p.click('#dc-explain')
        expect(p.locator('#dc-comment')).to_contain_text('核对遮挡')
        p.click('[data-action=height][data-value="0.9"]')
        expect(p.locator('#dc-stale')).to_be_visible()
        expect(p.locator('[data-do=chip]')).to_have_count(0)
        expect(p.locator('#dc-questions input')).to_have_count(0)
        p.click('#dc-request summary')
        p.click('#dc-parse')
        expect(p.locator('#dc-questions input')).to_be_visible()
        p.select_option('#preset', '2')
        expect(p.locator('#dc-questions input')).to_have_count(0)
        expect(p.locator('#dc-stale')).to_be_visible()
        self.assertEqual(calls, ['parse-constraints', 'explain-comparison', 'explain-comparison', 'parse-constraints'])

    def test_negotiation_wrap_and_rejected_reply(self):
        p = self.page
        p.route(self.origin + '/api/health', lambda route: route.fulfill(json=dict(aiConfigured=True)))
        p.reload()
        p.click('#assistant')
        p.click('[data-example=B]')
        report = self.solve()
        boundary = report['infeasibleBoundary']['bestMeetingSun']
        summary = '本轮面积底线和日照要求存在冲突，建议双方先核对可调整的条件。'
        suggestion = '请设计方与邻楼住户共同确认保日照的前提，再讨论楼面底线。'
        route_path = self.origin + '/api/ai/negotiate-infeasible'
        p.route(route_path, lambda route: route.fulfill(json=dict(snapshotId=report['snapshotId'],
                sceneVersion=report['sceneVersion'], summary='模拟程序边界。', conflictDiagnosis=summary, relaxationOptions=[dict(
                    boundaryCandidateId=boundary['candidateId'], negotiationAdvice=suggestion)])))
        p.click('#dc-explain')
        expect(p.locator('#dc-comment')).to_contain_text(summary)
        expect(p.locator('.dc-link')).to_contain_text(suggestion)
        self.assertTrue(p.locator('.dc-body').evaluate('el => el.scrollWidth <= el.clientWidth'))
        p.route(route_path, lambda route: route.fulfill(status=502, json={'error': 'AI_PROTOCOL_REJECTED'}))
        p.click('#dc-explain')
        expect(p.locator('#dc-message')).to_contain_text('未通过事实核验')
        expect(p.locator('#dc-comment')).to_be_empty()
        expect(p.locator('.dc-facts')).to_contain_text('706 ㎡')
        expect(p.locator('[data-do=export]')).to_be_enabled()


if __name__ == '__main__':
    unittest.main()
