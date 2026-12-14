# UI 靶场（gallery harness）

把真实 App 跑在普通浏览器里，用来做 UI 重构的基线与回归。**不改 `src/main.ts` 一行。**

## 怎么跑

```bash
npm run gallery          # http://localhost:1421/gallery.html
```

顶部工具栏可切：舞台（网页 / 原生 / 群聊 / 加载）、主题（浅 / 深）、平台（桌面 / 移动）、宽度（1440…390）、缩放（80–125%）。

## 怎么截

```bash
node scripts/gallery/shot.mjs \
  --url "http://localhost:1421/gallery.html?theme=dark&stage=group&width=1440" \
  --out .gallery-shots/group-dark.png --width 1440 --height 900
```

产物落在 `.gallery-shots/`（已 gitignore）。改样式前后各截一组，肉眼比对即可。

## 视觉回归

肉眼看不出 1px 的偏移，所以配了一个逐像素差异器（零依赖，只用 `node:zlib` 解 PNG）：

```bash
node scripts/gallery/diff.mjs .gallery-shots/baseline-web-light.png .gallery-shots/after-web-light.png
# {"same":true,"size":[1440,900],"diffPixels":0,...}
# {"same":false,"diffPixels":493,"ratio":0.00038,"bbox":{"x":51,"y":745,"w":1320,"h":133}}
```

它给的是**差异像素数 + 包围盒**，不是布尔值——因为"改了 493 个像素"和"整块布局塌了"都是 `false`，靠包围盒才分得清。

两类会误报的噪声，比对前先排除：

- **骨架屏微光**：`stage=loading` 的 shimmer 是动画，同一份构建连拍两张也会差约 530 像素（y≈744–879）。这时直接跑 self-diff 对照，差得一样多就说明与改动无关。
- **主题标签**：rail 底部的主题按钮文字是 `themeLabel(themeMode)`，`跟随/浅色/深色` 三种写法宽度不同，会带来几百像素的文字差异。截图时统一用 `?theme=`，别手点。

基线（`.gallery-shots/baseline-*.png`）在令牌层落地后重拍过一次，作为后续比对的参照。

## 原理

`vite.gallery.config.ts` 把 `@tauri-apps/api/core|event` 别名到 `src/dev/gallery/mock-*.ts`，
于是 `main.ts` 的 `invoke("get_manager_state")` 拿到的是 `fixture.ts` 里那份快照。渲染、事件绑定、
CSS 级联全部是线上那一套，只有后端数据是假的。

- `fixture.ts`：快照数据（账号额度健康/告警/耗尽、掉线、群聊流式、冲突、代理池、笔记、外部成员）
- `mock-core.ts`：命令替身 + 靶场提示（WebView 挂载区标注、报错红条、`?debug=1` 状态条）
- 主题走 `?theme=` 参数写入 localStorage，避免先画一帧再跳色

## 已知边界

- 右侧原生 WebView 挂载区在浏览器里是空的，只有标注，不含真实网页内容。
- `stage=native`（Cue 协议直聊）在无头截图下会卡住虚拟时钟，暂时只能开浏览器肉眼看，不参与批量截图。
- 写入类命令（保存设置、发消息、上传）在靶场里一律空成功，不会产生副作用；也不会真的出现在界面上。
