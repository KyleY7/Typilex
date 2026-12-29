# M1 release 输入性能测量协议

本协议落实已批准的设计 02 §9：100k UTF-16 字符文档，至少 1,000 次输入、删除、导航；输入事件至首次呈现该编辑的帧，p95 <16ms。JS 事务时间另列。本文描述方法，不能作为达标结果。

## 被测构建与环境

使用 `npm run build` 的生产 renderer/main/preload；推荐通过 `MYEDITOR_EXECUTABLE` 指定未签名 release 可执行文件。隔离 userData 和本项目生成的 Markdown fixtures；保持生产 CSP、contextIsolation、sandbox、硬件加速和正常窗口可见性。测试不加生产编辑 API。

记录 Git commit 和 dirty 文件清单、锁文件与被测 renderer 文件 SHA-256、可执行文件路径与 SHA-256、Electron/Chromium/V8 版本、OS/CPU/内存、各显示器 `displayFrequency/scaleFactor`、窗口所在显示器、viewport/devicePixelRatio、tracing 类别和缓存条件。OS 文件缓存不清空；所有输入样本均为文档已经打开后的热编辑。

记录并核对原生窗口焦点、DOM 焦点、可见/非最小化状态和 GPU feature 状态；这些是有效测试环境条件，不能通过禁用 VSync、放宽安全设置或缩小样本来换取通过。原生 HTML textarea 对照属于独立诊断，只用于区分浏览器/系统呈现开销，不替代产品验收。

2026-10-16 启动方式审计：原有 Playwright Electron preload 会设置额外的 Chromium 参数（包括 allow-pre-commit-input 与禁用后台节流等）。这些历史测量保留，标记为该启动器环境，不能代表产品默认参数下的最终通过。当前 `native-electron.ts` 直接 spawn 同一生产程序，只额外指定隔离 userData、localhost 临时 Node inspector 和 CDP 端口；随后附加调试连接，不加载 Playwright Electron preload、不添加 GPU/合成开关。记录原始启动参数及本次主/子进程实际命令。应用、GPU、显示器与可见页面尺寸仍逐项记录，样本和终点不变。

首轮直接启动的 `performance-native-default-launch/` 在采样前因原生窗口不可见而失败；spawn 的 SW_HIDE 设置会抑制 GUI 的首次显示，未产生合格输入样本。已将被测 GUI 按正常方式可见启动，并在计时前等待其原生 isVisible，再激活窗口；不手动替代产品的首次显示。后续测量证据单独保留。

CDP 附加 context 会自动参与 Playwright runner 的 DOM 快照追踪，早期重复手动启动因冲突被移除；随后确认 runner 导出的 test.trace 未包含持久 context 的完整 DOM 快照。当前功能文件关闭 runner 记录，显式启动 context trace，并在失败时导出附件。性能文件独立 trace:off 关闭额外 DOM 快照，继续完整采集下述 Chromium 原生 trace、JS spans、所有 1024 样本与错误。`performance-native-visible-launch/` 是尚带 runner DOM 采集的失败历史，保留而不移称最终默认启动基准。后续报告记录采集配置，并将测试、启动器、公共辅助函数与关联分析器源文件 SHA-256 一并保存；阈值和关联条件不变。

Windows GPU 路径实验另记录产品设置的 disable-direct-composition 参数及完整 GPU 信息，查询发生在每场景固定 2s idle/16 次热身之前。启动器仍不添加合成参数；普通产品启动采用相同路径。GPU 加速、VSync 和显示器尺寸保持原状，原生终点、关联分析与全部样本不变；若新路径的呈现关联不完整，同样失败。实验动机和独立运行证据见 M1-windows-presentation-backend.md。

## 真实呈现指标

Chromium `cc::EventLatencyTracingRecorder` 发出 `EventLatency`，起点为输入 generated timestamp，带 event type、input ID、surface/display frame ID 和 vsync interval，并记录提交到呈现的子阶段。帧 reporter 的成功呈现分支才提供其对应呈现历史。主指标使用同一原生键输入的完整 `EventLatency`，并要求其中存在 `SubmitCompositorFrameToPresentationCompositorFrame` 或 `SubmitUpdateDisplayTreeToPresentationCompositorFrame` 子阶段。没有这个证据的终止事件不作为呈现成功。[Chromium 事件追踪实现](https://chromium.googlesource.com/chromium/src/+/HEAD/cc/metrics/event_latency_tracing_recorder.cc)、[帧呈现分支](https://chromium.googlesource.com/chromium/src/+/HEAD/cc/metrics/compositor_frame_reporter.cc)。

追踪通过 Electron `contentTracing`，类别固定包含 `cc/input/benchmark/latencyInfo/blink.user_timing/devtools.timeline`。记录每个完整 raw trace。导出的 JSON 字段因 Chromium 版本可能不同，分析器只接受明确识别的 EventLatency 类型、成对 slice 及呈现子阶段；新版本字段缺失时输出未关联样本和原因并使验收失败，不能以 rAF、Paint、Commit 或普通下一帧代替。

Chromium 的 64 位 `event_latency_id/display_trace_id` 可能超出 JavaScript 的安全整数范围。分析器使用 JSON reviver 的原始数值源码，将这类字段保留为精确字符串；时间戳和正常数值仍为 number。原始 trace 始终完整保留。输入关联使用同轨异步 slice 与时间标记，不依赖经过舍入的 64 位数值。

### Electron 45 追踪文件兼容

Electron 45 的 `contentTracing.stopRecording` 保存 Perfetto protobuf，原始文件以 `.pftrace` 保留。测试层的 `native-trace.ts` 使用显式配置的 `PERFETTO_TRACE_PROCESSOR`，先核对官方 Windows v57.2 工具 SHA-256，再通过 `export_json` 导出同目录中的独立 JSON 文件。原始文件、导出文件、工具及采集器源码均记录摘要；已有导出不覆盖，空文件、空事件集合、错误工具或缺失转换工具均使测量失败。旧 JSON 仍使用同一个精确 ID 解析器。工具仅供测试，不进入产品依赖或安装包。[Electron 追踪接口](https://www.electronjs.org/docs/latest/api/content-tracing)、[Perfetto 分析工具](https://perfetto.dev/docs/quickstart/trace-analysis)。

这一层只转换存储格式，不修改事件、时间戳、原生呈现关联函数、类别、四组各 256 / 总计 1024 样本或严格 <16ms 门槛。Windows EditContext 下直接观察实际 `textupdate`，按事件本名和可信状态记录，不合成 DOM input。该输入事件观察用于诊断；主指标仍由同一原生键输入的 EventLatency 与成功呈现子阶段给出。

测试逐次设置 sample ID 并写 User Timing `m1.dispatch:<id>`，再通过 Playwright 原生键事件注入。捕获目标编辑器的可信 `keydown/input` 事件和 CM 状态变化。每次只允许一个尚未完成的样本，下一样本之前等待独立的调度间隔；间隔只隔离样本，绝不用于计算呈现时间。关联必须满足：

1. 原生 KeyPressed slice 的生成时间位于该样本 dispatch 与下个 dispatch/end marker 之间。
2. 此 slice 包含该样本可信 keydown marker；样本确实改变文档或选择，编辑后的状态在下次输入前已观察到。
3. slice 同轨存在提交到呈现子阶段，呈现时间不早于状态提交，且每样本只关联一个原生键输入。缺失、歧义、未呈现、丢失 trace 事件均保留并失败。

独立 Windows SendInput 对照发现：同一可信 DOM keydown 的物理字符键可产生 RawKeyDown 与 Char 两条 KEY_PRESSED。它们的 generated timestamp 都早于 DOM keydown，因此仅比较整个 EventLatency 范围会误报歧义。仅在所有候选都有恰好一个同轨 RendererMainProcessing 子阶段时，允许用“实际主线程处理区间包含可信 DOM keydown marker”进一步收窄；必须只剩一条，否则仍失败。该关联不参考耗时大小，不借用伴随字符事件的呈现阶段，不丢物理输入样本，并记录全部原候选与采用规则。唯一候选的既有 CDP 路径不变，历史原始报告保留；新规则需对旧 1024 样本逐次核对延迟不变。128 次来源对照是诊断，不替代完整四场景验收。

`requestAnimationFrame` 仅在 setup/warm-up 等待中使用。Electron `beginFrameSubscription` 的 callback 是有图像的呈现通知，但 callback 到达时间包含进程/回调延迟，不能将它当作精确显示时间；本协议不以该 callback 替代 trace 呈现时间。[Electron 呈现订阅说明](https://www.electronjs.org/docs/latest/api/web-contents#contentsbeginframesubscriptiononlydirty-callback)。

## 样本与正确性

四个精确 100,000 UTF-16 字符场景各 256 个样本，总共 1,024 个：表格旁段落、开头普通代码围栏边界（删除/恢复围栏字符）、长列表、100k 单段落。每场景 64 轮，每轮包含一次插入、一次删除、一次向左、一次向右；围栏场景按删除/恢复顺序。所有操作均从真实键盘路径进入，准备位置通过键盘导航完成，不调用 CM 编辑 API。采样前进行有标记的热身；热身明确列出且不计入固定样本数。

记录每次样本预期/实际文档长度及选区、可信事件、transaction spans、native slice ID 和呈现子阶段。每轮操作恢复起始文本，结束后整文与 fixture 逐 UTF-16 比对并保存 SHA-256。失败样本不丢弃，不自动重试挑选更快结果；任何解析恢复、布局或后台工作导致的慢样本均计入。

## JS 与长任务的独立指标

仅在测试 renderer 临时包裹公开 `EditorState.update` 和 `EditorView.dispatch`，记录各次调用的 PerformanceMeasure；取样本内跨度的并集时间，避免嵌套调用重复相加。dispatch 包含同步 view 更新，state.update 捕获预先构造的事务；异步测量/布局不在这个 JS 数字内。安装器利用锁定 CM 版本现有 DOM tile 找到构造器，然后调用公开 `EditorView.findFromDOM`，不向生产页面新增可调用编辑 API。测试结束恢复原方法。其结果只能标作 JS transaction/dispatch 耗时，不能作 <16ms 呈现验收。

包装器必须保留 CM 原有的 bound dispatch 语义：commands 可解构后直接调用 `dispatch(...)`，因此包装器通过闭包读取 view 并调用原方法，不依赖调用方 `this`。安装后先执行一次解构的无操作 dispatch 验证该契约。测试记录所有 renderer `pageerror` 与 `console.error`，任何错误均保留在报告并使验收失败。2026-10-16 首轮包装器误依赖 `this` 导致导航后 finally 抛错、浏览器默认导航又执行；该轮是无效验收，原始 trace 与纠正说明均保留，不能据此声称产品存在双步导航缺陷。

PerformanceObserver 保留 >50ms longtask 的起止和时长；raw trace 保留 EventDispatch 和呈现阶段供最坏样本分析。报告整体及各场景/操作的样本数、p50/p95/max、最坏样本详情、>16ms 和 >50ms 数量、全部未关联/未呈现样本、trace 字段摘要。nearest-rank 分位值：排序后第 `ceil(n*p)` 项；通过条件为固定 1,024 个样本全部可验证，整体及每场景 p95 严格 <16ms，正确性断言通过。

运行命令在 release 构建准备并取得 Electron UI 独占后执行：`$env:M1_PERF='1'; npx playwright test tests/e2e/m1-performance.spec.ts`。不具备可验证原生呈现字段时结果为失败/环境未支持，不能改称通过。
