import React from "react";

export function PseudoSwitch({
  checked,
  onChange,
  disabled = false,
  label = "伪代码",
  title,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
  title?: string;
}) {
  return (
    <label
      className={`pseudo-switch ${disabled ? "disabled" : ""}`}
      title={title ?? (disabled ? "该文件不支持伪代码预览" : "切换源码 / 伪代码")}
    >
      <span className="pseudo-switch-label">{label}</span>
      <button
        type="button"
        className={`toggle ${checked ? "on" : ""}`}
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
      >
        <span className="toggle-knob" />
      </button>
    </label>
  );
}
