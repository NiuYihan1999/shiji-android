// The catalogue and calculation rules ship with the app. Ratios are always in
// carbohydrate, protein, fat order. They describe energy shares, not food weights.
const PlanBudget=(()=>{
  'use strict';
  const plans = [
    {
      id:'balanced', name:'日常均衡', intro:'谷物、蔬果、鱼蛋奶豆搭配着吃', ratios:[55,15,30],
      details:['一餐搭配主食、蔬菜和一种蛋白质来源。主食可用一部分全谷物或杂豆替代精制米面，鱼、蛋、奶、肉和豆制品轮换着吃。',
        '食记在中国成人宏量营养素参考范围内选择碳水 55%、蛋白质 15%、脂肪 30% 作为起点。默认热量用于维持日常活动，当天另记的运动单独加入预算。'],
      source:'国家卫生健康委《中国居民膳食营养素参考摄入量 第1部分：宏量营养素》（WS/T 578.1）。'
    },
    {
      id:'lighter', name:'温和减脂', intro:'保留主食和蛋白质，适度调整总量', ratios:[55,20,25],
      details:['控制总量时仍保留谷物、豆类、蛋奶和蔬菜。选择瘦肉、鱼和豆制品，用蒸煮、炖焖等做法减少额外用油。',
        '此预设采用 55% 碳水、20% 蛋白质和 25% 脂肪。只有同时有身高和体重、且成人 BMI 达到 24 时，才从估算维持量中最多下调 300 kcal。自动下调以 1500 kcal 为下限，维持估算更低时沿用维持值。300 kcal 是食记选取的温和起点。'],
      source:'国家卫生健康委《体重管理指导原则（2024年版）》限制能量饮食部分。'
    },
    {
      id:'training', name:'力量训练', intro:'为规律训练搭配主食和蛋白质', ratios:[50,25,25],
      details:['训练日保留充足主食，每餐搭配奶、豆、蛋、鱼或瘦肉。可以把蛋白质分到几餐，也可以把主食安排在训练前后。',
        '有体重资料时，食记用约 1.6 g/kg 蛋白质作为分配起点，根据推荐基础热量折算成整数供能比例，并限定在 15%–30%。脂肪预留 25%，其余分给碳水。体重未知时，蛋白质采用 25%。运动按记录另外计入预算。'],
      source:'美国国立卫生研究院膳食补充剂办公室《运动与运动表现》综述中的运动人群蛋白质参考范围。预设比例由食记换算。'
    },
    {
      id:'dash', name:'DASH 少盐', intro:'多选蔬果、全谷与低脂奶，少用盐', ratios:[55,18,27],
      details:['DASH 饮食强调蔬菜、水果、全谷物和低脂奶，也包括豆类、坚果、鱼和禽肉。日常可以少放盐和咸味酱料，比较包装食品标签上的钠含量。',
        '食记采用经典 DASH 研究使用的供能比例。选择这一方案会调整三大营养素预算。钠仍按食品实际录入的数值统计，可在日记的「营养合计」中查看。'],
      source:'美国国立心肺血液研究所《Your Guide to Lowering Your Blood Pressure with DASH》，经典 DASH 研究营养目标。'
    },
    {
      id:'mediterranean', name:'地中海饮食', intro:'以全谷、豆类、鱼和不饱和脂肪为主', ratios:[50,20,30],
      details:['日常以蔬果、豆类、全谷物和坚果为基础，常选鱼和海鲜。做饭时可用橄榄油等植物油，减少加工肉制品。',
        '地中海饮食主要描述食物的选择，没有统一的宏量营养素比例。食记用 50% 碳水、20% 蛋白质和 30% 脂肪来绘制进度条，可按自己的饮食习惯调整。'],
      source:'美国心脏协会《What is the Mediterranean Diet?》。'
    }
  ];
  const defaults = () => ({planId:'balanced',heightCm:null,weightKg:null,weightMode:'fixed',energyOverride:null,ratiosOverride:null});
  const validEnergy = value => Number.isFinite(value) && value>0 && value<=30000;
  function validateConfig(input){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('饮食计划格式无效。');
    const {planId,heightCm,weightKg,weightMode,energyOverride,ratiosOverride}=input;
    if(!plans.some(p=>p.id===planId))throw Error('无法识别饮食方案。');
    if(!['fixed','latest'].includes(weightMode))throw Error('请选择体重来源。');
    if(heightCm!==null&&!(Number.isFinite(heightCm)&&heightCm>0&&heightCm<=300))throw Error('请输入有效的身高（厘米），或留空。');
    if(weightKg!==null&&!(Number.isFinite(weightKg)&&weightKg>0&&weightKg<=700))throw Error('请输入有效的体重（千克），或留空。');
    if(energyOverride!==null&&!validEnergy(energyOverride))throw Error('每日基础热量应大于 0 且不超过 30000 kcal。');
    if(ratiosOverride!==null&&!(Array.isArray(ratiosOverride)&&ratiosOverride.length===3&&
       ratiosOverride.every(n=>Number.isFinite(n)&&n>=0&&n<=100)&&
       Math.abs(ratiosOverride.reduce((a,b)=>a+b,0)-100)<0.000001))throw Error('三项供能比例的合计必须为 100%。');
    return {planId,heightCm,weightKg,weightMode,energyOverride,ratiosOverride:ratiosOverride?.slice()??null};
  }

  function lastWeight(state,day){
    const rows=Model.measurements(state,'weight').filter(r=>Number.isFinite(r.weight_kg)&&r.weight_kg>0);
    // Use the most recent measurement available to that diary day. Undated
    // initial reports are only a fallback when it has no dated measurement.
    const inRange=rows.filter(r=>{
      const recorded=DietClock.effectiveDay(state,r);
      return recorded&&recorded<=day;
    });
    return (inRange.at(-1)||rows.filter(r=>!DietClock.effectiveDay(state,r)).at(-1))?.weight_kg??null;
  }

  function estimate(planId,height,weight){
    if(height===null&&weight===null)return {energy:2000,method:'未填写身高和体重时，使用成人营养标签通用参考 2000 kcal。“人类平均”表示使用通用参考，全球人均实际需要量没有统一数值。'};
    // Mifflin–St Jeor estimates resting energy. The app does not collect age
    // or sex: use an explicit 35-year reference and the mean of the two
    // equation intercepts. Separately logged exercise is not in this baseline.
    const h=height??164,w=weight??64.3;
    let energy=(10*w+6.25*h-5*35-78)*1.2;
    if(energy<1200||h<120||w<35)return {energy:2000,method:'这组资料超出食记通用成人估算的适用范围，暂用 2000 kcal 参考值。可手动填入适合自己的每日目标。'};
    const parts=['按 Mifflin–St Jeor 公式粗估。年龄按 35 岁，取男女公式均值，按少运动的日常活动乘 1.2。'];
    if(height===null)parts.push('未填身高，暂用参考身高 164 cm。');
    if(weight===null)parts.push('暂无体重，暂用参考体重 64.3 kg。');
    if(planId==='lighter'){
      if(height!==null&&weight!==null&&weight/(height/100)**2>=24){
        const adjusted=Math.min(energy,Math.max(1500,energy-300));
        parts.push('本方案从维持估算中下调约 '+Math.round(energy-adjusted)+' kcal。');
        energy=adjusted;
      }else parts.push('当前资料按维持热量估算。');
    }
    return {energy:Math.round(energy/10)*10,method:parts.join('')};
  }

  function evaluate(state,day,config){
    config=validateConfig(config??Model.planAt(state,day)?.plan??defaults());
    const plan=plans.find(p=>p.id===config.planId),latestWeight=lastWeight(state,day);
    const weight=config.weightMode==='latest'?latestWeight:config.weightKg;
    const result=estimate(plan.id,config.heightCm,weight);
    const recommendedEnergy=result.energy;
    let recommendedRatios=plan.ratios.slice();
    if(plan.id==='training'&&weight!==null){
      const protein=Math.max(15,Math.min(30,Math.round(1.6*weight*4/recommendedEnergy*100)));
      recommendedRatios=[75-protein,protein,25];
    }
    const ratios=config.ratiosOverride??recommendedRatios;
    const custom=config.ratiosOverride!==null;
    const reference=config.heightCm===null&&weight===null&&config.energyOverride===null;
    return {config,plan,latestWeight,weight,recommendedEnergy,baseEnergy:config.energyOverride??recommendedEnergy,
      ratios,recommendedRatios,reference,custom,label:(custom?'自定义':plan.name)+(reference?'（人类平均）':''),method:result.method};
  }
  function grams(energy,ratios){
    return ratios.map((r,i)=>energy*r/100/(i===2?9:4));
  }
  return {plans,defaults,validateConfig,validEnergy,evaluate,grams};
})();
