"""Run against npm start: python test/browser_m15.py (external Playwright + Edge)."""
import os
import unittest
from playwright.sync_api import sync_playwright


class Studio(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(channel=os.getenv('BROWSER_CHANNEL', 'msedge'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.page = self.browser.new_page(viewport={'width': 1440, 'height': 900}, locale='zh-CN')
        self.addCleanup(self.page.close)
        self.page.set_default_timeout(4000)
        self.page.goto('http://127.0.0.1:' + os.getenv('PORT', '43151') + '/')
        self.page.locator('[data-handle=n]').wait_for()

    def settle(self):
        self.page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')

    def action(self, key, value=None):
        match = f'[data-value="{value}"]' if value is not None else ''
        self.page.locator(f'[data-action="{key}"]' + match).first.click()
        self.settle()

    def drag(self, key, dx, dy):
        rect = self.page.locator(f'[data-handle="{key}"]').bounding_box()
        x, y = rect['x'] + rect['width']/2, rect['y'] + rect['height']/2
        mouse = self.page.mouse
        mouse.move(x, y)
        mouse.down()
        mouse.move(x + dx, y + dy, steps=8)
        mouse.up()
        self.settle()

    def test_reselect_project_after_adding_second_neighbor(self):
        p = self.page
        p.select_option('#preset', '3')
        for op in ['add-neighbor', 'add-project', 'split', 'add-neighbor']:
            self.action(op)
        self.assertEqual(p.input_value('[data-neighbor]'), 'N2')
        self.action('segment', 'P_TOP')
        for view, expected in [('oblique', 'move n s e w floors'), ('section', 'n s floors')]:
            p.click(f'[data-view={view}]')
            self.settle()
            handles = p.locator('.gizmo:visible').evaluate_all('(els) => els.map(e => e.dataset.handle)')
            self.assertCountEqual(handles, expected.split(), view)
        pixels = p.locator('#scale').bounding_box()['width'] / float(p.inner_text('#scale').split()[0])
        self.drag('n', -4 * pixels, 0)
        self.assertEqual(float(p.input_value('[data-field="b.segments.1.n"]')), 4)
        self.assertEqual(p.inner_text('#area b'), '720')
        p.click('[data-view=plan]')
        self.settle()
        self.assertEqual(p.locator('.gizmo:visible').count(), 5)
        self.drag('move', 36, 0)
        self.assertNotEqual(float(p.input_value('[data-field="b.x"]')), 0)
        self.assertEqual(p.inner_text('#area b'), '720')
        for variant in ['before', 'a']:
            p.click(f'[data-mode={variant}]')
            self.assertEqual(p.locator('.gizmo').count(), 0)

    def test_selects_fit_long_options_and_keep_one_arrow(self):
        p = self.page
        p.select_option('#preset', '2')
        p.click('[data-group=site] > summary')
        p.click('[data-group=project] > summary')
        p.select_option('[data-neighbor]', 'N2')
        p.click('[data-group=neighborSize] > summary')
        for field, value in [('floors', '12'), ('columns', '6')]:
            control = p.locator(f'[data-field="neighbors.1.{field}"]')
            control.fill(value)
            control.press('Tab')
        p.click('[data-group=neighborSize] > summary')
        for width in [1024, 1280, 1440, 1920]:
            with self.subTest(width=width):
                p.set_viewport_size({'width': width, 'height': 900})
                self.settle()
                checks = p.locator('select').evaluate_all('''els => els.map(el => {
                  const css = getComputedStyle(el), ctx = document.createElement('canvas').getContext('2d');
                  ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
                  const fullWidth = ctx.measureText(el.selectedOptions[0].textContent).width;
                  const available = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
                  return css.appearance === 'none' && css.whiteSpace === 'nowrap' && fullWidth <= available + 1
                    && css.backgroundImage !== 'none' && css.backgroundRepeat === 'no-repeat'
                    && !el.parentElement.querySelector('[data-i=down]');
                })''')
                self.assertEqual(checks, [True, True, True])


if __name__ == '__main__':
    unittest.main()
