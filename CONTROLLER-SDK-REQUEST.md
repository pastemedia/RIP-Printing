# Windows x64 print controller SDK request

**Subject — Direct raster submission from Omega RIP & Print Pro**

Hello,

We develop Omega RIP & Print Pro, an offline Windows x64 application. We want to send our own raster data directly to your print controller without a third-party RIP. Please forward this request to the engineering team responsible for controller integration.

Can you provide a supported Windows x64 SDK or documented USB or Ethernet protocol for the applicable machines below? Please identify any required runtime, licence, NDA or integration fee, and specify whether a separate printer manager must run.

| Application | Printer model | Controller model and revision | Firmware | Printheads and ink sequence |
|---|---|---|---|---|
| Flex banner | | | | |
| Eco-solvent | | | | |
| UV flatbed | | | | |
| UV DTF transfer film | | | | |
| Dye sublimation | | | | |

Please include the following materials for each supported configuration.

1. The board and firmware compatibility table, signed drivers, SDK headers, libraries and a minimal C++ example.
2. The input raster specification, including resolution pairs, drop levels, pass modes, channel order, white and varnish, row padding, bit packing and any processing performed by the controller.
3. Device identification, job submission, flow control, acknowledgements, progress, safe cancellation and recovery following disconnects.
4. A known-good test image and its corresponding encoded job, plus an offline validation utility or simulator if available.

Please confirm which operations the controller handles internally, including head timing, motion, UV curing and safety interlocks. We intend to preserve the manufacturer's safety controls.

Thank you.

---

# Windows x64 喷墨打印控制板 SDK 申请

**主题 — Omega RIP & Print Pro 直接提交光栅数据的技术对接申请**

您好！

我们正在开发离线运行的 Windows x64 软件 Omega RIP & Print Pro，希望由本软件自行生成光栅数据并直接提交给贵司打印控制板，无需第三方 RIP。烦请转交负责控制板接口的技术团队。

应用范围包括广告喷绘布、弱溶剂写真、UV 平板、UV DTF 水晶标及热升华转印。请根据上表中的设备型号、板卡版本、固件、喷头配置及墨路顺序，确认支持范围。

请问能否提供 Windows x64 SDK 或正式的 USB／以太网通信协议？请说明所需的运行库、授权方式、保密协议、对接费用以及是否必须运行独立的打印管理软件。

烦请提供以下资料：

1. 板卡及固件兼容表、签名驱动、SDK 头文件、库文件和最小 C++ 示例。
2. 光栅输入规范，包括横纵分辨率、墨滴等级、打印遍数、通道顺序、白墨与光油、行对齐、位打包方式以及控制板负责的处理步骤。
3. 设备识别、任务提交、流量控制、应答、进度查询、安全取消及断线恢复说明。
4. 已验证的测试原图及其对应的打印数据文件。如有离线验证工具或模拟器，也请一并提供。

请确认喷头时序、运动控制、UV 固化及安全联锁等功能中哪些由控制板内部负责。我们会保留原厂安全保护机制。

谢谢！
