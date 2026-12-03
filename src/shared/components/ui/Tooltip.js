// components/ui/Tooltip.js
"use client";

import React, { useRef, useState, useEffect } from "react";

function hasWhitespaceUtility(className) {
  return typeof className === "string" && /(?:^|\s)whitespace-/.test(className);
}

// A lightweight tooltip with consistent styling and fast appearance
// Props:
// - content: string | ReactNode
// - showDelay: ms before showing (default 100)
// - hideDelay: ms before hiding (default 100)
// - position: 'top' | 'top-right' | 'bottom' | 'bottom-right' (default 'top')
// - contentClassName: extra classes on the balloon. Include a whitespace-*
//   utility (for example whitespace-normal) to override the default nowrap.
// - id: optional id on the balloon, for aria-describedby
// - touchOpenMs: when set, a touch tap shows the balloon for this long.
//   Hover and focus are unchanged. Omit it to keep mouse-only behavior.
export function Tooltip({
  content,
  children,
  showDelay = 100,
  hideDelay = 100,
  position = "top",
  contentClassName = "",
  id,
  touchOpenMs = 0,
}) {
  const [visible, setVisible] = useState(false);
  const [touchOpen, setTouchOpen] = useState(false);
  const rootRef = useRef(null);
  const showTimer = useRef(null);
  const hideTimer = useRef(null);
  const touchTimer = useRef(null);
  const touchPinned = useRef(false);
  const outsideListener = useRef(null);

  const removeOutsideListener = () => {
    if (!outsideListener.current) return;
    document.removeEventListener("pointerdown", outsideListener.current, true);
    outsideListener.current = null;
  };

  useEffect(() => {
    return () => {
      if (showTimer.current) clearTimeout(showTimer.current);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (touchTimer.current) clearTimeout(touchTimer.current);
      if (outsideListener.current) {
        document.removeEventListener("pointerdown", outsideListener.current, true);
        outsideListener.current = null;
      }
    };
  }, []);

  const onEnter = () => {
    if (touchPinned.current) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    showTimer.current = setTimeout(() => setVisible(true), showDelay);
  };

  const onLeave = () => {
    if (touchPinned.current) return;
    if (showTimer.current) clearTimeout(showTimer.current);
    hideTimer.current = setTimeout(() => setVisible(false), hideDelay);
  };

  const dismissTouch = () => {
    touchPinned.current = false;
    if (touchTimer.current) clearTimeout(touchTimer.current);
    touchTimer.current = null;
    removeOutsideListener();
    setTouchOpen(false);
    setVisible(false);
  };

  const onPointerUp = (event) => {
    if (!touchOpenMs || event.pointerType !== "touch") return;
    if (showTimer.current) clearTimeout(showTimer.current);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (touchTimer.current) clearTimeout(touchTimer.current);
    touchPinned.current = true;
    setVisible(false);
    setTouchOpen(true);
    touchTimer.current = setTimeout(dismissTouch, touchOpenMs);

    removeOutsideListener();
    const onDocPointerDown = (docEvent) => {
      const root = rootRef.current;
      if (root && docEvent.target instanceof Node && root.contains(docEvent.target)) return;
      dismissTouch();
    };
    outsideListener.current = onDocPointerDown;
    document.addEventListener("pointerdown", onDocPointerDown, true);
  };

  const positionClasses = (() => {
    switch (position) {
      case "top-right":
        return "bottom-full right-0 mb-2";
      case "bottom":
        return "top-full left-1/2 -translate-x-1/2 mt-2";
      case "bottom-right":
        return "top-full right-0 mt-2";
      case "left":
        return "right-full top-1/2 mr-2 -translate-y-1/2";
      case "top":
      default:
        return "bottom-full left-1/2 -translate-x-1/2 mb-2";
    }
  })();

  const shown = visible || touchOpen;
  const whitespaceClass = hasWhitespaceUtility(contentClassName) ? "" : "whitespace-nowrap ";
  const extraClass = contentClassName ? ` ${contentClassName}` : "";

  return (
    <span
      ref={rootRef}
      className="relative inline-flex"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onFocus={onEnter}
      onBlur={onLeave}
      onPointerUp={touchOpenMs ? onPointerUp : undefined}
    >
      {children}
      <span
        role="tooltip"
        id={id || undefined}
        className={`pointer-events-none absolute z-50 ${whitespaceClass}rounded-md bg-gray-800/95 px-2 py-1 text-xs text-white shadow-sm transition-opacity duration-100 ${
          shown ? "opacity-100" : "opacity-0"
        } ${positionClasses}${extraClass}`}
      >
        {content}
      </span>
    </span>
  );
}
