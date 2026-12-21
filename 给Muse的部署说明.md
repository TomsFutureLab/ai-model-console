# 给Muse的部署说明

1. 将用户提供的仓库下载到本机独立目录，确认 Node.js 22.12+ 与 npm。
2. 进入项目目录，执行 npm ci。复制 config.example.json 为 config.json；macOS/Linux 执行 chmod 600 config.json。
3. 执行 npm start，确认 http://127.0.0.1:5173 可以打开。保留本机绑定。
4. 让用户自行在页面填写接口链接、API Key，点击拉取模型列表并选模型。也可手动填模型 ID。
5. 检查页面提示和六类示例清单。未经用户同意不发起真实生成，不读取其凭据，不上传本地配置、模型清单或生成文件。
6. 用 Ctrl+C 停止服务。再次执行 npm start 即可恢复已保存的配置。
