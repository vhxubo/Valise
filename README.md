# Valise

仅面向 **Windows** 的本地项目搜索、预览与变更浏览桌面工具，把多个项目文件夹收进分组，一搜即达。
UI 用 `nsh`（Native Shell）的 TSX 组件体系渲染成 Win32 原生控件，搜索与配置由 Rust 后端提供。

## 安装

Valise 免安装，解压即用：

- **常规版**：解压 `dist/Valise.zip`，运行其中的 `Valise.exe`（需与同级 `nsh/` 目录在一起）。
- **单文件版**：直接运行 `Valise-single.exe`，不依赖外部目录。
- 也可从源码自行构建，见下方「开发」。

依赖 `fd` 与 `rg`（搜索文件名 / 文本必需），变更模式另需 `git` / `svn`；这些程序需在 PATH 中，或在应用「设置」里指定绝对路径。

```powershell
winget install sharkdp.fd
winget install BurntSushi.ripgrep.MSVC
```

配置保存在 `%LOCALAPPDATA%\Valise\config.json`。

## 开发

```sh
nsh run      # 开发运行（Win32 窗口，热更新 TSX）
nsh check    # cargo check + tsc 类型检查
nsh test     # Rust 单测 + 无头 UI 测试
nsh build    # 打包 TSX 与 Rust 字节码
nsh package --target windows -o dist   # 可分发程序：dist/Valise.zip
```

> **nsh 版本必须 ≥ 0.8.0。** 低版本在窗口模型 v2 下会把 OLE 拖放目标只注册到隐藏宿主窗口，导致拖拽绑定完全没反应。
> 升级：`nsh update`（拉不动时手动下载 `nsh-windows-x86_64.zip` 覆盖 `%LOCALAPPDATA%\nsh`），并同步提升扩展 crate 的 `nsh-core` 依赖。

运行所需依赖见上方「安装」。
