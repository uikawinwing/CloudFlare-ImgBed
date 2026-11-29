# Staging 普通会员浏览器

`qa-staging-member`（显示名 **ImgBed QA**）是测试环境的固定项目账号，不对应 Discord 用户。它使用正常的会员权限、存储配额和会话 Cookie；不能提升角色，也不能把短期会话换成酒馆编辑器的长期上传授权。不要把私人资料放进这个账号。

本机安装项目依赖（`npm ci`）并安装 Chrome 后，在 PowerShell 7 中运行：

```powershell
# 自动验收：登录、读取会员文件、检查后台拒绝访问、渲染工作区后退出
pwsh -File scripts/staging-qa-browser.ps1
# 同样验收，并保留独立的 Chrome 窗口供人工或桌面自动化操作
pwsh -File scripts/staging-qa-browser.ps1 -Headed
```

两个模式均使用新的浏览器上下文，不读取站主的 Chrome 资料、Discord 或 Cookie；关闭窗口后上下文释放。会话有效一小时，过期后重新运行即可，不必交互登录。这里的自动化在已配置的 Windows 用户下运行，不把登录凭据发给 GitHub Actions。

**凭据和回收。** 本机使用随机 256 位凭据，由 Windows 当前用户的 DPAPI 加密保存在 `%LOCALAPPDATA%\ImgBedQA\staging-member.dpapi`。启动器只经标准输入给本地验证进程；不应把密钥、文件或登录后的浏览器存储状态放进仓库。GitHub 仓库变量 `STAGING_QA_KEY_SHA256` 仅保存 64 字符小写十六进制凭据的 UTF-8 SHA-256 摘要，只有 staging 部署读取它。生产 Worker 不包含登录处理器，也不接受此身份签发的 Cookie。

- 临时停用：站主在成员管理停用 **ImgBed QA**；后续验证会重新读取账号状态，已有 Cookie 也失效。
- 彻底关闭：删除上述 GitHub 变量并重新部署 staging。仅删除本机文件并不能吊销其他副本；仅删除仓库变量而不重新部署也不会改变已发布 Worker。
- 换机或轮换：重新生成随机凭据，用新摘要部署 staging，并替换本机的 DPAPI 文件。旧凭据和用旧摘要签发的会话均不再有效。恢复时使用新凭据，而非导出站主 Cookie。
