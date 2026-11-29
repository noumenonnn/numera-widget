import type { Dispatch, SetStateAction, RefObject } from "react";
import { flushSync } from "react-dom";
import { motion, useIsPresent, useReducedMotion } from "motion/react";
import { ChevronsUpDown } from "lucide-react";
import { byCode } from "./catalog";
import type { Scope, Row, State, Action } from "./state";
import type { Parsed } from "./engine";
import { RowInput } from "./CurrencyRow";
import { gestureOutcome } from "./gestures";
import { tr } from "./i18n";
import type { Notice } from "./Toast";
import type { Picker } from "./CurrencyPicker";
import { easeOut, isKeyboardInteraction } from "./motion";
type Set<T> = Dispatch<SetStateAction<T>>;
type Drag = { id: string; targetIndex: number; offset: number };
type Gesture = {
  id: string;
  index: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  width: number;
  step: number;
  axis: "x" | "y" | null;
  pointerType: string;
  armed: boolean;
  hold?: number;
};

function settleDrop(card: HTMLElement, commit: () => void) {
  const list = card.closest<HTMLElement>(".rows");
  if (!list) {
    commit();
    return;
  }

  const before = Array.from(
    list.querySelectorAll<HTMLElement>(".card-wrap > .card"),
    (element) => ({ element, rect: element.getBoundingClientRect() }),
  );
  list.dataset.committingDrop = "";
  try {
    // The reordered slots already account for the drag displacement. Clear
    // the old transforms before measuring the destination for each card.
    flushSync(commit);
    const style = getComputedStyle(list);
    const duration = parseFloat(style.getPropertyValue("--duration-fast"));
    const easing = style.getPropertyValue("--ease").trim();
    for (const { element } of before)
      for (const animation of element.parentElement?.getAnimations() ?? [])
        if (animation.id === "currency-drop") animation.cancel();
    const positions = before.map(({ element, rect }) => {
      const destination = element.getBoundingClientRect();
      return {
        wrapper: element.parentElement,
        x: rect.left - destination.left,
        y: rect.top - destination.top,
      };
    });
    for (const { wrapper, x, y } of positions) {
      if (wrapper && (Math.abs(x) >= 0.5 || Math.abs(y) >= 0.5))
        wrapper.animate(
          [{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }],
          { id: "currency-drop", duration, easing, fill: "backwards" },
        );
    }
  } finally {
    delete list.dataset.committingDrop;
  }
}

export function CurrencyCard({
  row,
  i,
  rows,
  locale,
  kind,
  p,
  active,
  status,
  invalid,
  errorMessage,
  loadingValue,
  offsetX,
  drag,
  displacement,
  gesture,
  setSwipe,
  setDrag,
  remove,
  move,
  shake,
  setNotice,
  dispatch,
  updateRow,
  setProblems,
  setFocus,
  setViewPicker,
  fetching,
  inactive,
}: {
  row: Row;
  i: number;
  rows: Row[];
  locale: State["locale"];
  kind: Scope;
  p?: Parsed;
  active: boolean;
  status: "ready" | "stale" | "unavailable";
  invalid: boolean;
  errorMessage: string;
  loadingValue: boolean;
  offsetX: number;
  drag: Drag | null;
  displacement: number;
  gesture: RefObject<Gesture | null>;
  fetching: boolean;
  inactive: boolean;
  setSwipe: Set<Record<string, number>>;
  setDrag: Set<Drag | null>;
  remove: (row: Row) => void;
  move: (index: number, delta: number) => void;
  shake: (element: HTMLElement | null) => void;
  setNotice: Set<Notice | null>;
  dispatch: (action: Action) => boolean;
  updateRow: (
    kind: Scope,
    rowId: string,
    code: string,
    amount?: string,
  ) => void;
  setProblems: Set<Record<string, Parsed>>;
  setFocus: Set<string | null>;
  setViewPicker: (picker: Picker) => void;
}) {
  const c = byCode(row.code),
    t = tr[locale];
  const reducedMotion = useReducedMotion();
  const isPresent = useIsPresent();
  const keyboard = isKeyboardInteraction();
  const resting = "translateX(0) scale(1)";
  const hidden = reducedMotion ? resting : "translateX(0) scale(0.97)";
  return (
    <motion.div
      key={row.rowId}
      className={"card-wrap" + (offsetX ? " swiping" : "")}
      initial={keyboard ? false : { opacity: 0, transform: hidden }}
      animate={{ opacity: 1, transform: resting }}
      exit={{
        opacity: 0,
        transform:
          offsetX && !reducedMotion ? "translateX(-100%) scale(1)" : hidden,
      }}
      transition={{ duration: keyboard ? 0 : 0.18, ease: easeOut }}
      inert={!isPresent}
    >
      {Boolean(offsetX) && (
        <div className="swipe-action">
          <button
            onClick={() => {
              remove(row);
              setSwipe({});
            }}
          >
            {t.delete}
          </button>
        </div>
      )}
      <div
        className={"card " + (drag?.id === row.rowId ? "dragging" : "")}
        style={{
          transform: `translate3d(${offsetX || 0}px, ${drag?.id === row.rowId ? drag.offset : displacement * (gesture.current?.step || 90)}px, 0)`,
          transition: gesture.current?.id === row.rowId ? "none" : undefined,
          cursor: drag?.id === row.rowId ? "grabbing" : "grab",
        }}
        onDragStart={(e) => e.preventDefault()}
        role="group"
        tabIndex={0}
        aria-label={`${c.code}: ${c.name[locale]}`}
        aria-describedby={i === 0 ? "main-row-controls" : "row-controls"}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            move(i, e.key === "ArrowUp" ? -1 : 1);
          } else if (e.key === "Delete") {
            e.preventDefault();
            remove(row);
          }
        }}
        onPointerDown={(e) => {
          if (
            (e.target as HTMLElement).closest("input,button,summary,label") ||
            e.button !== 0 ||
            !e.isPrimary ||
            gesture.current
          )
            return;
          if (e.pointerType === "mouse") e.preventDefault();
          const original = rows.findIndex((x) => x.rowId === row.rowId);
          const g = {
            id: row.rowId,
            index: original,
            x: e.clientX,
            y: e.clientY,
            dx: 0,
            dy: 0,
            width: e.currentTarget.getBoundingClientRect().width,
            step: e.currentTarget.getBoundingClientRect().height + 8,
            axis: null as "x" | "y" | null,
            pointerType: e.pointerType,
            armed: e.pointerType !== "touch",
            hold: undefined as number | undefined,
          };
          gesture.current = g;
          if (e.pointerType === "touch")
            g.hold = window.setTimeout(() => {
              if (gesture.current === g) g.armed = true;
            }, 350);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g || g.id !== row.rowId) return;
          g.dx = e.clientX - g.x;
          g.dy = e.clientY - g.y;
          if (!g.axis && Math.max(Math.abs(g.dx), Math.abs(g.dy)) > 8) {
            g.axis = Math.abs(g.dx) > Math.abs(g.dy) ? "x" : "y";
            if (g.hold && g.axis === "x") clearTimeout(g.hold);
          }
          if (g.axis === "x" && g.index > 0) {
            setDrag(null);
            setSwipe({
              [row.rowId]: Math.max(-g.width, Math.min(0, g.dx)),
            });
          } else if (g.axis === "y" && g.armed) {
            const outcome = gestureOutcome({
              ...g,
              count: rows.length,
            });
            const targetIndex =
              outcome.type === "move" ? outcome.targetIndex : g.index;
            setDrag({
              id: g.id,
              targetIndex,
              offset: g.dy,
            });
          }
        }}
        onPointerUp={(event) => {
          const g = gesture.current;
          if (!g || g.id !== row.rowId) return;
          if (g.hold) clearTimeout(g.hold);
          const outcome = gestureOutcome({
            ...g,
            count: rows.length,
          });
          gesture.current = null;
          if (g.axis === "y" && g.armed) {
            const commit = () => {
              setDrag(null);
              setSwipe({});
              if (outcome.type === "move")
                dispatch({
                  type: "move",
                  kind,
                  rowId: g.id,
                  targetIndex: outcome.targetIndex,
                });
            };
            if (window.matchMedia("(prefers-reduced-motion: reduce)").matches)
              commit();
            else settleDrop(event.currentTarget, commit);
            return;
          }
          setDrag(null);
          if (
            g.axis === "x" &&
            -g.dx >= g.width * 0.25 &&
            (g.index === 0 || rows.length <= 2)
          ) {
            setSwipe({});
            shake(document.getElementById(row.rowId));
            setNotice({
              text: g.index === 0 ? t.pinned : t.min,
            });
            return;
          }
          if (outcome.type === "delete") {
            setSwipe({});
            remove(row);
          } else if (outcome.type === "reveal") setSwipe({ [row.rowId]: -84 });
          else setSwipe({});
        }}
        onPointerCancel={() => {
          if (gesture.current?.hold) clearTimeout(gesture.current.hold);
          gesture.current = null;
          setSwipe({});
          setDrag(null);
        }}
        onLostPointerCapture={() => {
          if (gesture.current?.id === row.rowId) {
            if (gesture.current.hold) clearTimeout(gesture.current.hold);
            gesture.current = null;
            setSwipe({});
            setDrag(null);
          }
        }}
      >
        <div className="quantity">
          <label title={c.name[locale]} htmlFor={row.rowId}>
            {c.name[locale]}
          </label>
          {status === "stale" && (
            <span
              className="quote-status"
              role="img"
              title={
                status === "stale"
                  ? t.stale
                  : fetching
                    ? t.loading
                    : t.unavailable
              }
              aria-label={
                status === "stale"
                  ? t.stale
                  : fetching
                    ? t.loading
                    : t.unavailable
              }
            >
              •
            </span>
          )}
          <RowInput rowId={row.rowId} />
          {loadingValue && (
            <span className="loading-value" aria-hidden="true">
              Loading
            </span>
          )}
          {invalid && (
            <span
              id={`error-${row.rowId}`}
              role="tooltip"
              className="input-tooltip"
            >
              {errorMessage}
            </span>
          )}
        </div>
        <button
          className="currency"
          data-focus-id={row.rowId}
          onClick={() =>
            setViewPicker({
              kind: kind,
              target: row.rowId,
              returnView: "main",
            })
          }
          aria-label={`${c.code}, ${c.name[locale]}`}
        >
          <img src={c.icon} alt="" />
          <span>{c.code}</span>
          <ChevronsUpDown size={18} />
        </button>
      </div>
      {p && p.status === "ambiguous" && (
        <div className="currency-choices" role={active ? undefined : "status"}>
          {p.choices.map((x) => (
            <button
              key={x.code}
              type="button"
              className="currency-chip"
              aria-label={`${x.code}: ${x.name[locale]}`}
              title={x.name[locale]}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                updateRow(kind, row.rowId, x.code, p.amount);
                setProblems((prev) => ({
                  ...prev,
                  [row.rowId]: {
                    status: "valid",
                    amount: p.amount,
                    currency: x,
                  },
                }));
                const focusId =
                  i > 0 && rows[0].code === x.code ? rows[0].rowId : row.rowId;
                requestAnimationFrame(() =>
                  document.getElementById(focusId)?.focus(),
                );
              }}
            >
              {x.code}
            </button>
          ))}
        </div>
      )}
      {inactive && (
        <span className="error" role="status">
          {t.inactive}
        </span>
      )}
      {invalid && !active && (
        <span className="sr-only" role="status">
          {t.invalid}
        </span>
      )}
      {p?.status === "valid" &&
        p.currency &&
        kind !== "converter" &&
        p.currency.kind !== kind && (
          <button
            className="error"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const c = p.currency!;
              const kind = c.kind;
              dispatch({
                type: "transfer",
                kind,
                code: c.code,
                amount: p.amount,
                rowId: crypto.randomUUID(),
              });
              setFocus(null);
            }}
          >
            {t.switch}
          </button>
        )}
    </motion.div>
  );
}
