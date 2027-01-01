"""Exercise estimate recovery, progress and retries against an offline Android bridge."""
from argparse import ArgumentParser
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

asset = Path(__file__).resolve().parents[1] / "app/src/main/assets/index.html"
origin = "https://appassets.androidplatform.net/assets/index.html"
parser = ArgumentParser(description=__doc__)
parser.add_argument("--chromium")
args = parser.parse_args()

host = """() => {
  const image = {id:'photo',size:6000000,url:'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='};
  window.sample = {
    id:'offline', state:'running', revision:1, startedAt:Date.now()-65000, stage:'uploading',
    totalBytes:4194304, sentBytes:1048576,
    request:{day:App.day,time:'12:30',description:'午餐',images:[image],expectedModel:'offline-model'}
  };
  window.catalogCalls = [];
  window.submissions = [];
  window.ShijiNative = {
    isConnected:()=>true, estimateState:()=>JSON.stringify(sample),
    estimateProgress(id){
      if(sample.state!=='running'||sample.id!==id)return 'null';
      const {request,...live}=sample;
      return JSON.stringify(live);
    },
    models(id,force){
      catalogCalls.push(force);
      const models=[{slug:'offline-model',vision:true,efforts:[]}];
      const failure=window.catalogError;
      queueMicrotask(()=>ShijiAI.receive(id,!failure,failure||{models,autoVision:'offline-model'}));
    },
    estimateDraft(id,raw){
      sample.request=JSON.parse(raw);
      if(sample.request.resetResult)sample.state='draft';
      delete sample.request.resetResult;
      return this.estimateState();
    },
    estimate(){return JSON.stringify({error:'测试启动失败'});},
    estimateRetry(id,raw){
      submissions.push(JSON.parse(raw));
      Object.assign(sample,{state:'running',stage:'queued',startedAt:Date.now()});
      return this.estimateState();
    },
    estimateCancel(){
      if(window.cancelError)return JSON.stringify({error:cancelError});
      Object.assign(sample,{state:'completed',acceptedUnknown:false,result:{kind:'estimate',
        payload:{format:'shiji-estimate-v2',meals:[{items:[]}],foods:[]}}});
      return this.estimateState();
    }
  };
  ShijiAI.open();
}"""


def exercise_login(page):
    page.evaluate("""() => {
      window.calls=[];window.logged=true;window.registered=true;window.phase='waiting';
      window.pastes=[];window.pasteResult='invalid';
      const job=type=>id=>calls.push({type,id});
      Object.assign(ShijiNative,{
        login:job('login'),loginWithBrowser:job('browser'),relink:job('relink'),
        cancel:job('cancel'),logout:job('logout'),models:job('models'),
        isConnected:()=>logged,hasRegistration:()=>registered,loginStage:()=>phase,
        pasteLoginReturn(id){
          pastes.push(id);
          if(pasteResult==='accepted')window.phase='exchanging';
          return pasteResult;
        }
      });
      sample.state='draft';sample.revision++;
      ShijiAI.open();
    }""")
    account = page.locator(".ai-auth button")
    help_box = page.locator(".ai-login-help")
    summary = help_box.locator("summary")
    choose = help_box.get_by_text("选择浏览器登录", exact=True)
    relink = help_box.get_by_text("重新关联食记", exact=True)
    cancel = page.get_by_text("取消登录", exact=True)
    paste = page.get_by_text("粘贴返回地址", exact=True)
    notice = page.locator(".ai-status:not(.ai-progress)")
    accept = page.locator("#delete-accept")
    model = page.locator(".ai-model-row select")
    expect(help_box).to_be_hidden()
    expect(paste).to_be_hidden()
    account.click()
    assert page.evaluate("calls.map(c=>c.type)") == ["models", "cancel", "logout"]
    assert page.evaluate("calls[0].id===calls[1].id")
    page.evaluate("""logged=false;
      ShijiAI.receive(calls[2].id,false,'远端退出未完成');
      ShijiAI.receive(calls[0].id,true,{models:[{slug:'old'}],autoVision:'old'})""")
    expect(account).to_have_text("使用 ChatGPT 登录")
    expect(model).not_to_contain_text("old")
    expect(notice).to_have_text("远端退出未完成")
    account.click()
    expect(page.locator("#delete-title")).to_contain_text("前往浏览器登录")
    accept.click()
    expect(notice).to_contain_text("等待浏览器返回授权")
    expect(notice).to_contain_text("127.0.0.1")
    expect(paste).to_be_in_viewport(ratio=1)
    expect(cancel).to_be_in_viewport(ratio=1)
    paste.click()
    expect(page.locator("#delete-description")).to_contain_text("剪贴板")
    page.locator("#delete-cancel").click()
    assert page.evaluate("pastes") == []
    paste.click()
    accept.click()
    page.evaluate("ShijiAI.sessionChanged()")
    expect(notice).to_contain_text("不属于本次登录")
    expect(paste).to_be_enabled()
    summary.click()
    expect(choose).to_be_disabled()
    expect(relink).to_be_disabled()
    page.evaluate("window.pasteResult='accepted'")
    paste.click()
    accept.click()
    expect(notice).to_contain_text("正在换取登录凭证")
    assert page.evaluate("pastes.length===2&&pastes.every(id=>id===calls[3].id)")
    expect(paste).to_be_hidden()
    page.evaluate("window.phase='verifying';ShijiAI.sessionChanged()")
    expect(notice).to_contain_text("正在验证身份")
    cancel.click()
    expect(paste).to_be_hidden()
    assert page.evaluate("calls[3].type==='login'&&calls[4].type==='cancel'&&calls[3].id===calls[4].id")
    page.evaluate("delete ShijiNative.loginStage")
    choose.click()
    expect(page.locator("#delete-description")).to_contain_text("账号提示")
    accept.click()
    expect(cancel).to_be_visible()
    assert page.evaluate("calls[5].type") == "browser"
    page.evaluate("ShijiAI.receive(calls[3].id,false,'过期登录回调')")
    expect(notice).to_contain_text("等待浏览器返回授权")
    page.evaluate("""logged=true;ShijiAI.receive(calls[5].id,true,{connected:true});
      ShijiAI.receive(calls[6].id,true,{models:[{slug:'new'}],autoVision:'new'})""")
    expect(help_box).to_be_hidden()
    expect(model).to_contain_text("new")
    account.click()
    page.evaluate("logged=false;registered=false;ShijiAI.receive(calls[7].id,true,{connected:false})")
    expect(model).not_to_contain_text("new")
    summary.click()
    expect(relink).to_be_hidden()
    page.evaluate("registered=true;ShijiAI.open()")
    summary.click()
    relink.click()
    expect(page.locator("#delete-description")).to_contain_text("验证成功后才替换本机旧关联")
    page.locator("#delete-cancel").click()
    assert page.evaluate("calls.length") == 8
    relink.click()
    accept.click()
    expect(cancel).to_be_visible()
    assert page.evaluate("calls[8].type") == "relink"
    page.evaluate("logged=true;ShijiAI.receive(calls[8].id,true,{connected:true})")
    assert page.evaluate("calls[9].type") == "models"
    expect(page.locator(".ai-panel textarea").first).to_have_value("午餐")
    expect(page.locator(".ai-thumb")).to_have_count(1)


def exercise_follow_up(page):
    # Even a reply that finishes before the next progress poll must preserve
    # its overview and safe summary alongside the actual question.
    page.evaluate(host)
    page.evaluate("ShijiNative.hasPhotoTransport=()=>true")
    page.evaluate("""Object.assign(sample,{stage:'uploading',writePending:true,progressIdleMs:17000});
      ShijiAI.sessionChanged(true)""")
    expect(page.locator(".ai-progress")).to_contain_text("写入连接已停顿 17 秒")
    page.evaluate("""Object.assign(sample,{stage:'generating',progressIdleMs:0,overview:'一瓶牛奶',
      questionPreview:'喝了多',timing:{elapsedMs:124000,uploadMs:1900,waitMs:121000,
      prepareMs:600,receiveMs:500,headersReceived:true,uploadDone:true}});
      ShijiAI.sessionChanged(true)""")
    expect(page.locator(".ai-live-food")).to_contain_text("一瓶牛奶")
    expect(page.locator(".ai-live-question")).to_contain_text("喝了多")
    page.evaluate("""window.quickQuestion=()=>{
      Object.assign(sample,{state:'clarify',revision:sample.revision+1,
          result:{kind:'clarify',question:'喝了多少？',overview:'一瓶牛奶'},
          recap:{summary:'需要确认饮用量',deltaCount:1,events:[{type:'headers',ms:123500},
              {type:'output',ms:123980},{type:'completed',ms:124000}]},
          photoNotes:['每 100 mL 含 260 kJ。<b>不可执行</b>']});
      sample.request.description=''; sample.request.history=[];
      ShijiAI.sessionChanged();
    }; quickQuestion()""")
    expect(page.locator(".ai-overview")).to_be_in_viewport()
    expect(page.locator(".ai-question")).to_have_text("喝了多少？")
    page.locator(".ai-saved-summary summary").click()
    expect(page.locator(".ai-saved-summary p")).to_have_text("需要确认饮用量")
    resend = page.get_by_role("switch", name="重新发送照片")
    transport = page.locator(".ai-transport select")
    expect(transport).to_be_hidden()
    expect(resend).to_have_attribute("aria-checked", "false")
    expect(page.locator(".ai-privacy")).to_contain_text("照片识别内容")
    page.locator(".ai-photo-notes summary").click()
    expect(page.locator(".ai-photo-notes p")).to_contain_text("260 kJ")
    expect(page.locator(".ai-photo-notes b")).to_have_count(0)
    page.locator(".ai-timing summary").click()
    expect(page.locator(".ai-milestones")).to_contain_text("2:03.5")
    expect(page.locator(".ai-timing")).to_contain_text("不到 1 秒")
    page.locator(".ai-followup textarea").fill("250 毫升")
    page.evaluate("""() => {ShijiNative.estimate=(id,raw)=>{
      submissions.push(JSON.parse(raw));
      return JSON.stringify({error:'测试停止'});
    }}""")
    submit=page.locator(".ai-operations .primary:visible")
    submit.click()
    assert page.evaluate("""submissions.length===1&&submissions[0].usePhotoNotes===true&&submissions[0].legacyUpload===false
      &&submissions[0].history[0].answer==='250 毫升'&&!submissions[0].photoNotes""")
    resend.click()
    expect(transport).to_have_value("auto")
    transport.select_option("legacy")
    expect(resend).to_have_attribute("aria-checked", "true")
    expect(submit).to_contain_text("重发照片")
    submit.click()
    assert page.evaluate("submissions.length===2&&submissions[1].usePhotoNotes===false&&submissions[1].legacyUpload===true")
    resend.click()
    expect(transport).to_be_hidden()
    assert page.evaluate("sample.request.legacyUpload===false")
    page.evaluate("delete sample.photoNotes;delete sample.result.overview;delete sample.recap.summary;ShijiAI.open()")
    expect(resend).to_have_count(0)
    expect(page.locator(".ai-no-notes")).to_contain_text("再次发送 1 张")
    expect(page.locator(".ai-no-preview")).to_be_visible()
    expect(submit).to_contain_text("重发照片")
    page.evaluate("""Object.assign(sample,{state:'running',stage:'waiting',revision:77});
      ShijiAI.open();quickQuestion()""")
    expect(page.locator(".ai-overview")).to_contain_text("一瓶牛奶")
    page.locator(".ai-panel textarea[rows='4']").fill("重新描述")
    expect(page.locator(".ai-overview")).to_be_hidden()
    expect(page.locator(".ai-follow-photos")).to_be_hidden()


def exercise_photo_transport(page):
    page.evaluate(host)
    transport = page.locator(".ai-transport select")
    quick = page.get_by_role("switch", name="快速上传")
    shortcut = page.get_by_role("button", name="改用快速上传")
    progress = page.locator(".ai-progress")
    timing = page.locator(".ai-timing")
    retry = page.get_by_role("button", name="重新估算", exact=True)
    expect(transport).to_be_hidden()  # Older bridge.
    page.evaluate("""ShijiNative.hasPhotoTransport=()=>false;ShijiAI.open()""")
    expect(transport).to_be_hidden()
    page.evaluate("""ShijiNative.hasPhotoTransport=()=>true;
      Object.assign(sample,{progressIdleMs:17000,timing:{elapsedMs:20000,photoCount:1,transport:'engine'}});
      ShijiAI.open()""")
    expect(transport).to_be_disabled()
    expect(progress).to_contain_text("系统网络引擎")
    expect(progress).to_contain_text("超时后可改用快速上传")
    expect(shortcut).to_be_hidden()
    expect(transport.locator("option:checked")).to_contain_text("HTTP/1.1")
    page.evaluate("""Object.assign(sample,{stage:'connecting',sentBytes:0,progressIdleMs:0});
      Object.assign(sample.timing,{uploadMs:0,sentBytes:0,totalBytes:4194304});ShijiAI.sessionChanged(true)""")
    expect(progress).to_contain_text("等待系统开始读取上传数据")
    expect(progress).not_to_contain_text("/s")
    page.evaluate("""Object.assign(sample,{stage:'uploading',sentBytes:8192});
      sample.timing.uploadMs=2000;ShijiAI.sessionChanged(true)""")
    expect(progress).not_to_contain_text("/s")
    page.evaluate("sample.sentBytes=262144;ShijiAI.sessionChanged(true)")
    expect(progress).to_contain_text("平均写入 131.1 KB/s")
    page.evaluate("""Object.assign(sample,{state:'interrupted',message:'连接被重置（RESET）。'});
      ShijiAI.sessionChanged()""")
    expect(page.locator(".ai-status.is-error")).to_contain_text("RESET")
    expect(shortcut).to_be_visible()
    expect(quick).to_have_attribute("aria-checked", "false")
    timing.locator("summary").click()
    expect(timing).to_contain_text("手机已写入 0 B / 4.2 MB")
    assert page.evaluate("submissions.length===0")
    page.evaluate("""Object.assign(sample,{state:'failed',message:'请求被拒绝'});
      Object.assign(sample.timing,{protocol:'h2',httpStatus:413,headersReceived:true});
      ShijiAI.open()""")
    timing.locator("summary").click()
    expect(timing).to_contain_text("系统网络引擎 · HTTP/2 · HTTP 413")
    expect(timing).not_to_contain_text("没有收到首次响应")
    expect(shortcut).to_be_visible()
    page.evaluate("sample.timing.httpStatus=403;ShijiAI.open()")
    expect(shortcut).to_be_hidden()
    expect(transport).to_have_value("auto")
    transport.select_option("legacy")
    assert page.evaluate("sample.request.legacyUpload===true")
    page.evaluate("ShijiAI.open()")
    expect(transport).to_have_value("legacy")
    transport.select_option("auto")
    assert page.evaluate("sample.request.legacyUpload===false")
    transport.select_option("legacy")
    retry.click()
    assert page.evaluate("submissions.length===1&&submissions[0].legacyUpload===true")
    page.evaluate("""Object.assign(sample,{stage:'uploading',timing:{elapsedMs:48000,photoCount:1,
      transport:'legacy',protocol:'http/1.1',originalBytes:6000000}});ShijiAI.sessionChanged()""")
    expect(progress).to_contain_text("原连接 · HTTP/1.1")
    page.evaluate("""Object.assign(sample,{state:'interrupted',acceptedUnknown:true,message:'上传超时'});
      sample.timing.uploadStalled=true;ShijiAI.sessionChanged()""")
    expect(shortcut).to_be_in_viewport(ratio=1)
    expect(retry).to_be_in_viewport(ratio=1)
    timing.locator("summary").click()
    expect(timing).to_contain_text("原连接 · HTTP/1.1")
    expect(timing).to_contain_text("写入完成不代表服务已收齐")
    page.evaluate("""delete sample.timing.uploadStalled;sample.timing.stalledDuringWrite=true;
      delete sample.timing.transport;delete sample.timing.protocol;ShijiAI.open()""")
    expect(timing).not_to_contain_text("系统网络引擎")
    expect(timing).not_to_contain_text("原连接")
    assert page.locator(".ai-panel").evaluate("el=>el.scrollWidth<=el.clientWidth")
    page.evaluate("""window.saveDraft=ShijiNative.estimateDraft;window.cancelCalls=0;
      ShijiNative.estimateCancel=ShijiNative.cancel=()=>{cancelCalls++};
      ShijiNative.estimateDraft=()=>JSON.stringify({error:'测试保存失败'})""")
    shortcut.click()
    expect(page.locator(".ai-status.is-error")).to_have_text("测试保存失败")
    expect(quick).to_have_attribute("aria-checked", "false")
    expect(transport).to_have_value("legacy")
    page.evaluate("ShijiNative.estimateDraft=saveDraft;ShijiAI.open()")
    shortcut.click()
    expect(shortcut).to_be_hidden()
    expect(quick).to_have_attribute("aria-checked", "true")
    expect(transport).to_be_hidden()
    expect(page.locator(".ai-retry-hint")).to_contain_text("请点「重新估算」")
    expect(page.locator("#delete-accept")).to_be_hidden()
    assert page.evaluate("""sample.request.fastUpload===true&&sample.request.legacyUpload===false
      &&sample.state==='interrupted'&&submissions.length===1&&cancelCalls===0""")
    page.evaluate("ShijiAI.open()")
    expect(quick).to_have_attribute("aria-checked", "true")
    retry.click()
    expect(page.locator("#delete-description")).to_contain_text("可能再次占用额度")
    assert page.evaluate("submissions.length===1")
    page.locator("#delete-accept").click()
    expect(progress).to_contain_text("等待后台任务启动")
    assert page.evaluate("submissions.length===2&&submissions[1].fastUpload&&!submissions[1].legacyUpload")
    page.evaluate("""sample.state='failed';sample.timing.fastUpload=true;sample.timing.transport='legacy';
      ShijiAI.sessionChanged()""")
    quick.click()
    expect(transport).to_have_value("auto")
    expect(shortcut).to_be_hidden()
    expect(timing).not_to_contain_text("原连接")
    page.evaluate("""sample.timing.fastUpload=false;sample.timing.usedNotes=true;
      sample.photoNotes=['饮料'];sample.request.usePhotoNotes=true;ShijiAI.open()""")
    expect(shortcut).to_be_hidden()
    expect(transport).to_be_hidden()
    expect(timing).not_to_contain_text("快速上传")
    page.evaluate("sample.request.images=[];delete sample.photoNotes;ShijiAI.open()")
    expect(transport).to_be_hidden()
    expect(shortcut).to_be_hidden()


def exercise(browser, theme):
    page = browser.new_page(viewport={"width": 320, "height": 640}, color_scheme=theme)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/*", lambda route: route.fulfill(path=asset, content_type="text/html; charset=utf-8")
               if route.request.url == origin else route.abort())
    page.goto(origin)
    page.set_default_timeout(5000)
    page.wait_for_function("() => !!App.state")
    page.evaluate(host)
    progress = page.locator(".ai-progress")
    status = page.locator(".ai-status.is-error")
    submit = page.locator(".ai-operations .primary:visible")
    cancel = page.locator(".ai-operations .secondary")
    expect(progress).to_be_in_viewport(ratio=1)
    expect(progress).to_contain_text("25%")
    expect(progress).to_contain_text("已用 1:")
    page.evaluate("window.thumb=document.querySelector('.ai-thumb img');sample.sentBytes=3145728")
    # No broadcast or new revision. The polling path alone must update the counters.
    expect(progress).to_contain_text("75%")
    quick = page.get_by_role("switch", name="快速上传")
    expect(quick).to_be_disabled()
    expect(quick).to_have_attribute("aria-checked", "false")
    expect(page.locator(".ai-panel")).to_contain_text("图片编码后约 8.0 MB")
    for stage, text in [("preparing", "准备"), ("catalog", "模型列表"), ("connecting", "正在连接"),
                        ("waiting", "等待服务响应"), ("streaming", "等待模型计算"),
                        ("generating", "接收估算结果"), ("received", "返回格式")]:
        page.evaluate("value=>{sample.stage=value;ShijiAI.sessionChanged()}", stage)
        expect(progress).to_contain_text(text)
    page.evaluate("""Object.assign(sample,{stage:'waiting',waitLimitMs:360000,network:'available',
      idleMs:186000,progressIdleMs:186000,timing:{elapsedMs:190000,prepareMs:1000,uploadMs:3000,
      waitMs:186000,uploadDone:true,originalBytes:6000000,photoBytes:6000000,totalBytes:8010000,sentBytes:8010000}});
      ShijiAI.sessionChanged()""")
    expect(progress).to_contain_text("等待 3:06")
    expect(progress).to_contain_text("上限 6:00")
    expect(progress).to_contain_text("未收到首次响应")
    expect(page.locator(".ai-progress.is-quiet")).to_be_visible()
    page.evaluate("sample.network='offline';ShijiAI.sessionChanged()")
    expect(progress).to_contain_text("暂无可用网络")
    page.evaluate("""Object.assign(sample,{stage:'reasoning',idleMs:700,progressIdleMs:15000,network:'available',
       summary:'检查食物分量 <b>不会作为网页解析</b>'});
       sample.timing.headersReceived=true;ShijiAI.sessionChanged()""")
    expect(progress).to_contain_text("连接仍有数据")
    expect(progress).to_contain_text("15 秒未见新进展")
    expect(progress.locator(".ai-reasoning b")).to_have_count(0)
    progress.locator("summary").click()
    expect(progress.locator(".ai-reasoning p")).to_be_visible()
    page.evaluate("sample.idleMs=40000;ShijiAI.sessionChanged()")
    expect(progress).to_contain_text("40 秒未收到数据")
    page.evaluate("""Object.assign(sample,{idleMs:0,progressIdleMs:0,stage:'generating',outputChars:67,foodName:'米饭'});
      ShijiAI.sessionChanged()""")
    expect(progress).to_contain_text("已返回 67 字符")
    expect(progress).to_contain_text("米饭")
    expect(page.locator(".ai-progress.is-quiet")).to_have_count(0)
    expect(cancel).to_be_in_viewport(ratio=1)
    assert page.evaluate("submissions.length===0")
    page.evaluate("""delete sample.summary;delete sample.foodName;delete sample.outputChars;
      sample.timing.headersReceived=false;""")
    assert page.evaluate("thumb===document.querySelector('.ai-thumb img')")
    assert page.evaluate("catalogCalls") == []
    page.evaluate("""window.catalogError='获取模型目录超时';
      Object.assign(sample,{state:'interrupted',acceptedUnknown:true,message:'等待响应超时'});
      ShijiAI.sessionChanged()""")
    expect(status).to_be_in_viewport(ratio=1)
    expect(status).to_have_text("等待响应超时")
    expect(page.locator(".ai-phases .longest")).to_contain_text("等响应")
    page.locator(".ai-timing summary").click()
    expect(page.locator(".ai-timing")).to_contain_text("用同一张照片比较等待时间")
    page.locator(".ai-timing summary").click()
    expect(page.locator(".ai-model")).to_contain_text("获取模型目录超时")
    expect(submit).to_be_disabled()
    page.evaluate("window.catalogError=null")
    page.locator(".ai-model-row button").click()
    assert page.evaluate("catalogCalls") == [False, True]
    quick.click()
    expect(quick).to_have_attribute("aria-checked", "true")
    assert page.evaluate("sample.request.fastUpload")
    submit.click()
    expect(page.locator("#delete-description")).to_contain_text("可能再次占用额度")
    page.locator("#delete-cancel").click()
    assert page.evaluate("submissions") == []
    submit.click()
    page.locator("#delete-accept").click()
    expect(progress).to_contain_text("等待后台任务启动")
    assert page.evaluate("submissions[0].fastUpload")
    expect(quick).to_be_disabled()
    assert page.evaluate("submissions.map(s=>[s.description,s.images[0].id])") == [["午餐", "photo"]]
    page.evaluate("window.cancelError='暂时无法停止'")
    cancel.click()
    expect(status).to_have_text("暂时无法停止")
    expect(cancel).to_be_enabled()
    # A late cancellation returns the terminal receipt. A malformed meal must not lock the draft.
    page.evaluate("window.cancelError=null")
    cancel.click()
    expect(status).to_contain_text("无法核对")
    expect(page.locator(".ai-footer").get_by_text("清空本次内容")).to_be_enabled()
    expect(page.locator(".ai-panel textarea").first).to_have_value("午餐")
    expect(submit).to_be_enabled()
    submit.click()
    expect(page.locator("#delete-description")).to_contain_text("替换现有未保存的结果")
    page.locator("#delete-accept").click()
    expect(status).to_have_text("测试启动失败")
    # A valid reply still opens review. Reopening it must preserve unsaved edits.
    page.evaluate("""sample.revision++;sample.state='completed';
      Object.assign(sample.timing,{fastUpload:true,photoBytes:600000,headersReceived:true,receiveMs:1300});
      sample.result.payload.meals[0].items.push({name:'米饭',unit:'碗',basis_amount:1,
        eaten_amount:1,nutrients:{energy_kcal:200}});
      ShijiAI.sessionChanged()""")
    expect(page.locator("#sheet-title")).to_have_text("核对 AI 估算")
    page.locator(".ai-timing summary").click()
    expect(page.locator(".ai-timing")).to_contain_text("减少 90%")
    amount = page.locator(".ei-qty input").first
    amount.fill("1.5")
    page.get_by_text("返回补充描述", exact=True).click()
    page.get_by_text("继续核对已完成结果", exact=True).click()
    expect(amount).to_have_value("1.5")
    exercise_login(page)
    page.evaluate("sample.request.images=[];sample.state='draft';delete sample.timing;ShijiAI.open()")
    expect(quick).to_be_hidden()
    exercise_follow_up(page)
    exercise_photo_transport(page)
    assert not errors, errors
    page.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=args.chromium)
    try:
        for theme in ("light", "dark"):
            exercise(browser, theme)
    finally:
        browser.close()
