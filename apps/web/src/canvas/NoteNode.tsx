import { memo, useEffect, useRef, useState } from "react";
import { NodeResizer, NodeToolbar, Position, type Node, type NodeProps } from "@xyflow/react";
import { Trash2 } from "lucide-react";
import type { NoteColor } from "@preflight/core";
import { useStore } from "../store";
import { cn } from "../components/ui";

export interface NoteNodeData extends Record<string, unknown> {
  text: string;
  color: NoteColor;
}

export type NoteNodeT = Node<NoteNodeData, "note">;

const COLORS: NoteColor[] = ["yellow", "blue", "green", "pink", "gray"];

function NoteNodeImpl({ id, data, selected }: NodeProps<NoteNodeT>) {
  const [editing, setEditing] = useState(data.text === "");
  const ref = useRef<HTMLTextAreaElement>(null);
  const st = useStore.getState();
  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);
  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={120}
        minHeight={70}
        lineStyle={{ borderColor: "var(--ring)" }}
        onResizeEnd={(_, p) => st.setNoteGeometry(id, { x: p.x, y: p.y, width: p.width, height: p.height })}
      />
      <NodeToolbar isVisible={selected && !editing} position={Position.Top} offset={8}>
        <div className="flex items-center gap-1 rounded-[6px] border border-border bg-surface p-1 shadow-pop">
          {COLORS.map((c) => (
            <button
              key={c}
              className={cn("size-5 rounded-[4px] border transition-transform hover:scale-110 focus-ring", c === data.color ? "border-foreground" : "border-border-strong")}
              style={{ background: `var(--note-${c})` }}
              onClick={() => st.updateNote(id, { color: c })}
              aria-label={`${c} note`}
              title={c}
            />
          ))}
          <span className="mx-0.5 h-4 w-px bg-border" />
          <button className="flex size-6 items-center justify-center rounded-[4px] text-bad hover:bg-bad/10 focus-ring" onClick={() => st.removeNote(id)} aria-label="Delete note" title="Delete note">
            <Trash2 size={13} />
          </button>
        </div>
      </NodeToolbar>
      <div
        className={cn("h-full w-full rounded-[3px] p-3 text-[13px] leading-snug shadow-node", selected && "ring-1 ring-ring/60")}
        style={{ background: `var(--note-${data.color})`, color: "var(--note-ink)", boxShadow: "0 1px 0 rgb(0 0 0 / 0.05), 0 6px 14px -8px rgb(0 0 0 / 0.25)" }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
      >
        {editing ? (
          <textarea
            ref={ref}
            defaultValue={data.text}
            className="nodrag nowheel h-full w-full resize-none bg-transparent outline-none placeholder:text-[color:var(--note-ink)]/50"
            placeholder="Write a note…"
            onBlur={(e) => {
              setEditing(false);
              const v = e.target.value;
              if (v.trim() === "" && data.text === "") st.removeNote(id);
              else if (v !== data.text) st.updateNote(id, { text: v });
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) (e.target as HTMLTextAreaElement).blur();
              e.stopPropagation();
            }}
          />
        ) : (
          <div className="h-full w-full overflow-hidden whitespace-pre-wrap break-words" title="Double-click to edit">
            {data.text}
          </div>
        )}
      </div>
    </>
  );
}

export const NoteNode = memo(NoteNodeImpl);
