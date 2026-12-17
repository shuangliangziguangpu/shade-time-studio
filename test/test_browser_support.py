"""Pure launch-selection checks without starting a browser or a server."""
import os
import unittest
from unittest.mock import Mock, patch
from playwright.sync_api import Error
if __package__:
    from .browser_support import launch_browser
else:
    from browser_support import launch_browser


class BrowserSelection(unittest.TestCase):
    @patch.dict(os.environ, {'BROWSER_CHANNEL': 'chrome'})
    def test_configured_channel(self):
        pw = Mock()
        self.assertEqual(launch_browser(pw), (pw.chromium.launch.return_value, 'chrome'))
        pw.chromium.launch.assert_called_once_with(channel='chrome')

    @patch.dict(os.environ, {'BROWSER_CHANNEL': ''})
    def test_edge_missing_falls_back_and_reports_chromium(self):
        pw = Mock()
        browser = object()
        pw.chromium.launch.side_effect = [Error('missing browser'), browser]
        self.assertEqual(launch_browser(pw), (browser, 'chromium'))
        self.assertEqual(pw.chromium.launch.call_args_list[0].kwargs, {'channel': 'msedge'})
        self.assertEqual(pw.chromium.launch.call_args_list[1].kwargs, {})

    def test_missing_chromium_is_not_silenced(self):
        pw = Mock()
        pw.chromium.launch.side_effect = Error('missing chromium')
        with self.assertRaises(Error):
            launch_browser(pw, 'chromium')
        pw.chromium.launch.assert_called_once_with()
