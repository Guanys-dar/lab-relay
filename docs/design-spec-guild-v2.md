# Lab Relay v2（算力搭子）— 冒险家协会美术重构规范（Guild Hall v2 Art Overhaul）

> **缘起**：用户在实机验收上一版前端后给出直白反馈——*「现在其实主要是前端太丑了，一点都没有冒险家协会的感觉」*。经审视 live 截图（`final_step_107.png`），信息结构与零截断纪律已经达标，但视觉材质全面退化为「**套在 6px 棕色扁平框里的米色 Jira/Notion SaaS 后台**」。  
> **目标**：在不改动任何后端 Schema、不牺牲零截断/纯浅色/高可读性与 10 项 QA 护栏的前提下，完成一次 **AAA 日系奇幻冒险家协会（*葬送的芙莉莲 / 怪物猎人 / 原神蒙德协会* 明亮日光调性）** 级视觉重塑，让打开页面的第一秒就真正步入**阳光洒满的橡木与羊皮纸委托大厅**。  
> **受众**：`frontend` 美术重构实现与 `verifier` 视觉复验的唯一规范文档。

---

## 0. 精准去 SaaS 化诊断（为什么之前不像协会？）

| 上一版 live 截图病灶 | Guild Hall v2 强制视觉替换 |
| --- | --- |
| **顶栏像纯白 SaaS 导航条**（平庸红矩形按钮 + 细红底线） | **木线描金协会檐口顶栏**（100% 实色暖象牙底 + 橡木黄铜底线 + 手绘 `/assets/guild-crest.png` + 垂落书签式激活指示 + 蜡印描金 `+ 张贴委托` 主按钮） |
| **委托板是纯色 `#DECAA4` 扁平方块**（无木框厚度、无铜角铁、无软木纹理） | **立体倒角胡桃橡木画框 + 四角定制黄铜 L 型铆钉包角 + `/assets/guild-board-cork.png` 真实软木内底 + 18px 木框内投影 + 顶部雕木描金匾额「协会悬赏委托板」** |
| **白色圆角 SaaS 筛选栏硬塞在木框里**（头号出戏元凶） | **彻底删除白色大框！** 改为紧贴木匾下沿的 **木栈/羊皮纸索引切签** + **黄铜镶边凹槽搜索条** + **羊皮纸铜扣印章开关「只看我机器能接的」** |
| **告示卡像白色 Bootstrap 卡片 + 灰色 Jira 2×2 表格 + 绿蓝胶囊** | **博物馆级羊皮纸悬赏令**：`/assets/parchment-paper.png` 肌理 + 纸缘微晕 + **双线雕花内边框与四角菱纹** + **微自然手钉倾角（`-0.45° / +0.38°`）与悬停揭纸抬升** + **24px 铸造黄铜大图钉** + **协会等级徽章（`S / A / B / C`）** + **鎏金书签丝带（`复用环境`）** + **斜盖翠绿木刻印章（`本地已备 / 数据免下载`）** + **无灰底的精装细线规格账本** + **54px/78px 立体反光火漆印** |
| **右侧栏像两张纯白 SaaS 仪表盘卡片** | **前台执事台双件套**：上为 **朱蜡图钉「执事急件便签」**（轮到你处理）；下为 **皮脊铜扣「协会算力名录册」**（顶部探出织锦书签带 + 宝石/提灯状态光点 + 羊皮纸补给包标签） |
| **入厅门禁页只是孤零零的表单盒** | **日光协会大厅全景门厅**：引入手绘水彩钢笔风 **`/assets/guild-hall-banner.png`**，桌面端左画窗右羊皮纸请柬、移动端上画窗下请柬，推门即见阳光协会大厅 |

---

## 1. 手绘美术资产接入规范（`public/assets/`）

所有 4 张定制手绘美术资产存放于 `public/assets/`（前端直接通过绝对路径 `/assets/...` 引用），并内置纯 CSS/SVG 优雅降级，确保慢网或离线时版面零闪烁、零破图：

| 资产路径 | 美术内容与用途 | CSS / JSX 使用方式与亮度约束 |
| --- | --- | --- |
| `/assets/guild-hall-banner.png` | 16:9 明亮日光水彩钢笔风「冒险家协会接待大厅」插画 | 用于 **入厅门禁页（`GuildGatePage`）** 主画窗（`object-fit: cover; object-position: center 42%`）；也可作为 **委托板顶部/规则页** 极轻装饰画框（不得遮挡文字）。严禁压暗叠加黑蒙层，仅底边可用柔和暖纸渐变 `linear-gradient(to top, rgba(44,26,12,0.58) 0%, transparent 55%)` 衬托底部铭文。 |
| `/assets/guild-crest.png` | 手绘古铜金与朱红盾形「算力搭子协会纹章」 | 用于 **全局顶栏品牌区（`38×38px`）**、**入厅门禁页骑缝章（`56×56px`）**、**六条护栏宪章铭牌顶冠（`54×54px`）**。加 `filter: drop-shadow(0 2px 4px rgba(52,30,12,0.22))`；`onError` 时自动回退到 `<GuildCrestFallback />` SVG。 |
| `/assets/guild-board-cork.png` | 无缝暖天然细粒软木/亚麻公告板底纹 | 用于 **橡木委托板内底 `.guild-board-surface`**：`background: var(--bg-board) url("/assets/guild-board-cork.png") repeat; background-size: 360px 360px;` 叠加温暖径向微光与四边内投影，使纯白羊皮纸告示形成强物理反差。 |
| `/assets/parchment-paper.png` | 无缝极浅手工象牙棉羊皮纸纹理 | 用于 **告示卡、卷轴详情、执事便签、名录册内页、护栏铭牌、门禁请柬**：`background-color: var(--bg-parchment); background-image: linear-gradient(180deg, rgba(255,253,246,0.52) 0%, rgba(248,239,220,0.46) 100%), url("/assets/parchment-paper.png"); background-size: auto, 320px 320px;`（浅色半透白纱层确保文字对比度始终 `≥ 11:1`，纸纹清晰但不脏字）。 |

---

## 2. 视觉令牌升级（`web/styles/tokens.css` — Light Mode Only）

在保留原有语义变量名的基础上，深化**日光石膏墙、立体胡桃橡木、鎏金古铜、皮革装帧与朱砂火漆**层次，**严格锁死浅色模式**（`color-scheme: light`）：

```css
:root {
  color-scheme: light;

  /* === 1. 日光协会大厅墙面与纸张表面 === */
  --bg-wall: #F4ECDD;                 /* 暖日光石灰墙基底 */
  --bg-wall-sun: #FFFBF0;             /* 左上窗光暖辉 */
  --bg-wall-shade: #E9DEC9;           /* 墙角温润过渡 */
  --bg-topbar: #FAF4E6;               /* 100% 实色暖象牙檐口顶栏（严禁半透明穿底！） */
  --bg-topbar-bottom: #F2E7D1;        /* 顶栏微妙实体渐变下沿 */

  --bg-board: #C9A978;                /* 软木底板暖色回退（托起浅象牙羊皮纸） */
  --bg-parchment: #FCF8EC;            /* 手工羊皮纸底色 */
  --bg-parchment-hover: #FFFDF6;      /* 悬停揭起微亮 */
  --bg-parchment-tint: #F5ECD8;       /* 账本浅洗色 / 交付证书底 */
  --bg-ledger: #EFE5CE;               /* 代码槽与嵌套槽底 */
  --bg-modal: #FEFBF2;                /* 弹窗纸底 */

  /* === 2. 立体雕刻胡桃橡木 & 皮革装帧 === */
  --wood-dark: #432815;               /* 木框深槽/外阴角 */
  --wood-outer: #5C391E;              /* 胡桃橡木深脊 */
  --wood-mid: #7B4F2B;                /* 暖橡木主面 */
  --wood-light: #9E6E42;              /* 受光木棱高光 */
  --wood-plaque-top: #5B381D;         /* 雕木匾额顶色 */
  --wood-plaque-bottom: #422713;      /* 雕木匾额底色 */
  --leather-spine: #6B3F22;           /* 算力名录册深栗皮脊 */
  --leather-edge: #4B2A15;            /* 皮脊暗边 */

  /* === 3. 墨色与雕版线 === */
  --ink-primary: #211810;             /* 浓郁铁胆墨（对比度 >13.5:1） */
  --ink-secondary: #4F4134;           /* 暖胡桃正文墨（对比度 ~8.2:1） */
  --ink-muted: #7B6A58;               /* 字段名与注脚（对比度 ≥4.9:1） */
  --ink-faint: #9E8E7B;               /* 占位符与禁用提示 */
  --border-subtle: #E6D9C0;
  --border-default: #D2C0A0;
  --border-strong: #B49A72;
  --rule-ink: #342417;                /* 卷轴雕版粗横线 */
  --rule-gold: rgba(166, 124, 55, 0.36); /* 羊皮纸内框描金细线 */

  /* === 4. 协会朱砂、古铜鎏金与宝石语义色 === */
  --crimson: #9E2620;
  --crimson-bright: #BA342C;
  --crimson-hover: #821D18;
  --crimson-deep: #651410;
  --crimson-soft: #FBEFEA;
  --crimson-border: #E0AEAA;

  --brass: #A6792E;
  --brass-bright: #D6AE5A;
  --brass-gold: #F1D384;
  --brass-dark: #6B4916;
  --brass-soft: #F9F0DA;
  --brass-border: #D9BC7E;

  --pine: #1F6347;                    /* 翠绿木刻印泥 / 此刻空闲宝石 */
  --pine-bright: #2F8B65;
  --pine-hover: #174D37;
  --pine-soft: #EAF5EF;
  --pine-border: #A3CEBA;

  --slate: #295270;                   /* 暮蓝 / B级与夜间常空 */
  --slate-soft: #ECF2F7;
  --slate-border: #AFC6D7;

  --ochre: #B06316;                   /* 琥珀沙漏 / 需排队 / 待验收 */
  --ochre-soft: #FDF3E3;
  --ochre-border: #E6C18B;

  --teal-wax: #245B61;
  --teal-soft: #E9F3F4;
  --teal-border: #AECBD0;

  /* === 5. 物理立体层次阴影（全暖棕基色，零纯黑脏影） === */
  --shadow-board-outer: 0 12px 32px rgba(48, 28, 12, 0.18), 0 3px 8px rgba(48, 28, 12, 0.14);
  --shadow-board-inset: inset 0 4px 16px rgba(42, 22, 8, 0.38), inset 0 0 28px rgba(58, 34, 14, 0.22);
  --shadow-notice: 0 2px 4px rgba(42, 24, 10, 0.22), 0 8px 18px rgba(42, 24, 10, 0.14);
  --shadow-notice-hover: 0 6px 12px rgba(42, 24, 10, 0.24), 0 16px 30px rgba(42, 24, 10, 0.18);
  --shadow-scroll: 0 3px 8px rgba(46, 28, 12, 0.11), 0 14px 32px rgba(46, 28, 12, 0.09);
  --shadow-ledger-book: 0 4px 12px rgba(46, 28, 12, 0.14), 0 1px 3px rgba(46, 28, 12, 0.12);
}
```

**大厅墙面日光氛围（`body`）**：
```css
body {
  background-color: var(--bg-wall);
  background-image:
    radial-gradient(ellipse 950px 580px at 14% 0%, rgba(255, 252, 242, 0.78) 0%, transparent 65%),
    radial-gradient(ellipse 780px 520px at 88% 12%, rgba(235, 219, 190, 0.42) 0%, transparent 68%),
    var(--noise-svg);
  background-attachment: fixed;
}
```
> 注：`--noise-svg` 在墙面上应放在 `body::before` 以 `opacity: 0.028` 铺设，避免与背景色叠浑。

---

## 3. 核心装饰 SVG 与工艺组件规范（`web/components/GuildSvg.tsx`）

下列 6 组手工工艺组件是让整个站点「一秒入戏」的视觉脊梁，全部零外部依赖、直接内置精确 `viewBox`：

### 3.1 古铜 L 型包角与铆钉（`<BrassCornerBracket position="tl"|"tr"|"bl"|"br" />`）
安装于橡木委托板外框四角与六条护栏宪章板四角（尺寸 `54×54px`，移动端 `38×38px`）：
```tsx
// 基准朝向为左上角 (tl)，其余三角通过 CSS transform: scaleX(-1) / scaleY(-1) / scale(-1) 镜像
<svg viewBox="0 0 56 56" width={size} height={size} aria-hidden="true" className={`brass-bracket bracket-${position}`}>
  <defs>
    <linearGradient id={`br-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stopColor="#EBD08A" />
      <stop offset="48%" stopColor="#B88738" />
      <stop offset="100%" stopColor="#6D4915" />
    </linearGradient>
    <radialGradient id={`rv-${uid}`} cx="32%" cy="30%" r="70%">
      <stop offset="0%" stopColor="#FFF2C6" />
      <stop offset="55%" stopColor="#C1903E" />
      <stop offset="100%" stopColor="#5C3B0E" />
    </radialGradient>
  </defs>
  {/* L 型锻铜角铁 */}
  <path
    d="M 2 2 L 46 2 L 54 7.5 L 46 13.5 L 22 13.5 C 16 13.5 13.5 16 13.5 22 L 13.5 46 L 7.5 54 L 2 46 Z"
    fill={`url(#br-${uid})`}
    stroke="#4A2E0D"
    strokeWidth="1.2"
    strokeLinejoin="round"
  />
  {/* 内凹鎏金饰线 */}
  <path
    d="M 5.5 5.5 L 43 5.5 L 48.2 7.5 L 43 9.8 L 20.2 9.8 C 13.4 9.8 9.8 13.4 9.8 20.2 L 9.8 43 L 7.5 48.2 L 5.5 43 Z"
    fill="none"
    stroke="#FCE8B0"
    strokeOpacity="0.62"
    strokeWidth="0.85"
  />
  {/* 三枚球面铜铆钉 */}
  <circle cx="8.6" cy="8.6" r="3.1" fill={`url(#rv-${uid})`} stroke="#4A2E0D" strokeWidth="0.7" />
  <circle cx="34.5" cy="7.6" r="2.2" fill={`url(#rv-${uid})`} stroke="#4A2E0D" strokeWidth="0.65" />
  <circle cx="7.6" cy="34.5" r="2.2" fill={`url(#rv-${uid})`} stroke="#4A2E0D" strokeWidth="0.65" />
</svg>
```
- 定位：`position: absolute; pointer-events: none; z-index: 4; filter: drop-shadow(0 2px 3px rgba(34,18,6,0.42));` 紧贴木框外沿 `-2px`。

### 3.2 协会悬赏等级纹章（`<QuestRankCrest gpuHours size="sm"|"lg" />`）
**完全基于现有 `getQuestGpuHours(quest)` 前端派生，零后端改动！** 让每张委托卡一眼具备经典冒险游戏的任务威严与算力量级辨识度：

| 等级 | 卡时区间（`getQuestGpuHours`） | 中文悬浮提示 | 盾框金边 | 珐琅底色渐变 | 印字墨色 | 专属饰点 |
| --- | --- | --- | --- | --- | --- | --- |
| **`S`** | `≥ 200 卡时` | `S 级重型委托（≥200 卡时）` | `#F5D883 → #A9721B` | 帝王朱红 `#A8241E → #69110D` | 亮金 `#FFF2C2` | 盾顶三点金冠微饰 |
| **`A`** | `60 – 199 卡时` | `A 级高阶委托（60–199 卡时）` | `#E6BF6F → #91601D` | 赭铜石榴 `#913B1D → #5D210C` | 象牙 `#FFF7E6` | 盾底单菱点 |
| **`B`** | `16 – 59 卡时` | `B 级标准委托（16–59 卡时）` | `#DAB86E → #856025` | 皇家暮蓝 `#2C5676 → #19374E` | 浅银 `#F2F8FC` | 盾底单菱点 |
| **`C`** | `< 16 卡时` | `C 级轻量快单（<16 卡时）` | `#CEAF6B → #7D5E29` | 森林松绿 `#27634A → #184231` | 浅翠 `#EFFAF5` | 无额外饰点 |

- 尺寸：`sm = 26×29px`（告示卡左上角单号旁）、`lg = 36×40px`（详情卷轴头）。
- SVG 轮廓（`viewBox="0 0 32 36"`）：
  - 外盾：`M 16 1.5 L 29.5 6.5 L 28 21.5 C 27 28 22 32.5 16 34.5 C 10 32.5 5 28 4 21.5 L 2.5 6.5 Z`
  - 内珐琅：`M 16 4.4 L 26.6 8.4 L 25.3 20.8 C 24.5 26 20.5 29.7 16 31.3 C 11.5 29.7 7.5 26 6.7 20.8 L 5.4 8.4 Z`
  - 上半镜面切光：`M 5.4 8.4 L 16 4.4 L 26.6 8.4 L 26 14.2 Q 16 12.2 6 14.2 Z`（`fill="rgba(255,255,255,0.14)"`）
  - 居中衬线字母：`x="16" y="19.5" fontFamily="var(--font-serif)" fontWeight="800" fontSize="15.5"`。

### 3.3 升级版 3D 雕塑火漆印（`<WaxSeal size="sm"|"lg" />`）
放大并增强蜡质高光与压印深度（**`sm = 54×54px`**、**`lg = 78×78px`**）：
- 保留 10 瓣手泼有机蜡边，新增 3 处质变细节：
  1. **底沿外溢蜡影层**：底部复用偏移 `translate(0.8, 1.4)` 深色暗边，营造厚实蜡滴隆起感。
  2. **蜡唇光泽高光弧**：`<path d="M 13.5 19.5 A 22 22 0 0 1 38.5 10.6" fill="none" stroke="rgba(255,252,240,0.38)" strokeWidth="2.1" strokeLinecap="round" />`，一笔赋予真实热蜡光泽。
  3. **深凹印床内阴环**：印床内侧加 `<circle cx="32" cy="32" r="20.1" fill="none" stroke="rgba(20,10,4,0.34)" strokeWidth="1.6" />` + 印文加极轻凹雕文字影 `filter` 或偏移 `0.6px` 深底字重影，让「待接 / 运行 / 待验 / 退回 / 结案 / 草稿」如实心金属章压出。

### 3.4 24px 立体铸造黄铜大图钉（`<BrassPin size={24} variant="brass"|"crimson" />`）
- 尺寸由 v1 偏小的 `18px` 升级至 **`24×24px`**（卷轴四角双钉 `20×20px`），增加外圈底座阴影环、双阶车削金属倒角与强烈高光点；新增 `variant="crimson"`（朱红烤漆钉帽 + 黄铜底座）专用于右侧 **执事急件便签**！

### 3.5 翠绿木刻印章（`<InkStamp label="数据免下载"|"本地已备" />`）
替代普通绿色 Bootstrap 胶囊，呈现真实的**斜盖手刻印泥章**：
```css
.guild-ink-stamp {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  font-family: var(--font-serif);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--pine);
  background: rgba(31, 99, 71, 0.06);
  border: 1.5px solid rgba(31, 99, 71, 0.68);
  outline: 1px solid rgba(31, 99, 71, 0.24);
  outline-offset: -3px;
  border-radius: 2px;
  transform: rotate(-2.4deg);
  white-space: nowrap;
}
```

### 3.6 鎏金书签丝带（`<ReuseRibbon />`）
用于标识 `复用环境`（派生自已结案/前序委托的续跑单）：
- 呈现为带**燕尾切口**与**上下描金细线**的古铜鎏金丝带（`background: linear-gradient(180deg, #FBF0CF 0%, #EFD89E 100%)`，边框 `1px solid #C69B46`，内藏 `inset 0 1px 0 rgba(255,255,255,0.65)`，右侧 `clip-path: polygon(0 0, 100% 0, calc(100% - 6px) 50%, 100% 100%, 0 100%)` 留出干净燕尾，右侧多留 `10px` padding 绝不切字）。

---

## 4. 全局壳层与日光门厅重构

### 4.1 协会檐口顶栏（`TopBar` — 100% 实色零穿底）
- **尺寸与材质**：桌面高 **`66px`**，`position: sticky; top: 0; z-index: 40`；背景 `linear-gradient(180deg, var(--bg-topbar) 0%, var(--bg-topbar-bottom) 100%)`（**100% 不透明**，零毛玻璃穿底）；底部双层建筑檐线：`border-bottom: 2px solid var(--wood-mid)` + `box-shadow: inset 0 -1px 0 rgba(214, 174, 90, 0.72), 0 3px 12px rgba(48, 28, 12, 0.10)`。
- **左品牌区**：`<img src="/assets/guild-crest.png" width={38} height={38} />` + 宋体 `算力搭子`（`20px` bold `#23170D`）+ 下标 `冒险家委托厅 · LAB RELAY`（`10px`, `--brass-dark`, `letter-spacing: 0.08em`）。
- **中左主导航（4 项）**：`委托板 [N]`、`空闲算力`、`接入 Agent`、`六条护栏`。
  - **激活态（书签垂饰效果）**：当前项不仅加粗文字，底部从檐口向下延伸一枚宽 `28px`、高 `6px` 的 **朱红描金垂坠书签尖（CSS 燕尾/梯形微标）**，彻底告别平庸 SaaS 直线！
- **右操作区**：
  - 实时同步指示改为 **温润翠绿提灯宝石点**（`7px` 径向发光圆点 + `已同步` `12px` 暖灰字）。
  - 主按钮 **`+ 张贴委托`**（按钮 `aria-label` 与视觉清晰，内含羽毛笔或 `+` 图标）：深朱砂渐变 `linear-gradient(180deg, #B9342C 0%, #8E201A 100%)`，描边 `1px solid #64130F`，内描金顶线 `inset 0 1px 0 rgba(255, 224, 168, 0.38)`，圆角 `3px`，厚重实体阴影 `0 2px 6px rgba(101, 20, 16, 0.28)`。
  - 用户印章头像保留圆章结构，外加 `1.5px solid var(--brass-bright)` 古铜环边。
- **移动端（`< 768px`）**：双行实色檐口顶栏（Row 1 `54px` 品牌+发布+头像；Row 2 `40px` 4 等分导航），确保 `390px` 零横向溢出。

### 4.2 私密门禁页 — 「日光协会门厅 · 凭证入厅」（`GuildGatePage`）
未登录用户打开任意 URL 均进入此页（零数据泄露）：
- **桌面端（`>= 860px`）双栏建筑画框（`max-width: 920px`，居中，外覆 10px 胡桃橡木框 + 四角 `<BrassCornerBracket />`）**：
  - **左栏（52%）— 日光协会大厅全景画窗**：全幅铺陈 **`/assets/guild-hall-banner.png`**，画窗内部加 `1px solid rgba(241, 211, 132, 0.55)` 内描金框；底缘自然叠加暖褐渐隐铭文带：宋体 `算力搭子 · 实验室内部委托厅` + 一句话 `校内师弟贴出调通实验，公司师兄借空闲与排队算力接单跑完`。
  - **右栏（48%）— 羊皮纸入厅凭证区**：使用 `/assets/parchment-paper.png`，上方居中一枚 **`/assets/guild-crest.png`（`52×52px`）**，优雅双切签 `成员登录` | `凭邀请码入厅`（首次部署自动呈现 `初始化协会大厅 · 创建首位管理员`），下方表单与蜡印主按钮 `验明凭证，步入大厅`。
- **平板 / 移动端（`< 860px`）**：垂直单栏（`max-width: 460px`），上方 `190px` 高画窗展示 `/assets/guild-hall-banner.png` + 骑缝叠加 `52px` 协会纹章，下方紧接羊皮纸表单，手机 `390×844` 一屏舒适可读。

---

## 5. 主战场 — 橡木铜角冒险家委托板（`BoardPage` `/`）

### 5.1 立体胡桃橡木画框 + 真实软木底板
- **外木框 `.guild-board-frame`**：
  - `position: relative; border-radius: 6px; padding: 15px;`（移动端 `padding: 9px`）
  - 模拟 3D 倒角胡桃实木：`background: linear-gradient(155deg, #97683E 0%, #764B28 36%, #5B381C 72%, #472A14 100%);`
  - 立体倒角阴影：`box-shadow: inset 0 2px 1px rgba(255, 228, 182, 0.32), inset 0 -2px 2px rgba(32, 16, 6, 0.55), var(--shadow-board-outer);`
  - 四角严格安装 4 枚 **`<BrassCornerBracket />`**！
- **内凹软木板面 `.guild-board-surface`**：
  - `border: 2px solid var(--wood-dark); border-radius: 2px;`
  - `background-color: var(--bg-board); background-image: radial-gradient(ellipse at 50% 28%, rgba(255,244,218,0.18) 0%, rgba(78,46,18,0.16) 100%), url("/assets/guild-board-cork.png"); background-size: auto, 360px 360px;`
  - `box-shadow: var(--shadow-board-inset);`（真实木框投在软木上的深陷立体影！）
  - 内边距：`padding: 18px 20px 24px`（移动端 `12px 10px 18px`）。

### 5.2 雕木描金匾额（取代平淡标题行）
位于软木板顶部居中横跨整宽的**雕木招牌 `.board-wood-plaque`**：
- 外观：`background: linear-gradient(180deg, var(--wood-plaque-top) 0%, var(--wood-plaque-bottom) 100%)`，边框 `1.5px solid #2D180A`，内嵌鎏金双线 `inset 0 0 0 3px rgba(214, 174, 90, 0.26)`，四角 4 枚 `6px` 迷你黄铜钉头，立体投影 `0 4px 10px rgba(36, 18, 6, 0.32)`，总高度控制在 **`64–70px`**（绝不侵占首屏！）。
- 内容左右分布：
  - **左**：鎏金烫字宋体 **`协会悬赏委托板`**（`20px` bold `#FBF0D2`，微妙雕刻字影 `0 1px 2px rgba(24,12,4,0.65)`）+ 同行暖金副句 `调通的实验贴榜悬赏，空闲算力即揭即跑`（`12.5px`, `#DFC69B`）。
  - **右**：4 枚内嵌 **铜框计数铭牌**（点击直接筛选）：`待接 [1]` · `进行 [2]` · `待验 [1]` · `结案 [1]`（数字用亮金等宽 `#F6DA8E`）。

### 5.3 彻底消灭白色 SaaS 筛选栏 → 木栈索引切签与铜边工具栏
紧贴木匾下方（`margin: 14px 0 18px`），**直接铺在软木板上，不再包裹在任何白色大盒子里！**
- **第一行（羊皮纸索引切签组 `.board-tabs-rail`）**：
  - 未选中切签：暖半透羊皮纸签（`background: rgba(252, 246, 232, 0.72)`，`border: 1px solid rgba(107, 73, 22, 0.32)`，`color: #3D2816`，`border-radius: 3px`，`height: 30px`），轻浮于软木上。
  - **选中切签**：实色象牙羊皮纸（`#FFFDF6`），顶部 `2.5px solid var(--crimson)` 书签边，边框 `1px solid var(--brass)`，抬升阴影 `0 2px 6px rgba(42,24,10,0.22)`，加粗铁胆墨字。
- **第二行（或大屏同行右侧，`.board-controls-ledge`）**：
  - **「只看我机器能接的」铜扣印章开关**：
    - 未激活：暖古纸胶囊（`background: rgba(252,247,235,0.88)`，`border: 1px solid rgba(123,79,43,0.45)`，黄铜盾/芯片图标 + 深棕字 + 柔和计数标）。
    - 激活：深松绿印泥感实底（`linear-gradient(180deg, #277354 0%, #1C563E 100%)`），象牙白字 + 亮金计数标 `可接 1`，一眼极具仪式感！
  - **黄铜镶边凹槽搜索条**：`background: rgba(255, 251, 240, 0.90)`，`border: 1.5px solid rgba(138, 97, 50, 0.55)`，内凹阴影 `inset 0 1px 3px rgba(58, 34, 14, 0.14)`，聚焦态外泛 `2px` 鎏金光环。宽度桌面 `248px`，移动 `100%`。

### 5.4 博物馆级羊皮纸悬赏告示卡（`NoticeCard` — 零截断 + 极致质感）
板内 2 列网格（`grid-template-columns: repeat(2, minmax(0, 1fr))`，`gap: 20px`，`< 820px` 单列）：

1. **纸张载体与物理悬停**：
   - 背景采用 `/assets/parchment-paper.png` 混合浅象牙纱层，边缘加极轻复古晕染 `inset 0 0 20px rgba(176, 134, 70, 0.13)`，实体阴影 `--shadow-notice`。
   - **雕花内双线边框**：通过 `.notice-card::after`（`inset: 6px; border: 1px solid var(--rule-gold); pointer-events: none;`）绘制精致内边框；四角点缀 4 个 `5px` 小金菱角标（CSS 渐变或轻量 SVG）。
   - **手钉自然微倾角**（克制而生动！）：
     ```css
     @media (min-width: 820px) {
       .notice-grid > .notice-card:nth-child(4n + 1) { transform: rotate(-0.48deg); }
       .notice-grid > .notice-card:nth-child(4n + 2) { transform: rotate(0.42deg); }
       .notice-grid > .notice-card:nth-child(4n + 3) { transform: rotate(0.32deg); }
       .notice-grid > .notice-card:nth-child(4n + 4) { transform: rotate(-0.36deg); }
       .notice-grid > .notice-card:hover,
       .notice-grid > .notice-card:focus-visible {
         transform: rotate(0deg) translateY(-4px) scale(1.006);
         box-shadow: var(--shadow-notice-hover);
         z-index: 3;
       }
     }
     ```
     *（`@media (prefers-reduced-motion: reduce)` 下自动归零不旋转）*
   - **顶部图钉**：居中 1 枚 **`24×24px` `<BrassPin />`**（`top: -10px`），若是 `S` 级大单则呈现顶部左右对称双黄铜钉！
   - **`轮到你` 标识**：顶部 3px 朱砂顶边 + 右上角内折朱红小缎带 `轮到你`（高 `21px`，绝不遮挡图钉与内框）。
2. **Zone 1（等级纹章 + 单号 + 协会印章带）**：
   - 左侧：**`<QuestRankCrest gpuHours size="sm" />`** 紧跟等宽单号 `LR-0005`（`--ink-muted`）。
   - 紧接语义徽章（全部去 Bootstrap 化）：
     - `复用环境` → **`<ReuseRibbon />`**（鎏金燕尾丝带）
     - `数据免下载 / 本地已有数据` → **`<InkStamp />`**（斜盖翠绿木刻印章）
     - `指名` → 靛蓝细金边签 `指名`
     - `圈内已有缓存` → 静谧古纸虚线小签
3. **Zone 2（标题与目标）**：
   - 保持 `17px` 宋体粗体（≤2 行）+ `13px` 暖胡桃摘要（≤2 行），高可读零拥挤。
4. **Zone 3（精装细线规格账本 — 彻底告别灰色 Jira 表格！）**：
   - **取消实色灰框与厚重边框**！改为极轻暖洗底 `rgba(166, 121, 46, 0.055)`，上下采用 **典籍双细线**（上边界用 `1px solid rgba(133, 93, 59, 0.36)` 并在正中央嵌 1 枚 `6px` 古铜菱形 `◆`！下边界 `1px solid rgba(133, 93, 59, 0.28)`），内部 2×2 格子仅用极淡虚线 `1px dotted rgba(133, 93, 59, 0.30)` 分隔。
   - 每个字段名前配 `11px` 古铜微图标（`Cpu` 算力需求、`Clock` 预估卡时、`Database` 数据体量、`Calendar` 期限投入）。
   - **严守零截断铁律**：全格禁止 `ellipsis`，所有数字+单位（`80GB`、`×4`、`36 卡时`、`340 GB`、`可续跑`）强制 `.nowrap`。
5. **Zone 4（条件进展条）**：
   - 进行中：古铜细轨 + 深青铜釉进度填充条（`height: 4px`）+ 1 行清晰等宽进度。
   - 已退回：朱砂轻印提示带；可接：翠绿小勾提示行。
6. **Zone 5（落款与 54px 3D 雕塑火漆印）**：
   - 左两行落款（`委托人` / `冒险者`），右锚定 **`<WaxSeal size="sm" />`（`54×54px`）**，视觉分量与质感大幅跃升。

---

## 6. 右侧协会前台 — 执事急件便签 & 皮革装帧算力名录册

右侧 `316px` Sticky 值守台彻底告别两张白盒，化身为协会接待柜台上的两件实物：

### 6.1 「执事急件 · 轮到你处理」（Pinned Steward's Slip）
- 外壳：`/assets/parchment-paper.png` 羊皮纸便签，顶部居中 1 枚 **朱红烤漆图钉 `<BrassPin variant="crimson" />`**，左侧双线朱砂装订边 `border-left: 3.5px double var(--crimson)`，实体轻影。
- 顶栏：宋体 `执事急件` + 副标 `轮到你处理` + 朱红火漆计数圆标。
- 条目间采用淡褐信笺横格线（`border-bottom: 1px dashed rgba(133,93,59,0.28)`）；无待办时以温润字句收尾：`执事台清空 · 眼下没有待你落印的委托`。

### 6.2 「协会算力名录册」（Leather-Trimmed Bound Compute Ledger）
- **皮革装帧外壳 `.guild-ledger-book`**：
  - 左侧 **`8px` 宽深栗色皮革书脊**（`linear-gradient(90deg, var(--leather-edge) 0%, var(--leather-spine) 65%, #84512D 100%)`），内侧附 `1px dashed rgba(241, 211, 132, 0.48)` 烫金缝线！
  - **右上角探出实体织锦书签带**：`position: absolute; top: -4px; right: 18px; width: 20px; height: 32px;` 深朱红底 + 中央金丝线 + 下端燕尾切口（`clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 76%, 0 100%)`）+ 柔和投影！
  - 右侧上下两角饰以精巧 `14px` 迷你黄铜书角扣（CSS 金属角标）。
  - 纸页内底：`/assets/parchment-paper.png`，阴影 `--shadow-ledger-book`。
- **名录成员行**：
  - 头部：`空闲算力速览`（宋体）+ 右上角（避开书签带）`全部名录 →`。
  - **宝石/提灯式实时状态标**：
    - `idle_now`（`此刻空闲`）：`8px` 翠绿发光宝石点（`radial-gradient(#7CE5B5, #1F6347)` + `box-shadow: 0 0 6px rgba(47,139,101,0.55)`）+ 翠绿篆感文字。
    - `idle_nights`（`夜间常空`）：暮蓝星月徽点 + 靛蓝字。
    - `queued`（`需排队`）：琥珀沙漏微标 + 赭黄字。
    - `busy`（`暂忙`）：暗锡灰点。
  - **羊皮纸补给包标签**（数据集缓存芯片）：告别灰蓝 Bootstrap 小框！改为浅暖牛皮纸签（`background: #F6ECD6`，`border: 1px solid #D4BC8B`，左侧微圆孔/铜点，等宽小字 `imagenet-1k`、`nuscenes-v1.0`）。
  - 底部操作键：古铜镶边复古按钮 `登记 / 更新我的算力名录`。

---

## 7. 委托卷轴详情与全站其余页面视觉统一

### 7.1 委托卷轴详情（`/q/:id`）
- **左侧：展开的正式协会委托卷轴（`.quest-scroll-sheet`）**：
  - 顶部与底部各配一条 **车削橡木描金卷轴横杆装饰条**（`height: 10px`，横向深浅木纹渐变 + 两端 `14px` 黄铜轴头微凸起，移动端适当精简厚度保持清爽不占屏）。
  - 正文铺陈 `/assets/parchment-paper.png` + 四周 `inset: 10px` 淡金内框线 + 顶角双 `<BrassPin size={20} />`。
  - 卷轴头左侧加入 **`<QuestRankCrest size="lg" />`（`36×40px`）** 与单号/徽章（含 `复用环境` 鎏金丝带、`本地已备` 翠绿印章），右侧锚定 **`78×78px` 3D `<WaxSeal size="lg" />`**。
  - 4 列规格账本延续精装雕版横线（顶 `2px` 铁胆粗线 + `1px` 金线双轨），严保 `.nowrap` 防孤字折行。
  - 交付回执升级为 **协会结案核验证书卡**：左上角/右上角带倾斜 `已交付核验` 翠绿或琥珀木刻印章，双栏清单清晰明了。
  - 卷轴分节标题使用 `◆` 古铜菱形 + 右延渐淡金线（`flex: 1; height: 1px; background: linear-gradient(90deg, var(--rule-gold), transparent)`）。
- **右侧：协会前台落印台（`QuestActionDesk`）**：
  - 顶部 `6px` 暖胡桃木线压边 + `/assets/parchment-paper.png` 纸底。
  - **5 步里程碑改为「罗盘远征轨迹」**：节点采用 **旋转 45° 菱形黄铜/宝石路标**（已完成松绿实心菱 + 勾、当前朱红/青铜双环菱、退回焦绯红 `!` 菱、未达羊皮纸描边菱），连线用古铜虚实轨迹线！
  - 当前行动卡严格遵守 **1 句短说明 + 1 个蜡印风格朱红/鎏金主按钮**；`<AgentHintPill />` 升级为精致的 **黄铜信使标签（`交给随行 Agent ▾`）**，默认折叠 1 行零刷屏。
  - **移动端（`< 1024px`）严格保持现有优先堆叠顺序**：卷轴头 + 2×2 账本 → 行动台 → 交付回执 → 正文/流转日志。

### 7.2 空闲算力板（`/gpus` — 协会算力与补给名录）
- 页头升级为紧凑 **木框铜字标牌横幅**（高 `~68px`），下方筛选行沿用木栈胶囊与 `280px` 宽铜边搜索框（完整显示占位符 `搜数据集或显卡（如 ImageNet）`）。
- 左列成员算力卡采用 **羊皮纸装帧名录页**（四角细金纹、发光提灯状态徽章、牛皮纸补给包数据集芯片、卡脚虚线内嵌可接委托便签条）。
- 右列 `我的算力` 面板采用 **个人装备与坐骑登记表** 质感（深栗皮脊顶条 + 浮雕按压感 2×2 实时状态石砖按钮 + 内联配置 + 底部铜边 `lab-relay gpu sync` 胶囊）。

### 7.3 发布委托（`/new` — 拟定委托卷轴）
- 顶部 3 步引导卡使用 **古铜印章罗马序号 `I` / `II` / `III`** + 羊皮纸三联画式紧凑横条。
- 草稿列表每项作为 **待落印草稿卷轴条**（左附 38px 素锡灰 `草稿` 小火漆印 + 就绪度胶囊 + 朱红 `核对并落印发布` 按钮）。
- 手动 / YAML 编辑器的右侧粘性预检面板呈现为 **执事核验账单**（通过项松绿勾、密钥/本机路径泄露项朱红警示印）。

### 7.4 接入 Agent & 通知设置（`/agent`）
- 4 张羊皮纸装帧卡片加淡金双线顶饰与古铜图标：
  - 个人访问令牌 → `随行 Agent 令牌（通行印信）`
  - CLI / MCP / Skill → 羊皮纸与橡木顶栏 `<CodeBlock wrap />`（确保命令与 Skill 引导自动折行零溢框）
  - 人机分工对照 → 双栏经典账本
  - Webhook 设置 → `飞书信鸽与 Webhook 通知`（保持清晰的飞书/通用术语与测试按钮）

### 7.5 六条护栏（`/rules` — 协会宪章铭牌）
- 整页视觉高光之一！居中 `max-width: 960px` 呈现为一块 **镶嵌在橡木边框与四角 `<BrassCornerBracket />` 中的「协会六条护栏宪章牌」**：
  - 顶部居中 **`/assets/guild-crest.png`（`54×54px`）** + 宋体大标题 `协会六条协作护栏` + 古铜双横线雕饰。
  - 内部 2×3 网格铺陈 6 块精装羊皮纸铭牌（复古黄铜罗马序号 `I`–`VI` 嵌于小菱形铜框内 + 宋体标题 + 2 句直白中文规则）。

---

## 8. 不可回退的 10 项实用性与 QA 硬护栏

本次纯美术与氛围重构**严禁以牺牲可用性为代价**，实现后必须 100% 通过下列验证：

1. **纯浅色阳光基调**：所有墙面、软木、羊皮纸与插画均为明亮暖日光浅色，无暗黑风、无浑浊重暗角。
2. **零文本截断**：告示卡 2×2 账本、详情 4 列账本、`/gpus` 算力卡与搜索框占位符零省略号、零孤字单位折行（`.nowrap` 完整保留）。
3. **100% 不透明顶栏**：`TopBar` 保持实色不透明，滚动时页面文字绝不穿底。
4. **对比度达标（WCAG AA/AAA）**：羊皮纸纹理上覆浅象牙半透提亮层，正文墨色对比度 ≥ 8:1，辅助标签 ≥ 4.6:1，雕木匾额浅金字对比度 ≥ 7:1。
5. **代码/提示词折行与独立顶栏**：`<CodeBlock wrap />` 保留，复制按钮永不遮挡日志与命令。
6. **移动端 `390×844` 零横向溢出**：木框厚度、包角尺寸、倾角旋转（`< 820px` 关闭）、卷轴木杆在手机端自动收窄适配，无水平滚动条，详情页行动台仍优先位于正文之前。
7. **无多余后端改动**：`S / A / B / C` 等级徽章完全由 `getQuestGpuHours(quest)` 在前端纯计算派生。
8. **中文领域术语清晰实用**：保持「委托人 / 冒险者 / 算力需求 / 预估卡时 / 数据免下载 / 复用环境 / 飞书 Webhook」等直观表述，不堆砌晦涩中二黑话。
9. **减弱动效与键盘可达性**：`@media (prefers-reduced-motion: reduce)` 关闭倾角与位移过渡；所有交互控件保留 `2px solid var(--brass)` 焦点环与中文 `aria-label`。
10. **无资产破图**：4 张 `/assets/*.png` 全部正常加载（HTTP 200），且单张缺失时纯 CSS/SVG 降级依旧完整美观。
