---
title: Typilex · 一页中的万种表达
author: Typilex contributors
tags: [原创, Markdown, 回归样本]
typora-copy-images-to: ./assets
custom-field:
  preserved: true
---

# 一页中的万种表达

> **Typilex · 1.0.0 编辑与导出演示。** 当前实现包括单视图聚焦源码、GFM/扩展行内语法、表格与工具条、任务、YAML、目录/脚注/引用定位、KaTeX/MathJax、Mermaid/ZenUML、Markdown 图片、输入辅助与排版选项，以及保真文件保存。
> 切换白天、夜间或跟随系统，试试 Ctrl+P 快速打开，或用 Ctrl+Shift+N 将标签移到独立窗口。点击状态栏中的行尾或编码名称，查看可选操作。
> 本版支持文件树、大纲、历史版本、自动保存和草稿恢复。Ctrl+F 在文档内查找，Ctrl+H 替换。Ctrl+Shift+F 打开侧栏后选择“正文”，可在文件夹中预览替换。视图菜单提供只读、专注、打字机和英文拼写检查。在偏好设置中试试简体中文、繁體中文和 English。默认复制富文本，可直接粘贴到 Word。文件菜单提供导出和打印。

[TOC]

## 1. 行内文字

一段中文与 English 混排，包含 **粗体**、*斜体*、***粗斜体***、__另一种粗体__、_另一种斜体_、~~删除线~~、==高亮==、<u>下划线</u>、`inline code`、``code with ` backtick``。

代码空白示例：` padded `、`   `，以及跨行代码 ` a
b `；聚焦后恢复原始标记和换行。

水的记法是 H~2~O，面积写作 X^2^；内联公式为 $E = mc^2$。脚注会保留引用位置[^原点]，重复引用仍指向同一定义[^原点]。

行内 HTML：<sub>下标</sub>、<sup>上标</sup>、<kbd>Ctrl</kbd>、<mark>标记</mark>。<!-- 这是保留在 Markdown 原文中的注释。 -->

转义示例：\*不是强调\*、\[不是链接\]、\|不是列分隔符\|、反斜杠 \\。相邻语法：**粗体***斜体*`代码`。

本地锚点链接：[回到页首](#一页中的万种表达)。引用链接：[阅读第二节][section-two]。自动链接语法：<https://example.invalid/markdown>，GFM 裸链接 https://example.invalid/gfm，邮件 <hello@example.invalid>。`.invalid` 地址只用于语法样本，应用不应主动联网请求。

Emoji 短码：:seedling: :sparkles: :smile:；原生字符：🌱 ✨ 🙂。智能标点原文："直引号"，'单引号'，--，---，...；Unicode 对照：“弯引号”、‘单引号’、—、……。

这是段内的单个逻辑换行。
保留换行偏好决定其呈现方式；保存原文不受影响。  
这一行由前一行末尾的两个空格触发硬换行。<br/>这句测试显式 HTML 换行。

## 2. 标题与结构

### 第三级标题

#### 第四级标题

##### 第五级标题

###### 第六级标题

下划线一级标题
==============

下划线二级标题
--------------

### 重复标题

第一次出现，用于目录与唯一锚点检查。

### 重复标题

第二次出现，不能与上一处共享跳转身份。

---

***

___

> 引用是一段可以继续编辑的文字。
>
> 第二段引用含 **强调**。
>
> > 这里是嵌套引用。

- 无序列表第一项
- 第二项包含 **粗体** 和 $a+b$
  - 嵌套一层
    - 嵌套两层
- 第三项

* 星号列表项
* 另一项

1. 有序第一项
2. 有序第二项
   1. 内层条目
   2. 内层另一条
3. 有序第三项

1. 使用统一 `1.` 原文的第一项
1. 使用统一 `1.` 原文的第二项

- [ ] 待办：保持 Markdown 为唯一真相
- [x] 已完成的示例任务
- [ ] 带子任务的父项
  - [x] 子任务一
  - [ ] 子任务二

## 3. 表格

| 项目 | 左对齐 | 居中 | 右对齐 |
| :--- | :--- | :---: | ---: |
| 中文 | 保留文本 | 12 | 120.50 |
| 转义分隔符 | a\|b | `x\|y` | 3 |
| 空单元格 | | **加粗** | |
| 内联公式 | H~2~O | $x^2$ | 42 |

无外侧竖线 | 另一列
--- | ---
源单元格一 | 源单元格二

表格交互约定：光标进入时显示整表源码；Tab / Shift+Tab 跳转源码单元格，跳过分隔行。

## 4. 数学

内联变量 $\alpha + \beta = \gamma$ 与文字共存。

$$
\int_0^1 x^2\,\mathrm{d}x = \frac{1}{3}
$$

$$
\begin{aligned}
a^2+b^2&=c^2\\
\begin{pmatrix}1&0\\0&1\end{pmatrix}\mathbf{x}&=\mathbf{x}
\end{aligned}
$$

上面两个数学块用于自动编号、KaTeX/MathJax 切换与复制 TeX/MathML 的检查。导出 PDF 时可选择纸张和页边距。

## 5. 代码

```typescript
interface Page {
  title: string;
  revision: number;
}

const page: Page = { title: '让文字慢慢生长', revision: 1 };
console.log(page.title);
```

```python
def preserve(text: str) -> str:
    """Code blocks keep editable source and highlight only."""
    return text
```

```json
{
  "enabled": true,
  "fontFamily": "system-ui",
  "telemetry": false
}
```

~~~text
波浪号围栏、纯文本和未知语言均须保留原文。
```
内层三个反引号不是该围栏的结束标记。
~~~

    四空格缩进代码
    second indented line

```unregistered-demo-language
unknown syntax remains readable source
```

## 6. 图表

图表只使用固定文本，不含外网资源与用户可执行脚本。

```mermaid
flowchart LR
  A[打开文档] --> B[编辑源码]
  B --> C{保存成功?}
  C -->|是| D[更新保存基线]
  C -->|否| E[保留脏状态]
```

```mermaid
sequenceDiagram
  participant U as 用户
  participant E as 编辑器
  participant F as 文件服务
  U->>E: 输入文字
  U->>E: 保存
  E->>F: 带版本的快照
  F-->>E: 落盘结果
```

```mermaid
classDiagram
  class Document {
    +String text
    +Number revision
    +save()
  }
  class Editor
  Editor --> Document : edits
```

```mermaid
stateDiagram-v2
  [*] --> Clean
  Clean --> Dirty: edit
  Dirty --> Saving: save
  Saving --> Clean: success
  Saving --> Dirty: error
```

```mermaid
gantt
  title 一次写作
  dateFormat YYYY-MM-DD
  section 草稿
  提纲 :a1, 2026-01-01, 1d
  正文 :after a1, 2d
```

```mermaid
pie title 一页的构成
  "文字" : 70
  "结构" : 20
  "留白" : 10
```

```mermaid
zenuml
  User->Editor.save() {
    Editor->FileService.write()
  }
```

## 7. 图片

![原创叶片与纸页图形](./assets/seed.svg "完全本地的原创 SVG")

![同一图片的引用形式][local-image]

<img src="./assets/seed.svg" alt="HTML 形式的本地图片" width="180" />

Markdown 本地图片对应 `assets/seed.svg`，不下载远程图像。三张图片指向同一个本地文件。可用右键菜单缩放、复制或转换语法。此文档指定将拖入的图片复制到 assets。上传前请核对本地服务、目标和图片清单。

## 8. 提示块

> [!NOTE]
> 记下一条有用的信息。

> [!TIP]
> 小技巧帮助阅读和编辑。

> [!IMPORTANT]
> 保存基线只在成功落盘后更新。

> [!WARNING]
> 外部修改需要版本核对。

> [!CAUTION]
> 删除操作应保留明确的恢复或确认路径。

## 9. 脚注、定义与原文回退

脚注可以包含多段内容[^多段]，未定义的引用[^尚未定义]保持可编辑原文。

[^原点]: 这是第一条脚注，包含 **加粗文字**。

[^多段]: 这是多段脚注的第一段。

    第二段缩进，含 `inline code`。

[section-two]: #2-标题与结构 "本地标题引用"
[local-image]: ./assets/seed.svg "本地图像引用"

空或未闭合语法回退样本：`**`、`$`、`[link](`、`![image](`。

这一行故意没有闭合强调：**仍然可以继续书写
