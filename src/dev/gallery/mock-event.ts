/**
 * gallery 专用的 `@tauri-apps/api/event` 替身。
 * 靶场不推真事件，listen 只登记不触发。
 */

export type UnlistenFn = () => void;

export async function listen<T>(
  _event: string,
  _handler: (event: { event: string; id: number; payload: T }) => void
): Promise<UnlistenFn> {
  return () => {};
}

export type EventName = string;
