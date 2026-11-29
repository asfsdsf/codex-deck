import type { ContentRequest, ContentResponse } from "./shared";

/**
 * Injected into pages on demand. Reads the page as an outline with element
 * refs, performs actions like a person would (scroll into view, move the
 * pointer there, then press/type), and draws the agent overlay.
 */
declare global {
  interface Window {
    __codexDeckAgent?: { version: string };
  }
}

(() => {
  if (window.__codexDeckAgent) return;
  window.__codexDeckAgent = { version: "1.0.0" };

  /* ---------------------------------------------------------------- */
  /* Element refs                                                      */
  /* ---------------------------------------------------------------- */

  const refOf = new WeakMap<Element, string>();
  const elementOf = new Map<string, WeakRef<Element>>();
  let counter = 0;

  function refFor(element: Element): string {
    let ref = refOf.get(element);
    if (!ref) {
      ref = `e${++counter}`;
      refOf.set(element, ref);
    }
    elementOf.set(ref, new WeakRef(element));
    return ref;
  }

  function resolve(ref: string): Element {
    const element = elementOf.get(ref.trim())?.deref();
    if (!element || !element.isConnected)
      throw new Error(
        `Element ${ref} is no longer on the page. Take a new browser_snapshot.`,
      );
    return element;
  }

  /* ---------------------------------------------------------------- */
  /* Roles and names                                                   */
  /* ---------------------------------------------------------------- */

  const INTERACTIVE = new Set([
    "link",
    "button",
    "checkbox",
    "radio",
    "textbox",
    "searchbox",
    "combobox",
    "listbox",
    "slider",
    "spinbutton",
    "switch",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "treeitem",
    "clickable",
  ]);
  const SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "HEAD",
    "META",
    "LINK",
    "BASE",
    "PATH",
    "DEFS",
    "CODEX-DECK-AGENT",
  ]);

  function inputRole(input: HTMLInputElement): string | null {
    switch (input.type) {
      case "hidden":
        return null;
      case "checkbox":
        return input.getAttribute("role") === "switch" ? "switch" : "checkbox";
      case "radio":
        return "radio";
      case "button":
      case "submit":
      case "reset":
      case "image":
      case "file":
        return "button";
      case "range":
        return "slider";
      case "number":
        return "spinbutton";
      case "search":
        return "searchbox";
      default:
        return "textbox";
    }
  }

  function roleOf(element: Element): string | null {
    const explicit = element.getAttribute("role")?.split(/\s+/)[0];
    if (explicit && explicit !== "presentation" && explicit !== "none")
      return explicit;
    const tag = element.tagName;
    switch (tag) {
      case "A":
        return element.hasAttribute("href") ? "link" : null;
      case "BUTTON":
      case "SUMMARY":
        return "button";
      case "INPUT":
        return inputRole(element as HTMLInputElement);
      case "TEXTAREA":
        return "textbox";
      case "SELECT":
        return (element as HTMLSelectElement).multiple ? "listbox" : "combobox";
      case "OPTION":
        return "option";
      case "IMG":
        return "img";
      case "H1":
      case "H2":
      case "H3":
      case "H4":
      case "H5":
      case "H6":
        return "heading";
      case "NAV":
        return "navigation";
      case "MAIN":
        return "main";
      case "HEADER":
        return "banner";
      case "FOOTER":
        return "contentinfo";
      case "ASIDE":
        return "complementary";
      case "FORM":
        return "form";
      case "DIALOG":
        return "dialog";
      case "UL":
      case "OL":
        return "list";
      case "LI":
        return "listitem";
      case "TABLE":
        return "table";
      case "TR":
        return "row";
      case "TD":
        return "cell";
      case "TH":
        return "columnheader";
      case "IFRAME":
        return "iframe";
      case "VIDEO":
        return "video";
    }
    if (
      (element as HTMLElement).isContentEditable &&
      element.getAttribute("contenteditable") !== null
    )
      return "textbox";
    const html = element as HTMLElement;
    if (
      html.onclick ||
      (html.tabIndex >= 0 && element.hasAttribute("tabindex"))
    )
      return "clickable";
    if (getComputedStyle(element).cursor === "pointer") {
      const parent = element.parentElement;
      // A pointer cursor inherited from a clickable ancestor is not a new target.
      if (!parent || getComputedStyle(parent).cursor !== "pointer")
        return "clickable";
    }
    return null;
  }

  const clean = (text: string | null | undefined, limit = 120) => {
    const value = (text ?? "").replace(/\s+/g, " ").trim();
    return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
  };

  function nameOf(element: Element, role: string | null): string {
    const label = element.getAttribute("aria-label");
    if (label?.trim()) return clean(label);
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (text.trim()) return clean(text);
    }
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement
    ) {
      const labels = (element as HTMLInputElement).labels;
      if (labels && labels.length > 0)
        return clean(
          Array.from(labels)
            .map((l) => l.textContent)
            .join(" "),
        );
      if (
        element instanceof HTMLInputElement &&
        ["button", "submit", "reset"].includes(element.type)
      )
        return clean(element.value || element.type);
      const placeholder = element.getAttribute("placeholder");
      if (placeholder) return clean(placeholder);
    }
    if (element instanceof HTMLImageElement)
      return clean(element.alt || element.title);
    const title = element.getAttribute("title");
    if (
      role &&
      (INTERACTIVE.has(role) || role === "heading" || role === "dialog")
    ) {
      const text = clean(
        (element as HTMLElement).innerText ?? element.textContent,
        100,
      );
      if (text) return text;
    }
    return clean(title);
  }

  function isHidden(element: Element): boolean {
    if (element.getAttribute("aria-hidden") === "true") return true;
    if ((element as HTMLElement).hidden) return true;
    const style = getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    )
      return true;
    if (Number(style.opacity) === 0 && style.pointerEvents === "none")
      return true;
    return false;
  }

  function hasBox(element: Element): boolean {
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 ||
      rect.height > 0 ||
      getComputedStyle(element).display === "contents"
    );
  }

  /* ---------------------------------------------------------------- */
  /* Snapshot                                                          */
  /* ---------------------------------------------------------------- */

  const MAX_LINES = 1800;
  const MAX_CHARS = 60_000;

  function describe(
    element: Element,
    role: string,
    name: string,
    ref: string | null,
  ): string {
    let line = `${role}${name ? ` "${name.replace(/"/g, "'")}"` : ""}`;
    if (ref) line += ` [ref=${ref}]`;
    const html = element as HTMLElement;
    if (role === "heading") {
      const level =
        element.getAttribute("aria-level") ??
        element.tagName.match(/^H(\d)$/)?.[1];
      if (level) line += ` [level=${level}]`;
    }
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
    ) {
      if (
        element instanceof HTMLInputElement &&
        (element.type === "checkbox" || element.type === "radio")
      ) {
        line += element.checked ? " [checked]" : " [unchecked]";
      } else if (
        element instanceof HTMLInputElement &&
        element.type === "password"
      ) {
        if (element.value)
          line += ` value="${"•".repeat(Math.min(element.value.length, 8))}"`;
      } else if (element.value) {
        line += ` value="${clean(element.value, 200).replace(/"/g, "'")}"`;
      }
      if (element.placeholder && !name.includes(element.placeholder))
        line += ` placeholder="${clean(element.placeholder, 60)}"`;
      if (element.required) line += " [required]";
    } else if (element instanceof HTMLSelectElement) {
      const selected = Array.from(element.selectedOptions).map((option) =>
        clean(option.label || option.text, 60),
      );
      if (selected.length) line += ` value="${selected.join(", ")}"`;
    } else if (html.isContentEditable && role === "textbox") {
      const text = clean(html.innerText, 200);
      if (text) line += ` value="${text.replace(/"/g, "'")}"`;
    }
    const checked = element.getAttribute("aria-checked");
    if (checked && !(element instanceof HTMLInputElement))
      line += checked === "true" ? " [checked]" : " [unchecked]";
    const expanded = element.getAttribute("aria-expanded");
    if (expanded) line += expanded === "true" ? " [expanded]" : " [collapsed]";
    if (
      element.getAttribute("aria-selected") === "true" ||
      (element instanceof HTMLOptionElement && element.selected)
    )
      line += " [selected]";
    if (
      (element as HTMLButtonElement).disabled ||
      element.getAttribute("aria-disabled") === "true"
    )
      line += " [disabled]";
    if (document.activeElement === element) line += " [focused]";
    if (element instanceof HTMLAnchorElement && element.href) {
      const href = element.getAttribute("href") ?? "";
      if (href && !href.startsWith("javascript:"))
        line += ` → ${clean(href, 80)}`;
    }
    return line;
  }

  function snapshot(): string {
    const lines: Array<{ text: string; y: number }> = [];
    let chars = 0;
    let truncated = false;
    const viewportHeight = window.innerHeight;

    const push = (depth: number, text: string, y: number) => {
      if (lines.length >= MAX_LINES * 2) {
        truncated = true;
        return;
      }
      const previous = lines.at(-1);
      // Merge consecutive text at the same depth into one line.
      if (
        text.startsWith("text: ") &&
        previous &&
        previous.text.startsWith(`${"  ".repeat(depth)}text: `)
      ) {
        if (previous.text.length < 400) {
          previous.text += ` ${text.slice(6)}`;
          return;
        }
      }
      lines.push({ text: `${"  ".repeat(depth)}${text}`, y });
    };

    const walk = (node: Node, depth: number) => {
      if (truncated) return;
      const children: Node[] = [];
      if (node instanceof Element && node.shadowRoot)
        children.push(...Array.from(node.shadowRoot.childNodes));
      children.push(...Array.from(node.childNodes));
      for (const child of children) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = clean(child.textContent, 300);
          if (text && child.parentElement && !isHidden(child.parentElement)) {
            const rect = child.parentElement.getBoundingClientRect();
            push(depth, `text: ${text}`, rect.top);
          }
          continue;
        }
        if (!(child instanceof Element) || SKIP_TAGS.has(child.tagName))
          continue;
        if (isHidden(child)) continue;
        if (child.tagName === "svg" || child.tagName === "SVG") {
          const label = child.getAttribute("aria-label");
          if (label)
            push(
              depth,
              `img "${clean(label)}"`,
              child.getBoundingClientRect().top,
            );
          continue;
        }
        const role = roleOf(child);
        const rect = child.getBoundingClientRect();
        if (role && INTERACTIVE.has(role) && hasBox(child)) {
          const name = nameOf(child, role);
          push(
            depth,
            `- ${describe(child, role, name, refFor(child))}`,
            rect.top,
          );
          if (child instanceof HTMLSelectElement) {
            for (const option of Array.from(child.options).slice(0, 40))
              push(
                depth + 1,
                `- option "${clean(option.label || option.text, 80)}"${option.selected ? " [selected]" : ""}`,
                rect.top,
              );
            continue;
          }
          // Containers such as menus and listboxes hold more targets.
          if (
            [
              "listbox",
              "combobox",
              "clickable",
              "tab",
              "treeitem",
              "menuitem",
            ].includes(role)
          )
            walk(child, depth + 1);
          continue;
        }
        if (role === "heading") {
          push(
            depth,
            `- ${describe(child, role, nameOf(child, role), null)}`,
            rect.top,
          );
          continue;
        }
        if (role === "img") {
          const name = nameOf(child, role);
          if (name && hasBox(child)) push(depth, `- img "${name}"`, rect.top);
          continue;
        }
        if (role === "iframe") {
          push(
            depth,
            `- iframe${child.getAttribute("title") ? ` "${clean(child.getAttribute("title"))}"` : ""} (contents not shown)`,
            rect.top,
          );
          continue;
        }
        if (
          role &&
          [
            "navigation",
            "main",
            "banner",
            "contentinfo",
            "complementary",
            "form",
            "dialog",
            "list",
            "table",
          ].includes(role)
        ) {
          const name = nameOf(child, role);
          push(depth, `- ${role}${name ? ` "${name}"` : ""}:`, rect.top);
          walk(child, depth + 1);
          continue;
        }
        walk(child, depth);
      }
      chars = lines.reduce((sum, line) => sum + line.text.length + 1, 0);
      if (chars > MAX_CHARS * 2) truncated = true;
    };
    walk(document.body ?? document.documentElement, 0);

    let kept = lines;
    let note = "";
    const total = lines.reduce((sum, line) => sum + line.text.length + 1, 0);
    if (lines.length > MAX_LINES || total > MAX_CHARS || truncated) {
      // Keep what is near the viewport.
      const top = -viewportHeight * 1.5;
      const bottom = viewportHeight * 2.5;
      kept = lines
        .filter((line) => line.y >= top && line.y <= bottom)
        .slice(0, MAX_LINES);
      note =
        "\n(Outline limited to the area around the viewport; scroll and snapshot again for more.)";
    }
    const scrollHeight = Math.max(
      document.documentElement.scrollHeight,
      document.body?.scrollHeight ?? 0,
    );
    const header = [
      `Title: ${document.title}`,
      `URL: ${location.href}`,
      `Viewport: ${window.innerWidth}×${viewportHeight}, scrolled ${Math.round(window.scrollY)} of ${Math.max(0, scrollHeight - viewportHeight)} px`,
      "",
    ];
    return header.join("\n") + kept.map((line) => line.text).join("\n") + note;
  }

  /* ---------------------------------------------------------------- */
  /* Agent overlay                                                     */
  /* ---------------------------------------------------------------- */

  const overlay = (() => {
    const host = document.createElement("codex-deck-agent");
    host.style.cssText =
      "all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .frame { position: fixed; inset: 0; border-radius: 0; opacity: 0; transition: opacity .35s ease;
          box-shadow: inset 0 0 0 2px rgba(47,114,255,.55), inset 0 0 28px 6px rgba(47,114,255,.28); }
        .frame.on { opacity: 1; animation: breathe 2.4s ease-in-out infinite; }
        @keyframes breathe { 50% { box-shadow: inset 0 0 0 2px rgba(47,114,255,.35), inset 0 0 40px 10px rgba(47,114,255,.18); } }
        .cursor { position: fixed; left: 0; top: 0; width: 26px; height: 30px; opacity: 0;
          transform: translate(-100px, -100px); transition: opacity .2s ease;
          filter: drop-shadow(0 2px 3px rgba(0,0,0,.3)); will-change: transform; }
        .cursor.on { opacity: 1; }
        .cursor svg { display: block; transform-origin: 2px 2px; transition: transform .12s ease; }
        .cursor.pressed svg { transform: scale(.82); }
        .tag { position: absolute; left: 18px; top: 24px; padding: 3px 9px; border-radius: 999px;
          background: #2f72ff; color: #fff; font: 600 11px/14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          border: 1.5px solid rgba(255,255,255,.92); white-space: nowrap; letter-spacing: .1px; }
        .ripple { position: fixed; width: 36px; height: 36px; margin: -18px 0 0 -18px; border-radius: 50%;
          border: 2px solid rgba(47,114,255,.9); background: rgba(47,114,255,.16);
          animation: ripple .5s ease-out forwards; }
        @keyframes ripple { from { transform: scale(.25); opacity: .95; } to { transform: scale(1.5); opacity: 0; } }
        .highlight { position: fixed; border-radius: 7px; border: 2px solid rgba(47,114,255,.85);
          background: rgba(47,114,255,.08); opacity: 0; transition: opacity .18s ease, left .25s ease, top .25s ease, width .25s ease, height .25s ease; }
        .highlight.on { opacity: 1; }
        .status { position: fixed; left: 50%; bottom: 18px; transform: translate(-50%, 12px); opacity: 0;
          display: flex; align-items: center; gap: 10px; padding: 7px 8px 7px 14px; border-radius: 999px;
          background: rgba(20,22,28,.86); color: #fff; backdrop-filter: blur(14px) saturate(1.4);
          box-shadow: 0 8px 28px rgba(0,0,0,.28), 0 0 0 1px rgba(255,255,255,.08);
          font: 500 13px/18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          transition: opacity .22s ease, transform .22s ease; pointer-events: none; }
        .status.on { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
        .dot { width: 8px; height: 8px; border-radius: 50%; background: #4d8bff; box-shadow: 0 0 0 0 rgba(77,139,255,.6);
          animation: pulse 1.4s ease-out infinite; }
        .status.stopped .dot { background: #ff9f43; animation: none; }
        @keyframes pulse { 70% { box-shadow: 0 0 0 7px rgba(77,139,255,0); } 100% { box-shadow: 0 0 0 0 rgba(77,139,255,0); } }
        .label { max-width: 46vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .label b { font-weight: 650; }
        .stop { all: unset; cursor: pointer; padding: 4px 12px; border-radius: 999px; background: rgba(255,255,255,.14);
          font: 600 12px/16px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #fff; }
        .stop:hover { background: rgba(255,255,255,.24); }
        .status.stopped .stop { display: none; }
        @media (prefers-reduced-motion: reduce) { .frame.on { animation: none; } .dot { animation: none; } }
      </style>
      <div class="frame"></div>
      <div class="highlight"></div>
      <div class="cursor"><svg width="26" height="30" viewBox="0 0 26 30">
        <path d="M2 2 L2 24 L8 18.5 L12.5 28 L16.5 26.2 L12.2 17 L20 17 Z" fill="#2f72ff" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
      </svg><span class="tag">Codex</span></div>
      <div class="status"><span class="dot"></span><span class="label"></span><button class="stop" type="button">Stop</button></div>`;
    const frame = root.querySelector<HTMLElement>(".frame")!;
    const cursor = root.querySelector<HTMLElement>(".cursor")!;
    const tag = root.querySelector<HTMLElement>(".tag")!;
    const highlightBox = root.querySelector<HTMLElement>(".highlight")!;
    const status = root.querySelector<HTMLElement>(".status")!;
    const label = root.querySelector<HTMLElement>(".label")!;
    root
      .querySelector<HTMLButtonElement>(".stop")!
      .addEventListener("click", (event) => {
        event.stopPropagation();
        void chrome.runtime.sendMessage({ type: "stop" }).catch(() => {});
        setState("stopped");
      });

    let position: { x: number; y: number } | null = null;
    let idleTimer: number | undefined;
    const attach = () => {
      if (!host.isConnected)
        (document.documentElement ?? document.body).appendChild(host);
    };
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

    function setState(state: "working" | "idle" | "stopped", text?: string) {
      attach();
      window.clearTimeout(idleTimer);
      if (state === "working") {
        frame.classList.add("on");
        status.classList.add("on");
        status.classList.remove("stopped");
        label.innerHTML = "";
        const strong = document.createElement("b");
        strong.textContent = "Codex";
        label.append(strong, ` ${text ? text : "is working on this page"}`);
        idleTimer = window.setTimeout(() => setState("idle"), 4000);
      } else if (state === "stopped") {
        status.classList.add("on", "stopped");
        frame.classList.remove("on");
        label.textContent = "Stopped. Codex will ask before continuing.";
        idleTimer = window.setTimeout(() => setState("idle"), 3500);
      } else {
        frame.classList.remove("on");
        status.classList.remove("on");
        cursor.classList.remove("on");
        highlightBox.classList.remove("on");
      }
    }

    async function moveTo(
      x: number,
      y: number,
      rect?: DOMRect,
      text = "Codex",
    ) {
      attach();
      tag.textContent = text;
      const start = position ?? { x: x - 80, y: y + 60 };
      const distance = Math.hypot(x - start.x, y - start.y);
      const duration = reduced
        ? 0
        : Math.round(Math.min(650, Math.max(240, distance / 1.6)));
      cursor.style.transition = "none";
      cursor.style.transform = `translate(${start.x - 2}px, ${start.y - 2}px)`;
      cursor.getBoundingClientRect();
      cursor.classList.add("on");
      cursor.style.transition = `transform ${duration}ms cubic-bezier(.32,0,.18,1), opacity .2s ease`;
      cursor.style.transform = `translate(${x - 2}px, ${y - 2}px)`;
      if (
        rect &&
        rect.width > 2 &&
        rect.height > 2 &&
        rect.width < innerWidth * 0.95
      ) {
        Object.assign(highlightBox.style, {
          left: `${rect.left - 3}px`,
          top: `${rect.top - 3}px`,
          width: `${rect.width + 6}px`,
          height: `${rect.height + 6}px`,
        });
        highlightBox.classList.add("on");
      } else {
        highlightBox.classList.remove("on");
      }
      position = { x, y };
      await new Promise((resolve) => setTimeout(resolve, duration + 30));
    }

    function click(count = 1) {
      cursor.classList.add("pressed");
      setTimeout(() => cursor.classList.remove("pressed"), 140);
      for (let index = 0; index < count; index++) {
        setTimeout(() => {
          if (!position) return;
          const ring = document.createElement("div");
          ring.className = "ripple";
          ring.style.left = `${position.x}px`;
          ring.style.top = `${position.y}px`;
          root.appendChild(ring);
          setTimeout(() => ring.remove(), 520);
        }, index * 120);
      }
      setTimeout(() => highlightBox.classList.remove("on"), 700);
    }

    return { setState, moveTo, click };
  })();

  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */

  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  async function bringIntoView(element: Element, text?: string) {
    element.scrollIntoView({
      block: "center",
      inline: "center",
      behavior: "instant" as ScrollBehavior,
    });
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    const rect = element.getBoundingClientRect();
    const x = Math.round(
      rect.left + Math.min(rect.width / 2, Math.max(8, rect.width - 4)),
    );
    const y = Math.round(rect.top + rect.height / 2);
    overlay.setState("working");
    await overlay.moveTo(x, y, rect, text);
    return { x, y, rect };
  }

  function label(element: Element): string {
    const role = roleOf(element) ?? element.tagName.toLowerCase();
    const name = nameOf(element, role);
    return `${role}${name ? ` "${name}"` : ""}`;
  }

  function mouse(
    type: string,
    target: Element,
    x: number,
    y: number,
    button = 0,
    detail = 1,
  ) {
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x + window.screenX,
      screenY: y + window.screenY,
      button,
      buttons: type.endsWith("down") ? 1 << button : 0,
      detail,
    };
    const event = type.startsWith("pointer")
      ? new PointerEvent(type, {
          ...init,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        })
      : new MouseEvent(type, init);
    target.dispatchEvent(event);
  }

  async function click(ref: string, double = false, buttonName = "left") {
    const element = resolve(ref);
    const { x, y } = await bringIntoView(element);
    const button = buttonName === "right" ? 2 : buttonName === "middle" ? 1 : 0;
    const hit = document.elementFromPoint(x, y);
    const target =
      hit && (element === hit || element.contains(hit)) ? hit : element;
    overlay.click(double ? 2 : 1);
    for (let count = 1; count <= (double ? 2 : 1); count++) {
      mouse("pointerover", target, x, y, button);
      mouse("mouseover", target, x, y, button);
      mouse("pointerdown", target, x, y, button, count);
      mouse("mousedown", target, x, y, button, count);
      if (target instanceof HTMLElement && count === 1)
        target.focus?.({ preventScroll: true });
      mouse("pointerup", target, x, y, button, count);
      mouse("mouseup", target, x, y, button, count);
      if (button === 0) mouse("click", target, x, y, button, count);
      else if (button === 2) mouse("contextmenu", target, x, y, button, count);
    }
    if (double) mouse("dblclick", target, x, y, button, 2);
    return `${double ? "Double-clicked" : "Clicked"} ${label(element)}.`;
  }

  function setNativeValue(
    element: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value,
    );
    element.dispatchEvent(
      new Event("input", { bubbles: true, composed: true }),
    );
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function type(
    ref: string,
    text: string,
    clear = false,
    submit = false,
  ) {
    const element = resolve(ref);
    await bringIntoView(element, "Typing…");
    const html = element as HTMLElement;
    html.focus({ preventScroll: true });
    overlay.click(1);
    const isField =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement;
    if (clear) {
      if (isField) (element as HTMLInputElement).select();
      else {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      document.execCommand("delete");
      if (isField && (element as HTMLInputElement).value)
        setNativeValue(element as HTMLInputElement, "");
    } else if (isField) {
      const field = element as HTMLInputElement;
      try {
        field.setSelectionRange(field.value.length, field.value.length);
      } catch {
        // some input types have no selection
      }
    }
    const before = isField
      ? (element as HTMLInputElement).value
      : html.innerText;
    const inserted = document.execCommand("insertText", false, text);
    const after = isField
      ? (element as HTMLInputElement).value
      : html.innerText;
    if (!inserted || after === before) {
      if (isField)
        setNativeValue(
          element as HTMLInputElement,
          (clear ? "" : before) + text,
        );
      else html.textContent = (clear ? "" : before) + text;
    }
    if (submit) await key("Enter");
    return `Typed ${text.length} characters into ${label(element)}${submit ? " and pressed Enter" : ""}.`;
  }

  const KEY_CODES: Record<string, [string, number]> = {
    enter: ["Enter", 13],
    return: ["Enter", 13],
    tab: ["Tab", 9],
    escape: ["Escape", 27],
    esc: ["Escape", 27],
    backspace: ["Backspace", 8],
    delete: ["Delete", 46],
    space: [" ", 32],
    arrowup: ["ArrowUp", 38],
    arrowdown: ["ArrowDown", 40],
    arrowleft: ["ArrowLeft", 37],
    arrowright: ["ArrowRight", 39],
    up: ["ArrowUp", 38],
    down: ["ArrowDown", 40],
    left: ["ArrowLeft", 37],
    right: ["ArrowRight", 39],
    home: ["Home", 36],
    end: ["End", 35],
    pageup: ["PageUp", 33],
    pagedown: ["PageDown", 34],
  };

  async function key(combo: string) {
    const parts = combo
      .split("+")
      .map((part) => part.trim())
      .filter(Boolean);
    const mods = {
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    };
    let main = parts.at(-1) ?? "";
    for (const part of parts.slice(0, -1)) {
      const lower = part.toLowerCase();
      if (["ctrl", "control"].includes(lower)) mods.ctrlKey = true;
      else if (["cmd", "meta", "command", "super"].includes(lower))
        mods.metaKey = true;
      else if (["alt", "option"].includes(lower)) mods.altKey = true;
      else if (lower === "shift") mods.shiftKey = true;
    }
    const known = KEY_CODES[main.toLowerCase().replace(/[_\s]/g, "")];
    const keyName = known ? known[0] : main.length === 1 ? main : main;
    const keyCode = known
      ? known[1]
      : main.length === 1
        ? main.toUpperCase().charCodeAt(0)
        : 0;
    const target =
      (document.activeElement as HTMLElement | null) ?? document.body;
    const rect = target.getBoundingClientRect();
    overlay.setState("working");
    await overlay.moveTo(
      rect.left + Math.min(rect.width / 2, 40),
      rect.top + rect.height / 2,
      undefined,
      keyName,
    );
    const init = {
      key: keyName,
      code: keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...mods,
    };
    const notPrevented = target.dispatchEvent(
      new KeyboardEvent("keydown", init),
    );
    if (keyName.length === 1 && !mods.ctrlKey && !mods.metaKey)
      target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    if (notPrevented) {
      // Synthetic key events do not trigger the browser's default actions; do the common ones.
      const field = target as HTMLInputElement;
      if (keyName === "Enter") {
        if (target instanceof HTMLTextAreaElement || target.isContentEditable)
          document.execCommand("insertLineBreak");
        else if (target instanceof HTMLInputElement && field.form)
          field.form.requestSubmit();
        else if (
          target instanceof HTMLButtonElement ||
          target instanceof HTMLAnchorElement
        )
          target.click();
      } else if (keyName === "Backspace") document.execCommand("delete");
      else if (keyName === "Delete") document.execCommand("forwardDelete");
      else if (keyName === "Tab") {
        const focusable = Array.from(
          document.querySelectorAll<HTMLElement>(
            "a[href],button,input,select,textarea,[tabindex]:not([tabindex='-1'])",
          ),
        ).filter(
          (el) =>
            !(el as HTMLButtonElement).disabled && el.offsetParent !== null,
        );
        const index = focusable.indexOf(target);
        focusable[
          (index + (mods.shiftKey ? -1 : 1) + focusable.length) %
            focusable.length
        ]?.focus();
      } else if (
        (mods.ctrlKey || mods.metaKey) &&
        keyName.toLowerCase() === "a"
      )
        document.execCommand("selectAll");
      else if (
        keyName === "PageDown" ||
        (keyName === " " && target === document.body)
      )
        window.scrollBy({ top: innerHeight * 0.85 });
      else if (keyName === "PageUp")
        window.scrollBy({ top: -innerHeight * 0.85 });
      else if (
        keyName.length === 1 &&
        !mods.ctrlKey &&
        !mods.metaKey &&
        (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target.isContentEditable)
      )
        document.execCommand("insertText", false, keyName);
    }
    return `Pressed ${combo}.`;
  }

  async function select(ref: string, values: string[]) {
    const element = resolve(ref);
    if (!(element instanceof HTMLSelectElement))
      throw new Error(
        `${ref} is not a <select>; click it and pick an option instead.`,
      );
    await bringIntoView(element);
    overlay.click(1);
    const wanted = values.map((value) => value.trim().toLowerCase());
    const chosen: string[] = [];
    for (const option of Array.from(element.options)) {
      const match =
        wanted.includes(option.value.toLowerCase()) ||
        wanted.includes((option.label || option.text).trim().toLowerCase());
      if (match) chosen.push(option.label || option.text);
      if (element.multiple) option.selected = match;
      else if (match && chosen.length === 1) element.value = option.value;
    }
    if (chosen.length === 0)
      throw new Error(`No option matches ${values.join(", ")}.`);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return `Selected ${chosen.join(", ")} in ${label(element)}.`;
  }

  async function hover(ref: string) {
    const element = resolve(ref);
    const { x, y } = await bringIntoView(element);
    for (const type of [
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointermove",
      "mousemove",
    ])
      mouse(type, element, x, y);
    return `Hovered ${label(element)}.`;
  }

  function scrollableAncestor(element: Element): Element | null {
    let current: Element | null = element;
    while (current && current !== document.body) {
      const style = getComputedStyle(current);
      if (
        /(auto|scroll)/.test(style.overflowY + style.overflowX) &&
        (current.scrollHeight > current.clientHeight ||
          current.scrollWidth > current.clientWidth)
      )
        return current;
      current = current.parentElement;
    }
    return null;
  }

  async function scroll(direction: string, ref?: string, amount = 1) {
    const element = ref ? resolve(ref) : null;
    const container = element ? (scrollableAncestor(element) ?? element) : null;
    const height = container ? container.clientHeight : innerHeight;
    const width = container ? container.clientWidth : innerWidth;
    const delta = { top: 0, left: 0 };
    if (direction === "down") delta.top = height * 0.85 * amount;
    if (direction === "up") delta.top = -height * 0.85 * amount;
    if (direction === "right") delta.left = width * 0.85 * amount;
    if (direction === "left") delta.left = -width * 0.85 * amount;
    overlay.setState("working");
    const rect = container?.getBoundingClientRect();
    await overlay.moveTo(
      rect ? rect.left + rect.width / 2 : innerWidth / 2,
      rect ? rect.top + rect.height / 2 : innerHeight / 2,
      undefined,
      direction === "down"
        ? "Scrolling ↓"
        : direction === "up"
          ? "Scrolling ↑"
          : "Scrolling",
    );
    (container ?? window).scrollBy({ ...delta, behavior: "smooth" });
    await wait(450);
    const scrolled = container ? container.scrollTop : window.scrollY;
    const max = container
      ? container.scrollHeight - container.clientHeight
      : document.documentElement.scrollHeight - innerHeight;
    return `Scrolled ${direction}. Position ${Math.round(scrolled)} of ${Math.max(0, Math.round(max))} px.`;
  }

  async function waitFor(text?: string, textGone?: string, timeMs?: number) {
    if (!text && !textGone) {
      await wait(Math.min(timeMs ?? 1000, 15000));
      return `Waited ${Math.min(timeMs ?? 1000, 15000)} ms.`;
    }
    const deadline = Date.now() + Math.min(timeMs ?? 10000, 15000);
    while (Date.now() < deadline) {
      const body = document.body?.innerText ?? "";
      if (text && body.includes(text)) return `"${text}" is on the page.`;
      if (textGone && !body.includes(textGone)) return `"${textGone}" is gone.`;
      await wait(250);
    }
    throw new Error(
      text
        ? `"${text}" did not appear in time.`
        : `"${textGone}" is still on the page.`,
    );
  }

  function readText(ref?: string) {
    const element = ref ? resolve(ref) : document.body;
    const text = (
      (element as HTMLElement).innerText ??
      element.textContent ??
      ""
    )
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const limited =
      text.length > 80_000 ? `${text.slice(0, 80_000)}\n…(truncated)` : text;
    return `Title: ${document.title}\nURL: ${location.href}\n\n${limited}`;
  }

  async function handle(message: ContentRequest): Promise<string> {
    switch (message.type) {
      case "ping":
        return "pong";
      case "snapshot":
        return snapshot();
      case "text":
        return readText(message.ref);
      case "click":
        return click(message.ref, message.double, message.button);
      case "type":
        return type(message.ref, message.text, message.clear, message.submit);
      case "key":
        return key(message.key);
      case "select":
        return select(message.ref, message.values);
      case "hover":
        return hover(message.ref);
      case "scroll":
        return scroll(message.direction, message.ref, message.amount);
      case "wait":
        return waitFor(message.text, message.textGone, message.timeMs);
      case "agent":
        overlay.setState(message.state, message.label);
        return "ok";
    }
  }

  chrome.runtime.onMessage.addListener(
    (message: ContentRequest, _sender, sendResponse) => {
      handle(message).then(
        (result) =>
          sendResponse({ ok: true, result } satisfies ContentResponse),
        (error) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          } satisfies ContentResponse),
      );
      return true;
    },
  );
})();

export {};
