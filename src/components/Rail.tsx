import React from "react";
import { Icon, type IconName } from "../icons";
import type { Rail as RailKind } from "../types";

const ITEMS: { id: RailKind; label: string; icon: IconName }[] = [
  { id: "files", label: "文件", icon: "files" },
  { id: "guide", label: "导览", icon: "guide" },
  { id: "graph", label: "关系图谱", icon: "graph" },
];

export function Rail({ active, onSelect }: { active: RailKind; onSelect: (r: RailKind) => void }) {
  return (
    <nav className="rail">
      {ITEMS.map((it) => (
        <button
          key={it.id}
          className={`rail-btn ${active === it.id ? "active" : ""}`}
          title={it.label}
          aria-label={it.label}
          onClick={() => onSelect(it.id)}
        >
          <Icon name={it.icon} />
        </button>
      ))}
    </nav>
  );
}
