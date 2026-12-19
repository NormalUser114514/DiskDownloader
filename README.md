# 网盘下载助手（DiskDownloader）

> **真正需要安装到浏览器的脚本是 [`DiskDownloader.user.js`](./DiskDownloader.user.js)。** 仓库里的 `tests/`、`package.json`、`package-lock.json` 是开发和测试文件，不需要安装。

## 快速开始

1. 在浏览器中安装 **Tampermonkey**（推荐 Beta 版）或 **Violentmonkey**。
2. 安装脚本：打开 [`DiskDownloader.user.js`](./DiskDownloader.user.js)，点击 GitHub 页面上的 **Raw**，按脚本管理器提示安装；也可以新建用户脚本后粘贴该文件的全部内容。
3. 在浏览器中登录 **百度网盘** 或 **夸克网盘**。
4. 打开分享页（形如 `https://pan.baidu.com/s/...` 或 `https://pan.quark.cn/s/...`），点击右下角的 **“网盘下载助手”**。
5. 在面板中勾选文件或文件夹，点击 **“解析选中”**，然后用 `Gopeed`、`cURL` 或 `aria2` 下载。

**Gopeed 用法：** 打开 Gopeed → 设置 → 高级 → 通信协议设为 TCP（默认端口 9999），然后回到脚本的“下载器设置”启用并填写 Gopeed API 地址。之后可以单个或批量推送任务。详细步骤见下文“配置 Gopeed（推荐）”。

> 注意：网盘直链通常还会校验 `User-Agent`、`Referer` 和 `Cookie`。本脚本会把这些请求头一起打包进 Gopeed 任务或 cURL/aria2 命令；不建议只复制裸 URL 粘贴到下载器。

---

一个轻量的油猴脚本：在 **百度网盘 / 夸克网盘分享页** 读取文件树，把选中的文件解析成可直接交给下载器的下载任务，无需安装网盘客户端。

它的核心思路是：读取当前登录态下的分享目录，按文件换取直链，并把下载所需的请求头一起交给 **Gopeed 任务 / cURL 命令 / aria2c 命令**，尽量做到点一次就能下。

> 只处理你有权访问、且当前账号本身就能下载的文件。不破解提取码，不绕过会员、限速或访问控制。

## 支持的页面

| 网盘 | 页面示例 |
| --- | --- |
| 百度网盘 | `https://pan.baidu.com/s/1xxxxxxxxxxxxxxxxxxxxxx?pwd=abcd`<br>`https://pan.baidu.com/share/init?surl=xxxxxxxxxxxxxxxxxxxxxx` |
| 夸克网盘 | `https://pan.quark.cn/s/xxxxxxxxxxxx?pwd=abcd`（也兼容 `/share/...`） |

## 功能

- 自动识别百度 / 夸克分享页，支持提取码输入与验证。
- 递归读取分享目录（含子文件夹），以树形列表展示。
- 文件 / 文件夹多选；勾选文件夹会选中其全部子文件。
- 按文件解析直链，逐个显示成功 / 失败；失败的提示可以点击查看具体原因。
- 一键推送到 **Gopeed**：
  - 开启 Gopeed HTTP API 时，可单个或批量创建任务；
  - 未开启 API 时，单个文件可以通过 `gopeed://` 协议唤起。
- 复制单个或全部 **cURL / aria2c** 命令，命令已带 `User-Agent`、`Referer`、`Cookie`。
- 可额外复制裸 URL（但不建议直接粘贴到下载器）。
- 支持亮 / 暗色主题、移动端面板布局。
- 所有请求在你的浏览器本地完成，没有自建中转服务器。

## 安装

1. 安装一个脚本管理器：
   - **Tampermonkey**（推荐 Beta 版，以支持读取 HttpOnly Cookie）
   - **Violentmonkey**（在扩展设置中开启允许读取 HttpOnly Cookie）
   - ScriptCat 亦可
2. 安装脚本：
   - 打开 `DiskDownloader.user.js`，在脚本管理器中新建脚本，粘贴保存；或
   - 将 `DiskDownloader.user.js` 拖入浏览器窗口，按提示安装。
3. 首次安装时，脚本管理器会请求 `GM_xmlhttpRequest`、`GM_cookie` 等权限，请允许。
4. **在浏览器里登录对应网盘**，然后打开分享链接并刷新页面。

脚本使用 `@match` 仅注入分享页，不会在网盘首页或其它网站运行。

## 使用

1. 打开百度 / 夸克分享页。
2. 点击右下角 **“网盘下载助手”**。
3. 面板会自动读取分享目录：
   - 如果分享需要提取码而 URL 里没有，会出现提取码输入框；
   - 如果登录失效、链接失效、触发验证码，面板会显示对应原因。
4. 勾选文件或文件夹（文件夹会连同子文件一起选中），点击 **“解析选中”**。
5. 解析完成后，每个成功文件右侧会显示：`Gopeed`、`cURL`、`aria2`、`URL`。
6. 底部操作栏也有“发送全部到 Gopeed”“全部 cURL”“全部 aria2c”“全部 URL”。

### 为什么“复制 URL”常常失败？

网盘 CDN 通常还会校验 UA、Cookie、Referer。只复制裸 URL 到下载器，常见结果是 401 / 403。**优先使用 Gopeed 或 cURL / aria2c 命令**；它们已经带上了请求头。

### 配置 Gopeed（推荐）

1. 打开 Gopeed → **设置 → 高级**。
2. 将 **通信协议** 设置为 **TCP**，IP 填 `127.0.0.1`，端口填 `9999`（或你自己的端口）。
3. 可以在高级设置里配置 API Token；无需 Token 时留空。
4. 重启 Gopeed。
5. 回到脚本面板，展开 **“下载器设置”**，勾选 **启用 Gopeed API 直接推送**，填写：
   - Gopeed 地址：默认 `http://127.0.0.1:9999`
   - API Token：如果 Gopeed 设置了 Token 就填写
6. 点击文件右侧的 `Gopeed` 或底部“发送全部到 Gopeed”。脚本会通过 `POST /api/v1/tasks` 创建任务，任务体是：

```json
{
  "req": {
    "url": "https://...",
    "extra": {
      "method": "GET",
      "header": {
        "User-Agent": "...",
        "Referer": "...",
        "Cookie": "..."
      }
    }
  },
  "opts": { "name": "文件名.ext" }
}
```

不开启 API 也可以使用：点击单个文件右侧的 `Gopeed`，脚本会唤起：

```text
gopeed:///create?params=<base64 JSON>
```

但 `gopeed://` 一次只能创建一个任务，批量发送仍然需要 API。某些系统会弹出“是否打开 Gopeed”的确认框。

> Gopeed API 默认仅允许本机 `127.0.0.1 / localhost` 连接（脚本头部的 `@connect` 限制）。如果你需要连接局域网或远程 Gopeed，需要自行在脚本头部添加对应 `@connect` 域名。**任务里会带 Cookie，只应指向你自己信任的下载器。**

### cURL / aria2c

在“下载器设置”里可以选择命令格式：

- `自动`：Windows 上用 `curl.exe` / PowerShell 引号风格，其它系统用 `curl` / POSIX 风格；
- `PowerShell`；
- `Bash / zsh`。

在 Windows PowerShell 中粘贴命令执行即可；命令里的文件名会做基本非法字符清理。批量复制的命令以换行分隔。Windows 命令行有长度限制，Cookie 或链接很长时可能粘贴失败，此时优先使用 Gopeed API 推送。单条 cURL 示例：

```bash
curl -L --fail --retry 3 --output '文件名.mp4' --header 'User-Agent: ...' --header 'Referer: ...' --header 'Cookie: ...' 'https://...'
```

### 文件命名

- 下载器输出名会去掉 Windows 非法字符（`<>:"/\|?*` 和控制字符），并做长度截断。
- 不同目录中的同名文件会得到 ` (2)`、` (3)` 等后缀。
- Gopeed 任务按文件平铺创建，不保留网盘目录层级；需要保留目录结构时，请分批处理或自行重命名。

## 登录、Cookie 与权限

- **必须登录**：百度分享页的直接下载通常要求登录；夸克未登录 / 游客状态只能获取少量文件，容易遇到 `23018`。
- 脚本优先通过 `GM_cookie` 读取完整 Cookie（包括 HttpOnly Cookie），如果脚本管理器不支持或未授权，则退回 `document.cookie`。面板“下载器设置”里会显示当前凭据来源。
- 如果面板提示缺少关键 Cookie（百度 `BDUSS`、夸克 `__puus`），生成的下载任务可能返回 401 / 403。此时请：
  - 使用 Tampermonkey Beta / 开启 Violentmonkey 的 HTTP-only 权限；
  - 或在下载器里手动补全 Cookie 请求头；
  - 或使用已经适配对应网盘的下载器扩展。
- 网盘直链有时效性，过期后重新解析即可。
- Gopeed 等下载器在 302 跨域跳转时，可能按自身策略丢弃 `Cookie` 头；如果任务能创建但下载 401 / 403，可以改用复制 cURL / aria2c 命令，或使用下载器自己的 Cookie / 请求头设置。

## 已知限制

1. **百度分享页限制**：百度对分享页直接下载有文件大小和数量限制。常见表现是：
   - 接口返回“文件过大，请保存到网盘”；
   - 返回 `118`（没有下载权限）；
   - 一次取太多文件后返回过期 / 拒绝。
   
   脚本会如实显示平台返回的错误，不会伪造成功。大文件通常需要先保存到自己的网盘，再使用支持个人网盘取链的工具。本版本不自动转存。
2. **夸克限制**：未登录 / 游客取链有大小上限；登录后仍可能因平台策略、风控或会员限制导致部分文件不可直链。
3. **反爬 / 风控**：脚本已做请求间隔和单次解析上限（扫描最多约 3000 个文件，单次解析最多 500 个文件），但大量请求仍可能触发验证码或临时限制。遇到时请刷新页面、降低批量大小或稍后重试。
4. **目录截断**：超过扫描上限的分享只会显示部分文件。请分批处理或自行调整 `LIMITS`。
5. **大分享读取较慢**：脚本会逐个读取子目录，包含几百到几千个文件的分享首次扫描可能需要几十秒到几分钟；期间进度条会显示已发现文件数。
6. **不是破解工具**：不提供会员破解、限速绕过、提取码破解或未授权访问能力。
7. **接口变更**：脚本基于网页端公开可见接口的当前行为实现；网盘改版后可能需要更新。
8. **本版本未做真实账号端到端验收**：开发环境没有可用的百度 / 夸克登录账号，因此自动测试覆盖了请求构造、响应解析、界面流程、Gopeed 任务格式与提取码流程，但“真实账号最终下载成功”需要你在自己的浏览器中确认。

## 常见问题

**Q：点击 Gopeed 没反应？**

- 先确认 Gopeed 已启动；
- 如果是通过 API 发送，检查“设置 → 高级 → TCP 协议”和地址 / Token；
- 如果没有开启 API，浏览器会尝试打开 `gopeed://`，部分系统会先弹协议确认框。

**Q：解析成功但下载 401 / 403？**

- 确认浏览器里当前网盘账号仍为登录状态；
- 刷新分享页后重新解析；
- 检查面板“下载器设置”里的凭据来源是否是 `GM_cookie`；
- 尝试复制 cURL 命令，对比下载器是否在重定向时丢掉了 Cookie；
- 检查是否使用了正确的 `Referer` 和客户端 UA（脚本已自动设置，手动改请求头时不要丢掉）。

**Q：百度提示“该文件超出分享页直接下载限制”？**

这是平台对分享直链的限制，不是脚本解析逻辑错误。可以先把文件保存到自己的网盘，再用其他支持个人网盘直链的工具处理；或者联系分享者重新分享。

**Q：夸克提示“请先登录”或 `23018`？**

先登录夸克网盘并刷新页面，再重新解析。游客状态只能取少量小文件。

**Q：提示“需要提取码”或“提取码错误”？**

在面板的提取码输入框中输入分享的 4 位提取码（也支持其它长度）。链接失效、风控或提取码错误时会显示对应提示。

**Q：Gopeed 地址可以填远程吗？**

脚本当前只申请了 `127.0.0.1` / `localhost` 的跨域权限。局域网或远程地址需要自行在脚本头部加 `@connect`，并确保你信任该服务器（任务会带 Cookie）。

**Q：任务里为什么没有保留目录结构？**

Gopeed 任务按文件创建，脚本对同名文件做后缀区分。需要目录层级时可以逐个文件夹处理，或使用 cURL 命令自行加 `--output` 路径。

## 开发与测试

需要 Node.js 20.19+、22.12+ 或 24+（jsdom 31 的版本要求；本次测试使用 Node 24）。

```bash
npm install
npm test
```

测试包括：

- `tests/core.test.js`：链接识别、请求构造、响应解析、错误映射、Cookie 头、Gopeed 任务 / URI、cURL / aria2c 命令、文件树与选择逻辑等。
- `tests/ui.test.js`：用 jsdom 跑真实用户脚本的 shadow DOM，模拟夸克 / 百度接口，验证扫描、选择、解析、复制、Gopeed 推送、`gopeed://` 兜底和提取码流程。

脚本文件本身不依赖构建工具，直接安装 `DiskDownloader.user.js` 即可。

此外，开发过程中使用公开分享对百度 / 夸克的列表接口和夸克文件夹分页做过在线读取验证；登录态直链生成和最终下载需要账号，未在本地环境自动验证。

## 隐私与安全

- 脚本只与当前网盘域名、`127.0.0.1` / `localhost`（你配置的 Gopeed API）通信，不向第三方服务器上传 Cookie 或文件信息。
- Gopeed API 地址由你填写，任务中会包含 Cookie；不要把地址指向陌生服务器。
- 生成的 cURL / Gopeed 任务 / URI 可能包含完整 Cookie，等价于登录凭据，请勿分享或提交到公开仓库。
- Gopeed API Token 只保存在脚本管理器的本地存储中，用于访问你配置的 Gopeed。
- 使用完毕后建议关闭分享页或退出网盘登录，并及时删除剪贴板里的敏感命令。

## 参考

实现时参考了以下公开资料和开源项目的行为（仅作接口兼容依据）：

- [Gopeed Scheme Protocol](https://gopeed.com/docs/scheme)
- [Gopeed Create Task API](https://gopeed.com/api-reference/tasks/create-task)
- [LinkSwift](https://github.com/hmjz100/LinkSwift)
- [网盘直链下载助手（netdisk-hub）](https://scriptcat.org/zh-CN/script-show-page/7976)
- [OpenKrill 网盘分享链接解析](https://greasyfork.org/scripts/600769)
- [Quark API 笔记（clouddrive-auto-save）](https://github.com/zhaocongqi/clouddrive-auto-save/blob/main/docs/quark_apis.md)

本项目与上述项目、百度网盘、夸克网盘、Gopeed 均无隶属或合作关系。
