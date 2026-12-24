import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  CheckListIcon,
  Heading01Icon,
  Heading02Icon,
  Heading03Icon,
  LeftToRightListBulletIcon,
  LeftToRightListNumberIcon,
  MinusSignIcon,
  QuoteUpIcon,
  SourceCodeIcon,
  TableIcon,
} from "@delulu/icons";
import { type Editor, Extension, type Range } from "@tiptap/core";
import { ReactRenderer } from "@tiptap/react";
import Suggestion, { type SuggestionProps } from "@tiptap/suggestion";
import {
  type ComponentProps,
  type Ref,
  useEffect,
  useImperativeHandle,
  useState,
} from "react";

interface Block {
  readonly label: string;
  readonly words: string;
  readonly icon: ComponentProps<typeof Icon>["icon"];
  readonly insert: (editor: Editor, range: Range) => void;
}
const at = (editor: Editor, range: Range) =>
  editor.chain().focus().deleteRange(range);

const blocks: Block[] = [
  {
    label: "Heading 1",
    words: "h1 title",
    icon: Heading01Icon,
    insert: (e, r) => at(e, r).setNode("heading", { level: 1 }).run(),
  },
  {
    label: "Heading 2",
    words: "h2 section",
    icon: Heading02Icon,
    insert: (e, r) => at(e, r).setNode("heading", { level: 2 }).run(),
  },
  {
    label: "Heading 3",
    words: "h3",
    icon: Heading03Icon,
    insert: (e, r) => at(e, r).setNode("heading", { level: 3 }).run(),
  },
  {
    label: "Bulleted list",
    words: "ul bullet",
    icon: LeftToRightListBulletIcon,
    insert: (e, r) => at(e, r).toggleBulletList().run(),
  },
  {
    label: "Numbered list",
    words: "ol",
    icon: LeftToRightListNumberIcon,
    insert: (e, r) => at(e, r).toggleOrderedList().run(),
  },
  {
    label: "Checklist",
    words: "todo task shots",
    icon: CheckListIcon,
    insert: (e, r) => at(e, r).toggleTaskList().run(),
  },
  {
    label: "Quote",
    words: "blockquote",
    icon: QuoteUpIcon,
    insert: (e, r) => at(e, r).toggleBlockquote().run(),
  },
  {
    label: "Table",
    words: "shot list grid",
    icon: TableIcon,
    insert: (e, r) =>
      at(e, r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    label: "Divider",
    words: "hr line",
    icon: MinusSignIcon,
    insert: (e, r) => at(e, r).setHorizontalRule().run(),
  },
  {
    label: "Code",
    words: "pre",
    icon: SourceCodeIcon,
    insert: (e, r) => at(e, r).toggleCodeBlock().run(),
  },
];

interface MenuHandle {
  readonly onKeyDown: (event: KeyboardEvent) => boolean;
}
type MenuProps = SuggestionProps<Block, Block> & { ref?: Ref<MenuHandle> };

const MENU_HEIGHT = 320;

const SlashMenu = ({ items, command, clientRect, ref }: MenuProps) => {
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [items]);
  useImperativeHandle(ref, () => ({
    onKeyDown: ({ key }) => {
      if (!items.length) {
        return false;
      }
      if (key === "ArrowDown" || key === "ArrowUp") {
        const step = key === "ArrowDown" ? 1 : -1;
        setActive((index) => (index + step + items.length) % items.length);
        return true;
      }
      if (key === "Enter" || key === "Tab") {
        const item = items[active];
        if (item) {
          command(item);
        }
        return true;
      }
      return false;
    },
  }));

  const rect = clientRect?.();
  if (!(rect && items.length)) {
    return null;
  }
  const above = rect.bottom + MENU_HEIGHT > window.innerHeight;
  return (
    <div
      aria-label="Insert block"
      className="fixed z-[80] w-56 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-float"
      role="listbox"
      style={{
        left: Math.min(rect.left, window.innerWidth - 240),
        maxHeight: MENU_HEIGHT,
        ...(above
          ? { bottom: window.innerHeight - rect.top + 6 }
          : { top: rect.bottom + 6 }),
      }}
    >
      {items.map((item, index) => (
        <button
          aria-selected={index === active}
          className={cn(
            "flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-sm",
            index === active && "bg-accent"
          )}
          key={item.label}
          onClick={() => command(item)}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setActive(index)}
          role="option"
          type="button"
        >
          <span className="text-muted-foreground">
            <Icon icon={item.icon} size={16} />
          </span>
          {item.label}
        </button>
      ))}
    </div>
  );
};

/** Type "/" at the start of a word to insert a block. */
export const SlashCommands = Extension.create({
  name: "slashCommands",
  addProseMirrorPlugins() {
    return [
      Suggestion<Block, Block>({
        editor: this.editor,
        char: "/",
        // Block names have spaces. The menu hides once nothing matches.
        allowSpaces: true,
        items: ({ query }) =>
          blocks.filter((block) =>
            `${block.label} ${block.words}`
              .toLowerCase()
              .includes(query.toLowerCase())
          ),
        allow: ({ editor }) => !editor.isActive("codeBlock"),
        command: ({ editor, range, props }) => props.insert(editor, range),
        render: () => {
          let menu: ReactRenderer<MenuHandle, MenuProps> | null = null;
          const close = () => {
            menu?.element.remove();
            menu?.destroy();
            menu = null;
          };
          return {
            onStart: (props) => {
              menu = new ReactRenderer(SlashMenu, {
                props,
                editor: props.editor,
              });
              document.body.appendChild(menu.element);
            },
            onUpdate: (props) => menu?.updateProps(props),
            onKeyDown: ({ event }) => {
              if (event.key === "Escape" && menu) {
                // Close the menu only, not the panel behind it.
                event.stopPropagation();
                close();
                return true;
              }
              return menu?.ref?.onKeyDown(event) ?? false;
            },
            onExit: close,
          };
        },
      }),
    ];
  },
});
