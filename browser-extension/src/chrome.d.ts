// Minimal typings for the Chrome extension APIs this extension uses.
// (Kept local so the build needs no extra packages.)

declare namespace chrome {
  export namespace runtime {
    interface MessageSender {
      tab?: tabs.Tab;
      id?: string;
      url?: string;
    }
    const id: string;
    const lastError: { message?: string } | undefined;
    function getManifest(): { version: string; name: string };
    function getURL(path: string): string;
    function sendMessage<T = unknown>(message: unknown): Promise<T>;
    const onMessage: {
      addListener(
        callback: (
          message: any,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void;
      removeListener(callback: (...args: any[]) => unknown): void;
    };
    const onInstalled: { addListener(callback: () => void): void };
    const onStartup: { addListener(callback: () => void): void };
  }

  export namespace tabs {
    interface Tab {
      id?: number;
      index: number;
      windowId: number;
      groupId: number;
      title?: string;
      url?: string;
      pendingUrl?: string;
      favIconUrl?: string;
      active: boolean;
      status?: "loading" | "complete" | "unloaded";
      discarded?: boolean;
    }
    function query(query: Record<string, unknown>): Promise<Tab[]>;
    function get(tabId: number): Promise<Tab>;
    function update(
      tabId: number,
      properties: Record<string, unknown>,
    ): Promise<Tab>;
    function create(properties: Record<string, unknown>): Promise<Tab>;
    function remove(tabId: number): Promise<void>;
    function goBack(tabId: number): Promise<void>;
    function goForward(tabId: number): Promise<void>;
    function group(options: {
      tabIds: number | number[];
      groupId?: number;
      createProperties?: { windowId?: number };
    }): Promise<number>;
    function sendMessage<T = unknown>(
      tabId: number,
      message: unknown,
      options?: { frameId?: number },
    ): Promise<T>;
    function captureVisibleTab(
      windowId: number,
      options: { format: "jpeg" | "png"; quality?: number },
    ): Promise<string>;
    const onUpdated: {
      addListener(
        callback: (
          tabId: number,
          change: { status?: string; url?: string; title?: string },
          tab: Tab,
        ) => void,
      ): void;
      removeListener(callback: (...args: any[]) => void): void;
    };
    const onActivated: {
      addListener(
        callback: (info: { tabId: number; windowId: number }) => void,
      ): void;
    };
    const onRemoved: { addListener(callback: (tabId: number) => void): void };
  }

  export namespace tabGroups {
    const TAB_GROUP_ID_NONE: number;
    interface TabGroup {
      id: number;
      title?: string;
      color: string;
      windowId: number;
      collapsed: boolean;
    }
    function update(
      groupId: number,
      properties: { title?: string; color?: string; collapsed?: boolean },
    ): Promise<TabGroup>;
    function get(groupId: number): Promise<TabGroup>;
    function query(query: Record<string, unknown>): Promise<TabGroup[]>;
  }

  export namespace windows {
    interface Window {
      id?: number;
      focused: boolean;
      type?: string;
    }
    const WINDOW_ID_NONE: number;
    function update(
      windowId: number,
      properties: Record<string, unknown>,
    ): Promise<Window>;
    function getLastFocused(options?: {
      populate?: boolean;
      windowTypes?: string[];
    }): Promise<Window>;
    const onFocusChanged: {
      addListener(callback: (windowId: number) => void): void;
    };
  }

  export namespace scripting {
    function executeScript(injection: {
      target: { tabId: number; allFrames?: boolean };
      files?: string[];
      func?: (...args: any[]) => unknown;
      args?: unknown[];
    }): Promise<Array<{ result?: unknown }>>;
  }

  export namespace sidePanel {
    function setPanelBehavior(behavior: {
      openPanelOnActionClick: boolean;
    }): Promise<void>;
    function open(options: {
      windowId?: number;
      tabId?: number;
    }): Promise<void>;
  }

  export namespace contextMenus {
    function create(
      properties: {
        id: string;
        title: string;
        type?: "normal" | "radio" | "checkbox" | "separator";
        checked?: boolean;
        contexts?: string[];
      },
      callback?: () => void,
    ): void;
    function update(id: string, properties: { checked?: boolean }): void;
    function removeAll(callback?: () => void): void;
    const onClicked: {
      addListener(
        callback: (info: { menuItemId: string | number }) => void,
      ): void;
    };
  }

  export namespace storage {
    interface StorageArea {
      get(keys?: string | string[] | null): Promise<Record<string, any>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const local: StorageArea;
    const onChanged: {
      addListener(
        callback: (
          changes: Record<string, { oldValue?: any; newValue?: any }>,
          area: string,
        ) => void,
      ): void;
      removeListener(callback: (...args: any[]) => void): void;
    };
  }

  export namespace alarms {
    function create(
      name: string,
      info: { periodInMinutes?: number; delayInMinutes?: number },
    ): void;
    const onAlarm: {
      addListener(callback: (alarm: { name: string }) => void): void;
    };
  }

  export namespace _debugger {
    interface Debuggee {
      tabId?: number;
    }
    function attach(target: Debuggee, version: string): Promise<void>;
    function detach(target: Debuggee): Promise<void>;
    function sendCommand<T = any>(
      target: Debuggee,
      method: string,
      params?: Record<string, unknown>,
    ): Promise<T>;
    const onDetach: {
      addListener(callback: (source: Debuggee, reason: string) => void): void;
    };
  }
  export { _debugger as debugger };
}
