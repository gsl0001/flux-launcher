import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

import { WIDGET_CARDS } from "../../lib/themeContract";
import { CARD_LABELS, splitKey, type PartKey } from "../parts";

export interface TreeGroup {
  id: string;
  label: string;
  keys: PartKey[];
}

/** The launcher first, then the nine cards in contract order, each with only the parts its preview renders. */
export function treeGroups(launcher: readonly PartKey[], cards: readonly PartKey[]): TreeGroup[] {
  return [
    { id: "launcher", label: "Launcher", keys: [...launcher] },
    ...WIDGET_CARDS.map((card) => ({ id: card, label: CARD_LABELS[card], keys: cards.filter((k) => k.startsWith(`${card}/`)) })),
  ];
}

type Item = { id: string; group: TreeGroup; key: PartKey | null };

/**
 * The parts list, as an ARIA tree: one tab stop, Up and Down to move, Right and
 * Left to open and close a group (or step into and out of it), Enter to pick a
 * part. Hovering or focusing a part outlines it in its preview.
 */
export function PartsTree({
  launcher,
  cards,
  own,
  selected,
  onPick,
  onHover,
}: {
  launcher: readonly PartKey[];
  cards: readonly PartKey[];
  /** Parts that have settings of their own. */
  own: ReadonlySet<PartKey>;
  selected: PartKey | null;
  onPick: (key: PartKey) => void;
  onHover: (key: PartKey | null) => void;
}) {
  const groups = useMemo(() => treeGroups(launcher, cards), [launcher, cards]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [focusId, setFocusId] = useState("launcher");
  const nodes = useRef(new Map<string, HTMLLIElement>());
  // The row the pointer last moved over. Enter is not enough: a resize slides
  // rows under a still pointer and the browser sends enter for them, never a move.
  const pointed = useRef<PartKey | null>(null);
  // Picking or Escape replaces the outline, so the next move over a row draws it again.
  useEffect(() => {
    pointed.current = null;
  }, [selected]);

  // The picked part's group opens, so the selection is always in the list.
  useEffect(() => {
    if (!selected) return;
    const group = splitKey(selected).scope;
    setOpen((prev) => (prev.has(group) ? prev : new Set(prev).add(group)));
  }, [selected]);

  const items: Item[] = groups.flatMap((g): Item[] => [
    { id: g.id, group: g, key: null },
    ...(open.has(g.id) ? g.keys.map((k): Item => ({ id: k, group: g, key: k })) : []),
  ]);
  const tabStop = items.some((i) => i.id === focusId) ? focusId : "launcher";

  const moveTo = (id: string) => {
    setFocusId(id);
    nodes.current.get(id)?.focus();
  };
  const setGroupOpen = (id: string, value: boolean) =>
    setOpen((prev) => {
      if (prev.has(id) === value) return prev;
      const next = new Set(prev);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  const ref = (id: string) => (el: HTMLLIElement | null) => {
    if (el) nodes.current.set(id, el);
    else nodes.current.delete(id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLLIElement>, item: Item) => {
    // A part's key press bubbles to its group's item; only the focused item answers.
    if (e.target !== e.currentTarget) return;
    const at = items.findIndex((i) => i.id === item.id);
    const isOpen = open.has(item.group.id);
    switch (e.key) {
      case "ArrowDown":
        if (at < items.length - 1) moveTo(items[at + 1].id);
        break;
      case "ArrowUp":
        if (at > 0) moveTo(items[at - 1].id);
        break;
      case "Home":
        moveTo(items[0].id);
        break;
      case "End":
        moveTo(items[items.length - 1].id);
        break;
      case "ArrowRight":
        if (item.key === null && item.group.keys.length > 0) {
          if (isOpen) moveTo(item.group.keys[0]);
          else setGroupOpen(item.id, true);
        }
        break;
      case "ArrowLeft":
        if (item.key === null) setGroupOpen(item.id, false);
        else moveTo(item.group.id);
        break;
      case "Enter":
      case " ":
        if (item.key === null) setGroupOpen(item.id, !isOpen);
        else onPick(item.key);
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  const onFocus = (e: FocusEvent<HTMLLIElement>, item: Item) => {
    if (e.target !== e.currentTarget) return;
    setFocusId(item.id);
    if (item.key) onHover(item.key);
  };
  const onBlur = (e: FocusEvent<HTMLLIElement>, item: Item) => {
    if (e.target === e.currentTarget && item.key) onHover(null);
  };

  return (
    <ul role="tree" aria-label="Parts" className="fb-tree">
      {groups.map((g) => {
        const isOpen = open.has(g.id);
        const groupItem: Item = { id: g.id, group: g, key: null };
        return (
          <li
            key={g.id}
            ref={ref(g.id)}
            role="treeitem"
            aria-labelledby={`fb-tree-${g.id}`}
            aria-expanded={g.keys.length > 0 ? isOpen : undefined}
            tabIndex={tabStop === g.id ? 0 : -1}
            onKeyDown={(e) => onKeyDown(e, groupItem)}
            onFocus={(e) => onFocus(e, groupItem)}
          >
            <div
              className="fb-tree-row fb-tree-group"
              onClick={() => {
                setFocusId(g.id);
                setGroupOpen(g.id, !isOpen);
              }}
            >
              <span aria-hidden="true" className="fb-caret">
                {g.keys.length === 0 ? "" : isOpen ? "▾" : "▸"}
              </span>
              <span id={`fb-tree-${g.id}`}>{g.label}</span>
            </div>
            {isOpen && g.keys.length > 0 && (
              <ul role="group">
                {g.keys.map((k) => {
                  const item: Item = { id: k, group: g, key: k };
                  return (
                    <li
                      key={k}
                      ref={ref(k)}
                      role="treeitem"
                      aria-selected={selected === k}
                      tabIndex={tabStop === k ? 0 : -1}
                      className="fb-tree-part"
                      onKeyDown={(e) => onKeyDown(e, item)}
                      onFocus={(e) => onFocus(e, item)}
                      onBlur={(e) => onBlur(e, item)}
                    >
                      <div
                        className="fb-tree-row"
                        onClick={() => {
                          setFocusId(k);
                          onPick(k);
                        }}
                        onMouseMove={() => {
                          if (pointed.current === k) return;
                          pointed.current = k;
                          onHover(k);
                        }}
                        onMouseLeave={() => {
                          if (pointed.current !== k) return;
                          pointed.current = null;
                          onHover(null);
                        }}
                      >
                        <span>{splitKey(k).part}</span>
                        {own.has(k) && (
                          <>
                            <span aria-hidden="true" className="fb-dot" />{" "}
                            <span className="fb-visually-hidden">(own settings)</span>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
