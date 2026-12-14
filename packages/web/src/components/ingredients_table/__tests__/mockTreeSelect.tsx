import type { TreeNode } from "primereact/treenode";
import type { TreeSelectChangeEvent } from "primereact/treeselect";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { ReadonlyDeep } from "type-fest";

/** The part of PrimeReact's `TreeSelect` instance the app calls through a ref. */
export type MockTreeSelectHandle = {
  focus: () => void;
  show: () => void;
};

export type MockTreeSelectProps = ReadonlyDeep<{
  value: string | null | undefined;
  onChange: (e: TreeSelectChangeEvent) => void;
  ariaLabel: string | undefined;
  options: TreeNode[] | undefined;
  placeholder: string | undefined;
  panelClassName: string | undefined;
}> & { ref?: Ref<MockTreeSelectHandle> };

/**
 * Stands in for PrimeReact's `TreeSelect`, whose overlay does not render in jsdom: a native
 * `<select>` of every node (children included), and a panel that `show()` opens.
 *
 * Like the real one, whose portal mounts the panel only in the render after its own mount, a
 * panel opened before then is not positioned: the panel's `data-positioned` says which. As
 * there, `show()` on a panel that is already open changes nothing, so it cannot repair one.
 */
export function MockTreeSelect({
  ref,
  value,
  onChange,
  ariaLabel,
  options,
  placeholder,
  panelClassName,
}: MockTreeSelectProps) {
  const selectRef = useRef<HTMLSelectElement>(null);
  const [portalMounted, setPortalMounted] = useState(false);
  const [panel, setPanel] = useState<"closed" | "positioned" | "unpositioned">("closed");
  useEffect(() => setPortalMounted(true), []);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => selectRef.current?.focus(),
      show: () =>
        setPanel((current) => {
          if (current !== "closed") return current;
          return portalMounted ? "positioned" : "unpositioned";
        }),
    }),
    [portalMounted],
  );

  const allNodes: { key: string; label: string }[] = [];
  function collect(nodes: readonly ReadonlyDeep<TreeNode>[]) {
    for (const n of nodes) {
      allNodes.push({ key: String(n.key ?? ""), label: String(n.label ?? "") });
      if (n.children) collect(n.children);
    }
  }
  collect(options ?? []);
  return (
    <>
      <select
        ref={selectRef}
        aria-label={ariaLabel}
        value={value ?? ""}
        onChange={(e) => {
          const val = e.target.value || null;
          onChange({
            value: val,
            originalEvent: e,
            stopPropagation: () => e.stopPropagation(),
            preventDefault: () => e.preventDefault(),
            target: { name: "", id: "", value: val },
          });
        }}
      >
        <option value="">{placeholder}</option>
        {allNodes.map((n) => (
          <option key={n.key} value={n.key}>
            {n.label}
          </option>
        ))}
      </select>
      {panel !== "closed" && (
        <div
          data-testid="tree-select-panel"
          className={panelClassName}
          data-positioned={String(panel === "positioned")}
        />
      )}
    </>
  );
}
