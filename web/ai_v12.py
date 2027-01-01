"""Keep the journal date and model selection visible in the estimate review."""
def enhance(h):
    def replace(old, new):
        nonlocal h
        if h.count(old) != 1:
            raise ValueError(f"AI review anchor changed: {old[:80]}")
        h = h.replace(old, new, 1)

    replace("      host.append(back, status, preview, footer, labels);",
            """      const modelSummary = el('p','ai-small ai-resolved',options.modelSummary || '服务未提供本次使用的模型信息。');
      host.append(back, modelSummary);
      if(options.timingCard) host.append(options.timingCard);
      host.append(status, preview, footer, labels);""")
    replace("const date = textInput('date', meal.day || defaultDay);",
            """const date = matchEnabled ? el('output','ai-review-day') : textInput('date', meal.day || defaultDay);
    date.value = meal.day || defaultDay;""")
    replace("inferredMeal = mealSection({label:'未分类', day:defaultDay, time:options.time || '', items:[]}, defaultDay, refreshCount);",
            "inferredMeal = mealSection({label:'未分类', day:defaultDay, time:options.time || '', items:[]}, defaultDay, refreshCount, true);")
    replace("估算仅供参考；检查日期、食用量和需要保存的项目。", "核对餐次、实际食用量和要加入常吃食物库的菜品。")
    return h
