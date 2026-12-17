"""Replay the accepted, sanitized business bodies; never contact a provider."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from browser_support import launch_browser
from browser_m2d import offline_server, solve, jump, settle, OUT


def replay(browser, origin):
    data = json.loads(Path('docs/evidence/m2/business.json').read_text(encoding='utf-8'))
    comparison, _, conflict = data['records'][2:]
    page = browser.new_page(viewport={'width': 1540, 'height': 1080}, locale='zh-CN', service_workers='block')
    page.set_default_timeout(6000)
    errors, delivered = [], []
    expected = [comparison['route']]

    def handle(route):
        url = route.request.url
        if url == origin + '/api/health':
            return route.fulfill(json={'aiConfigured': True})
        for entry in (comparison, conflict):
            if url != origin + '/api/' + entry['route']:
                continue
            request = route.request.post_data_json
            recorded = entry['response']
            if (request['snapshotId'] != recorded['snapshotId'] or request['constraints'] != entry['constraints']
                    or request.get('selectedCandidateId') != entry.get('selectedCandidateId')):
                errors.append('snapshot mismatch')
                return route.abort()
            # sceneVersion is a monotone local tab counter, not part of the hash.
            delivered.append(entry['route'])
            payload = {**recorded, 'sceneVersion': request['sceneVersion']}
            # Historical free-text replies only exist in this isolated replay.
            if 'relaxationOptions' in payload:
                payload['relaxationOptions'] = [
                    dict(boundaryCandidateId=o['boundaryCandidateId'], negotiationAdvice=o['suggestion'])
                    for o in recorded['relaxationOptions']]
            return route.fulfill(json=payload)
        if url.startswith(origin + '/') and '/api/ai/' not in url:
            return route.continue_()
        errors.append('unexpected request')
        route.abort()

    page.route('**/*', handle)
    page.on('pageerror', lambda _: errors.append('page error'))
    page.goto(origin)
    page.add_style_tag(content='#dc-status:after {content:"· M2 历史离线回放";color:#96541e}')
    page.click('#assistant')
    page.click('.dc-windows summary')
    for box in page.locator('[name=protectedWindowIds]').all():
        if box.is_checked():
            box.uncheck()
    page.locator('[value=lower_floors]').uncheck()
    page.fill('[name=maxFloorCut]', '0')
    for index, entry in enumerate((comparison, conflict)):
        if index:
            page.click('#dc-conditions summary')
            page.fill('[name=minArea]', '760')
        report = solve(page)
        reply = entry['response']
        assert report['snapshotId'] == reply['snapshotId'] and report['status'] == entry['status']
        if not index:
            page.locator(f'.dc-card[data-id="{entry["selectedCandidateId"]}"] [data-do=preview]').click()
        else:
            # M2's integer boundary has been superseded. Never show its
            # historical advice alongside a different M3 candidate.
            bound = report['infeasibleBoundary']
            ids = [bound[k]['candidateId'] for k in ('bestWithinArea', 'bestMeetingSun')]
            if ids != [o['boundaryCandidateId'] for o in reply['relaxationOptions']]:
                assert bound['bestMeetingSun']['area'] > entry['facts']['options'][1]['area']
                expect(page.locator('#dc-comment')).to_be_empty()
                print('M2 negotiation boundary superseded, replay withheld')
                continue
            expected.extend([conflict['route']] * 2)
        page.click('#dc-explain')
        expect(page.locator('#dc-comment')).to_contain_text(reply['summary'])
        if not index:
            for i, chip in enumerate(reply['evidenceChips']):
                jump(page, chip, i)
        else:
            expect(page.locator('.dc-link')).to_have_count(2)
        settle(page)
        assert page.locator('.dc-body').evaluate('el => el.scrollWidth <= el.clientWidth')
        name = 'negotiation' if index else 'comparison'
        page.screenshot(path=OUT / f'replay-{name}.png')
        with page.expect_download() as download:
            page.click('[data-do=export]')
        html = OUT / f'replay-{name}.html'
        download.value.save_as(html)
        printed = browser.new_page(offline=True, locale='zh-CN')
        try:
            printed.goto(html.resolve().as_uri())
            expect(printed.locator('.finding')).to_contain_text(reply['summary'])
            printed.pdf(path=OUT / f'replay-{name}.pdf', prefer_css_page_size=True, print_background=True)
        finally:
            printed.context.close()
        if index:
            for i, option in enumerate(reply['relaxationOptions']):
                if i:
                    page.click('#dc-explain')
                page.locator('.dc-link').nth(i).click()
                expect(page.locator('.dc-card.selected')).to_have_attribute('data-id', option['boundaryCandidateId'])
        print(name, reply['snapshotId'], 'OK')
    assert not errors and delivered == expected
    page.context.close()


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions must be enabled')
    OUT.mkdir(exist_ok=True, parents=True)
    with offline_server() as local, sync_playwright() as pw:
        browser, _ = launch_browser(pw)
        try:
            replay(browser, local)
        finally:
            browser.close()
