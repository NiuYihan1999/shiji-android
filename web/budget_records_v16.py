"""Effective-dated diet plans and distinct exercise records."""
from pathlib import Path
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        if h.count(old)!=1:
            raise ValueError('budget records anchor: '+repr(old[:150])+' count '+str(h.count(old)))
        h=h.replace(old,new,1)
    rep("const timedTypes=new Set(['meal','weight','waist','custom_measurement']);","const timedTypes=new Set(['meal','weight','waist','custom_measurement','exercise']);")
    rep("r[r.type==='meal'?'occurred_at':'measured_at']", "r[['meal','exercise'].includes(r.type)?'occurred_at':'measured_at']")
    rep("if(['meal','weight','waist','custom_measurement'].includes(r.type))r.effective_diet_date", "if(['meal','weight','waist','custom_measurement','exercise'].includes(r.type))r.effective_diet_date")
    rep("for(const r of active)if(!['day_summary','custom_parameter','custom_measurement'].includes(r.type)){","for(const r of active)if(!['day_summary','custom_parameter','custom_measurement','diet_plan'].includes(r.type)){")
    rep("      }else if(x.type==='custom_parameter'){","      }else if(['exercise','diet_plan'].includes(x.type)){\n        validateBudgetRecord(x,path);\n      }else if(x.type==='custom_parameter'){")
    rep("if(format==='diet-log/1.0'||", "if(['diet-log/1.0','diet-log/1.1'].includes(format)||")
    rep("const expected=kind==='foods'?'food-library/1.0':'diet-log/1.0';","const expected=kind==='foods'?['food-library/1.0']:['diet-log/1.0','diet-log/1.1'];")
    rep("doc.format.schema===expected","expected.includes(doc.format.schema)")
    rep("doc.format===expected","expected.includes(doc.format)")
    rep("['meal','weight','waist','custom_parameter','custom_measurement'].includes(x.type)&&(!type||x.type===type)", "['meal','weight','waist','custom_parameter','custom_measurement','exercise'].includes(x.type)&&(!type||x.type===type)")
    rep("  function syncLogDates(s){","  function syncLogDates(s){\n    markBudgetSchema(s);")
    rep("  return {validateDoc,validateUndoDescriptor,restoreUndoDescriptor,customToken:canon,",""+(ROOT/'budget_records_v16.js').read_text()+"\n  return {validateDoc,validateUndoDescriptor,restoreUndoDescriptor,planAt,putPlan,exercisesOn,saveExercise,deleteExercise,customToken:budgetToken,")
    return h
