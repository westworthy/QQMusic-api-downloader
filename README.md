# QQMusic API Enhanced

基于 Node.js 和 Koa 的非官方 QQ 音乐 API 与本地 Web 工具，提供歌曲解析、在线试听、登录管理、歌词获取，以及带完整歌曲标签的音频下载。

本版本基于 [Suxiaoqinx/QQMusicapi](https://github.com/Suxiaoqinx/QQMusicapi) 修改，其核心客户端源自 [L-1124/QQMusicApi](https://github.com/L-1124/QQMusicApi) 的 JavaScript 移植版本。

> 本项目并非腾讯或 QQ 音乐官方产品，仅供本地技术学习与研究。请使用自己的账号，仅获取有权访问和保存的内容，遵守平台服务条款及版权规定。当前版本的完整再分发授权尚待核实，详见文末。

## 功能特性

- **登录管理**：支持 QQ 二维码、微信二维码、手机验证码登录，以及凭证刷新、退出登录。
- **歌曲解析**：通过歌曲链接或 songmid 获取歌曲信息、专辑封面、歌词、相似歌曲及可用音质。
- **在线试听**：内置 APlayer，提供 17 种音质选项，实际可用性取决于账号权限及上游接口。
- **元数据下载**：支持 FLAC、MP3 自动嵌入歌名、歌手、专辑、专辑歌手、发行日期、曲目编号、碟片编号、歌词、封面及 QQ 音乐歌曲标识（字段存在时）。
- **原始音频保留**：FFmpeg 使用 `-c:a copy` 写入标签，不重新编码音频、不改变原始位深或采样率。
- **FLAC 完整性检查**：调用 FLAC 官方工具校验文件，针对满足条件的尾部异常尝试修复；校验失败时不返回损坏文件。
- **本地 Web 界面**：无需独立前端构建，默认仅监听 `127.0.0.1`。

### 相较原版的主要改进

| 模块 | 改进内容 |
| --- | --- |
| 登录 | 新增微信扫码登录、改进登录响应处理和验证码异常提示 |
| 下载 | 新增自动嵌入元数据的 FLAC / MP3 下载接口 |
| 封面 | 尝试按 800、500、300 像素规格获取 JPEG 封面 |
| 文件命名 | `歌名 - 歌手名.flac` 或 `.mp3` |
| 音频质量 | 保留原始音频流，增加 FLAC 完整性校验和有限尾部修复 |
| 下载保护 | 公网 IP 检查、文件大小和并发限制、临时文件清理 |

## 安装与运行

### 1. 环境要求

| 软件 | 用途 |
| --- | --- |
| Node.js 18 或更高版本（推荐仍受支持的 LTS 版本） | 运行服务 |
| npm | 安装依赖 |
| [FFmpeg](https://ffmpeg.org/download.html)（含 ffprobe） | 音频标签写入、音频帧定位 |
| [FLAC](https://xiph.org/flac/download.html) | FLAC 完整性检查与修复 |

FFmpeg、ffprobe、FLAC 需要加入系统 PATH，或通过下文的环境变量指定可执行文件路径。仅使用基础解析功能时，无需音频处理工具。

在终端检查安装：

```powershell
node --version
npm --version
ffmpeg -version
ffprobe -version
flac --version
```

### 2. 安装依赖

进入已经获取的项目目录（包含 `package.json`），执行：

```bash
npm ci
npm start
```

开发模式：

```bash
npm run dev
```

### 3. 打开本地界面

| 页面 | 地址 |
| --- | --- |
| 歌曲解析与下载 | http://127.0.0.1:3300/ |
| 登录管理 | http://127.0.0.1:3300/login |
| 服务健康检查 | http://127.0.0.1:3300/health |

首次启动时，请在登录管理页面使用自己的 QQ 或微信账号登录。登录状态和设备信息在本地生成，无需复制其他人的凭证。

## 使用方法

1. 打开登录管理页，选择 QQ 扫码、微信扫码或手机验证码登录。
2. 回到首页，输入歌曲链接或 songmid，解析歌曲信息。
3. 根据账号可用权限选择音质，在线播放或下载。
4. 对于支持自动标签的音质，下载时由服务端写入元数据和封面；FLAC 文件还会经过完整性校验。

封面、歌词等信息取决于接口实际返回内容，缺失时不保证能够补全。下载不会将 24 bit 自动转换为 16 bit。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3300` | 本地监听端口 |
| `DEVICE_PATH` | `./device.json` | 本地设备信息文件 |
| `CREDENTIAL_PATH` | `./credential.json` | 本地登录凭证文件 |
| `PLATFORM` | `android` | 请求平台：`android` / `desktop` / `web` |
| `FFMPEG_PATH` | `ffmpeg` | FFmpeg 可执行文件 |
| `FFPROBE_PATH` | `ffprobe` | ffprobe 可执行文件 |
| `FLAC_PATH` | `flac` | FLAC 官方工具可执行文件 |
| `QQMUSIC_DEBUG` | 未设置 | 设为 `1` 开启调试，可能输出敏感登录数据，日常使用请保持关闭 |

Windows PowerShell 示例：

```powershell
$env:PORT = "3300"
$env:PLATFORM = "android"
npm start
```

## API 概览

一般 JSON 接口返回 `code`、`message`、`data` 等字段，`code` 为 `0` 表示成功。文件下载接口成功时直接返回音频文件流。

### 歌曲与搜索

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/search/hotkey` | 热搜 |
| GET | `/search/complete?keyword=...` | 搜索补全 |
| GET | `/search/quick?keyword=...` | 快速搜索 |
| POST | `/search/general` | 综合搜索 |
| POST | `/search/byType` | 分类搜索 |
| GET | `/song/detail?mids=...` | 歌曲详情 |
| GET | `/song/urls?mids=...&type=F000` | 可用播放地址 |
| GET | `/song/lyric?mid=...&decode=1` | 歌词 |
| GET | `/song/similar?songid=...` | 相似歌曲 |
| GET | `/song/relatedSonglist?mid=...` | 相关歌单 |
| GET | `/song/download-tagged?mid=...&type=F000` | 带标签下载 |

### 登录与用户

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/login/status` | 登录状态 |
| POST | `/login/qrcode` | 获取二维码（`type` 为 `qq` 或 `wx`） |
| POST | `/login/checkQrcode` | 查询扫码状态 |
| POST | `/login/sendAuthcode` | 发送验证码 |
| POST | `/login/phone` | 手机验证码登录 |
| POST | `/login/refresh` | 刷新凭证 |
| POST | `/login/logout` | 退出登录 |
| GET / PUT / DELETE | `/login/credential` | 本地凭证管理（敏感接口） |
| GET | `/user/self` | 当前用户 |
| GET | `/user/info?uin=...` | 用户信息 |
| GET | `/user/songlist?uin=...` | 用户歌单 |
| GET | `/user/follows?uin=...` | 关注列表 |
| GET | `/user/fans?uin=...` | 粉丝列表 |
| POST | `/user/follow` | 关注管理 |

### 音质代码

| 代码 | 音质 | 自动标签下载 |
| --- | --- | --- |
| `F000` | SQ 无损 | 支持 |
| `AI00` | 臻品母带 | 支持 |
| `Q000` | 臻品音质 | 支持 |
| `M800` | MP3 320 | 支持 |
| `M500` | MP3 128 | 支持 |
| `DT03` | DTS:X | 不支持 |
| `Q001` | 臻品全景声 5.1 | 不支持 |
| `Q003` | 臻品全景声 7.1 | 不支持 |
| `D004` | 杜比全景声 | 不支持 |
| `TL01` | AICodec | 不支持 |
| `O801` / `O800` / `O600` / `O400` | OGG 640 / 320 / 192 / 96 | 不支持 |
| `C600` / `C400` / `C200` | AAC 192 / 96 / 48 | 不支持 |

音质名称为接口选项，不代表实际音频规格的独立认证。

## 项目结构

```text
src/
├── algorithms/             # 签名和歌词解密
├── models/                 # 凭证、请求模型
├── modules/
│   ├── login.js            # 登录授权
│   ├── search.js           # 搜索
│   ├── song.js             # 歌曲接口
│   ├── song_filetype.js    # 音质枚举
│   ├── tagged-download.js # 标签写入及 FLAC 校验
│   └── user.js             # 用户接口
├── public/                 # 本地 Web UI
├── utils/                  # 设备及通用工具
├── client.js              # 核心客户端
├── server.js              # Koa 服务入口
├── version.js             # 版本信息
└── versioning.js          # 平台策略
```

## 隐私与安全

本版本面向单人本地使用，不是经过完整安全审计的公网服务。请勿配置公网反向代理、端口转发或允许其他不可信用户访问。凭证管理接口及调试日志可能暴露登录信息。

`credential.json`、`device.json`、`.env`、日志和下载的音乐文件不应提交到 Git。自定义凭证和设备路径时，请存放在仓库之外或添加相应忽略规则。不要公开登录二维码、Cookie、Token、登录响应或带授权参数的播放地址。前端播放器依赖 CDN，服务也需要访问 QQ 音乐等上游网络接口，因此并非完全离线工具。

## 常见问题

- **无法登录**：二维码可能已过期，或平台需要额外验证。重新生成二维码并在官方客户端确认。
- **音质不可用**：取决于账号权限、歌曲资源以及平台接口状态，不保证每种音质都可用。
- **标签写入失败**：检查 FFmpeg 是否安装、PATH 是否正确。
- **FLAC 校验失败**：检查 `flac` 和 `ffprobe`；程序只尝试有限的尾部异常修复，不会强行返回无法通过校验的文件。

## 来源、致谢及许可证

- [Suxiaoqinx/QQMusicapi](https://github.com/Suxiaoqinx/QQMusicapi)：直接参考的 Node.js 版本。目前未在公开仓库中找到明确的软件许可证，完整修改版再分发权限待确认。
- [L-1124/QQMusicApi](https://github.com/L-1124/QQMusicApi)：Python 上游项目，当前声明采用 GPL-3.0-or-later。移植及衍生代码应遵守适用的 GPL 条款。
- [WXRIW/QQMusicDecoder](https://github.com/WXRIW/QQMusicDecoder)：源码注释中注明的 TripleDES 算法参考，采用 [MIT License](https://github.com/WXRIW/QQMusicDecoder/blob/master/LICENSE)，Copyright (c) 2023 WXRIW。
- [APlayer](https://github.com/DIYgod/APlayer)、[FFmpeg](https://ffmpeg.org/)、[FLAC](https://xiph.org/flac/) 及 npm 依赖的权利归各自作者，适用各自许可证。

当前整理版尚未对整个仓库作出统一开源授权声明。若直接上游作者确认允许按 GPL-3.0-or-later 发布，应在分发前补齐 GPL 全文、适用的第三方许可证和版权通知，保留上游署名并标明修改内容。

本项目不提供任何音乐资源或账号凭证。软件许可证不代表对音乐、歌词、封面或第三方平台内容的使用授权。
