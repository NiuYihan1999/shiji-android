"""Exercise the packaged UI with browser preferences and a simulated Android host."""
from argparse import ArgumentParser
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

asset = Path(__file__).resolve().parents[1] / "app/src/main/assets/index.html"
url = "https://appassets.androidplatform.net/assets/index.html"
parser = ArgumentParser(description=__doc__)
parser.add_argument("--chromium", help="Use a specific Chromium executable")
args = parser.parse_args()

# Capture the initial theme as soon as the body exists, before the app finishes loading.
observe_start = """new MutationObserver((_, observer) => {
    if (!document.body) return;
    window.initialTheme = document.documentElement.dataset.theme || 'unset';
    observer.disconnect();
}).observe(document, {childList: true, subtree: true});"""

# Deliberately disagree with the browser's light preference on startup.
android_host = """window.ShijiAppearance = {
    getMode: () => sessionStorage.hostMode || 'system',
    isSystemDark: () => sessionStorage.hostTheme !== 'light',
    setMode(mode) { sessionStorage.hostMode = mode; }
};"""


def check_surface(locator, theme=None):
    """Check an opaque panel and its default text, independent of the exact palette."""
    expect(locator).to_be_visible()
    ink, paper = locator.evaluate("""el => {
        const style = getComputedStyle(el);
        function luminance(color) {
            const [r,g,b] = color.match(/[0-9.]+/g).map(n => Number(n)/255)
                .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
            return .2126*r + .7152*g + .0722*b;
        }
        return [luminance(style.color), luminance(style.backgroundColor)];
    }""")
    if theme:
        assert (paper < 0.18) == (theme == "dark"), (locator, paper, theme)
    assert (max(ink, paper)+0.05)/(min(ink, paper)+0.05) >= 4.5, (locator, ink, paper)


def exercise(browser, native):
    viewport = {"width": 393, "height": 852} if native else {"width": 320, "height": 640}
    page = browser.new_page(viewport=viewport, has_touch=True, is_mobile=True,
                            color_scheme="light" if native else "dark")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route(url, lambda route: route.fulfill(content_type="text/html; charset=utf-8", path=asset))
    if native:
        page.add_init_script(android_host)
    page.add_init_script(observe_start)
    menu = page.locator("#appearance-menu")
    nav = page.locator("#mobile-nav")

    def check(theme):
        expect(page.locator("html")).to_have_attribute("data-theme", theme)
        expect(page.locator("html")).to_have_css("color-scheme", theme)
        check_surface(nav, theme)

    def system_changed(theme, expected):
        if native:
            page.evaluate("t => { sessionStorage.hostTheme = t; ShijiTheme.sync(); }", theme)
        else:
            page.emulate_media(color_scheme=theme)
        # Allow the media change listener to run even when a fixed theme should persist.
        page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        check(expected)

    def check_selection(mode, theme):
        expect(menu).to_have_js_property("open", True)
        expect(menu.locator('[name="appearance-mode"]:checked')).to_have_value(mode)
        label = "夜间" if theme == "dark" else "日间"
        summary = "跟随系统 · " + label if mode == "system" else label
        expect(menu.locator("[data-appearance-summary]")).to_have_text(summary)
        check_surface(menu, theme)
        check_surface(menu.locator("input:checked + span"))

    def open_settings(mode, theme):
        page.wait_for_function("() => !!App.state")
        assert page.evaluate("window.initialTheme") == theme
        check(theme)
        nav.locator('[data-nav="data"]').click()
        expect(page.locator(".local-box + details#appearance-menu")).to_be_visible()
        expect(menu.locator("summary")).to_contain_text("外观设置")
        expect(menu).to_have_js_property("open", False)
        menu.locator("summary").click()
        check_selection(mode, theme)

    def choose(mode, label, theme):
        menu.get_by_role("radio", name=label, exact=True).click()
        if native:
            assert page.evaluate("sessionStorage.hostMode") == mode
        check(theme)
        check_selection(mode, theme)

    page.goto(url)
    open_settings("system", "dark")
    choose("light", "日间", "light")
    system_changed("light", "light")
    system_changed("dark", "light")
    page.reload()
    open_settings("light", "light")
    choose("dark", "夜间", "dark")
    system_changed("light", "dark")
    page.reload()
    open_settings("dark", "dark")
    choose("system", "跟随系统", "light")
    for tab in ("foods", "trend", "diary"):
        nav.locator(f'[data-nav="{tab}"]').click()
        check("light")

    # Updating the live palette must preserve even the nested calendar and unsaved form.
    page.locator('.measure-box[data-action="weight"]').click()
    sheet = page.locator("#sheet")
    weight = sheet.locator('[name="value"]')
    weight.fill("64.5")
    sheet.locator('input[type="date"]').click()
    calendar = page.locator("#sp-dialog")
    expect(calendar).to_be_visible()
    system_changed("dark", "dark")
    check_surface(calendar, "dark")
    check_surface(calendar.locator(".sp-day.selected"))
    calendar.get_by_text("取消", exact=True).click()
    check_surface(sheet, "dark")
    expect(weight).to_have_value("64.5")
    system_changed("light", "light")
    check_surface(sheet, "light")
    expect(weight).to_have_value("64.5")
    page.locator("#sheet-close").click()
    page.reload()
    open_settings("system", "light")
    assert not errors, errors
    page.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=args.chromium)
    try:
        exercise(browser, native=False)
        exercise(browser, native=True)
        print("PASS first theme, saved modes, live system changes and unsaved form in browser and Android mock")
    finally:
        browser.close()
