// Explicit, local-only reuse of active catalog entries during AI review.
const LibraryMatch = (() => {
  'use strict';

  const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const unit = value => normalize(Model.unitLabel(normalize(value)));
  const number = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const positive = n => number(n) && n > 0;
  const fmt = n => Number(n.toPrecision(6)).toString();

  function candidates(state, item) {
    if (!positive(item.basisAmount) || !unit(item.unit) || !normalize(item.name)) return [];
    const matches = [];
    for (const food of Model.activeFoods(state)) {
      if (normalize(food.name) !== normalize(item.name)
          || unit(food.basis?.unit) !== unit(item.unit)
          || !positive(food.basis?.amount)) continue;
      // Preview in the estimate's original basis so the amount field and unit
      // remain unchanged. Persist via Model.addMeal's normal library path.
      const ratio = item.basisAmount / food.basis.amount;
      if (!positive(ratio)) continue;
      const nutrients = {};
      let valid = true;
      for (const key of Model.nutrientKeys) {
        const n = food.nutrients_per_basis?.[key];
        if (!number(n)) continue;
        if (!number(n * ratio)) { valid = false; break; }
        nutrients[key] = n * ratio;
      }
      // All-partial entries cannot form a valid EstimateText item; do not
      // pretend a known subtotal is an entire nutrient value.
      if (!valid || !Object.keys(nutrients).length) continue;
      matches.push({
        food, nutrients,
        token: Model.foodEditToken(state, food.food_id)
      });
    }
    return matches;
  }

  function candidateLabel(food) {
    const details = [food.food_id + ' · 第' + (food.revision ?? 1) + '版',
      '每 ' + fmt(food.basis.amount) + ' ' + Model.unitLabel(food.basis.unit)];
    const energy = food.nutrients_per_basis?.energy_kcal;
    if (number(energy)) details.push(fmt(energy) + ' kcal');
    else details.push('能量未知');
    if (food.brand) details.push(food.brand);
    if (food.flavor) details.push(food.flavor);
    if (food.basis.raw_or_cooked && food.basis.raw_or_cooked !== '未知') details.push(food.basis.raw_or_cooked);
    if (food.is_estimate) details.push('估算');
    return details.join(' · ');
  }

  function attach(node, item, update, onChange) {
    const matches = candidates(App.state, item);
    if (!matches.length) return;
    const original = { ...item.nutrients };
    const field = document.createElement('label');
    field.className = 'ei-field';
    const title = document.createElement('span');
    title.className = 'ei-label';
    title.textContent = '发现同名常吃食物 · 选择营养来源';
    const select = document.createElement('select');
    select.setAttribute('aria-label', item.name + ' · 选择营养来源');
    select.append(new Option('保留本次 AI 估算（默认）', ''));
    matches.forEach(({food}, index) => select.append(new Option(candidateLabel(food), String(index))));
    const hint = document.createElement('p');
    hint.className = 'ei-hint';
    hint.textContent = '仅匹配同名、同单位的本机食物；不会自动替换本次估算。';
    field.append(title, select, hint);
    const nutrition = node.querySelector('.ei-breakdown');
    node.insertBefore(field, nutrition);
    select.onchange = () => {
      const selected = select.value !== '' ? matches[Number(select.value)] : null;
      item.nutrients = selected ? {...selected.nutrients} : {...original};
      if (selected) {
        const { food, token } = selected;
        item.libraryMatch = { id: food.food_id, token };
        const partial = Model.nutrientKeys.some(key => !number(food.nutrients_per_basis?.[key])
          && number(food.known_nutrient_subtotals?.[key]));
        hint.textContent = '将采用常吃食物的营养；实际食用量不变，保留原备注。'
          + (partial ? ' 部分营养仅有已知小计，将按食用量保存小计，完整数值仍显示未知。' : '');
      } else {
        delete item.libraryMatch;
        hint.textContent = '仅匹配同名、同单位的本机食物；不会自动替换本次估算。';
      }
      update();
      onChange();
    };
  }

  // Reuse the canonical transaction for untouched estimates. When a user
  // chooses a catalog entry, save through the library path instead of
  // fabricating a second food revision from converted preview values.
  function save(state, draft) {
    const allItems = [...draft.foods, ...draft.meals.flatMap(meal => meal.items)];
    if (!allItems.some(item => item.libraryMatch)) return EstimateBatch.save(state, draft);

    const foods = Model.activeFoods(state);
    const selectedFoods = new Map();
    for (const item of allItems) {
      if (!item.libraryMatch || selectedFoods.has(item)) continue;
      const { id, token } = item.libraryMatch;
      const live = foods.find(f => f.food_id === id);
      if (!live || Model.foodEditToken(state, id) !== token
          || normalize(live.name) !== normalize(item.name)
          || unit(live.basis.unit) !== unit(item.unit)) {
        throw Error('「' + item.name + '」的常吃食物信息已变化，请返回后重新核对。');
      }
      // A different row in this batch may update the library after review.
      // The meal still uses the revision that the user actually selected.
      selectedFoods.set(item, JSON.parse(JSON.stringify(live)));
    }
    const catalog = EstimateBatch.catalog(state);
    const plan = EstimateBatch.planFoods(catalog, draft.foods.filter(item => !item.libraryMatch));
    const keyFor = item => EstimateBatch.planFoods(new Map(), [item]).selected.keys().next().value;
    const existing = new Set([...plan.selected.values()].filter(Boolean).map(food => food.food_id));
    for (const item of draft.foods) if (item.libraryMatch) existing.add(selectedFoods.get(item).food_id);

    const meals = draft.meals.map(meal => {
      if (!Model.validDay(meal.day)) throw Error('请选择有效的饮食日。');
      const at = Model.timeForDay(state, meal.day, meal.time);
      if (!meal.items.length) throw Error('每餐至少需要一道菜品。');
      const items = meal.items.map(item => {
        if (item.libraryMatch) {
          const saved = selectedFoods.get(item);
          const values = EstimateText.scale(item, item.eatenAmount);
          if (!values || !positive(item.eatenAmount)) throw Error('请核对实际食用量。');
          return {foodId:saved.food_id, foodSnapshot:saved, amount:item.eatenAmount};
        }
        return { name:item.name, nutrients:EstimateText.scale(item,item.eatenAmount), estimate:item };
      });
      return {day:meal.day, label:meal.label.trim() || '未分类', at, items, original:meal.items};
    });
    if (!meals.length && !plan.selected.size && !existing.size) throw Error('请至少选择一道菜记入饮食或存为常吃。');

    if (plan.additions.length) {
      const added = Model.addFoods(state, plan.additions.map(item => ({
        name:item.name, amount:item.basisAmount, unit:item.unit,
        nutrients:item.nutrients, notes:item.note, estimated:true
      })));
      added.forEach((food, i) => plan.selected.set(keyFor(plan.additions[i]), food));
    }
    for (const meal of meals) {
      const saved = Model.addMeal(state, meal);
      saved.foods.forEach((row, i) => {
        const item = meal.original[i];
        if (item.libraryMatch) {
          // Model resolves the reviewed snapshot, including revision, known
          // subtotals, source, uncertainty, and consumed quantity. Attach the
          // user's estimate remark without changing the original library.
          const note = item.note?.trim();
          if (note) {
            if (!Array.isArray(row.assumptions)) row.assumptions = row.assumptions ? [row.assumptions] : [];
            if (!row.assumptions.includes(note)) row.assumptions.push(note);
          }
        } else {
          const linked = plan.selected.get(keyFor(item));
          if (linked) {
            row.food_library_id = linked.food_id;
            row.food_library_revision = linked.revision ?? 1;
            row.source.food_library_id = linked.food_id;
          }
        }
      });
    }
    return {meals:meals.length, added:plan.additions.length, existing:existing.size};
  }

  // Count uses the same explicit-used catalog identities as the save path.
  function planFoods(index, items) {
    const plan = EstimateBatch.planFoods(index, items.filter(item => !item.libraryMatch));
    const ids = new Set([...plan.selected.values()].filter(Boolean).map(food => food.food_id));
    for (const item of items) if (item.libraryMatch) {
      ids.add(item.libraryMatch.id);
      plan.selected.set('library:' + item.libraryMatch.id, true);
    }
    return {...plan, existing:ids.size};
  }
  return {attach, save, planFoods, candidates};
})();
