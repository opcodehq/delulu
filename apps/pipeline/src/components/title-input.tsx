import { useEffect, useState } from "react";

/** Holds a blank title locally, since every record needs one. */
export const TitleInput = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (title: string) => void;
}) => {
  const [text, setText] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) {
      setText(value);
    }
  }, [value, focused]);
  return (
    <textarea
      aria-label="Title"
      className="auto-grow w-full text-balance bg-transparent font-semibold text-xl leading-[1.2] tracking-[-0.01em] outline-none"
      maxLength={300}
      onBlur={() => setFocused(false)}
      onChange={(event) => {
        const next = event.target.value.replace(/\n/g, " ");
        setText(next);
        if (next.trim()) {
          onChange(next.trim());
        }
      }}
      onFocus={() => setFocused(true)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      placeholder="Untitled"
      rows={1}
      value={text}
    />
  );
};
