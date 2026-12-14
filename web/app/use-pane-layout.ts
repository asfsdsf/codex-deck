import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { PaneLayout } from "../../builtin-plugins/workspaces/workspaces";
import { detectMobilePhone } from "../detect-mobile-phone";
import {
  SIDE_PANES_COVER_PAGE_QUERY,
  useMediaQuery,
} from "../hooks/use-media-query";
import { isBrowserSidePanel } from "../browser-embed";

const MESSAGE_BOX_MIN_HEIGHT = 36;
const MESSAGE_BOX_MAX_HEIGHT = 360;
const MESSAGE_BOX_DEFAULT_HEIGHT = 48;
const LEFT_PANE_MIN_WIDTH = 120;
const LEFT_PANE_MAX_WIDTH = 1200;
const LEFT_PANE_DEFAULT_WIDTH = 320;
export const LEFT_PANE_COLLAPSED_WIDTH = 48;
const RIGHT_PANE_MIN_WIDTH = 120;
const RIGHT_PANE_MAX_WIDTH = 1400;
const RIGHT_PANE_DEFAULT_WIDTH = 520;
const RIGHT_PANE_COLLAPSED_WIDTH = 40;
const MOBILE_RIGHT_PANE_DEFAULT_RATIO = 0.9;
const MOBILE_RIGHT_PANE_MIN_OPEN_WIDTH = 280;

interface ResizeState {
  startY: number;
  startHeight: number;
  pointerId: number;
  pointerType: string;
}

interface PaneResizeState {
  target: "left" | "right";
  startX: number;
  startWidth: number;
  pointerId: number;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function usePaneLayout() {
  const [isMobilePhone, setIsMobilePhone] = useState(false);
  // On a phone, or below the width where the side panes cover the whole page,
  // only one side pane shows at a time and picking something in the left pane
  // closes it.
  const narrowViewport = useMediaQuery(SIDE_PANES_COVER_PAGE_QUERY);
  const sidePanesCoverPage = isMobilePhone || narrowViewport;
  // In the browser side panel the conversation gets the narrow width first.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(isBrowserSidePanel);
  const [leftPaneWidth, setLeftPaneWidth] = useState(LEFT_PANE_DEFAULT_WIDTH);
  const [diffPaneCollapsed, setDiffPaneCollapsed] = useState(true);
  const [rightPaneWidth, setRightPaneWidth] = useState(
    RIGHT_PANE_DEFAULT_WIDTH,
  );
  const [messageBoxHeight, setMessageBoxHeight] = useState(
    MESSAGE_BOX_DEFAULT_HEIGHT,
  );
  const [isTouchResizeOverlayVisible, setIsTouchResizeOverlayVisible] =
    useState(false);
  const resizeStateRef = useRef<ResizeState | null>(null);
  const paneResizeStateRef = useRef<PaneResizeState | null>(null);
  const leftPaneWidthRef = useRef(leftPaneWidth);
  const rightPaneWidthRef = useRef(rightPaneWidth);
  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  const diffPaneCollapsedRef = useRef(diffPaneCollapsed);
  const resizeScrollLockRef = useRef<{
    bodyTouchAction: string;
    bodyOverflow: string;
    bodyOverscrollBehavior: string;
    htmlTouchAction: string;
    htmlOverflow: string;
    htmlOverscrollBehavior: string;
  } | null>(null);
  useEffect(() => {
    const updateMobilePhoneState = () => {
      // The browser side panel is as narrow as a phone: one pane at a time.
      setIsMobilePhone(detectMobilePhone() || isBrowserSidePanel());
    };

    updateMobilePhoneState();
    window.addEventListener("resize", updateMobilePhoneState);
    window.addEventListener("orientationchange", updateMobilePhoneState);
    return () => {
      window.removeEventListener("resize", updateMobilePhoneState);
      window.removeEventListener("orientationchange", updateMobilePhoneState);
    };
  }, []);

  useEffect(() => {
    if (!sidePanesCoverPage) {
      return;
    }
    if (!sidebarCollapsed && !diffPaneCollapsed) {
      setDiffPaneCollapsed(true);
    }
  }, [sidePanesCoverPage, sidebarCollapsed, diffPaneCollapsed]);

  useEffect(() => {
    leftPaneWidthRef.current = leftPaneWidth;
  }, [leftPaneWidth]);

  useEffect(() => {
    rightPaneWidthRef.current = rightPaneWidth;
  }, [rightPaneWidth]);

  useEffect(() => {
    sidebarCollapsedRef.current = sidebarCollapsed;
  }, [sidebarCollapsed]);

  useEffect(() => {
    diffPaneCollapsedRef.current = diffPaneCollapsed;
  }, [diffPaneCollapsed]);

  const getMessageBoxMaxHeight = useCallback(() => {
    if (typeof window === "undefined") {
      return MESSAGE_BOX_MAX_HEIGHT;
    }

    const viewportLimited = Math.floor(window.innerHeight * 0.6);
    return Math.max(
      MESSAGE_BOX_MIN_HEIGHT,
      Math.min(MESSAGE_BOX_MAX_HEIGHT, viewportLimited),
    );
  }, []);

  const lockBodyScrollForResize = useCallback(() => {
    if (typeof document === "undefined" || resizeScrollLockRef.current) {
      return;
    }

    resizeScrollLockRef.current = {
      bodyTouchAction: document.body.style.touchAction,
      bodyOverflow: document.body.style.overflow,
      bodyOverscrollBehavior: document.body.style.overscrollBehavior,
      htmlTouchAction: document.documentElement.style.touchAction,
      htmlOverflow: document.documentElement.style.overflow,
      htmlOverscrollBehavior: document.documentElement.style.overscrollBehavior,
    };
    document.body.style.touchAction = "none";
    document.body.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";
    document.documentElement.style.touchAction = "none";
    document.documentElement.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
  }, []);

  const unlockBodyScrollForResize = useCallback(() => {
    if (typeof document === "undefined" || !resizeScrollLockRef.current) {
      return;
    }

    document.body.style.touchAction =
      resizeScrollLockRef.current.bodyTouchAction;
    document.body.style.overflow = resizeScrollLockRef.current.bodyOverflow;
    document.body.style.overscrollBehavior =
      resizeScrollLockRef.current.bodyOverscrollBehavior;
    document.documentElement.style.touchAction =
      resizeScrollLockRef.current.htmlTouchAction;
    document.documentElement.style.overflow =
      resizeScrollLockRef.current.htmlOverflow;
    document.documentElement.style.overscrollBehavior =
      resizeScrollLockRef.current.htmlOverscrollBehavior;
    resizeScrollLockRef.current = null;
  }, []);

  const handleResizeMessageBoxMoveByClientY = useCallback(
    (clientY: number) => {
      const state = resizeStateRef.current;
      if (!state) {
        return;
      }

      const delta = state.startY - clientY;
      const maxHeight = getMessageBoxMaxHeight();
      const nextHeight = Math.max(
        MESSAGE_BOX_MIN_HEIGHT,
        Math.min(maxHeight, state.startHeight + delta),
      );
      setMessageBoxHeight(nextHeight);
    },
    [getMessageBoxMaxHeight],
  );

  const handleResizeMessageBoxMove = useCallback(
    (event: PointerEvent) => {
      const state = resizeStateRef.current;
      if (!state) {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      handleResizeMessageBoxMoveByClientY(event.clientY);
    },
    [handleResizeMessageBoxMoveByClientY],
  );

  const handleWindowTouchMoveWhileResizing = useCallback(
    (event: TouchEvent) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }

      const touch = event.touches[0];
      if (!touch) {
        return;
      }

      event.preventDefault();
      handleResizeMessageBoxMoveByClientY(touch.clientY);
    },
    [handleResizeMessageBoxMoveByClientY],
  );

  const stopResizeMessageBox = useCallback(() => {
    resizeStateRef.current = null;
    setIsTouchResizeOverlayVisible(false);
    unlockBodyScrollForResize();
    window.removeEventListener("pointermove", handleResizeMessageBoxMove);
    window.removeEventListener("pointerup", stopResizeMessageBox);
    window.removeEventListener("pointercancel", stopResizeMessageBox);
    window.removeEventListener("touchmove", handleWindowTouchMoveWhileResizing);
    window.removeEventListener("touchend", stopResizeMessageBox);
    window.removeEventListener("touchcancel", stopResizeMessageBox);
  }, [
    handleResizeMessageBoxMove,
    handleWindowTouchMoveWhileResizing,
    unlockBodyScrollForResize,
  ]);

  const handleResizeMessageBoxStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (event.pointerType !== "touch") {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      if (event.pointerType === "touch") {
        setIsTouchResizeOverlayVisible(true);
        lockBodyScrollForResize();
      }
      resizeStateRef.current = {
        startY: event.clientY,
        startHeight: messageBoxHeight,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
      };
      window.addEventListener("pointermove", handleResizeMessageBoxMove);
      window.addEventListener("pointerup", stopResizeMessageBox);
      window.addEventListener("pointercancel", stopResizeMessageBox);
      window.addEventListener("touchmove", handleWindowTouchMoveWhileResizing, {
        passive: false,
      });
      window.addEventListener("touchend", stopResizeMessageBox);
      window.addEventListener("touchcancel", stopResizeMessageBox);
    },
    [
      handleResizeMessageBoxMove,
      handleWindowTouchMoveWhileResizing,
      lockBodyScrollForResize,
      messageBoxHeight,
      stopResizeMessageBox,
    ],
  );

  const handleTouchResizeOverlayPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      handleResizeMessageBoxMoveByClientY(event.clientY);
    },
    [handleResizeMessageBoxMoveByClientY],
  );

  const handleTouchResizeOverlayPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      stopResizeMessageBox();
    },
    [stopResizeMessageBox],
  );

  const handleTouchResizeOverlayPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      stopResizeMessageBox();
    },
    [stopResizeMessageBox],
  );

  useEffect(
    () => () => {
      stopResizeMessageBox();
    },
    [stopResizeMessageBox],
  );

  useEffect(() => {
    const handleViewportResize = () => {
      const nextMaxHeight = getMessageBoxMaxHeight();
      setMessageBoxHeight((current) => Math.min(current, nextMaxHeight));
    };

    handleViewportResize();
    window.addEventListener("resize", handleViewportResize);
    return () => {
      window.removeEventListener("resize", handleViewportResize);
    };
  }, [getMessageBoxMaxHeight]);

  const getLeftPaneMaxWidth = useCallback(() => {
    if (typeof window === "undefined") {
      return LEFT_PANE_MAX_WIDTH;
    }

    const reservedRight = diffPaneCollapsedRef.current
      ? RIGHT_PANE_COLLAPSED_WIDTH
      : rightPaneWidthRef.current;
    const maxByViewport = window.innerWidth - reservedRight;
    return Math.min(
      LEFT_PANE_MAX_WIDTH,
      Math.max(LEFT_PANE_MIN_WIDTH, maxByViewport),
    );
  }, []);

  const getRightPaneMaxWidth = useCallback(() => {
    if (typeof window === "undefined") {
      return RIGHT_PANE_MAX_WIDTH;
    }

    const reservedLeft = sidebarCollapsedRef.current
      ? LEFT_PANE_COLLAPSED_WIDTH
      : leftPaneWidthRef.current;
    const maxByViewport = window.innerWidth - reservedLeft;
    return Math.min(
      RIGHT_PANE_MAX_WIDTH,
      Math.max(RIGHT_PANE_MIN_WIDTH, maxByViewport),
    );
  }, []);

  const getMobileRightPaneDefaultWidth = useCallback(() => {
    if (typeof window === "undefined") {
      return RIGHT_PANE_DEFAULT_WIDTH;
    }

    const viewportWidth = window.innerWidth;
    const maxWidth = Math.min(
      RIGHT_PANE_MAX_WIDTH,
      Math.max(RIGHT_PANE_MIN_WIDTH, viewportWidth),
    );
    const preferredWidth = Math.max(
      MOBILE_RIGHT_PANE_MIN_OPEN_WIDTH,
      Math.round(viewportWidth * MOBILE_RIGHT_PANE_DEFAULT_RATIO),
    );

    return clampNumber(preferredWidth, RIGHT_PANE_MIN_WIDTH, maxWidth);
  }, []);

  const handlePaneResizeMove = useCallback(
    (event: PointerEvent) => {
      const state = paneResizeStateRef.current;
      if (!state || event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      const deltaX = event.clientX - state.startX;

      if (state.target === "left") {
        const next = clampNumber(
          state.startWidth + deltaX,
          LEFT_PANE_MIN_WIDTH,
          getLeftPaneMaxWidth(),
        );
        setLeftPaneWidth(next);
        return;
      }

      const next = clampNumber(
        state.startWidth - deltaX,
        RIGHT_PANE_MIN_WIDTH,
        getRightPaneMaxWidth(),
      );
      setRightPaneWidth(next);
    },
    [getLeftPaneMaxWidth, getRightPaneMaxWidth],
  );

  const stopPaneResize = useCallback(() => {
    paneResizeStateRef.current = null;
    window.removeEventListener("pointermove", handlePaneResizeMove);
    window.removeEventListener("pointerup", stopPaneResize);
    window.removeEventListener("pointercancel", stopPaneResize);
  }, [handlePaneResizeMove]);

  const startPaneResize = useCallback(
    (
      event: ReactPointerEvent<HTMLDivElement>,
      target: "left" | "right",
      width: number,
    ) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);

      paneResizeStateRef.current = {
        target,
        startX: event.clientX,
        startWidth: width,
        pointerId: event.pointerId,
      };

      window.addEventListener("pointermove", handlePaneResizeMove);
      window.addEventListener("pointerup", stopPaneResize);
      window.addEventListener("pointercancel", stopPaneResize);
    },
    [handlePaneResizeMove, stopPaneResize],
  );

  const handleLeftPaneResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      startPaneResize(event, "left", leftPaneWidth);
    },
    [startPaneResize, leftPaneWidth],
  );

  const handleRightPaneResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      startPaneResize(event, "right", rightPaneWidth);
    },
    [startPaneResize, rightPaneWidth],
  );

  useEffect(
    () => () => {
      stopPaneResize();
    },
    [stopPaneResize],
  );

  useEffect(() => {
    const clampPaneWidths = () => {
      setLeftPaneWidth((current) =>
        clampNumber(current, LEFT_PANE_MIN_WIDTH, getLeftPaneMaxWidth()),
      );
      setRightPaneWidth((current) =>
        clampNumber(current, RIGHT_PANE_MIN_WIDTH, getRightPaneMaxWidth()),
      );
    };

    clampPaneWidths();
    window.addEventListener("resize", clampPaneWidths);
    return () => {
      window.removeEventListener("resize", clampPaneWidths);
    };
  }, [getLeftPaneMaxWidth, getRightPaneMaxWidth]);

  useEffect(() => {
    setLeftPaneWidth((current) =>
      clampNumber(current, LEFT_PANE_MIN_WIDTH, getLeftPaneMaxWidth()),
    );
    setRightPaneWidth((current) =>
      clampNumber(current, RIGHT_PANE_MIN_WIDTH, getRightPaneMaxWidth()),
    );
  }, [
    sidebarCollapsed,
    diffPaneCollapsed,
    leftPaneWidth,
    rightPaneWidth,
    getLeftPaneMaxWidth,
    getRightPaneMaxWidth,
  ]);

  const openLeftPane = useCallback(() => {
    setSidebarCollapsed(false);
    if (sidePanesCoverPage) {
      setDiffPaneCollapsed(true);
    }
  }, [sidePanesCoverPage]);

  const openRightPane = useCallback(() => {
    if (isMobilePhone) {
      setRightPaneWidth((current) => {
        if (current > RIGHT_PANE_MIN_WIDTH + 8) {
          return current;
        }
        return getMobileRightPaneDefaultWidth();
      });
    }
    setDiffPaneCollapsed(false);
    if (sidePanesCoverPage) {
      setSidebarCollapsed(true);
    }
  }, [getMobileRightPaneDefaultWidth, isMobilePhone, sidePanesCoverPage]);

  const restoreLayout = useCallback(
    (layout: PaneLayout) => {
      const showRight = !layout.rightHidden;
      setSidebarCollapsed(
        layout.leftHidden || (sidePanesCoverPage && showRight),
      );
      setDiffPaneCollapsed(!showRight);
      setLeftPaneWidth(
        clampNumber(layout.left, LEFT_PANE_MIN_WIDTH, LEFT_PANE_MAX_WIDTH),
      );
      setRightPaneWidth(
        clampNumber(layout.right, RIGHT_PANE_MIN_WIDTH, RIGHT_PANE_MAX_WIDTH),
      );
      setMessageBoxHeight(
        clampNumber(
          layout.composer,
          MESSAGE_BOX_MIN_HEIGHT,
          getMessageBoxMaxHeight(),
        ),
      );
    },
    [sidePanesCoverPage, getMessageBoxMaxHeight],
  );

  return {
    isMobilePhone,
    sidePanesCoverPage,
    sidebarCollapsed,
    setSidebarCollapsed,
    leftPaneWidth,
    diffPaneCollapsed,
    setDiffPaneCollapsed,
    rightPaneWidth,
    messageBoxHeight,
    isTouchResizeOverlayVisible,
    handleLeftPaneResizeStart,
    handleRightPaneResizeStart,
    handleResizeMessageBoxStart,
    handleTouchResizeOverlayPointerMove,
    handleTouchResizeOverlayPointerUp,
    handleTouchResizeOverlayPointerCancel,
    openLeftPane,
    openRightPane,
    restoreLayout,
  };
}
