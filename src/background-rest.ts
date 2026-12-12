// 移植自 antumi (flyhero/antumi) background-rest.ts
// 窗口失焦但可见时暂停无限循环动画，减少 GPU 合成器唤醒。
// 只暂停循环动画；进入/退出的一次性动画不受影响（避免回来时看到半截状态）。

function apply(): void {
  const resting = document.hidden || !document.hasFocus();
  if (resting) document.documentElement.dataset.resting = "";
  else delete document.documentElement.dataset.resting;
}

export function startBackgroundRest(): void {
  apply();
  window.addEventListener("focus", apply);
  window.addEventListener("blur", apply);
  document.addEventListener("visibilitychange", apply);
}
