# 讲解视频制作规范（video-sop-xp）

> 当前 skill 面向个人自媒体创作者：先建工程并整理 input → AI 整理素材、建目录、生成首版分镜 → 启动内置 Node 页面 → 用户补素材、标注并保存 → 继续对话完善。执行以 [SKILL.md](skill/video-sop-xp/SKILL.md) 为准；页面能力与待补项见 [工作台契约](skill/video-sop-xp/references/workbench-contract.md)。下文为原流程说明。

本版试跑：在你的工程里准备 `work/input/audio/`（旁白及同名 SRT）、`work/input/images/`、`work/input/video/`，调用 skill。AI 会生成首版待审内容并给出工作台地址。页面左侧可补充素材、查看 SRT、编辑逐字稿／大纲／全片建议；选中镜头后在“修改建议 / 补充画面”中标注，点保存。回到对话说“读取我保存的修改继续完善”，AI 会从工程最新内容接续。页面导入单文件上限 256MB，大文件直接放入投料区后扫描。

把**口播音频 + SRT + 原始素材**变成一份可逐镜审阅的讲解视频脚本。这份仓库是规范本体，可执行的部分是标准 Agent Skill，同时打包成 Claude Code 插件：

```text
/plugin marketplace add leonxiaopeng/video-sop-xp
/plugin install video-sop-xp@video-sop-xp
```

```text
video-sop-xp/
├── .claude-plugin/marketplace.json   # 插件市场声明（source → skill/video-sop-xp）
└── skill/video-sop-xp/
    ├── .claude-plugin/plugin.json     # 插件清单
    ├── SKILL.md                 # 总纲：七步、两道闸门、红线
    ├── references/              # 按需读：字段定义、示例、为什么有这些规则
    ├── assets/templates/        # 大纲、逐字稿模板 + 工作台页面 studio.html
    └── scripts/                 # 零依赖 Node 工具（init / assets / srt / draft / validate / review / studio）
```

> 极简先行：三份文档 + 一份索引 + 一个工作台。**大纲过 → 脚本过 → 工作台里改 → 才谈制作。**

协议 Apache-2.0，见 `LICENSE`。

---

## 0. 角色：编剧，不是演员

这一阶段只回答"什么在动、为什么动、跟着哪个词动、素材从哪来"。缓动、帧号、坐标、色值、代码属于制作阶段，不许出现在脚本里。

| 做 | 不做 |
| --- | --- |
| 读输入，核对稿、音、素材是否齐且一致 | 写动画实现：缓动、帧号、像素位移、代码 |
| 扫素材、编号、归段、量规格 | 擅自裁切、调色、重绘或生成相似素材 |
| 按语义组断镜 | 猜时间；没有依据就写 `未对点` |
| 出大纲、写脚本、标声音来源 | 替用户确认；没回复就记 `未验证` |
| 维护 `脚本.json`、生成审阅页、跑校验 | 手改生成物；在制作里私自改方案 |

用户只做三件事：**看大纲和审阅页、补素材、说"这块改成这样"**。

---

## 1. 输入与产物

### 1.1 投料区

```text
work/input/
├── audio/   # 口播音频 + 同名 .srt（用户自己转好）
├── images/  # 截图、图片
└── video/   # 录屏、实拍
```

`work/input/` 是**只读投料区**：不移动、不改名、不整理。素材以硬链接（同盘）或复制方式归入 `04_素材/<段>/`，原件留在原地。文件进入素材区才有编号，脚本里只引用编号。

### 1.2 产物

| 产物 | 存在哪 | 谁写 |
| --- | --- | --- |
| 素材索引 | `04_素材/索引.json` | 总控 |
| 逐字稿 | `02_配音/逐字稿.md` | 总控 |
| 大纲 | `03_视觉设计/大纲.md` | 总控 |
| 脚本 | `03_视觉设计/脚本.json` | 总控（唯一时间轴） |
| 审阅页 / CSV | `03_视觉设计/审阅.html` / `审阅.csv` | 工具生成，不手改 |
| 工作台 | `http://127.0.0.1:7787`（`studio.mjs`） | 用户直接改，保存即写回上面两行 |

---

## 2. 七步，两道闸门

```text
素材登记 → 逐字稿 → 大纲 ──闸一──→ 脚本 ──闸二──→ 工作台微调 → 冻结 v01
```

| 步 | 命令 / 动作 | 产物 | 用户 |
| --- | --- | --- | --- |
| 1 初始化 | `node $SKILL/scripts/init.mjs --project $PROJ --horizontal` | 目录 + 空模板 | 投料 |
| 2 素材登记 | `assets.mjs --project $PROJ [--apply --assign 归段.json]` | `索引.json`、段目录 | 确认归段 |
| 3 逐字稿 | `srt.mjs --project $PROJ`，按模板写 | `逐字稿.md` | 抽听存疑字 |
| 4 大纲 | 按模板写，≤40 行、待确认 ≤3 条 | `大纲.md` | **闸一** |
| 5 脚本 | `draft.mjs --project $PROJ --segments seg.json --apply`，补完字段 | `脚本.json` | — |
| 6 审阅 | `review.mjs --project $PROJ` | `审阅.html`、`审阅.csv` | 看快照 |
| 7 工作台 | `studio.mjs --project $PROJ --open` | 改写 `脚本.json` / `索引.json` | **闸二**，说"可以"才冻结 |

闸门规则：

- 大纲没过不写脚本；脚本没过不画图、不动画。
- 每次只交一个审查对象，说清"看什么、重点看哪、确认后做什么"。
- "可以"只对应刚展示的这一版；没回复记 `未验证`。

---

## 3. 素材索引与归段

```json
{
  "id": "M01", "file": "D02_三个模型/视频/A01.mp4", "kind": "video",
  "size": "1920x1080", "duration": 12.3, "seg": "D02", "status": "已有",
  "source": "work/input/video/A01.mp4", "sha256": "…", "note": "含账号信息，制作时打码"
}
```

- `id` 全片唯一，`M01` 起，**永不复用**；删掉编号空着。
- `file` 相对 `04_素材/`；`seg` 为归段，公共素材写 `公共`。
- `status` 五种：`已有` / `待补` / `我来做` / `待确认授权` / `不用`。
- 规格必量；不用的素材也登记并写原因。
- 大纲定完再归段：改 `归段.json` 重跑 `assets.mjs --apply --assign`，文件移到新段并同步索引。
- **物理位置必须与 `seg` 一致**，校验器会查。

```text
04_素材/
├── 公共/{图片,视频,音频}/     # 全片复用
└── D01_开场/{图片,视频,音频}/ # 与 03_视觉设计/分段/D01_*、05_制作工程/D01_* 同名
```

段目录是防止用错素材的第一道墙：D02 的镜头只能引用 `D02_*` 或 `公共/` 的素材。

---

## 4. 逐字稿

1. 以用户 SRT 为准，文字照抄，不擅改；只做不改变语义的断句。
2. 时长异常（<0.5s 或 >10s）、读速 >6 字/秒 的单列。
3. 存疑字："原文 → 疑似 → 请抽听确认"。
4. 写清时间精度：SRT 是块级还是句级；拆出来的时间哪些是估计。

这份稿子是脚本 `vo` 字段的唯一来源。

---

## 5. 大纲（闸一）

一页纸，硬限制：**≤40 行**、`缺口` ≤5 条、`待确认` ≤3 条且每条能用选择回答。
段落切法是唯一需要用户拍板的结构决定，段名即目录名。

大纲里不写逐镜内容、素材矩阵、风险分级——那是脚本和审阅页的事。

---

## 6. 脚本 JSON（闸二）

字段定义见 `skill/video-sop-xp/references/script-schema.md`，必须遵守"意图 vs 实现"的边界：

| 字段 | 写法 |
| --- | --- |
| `id` / `seg` | `S01` 起全片唯一；段 ID |
| `from` / `to` | `mm:ss.s`，相邻镜头首尾相接 |
| `sync` | `句级对点` 或 `未对点`；块级 SRT 拆出的一律 `未对点` |
| `vo` | 原文逐字 |
| `scene` | 看到谁/什么、在哪；第一句是本镜主变化 |
| `onscreen` | 旁白不念、屏幕要出现的字 |
| `assets` | `{id, in, out, region}`，只写编号 |
| `action` | 谁怎么动、跟哪个词起势、谁晚半拍 |
| `transition` | 从上一镜怎么来；连续写"同场连续" |
| `sound` | `{event, source, detail, at}`；没有写 `[]` |
| `note` | 素材风险、待确认、接棒 |

粒度：一镜 = 一个语义组 + **一件**主变化，通常 1–4 秒；60 秒的片子 20–40 镜。5 个十几秒的大块不叫分镜。

---

## 7. 审阅页、工作台与校验

`review.mjs` 先跑硬校验，全部通过才生成：

- `审阅.html`：单文件、离线可开，缩略图 base64 内嵌（图片用 `sips`，视频用 `ffmpeg` 取首帧）；
- `审阅.csv`：一行一镜，可直接用 Excel 打开。

页面内容：节奏时间轴（段色块 / 镜头块 / 读字密度 / 动作点 / 音效标记）、镜头明细、段落表、镜头表、素材矩阵（带缩略图与引用点）、风险与阻断。点镜头块展开全部字段；点素材行高亮所有引用它的镜头。

审阅页是**只读快照**。要改脚本，开工作台：

```bash
node $SKILL/scripts/studio.mjs --project $PROJ --open
# ✓ 工作台已启动  http://127.0.0.1:7787/
```

一个简单的视频工作台，但只管脚本分镜，不渲染：

```text
┌ 段 ─────────────┬ 时间轴 ───────────────────────┬ 检查器 ──────────┐
│ D01 开场 0:00–18 │ ▓▓▓▓░░░░ D01 ▓▓  D02 ▓▓▓▓     │ S04 · D01         │
│ D02 三个模型    │ 镜头块 · 音效点 · 读字条      │ 段/起止/对点/vo   │
│ ─────────────── │ ───────────────────────────── │ 场景/字幕/动作    │
│ M01 截图 1600×   │ S01 │ 00:00–00:02 │ 句级   │ 转场/音效/备注    │
│ M02 参考 待补   │ S02 │ 00:02–00:04 │ 未对点 │ 引用素材 ☑ M01    │
│ …               │ …                            │ 风险 4 条         │
└─────────────────┴──────────────────────────────┴───────────────────┘
        ↑ 只看/筛选              ↑ 选中镜头              ↑ 改完保存
```

- 左栏：段落 + 素材（缩略图、`待补` 标红、文件缺失标灰），点一下筛选；点段行打开段检查器。
- 中栏：整条片子的时间轴 + 镜头表。
- 右栏：选中镜头可改全部意图字段、勾选引用哪些素材（含 `in`/`out`）、增删音效；选中素材可看缩略图、直接预览视频/音频、改归段与状态；选中段落可改段名与起止。
- 页脚：保存（`Cmd+S`）/ 丢弃改动 / 未保存提示。

**保存即写回工作目录**：`03_视觉设计/脚本.json`、`04_素材/索引.json`；素材改段后文件真的挪到 `04_素材/<新段>/<类型>/`；段改名会把 `03_视觉设计/分段`、`04_素材`、`05_制作工程` 三处同名目录一起改；`待补` 的文件到位后自动转 `已有`（`待确认授权` 不动，授权必须人来确认）；`脚本.json` 的 `changes` 追加一行变更记录。

右上两个按钮对应「反哺」：

- **扫描投料** = `assets.mjs --apply`；
- **收编外部文件** = 把 `04_素材/<段>/<类型>/` 下索引没有的文件编号登记（`note: 外部产出，自动登记`）。

校验规则（硬错误阻断生成，风险项只列出）：

| # | 规则 |
| --- | --- |
| 1 | 镜头 `seg` 必须存在于 `segments`，且时间落在段内 |
| 2 | 镜头时间连续、不重叠、覆盖全片 |
| 3 | 素材编号已登记，文件真实存在，物理位置与 `seg` 一致 |
| 4 | **跨段引用报错**：D02 镜头只能引用 `D02_*` 或 `公共/` |
| 5 | 每个素材至少被一个镜头引用 |
| 6 | `vo` / `scene` / `action` / `transition` 不得为空 |
| 7 | 单镜 >8s 报错、>4s 提示；`onscreen` 读速 >6 字/秒 提示 |
| 8 | 引用 `待补` / `待确认授权` 素材 → 阻断项 |

---

## 8. 目录契约

```text
<项目根>/
├── work/input/{audio,images,video}/   # 只读投料
├── 02_配音/逐字稿.md
├── 03_视觉设计/
│   ├── 大纲.md
│   ├── 脚本.json                      # 唯一时间轴；工作台保存改写这里
│   ├── 审阅.html / 审阅.csv           # 生成物，不手改
│   └── 分段/Dxx_*/
├── 04_素材/
│   ├── 索引.json                      # 映射与状态；工作台保存改写这里
│   └── 公共/  Dxx_*/                  # 图片/视频/音频
├── 05_制作工程/{公共,总装,Dxx_*/}      # 渲染产物回填位（反哺）
└── 09_历史归档/
```

`03_视觉设计/分段/Dxx_*`、`04_素材/Dxx_*`、`05_制作工程/Dxx_*` 使用**同一个 `Dxx_中文名`**；重做某段时不碰其他段。

### 反哺：外部模型渲染完往哪放

```text
更好的模型 ──写出──> 04_素材/<Dxx_段>/<图片|视频|音频>/xxx.mp4
                              │
        assets.mjs --apply 或 工作台「收编外部文件」
                              ▼
                  索引.json  M07 已有 · 外部产出，自动登记
                              ▼
                  脚本.json  shots[].assets 引用 M07
```

外部产出只进 `04_素材/<段>/<类型>/`，**不能直接写进脚本**；登记拿到 `M##` 后才能被镜头引用。`待补` 的素材文件一旦到位自动转 `已有`。

---

## 9. 红线与常见坑

绝不：把实现写进脚本 · 猜时间 · 自造相似素材顶上 · 把文件搬出 `work/input/` · 手改生成物 · 编造认可 · 绕过登记引用外部文件 · 创建 `state.json` / 制作大段表 / QA 表（那是 table-video 的东西）。

| 坑 | 表现 | 避免 |
| --- | --- | --- |
| 越界写实现 | 脚本里出现缓动、帧号、坐标 | 只写意图 |
| 猜时间 | 无依据写精确秒数 | 只写 `句级对点` / `未对点` |
| 按标点切镜 | 一句一张卡 | 按语义组断 |
| 跨段借素材 | D02 用 D03 的截图 | 目录分段 + 校验 4 |
| 绕过登记塞素材 | 直接往段目录放文件 | 先进 `work/input/`，登记后链接 |
| 两套轴 | 又维护分镜卡又维护脚本 | `脚本.json` 唯一 |

---

## 10. 安装、更新与运行

Node.js 18+；`ffprobe` / `ffmpeg` 在 `PATH`（媒体探测与视频缩略图）；macOS 的 `sips` 用于图片缩略图，没有时加 `--no-thumbs`。

### 10.1 安装：给别人用（推荐）

本仓库同时是一个 Claude Code **plugin marketplace**。别人不用克隆仓库，两条命令：

```text
/plugin marketplace add leonxiaopeng/video-sop-xp
/plugin install video-sop-xp@video-sop-xp
```

之后新开会话，`video-sop-xp` 就在 skill 列表里。卸载：

```text
/plugin uninstall video-sop-xp
/plugin marketplace remove video-sop-xp
```

命令行等价写法（CI / 脚本里用）：

```bash
claude plugin marketplace add leonxiaopeng/video-sop-xp
claude plugin install video-sop-xp@video-sop-xp
claude plugin update video-sop-xp          # 拉最新
```

插件装在 `~/.claude/plugins/cache/`，是**快照**：仓库更新后要跑一次 `/plugin update video-sop-xp`。

### 10.2 安装：自己开发时

skill 的源目录就是 `skill/video-sop-xp/`。开发时用软链接，改完立刻生效、不用重装：

```bash
ln -sfn "$(pwd)/skill/video-sop-xp" ~/.claude/skills/video-sop-xp
head -4 ~/.claude/skills/video-sop-xp/SKILL.md      # 校验
```

| 位置 | 作用范围 |
| --- | --- |
| `~/.claude/skills/video-sop-xp/` | 当前用户，所有项目 |
| `<项目>/.claude/skills/video-sop-xp/` | 只在那个项目里（可随项目提交） |

也能复制（冻结某个版本，之后不再自动同步）：

```bash
rm -rf ~/.claude/skills/video-sop-xp
cp -R skill/video-sop-xp ~/.claude/skills/video-sop-xp
```

**注意**：软链接和插件两种装法同时存在会出现两份同名 skill。开发时二选一。

### 10.3 更新

| 装法 | 更新命令 |
| --- | --- |
| 插件（10.1） | `/plugin update video-sop-xp` |
| 软链接（10.2） | `git pull`，无需其他操作 |
| 复制安装 | 重新 `cp -R` 覆盖 |
| 项目内安装 | 换成新版本目录，或改用软链接 |

更新后新开会话生效（当前会话不会重扫描述）。确认装对了：`/skills` 里能看到 `video-sop-xp`，或 `claude plugin details video-sop-xp`。

### 10.4 卸载

```text
/plugin uninstall video-sop-xp          # 插件
```

```bash
rm ~/.claude/skills/video-sop-xp        # 软链接：只删链接
rm -rf ~/.claude/skills/video-sop-xp    # 复制安装：删掉快照
```

### 10.5 在目标项目里跑

`$SKILL` 是 skill 所在目录（会话里会给出「Base directory for this skill: …」）：

- 软链接装法：`~/.claude/skills/video-sop-xp`
- 插件装法：`~/.claude/plugins/cache/video-sop-xp/video-sop-xp/<版本或提交>/`，路径随版本变

```bash
# 在目标项目里，先设一次（示例为软链接装法）
SKILL=~/.claude/skills/video-sop-xp

node "$SKILL/scripts/init.mjs"     --project "$PROJ" --horizontal
node "$SKILL/scripts/assets.mjs"   --project "$PROJ" --apply --assign work/input/归段.json
node "$SKILL/scripts/srt.mjs"      --project "$PROJ"
# 写完大纲（闸一）后
node "$SKILL/scripts/draft.mjs"    --project "$PROJ" --segments seg.json --apply
node "$SKILL/scripts/review.mjs"   --project "$PROJ"
node "$SKILL/scripts/studio.mjs"   --project "$PROJ" --open
```

插件装法下不必记绝对路径，让 Claude 按 `SKILL.md` 里的 `$SKILL/scripts/...` 执行即可。

---

## 11. 发布新版本（维护者）

插件清单**不写 `version`**，`claude plugin update` 因此跟着仓库最新提交走，用户不会卡在旧快照上。

```bash
claude plugin validate skill/video-sop-xp
claude plugin validate .
git add -A && git commit -m "feat: ..." && git push
```

用户侧 `/plugin update video-sop-xp` 即拿到新提交。

要发一个带版本号的里程碑时，再临时补版本：

```bash
# 1. 在 skill/video-sop-xp/.claude-plugin/plugin.json 加 "version": "0.3.0"
# 2. claude plugin tag skill/video-sop-xp    # 生成 video-sop-xp--v0.3.0 tag，并校验清单一致
# 3. git push --tags
# 4. 若不想继续冻结在 0.3.0，删掉 version 字段再提交一次，恢复跟随提交
```

`claude plugin details video-sop-xp` 可以看装了哪个版本。
