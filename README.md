# 用免费/收费 API，搭建自己的 AI 模型中台（工作台）

只要你有一个 API，不管哪来的、免费还是收费，接进这个壳，你就有了一个自己的对话框，像 WorkBuddy、豆包那样接入各种平台的模型，文生文、文生图、图生视频、文生视频都能在这个壳里实现。

## 怎么用

把仓库链接交给你的 Muse，说「把这个部署到我本机」。它可以按[给Muse的部署说明](给Muse的部署说明.md)在本机完成安装。打开页面后，填接口链接、填自己的 API Key、点击「拉取模型列表」、选择模型。拉不到列表时，直接手动填写模型名，或者编辑模型清单。

## 功能

- 配置区支持填写、修改和保存接口链接、API Key、模型名。
- 模型清单支持搜索、六类筛选、自动发现和手动修正类型。
- 文本、图片、视频模式。生成结果支持查看、播放、下载；异步任务显示进度。
- 余额栏为明确标注的占位显示。

![示例界面](assets/screenshot.png)

## 手动快速开始

需要 Node.js 22.12+ 与 npm。在项目目录执行：

```sh
npm ci
cp config.example.json config.json
chmod 600 config.json
npm start
```

打开 http://127.0.0.1:5173 。Windows 用户可通过资源管理器复制模板，并限制 config.json 为当前账户可读写。配置文件默认留空，也可以直接在页面填写三项，点击保存。API Key 首次输入后可使用已保存的凭据；切换接口地址时重新填写对应 Key。

## 模型清单怎么改

编辑 data/models.json，每项含 id、category、description，分别代表模型 ID、分类与简介。分类值为 text（文本）、image（图片）、video（视频）、vision（视觉理解）、audio（音频生成）、asr（语音识别）。示例 ID 全部为虚构占位，请增删或替换为自己接口的可用模型。保存文件以后点击「刷新清单」。自动发现的模型存于本地配置文件，依据名称初步分类并显示「类型待确认」，可直接调整分类。

## 已知限制

图片与视频的请求格式、任务路径和响应可能因接口而异，请按实际文档选择正确格式。余额栏只是占位，真实余额以账户后台为准。音频、语音识别及视觉素材输入尚未接入，图生视频的素材协议需另行适配。详见[已知限制](docs/已知限制.md)。

## 隐私与安全

仓库不含任何人的真实 Key 或账号。凭据保存在本机 config.json，配置查询只返回掩码状态，认证头只发送至用户配置的接口地址；媒体重定向不会转发认证头。程序不记录凭据日志。请勿将填了真实 Key 的配置文件、发现清单和生成文件提交到公开仓库或分享给他人。服务仅绑定本机回环地址，请保持本机访问。

## 许可证与贡献

MIT 许可证，参见 [LICENSE](LICENSE)。欢迎参照[贡献指南](CONTRIBUTING.md)提交通用接口、兼容性和界面改进。

## English

AI Model Console is a local, configurable dashboard for text, image and video generation. Bring your own API endpoint, key and model IDs. Discover and categorize models locally, view results and download generated media.
