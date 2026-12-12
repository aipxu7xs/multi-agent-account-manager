在仓库 /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager 里修一个用户可见的功能缺失。

## 问题（已实测确认，有证据）

叠号插件页显示「desktop 独有 20」，但真实应该是 26。漏了 6 个官方插件。

根因：DSH profile 的插件有两处声明，只读了一处。

真实数据结构（我核对过 /Users/pxu7xs/.dsh/profiles/desktop/package.json）：

  dependencies: 22 项（含 @deepseek-harness-tui/dsh-tui 等第三方）
  dsh.profile.bundles: 27 项，其中 6 个是 @deepseek-ai/ 开头：
    @deepseek-ai/dsh-base
    @deepseek-ai/dsh-web-app
    @deepseek-ai/dsh-experimental-auto-review
    @deepseek-ai/dsh-experimental-plugin-market-bundle
    @deepseek-ai/dsh-experimental-agent-team-profile
    @deepseek-ai/dsh-experimental-forge-bundle

而这两处代码都只读 dependencies：
- src-tauri/src/dsh_plugins.rs 的 fn profile_summary()（约 189 行）
- scripts/dsh-bridge/dsh.mjs 的 listPlugins()（约 455 行）

后果：用户永远看不到那 6 个官方插件，也没法把它们同步到 web profile。

## 要做的

### A. Rust 侧 src-tauri/src/dsh_plugins.rs

1. DshPluginDep 结构体加一个字段：
   source: String   // 取值 "dependencies" 或 "bundles"
   （注意：这是前后端共享的序列化结构，字段名用 source，前端会读）

2. profile_summary() 里，读完 dependencies 后，再读 dsh.profile.bundles 数组：
   - bundles 是字符串数组，每个元素是包名
   - 对每个包名 push 一个 DshPluginDep { name, spec: "", source: "bundles" }
   - dependencies 来的项 source 填 "dependencies"
   - 如果同一个包名在两处都出现，以 dependencies 为准（不要重复）

3. 保持按 name 排序

### B. 前端 src/types.ts + src/main.ts

1. src/types.ts 的 DshPluginDep 加 source 字段：
   source: "dependencies" | "bundles";

2. src/main.ts 插件页（renderDesktopPluginsTab）里：
   - bundles 来源的项，右侧标签显示「内置」而不是「卸载」按钮
   - 「内置」用 --text-faint 色的小字，不可点击
   - dependencies 来源的保持现有「卸载」按钮

3. 「全部同步」的逻辑不用改（它读的是 name 列表，bundles 项也能 add）

### C. 桥接服务 scripts/dsh-bridge/dsh.mjs

listPlugins() 同样合并 dsh.profile.bundles：
- 返回的 deps 每项也带 source 字段
- packages 去重，dependencies 优先

不要改 mcp.mjs 和 bridge.mjs（它们只是透传）。

### D. 更新测试

scripts/dsh-bridge/test.mjs 里有一条断言可能受影响，跑一遍确认。
scripts/dsh-bridge/test-real.mjs 里 2c 现在被 skip 了，因为你/上一轮发现真实结构就是这样。
修完之后 2c 应该能通过（desktop 的 deps 里会包含 @deepseek-ai 项，source 是 bundles）。
把 2c 的 skip 去掉，改成断言：
  desktop deps 里至少有一个 name 以 @deepseek-ai/ 开头，且 source === "bundles"

## 硬性约束

- 可以改：src-tauri/src/dsh_plugins.rs、src/types.ts、src/main.ts、scripts/dsh-bridge/dsh.mjs、scripts/dsh-bridge/test.mjs、scripts/dsh-bridge/test-real.mjs
- 不要动：src-tauri/src/dsh_web.rs、src-tauri/src/group_transport.rs、src-tauri/src/lib.rs、src-tauri/build.rs、capabilities、scripts/dsh-bridge/bridge.mjs、scripts/dsh-bridge/mcp.mjs、design/**
- 不要执行 tauri build、cargo build --release、npm install
- 不要 git commit
- 零新增依赖

## 自检（必须真跑，贴输出）

  export PATH="/Users/pxu7xs/.nvm/versions/node/v26.15.0/bin:$PATH"
  cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri
  PATH="$HOME/.cargo/bin:$PATH" cargo check --target x86_64-apple-darwin --release

  cd ..
  NODE_ENV=development npx tsc --noEmit

  node scripts/dsh-bridge/test.mjs
  node scripts/dsh-bridge/test-real.mjs

要求：
- cargo check 0 error
- tsc 0 error
- test.mjs 全 pass
- test-real.mjs 7 pass 0 skip（2c 不再 skip）
- test-real 输出里 desktop 的包名数量应该是 26（22 dependencies + 6 bundles - 2 重复），不是 22

## 完成后回

CHANGED: <文件列表>
A Rust profile_summary: <一句话>
B 前端内置标签: <一句话>
C 桥接 listPlugins: <一句话>
D 测试更新: <一句话>
cargo check: 0 error
tsc: 0 error
test.mjs: <X pass / Y fail>
test-real.mjs: <X pass / Y skip / Z fail>
desktop 包名数量: <实际数字，应该是 26>
