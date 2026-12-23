"""Exercise the actual journal and scheduler in a disposable Chromium profile."""
from argparse import ArgumentParser
from pathlib import Path

from playwright.sync_api import sync_playwright

asset = Path(__file__).resolve().parents[1] / "app/src/main/assets/index.html"
url = "https://appassets.androidplatform.net/assets/index.html"
parser = ArgumentParser(description=__doc__)
parser.add_argument("--chromium", help="Use a specific Chromium executable")
args = parser.parse_args()

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=args.chromium)
    try:
        page = browser.new_page(viewport={"width": 393, "height": 850})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route(url, lambda route: route.fulfill(content_type="text/html; charset=utf-8",
                                                  body=asset.read_bytes()))
        page.goto(url)
        page.wait_for_function("() => window.BackupData?.writable()")
        data_tab = page.locator('#mobile-nav [data-nav="data"]')
        data_tab.click()
        overview = page.locator(".data-layout > :first-child")
        menus = page.locator(".data-layout > details")
        assert overview.locator("h2").inner_text() == "本机数据"
        cards = overview.locator(".local-count button")
        assert cards.evaluate_all("buttons => buttons.map(button => button.dataset.nav)") == ["diary", "foods", "trend"]
        for destination in ("diary", "foods", "trend"):
            overview.locator(f'[data-nav="{destination}"] b').click()
            assert page.locator(f'#mobile-nav [data-nav="{destination}"][aria-current="page"]').is_visible()
            data_tab.click()
        assert overview.locator('[data-action="check-update"]').is_visible()
        assert "当前版本" in overview.locator('#release-update-status').inner_text()
        assert "保存位置" not in overview.inner_text() and "离线打开" not in overview.inner_text()
        assert menus.evaluate_all("rows => rows.map(row => row.dataset.dataSection)") == [
            "appearance", "export", "import", "settings", "cleanup"
        ]
        assert page.locator(".data-layout > *").count() == 6
        assert not page.locator(".data-layout > details[open]").count()
        saving = page.locator('details[data-data-section="export"]')
        saving.locator("summary").click()
        local = saving.locator('article[aria-label="本机"]')
        local.get_by_role("switch").wait_for()
        assert local.locator('[data-bk-action="backup"]').is_visible()
        assert saving.get_by_text("备份频率与保留规则", exact=True).is_visible()
        settings = page.locator('details[data-data-section="settings"]')
        assert not settings.locator('[data-bk-action="enable"],[data-bk-action="backup"]').count()
        recovery = page.locator('details[data-data-section="import"]')
        recovery.locator("summary").click()
        page.evaluate("App.render()")
        assert recovery.locator('[data-action="choose-import"]').is_visible()
        page.reload()
        page.wait_for_function("() => window.BackupData?.writable()")
        data_tab.click()
        assert menus.count() == 5 and not page.locator(".data-layout > details[open]").count()
        page.evaluate("""async () => {
          const add = name => JournalStore.change(s => Model.addFood(s, {
            name, amount:100, unit:'g', nutrients:{protein_g:3}
          }));
          const state = async () => (await ShijiBackup.status()).targets.find(t => t.id === 'local');
          const apply = async (doc, mode) => {
            const review = await BackupData.preview(doc);
            await BackupData.apply(review, mode, {expectedHash:review.expectedHash});
          };
          const check = (test, description) => { if (!test) throw Error(description); };
          await add('测试食物一');
          const one = await ShijiBackup.makeFull();
          await ShijiBackup.enable('local', true);
          await ShijiBackup.tick();
          await ShijiBackup.backupNow('local');
          await add('测试食物二');
          const two = await ShijiBackup.makeFull();
          await ShijiBackup.backupNow('local');
          const device = (await ShijiBackup.status()).device;
          const count = async () => (await ShijiBackup.versions('local',device)).length;
          check(!(await state()).pending, 'Initial full backup was not acknowledged');

          const reviewed = await BackupData.preview(one);
          check(!(await state()).pending, 'Preview changed the backup state');
          await BackupData.apply(reviewed,'restore',{expectedHash:reviewed.expectedHash});
          check((await state()).pending, 'Restoring different contents must mark pending');
          check((await ShijiBackup.makeFull()).state_sha256 === one.state_sha256,
                'Exact restore did not reproduce the original payload');
          const beforeVersions = await ShijiBackup.versions('local',device);
          check(beforeVersions.some(v=>v.protectedUntil && v.stateSha256 === two.state_sha256),
                'Missing durable pre-restore version');
          await ShijiBackup.backupNow('local');
          const saved = await count();
          await apply(one,'restore');
          check(!(await state()).pending && await count() === saved, 'Identical restore created a protection-only backup');
          await apply(one,'merge');
          check(!(await state()).pending && await count() === saved, 'Duplicate merge created a backup');

          await apply(two,'merge');
          check((await state()).pending, 'Adding new contents by merge must mark pending');
          await ShijiBackup.backupNow('local');
          await apply(two,'merge');
          check(!(await state()).pending, 'Repeating a merge changed the business state');

          const stale = await BackupData.preview(one);
          await add('预览后新增的测试食物');
          let rejected = false;
          try { await BackupData.apply(stale,'restore',{expectedHash:stale.expectedHash}); }
          catch (_) { rejected = true; }
          check(rejected && Model.activeFoods(App.state).length === 3,
                'A stale preview overwrote an intervening edit');
        }""")
        assert not errors, errors
        print("PASS exact restore and changed merge become pending, repeated merge is a no-op, "
              "restores keep protection and reject stale previews.")
    finally:
        browser.close()
