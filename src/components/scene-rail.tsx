"use client";

import { useEffect, useState } from "react";
import { onScenes } from "@/lib/scenes";
import { scrollToEl } from "@/lib/smooth-scroll";

/*
 * One pip per scene down the right edge. The current one is lit. Names show on hover and
 * focus; the current one also stays named on screens wide enough that the name clears the
 * content column (1600px plus the rail), so it never sits on top of a stage or the clock.
 */
export function SceneRail() {
  const [items, setItems] = useState<{ label: string; el: HTMLElement }[]>([]);
  const [active, setActive] = useState(0);

  useEffect(() => {
    let last = -1;
    let count = 0;
    return onScenes((s) => {
      if (s.active !== last) {
        last = s.active;
        setActive(s.active);
      }
      if (s.scenes.length !== count) {
        count = s.scenes.length;
        setItems(s.scenes.map((x) => ({ label: x.label, el: x.el })));
      }
    });
  }, []);

  if (!items.length) return null;

  return (
    <nav aria-label="Scenes" className="rail nav-in fixed top-1/2 right-4 z-40 hidden -translate-y-1/2 text-white mix-blend-difference lg:block xl:right-6">
      <ol className="flex flex-col items-end gap-1">
        {items.map((it, i) => (
          <li key={i}>
            <button
              type="button"
              onClick={(e) => {
                scrollToEl(it.el);
                // A clicked pip would keep its name up by focus; only the current one should.
                if (e.detail > 0) e.currentTarget.blur();
              }}
              aria-current={i === active ? "step" : undefined}
              className="group flex cursor-pointer items-center gap-3 py-1 text-label font-mono"
            >
              <span
                className={`rail-label translate-x-1 opacity-0 transition-[opacity,transform] duration-300 group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:translate-x-0 group-focus-visible:opacity-100 ${
                  i === active ? "min-[112.5rem]:translate-x-0 min-[112.5rem]:opacity-100" : ""
                }`}
              >
                {it.label}
              </span>
              <span
                className={`block rounded-full transition-all duration-300 ${
                  i === active ? "h-2 w-2 bg-white" : "h-1.5 w-1.5 bg-white/35 group-hover:bg-white"
                }`}
              />
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
