# 食记安卓版

食记是一款在安卓手机本地记录饮食、体重和腰围的应用。日记、身体记录、常吃食物和备份都在手机本地。AI 估算通过系统浏览器完成 ChatGPT 授权，提交时向 OpenAI 发送本次说明、所选照片和补充问答。核对并确认后，食记才将所选餐次和常吃食物写入本机。

## 在手机上使用

已安装安卓版时，直接打开 APK，按系统提示更新。版本号为 1.3.0，versionCode 为 5，沿用原包名、签名和私有存储。

在日记页右下点「AI 估算」，确认打开浏览器即可用 ChatGPT 登录。在估算面板中，可以让食记自动选择模型和推理强度，也可以按账号当前支持的选项指定。手选模型和该模型的档位会保存在本机。面板显示准备使用的模型及档位，核对页还会展示服务返回的模型信息。目录或回包缺少档位时，会标明可确认的信息。

可以拍照、从系统相册分批多选，也可以只提交文字。点缩略图即可在食记内全屏查看。双指缩放，松开一指后还能继续平移。关闭、上一张、下一张和缩放控件固定在屏幕上。发送给模型的是相册或相机提供的原始文件，手机内用于查看的预览单独解码。支持 JPEG、PNG、WebP 和非动态 GIF。单次提交仍受服务端图片数、请求大小和模型能力限制。

开始估算后可以切换页面、返回桌面或关闭食记的界面。安卓前台服务接收结果，重新打开「AI 估算」可继续同一次任务。照片、饮食日、问答及核对进度存放在应用私有目录。如果系统强行停止整个应用或网络中断，食记会显示中断状态，只有点按重试才再次提交。

一次提交可以包含多餐和仅需收藏的食物。在结果中逐项核对餐次、食用量和「存为常吃」，点「确认保存」后写入本机。

点日记上方的「次日 04:00 换日」可以调整换日时间。新记录采用手机在录入时的时区，日记、趋势和统计都按同一换日规则显示。比如在 11 月 28 日的日记选 01:30，用默认规则会记录为实际 11 月 29 日 01:30，在 28 日明细里显示「次日 01:30」。改换日时间后，已经有实际时刻的餐次、体重和腰围也会重新归日。旧记录只记了日期时，会保留已有饮食日。换手机时区会保留历史记录原先的钟点。

记录餐食和 AI 估算都跟随日记选中的饮食日。今天默认当前时刻，补记其它日期默认 12:00。记录体重或腰围时，日期和时间指实际测量的时刻。日记的今天及趋势入口默认此刻，历史日记入口默认所选日期中午。

趋势页分别记住摄入能量、体重和腰围的时段。三者首次均显示全部日期，可以各自设置天数或起止日期。长按日记的餐次或已展开的菜品可进入编辑。删除后，底部的「撤销」保留三秒。

「数据」页可手动检查 GitHub 发布的正式版。每天首次打开也会检查。确认下载后，请到系统「下载」中点按 APK 覆盖安装。

首次使用安卓版时，可先在原来的 Edge 版食记「数据」页导出完整备份，再在安卓版「数据」页选择该 JSON 并确认导入。此后可继续使用同一格式迁移或备份日志、食物分组和自定义排序。

## 构建

Android 包名为 `cn.shiji.journal`。最低 Android 8.0，编译及目标 SDK 为 35。下面的命令在 Linux x86_64 或相同架构的 WSL 中运行。系统需有 Bash、Python 3、curl、zip、unzip、tar、OpenSSL 和 GNU coreutils。

在此源代码目录中运行下列命令，首次下载并校验指定版本的 OpenJDK 和 Android SDK。

```bash
export SHIJI_ANDROID_TOOLCHAIN="${XDG_CACHE_HOME:-$HOME/.cache}/shiji-android-sdk"
bash prepare-toolchain.sh "$SHIJI_ANDROID_TOOLCHAIN"
```

要给此版本的安装用户提供覆盖更新，请保留原包名，在 `app/src/main/AndroidManifest.xml` 增加 `android:versionCode`，同时设置新的 `android:versionName`。将单独保存的签名恢复码文件放在源码目录外，设置下面两个文件的实际路径。签名别名为 `shiji`。

```bash
export KEY_PASSWORD_FILE="/路径/食记-更新签名恢复码.txt"
bash build-apk.sh . ./out/食记.apk "/路径/更新签名备份/食记更新签名.p12" shiji
```

脚本会生成界面资源、编译 Java、打包、签名，并验证安装包和签名证书。第一次安装本版本的签名证书 SHA-256 为 `81e6cb4b6b866546cce738736513398d6a30e43642a6041a42b2375b889caf39`。

## 发布更新

正式版以版本号命名，如 `dist/Shiji-1.3.0.apk` 和标签 `v1.3.0`。公开项目包括源代码、界面资源、构建脚本、签名校验和已签名的 APK。签名文件和密码由维护者单独保管。

维护者在 `main` 上修改并审阅源代码，提高 Manifest 中的两个版本号。用原签名执行以下命令，脚本会重新生成界面、构建、验证、提交并推送该版本。

```bash
export SHIJI_RELEASE_KEYSTORE="/路径/食记更新签名.p12"
export KEY_PASSWORD_FILE="/路径/食记-更新签名恢复码.txt"
bash scripts/publish-release.sh
```

推送后 GitHub Actions 会验证包名、版本与签名，并把仓库中的 APK 原样附加到对应的 Release。已发布的同名文件会校验内容。下载页为 [GitHub Releases](https://github.com/NiuYihan1999/shiji-android/releases)。

## 修改入口

| 文件 | 内容 |
| --- | --- |
| `web/base.html` | 原离线版食记，含数据模型、食物库、日志、报表和导入导出 |
| `web/ai.js`、`web/ai.css`、`web/library-match.js` | 手机估算面板、照片、补充问答，以及核对时匹配食物库 |
| `web/diary_v11.*`、`web/foods_v11*`、`web/journal_ui.*` | 日期时间、日记与趋势、食物分组及多选、确认弹窗 |
| `web/time_model_v12.*`、`web/time_ui_v12.*` | 录入时区和实际钟点、换日设置、历史归日与显示 |
| `web/interface_v12.*`、`web/ai_v12.py` | 食物库多选和焦点、餐次标题与时间、估算核对信息 |
| `web/build.py`、`prepare-ui.py` | 把安卓交互接入原界面，重建随 APK 分发的 `assets/index.html` |
| `web/trends_v13.*`、`web/ui_v13.*`、`web/undo*v13.*` | 趋势范围、时间滚轮、数据页与删除撤销 |
| `web/ai_session_v13.py`、`EstimateSessions.java`、`EstimateService.java` | 恢复估算草稿、后台接收和核对保存 |
| `web/updates_v13.*`、`ReleaseUpdates.java` | 版本查询、下载确认与系统下载 |
| `MainActivity.java` | 本地界面、操作生命周期和系统浏览器 |
| `ChatAuth.java` | 官方授权、回调、加密凭证存储、刷新与退出 |
| `MealEstimator.java` | 套餐可用模型选择、估算请求、返回结果校验 |
| `JournalFiles.java`、`PhotoProvider.java`、`OriginalPhotos.java` | 系统相册、拍照、原图文件、预览与备份导出 |
| `PhotoViewer.java` | 应用内原生照片查看、缩放和平移 |

Java 源文件位于 `app/src/main/java/cn/shiji/journal/`。更改界面后，可用 `python3 prepare-ui.py` 单独重新生成本地页面。
