"""Manual live capture against `node server.js` on port 43763; costs provider calls.

Use --feasible or --negotiation. The page owns every request and UI transition.
Only the selected screenshot and sanitized observations go to a fresh tmp folder.
"""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys
from time import perf_counter

for name in ('DEBUG', 'PWDEBUG', 'NODE_DEBUG'):
    os.environ.pop(name, None)

from playwright.sync_api import expect, sync_playwright

ORIGIN = 'http://127.0.0.1:43763'
PROMPT = '住户代表说，所有窗户每天得晒够四个小时。投资方说，楼面底线是680平方米，能多留就多留。设计师说，以方案A为起点，南边不能动，只允许北退，不许减层。'
ALLOWED = ('health', 'ai/parse-constraints', 'solver/run', 'ai/explain-comparison', 'ai/negotiate-infeasible')
LEAK = re.compile(r'(?i)(?:authorization|bearer|api[_-]?key|sk-[\w-]{8,}|[a-z]:[\\/]|file:|https?:|/(?:users|home|mnt|root)/|[\w.-]+@[\w.-]+|\\\\[^\\]+\\[^\\]+)')


def require(ok):
    if not ok:
        raise ValueError('CHECK_FAILED')


def utc():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def safe(payload):
    data = json.dumps(payload, ensure_ascii=False, indent=2)
    require(not LEAK.search(data))
    return data


def summary(route, body):
    if route != 'solver/run' or 'error' in body:
        return body
    result = {k: body[k] for k in ('snapshotId', 'sceneVersion', 'status', 'stats')}
    if body['candidates']:
        result['selected'] = body['candidates'][0]
    else:
        result['infeasibleBoundary'] = body['infeasibleBoundary']
    return result


def capture(p, flow, attempts, directory, state):
    negotiation = flow == 'negotiation'
    area = 760 if negotiation else 680
    text = PROMPT.replace('680', str(area))
    seq = state['requests']
    pending = {}

    def save():
        (directory / 'capture.json').write_text(safe(state) + '\n', encoding='utf-8')

    def requested(req):
        if not req.url.startswith(ORIGIN + '/'):
            state['unexpected'] += 1
            return
        if not req.url.startswith(ORIGIN + '/api/'):
            return
        route = req.url[len(ORIGIN + '/api/'):]
        if route not in ALLOWED:
            state['unexpected'] += 1
            return
        entry = {'route': route, 'startedAtUtc': utc(), 'http': None}
        pending[req] = (entry, perf_counter())
        seq.append(entry)
        if route != 'health':
            request = req.post_data_json
            fields = ('sceneVersion', 'text', 'constraints', 'snapshotId', 'selectedCandidateId')
            projected = {k: request[k] for k in fields if k in request}
            safe(projected)
            entry['request'] = projected
        save()

    def finished(req):
        if req in pending:
            entry, start = pending.pop(req)
            entry.update(endedAtUtc=utc(), elapsedMs=round((perf_counter() - start) * 1000))
            save()

    def response_seen(res):
        if res.request in pending:
            pending[res.request][0]['http'] = res.status

    p.on('request', requested)
    p.on('requestfinished', finished)
    p.on('requestfailed', finished)
    p.on('response', response_seen)
    p.on('pageerror', lambda _: state.update(pageErrors=state['pageErrors'] + 1))
    p.set_default_timeout(12000)

    def call(route, action):
        state['stage'] = route
        for attempt in range(1, attempts + 1):
            prev = len(seq)
            with p.expect_response(ORIGIN + '/api/' + route, timeout=32000) as observed:
                action()
            rep = observed.value
            require(rep.finished() is None and len(seq) == prev + 1 and seq[-1]['route'] == route)
            row = seq[-1]
            body = rep.json()
            projected = summary(route, body)
            safe(projected)
            row.update(response=projected, attempt=attempt)
            save()
            print(route, rep.status, row.get('elapsedMs'), 'ms', flush=True)
            if rep.status == 200:
                return body
            if not (route.startswith('ai/') and rep.status == 502 and attempt < attempts):
                raise ValueError('HTTP_FAILURE')
            expect(p.locator('#dc-message')).to_be_visible()
            p.wait_for_timeout(3300)

    health = call('health', lambda: p.goto(ORIGIN + '/'))
    require(health.get('aiConfigured') is True and health.get('modelConfigured') == 'deepseek-flash')
    p.locator('#assistant').click()
    expect(p.locator('#dc-status')).to_have_text('AI 已就绪')
    if negotiation:
        p.locator('[data-example=B]').click()
    p.locator('#dc-text').fill(text)
    draft = call('ai/parse-constraints', p.locator('#dc-parse').click)
    state['stage'] = 'check-draft'
    c = draft['constraints']
    require(not draft['needsClarification'] and not draft['questions'] and not draft['unmappedPhrases'])
    require(c['maxFloorCut'] in (0, 2) and c == dict(basePlan='a', protectedWindowIds=[],
            minDirectMinutes=240, minArea=area, maxLossMinutes=None, lockedEdges=['S'],
            allowedActions=['north_setback'], maxFloorCut=c['maxFloorCut'], preference='preserve_area'))
    expect(p.locator('#dc-solve')).to_have_text('确认约束并求解')
    for key, value in c.items():
        field = p.locator(f'#dc-form [name="{key}"]')
        if isinstance(value, list):
            require(sorted(x.input_value() for x in field.all() if x.is_checked()) == sorted(value))
        else:
            expect(field).to_have_value('' if value is None else str(value))
    report = call('solver/run', p.locator('#dc-solve').click)
    state['stage'] = 'check-solve'
    require(seq[-1]['request']['constraints'] == c)
    require(draft['snapshotId'] == report['snapshotId'] and draft['sceneVersion'] == report['sceneVersion'])
    require(report['status'] == ('INFEASIBLE' if negotiation else 'FEASIBLE'))
    if negotiation:
        b = report['infeasibleBoundary']
        selected, sun = b['bestWithinArea'], b['bestMeetingSun']
        require(report['stats']['feasibleCount'] == 0)
        require((selected['area'], selected['gapToSunTargetMinutes'], sun['area'], sun['gapToMinArea']) == (800, 58, 706, 54))
    else:
        selected = report['candidates'][0]
        require((selected['area'], selected['worstWindow']['minutes']) == (706, 246))
    expect(p.locator('.dc-card').first).to_be_visible()
    route = 'ai/negotiate-infeasible' if negotiation else 'ai/explain-comparison'
    advice = call(route, p.locator('#dc-explain').click)
    state['stage'] = 'check-advice'
    request = seq[-1]['request']
    require(request['constraints'] == c and request['snapshotId'] == report['snapshotId'] == advice['snapshotId'])
    require(request['sceneVersion'] == report['sceneVersion'] == advice['sceneVersion'])
    expect(p.locator('#dc-comment')).to_contain_text('程序复算 · ' + advice['summary'])
    expect(p.locator('#dc-comment p')).to_contain_text('AI 建议 · ')
    if negotiation:
        require({o['boundaryCandidateId'] for o in advice['relaxationOptions']} == {selected['candidateId'], sun['candidateId']})
        expect(p.locator('.dc-link')).to_have_count(2)
        chips = selected['evidenceAnchors'][:5]
    else:
        require(request['selectedCandidateId'] == selected['candidateId'] == advice['recommendedCandidateId'])
        chips = advice['evidenceChips']
        require(chips and all(any(all(anchor[k] == v for k, v in chip.items()) for anchor in selected['evidenceAnchors']) for chip in chips))
    state['stage'] = 'verify-chip'
    index = min(range(len(chips)), key=lambda i: (chips[i]['mode'] != 'b', chips[i]['blockerPartId'] != 'P_TOP'))
    chip = chips[index]
    state['clicked'] = {k: chip[k] for k in ('windowId', 'minute', 'mode', 'blockerPartId')}
    p.locator('[data-do=chip]').nth(index).click()
    minute = chip['minute']
    label = {'P_BASE': '基座段', 'P_TOP': '顶段'}[chip['blockerPartId']]
    expect(p.locator('#point')).to_have_text(chip['windowId'])
    expect(p.locator('#scrub')).to_have_value(str(minute))
    expect(p.locator('#clock')).to_have_text(f'{minute // 60:02}:{minute % 60:02}')
    expect(p.locator(f'[data-mode={chip["mode"]}]')).to_have_attribute('aria-pressed', 'true')
    expect(p.locator('#dc-reading')).to_contain_text(label)
    expect(p.locator('#fan')).to_have_attribute('aria-pressed', 'true')
    expect(p.locator('#instant strong')).to_have_text('命中 · ' + label)
    expect(p.locator('#notice')).to_be_hidden()
    state['stage'] = 'frame'
    # Reopen the original utterance, then drag the native textarea handle.
    p.locator('#dc-request > summary').click()
    box = p.locator('#dc-text').bounding_box()
    x, y = box['x'] + box['width'] - 5, box['y'] + box['height'] - 5
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(x, y + 47, steps=10)
    p.mouse.up()
    expect(p.locator('#dc-text')).to_have_value(text)
    top = p.locator('#dc-request').bounding_box()['y']
    bottom = p.locator('[data-do=export]').bounding_box()
    body = p.locator('.dc-body').bounding_box()
    height = max(1150, round(body['y'] + bottom['y'] + bottom['height'] - top + 32))
    width = max(1700, round(height * 1.34))
    require(height < 2200)
    p.set_viewport_size({'width': width, 'height': height})
    p.mouse.move(26, 26)
    expect(p.locator('#dc-text')).to_be_in_viewport(ratio=1)
    expect(p.locator('.dc-card.selected')).to_be_in_viewport(ratio=1)
    expect(p.locator('#dc-notes')).to_be_in_viewport(ratio=1)
    expect(p.locator('#dc-comment')).to_contain_text(advice['summary'])
    expect(p.locator('#world')).to_be_visible()
    expect(p.locator('#tags .tlabel:visible').first).to_be_visible()
    require(not (state['unexpected'] or state['pageErrors'] or pending))
    safe(p.locator('body').inner_text())
    state.update(viewport=[width, height], stage='screenshot')
    save()
    data = p.screenshot(type='png', timeout=30000)
    path = directory / f'live-chain-{flow}.png'
    with path.open('xb') as image:
        image.write(data)
    state.update(stage='done', sha256=sha256(data).hexdigest(),
                 pixels=[int.from_bytes(data[i:i + 4], 'big') for i in (16, 20)])
    save()


def main():
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--feasible', dest='flow', action='store_const', const='feasible')
    modes.add_argument('--negotiation', dest='flow', action='store_const', const='negotiation')
    parser.add_argument('--attempts', type=int, choices=(1, 2, 3), default=1)
    args = parser.parse_args()
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    folder = Path('tmp') / f'live-m3-{args.flow}-{stamp}'
    folder.mkdir(parents=True, exist_ok=False)
    print(folder.as_posix(), flush=True)
    state = dict(flow=args.flow, channel='chromium', scale=1.5, attemptsAllowed=args.attempts,
                 stage='launch', requests=[], pageErrors=0, unexpected=0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            state['version'] = browser.version
            page = browser.new_page(viewport={'width': 1760, 'height': 1180}, locale='zh-CN',
                                    device_scale_factor=state['scale'])
            try:
                capture(page, args.flow, args.attempts, folder, state)
            finally:
                browser.close()
        print('OK', state['pixels'], state['sha256'])
        return 0
    except Exception as error:
        state['failure'] = type(error).__name__
        (folder / 'capture.json').write_text(safe(state) + '\n', encoding='utf-8')
        print('FAILED', state['stage'], state['failure'])
        return 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        print('FAILED: no exception details logged')
        sys.exit(1)
