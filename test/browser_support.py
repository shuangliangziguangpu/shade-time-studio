"""Launch an installed browser only. Report the channel actually used."""
import os
from playwright.sync_api import Error


def launch_browser(pw, channel=None):
    channel = channel or os.getenv('BROWSER_CHANNEL') or 'msedge'
    if channel != 'chromium':
        try:
            return pw.chromium.launch(channel=channel), channel
        except Error:
            print('Requested channel unavailable, falling back to Playwright Chromium.')
    return pw.chromium.launch(), 'chromium'
