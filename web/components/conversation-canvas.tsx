import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
} from "react";

/** The stream and any later requests made by its blocks belong to the
 * embedded conversation, even when the surrounding workspace changes. */
const ConversationHome = createContext<string | undefined>(undefined);

export function useConversationHome() {
  return useContext(ConversationHome);
}

const ACTION_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "audio[controls]",
  "video[controls]",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='button']",
  "[role='link']",
  "[role='menuitem']",
  "[role='option']",
  "[role='switch']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='slider']",
  "[role='textbox']",
  "[data-conversation-click-action='true']",
].join(", ");

function isCanvasClick(event: MouseEvent<HTMLDivElement>): boolean {
  const target = event.target;
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    target instanceof Element &&
    event.currentTarget.contains(target) &&
    !target.closest(ACTION_SELECTOR)
  );
}

export default function ConversationCanvas({
  viewMode,
  onViewModeChange,
  embeddedHomeId,
  children,
}: {
  viewMode: boolean;
  onViewModeChange: (viewMode: boolean) => void;
  /** Pin reads, edits and approvals to the embedded home. Omit for the active workspace. */
  embeddedHomeId?: string;
  children: ReactNode;
}) {
  const clickSequenceRef = useRef({ blocked: false, startedInViewMode: false });

  function canEnterViewMode(event: MouseEvent<HTMLDivElement>): boolean {
    // A double click used to exit must not immediately enter again.
    const { blocked, startedInViewMode } = clickSequenceRef.current;
    return !blocked && !startedInViewMode && isCanvasClick(event);
  }

  useEffect(() => {
    if (!viewMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        onViewModeChange(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, onViewModeChange]);

  return (
    <div
      role="region"
      aria-label="Message canvas"
      tabIndex={-1}
      className="relative flex-1 overflow-hidden touch-manipulation outline-none"
      onMouseDown={(event) => {
        // Word selection starts on the second press, before dblclick fires.
        if (event.detail === 2 && canEnterViewMode(event)) {
          event.preventDefault();
        }
      }}
      onClickCapture={(event) => {
        if (event.detail <= 1) {
          clickSequenceRef.current = {
            blocked: false,
            startedInViewMode: viewMode,
          };
        }
        // Remember actions before their handlers can replace or expand content.
        if (!isCanvasClick(event)) clickSequenceRef.current.blocked = true;
      }}
      onClick={(event) => {
        if (viewMode && event.detail === 1 && isCanvasClick(event)) {
          onViewModeChange(false);
        }
      }}
      onDoubleClick={(event) => {
        if (!canEnterViewMode(event)) return;
        event.currentTarget.focus({ preventScroll: true });
        onViewModeChange(true);
      }}
    >
      <ConversationHome.Provider value={embeddedHomeId}>
        {children}
      </ConversationHome.Provider>
    </div>
  );
}
