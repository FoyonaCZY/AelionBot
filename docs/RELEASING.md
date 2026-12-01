# 发布与自动更新

更新来源固定为 [FoyonaCZY/AelionBot](https://github.com/FoyonaCZY/AelionBot)。客户端只检查公开的正式 Release，不自动切换预发布版或降级。

## 生成发行包

普通 PR 和 `main` 推送会触发独立的 `CI` 工作流：Windows x64、Linux x64、macOS ARM64 运行锁定安装、类型检查、单测、内置技能 Python 测试及桌面构建；Linux 另外运行源码发布检查、官网测试、部署回滚测试和官网构建。它不使用发布密钥，不发布安装包或网站，也不启动完整 VM。PR 检查通过不等于发行包和真实 VM 已验收，发布验证仍由下述流程负责。

在 Windows x64、Node.js 24 和 pnpm 12.5.1 环境运行。pnpm 版本由 `package.json` 固定，安装方式见 [pnpm 官方文档](https://pnpm.io/installation)：

```powershell
pnpm install --frozen-lockfile
pnpm run vm:prepare-runtime
pnpm run typecheck
pnpm test
pnpm run package:release
```

输出目录是 `release/github`，更新需要同一构建产生的三个文件：

- `AelionBot-Setup-<版本>-x64.exe`
- 对应的 `.exe.blockmap`
- `latest.yml`

构建脚本会核对清单版本、安装包大小、SHA-512 和差分文件。安装包包含客户端、依赖、QEMU 和组件许可文件；不包含 `.local`、模型密钥、聊天、系统磁盘或工作磁盘。QEMU 和解压工具的下载版本及校验值固定在构建脚本中。

目前未配置代码签名。后续配置 Windows 签名证书时，应通过 CI Secret 提供证书和口令，并启用对应的 electron-builder 签名选项，不要将证书或密钥提交到仓库。

## 发布新版本

1. 修改 `package.json` 的版本号，并更新锁文件。
2. 提交前运行 `pnpm run audit:publish --worktree`；暂存后再运行 `pnpm run audit:publish` 检查实际暂存内容。
3. 推送代码和匹配的版本标签，例如 `v0.4.1`。

```powershell
git tag v0.4.1
git push origin main
git push origin v0.4.1
```

GitHub Actions 会检查源码、运行测试、构建 Windows 与 macOS 安装包，先上传到草稿 Release，再将完整 Release 公开。发布任务还会构建浏览器插件 `AelionBot-Browser-Extension.zip`（文件名不带版本，官网始终链接最新 Release 里的这一份），一并上传并写入 `SHA256SUMS.txt`。Mac 任务与 Windows 一样只做打包和安装包校验：托管 Mac runner 没有嵌套虚拟化，不能在 CI 里用 TCG 安装 Linux 桌面。完整 guest 冒烟需要本机 HVF，或在手动运行工作流时打开 `vm_smoke`（托管 runner 上会因缺少 HVF 立即失败）。标签必须与 `package.json` 版本一致。已公开的版本不会被该流程覆盖，需要使用新版本号。

普通代码推送只更新源码，不发布安装包。也可手动运行 workflow 验证构建，或将本地生成的三个文件上传到对应 Release。不要只上传源码 ZIP，也不要漏掉 `latest.yml`。

## 客户端更新行为

“设置 → 关于 → 检查更新”查询正式 Release。发现新版本后可下载，支持取消和重试；只有校验通过的安装包才会进入“重启并更新”状态。

安装前检查任务与人工接管状态，安全关闭工作电脑，再由 NSIS 替换当前程序目录。启动上下文写在独立的用户配置目录，保存当前数据位置、项目配置位置和工作电脑恢复标记，避免使用开发启动脚本的用户在更新后看到空白数据。

聊天、记忆、附件与虚拟机磁盘不属于安装目录。若自定义数据目录位于程序目录内部，自动安装会拒绝继续，避免安装程序覆盖数据。下载失败、取消或校验失败不会安装更新。

实现使用 [electron-updater 的 Windows NSIS 更新流程](https://www.electron.build/v26/docs/features/auto-update/)。
