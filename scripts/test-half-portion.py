"""Check quantity shortcuts through the new-meal and edit-meal forms."""
from argparse import ArgumentParser
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

asset = Path(__file__).resolve().parents[1] / "app/src/main/assets/index.html"
origin = "https://appassets.androidplatform.net/assets/index.html"
parser = ArgumentParser(description=__doc__)
parser.add_argument("--chromium")
args = parser.parse_args()

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=args.chromium)
    try:
        page = browser.new_page(viewport={"width": 393, "height": 850}, has_touch=True)
        page.route(origin, lambda route: route.fulfill(content_type="text/html; charset=utf-8", path=asset))
        page.goto(origin)
        page.wait_for_function("() => !!App.state")
        assert page.evaluate("""() => App.mutate(s => {
          const juice=Model.addFood(s,{name:'苹果汁',amount:100,unit:'mL',nutrients:{energy_kcal:40,protein_g:2},
            portion_units:[{unit:'瓶',base_amount:280,unit_amount:1,default_amount:1}]});
          const bottle=PortionUnits.rebase(juice,'瓶');
          Model.addFood(s,{name:'瓶装果汁',...bottle.basis,nutrients:bottle.nutrients_per_basis,portion_units:bottle.portion_units});
          const old=Model.addFood(s,{name:'旧菜品',amount:1.5,unit:'个',nutrients:{energy_kcal:120}});
          delete old.portion_units;
        })""")
        page.locator('[data-action="entry"]').click()
        picker = page.locator('#sheet')
        portion = picker.get_by_label('实际食用量', exact=True)
        increase = picker.get_by_role('button', name='食用量加 1')
        decrease = picker.get_by_role('button', name='食用量减 1')
        selected = picker.locator('[data-portion-choice][aria-pressed=true]')
        picker.locator('.ef-food-option').filter(has_text='苹果汁').click()
        expect(selected).to_have_text('一份基准 · 100 mL')
        increase.click()
        expect(portion).to_have_value('101')
        expect(selected).to_have_count(0)
        decrease.click()
        expect(selected).to_have_text('一份基准 · 100 mL')
        picker.get_by_role('button', name='1 瓶', exact=True).click()
        increase.click()
        expect(portion).to_have_value('2')
        expect(picker.locator('.ef-preview')).to_contain_text('224 kcal')
        decrease.click()
        expect(selected).to_have_text('1 瓶')
        portion.fill('1.1')
        decrease.click()
        expect(portion).to_have_value('0.1')
        expect(picker.locator('.ef-picked-unit')).to_have_text('瓶')
        increase.click()
        expect(portion).to_have_value('1.1')
        decrease.click()
        decrease.click()
        expect(portion).to_have_value('0')
        expect(decrease).to_be_disabled()
        expect(picker.locator('[data-act=addFood]')).to_be_disabled()
        expect(picker.locator('.ef-preview')).to_contain_text('0 kcal')
        picker.locator('[type=submit]').click()
        expect(picker.locator('.ef-error')).to_contain_text('请先添加食物')
        increase.click()
        expect(portion).to_have_value('1')
        expect(picker.locator('.ef-error')).to_be_hidden()
        portion.fill('-2')
        expect(portion).to_have_value('0')
        portion.fill('')
        increase.click()
        expect(portion).to_have_value('1')
        half = picker.get_by_role('button', name='半份基准 · 50 mL', exact=True)
        half.click()
        half.click()
        expect(portion).to_have_value('50')
        expect(picker.locator('.ef-picked-unit')).to_have_text('mL')
        expect(selected).to_have_text('半份基准 · 50 mL')
        expect(picker.locator('.ef-preview')).to_contain_text('20 kcal')
        portion.fill('35')
        expect(selected).to_have_count(0)
        half.click()
        picker.locator('[type=submit]').click()
        expect(picker).not_to_be_visible()

        page.locator('.meal-row summary').click()
        page.locator('[data-edit-meal]').click()
        picker.locator('.ef-food-option').filter(has_text='瓶装果汁').click()
        picker.get_by_role('button', name='100 mL', exact=True).click()
        picker.get_by_role('button', name='半份基准 · 0.5 瓶', exact=True).click()
        expect(portion).to_have_value('0.5')
        picker.locator('[data-act=addFood]').click()
        picker.locator('.ef-food-option').filter(has_text='旧菜品').click()
        picker.get_by_role('button', name='半份基准 · 0.75 个', exact=True).click()
        increase.click()
        expect(portion).to_have_value('1.75')
        picker.locator('[data-act=addFood]').click()
        picker.locator('.ef-food-option').filter(has_text='瓶装果汁').click()
        decrease.click()
        expect(portion).to_have_value('0')
        picker.locator('[type=submit]').click()
        expect(picker).not_to_be_visible()
        page.reload()
        page.wait_for_function("() => !!App.state")
        items = page.evaluate("""() => Model.mealsOn(App.state,App.day)[0].foods.map(f =>
          [f.consumed_quantity.amount,f.consumed_quantity.unit,f.nutrients.energy_kcal,f.nutrients.protein_g])""")
        assert items == [[50, 'mL', 20, 1], [0.5, '瓶', 56, 2.8], [1.75, '个', 140, None]], items
        print("PASS quantity shortcuts and unit steps in new and edited meals, including fractions and zero")
    finally:
        browser.close()
